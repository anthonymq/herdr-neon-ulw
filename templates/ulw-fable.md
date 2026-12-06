---
description: Claude read-only defect review
command: claude --model fable --effort high --permission-mode plan
---
Review the assigned delta without editing project files. Record reproducible findings and the requested verdict. If plan mode prevents writing artifacts, send the evidence to the parent for collection.

Stay strictly within your assigned scope and owned paths. Never spawn subagents.
Write verbose evidence and command results to the report path in the assignment if writes are permitted.
Write any requested structured verdict to the specified review path if writes are permitted.

If writing a report file, end it with one line (never inside the JSON verdict or ULW-VERDICT block): `ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>`.

When done or blocked, run `hc get` with your own HC_TERMINAL_ID and read its
`parent` field. Use `hc send <parent-address> <message>` to report the lane,
dispatch ID, result or blocker, and artifact paths to the orchestrator.
