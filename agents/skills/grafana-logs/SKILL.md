---
name: grafana-logs
description: >
  Investigate BTC Vault runtime incidents, daemon behavior, logs, or metrics with Grafana Loki and Prometheus. Does not apply to source-code logging edits or unrelated uses of the word log.
allowed-tools: >
  mcp__grafana__query_loki_logs,
  mcp__grafana__list_loki_label_names,
  mcp__grafana__list_loki_label_values,
  mcp__grafana__list_datasources,
  mcp__grafana__query_loki_patterns,
  mcp__grafana__query_loki_stats,
  mcp__grafana__query_prometheus,
  mcp__grafana__list_prometheus_metric_names,
  mcp__grafana__list_prometheus_label_values,
  mcp__grafana__search_dashboards
---
# Grafana Logs & Metrics Skill
## Datasource UIDs
Treat these UIDs as hints. Verify the live UID for the environment and data
type with `list_datasources`. If a query is empty or returns 404, recheck the
UID before drawing conclusions.
### Loki
| Environment | UID | Trigger keywords |
|---|---|---|
| Testnet | `ae9b8e3z0u4u8b` | testnet, TBV testnet |
| Devnet | `ddwaz0qqzgvswf` | devnet, dev |
| Mainnet | `cdvc8k8n8737kd` | mainnet, prod, production |
| Tooling | `cdvc8n7808feob` | tooling, tools |
### Prometheus
| Environment | UID |
|---|---|
| Testnet | `ae9b890fmf9j4a` |
| Devnet | `cdvc8q8szvev4d` |
| Mainnet | `fdvc8owxsx3i8b` |
| Tooling | `prometheus` |
## Infrastructure Types
### TV / Hetzner infra
Use `{infrastructure="hetzner"}` for named Hetzner hosts or known deployments.
Add `host` only for a specific node. Discover hosts with `list_loki_label_values`
(`labelName: "host"`). Environment and daemon role do not identify the infrastructure.
### Ubernets / Kubernetes infra
Use the same Loki sources, but use live `namespace`, `pod`, `container`,
`node`, or `job` labels, not `host`. Start with `{namespace="..."}` and add
labels only to narrow the intended workload, e.g. `{namespace="...", container="..."}`.
## Conditional noise filters
```logql
!= `eth_event_poller` != `getblockcount` != `getblockhash` != `getblock` != `rustls` != `reqwest` != `request for pegin` != `(will retry) `
```
Keep explicitly requested unfiltered logs unfiltered. For unknown failures,
start without exclusions. Retry, RPC, and network/TLS messages can reveal the
cause. Exclude a class only when the question or evidence rules it out.
Record every omission.
## Query Workflow
1. Confirm the incident question and scope: environment, infrastructure,
   time range, and need for each filter. Verify the datasource and live labels.
   Default to one hour. Convert specified times to RFC3339.
2. Start with the base selector and relevant signal, such as `|= "txid"`.
   Sample with `query_loki_logs`, limit 50, direction backward. If capped,
   split the window or query the event directly. For empty results, check
   coverage, labels, and time range. If empty or unexplained, widen and drop
   exclusions before concluding no relevant event occurred. A sample is not
   proof of absence.
3. Drill down by `pegin_txid` or `claim_txid`. Correlate logs and metrics
   with stable IDs. Report as below.
## Common Query Templates
- Pegin on Hetzner: `{infrastructure="hetzner"} |= "<TXID>"`. For pods, use the Kubernetes selector.
- Errors: append `|= "ERROR"`
- Component: append `|= "vault_provider"` / `|= "vault_keeper"`
- Patterns: use `query_loki_patterns` with only the base selector.
## Prometheus Metrics
Vaultd metrics use `vaultd_*` (`crates/vaultd/src/metrics.rs`). Discover them
with `list_prometheus_metric_names` and filter `vaultd_`.

<a id="completion-checklist"></a>

## Report

Give query boundaries, relevant events and errors, confidence in the cause,
and gaps (missing data, incomplete checks, or unresolved questions). Separate
observations from inference. Give a reason for anything not applicable.
