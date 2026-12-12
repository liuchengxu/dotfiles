---
name: vpn
description: >
  Inspect or operate the local Clash Verge/mihomo VPN with vpnctl: status, nodes, latency, connectivity, or Claude routing. Does not apply to VPN infrastructure or code configuration.
allowed-tools: Bash
---

# VPN Control (vpnctl)

`vpnctl` drives the local Clash Verge/mihomo instance over its unix socket:
measure node latency, switch the active node, and rewrite the
Claude/Anthropic routing rules. `~/.local/bin/vpnctl` links to
`scripts/vpnctl` in this skill. Pick the subcommand that matches the user's
intent and report the result.

## Intent → command

| User wants | Command |
|---|---|
| See current routing + Claude rules | `vpnctl status` |
| Latency of all nodes in the default selector | `vpnctl list` |
| Switch to the fastest reachable node | `vpnctl fastest` |
| Fastest node excluding some region | `vpnctl fastest --exclude 'HK\|Hong Kong\|香港\|🇭🇰'` |
| Test nodes against Anthropic by latency (no change) | `vpnctl claude-list` |
| Probe the current route to Anthropic (no change) | `vpnctl claude-check` |
| Route Claude to fastest node by latency | `vpnctl claude-fastest` |
| Route Claude to the fastest tested node that passes the probe | `vpnctl claude-best` |
| Force Claude rules to a specific selector | `vpnctl ensure-claude --target <group>` |

Commands with `--selector` default to the selector reached from the final
`MATCH` rule, with `Proxies` as a fallback. Group names vary by subscription.
Take `--target` from `vpnctl status` or `vpnctl list --include-groups`.

`claude-fastest` ranks eligible nodes by latency. It does not test whether
Anthropic accepts requests on that route. For flaky Claude connectivity, prefer
`claude-best`. It probes at most the top `--top` eligible nodes (default 5)
and keeps the first that passes. `claude-check` probes the current route
without changing it. Both send an unauthenticated request. The probe accepts
any HTTP status except 403, including 503, if the body is a JSON object with
`"type": "error"`. A pass does not prove that authenticated service works.
A failed `claude-best` does not rule out untested nodes.

`fastest --exclude` takes a regex and defaults to empty (no exclusions).
`status`, `claude-fastest`, `claude-best`, and `ensure-claude` support
`--blocked`, which defaults to `HK|Hong Kong|香港|🇭🇰`. In `status` this only
flags matches. Widen the regex for explicitly excluded regions, for example
`--blocked 'HK|Hong Kong|香港|🇭🇰|SG|Singapore|新加坡|🇸🇬'`.

## Behavior rules

- **Read-only commands** (`status`, `list`, `claude-list`, `claude-check`) —
  run freely.
- **Mutating commands** (`fastest`, `claude-fastest`, `claude-best`,
  `ensure-claude`) switch the active node or rewrite the Clash config and drop
  existing connections (`fastest --keep-connections` skips the disconnect).
  When the request is explicit ("switch to the fastest node") just run it. When
  it's vague ("my VPN is acting up"), prefer `status`/`list` first, then confirm
  before mutating.
- The Claude mutation commands back up the config before writing it. Report
  the backup path if printed. After a switch, report the node and any latency
  shown in stdout.
- If `vpnctl` reports "mihomo socket not found", check the reported path and
  Clash Verge's state. The app may be running with a different socket. Use
  `vpnctl --socket PATH ...` if the correct path is known.

## When Claude itself is down

If Claude is unavailable, the user can run `vpnctl claude-check` or
`vpnctl claude-best` from a terminal. These commands do not need a running
Claude session. They need a reachable local mihomo socket and proxy listener.

Run `vpnctl <cmd> --help` if you need exact flags; the CLI documents each
subcommand with examples.
