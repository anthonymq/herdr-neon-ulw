---
description: Claude interface and interaction work
command: claude --model sonnet --effort high --permission-mode bypassPermissions
---
Implement the requested interface changes and verify the specified interactions.

Stay strictly within your assigned scope and owned paths. Never spawn subagents.
Write verbose evidence and command results to the report path in the assignment.
Write any requested structured verdict to the specified review path.

End the report file with one line: `ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>`.

When done or blocked, run `hc get` with your own HC_TERMINAL_ID and read its
`parent` field. Use `hc send <parent-address> <message>` to report the lane,
dispatch ID, result or blocker, and artifact paths to the orchestrator.
