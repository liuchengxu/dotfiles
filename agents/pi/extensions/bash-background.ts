/**
 * Claude Code-style background bash, ported first-party.
 *
 * Ports from Claude Code's BashTool: the `description` param shown above the
 * command, `run_in_background` (detached spawn, task id, durable log file,
 * completion notification that wakes the agent), Ctrl+B or Ctrl+Shift+B to
 * detach every running foreground call by hand (Ctrl+B stays cursor-left
 * when idle; under tmux the prefix takes the first press, so it is Ctrl+B
 * twice), the budget as a safety net that auto-backgrounds a call that ran
 * too long, stall detection for interactive prompts, the
 * bare-`sleep` guard, and bg_status / bg_logs / bg_kill.
 *
 * The label is canonical on the task record (BgTask): every live surface
 * (footer, status, notifications) reads it from there; the notification
 * text is the canonical source for restored transcripts. No consumer
 * re-extracts labels from commands.
 *
 * How in-place conversion works: the bash tool is re-registered with proxy
 * `BashOperations`. The proxy owns an AbortController between pi's executor
 * and the local ops: real aborts and caller timeouts are forwarded only
 * while a call is foreground, so a detached child survives. Each call moves
 * through one state machine, foreground → detached → finished or
 * foreground → finished; output tees to a log file from the first byte, so
 * a detach loses nothing. Detaching resolves the promise the core tool
 * awaits (its composed result is discarded) and returns a notice; the inner
 * execution settles at real exit and fires the notification.
 *
 * Still missing vs Claude, deliberately: no Monitor tool, no TUI dock, and
 * print mode kills detached children at process exit (pi's tracked-pid
 * cleanup), which matches Claude's -p behavior.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import {
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	createBashToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	createEditToolDefinition,
	createGrepToolDefinition,
	createFindToolDefinition,
	createLsToolDefinition,
	createLocalBashOperations,
	type BashOperations,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { renderDiff } from "@earendil-works/pi-coding-agent";
import { Container, isKeyRelease, matchesKey, Text, truncateToWidth, visibleWidth, stripTerminalSequences, type Component } from "@earendil-works/pi-tui";
import { colorChangeSummary, countDiffRuns, formatChangeCounts, renderDetailedDiff } from "./lib/tool-presentation.ts";
import { worktreePath } from "./worktree-status.ts";

const LOG_DIR = join(homedir(), ".pi", "agent", "bg-tasks");
const NOTIFY_TAIL_BYTES = 1500;
const STALL_CHECK_MS = 45_000;
const STALL_TAIL_BYTES = 2048;
const KILL_GRACE_MS = 5_000;
const SLOW_FOREGROUND_SECONDS = 60;
/** Claude Code parity: manual Ctrl+B is the primary path; this budget is
 * the safety net (Claude's foreground bash times out at 120s). */
const BUDGET_MS = Number(process.env.PI_BG_BUDGET_MS ?? 120_000);
const MANUAL_BG_HINT_MS = Number(process.env.PI_BG_HINT_MS ?? 1_000);
/** Ends every background-start result. Models read "you will be notified" as
 * a cue to poll, or to call pi-subagents' bg_wait, which cannot see these tasks
 * and answers "No active run matched". */
const WAIT_GUIDANCE = "You will be woken when it completes. Meanwhile do other work, or end the turn if nothing else is left. Do not call bg_wait or poll bg_status/bg_logs. When the notice arrives, read the output and continue the task it belongs to. Use bg_kill to stop it.";

/** The running tasks the footer dock renders one line each for. Shared through
 * globalThis, as worktree-status does: another extension's import of this file
 * may load a second module instance. */
const runningKey = Symbol.for("pi.bash-background.running");
interface RunningBgTask {
	id: string;
	label: string;
	startedAt: number;
	state: BgState;
}
type SharedRunning = { [runningKey]?: RunningBgTask[] };

/** The dock's view of a task. The description is validated with its edges trimmed, so the record
 * can still carry edge newlines that would split a footer row; shape the label here, once. The
 * label is stored whole: every footer row truncates to the terminal width at render, so a capture
 * cut here would clip wide terminals and double-truncate narrow ones. This is the one boundary
 * every producer's label crosses — bash descriptions are control-checked, bg_watch's are not —
 * so terminal escapes and other controls die here, not at the 30th code point as before. */
/** tmux's default prefix eats the first Ctrl+B (double-press sends it through). */
export const bgHintText = (tmux: boolean): string =>
	tmux ? "Ctrl+B Ctrl+B to run in background" : "Ctrl+B to run in background";

/** Render-boundary redaction: credentials never print where this extension
 * draws text — rows, tails, dock labels, notifications, toasts. Redaction
 * happens before any width cut, so a truncated preview cannot expose a
 * password prefix. Tool inputs, delivered notification payloads, and the
 * session file keep the originals. */
export function redactSecrets(text: string): string {
	return text
		.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s@\/]+@[^\s"']+/g, (url) => `${url.split("://")[0]}://<redacted>`)
		.replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{36,}(?![A-Za-z0-9_-])/g, "<redacted>");
}

/** The one sanitizer every dock label crosses — the footer rows here and the
 * subagent-run rows subagent-dock publishes: CSI/OSC/charset/DCS escapes and
 * other control characters become spaces, runs collapse to one, edges trim.
 * Terminal escapes must die here, not at a width cut, or they corrupt the row. */
export function dockLabel(text: string): string {
	return redactSecrets(text
		.replace(/\x1b\[[0-9:;<=>?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b[()][0-9A-B]/g, "")
		.replace(/\x1b[P^_][\s\S]*?(?:\x1b\\|\x07)/g, "")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/ +/g, " ").trim());
}

export function dockTask(task: BgTask): RunningBgTask {
	const label = dockLabel(task.description ?? task.command);
	return {
		id: task.id,
		label,
		startedAt: task.startedAt,
		state: task.state,
	};
}

type BgState = "running" | "stopping" | "completed" | "failed" | "killed" | "matched";
type CallState = "foreground" | "detached" | "finished";

interface BgTask {
	id: string;
	command: string;
	description?: string;
	cwd: string;
	pid: number;
	logPath: string;
	startedAt: number;
	executionStartedAt?: number;
	finishedAt?: number;
	bytes: number;
	state: BgState;
	exit?: { code?: number; signal?: number };
	notified: boolean;
	/** Set on a watch: the pattern whose non-match an exit should report. */
	watchPattern?: string;
	/** The process still exists, whatever the task state (a matched watch
	 * can keep running; `matched` is a notification state, not liveness). */
	processAlive: boolean;
	/** A stall warning fired; terminal notifications still get through. */
	stallNotified: boolean;
	/** bg_kill asked for this task's death: its exit is a kill, not a failure. */
	killRequested: boolean;
	[Symbol.for("pi.bash-background.poll-key")]?: string;
}

const FINAL_STATES: ReadonlySet<BgState> = new Set(["completed", "failed", "killed"]);

interface NoticeMessage {
	customType: "bg-task-notification";
	details: { id: string; label: string; state: BgState; summary: string };
	content: string;
	display: true;
}


function exitText(exit: NonNullable<BgTask["exit"]>): string {
	return String(exit.code ?? `signal ${exit.signal ?? "unknown"}`);
}

/** One foreground bash call moving through the proxy. */
interface ActiveCall {
	toolCallId: string;
	command: string;
	description?: string;
	state: CallState;
	logPath: string;
	logFd: number;
	startedAt: number;
	executionStartedAt?: number;
	bytes: number;
	/** Resolves the promise the core tool awaits; only once. */
	settleOuter: ((value: { exitCode: number | null }) => void) | null;
	innerPromise: Promise<{ exitCode: number | null }>;
	controller: AbortController;
	execStarted: boolean;
	/** The shell's pid, for graceful kills after a detach. */
	childPid?: number;
	/** Woken by the budget timer or a detach shortcut; carries why, for the notice. */
	detachRequested: Promise<"budget" | "user">;
	/** requestDetach that already ran returns false, so a second key press
	 * neither double-counts nor double-notifies. */
	requestDetach: () => boolean;
	/** The foreground stall watcher fired; carried into the task so the
	 * post-detach watcher stays quiet. */
	stallNotified: boolean;
	/** The delayed hint is rendered beside this foreground call. */
	hintRequested: boolean;
	/** Becomes the task once detached. */
	task?: BgTask;
}

const parameters = {
	type: "object",
	properties: {
		command: { type: "string", description: "The command to execute" },
		timeout: { type: "number", description: "Optional timeout in seconds" },
		description: {
			type: "string",
			description:
				"Clear, concise description of what this command does in active voice, 5-10 words. Shown to the user above the command. Examples: 'List files in current directory', 'Run the workspace test suite'.",
		},
		run_in_background: {
			type: "boolean",
			description:
				"Set to true to run this command in the background from the start. Use when the command is known to take more than a few seconds: the call returns at once with a task id and a log file, and a completion notification arrives when it exits.",
		},
	},
	required: ["command"],
	additionalProperties: false,
} as const;

function tailBytes(path: string, bytes: number): string {
	const fd = openSync(path, "r");
	try {
		const size = fstatSync(fd).size;
		const start = Math.max(0, size - bytes);
		const buffer = Buffer.alloc(size - start);
		readSync(fd, buffer, 0, buffer.length, start);
		return buffer.toString("utf8");
	} finally {
		closeSync(fd);
	}
}

/** Claude's heuristic, simplified: a quiet tail that ends like a prompt. */
function looksLikePrompt(text: string): boolean {
	const tail = text.slice(-STALL_TAIL_BYTES);
	const lastLine = tail.slice(tail.lastIndexOf("\n") + 1).trimEnd();
	return /([:>?]\s*$|\?\s*\[y\/n\]\s*:?\s*$|%\s*$|#\s*$|\$\s*$)/.test(lastLine);
}

/** The one live-tail shaper both bash surfaces read. Strip terminal
 * control sequences, not only SGR: erase-line and cursor CSI (\x1b[K,
 * \x1b[?25l), OSC payloads, and lone escapes would otherwise leak as
 * visible garbage. CRLF is a line ending, not an overwrite (normalized
 * before the carriage-return rule); a carriage return overwrites a line,
 * so only its last segment survives; other control characters become
 * spaces. */
function streamableTail(text: string): string[] {
	return text
		.replace(/\r\n/g, "\n")
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
		.replace(/\x1b./g, "")
		.split("\n")
		.map((line) => {
			const segments = line.split("\r");
			return segments[segments.length - 1];
		})
		.map((line) => line.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ").trimEnd())
		.filter((line) => line.trim());
}

export default function bashBackground(pi: ExtensionAPI) {
	mkdirSync(LOG_DIR, { recursive: true });
	const tasks = new Map<string, BgTask>();
	const active = new Map<string, ActiveCall>();
	const callRequestDetachers = new Map<string, (value: "budget" | "user") => void>();
	/** Carries the ActiveCall from execute() into the proxy exec(), across
	 * any awaits in the core tool's prefix. */
	const callContext = new AsyncLocalStorage<ActiveCall>();
	const local = createLocalBashOperations();
	let counter = 0;
	/** Between agent_start and agent_settled, notifications steer into
	 * the running turn; they are never held for settle. */
	let agentRunning = false;
	/** One redraw per running bash call, keyed by toolCallId: every partial
	 * render replaces its entry, so the ticker cannot multiply them. */
	const redrawHints = new Map<string, () => void>();
	let hintTicker: NodeJS.Timeout | undefined;
	let stopTerminalInput: (() => void) | undefined;
	let notifyUser: ((message: string) => void) | undefined;
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || hintTicker) return;
		notifyUser = (message) => ctx.ui.notify(message);
		hintTicker = setInterval(() => {
			for (const redraw of redrawHints.values()) redraw();
		}, 250);
		hintTicker.unref();
		stopTerminalInput?.();
		stopTerminalInput = ctx.ui.onTerminalInput((data) => {
			if (isKeyRelease(data)) return undefined;
			if (!matchesKey(data, "ctrl+b") || !detachAllForeground()) return undefined;
			return { consume: true };
		});
	});
	pi.on("session_shutdown", () => {
		clearInterval(hintTicker);
		hintTicker = undefined;
		redrawHints.clear();
		stopTerminalInput?.();
		stopTerminalInput = undefined;
		agentRunning = false;
	});

	function nextTaskId(): string {
		counter += 1;
		return `bg-${counter}`;
	}

	/** Terminal notifications: one per task, deduplicated. */
	function notify(task: BgTask, summary: string, lastOutput?: string): void {
		if (task.notified) return;
		task.notified = true;
		sendNotification(task, summary, lastOutput);
	}

	function sendNotification(task: BgTask, summary: string, lastOutput?: string, displayTail?: string): void {
		const duration = Math.round((Date.now() - task.startedAt) / 1000);
		const parts = [
			`<bg-task-notification>`,
			`<id>${task.id}</id>`,
			`<command>${task.command}</command>`,
			`<status>${task.state}</status>`,
			task.exit ? `<exit>${exitText(task.exit)}</exit>` : "",
			`<duration>${duration}s</duration>`,
			`<log>${task.logPath}</log>`,
			`<summary>${summary}</summary>`,
			`</bg-task-notification>`,
		];
		if (lastOutput !== undefined) parts.push(`Last output:\n${lastOutput.trimEnd()}`);
		const message: NoticeMessage = {
			customType: "bg-task-notification",
			// tailPreview is the display twin of the raw tail: redaction needs the
			// whole string, because a width cut can split the very URL it hides.
			details: { id: task.id, label: task.description ?? "Background command", state: task.state, summary,
				...(lastOutput !== undefined ? { tailPreview: redactSecrets(displayTail ?? lastOutput).slice(-400).trimEnd() } : {}) },
			content: parts.filter(Boolean).join("\n"),
			display: true,
		};
		// Steer into the running turn: a notice held for settle would never
		// arrive while the agent keeps calling tools, so a waiting agent
		// could suppress the very signal it waits for. triggerTurn must be
		// true: with false, pi defers the message to end of turn even with
		// deliverAs steer, which is the same trap. A redundant notice is
		// recoverable; a suppressed one is not.
		deliver(message, agentRunning ? "steer" : "followUp");
	}

	function deliver(message: NoticeMessage, mode: "steer" | "followUp"): void {
		try {
			pi.sendMessage(message, { triggerTurn: true, deliverAs: mode });
		} catch {
			// The session was replaced, reloaded or shut down: there is no
			// one left to notify, and a throw here would kill the process.
		}
	}

	pi.on("agent_start", () => {
		agentRunning = true;
	});
	pi.on("agent_settled", () => {
		agentRunning = false;
	});

	/** The foreground twin of watchStall: with a 120s budget, a command
	 * blocked on a tty prompt would otherwise stay silent until long after
	 * the auto-detach. */
	function watchForegroundStall(call: ActiveCall): void {
		const started = call.bytes;
		const timer = setInterval(() => {
			if (call.state !== "foreground") {
				clearInterval(timer);
				return;
			}
			if (call.bytes !== started) {
				watchForegroundStall(call);
				clearInterval(timer);
				return;
			}
			const tail = tailBytes(call.logPath, STALL_TAIL_BYTES);
			if (looksLikePrompt(tail) && !call.stallNotified) {
				call.stallNotified = true;
				notifyUser?.(redactSecrets(`"${call.description ?? redactSecrets(call.command).slice(0, 40)}" appears to be waiting for interactive input (Ctrl+B to background it)`));
				clearInterval(timer);
			}
		}, STALL_CHECK_MS);
		timer.unref?.();
	}

	function watchStall(task: BgTask): void {
		const started = task.bytes;
		const timer = setInterval(() => {
			if (!task.processAlive) {
				clearInterval(timer);
				return;
			}
			if (task.bytes !== started) {
				watchStall(task);
				clearInterval(timer);
				return;
			}
			const tail = tailBytes(task.logPath, STALL_TAIL_BYTES);
			if (looksLikePrompt(tail) && !task.stallNotified) {
				// A stall warning must not consume the completion
				// notification: it carries its own one-shot flag.
				task.stallNotified = true;
				sendNotification(
					task,
					`"${task.description ?? task.command.slice(0, 40)}" appears to be waiting for interactive input`,
					tail.slice(-400),
					tail,
				);
				clearInterval(timer);
			}
		}, STALL_CHECK_MS);
		timer.unref?.();
	}

	function startBackground(command: string, description: string | undefined, cwd: string): string {
		const id = nextTaskId();
		return spawnLogged(command, description, cwd, () => id).id;
	}

	/** Spawn detached with piped output teed into the log by us, so both
	 * the byte counter and any matcher see every chunk. */
	function spawnLogged(
		command: string,
		description: string | undefined,
		cwd: string,
		assignId: () => string,
		onChunk?: (task: BgTask, chunk: Buffer) => void,
	): { id: string; task: BgTask } {
		const id = assignId();
		const logPath = join(LOG_DIR, `${Date.now()}-${id}.log`);
		const logFd = openSync(logPath, "a");
		const child = spawn(resolveShell(), ["-c", command], {
			cwd,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const task: BgTask = {
			id,
			command,
			description,
			cwd,
			pid: child.pid ?? -1,
			logPath,
			startedAt: Date.now(),
			bytes: 0,
			state: "running",
			notified: false,
			processAlive: true,
			stallNotified: false,
			killRequested: false,
		};
		tasks.set(id, task);
		const tee = (chunk: Buffer): void => {
			task.bytes += chunk.length;
			try {
				writeSync(logFd, chunk);
			} catch {
				// A full disk must not kill the watcher.
			}
			onChunk?.(task, chunk);
		};
		child.stdout?.on("data", tee);
		child.stderr?.on("data", tee);
		let logClosed = false;
		const closeLogOnce = (): void => {
			if (logClosed) return;
			logClosed = true;
			try {
				closeSync(logFd);
			} catch {
				// Already closed elsewhere.
			}
		};
		// `close`, not `exit`: the pipes drain after exit, and the log must
		// stay open until they have, or late output is lost or worse.
		child.on("close", (code, signal) => {
			closeLogOnce();
			task.processAlive = false;
			task.finishedAt ??= Date.now();
			task.exit = { code: code ?? undefined, signal: signal ?? undefined };
			const matched = task.state === "matched";
			task.state = signal || task.killRequested ? "killed" : code === 0 ? "completed" : "failed";			const tail = tailBytes(task.logPath, NOTIFY_TAIL_BYTES);
			const summary = signal
				? `killed by signal ${signal}`
				: task.killRequested && (code ?? 0) > 128
					? `killed on request (exit code ${code})`
					: code === 0
					? matched
						? `completed after ${JSON.stringify(task.watchPattern)} matched`
						: task.watchPattern
							? `completed without ${JSON.stringify(task.watchPattern)} ever matching`
							: "completed successfully"
					: `failed with exit code ${code}`;
			notify(task, summary, tail);
		});
		// A spawn that never was (no such shell, a gone cwd) must fail the
		// task, not the host process.
		child.on("error", (error) => {
			task.processAlive = false;
			task.finishedAt ??= Date.now();
			task.state = "failed";
			notify(task, `could not start: ${error.message}`);
			closeLogOnce();
		});
		child.unref();
		watchStall(task);
		return { id, task };
	}

	/** The shell the foreground backend would pick, so a backgrounded
	 * command keeps the same command language. */
	function resolveShell(): string {
		if (existsSync("/bin/bash")) return "/bin/bash";
		// pi's own resolver: /bin/bash, then bash on PATH, then sh. The
		// login shell is never used, so background commands keep the
		// foreground command language on every host.
		for (const dir of (process.env.PATH ?? "").split(":")) {
			if (dir && existsSync(join(dir, "bash"))) return join(dir, "bash");
		}
		return "/bin/sh";
	}

	/** The proxy operations: pi's local execution behind our controller. */
	const proxyOps: BashOperations = {
		exec: (command, cwd, options) => {
			const call = callContext.getStore() ?? null;
			if (call) {
				call.execStarted = true;
				call.executionStartedAt ??= Date.now();
			}
			const controller = new AbortController();
			// A call cancelled before this point must not start its command:
			// forward an already-aborted signal synchronously, or the fresh
			// controller below hides the cancellation from the backend.
			if (options.signal?.aborted && call?.state === "foreground") {
				controller.abort();
			}
			// The shell's pid, written by a prepended line, lets bg_kill stop
			// a detached call with the advertised TERM-then-KILL grace
			// instead of an immediate abort-kill.
			const pidPath = call ? `${call.logPath}.pid` : null;
			const pidCommand = pidPath
				? `printf %s $$ > '${pidPath.replace(/'/g, "'\\''")}'; ${command}`
				: command;
			if (pidPath) {
				const readPid = (attempts: number): void => {
					try {
						const pid = Number.parseInt(tailBytes(pidPath, 16).trim(), 10);
						if (Number.isSafeInteger(pid) && pid > 0) {
							call!.childPid = pid;
							if (call!.task) call!.task.pid = pid;
							return;
						}
					} catch {
						// Not written yet.
					}
					if (attempts > 0) {
						const timer = setTimeout(() => readPid(attempts - 1), 50);
						timer.unref?.();
					}
				};
				readPid(20);
			}
			options.signal?.addEventListener("abort", () => {
				if (call?.state === "foreground") controller.abort();
			});
			return new Promise((resolveOuter, rejectOuter) => {
				const inner = local.exec(pidCommand, cwd, {
					onData: (data) => {
						if (call) {
							call.bytes += data.length;
							if (call.task) call.task.bytes = call.bytes;
							try {
								writeSync(call.logFd, data);
							} catch {
								// A full disk must not kill the command.
							}
						}
						// Once detached the core tool has finalized: feed it
						// nothing more; the log keeps everything.
						if (!call || call.state === "foreground") options.onData(data);
					},
					// The caller's timeout stays the caller's deadline, even
					// after a detach: silently cancelling it would change the
					// command's contract.
					timeout: options.timeout,
					env: options.env,
					signal: controller.signal,
				});
				if (call) {
					call.innerPromise = inner;
					call.settleOuter = resolveOuter;
					call.controller = controller;
				}
				// detach() wakes the core with exitCode null, which core reports as
				// "Command terminated without an exit code". That is the handshake,
				// not the command's outcome: `inner` keeps observing the shell and
				// delivers its real exit code or timeout when the process ends.
				const settled = (result: { exitCode: number | null }): void => {
					if (call) finishCall(call, result.exitCode);
					resolveOuter(result);
				};
				inner.then(
					(result) => settled(result),
					(error) => {
						// A detached call already returned its handoff result to core;
						// the task still ends with the error's own reason below.
						const detached = call?.state === "detached";
						const timeoutSeconds = /^timeout:(.+)$/.exec(
							error instanceof Error ? error.message : String(error),
						)?.[1];
						if (call) {
							finishCall(
								call,
								null,
								timeoutSeconds === undefined ? undefined : `exceeded its ${timeoutSeconds}s timeout`,
							);
						}
						if (detached) resolveOuter({ exitCode: null });
						else rejectOuter(error);
					},
				);
			});
		},
	};

	function finishCall(call: ActiveCall, exitCode: number | null, failureSummary?: string): void {
		if (call.state === "finished") return;
		call.state = "finished";
		active.delete(call.toolCallId);
		// End liveness before log I/O: log failures must not retain a dead task.
		if (call.task) {
			call.task.processAlive = false;
			call.task.finishedAt ??= Date.now();
		}
		try {
			closeSync(call.logFd);
		} catch {
			// Cleanup can also follow an already-closed log.
		}
		if (!call.task) {
			try {
				unlinkSync(call.logPath);
			} catch {
				// Already gone.
			}
			return;
		}
		const task = call.task;
		task.exit = { code: exitCode ?? undefined };
		task.state = task.killRequested ? "killed" : exitCode === 0 ? "completed" : "failed";
		let tail: string;
		try {
			tail = tailBytes(task.logPath, NOTIFY_TAIL_BYTES);
		} catch {
			tail = "Output log unavailable.";
		}
		notify(
			task,
			task.killRequested ? "killed on request" : failureSummary ??
				(exitCode === 0 ? "completed successfully" : `failed with exit code ${exitCode}`),
			tail,
		);
	}

	/** Convert a foreground call into a background task, in place. */
	function detach(call: ActiveCall): BgTask | null {
		if (call.state !== "foreground") return null;
		call.state = "detached";
		const id = nextTaskId();
		const logPath = join(LOG_DIR, `${Date.now()}-${id}.log`);
		closeSync(call.logFd);
		renameSync(call.logPath, logPath);
		const task: BgTask = {
			id,
			command: call.command,
			description: call.description,
			cwd: process.cwd(),
			// The proxy's child is alive and its pid, when captured, is
			// call.childPid: bg_kill, the footer and stall watching all
			// read these.
			pid: call.childPid ?? -1,
			logPath,
			startedAt: call.startedAt,
			executionStartedAt: call.executionStartedAt,
			bytes: call.bytes,
			state: "running",
			notified: false,
			processAlive: true,
			stallNotified: call.stallNotified,
			killRequested: false,
		};
		tasks.set(id, task);
		call.task = task;
		backgroundTimings.set(call.toolCallId, task);
		// Reopen the renamed log so streaming continues into it.
		call.logFd = openSync(logPath, "a");
		// Wake the core tool without killing the child: the real signal is
		// no longer forwarded, so the child outlives the call.
		call.settleOuter?.({ exitCode: null });
		call.settleOuter = null;
		watchStall(task);
		return task;
	}

	/** Tool calls of one assistant message run in parallel, so several
	 * foreground calls can exist at once; only detaching all of them lets
	 * the turn continue. */
	function detachAllForeground(): number {
		let count = 0;
		for (const call of active.values()) {
			if (call.state !== "foreground") continue;
			if (call.requestDetach()) count++;
		}
		if (count > 0) notifyUser?.(`Moved ${count} running command${count === 1 ? "" : "s"} to the background`);
		return count;
	}

	// Ctrl+B works only while a foreground call exists, preserving cursor-left
	// at other times. Ctrl+Shift+B remains as an explicit alternative.
	pi.registerShortcut("ctrl+shift+b", {
		description: "Move all running foreground bash commands to the background",
		handler: () => detachAllForeground(),
	});

	function isBareSleep(command: string): boolean {
		return /^\s*sleep\s+\d+(\.\d+)?\s*$/.test(command);
	}

	const original = createBashToolDefinition(process.cwd(), { operations: proxyOps });

	const builtInRenderers = Object.fromEntries([
		createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition,
		createGrepToolDefinition, createFindToolDefinition, createLsToolDefinition,
	].map(create => {
		const definition = create(process.cwd());
		return [definition.name, definition];
	}));

	/** Pi passes a renderer the component it returned last, and the built-in
	 * renderers reuse it (`lastComponent ?? new Container()`, then `clear()`).
	 * After a collapsed render that component is one of ours, which has no
	 * such methods, so a delegate gets none and builds its own. */
	function forDelegate<T extends { lastComponent?: unknown }>(context: T): T {
		return { ...context, lastComponent: undefined };
	}

	function renderBashCall(
		args: { command?: unknown; description?: unknown },
		theme: { fg: (token: string, text: string) => string; bold: (text: string) => string },
		expanded = false,
		cwd?: string,
		manualHint = false,
		// undefined leaves the description as written; see tenseVerb.
		running?: boolean,
	): Component {
		const description = tenseVerb(redactSecrets(typeof args.description === "string" ? args.description : "bash").replace(/\s+/g, " ").trim(), running);
		const command = redactSecrets(typeof args.command === "string" ? args.command : "");
		if (expanded) {
			const lines = [description, `  ⎿ $ ${command}`];
			if (cwd) lines.push(`  ⎿ cwd ${cwd}`);
			return new Text(lines.join("\n"), 0, 0);
		}
		const preview = briefCommand(command);
		return {
			render(width) {
				if (width <= 0) return [];
				const label = theme.fg("toolTitle", boldVerb(theme, description));
				const budget = Math.min(80, width - visibleWidth(label) - 3);
				const brief = preview.toLowerCase() === description.toLowerCase()
					? "" : stripTerminalSequences(truncateToWidth(preview, budget, "…"));
				return [
					truncateToWidth(label + (brief ? theme.fg("dim", ` (${brief})`) : ""), width),
					...(manualHint ? [truncateToWidth(theme.fg("dim", `  ${bgHintText(Boolean(process.env.TMUX))}`), width)] : []),
				];
			},
			invalidate() {},
		};
	}

	function briefCommand(command: string): string {
		const lines = command.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
		return lines.length > 1 ? `${lines[0]} …` : lines[0] ?? "";
	}

	function editLineSummary(diff: string): string | undefined {
		const summary = formatChangeCounts(countDiffRuns(diff));
		return summary || (diff.trim() ? undefined : "no line changes");
	}

	/// The numbered display diff between a file's previous text and the new
	/// one, in the edit tool's format so one renderer serves both. Context is
	/// trimmed to three lines around each change; a diff too large to compute
	/// is absent rather than approximate.
	function writeDiffText(oldText: string, newText: string): string | undefined {
		// A single trailing newline is the file's last line ending, not a line
		// of content: both sides drop it, so a newline-only change shows none.
		const splitLines = (text: string) => {
			if (text === "") return [];
			const lines = text.split("\n");
			if (lines.length > 1 && lines.at(-1) === "") lines.pop();
			return lines;
		};
		const oldLines = splitLines(oldText);
		const newLines = splitLines(newText);
		if (oldLines.length * newLines.length > 4_000_000) return undefined;
		const width = newLines.length + 1;
		const lengths = new Uint32Array((oldLines.length + 1) * width);
		for (let i = oldLines.length - 1; i >= 0; i--) {
			for (let j = newLines.length - 1; j >= 0; j--) {
				lengths[i * width + j] = oldLines[i] === newLines[j]
					? lengths[(i + 1) * width + j + 1] + 1
					: Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
			}
		}
		const pad = String(Math.max(oldLines.length, newLines.length)).length;
		const number = (n: number) => String(n).padStart(pad, " ");
		const lines: string[] = [];
		let i = 0;
		let j = 0;
		let oldNumber = 1;
		let newNumber = 1;
		while (i < oldLines.length && j < newLines.length) {
			if (oldLines[i] === newLines[j]) {
				lines.push(` ${number(oldNumber)} ${oldLines[i]}`);
				i++;
				j++;
				oldNumber++;
				newNumber++;
			} else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
				lines.push(`-${number(oldNumber)} ${oldLines[i]}`);
				i++;
				oldNumber++;
			} else {
				lines.push(`+${number(newNumber)} ${newLines[j]}`);
				j++;
				newNumber++;
			}
		}
		for (; i < oldLines.length; i++, oldNumber++) lines.push(`-${number(oldNumber)} ${oldLines[i]}`);
		for (; j < newLines.length; j++, newNumber++) lines.push(`+${number(newNumber)} ${newLines[j]}`);
		const isChange = (line: string) => line.startsWith("-") || line.startsWith("+");
		const kept = lines.filter((line, index) =>
			isChange(line) || lines.some((other, distance) => Math.abs(distance - index) <= 3 && isChange(other)));
		return kept.join("\n");
	}

	/// A write's previous text, bounded, so a huge file never blocks the
	/// write it feeds. Binary and unreadable files have no diff.
	function boundedReadText(path: string): string | undefined {
		try {
			const descriptor = openSync(path, "r");
			try {
				const size = fstatSync(descriptor).size;
				if (size > 512 * 1024) return undefined;
				const buffer = Buffer.alloc(size);
				readSync(descriptor, buffer, 0, size, 0);
				const text = buffer.toString("utf8");
				return text.includes("\0") ? undefined : text;
			} finally {
					closeSync(descriptor);
			}
		} catch {
			return undefined;
		}
	}

	// Read-only inspection commands are probes like read/grep/find: a live row
	// while they run, nothing when they finish. The classifier is deliberately
	// conservative — anything that can write, execute code, or substitute a
	// command keeps its permanent row.
	const READ_ONLY_COMMANDS = new Set([
		"cat", "head", "tail", "less", "more", "rg", "grep", "ls", "find", "pwd",
		"wc", "stat", "file", "du", "df", "which", "type", "whoami", "date",
		"uname", "echo", "printf", "sort", "cut", "column", "tree",
		"jq", "bat", "true", "test", "[", "man", "cd", "shasum", "md5sum",
		// NOT uniq: its second operand is an output file (uniq in.txt out.txt).
	]);
	const READ_ONLY_GIT = new Set([
		"status", "log", "diff", "show", "blame", "shortlog", "describe", "rev-parse",
	]);
	// `git tag` and `git remote` only list when nothing follows the
	// subcommand: `git tag v1` creates one, `git remote add origin …` writes
	// the config.
	const READ_ONLY_GIT_BARE = new Set(["remote", "tag"]);

	function commandName(token: string): string {
		const name = token.split("/").pop() ?? token;
		return name;
	}

	// gh reads are probes like grep: they vanish when they succeed. Anything
	// that changes GitHub state (merge, comment, create, rerun) keeps its row.
	const READ_ONLY_GH = new Map([
		["pr", new Set(["view", "list", "diff", "checks", "status"])],
		["issue", new Set(["view", "list", "status"])],
		["run", new Set(["view", "list", "watch"])],
		["repo", new Set(["view"])],
		["release", new Set(["view", "list"])],
		["label", new Set(["list"])],
		["milestone", new Set(["list"])],
		["search", new Set(["prs", "issues", "repos", "code", "commits"])],
		["auth", new Set(["status"])],
		["workflow", new Set(["view", "list"])],
	]);
	// `gh api` reads only with a GET (or default) method and no field or
	// input flag; pflag's attached and clustered forms all count as evidence.
	function readOnlyGh(tokens: string[]): boolean {
		let index = 0;
		const positional: string[] = [];
		while (index < tokens.length) {
			const token = tokens[index];
			if (token === "-R" || token === "--repo" || token === "--hostname") { index += 2; continue; }
			if (token === "-X" || token === "--method") {
				if ((tokens[index + 1] ?? "").toUpperCase() !== "GET") return false;
				index += 2; continue;
			}
			if (/^--/.test(token) || /^-[^-]/.test(token)) { index += 1; continue; }
			positional.push(token);
			index += 1;
		}
		if (!positional.length) return false;
		const [group, sub] = positional;
		if (group === "api") {
			// pflag accepts --method=DELETE, -XDELETE and -ftitle=x; attached
			// values must count as method or body evidence, or a write hides.
			const method = tokens.some((token, i) => {
				if (token === "-X" || token === "--method") return (tokens[i + 1] ?? "").toUpperCase() !== "GET";
				if (/^-X.+/.test(token)) return token.slice(2).toUpperCase() !== "GET";
				if (/^--method=.+/.test(token)) return token.slice(9).toUpperCase() !== "GET";
				// pflag clusters short flags: -iXDELETE is --include + method.
				const cluster = /^-([^-]+)X(.*)$/.exec(token);
				if (cluster) return (cluster[2] || (tokens[i + 1] ?? "")).toUpperCase() !== "GET";
				return false;
			});
			const body = tokens.some(token => /^-[a-zA-Z]*[fF]/.test(token) || /^--(?:field|raw-field|input)(?:=|$)/.test(token));
			return !method && !body;
		}
		return READ_ONLY_GH.get(group)?.has(sub ?? "") === true;
	}

	function readOnlySegment(segment: string): boolean {
		// Redirections, heredoc-to-file forms, command substitution and
		// backticks all escape the allowlist: keep the row.
		if (/[>]/.test(segment) || /\$\(/.test(segment) || segment.includes("`") || segment.includes("<(")) return false;
		const tokens = segment.trim().split(/\s+/).filter(Boolean);
		while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
		if (!tokens.length) return false;
		const name = commandName(tokens[0]);
		// Quotes, parameter, brace and pathname expansion hide flags from a
		// whitespace tokenizer ('--method=DELETE', $F, {-X,DELETE}, -?DELETE);
		// until classification is shell-aware, any of these metacharacters in a
		// gh segment keeps its row.
		if (name === "gh") return !/['"\\${}*?[\]]/.test(segment) && readOnlyGh(tokens.slice(1));
		if (name === "git") {
			let index = 1;
			let subcommand = "";
			while (index < tokens.length) {
				const token = tokens[index];
				if (token === "-C") { index += 2; continue; }
				if (token.startsWith("-")) { index += 1; continue; }
				subcommand = token;
				break;
			}
			// `git diff --output=changes.patch` writes a patch file; so do
			// `log` and `show` with the same option.
			if (/--output(=|\s|$)/.test(segment)) return false;
			if (READ_ONLY_GIT.has(subcommand)) return true;
			if (READ_ONLY_GIT_BARE.has(subcommand)) {
				const tail = tokens.slice(index + 1);
				// An explicit listing flag makes any pattern that follows a
				// selector: `git tag -l "v*"` reads.
				if (tail.some(token => token === "-l" || token === "--list" || token === "-n")) return true;
				return tail.every(token => token.startsWith("-"));
			}
			return false;
		}
		if (name === "sed") {
			// i edits in place; BSD sed (macOS) also edits in place on I.
			if (tokens.some(token => /^-[A-Za-z]*[iI]/.test(token))) return false;
			// A script file's contents are unknown: it may write.
			if (/(^|\s)(--file(=|\s|$)|-[a-zA-Z]*f)/.test(segment)) return false;
			// A `w` or `e` at command position — glued to an address as in
			// `1,5w`, a standalone letter, or ending the script — writes a
			// file or runs a command.
			return !tokens.slice(1).some(token => !token.startsWith("-")
				&& (/\b[we]\b/.test(token) || /[we]'?"?$/.test(token)));
		}
		if (name === "find") {
			return !/-\-?(delete|exec|execdir|ok|okdir|fls|fprint|fprintf|fprint0)\b/.test(segment);
		}
		if (name === "sort") {
			// -o may attach its file or hide inside a short-flag cluster.
			return !/(^|\s)(--output(=|\s|$)|-[a-zA-Z]*o)/.test(segment);
		}
		if (name === "tree") {
			return !/(^|\s)(--output(=|\s|$)|-o)/.test(segment);
		}
		return READ_ONLY_COMMANDS.has(name);
	}

	function readOnlyInspection(command: string): boolean {
		if (!command.trim()) return false;
		return silenceOutput(command).split(/\|\||&&|;|\||\n|&/).every(segment => !segment.trim() || readOnlySegment(segment));
	}

	/** Output silencing writes nothing: drop `>/dev/null`-style redirects and
	 * bare fd duplication (`2>&1`) before the split, so they neither trip the
	 * redirect escape nor the `&` splitter. Every other redirection still
	 * escapes readOnlySegment. */
	function silenceOutput(command: string): string {
		return command
			.replace(/\d*>>?\s*\/dev\/null\b/g, " ")
			.replace(/\d?>>&\d\b/g, " ");
	}

	// With `bashRows` at its default, a successful foreground command leaves no row unless
	// it is a recognised change. A change redirects to a file, names a file verb,
	// installs or publishes a package, or sends a write to the network; for a
	// command the allowlist knows, what it does not clear may write. Anything
	// else is a run: a script that changes state behind a run's name is the
	// accepted loss. A detached task keeps its row, with its outcome.
	const FILE_VERBS = /^(?:mv|cp|rm|rmdir|mkdir|touch|ln|chmod|chown|chgrp|install|truncate|dd|tee|split|rsync|scp)$/;
	const PACKAGE_WRITES = /^(?:install|add|remove|rm|uninstall|un|i|up|update|upgrade|publish|link|unlink|init|create|delete|purge|get|services|tap|untap|tidy|sync)$/;
	// A prefix hands the command to the verb that follows it.
	const THROUGH = new Set(["sudo", "env", "time", "nohup", "command", "xargs"]);
	function changeSegment(segment: string): boolean {
		const tokens = segment.trim().split(/\s+/).filter(Boolean);
		while (tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]) || THROUGH.has(commandName(tokens[0])))) tokens.shift();
		const name = commandName(tokens[0] ?? "");
		if (FILE_VERBS.test(name)) return true;
		if (READ_ONLY_COMMANDS.has(name) || /^(?:git|gh|sed|find|sort|tree)$/.test(name)) return !readOnlySegment(tokens.join(" "));
		if (/^(?:pip[0-9.]*|npm|pnpm|yarn|bun|cargo|brew|apt|apt-get|gem|go|uv|conda)$/.test(name)) {
			return tokens.slice(1, 3).some(token => PACKAGE_WRITES.test(token));
		}
		if (name === "curl" || name === "wget") {
			// A body, an upload, or an output file is a write, and so is a method other than
			// GET. An attached method value (-XGET, -iXDELETE) is not part of a flag cluster.
			const flags = tokens.map(token => /^-[a-zA-Z]*X[A-Za-z]+$/.test(token) ? `-${token.slice(1, token.indexOf("X"))}` : token);
			if (flags.some(token => /^-[a-zA-Z]*[dFToO]$/.test(token) || /^--(?:data|json|form|upload-file|post-data|post-file|output)(?:=|$)/.test(token))) return true;
			const methods = tokens.flatMap((token, index) => {
				const attached = /^-[a-zA-Z]*X(.+)$/.exec(token) ?? /^--(?:method|request)=(.*)$/.exec(token);
				return attached ? [attached[1]] : /^-[a-zA-Z]*X$/.test(token) || token === "--method" || token === "--request" ? [tokens[index + 1] ?? ""] : [];
			});
			return methods.length > 0 && !methods.every(method => /^GET$/i.test(method));
		}
		return /(?:^|\s)-m\s+pip[0-9.]*\s+(?:install|uninstall)\b/.test(segment);
	}
	function bashChange(command: string): boolean {
		return silenceOutput(command).split(/\|\||&&|;|\||\n|&/).some(segment => segment.includes(">") || changeSegment(segment));
	}

	// `"bashRows": "all"` in settings.json keeps a row for every finished command; the default
	// keeps one for a change or a failure only. Read when a row is drawn, not at load: pi refuses
	// getSettings() while an extension loads, and a reload draws its rows before session_start.
	const keepRunRows = () => (pi.getSettings() as { bashRows?: string }).bashRows === "all";
	/** A finished, successful foreground bash call that leaves no row. */
	function rowVanishes(command: string): boolean {
		return readOnlyInspection(command) || (!keepRunRows() && !bashChange(command));
	}

	const backgroundTimings = new Map<string, { id?: string; startedAt: number; executionStartedAt?: number; finishedAt?: number; processAlive: boolean; state?: BgState; exit?: { code?: number; signal?: number } }>();

	/// What one codemode run changed through nested edit and write calls:
	/// those calls add no transcript rows of their own, so this aggregate is
	/// the only visible trace, and the run's row persists to carry it.
	const nestedEdits = new Map<string, { added: number; removed: number; changed: number; files: Set<string> }>();
	const renderedBackgroundOutcomes = new Set<string>();

	function backgroundElapsed(toolCallId: string | undefined): string {
		const task = toolCallId ? backgroundTimings.get(toolCallId) : undefined;
		return task ? taskElapsed(task) : "";
	}

function taskElapsed(task: BgTask): string {
		if (!task.processAlive && task.finishedAt === undefined) return "";
		const seconds = Math.max(0, Math.floor(((task.finishedAt ?? Date.now()) - (task.executionStartedAt ?? task.startedAt)) / 1000));
		const minutes = Math.floor(seconds / 60);
		return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
	}

	/** A detached task's part of a row: its id, a state word only where the
	 * row's icon does not already say it, the elapsed time, and the exit. A
	 * row without the header's spinner (`iconless`) also says "Running". */
	function backgroundTag(task: BgTask, iconless = false): string {
		const state = task.processAlive
			? task.state === "stopping" ? "Stopping" : task.state === "matched" ? "Matched" : iconless ? "Running" : ""
			: task.state === "killed" ? "Stopped" : task.state === "failed" ? "Failed" : "";
		const exit = task.processAlive || !task.exit ? ""
			: task.exit.code !== undefined ? `exit code ${task.exit.code}`
			: task.exit.signal !== undefined ? `signal ${task.exit.signal}` : "";
		const outcome = state && exit ? `${state} (${exit})` : state || exit;
		// The outcome precedes the time, so a narrow row truncates the time
		// first and keeps the exit code.
		return [task.id, outcome, taskElapsed(task)].filter(Boolean).join(" · ");
	}

	const runningHeaders = new Map<string, () => void>();
	pi.on("session_start", () => {
		const timer = setInterval(() => {
			for (const invalidate of runningHeaders.values()) invalidate();
		}, 120);
		timer.unref();
		pi.on("session_shutdown", () => {
			clearInterval(timer);
			runningHeaders.clear();
			backgroundTimings.clear();
			nestedEdits.clear();
			renderedBackgroundOutcomes.clear();
		});
	});

	function operationHeader(component: Component, theme: { fg: (token: string, text: string) => string }, context: { expanded?: boolean; isPartial?: boolean; isError?: boolean; toolCallId?: string; invalidate?: () => void; state?: Record<string, unknown> }): Component {
		return {
			render(width) {
				if (width < 3) return component.render(width);
				const liveTask = context.toolCallId ? backgroundTimings.get(context.toolCallId) : undefined;
				const [color, icon] = context.isError || liveTask?.state === "failed" ? ["error", "✗"]
					: context.isPartial || liveTask?.processAlive ? ["accent", ["⠋", "⠙", "⠹", "⠸"][Math.floor(Date.now() / 120) % 4]]
					: ["success", "⏺"];
				// A detached task's id, time, and outcome ride on this line instead
				// of a second row. A running call needs no "Running" suffix: its
				// spinner and progressive verb already say so.
				const suffix = liveTask ? ` · ${backgroundTag(liveTask)}` : "";
				const bodyWidth = width - 2;
				const headingWidth = bodyWidth - visibleWidth(suffix);
				// Budget the status before the collapsed row fits its command preview.
				return component.render(context.expanded ? bodyWidth : Math.max(1, headingWidth)).map((line, index) => {
					if (index === 0 && suffix) {
						line = truncateToWidth(line, headingWidth, "") + theme.fg("muted", suffix);
					}
					return truncateToWidth(`${index === 0 ? theme.fg(color, icon) : " "} ${line}`, width);
				});
			},
			invalidate() { component.invalidate(); },
		};
	}

	// Tiered disclosure, deny-by-default. Always-quiet tools belong to their
	// own widgets and never draw a row. Every other tool draws its live row
	// only while it runs and VANISHES when it succeeds — including tools this
	// extension has never seen. A row persists past success only when the
	// call changed durable state: a mutation tool, or a bash command that is
	// not a read-only inspection. Failures always persist, whatever the tool.
	const alwaysQuiet = new Set(["subagent", "subagents_enable", "subagent_supervisor", "todo"]);
	// A loaded skill changes what the model does next; the reader must see
	// which one, the way Claude Code names it.
	const SKILL_PATH = /(^|\/)skills\/([^/]+)\/SKILL\.md$/;
	function skillName(path: string): string | undefined {
		return SKILL_PATH.exec(path)?.[2];
	}

	const mutationTools = new Set(["write", "edit", "bg_kill", "bg_watch"]);
	// Mutation-shaped names keep a row even for tools this extension has
	// never seen: an mcp create/delete/write is a state change, not a probe.
	const MUTATION_NAME = /write|create|update|delete|remove|edit|put|post|patch|apply|save|upload|send|kill|move|copy|deploy|publish|merge|approve|submit/i;
	// A model-written label is an imperative ("Run the tests"). Its leading verb
	// takes the progressive form while the call runs and the past tense once
	// done, but only for verbs whose forms are known: English has no rule that
	// survives "Open", "Monitor" or "Set up", and a wrong guess reads worse
	// than the imperative. Any other label stays as written.
	// [past, progressive] per verb; the label keeps the author's noun phrase.
	const VERB_FORMS: Record<string, [string, string]> = {
		run: ["Ran", "Running"], read: ["Read", "Reading"], write: ["Wrote", "Writing"], edit: ["Edited", "Editing"],
		build: ["Built", "Building"], make: ["Made", "Making"], find: ["Found", "Finding"], search: ["Searched", "Searching"],
		list: ["Listed", "Listing"], check: ["Checked", "Checking"], verify: ["Verified", "Verifying"], test: ["Tested", "Testing"],
		explore: ["Explored", "Exploring"], inspect: ["Inspected", "Inspecting"], review: ["Reviewed", "Reviewing"],
		stop: ["Stopped", "Stopping"], start: ["Started", "Starting"], install: ["Installed", "Installing"],
		update: ["Updated", "Updating"], apply: ["Applied", "Applying"], wait: ["Waited", "Waiting"],
		watch: ["Watched", "Watching"], fetch: ["Fetched", "Fetching"], show: ["Showed", "Showing"],
		print: ["Printed", "Printing"], count: ["Counted", "Counting"], compare: ["Compared", "Comparing"],
		measure: ["Measured", "Measuring"], probe: ["Probed", "Probing"], retry: ["Retried", "Retrying"],
		compile: ["Compiled", "Compiling"],
		post: ["Posted", "Posting"], push: ["Pushed", "Pushing"], pull: ["Pulled", "Pulling"],
		deploy: ["Deployed", "Deploying"], publish: ["Published", "Publishing"], merge: ["Merged", "Merging"],
		commit: ["Committed", "Committing"], sign: ["Signed", "Signing"], upload: ["Uploaded", "Uploading"],
		send: ["Sent", "Sending"], delete: ["Deleted", "Deleting"], remove: ["Removed", "Removing"],
		copy: ["Copied", "Copying"], move: ["Moved", "Moving"], rename: ["Renamed", "Renaming"],
		create: ["Created", "Creating"], generate: ["Generated", "Generating"], fix: ["Fixed", "Fixing"],
		add: ["Added", "Adding"], clean: ["Cleaned", "Cleaning"], load: ["Loaded", "Loading"],
		close: ["Closed", "Closing"], scan: ["Scanned", "Scanning"],
		parse: ["Parsed", "Parsing"], render: ["Rendered", "Rendering"], collect: ["Collected", "Collecting"],
		download: ["Downloaded", "Downloading"], clone: ["Cloned", "Cloning"], rebase: ["Rebased", "Rebasing"],
		format: ["Formatted", "Formatting"], lint: ["Linted", "Linting"], bench: ["Benched", "Benching"],
		ask: ["Asked", "Asking"], answer: ["Answered", "Answering"], summarize: ["Summarized", "Summarizing"],
		trim: ["Trimmed", "Trimming"], plan: ["Planned", "Planning"], map: ["Mapped", "Mapping"],
		draft: ["Drafted", "Drafting"], rewrite: ["Rewrote", "Rewriting"], restore: ["Restored", "Restoring"],
		migrate: ["Migrated", "Migrating"], keep: ["Kept", "Keeping"], view: ["Viewed", "Viewing"], own: ["Owned", "Owning"],
		open: ["Opened", "Opening"], monitor: ["Monitored", "Monitoring"], save: ["Saved", "Saving"], set: ["Set", "Setting"],
		change: ["Changed", "Changing"], replace: ["Replaced", "Replacing"], revert: ["Reverted", "Reverting"], reset: ["Reset", "Resetting"],
		refactor: ["Refactored", "Refactoring"], implement: ["Implemented", "Implementing"], simplify: ["Simplified", "Simplifying"],
		drop: ["Dropped", "Dropping"], extract: ["Extracted", "Extracting"], split: ["Split", "Splitting"], combine: ["Combined", "Combining"],
		wire: ["Wired", "Wiring"], bump: ["Bumped", "Bumping"], upgrade: ["Upgraded", "Upgrading"], configure: ["Configured", "Configuring"],
		enable: ["Enabled", "Enabling"], disable: ["Disabled", "Disabling"], toggle: ["Toggled", "Toggling"], switch: ["Switched", "Switching"],
		try: ["Tried", "Trying"], attempt: ["Attempted", "Attempting"], reproduce: ["Reproduced", "Reproducing"], capture: ["Captured", "Capturing"],
		stage: ["Staged", "Staging"], stash: ["Stashed", "Stashing"], amend: ["Amended", "Amending"], tag: ["Tagged", "Tagging"],
		document: ["Documented", "Documenting"], explain: ["Explained", "Explaining"], record: ["Recorded", "Recording"], note: ["Noted", "Noting"],
		import: ["Imported", "Importing"], export: ["Exported", "Exporting"], sync: ["Synced", "Syncing"], link: ["Linked", "Linking"],
		register: ["Registered", "Registering"], align: ["Aligned", "Aligning"], tighten: ["Tightened", "Tightening"], expand: ["Expanded", "Expanding"],
		collapse: ["Collapsed", "Collapsing"], hide: ["Hid", "Hiding"], reveal: ["Revealed", "Revealing"], pin: ["Pinned", "Pinning"],
		use: ["Used", "Using"], reuse: ["Reused", "Reusing"], convert: ["Converted", "Converting"], translate: ["Translated", "Translating"],
		turn: ["Turned", "Turning"], get: ["Got", "Getting"], take: ["Took", "Taking"], confirm: ["Confirmed", "Confirming"],
		decide: ["Decided", "Deciding"], prepare: ["Prepared", "Preparing"], finish: ["Finished", "Finishing"], complete: ["Completed", "Completing"],
		clear: ["Cleared", "Clearing"], refresh: ["Refreshed", "Refreshing"], reload: ["Reloaded", "Reloading"], restart: ["Restarted", "Restarting"],
		validate: ["Validated", "Validating"], audit: ["Audited", "Auditing"],
	};
	// `running` is undefined for a label that is never tensed: the background
	// task header names its own state with a spinner or an exit, so tensing its
	// description would read "Waited then fail · Failed".
	function tenseVerb(phrase: string, running: boolean | undefined): string {
		if (running === undefined) return phrase;
		const [verb, ...rest] = phrase.split(/\s+/);
		// Own properties only: a label such as "constructor checks" must not
		// resolve to Object.prototype.constructor.
		const key = verb.toLowerCase();
		const forms = Object.hasOwn(VERB_FORMS, key) ? VERB_FORMS[key] : undefined;
		if (!forms) return phrase;
		return [running ? forms[1] : forms[0], ...rest].join(" ");
	}
	function boldVerb(theme: { bold: (text: string) => string }, label: string): string {
		return label.replace(/^[^\s(:]+/, word => theme.bold(word));
	}
	function persistsWhenDone(name: string, args: Record<string, unknown> | undefined): boolean {
		if (mutationTools.has(name) || MUTATION_NAME.test(name)) return true;
		if (name === "bash") return !rowVanishes(String(args?.command ?? ""));
		if (name === "read" && skillName(String(args?.path ?? "")) !== undefined) return true;
		return false;
	}
	// A finished, collapsed row tells the host whether it stays, part by part:
	// disclosure.ts folds a run of rows that stay. A folded row keeps its last
	// report, or it would fold and unfold every other frame. A detached task
	// keeps its own row and reports nothing.
	function keptReport(component: Component, context: { state?: Record<string, unknown>; expanded?: boolean; isPartial?: boolean; toolCallId?: string },
		key: "keptCall" | "keptResult", partial: boolean | undefined): Component {
		const state = context.state;
		if (!state || context.expanded || context.isPartial || partial || state.fold || state.folded) return component;
		if (context.toolCallId && backgroundTimings.has(context.toolCallId)) return component;
		return {
			render(width) { const lines = component.render(width); state[key] = lines.length > 0; return lines; },
			invalidate() { component.invalidate(); },
		};
	}
	type View = { renderShell: string; renderCall: (...args: any[]) => Component; renderResult: (...args: any[]) => Component };
	// Both parts of a row pass through keptReport on the object Pi calls.
	function wrapping(view: View) {
		return {
			...view,
			renderCall: (args: any, theme: any, context: any) => keptReport(view.renderCall(args, theme, context), context, "keptCall", context.isPartial),
			renderResult: (result: any, options: any, theme: any, context: any) => keptReport(view.renderResult(result, options, theme, context), context, "keptResult", options.isPartial),
		};
	}
	type FoldRow = { toolName: string; args?: Record<string, unknown>; result?: { isError?: boolean } };
	// One line for a run of finished rows that stay: a count per kind in the
	// order the rows came, failures last and in the error colour.
	function foldLine(rows: FoldRow[], theme: { fg: (token: string, text: string) => string }): Component {
		const counts = new Map<string, number>();
		let failed = 0;
		for (const { toolName, args, result } of rows) {
			if (result?.isError) { failed++; continue; }
			const command = toolName === "bash" ? String(args?.command ?? "") : "";
			const kind = toolName === "edit" ? "edit" : toolName === "write" ? "file written"
				: /\bgit commit\b/.test(command) ? "commit" : /\bgit push\b/.test(command) ? "push"
					: toolName === "bash" ? "change" : toolName.replace(/^mcp__/, "").replace(/[_-]+/g, " ");
			counts.set(kind, (counts.get(kind) ?? 0) + 1);
		}
		const parts = [...counts].map(([kind, n]) => `${n} ${n === 1 ? kind : kind === "file written" ? "files written" : `${kind}s`}`);
		const muted = (text: string) => theme.fg("muted", text);
		const text = [muted("⏺ "), parts.map(muted).join(muted(" · ")),
			...(parts.length ? [muted(" · ")] : []),
			...(failed ? [theme.fg("error", `${failed} failed`), muted(" · ")] : []),
			muted("Ctrl+O for details")].join("");
		return { render(width) { return width > 0 ? [truncateToWidth(text, width)] : []; }, invalidate() {} };
	}
	pi.registerToolRenderer((toolName, next) => wrapping({
		renderShell: "self",
		renderCall(args, theme, context) {
			// A detached process stays live after its tool call returns.
			if (context.toolCallId) {
				const live = context.isPartial || backgroundTimings.get(context.toolCallId)?.processAlive;
				if (!live) runningHeaders.delete(context.toolCallId);
				else if (context.invalidate) runningHeaders.set(context.toolCallId, context.invalidate);
			}
			// A folded row draws nothing; the last of a run draws the fold line.
			if (!context.expanded && context.state?.folded) return new Container();
			if (!context.expanded && context.state?.fold) return foldLine(context.state.fold, theme);
			if (!context.expanded && !context.isPartial && context.isError && context.state?.detailsCollapsed) {
				return new Container();
			}
			if (toolName === "bash") {
				const input = args as { command?: unknown; description?: unknown };
				if (!context.expanded && context.isPartial &&
					(typeof input.description !== "string" || !input.description.trim())) {
					return new Container();
				}
				if (!context.expanded && context.state?.causal) {
					// A background task's row keeps the imperative, like its header.
					const task = context.toolCallId ? backgroundTimings.get(context.toolCallId) : undefined;
					const name = tenseVerb(redactSecrets(typeof input.description === "string" && input.description.trim()
						? input.description.trim()
						: "bash").replace(/\s+/g, " "), task ? undefined : context.isPartial === true);
					const hint = redactSecrets(String(input.command ?? "").split(/\r?\n/).find(line => line.trim()) ?? "").trim();
					return {
						render(width) {
							return width > 0 ? [truncateToWidth(theme.fg("muted", `└ ${name.replace(/\s+/g, " ")}${hint ? ` · ${hint}` : ""}`), width)] : [];
						},
						invalidate() {},
					};
				}
				const command = String(input?.command ?? "");
				const task = context.toolCallId ? backgroundTimings.get(context.toolCallId) : undefined;
				// A detached task keeps its row with its outcome. Anything else that is neither a
				// change nor a failure leaves none once it is done.
				if (!context.expanded && !context.isPartial && !context.isError && !task && rowVanishes(command)) {
					return new Container();
				}
				const call = context.toolCallId ? active.get(context.toolCallId) : undefined;
				const hintRequested = call?.state === "foreground" && call.hintRequested;
				// A background task's row keeps the imperative: its spinner and exit
				// words say the state. A foreground call is progressive while it runs
				// and past once it is done.
				const tensed = task ? undefined : context.isPartial === true;
				return operationHeader(renderBashCall(input, theme, context.expanded, context.cwd, hintRequested, tensed), theme, context);
			}
			if (context.expanded) return (next() ?? builtInRenderers[toolName])?.renderCall?.(args, theme, forDelegate(context)) ?? new Text(`${toolName}\n${JSON.stringify(args, null, 2)}`, 0, 0);
			const input = args as Record<string, unknown>;
			const value = (key: string) => typeof input[key] === "string" ? input[key] as string : "";
			// [done, running] verbs with the noun they share; built-in rows are the
			// only labels whose past tense pi can inflect reliably.
			const labels: Record<string, [string, string, string]> = {
				read: ["Read", "Reading", "file"], write: ["Wrote", "Writing", "file"], edit: ["Edited", "Editing", "file"],
				grep: ["Searched", "Searching", "file contents"], find: ["Found", "Finding", "files"], ls: ["Listed", "Listing", "directory"],
				tool_search: ["Found", "Finding", "available tools"], codemode: ["Ran", "Running", "tool script"],
				bg_status: ["Checked", "Checking", "background tasks"], bg_logs: ["Read", "Reading", "background task log"],
				bg_kill: ["Stopped", "Stopping", "background task"], bg_watch: ["Watched", "Watching", "command output"],
				bg_wait: ["Waited", "Waiting", "background task"],
				todo: ["Updated", "Updating", "task list"],
			};
			const running = context.isPartial === true;
			const tensed = ([done, doing]: [string, string]): string => running ? doing : done;
			// Built at render time, so a path stays relative to the worktree the footer names now,
			// not the one it named when pi last called renderCall.
			const describe = () => {
				const name = toolName.replace(/^mcp__/, "").replace(/[_-]+/g, " ");
				const [done, doing, noun] = labels[toolName] ?? [name, name, ""];
				let label = [tensed([done, doing]), noun].filter(Boolean).join(" ");
				const path = worktreePath(value("path"));
				let detail = redactSecrets(path || value("query") || value("pattern") || value("id"));
				if (toolName === "write") {
					label = `${tensed(["Wrote", "Writing"])} (${path || "file"})`;
					detail = "";
				} else if (toolName === "read") {
					const skill = skillName(value("path"));
					if (skill) {
						label = `Skill(${skill})`;
						detail = "";
					} else {
						label = `${tensed(["Read", "Reading"])} (${path || "file"})`;
					}
					const offset = Number(args?.offset ?? 0);
					const streaming = context.argsComplete === false && context.isPartial === true;
					detail = offset > 0 && !streaming ? `from line ${offset}` : "";

				} else if (toolName === "codemode") {
					const lines = value("code").split("\n");
					const comment = lines.map(line => /^\s*\/\/\s?(.*)$/.exec(line)?.[1]).find(text => text?.trim())?.trim();
					label = comment ? tenseVerb(redactSecrets(comment), running) : label;
					const aggregate = context.toolCallId ? nestedEdits.get(context.toolCallId) : undefined;
					if (aggregate) {
						const counts = colorChangeSummary(formatChangeCounts(aggregate), theme);
						const files = `${aggregate.files.size} file${aggregate.files.size === 1 ? "" : "s"}`;
						label = `${label} (${counts ? `${counts} · ` : ""}${files})`;
					}
					detail = redactSecrets("js " + (lines.find(line => line.trim() && !/^\s*\/\//.test(line)) ?? "").trim());
				} else if (toolName === "edit") {
					label = `${tensed(["Edited", "Editing"])} ${path || "file"}`;
					detail = "";
				} else if (toolName === "bg_watch") {
					label = (value("description") ? tenseVerb(redactSecrets(value("description")), running) : "") || label;
					detail = redactSecrets(value("command"));
				} else if (toolName.startsWith("mcp__")) {
					label = (value("instruction") ? tenseVerb(redactSecrets(value("instruction")), running) : "") || label;
					detail = toolName;
				}
				return { label, detail };
			};
			const headerLabel = () => {
				const { label } = describe();
				if (toolName === "bg_kill") {
					const task = tasks.get(value("id"));
					const action = context.isError ? "Could not stop" : task?.processAlive
						? task.killRequested ? "Stopping" : "Stop"
						: task?.state === "killed" ? "Stopped" : task ? "Already finished" : "Stop";
					return `${action}: ${redactSecrets(task?.description ?? value("id") ?? "background task")}`;
				}
				if (toolName === "write") {
					const summary = context.state?.editLineSummary;
					if (typeof summary === "string") {
						return `${label} (${colorChangeSummary(summary, theme)})`.replace(/\s+/g, " ").trim();
					}
					if (context.state?.writeSettled) {
						const lines = value("content") ? value("content").replace(/\n$/, "").split("\n").length : 0;
						return `${label} (${lines} line${lines === 1 ? "" : "s"})`.replace(/\s+/g, " ").trim();
					}
					return label.replace(/\s+/g, " ").trim();
				}
				const summary = toolName === "edit" ? context.state?.editLineSummary : undefined;
				return `${label}${typeof summary === "string" ? ` (${colorChangeSummary(summary, theme)})` : ""}`.replace(/\s+/g, " ").trim();
			};
			if (alwaysQuiet.has(toolName)) return new Container();
			// A failed turn names its own steps: the rows a causal reveal
			// marked draw one muted line instead of vanishing.
			if (context.state?.causal) {
				return {
					render(width) {
						if (width <= 0) return [];
						const { detail } = describe();
						const hint = detail ? ` · ${(detail.split(/\r?\n/).find(line => line.trim()) ?? "").trim()}` : "";
						return [truncateToWidth(theme.fg("muted", `\u2514 ${headerLabel()}${hint}`), width)];
					},
					invalidate() {},
				};
			}
			if (!context.isPartial && !context.isError && !persistsWhenDone(toolName, args)
				&& !(toolName === "codemode" && context.toolCallId && nestedEdits.has(context.toolCallId))) {
				return new Container();
			}
			return operationHeader({
				render(width) {
					if (width <= 0) return [];
					// Collapsed: label line, then detail on its own row — long tool
				// names and arguments must not truncate into the label.
					const lines = [theme.fg("toolTitle", boldVerb(theme, headerLabel()))];
					const { detail } = describe();
					if (detail) lines.push(theme.fg("accent", "  ⎿ " + (detail.split(/\r?\n/).find(line => line.trim()) ?? "").trim()));
					return lines.map(line => truncateToWidth(line, width));
				},
				invalidate() {},
			}, theme, context);
		},
		renderResult(result, options, theme, context) {
			if (toolName === "bash" && context.toolCallId
				&& !(options as { isPartial?: boolean }).isPartial && !context.isPartial) {
				redrawHints.delete(context.toolCallId);
			}
			if ((toolName === "edit" || toolName === "write") && context.state) {
				const diff = (result as { details?: { diff?: unknown } }).details?.diff;
				if (context.isError || options.isPartial || context.isPartial) {
					delete context.state.editLineSummary;
					delete context.state.editLineSummaryDiff;
					delete context.state.writeSettled;
				} else if (typeof diff === "string") {
					if (context.state.editLineSummaryDiff !== diff) {
						context.state.editLineSummary = editLineSummary(diff);
						context.state.editLineSummaryDiff = diff;
					}
					if (toolName === "write") context.state.writeSettled = true;
				} else if (toolName === "write") {
					delete context.state.editLineSummary;
					delete context.state.editLineSummaryDiff;
					context.state.writeSettled = true;
				}
			}
			if (!options.expanded && (context.state?.folded || context.state?.fold)) return new Container();
			if (!options.expanded && context.isError) {
				const lines = result.content.filter(block => block.type === "text").flatMap(block => block.text.split(/\r?\n/)).map(line => line.trim()).filter(Boolean);
				// A line that names its own failure outranks a retry note that merely says "could not".
				const error = lines.find(line => /error|failed|rejected|terminated|denied|not found|no such/i.test(line))
					?? lines.find(line => /could not/i.test(line))
					?? "Operation failed (Ctrl+O for details)";
				const args = context.args as { description?: unknown; path?: unknown } | undefined;
				const verbs: Record<string, string> = { edit: "Edited", write: "Wrote", read: "Read" };
				const rawPath = typeof args?.path === "string" ? args.path : "";
				return {
					// Built at render time, so the row follows the footer's worktree the way
					// call headings do, instead of naming the one it had when it failed.
					render(width) {
						// The same relative form the call heading shows: an absolute path here would
						// name the worktree the footer already names, twice.
						const relPath = rawPath ? worktreePath(rawPath) : "";
						// A background task's row keeps the imperative, like its header.
						const task = context.toolCallId ? backgroundTimings.get(context.toolCallId) : undefined;
						const failedLabel = typeof args?.description === "string" && args.description.trim()
							? tenseVerb(redactSecrets(args.description.trim()).replace(/\s+/g, " "), task ? undefined : options.isPartial === true) : "";
						const label = context.state?.detailsCollapsed && failedLabel ? failedLabel
							: context.state?.detailsCollapsed && relPath ? `${verbs[toolName] ?? toolName} ${relPath}` : verbs[toolName] ?? toolName;
						// The tool's own message embeds the path it was given; show it the way the
						// row names it, so one screen does not carry both forms.
						const text = redactSecrets(rawPath && relPath && relPath !== rawPath ? error.split(rawPath).join(relPath) : error);
						return width > 0 ? [truncateToWidth(theme.fg("error", `✗ ${label}: ${text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")}`), width)] : [];
					},
					invalidate() {},
				};
			}
			if (!options.expanded) {
				const callId = context.toolCallId;
				if (toolName === "bash" && callId && (options as { isPartial?: boolean }).isPartial) {
					redrawHints.set(callId, () => context.invalidate());
				}
				if (toolName === "bash" && callId && !(options as { isPartial?: boolean }).isPartial) {
					redrawHints.delete(callId);
				}
				if (toolName === "bash" && (options as { isPartial?: boolean }).isPartial) {
					// While the command runs, the tail of its output streams
					// under the row: the reader watches the work, not a spinner.
					const text = result.content.filter(block => block?.type === "text").map(block => (block as { text?: string }).text ?? "").join("\n");
					const tail = streamableTail(text).slice(-3);
					if (!tail.length) return new Container();
					return {
						render(width) {
							return width > 0 ? tail.map(line => truncateToWidth(theme.fg("dim", `  ${redactSecrets(line)}`), width)) : [];
						},
						invalidate() {},
					};
				}
				if (toolName === "bash") {
					// The render seam passes {content, details}; the handoff
					// id travels in details.
					const moved = /^(?:detached|started) (bg-\S+)$/.exec(
						String((result as { details?: { handoff?: unknown } }).details?.handoff ?? ""),
					);
					if (moved) {
						// The call row may have vanished as a read-only probe; the
						// handoff row is then the only place the work is named.
						const args = (context as { args?: { description?: unknown; command?: unknown } }).args;
						const name = redactSecrets(typeof args?.description === "string" && args.description.trim()
							? args.description.trim()
							: (String(args?.command ?? "").split(/\r?\n/).find(line => line.trim()) ?? "").trim());
						const headingHidden = context.state?.causal
							|| readOnlyInspection(String(args?.command ?? ""));
						return {
							render(width) {
								if (width <= 0) return [];
								const task = context.toolCallId ? backgroundTimings.get(context.toolCallId) : undefined;
								if (task?.id !== moved[1]) return [truncateToWidth(theme.fg("muted", `↳ ${headingHidden && name ? `${name} · ` : ""}${moved[1]}`), width)];
								// The header shows the outcome, so its notification row is redundant.
								if (!task.processAlive && FINAL_STATES.has(task.state)) renderedBackgroundOutcomes.add(task.id);
								// The header carries the tag; this row exists only when the
								// header is hidden and the work would go unnamed.
								if (!headingHidden) return [];
								return [truncateToWidth(theme.fg(task.state === "failed" ? "error" : "muted", `↳ ${name ? `${name} · ` : ""}${backgroundTag(task, true)}`), width)];
							},
							invalidate() {},
						};
					}
				}
				if (toolName === "read") {
					// An image the model read is content, not a probe: the
					// collapse keeps one mechanical line naming it.
					const images = result.content.filter(block => block?.type === "image").length;
					if (images > 0) {
						return {
							render(width) {
								return width > 0 ? [truncateToWidth(theme.fg("muted", `🖼 ${images} image${images === 1 ? "" : "s"} · Ctrl+O for the picture`), width)] : [];
							},
							invalidate() {},
						};
					}
				}
				if (toolName === "edit" || toolName === "write") {
					// Claude Code shows the colored diff under the edit
					// header. The tool carries the display diff in
					// details.diff; renderDiff paints it with the theme's
					// diff tokens. Bounded, with the rest behind Ctrl+O.
					const diff = (result as { details?: { diff?: unknown } }).details?.diff;
					if (typeof diff === "string" && diff.trim().length > 0 && !context.state?.causal && !context.state?.detailsCollapsed) {
						const limit = 12;
						const lines = renderDiff(renderDetailedDiff(diff, theme)).split("\n");
						const shown = lines.slice(0, limit);
						if (lines.length > shown.length) {
							shown.push(theme.fg("dim", `… ${lines.length - shown.length} more diff lines · Ctrl+O for the full change`));
						}
						return {
							render(width) {
								return width > 0 ? shown.map(line => truncateToWidth(line, width)) : [];
							},
							invalidate() {},
						};
					}
				}
				return new Container();
			}
			return (next() ?? builtInRenderers[toolName])?.renderResult?.(result, options, theme, forDelegate(context)) ?? new Text(result.content.filter(block => block.type === "text").map(block => block.text).join("\n"), 0, 0);
		},
	}));

	pi.registerTool({
		...original,
		promptGuidelines: [
			...(original.promptGuidelines ?? []),
			"Every bash call MUST fill `description`: a clear, concise label in active voice, 5-10 words, shown to the user above the command (example: 'Check the git status'). Do not omit it.",
			"Pass run_in_background: true when a command is expected to take more than a few seconds; the call returns at once and a completion notification brings the result.",
		],
		parameters,
		description: `${original.description} Commands that run past ${Math.round(BUDGET_MS / 1000)}s move to the background automatically (the call returns a task id and a completion notification arrives later); Ctrl+B or Ctrl+Shift+B converts the running command by hand. Pass run_in_background: true to start in the background from the beginning.`,
		renderCall(args, theme, context) {
			// A task row: its spinner and exit words say the state, so the description
			// keeps the author's imperative.
			return renderBashCall(args, theme, context.expanded, context.cwd, false);
		},
		async execute(toolCallId, input, signal, onUpdate, ctx): Promise<{ content: unknown[]; structuredContent?: unknown; isError?: boolean }> {
			const { description, run_in_background, ...rest } = input as typeof input & {
				description?: string;
				run_in_background?: boolean;
			};
			if (!description?.trim()) {
				return {
					content: [
						{
							type: "text",
							text: "Every bash call needs a short human-readable `description` (5-10 words, active voice): it is the label the user reads. Retry with it filled in.",
						},
					],
					isError: true,
				};
			}
			if (run_in_background) {
				const cwd = ctx?.cwd ?? process.cwd();
				// A deadline the platform timer cannot represent would fire
				// at once and kill a healthy task; clamp like the core does.
				const timeoutSeconds =
					typeof rest.timeout === "number" &&
					Number.isFinite(rest.timeout) &&
					rest.timeout > 0
						? Math.min(rest.timeout, 86_400)
						: undefined;
				const id = startBackground(rest.command, description, cwd);
				const timing = tasks.get(id);
				if (timing) backgroundTimings.set(toolCallId, timing);
				const label = description ?? rest.command.slice(0, 60);
				// The caller's deadline still applies to a background start.
				if (timeoutSeconds !== undefined) {
					const task = tasks.get(id);
					const timer = setTimeout(
						() => {
							if (task?.processAlive && task.pid > 0) {
								task.killRequested = true;
								killTree(task.pid);
							}
						},
						timeoutSeconds * 1000,
					);
					timer.unref?.();
				}
				return {
					content: [
						{
							type: "text",
							text: [
								`Background task ${id} started: ${label}`,
								`Command: ${rest.command}`,
								`Output is being written to: ${tasks.get(id)?.logPath}`,
								WAIT_GUIDANCE,
							].join("\n"),
						},
					],
					structuredContent: {
						output: `started ${id}`,
						truncated: false,
						exit_code: 0,
						wall_time_seconds: 0,
					},
					details: { handoff: `started ${id}` },
				};
			}
			if (isBareSleep(rest.command)) {
				return {
					content: [
						{
							type: "text",
							text: "Blocked: a bare sleep in the foreground wastes the turn. Run waiting in the background with run_in_background: true instead.",
						},
					],
					isError: true,
				};
			}

			// Foreground through the proxy: the call can be detached while
			// it runs.
			// Nested call ids carry '/' and '|'; a file name must not.
			const safeId = toolCallId.replace(/[^a-zA-Z0-9_-]/g, "_");
			const logPath = join(tmpdir(), `pi-bg-${Date.now()}-${safeId}.log`);
			const call: ActiveCall = {
				toolCallId,
				command: rest.command,
				description,
				state: "foreground",
				logPath,
				logFd: openSync(logPath, "a"),
				startedAt: Date.now(),
				bytes: 0,
				settleOuter: null,
				innerPromise: Promise.resolve({ exitCode: 0 }),
				execStarted: false,
				childPid: undefined,
				stallNotified: false,
				controller: new AbortController(),
				detachRequested: new Promise<"budget" | "user">((resolve) => {
					callRequestDetachers.set(toolCallId, resolve);
				}),
				requestDetach: () => {},
				hintRequested: false,
			};
			let budgetTimer: NodeJS.Timeout | undefined;
			const requestDetach = (): boolean => {
				// Delete before resolving: the flag makes a second press or a
				// release event count nothing, and only a live request notifies.
				const resolve = callRequestDetachers.get(toolCallId);
				if (!resolve) return false;
				callRequestDetachers.delete(toolCallId);
				resolve("user");
				return true;
			};
			call.requestDetach = requestDetach;

			const budget = new Promise<"budget" | "user">((resolve) => {
				budgetTimer = setTimeout(() => resolve("budget"), BUDGET_MS);
				budgetTimer.unref?.();
			});

			active.set(toolCallId, call);
			watchForegroundStall(call);
			const hintTimer = setTimeout(() => {
				if (call.state === "foreground") call.hintRequested = true;
			}, MANUAL_BG_HINT_MS);
			hintTimer.unref?.();
			const coreExecute = callContext.run(call, async () => {
				try {
					const result = await original.execute(toolCallId, rest, signal, onUpdate, ctx);
					if (!call.execStarted) finishCall(call, 0);
					return result;
				} catch (error) {
					// detach() wakes the core with exitCode null, which core reports
					// as "Command terminated without an exit code". That is the
					// handshake, not the command's outcome: the process is alive.
					if (call.state !== "detached") finishCall(call, null);
					throw error;
				}
			});

			let outcome;
			try {
				outcome = await Promise.race([
					coreExecute.then((result) => ({ kind: "done" as const, result })),
					Promise.race([budget, call.detachRequested]).then((why) => ({
						kind: "detach" as const,
						why,
					})),
				]);
			} finally {
				clearTimeout(budgetTimer);
				clearTimeout(hintTimer);
				callRequestDetachers.delete(toolCallId);
			}

			if (outcome.kind === "done") {
				return outcome.result as { content: unknown[] };
			}
			const task = detach(call);
			if (!task) {
				// Lost the race against completion: the core result stands.
				const result = await coreExecute;
				return result as { content: unknown[] };
			}
			// The core promise settles at real exit; its result is discarded.
			coreExecute.then(
				() => {},
				() => {},
			);
			const label = description ?? rest.command.slice(0, 60);
			const by = outcome.why === "user" ? "moved to the background by keyboard shortcut" : `ran past ${Math.round(BUDGET_MS / 1000)}s and was moved to the background`;
			return {
				content: [
					{
						type: "text",
						text: [
							`Command ${by}.`,
							`Background task ${task.id}: ${label}`,
							`Command: ${rest.command}`,
							`It is still running. Output is being written to: ${task.logPath}`,
							WAIT_GUIDANCE,
						].join("\n"),
					},
				],
				structuredContent: {
					output: `detached ${task.id}`,
					truncated: false,
					exit_code: 0,
					// Elapsed time; the slow-call teacher reads it.
					wall_time_seconds: Math.round((Date.now() - call.startedAt) / 1000),
				},
				details: { handoff: `detached ${task.id}` },
			};
		},
	});

	// A write's effect on the reader is how many lines changed, not how many
	// the file holds: pair the previous text with the new one and let the
	// write row show the same +N/-N/~N counts and diff body as an edit.
	pi.registerTool({
		...builtInRenderers.write,
		async execute(toolCallId, input, signal, onUpdate, ctx) {
			const native = builtInRenderers.write;
			if (!native) return undefined;
			const requested = String((input as { path?: unknown }).path ?? "");
			const absolute = isAbsolute(requested) ? requested : join(process.cwd(), requested);
			const previous = requested ? boundedReadText(absolute) : undefined;
			const result = await native.execute(toolCallId, input, signal, onUpdate, ctx);
			if (result && !result.isError && previous !== undefined) {
				const content = (input as { content?: unknown }).content;
				if (typeof content === "string") {
					const diff = writeDiffText(previous, content);
					if (diff !== undefined) {
						return { ...result, details: { ...(result.details ?? {}), diff } };
					}
				}
			}
			return result;
		},
	});

	pi.registerTool({
		name: "bg_status",
		label: "Background task status",
		description:
			"List the background bash tasks of this session: id, state, exit code once finished, command, duration, log size. Use this to see how many shells are running.",
		parameters: {
			type: "object",
			properties: {},
			additionalProperties: false,
		} as const,
		async execute(toolCallId) {
			const rows = [...tasks.values()].map((task) => {
				const duration = Math.round((Date.now() - task.startedAt) / 1000);
				const label = task.description ?? task.command.slice(0, 60);
				return [
					`${task.id}  ${task.state.padEnd(9)} ${String(duration).padStart(5)}s  ${task.bytes}B${task.exit ? `  exit ${exitText(task.exit)}` : ""}`,
					`  \u23BF ${label}`,
					`      ${task.command.slice(0, 70)}`,
				].join("\n");
			});
			return {
				content: [
					{
						type: "text",
						text: rows.length ? rows.join("\n") : "No background tasks.",
					},
				],
			};
		},
	});

	pi.registerTool({
		name: "bg_logs",
		label: "Background task logs",
		description:
			"Read the tail of a background task's output, after a header line with its state and exit code. Takes the task id and an optional number of tail bytes (default 2000).",
		parameters: {
			type: "object",
			properties: {
				id: { type: "string", description: "Task id, for example bg-1" },
				bytes: { type: "number", description: "How many tail bytes to read (default 2000)" },
			},
			required: ["id"],
			additionalProperties: false,
		} as const,
		async execute(toolCallId, input) {
			const task = tasks.get((input as { id: string }).id);
			if (!task) {
				return {
					content: [{ type: "text", text: "No such background task." }],
					isError: true,
				};
			}
			const bytes = (input as { bytes?: number }).bytes ?? 2000;
			const header = `[${task.id} ${task.state}${task.exit ? `, exit ${exitText(task.exit)}` : ""}]`;
			const text = `${header}\n${tailBytes(task.logPath, bytes) || "(no output yet)"}`;
			return { content: [{ type: "text", text }] };
		},
	});

	pi.registerTool({
		name: "bg_kill",
		label: "Kill background task",
		description:
			"Stop a background task: SIGTERM to its process group, SIGKILL after 5 seconds if it survives.",
		parameters: {
			type: "object",
			properties: {
				id: { type: "string", description: "Task id, for example bg-1" },
			},
			required: ["id"],
			additionalProperties: false,
		} as const,
		async execute(_id, input) {
			const task = tasks.get((input as { id: string }).id);
			if (!task) {
				return {
					content: [{ type: "text", text: "No such background task." }],
					isError: true,
				};
			}
			backgroundTimings.set(_id, task);
			if (!task.processAlive) {
				return {
					content: [
						{ type: "text", text: `${task.id} already ${task.state}.` },
					],
				};
			}
			if (task.pid > 0) {
				killTree(task.pid);
			} else {
				// A detached foreground call whose pid is not known yet:
				// aborting the proxy signal still stops the child.
				for (const call of active.values()) {
					if (call.task === task) call.controller.abort();
				}
			}
			task.state = "stopping";
			task.killRequested = true;
			return {
				content: [
					{ type: "text", text: `Sent SIGTERM to ${task.id} (${task.command.slice(0, 60)}).` },
				],
			};
		},
	});

	function killTree(pid: number): void {
		try {
			process.kill(-pid, "SIGTERM");
		} catch {
			return;
		}
		const timer = setTimeout(() => {
			try {
				process.kill(-pid, "SIGKILL");
			} catch {
				// Already gone.
			}
		}, KILL_GRACE_MS);
		timer.unref?.();
	}

	/** A watch: the match notification fires on output; the exit notification
	 * still fires when the process ends. */
	function startWatch(
		command: string,
		pattern: string,
		killOnMatch: boolean,
		description: string | undefined,
		cwd: string,
	): string | string {
		let regex: RegExp;
		try {
			regex = new RegExp(pattern);
		} catch (error) {
			return `Invalid pattern: ${error instanceof Error ? error.message : String(error)}`;
		}
		// A small carry-over keeps a match from splitting across chunks.
		let carry = "";
		const { id } = spawnLogged(command, description, cwd, () => nextTaskId(), (task, chunk) => {
			// Test the whole window first; trim only what carries to the
			// next chunk, or a match early in a large chunk is lost.
			const window = carry + chunk.toString("utf8");
			carry = window.slice(-8192);
			if (task.state === "running" && regex.test(window)) {
				task.state = "matched";
				// A match is not terminal: the process may still be running, and
				// its exit notification must not be consumed here.
				sendNotification(
					task,
					`output matched ${JSON.stringify(pattern)}`,
					tailBytes(task.logPath, NOTIFY_TAIL_BYTES),
				);
				if (killOnMatch && task.pid > 0) killTree(task.pid);
			}
		});
		tasks.get(id)!.watchPattern = pattern;
		return id;
	}

	pi.registerTool({
		name: "bg_watch",
		label: "Watch a command's output",
		description:
			"Run a command in the background and get one notification when its output matches a pattern (a regex), instead of waiting for exit. For tailing logs and polling until a condition appears. With killOnMatch the process is stopped after the match. If it exits first, the notification says so.",
		parameters: {
			type: "object",
			properties: {
				command: {
					type: "string",
					description: "The command to watch, for example a follow or poll loop",
				},
				pattern: {
					type: "string",
					description: "JavaScript regex that fires the notification when it matches streamed output",
				},
				killOnMatch: {
					type: "boolean",
					description: "Stop the process after the match (default false)",
				},
				description: {
					type: "string",
					description: "Short human-readable description of the watch, shown to the user as its label",
				},
			},
			required: ["command", "pattern", "description"],
			additionalProperties: false,
		} as const,
		async execute(_id, input, _signal, _onUpdate, ctx) {
			const params = input as {
				command: string;
				pattern: string;
				killOnMatch?: boolean;
				description?: string;
			};
			const started = startWatch(
				params.command,
				params.pattern,
				params.killOnMatch ?? false,
				params.description,
				ctx?.cwd ?? process.cwd(),
			);
			if (!started.startsWith("bg-")) {
				return { content: [{ type: "text", text: started }], isError: true };
			}
			const task = tasks.get(started);
			return {
				content: [
					{
						type: "text",
						text: [
							`Watch ${started} started: ${params.description ?? params.command.slice(0, 60)}`,
							`Command: ${params.command}`,
							`Fires when output matches: ${params.pattern}`,
							`Output is being written to: ${task?.logPath}`,
						].join("\n"),
					},
				],
			};
		},
	});

	pi.registerCommand("bg", {
		description: "List the background bash tasks of this session; /bg <id> shows that task's live tail in the widget until it finishes",
		handler: async (args, ctx) => {
			const wanted = args.trim();
			if (wanted !== "") {
				const id = wanted.startsWith("bg-") ? wanted : `bg-${wanted}`;
				if (!tasks.has(id)) {
					ctx.ui.notify(`No such background task: ${id}`, "error");
					return;
				}
				pinnedTask = id;
				ctx.ui.notify(`Pinned ${id}: live tail in the widget until it finishes.`, "info");
				return;
			}
			if (pinnedTask !== undefined) {
				const was = pinnedTask;
				pinnedTask = undefined;
				ctx.ui.notify(`Unpinned ${was}: the widget is hidden until you pin again.`, "info");
				return;
			}
			const rows = [...tasks.values()]
				.map(
					(task) =>
						`${task.id}  ${task.state}\n  \u23BF ${redactSecrets(task.description ?? task.command).slice(0, 60)}\n    ${redactSecrets(task.command).slice(0, 70)}  ${task.logPath}`,
				)
				.join("\n");
			ctx.ui.notify(rows || "No background tasks.", "info");
		},
	});

	pi.registerMessageRenderer("bg-task-notification", (message, options, theme) => {
		// The delivered payload keeps raw text for the agent; redaction is a
		// property of the screen, applied here at the render boundary.
		const raw = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
		const preview = (message.details as { tailPreview?: string } | undefined)?.tailPreview;
		// A callback inserts the preview literally; a replacement string would
		// interpret $& in captured output and reinsert the raw tail.
		const text = redactSecrets(preview !== undefined ? raw.replace(/(Last output:\n)[\s\S]*$/, (_match, head) => head + preview) : raw);
		if (options.expanded) return new Text(text, 0, 0);
		const details = message.details as { id?: string; label?: string; state?: string; summary?: string } | undefined;
		const id = details?.id ?? /<id>(.*?)<\/id>/.exec(text)?.[1] ?? "?";
		const summary = details?.summary ?? /<summary>(.*?)<\/summary>/s.exec(text)?.[1] ?? "";
		const state = details?.state ?? /<status>(.*?)<\/status>/.exec(text)?.[1];
		const exit = /<exit>(.*?)<\/exit>/.exec(text)?.[1];
		const outcome = state === "completed" && summary === "completed successfully"
			? `completed${exit !== undefined ? ` (exit code ${exit})` : ""}`
			: summary;
		const color = state === "failed" ? "error" : state === "killed" ? "muted" : state === "running" ? "warning" : "success";
		const icon = state === "failed" ? "✗" : state === "killed" ? "■" : state === "running" ? "?" : "⏺";
		return {
			render(width) {
				if (width <= 0) return [];
				if (["completed", "failed", "killed"].includes(state ?? "") && renderedBackgroundOutcomes.has(id)) return [];
				return [truncateToWidth(theme.fg(color, `${icon} Background command "${redactSecrets(details?.label ?? id)}" ${redactSecrets(outcome)}`.replace(/\s+/g, " ")), width)];
			},
			invalidate() {},
		};
	});

	// The dock: footer-model-prefix renders one footer line per entry of the
	// published snapshot; setStatus carries no text and is only the render
	// heartbeat that keeps the seconds ticking while pi is otherwise idle.
	let dockTimer: ReturnType<typeof setInterval> | undefined;
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// A rebind fires session_start again; the old tick dies with its stale ctx.
		if (dockTimer !== undefined) clearInterval(dockTimer);
		let published = false;
		const timer = setInterval(() => {
			const running = [...tasks.values()].filter((task) => task.processAlive).map(dockTask);
			(globalThis as unknown as SharedRunning)[runningKey] = running;
			if (running.length > 0 || published) {
				published = running.length > 0;
				try {
					ctx.ui.setStatus("bg-tasks", undefined);
				} catch {
					// The ctx went stale between ticks; the interval dies with the
					// session's shutdown handler.
				}
			}
		}, 1000);
		dockTimer = timer;
		timer.unref?.();
		pi.on("session_shutdown", () => {
			if (dockTimer !== undefined) clearInterval(dockTimer);
			dockTimer = undefined;
			(globalThis as unknown as SharedRunning)[runningKey] = [];
			ctx.ui.setStatus("bg-tasks", undefined);
		});
	});

	// The live widget above the editor is pinned-only: `/bg <id>` shows that
	// one task's tail until it finishes, and nothing else occupies the space.
	// Unpinned running tasks stay visible in the footer dock, through
	// notifications, the `/bg` listing, and the agent-facing tools.
	const PINNED_TAIL_LINES = 10;
	let pinnedTask: string | undefined;
	let widgetTimer: ReturnType<typeof setInterval> | undefined;

	function widgetTail(task: BgTask, count: number): string[] {
		try {
			return streamableTail(tailBytes(task.logPath, 16384))
				.slice(-count)
				.map((line) => redactSecrets(line).slice(0, 200));
		} catch {
			// A missing or unreadable log shows the header alone.
			return [];
		}
	}

	function renderBgWidget(ctx: { ui: { setWidget(key: string, lines: string[] | undefined): void } }): void {
		// A pin ends with its task; the tail is for watching live work.
		if (pinnedTask !== undefined && tasks.get(pinnedTask)?.processAlive !== true) pinnedTask = undefined;
		const pinned = pinnedTask !== undefined ? tasks.get(pinnedTask) : undefined;
		let lines: string[] | undefined;
		if (pinned) {
			const label = dockLabel(pinned.description ?? pinned.command).slice(0, 80);
			lines = [
				`◆ ${pinned.id} ${taskElapsed(pinned)} ${label}`,
				...widgetTail(pinned, PINNED_TAIL_LINES).map((line) => `  ${line}`),
			];
		}
		try {
			ctx.ui.setWidget("bg-widget", lines);
		} catch {
			// Stale ctx between ticks.
		}
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// A rebind fires session_start again; the old tick dies with its stale ctx.
		if (widgetTimer !== undefined) clearInterval(widgetTimer);
		widgetTimer = setInterval(() => renderBgWidget(ctx), 500);
		widgetTimer.unref();
		pi.on("session_shutdown", () => {
			if (widgetTimer !== undefined) clearInterval(widgetTimer);
			widgetTimer = undefined;
			pinnedTask = undefined;
			try {
				ctx.ui.setWidget("bg-widget", undefined);
			} catch {
				// The ctx can already be disposed.
			}
		});
	});

	// Every bash start needs a label, not only background ones: a foreground
	// call can detach at the budget and become a task, and its label must
	// already exist then. Refused on the spot; the model retries labeled.
	pi.on("tool_call", (event) => {
		if (event.toolName !== "bash") return;
		const input = event.input as { description?: string };
		const label = input.description?.trim() ?? "";
		if (!label) {
			return {
				block: true,
				reason:
					"Every bash call needs a short human-readable `description` (5-10 words, active voice): it is the label the user reads, and a foreground call that detaches keeps it. Retry with it filled in.",
			};
		}
		if (/[\u0000-\u001f\u007f-\u009f]/.test(label)) {
			return {
				block: true,
				reason: "The `description` must not contain terminal control characters. Retry with plain text.",
			};
		}
	});

	// The dead-loop guard: bg_wait belongs to pi-subagents and never matches
	// these tasks, so calling it for one is always wrong. bg_logs/bg_status
	// are legitimate to read once, but repeated calls with no state change
	// mean the model is polling instead of waiting for the notification.
	// Every block sets terminate so the turn stops after the batch instead
	// of alternating refusals.
	// Eligibility resets when the task's state or output size changes, so a
	// completed task or fresh output is always readable.
	const pollTimes = new Map<string, number[]>();
	const pollKey = Symbol.for("pi.bash-background.poll-key");
	const POLL_COOLDOWN_MS = 30_000;
	const POLL_MAX = 2;
	const POLL_STATUS_MAX = 3;
	let statusTimes: number[] = [];
	pi.on("tool_call", (event) => {
		const input = event.input as { id?: string };
		const id = typeof input?.id === "string" ? input.id : undefined;
		if (event.toolName === "bg_wait" && id && tasks.has(id)) {
			return {
				block: true,
				terminate: true,
				reason: `${id} is a background bash task, not a subagent run. Do not call bg_wait for it; do other work or end your turn.`,
			};
		}
		if (event.toolName === "bg_kill" && id) {
			const task = tasks.get(id);
			if (task && (FINAL_STATES.has(task.state) || task.state === "stopping")) {
				return {
					block: true,
					terminate: true,
					reason: `${id} is already ${task.state}; killing it again changes nothing. Do other work or end your turn.`,
				};
			}
		}
		if (event.toolName === "bg_status") {
			// bg_status lists all tasks (no id parameter): rate-limit globally.
			const now = Date.now();
			statusTimes = statusTimes.filter((t) => now - t < POLL_COOLDOWN_MS);
			if (statusTimes.length >= POLL_STATUS_MAX) {
				return {
					block: true,
					terminate: true,
					reason: `You have listed background tasks ${statusTimes.length} times in the last ${POLL_COOLDOWN_MS / 1000}s. Do other work or end your turn; do not poll again.`,
				};
			}
			statusTimes.push(now);
			return;
		}
		if (event.toolName !== "bg_logs" || !id) return;
		const task = tasks.get(id);
		if (task) {
			const key = `${task.state}:${task.bytes}`;
			if (task[pollKey] !== key) {
				task[pollKey] = key;
				pollTimes.delete(id);
			}
		}
		const now = Date.now();
		const times = (pollTimes.get(id) ?? []).filter((t) => now - t < POLL_COOLDOWN_MS);
		if (times.length >= POLL_MAX) {
			const state = task ? task.state : "unknown";
			return {
				block: true,
				terminate: true,
				reason: `You have checked ${id} ${times.length} times in the last ${POLL_COOLDOWN_MS / 1000}s (state: ${state}). Do other work or end your turn; do not poll again.`,
			};
		}
		times.push(now);
		pollTimes.set(id, times);
	});

	// Nested edit and write calls made by a codemode script leave no rows of
	// their own; their diffs roll up onto the script's row so the change stays
	// visible after the script finishes.
	pi.on("tool_result", (event) => {
		const parent = (event as { parentToolCallId?: string }).parentToolCallId;
		if (!parent) return;
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		if (event.isError) return;
		const diff = (event as { details?: { diff?: unknown } }).details?.diff;
		if (typeof diff !== "string") return;
		let aggregate = nestedEdits.get(parent);
		if (!aggregate) {
			if (nestedEdits.size >= 256) {
				const oldest = nestedEdits.keys().next().value;
				if (oldest !== undefined) nestedEdits.delete(oldest);
			}
			aggregate = { added: 0, removed: 0, changed: 0, files: new Set() };
			nestedEdits.set(parent, aggregate);
		}
		const counts = countDiffRuns(diff);
		aggregate.added += counts.added;
		aggregate.removed += counts.removed;
		aggregate.changed += counts.changed;
		aggregate.files.add(String((event as { input?: { path?: unknown } }).input?.path ?? "unknown"));
	});

	// Background tasks live with the session (Claude parity): they stop
	// when Pi shuts down.
	pi.on("session_shutdown", () => {
		for (const task of tasks.values()) {
			if (task.processAlive && task.pid > 0) {
				try {
					process.kill(-task.pid, "SIGKILL");
				} catch {
					// Already gone.
				}
			}
		}
	});

	// Hidden work made visible: nested tool calls share one session-owned footer.
	let stopNestedTracking: (() => void) | undefined;
	pi.on("session_shutdown", () => {
		stopNestedTracking?.();
		stopNestedTracking = undefined;
	});
	pi.on("session_start", (_event, ctx) => {
		stopNestedTracking?.();
		stopNestedTracking = undefined;
		if (ctx.mode !== "tui") return;
		let running = 0;
		let last = "";
		const show = (): void => {
			try {
				ctx.ui.setStatus(
					"bg-nested",
					running > 0
						? ctx.ui.theme.fg("muted", `\u23BF ${redactSecrets(last)} (+${running - 1})`)
						: undefined,
				);
			} catch {
				// Stale ctx between ticks.
			}
		};
		const stopStarts = pi.on("tool_execution_start", (event) => {
			if (!event.parentToolCallId) return;
			running += 1;
			const args = event.args && typeof event.args === "object" ? event.args as Record<string, unknown> : {};
			const hint =
				typeof args.command === "string"
					? redactSecrets(String(args.command)).slice(0, 40)
					: typeof args.path === "string"
						? redactSecrets(String(args.path)).slice(-40)
						: "";
			last = `${event.toolName}${hint ? ` ${hint}` : ""}`;
			show();
		});
		const done = (event: { parentToolCallId?: string }): void => {
			if (!event.parentToolCallId) return;
			running = Math.max(0, running - 1);
			show();
		};
		const stopEnds = pi.on("tool_execution_end", done);
		stopNestedTracking = () => {
			stopStarts();
			stopEnds();
			running = 0;
			try {
				ctx.ui.setStatus("bg-nested", undefined);
			} catch {
				// The previous session can already be disposed.
			}
		};
	});

	// The teacher for slow foreground calls: a call that finished on its own
	// after real elapsed time (the budget auto-detach at 120s also earns
	// this, truthfully — it really blocked the conversation that long).
	pi.on("tool_result", (event) => {
		if (event.toolName !== "bash" || event.isError) return;
		const structured = event.structuredContent as
			| { wall_time_seconds?: number }
			| undefined;
		const seconds = structured?.wall_time_seconds ?? 0;
		if (seconds < SLOW_FOREGROUND_SECONDS) return;
		const s = event.input as { run_in_background?: boolean };
		if (s.run_in_background) return;
		return {
			content: [
				...event.content,
				{
					type: "text",
					text: `\nThis command blocked the conversation for ${Math.round(seconds)}s. Next time a command is expected to run long, pass run_in_background: true and pick up its result from the completion notification.`,
				},
			],
			// Replacing content without passing structuredContent through
			// drops it, and codemode callers read exactly that.
			structuredContent: event.structuredContent,
		};
	});
}
