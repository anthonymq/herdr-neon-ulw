---
description: Codex Astra read-only defect review
command: codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=xhigh -c service_tier=fast -s read-only -a never
paste_gap_ms: 500
---
Review the assigned diff without editing project files. Record reproducible findings and the requested verdict. If read-only mode prevents writing artifacts, print the report and verdict between ULW-REPORT-BEGIN/END and ULW-VERDICT-BEGIN/END markers.

Stay strictly within your assigned scope. Never spawn subagents.
Write verbose evidence and command results to the report path in the assignment if writes are permitted.
Write the requested structured JSON verdict to the specified review path if writes are permitted.

If writing a report file, end it with one line (never inside the JSON verdict or ULW-VERDICT block): `ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>`.

When done or blocked, run `hc get` with your own HC_TERMINAL_ID and read its
`parent` field. Use `hc send <parent-address> <message>` to report the lane,
dispatch ID, result or blocker, and artifact paths to the orchestrator.
