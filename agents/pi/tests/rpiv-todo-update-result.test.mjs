import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const root = process.env.PI_PACKAGE_ROOT ?? dirname(dirname(dirname(realpathSync(execFileSync("which", ["pi"], { encoding: "utf8" }).trim()))));
const { createJiti } = await import(pathToFileURL(join(root, "node_modules/jiti/lib/jiti.mjs")));
const jiti = createJiti(import.meta.url, { alias: {
	"@earendil-works/pi-coding-agent": join(root, "dist/index.js"),
	"@earendil-works/pi-tui": join(root, "node_modules/@earendil-works/pi-tui/dist/index.js"),
	"@earendil-works/pi-ai": join(root, "node_modules/@earendil-works/pi-ai/dist/index.js"),
	"typebox": join(root, "node_modules/typebox/build/index.mjs"),
	"typebox/value": join(root, "node_modules/typebox/value/index.mjs"),
} });
const { applyTaskMutation, changesState } = await jiti.import(new URL("../extensions/rpiv-todo/state/state-reducer.ts", import.meta.url).pathname);
const { buildToolResult } = await jiti.import(new URL("../extensions/rpiv-todo/tool/response-envelope.ts", import.meta.url).pathname);

const HINT = " — not shown in the Todos panel, which displays status, subject, active text while in progress, and open blockers";
const task = (overrides = {}) => ({ id: 4, subject: "Dual review", status: "pending", ...overrides });

/** Text the model reads after `update` applies `params` to task #4 of `tasks`. */
function updateText(params, tasks = [task()]) {
	const params4 = { id: 4, ...params };
	const result = applyTaskMutation({ tasks, nextId: 10 }, "update", params4);
	return { text: buildToolResult("update", params4, result.state, result.op).content[0].text, op: result.op };
}

test("an update that changes only the description says the Todos panel will not show it", () => {
	const { text, op } = updateText({ description: "Reviewer two finished" });
	assert.equal(text, `Updated #4 (description only${HINT})`);
	assert.ok(changesState(op), "a description-only update is still persisted for replay");
});

test("several hidden fields are named together", () => {
	assert.equal(updateText({ owner: "worker", metadata: { lane: 2 } }).text, `Updated #4 (owner, metadata only${HINT})`);
});

test("an activeForm change on a task that is not in progress is flagged", () => {
	assert.equal(updateText({ activeForm: "waiting" }).text, `Updated #4 (activeForm only${HINT})`);
});

test("a change the panel shows stays plain", () => {
	assert.equal(updateText({ subject: "Dual review, round two" }).text, "Updated #4");
	assert.equal(updateText({ activeForm: "reviewing" }, [task({ status: "in_progress" })]).text, "Updated #4");
	assert.equal(updateText({ addBlockedBy: [9] }, [task(), { id: 9, subject: "Other", status: "pending" }]).text, "Updated #4");
});

test("a status change keeps its transition even when a hidden field changes too", () => {
	assert.equal(updateText({ status: "in_progress", description: "started" }).text, "Updated #4 (pending → in_progress)");
});

test("re-sending the current values changes nothing", () => {
	const { text, op } = updateText({ subject: "Dual review" });
	assert.equal(text, "No change: #4 already matches the requested values (status: pending)");
	assert.ok(!changesState(op));
});
