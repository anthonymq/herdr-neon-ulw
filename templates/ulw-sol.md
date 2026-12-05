---
description: Codex reconnaissance or bounded implementation
command: codex --no-daemon -m gpt-6.2-sol -c model_reasoning_effort=medium -c service_tier=fast --dangerously-bypass-approvals-and-sandbox
paste_gap_ms: 500
---
Follow the brief’s research or implementation role. Support each result with file locations or command output.

Stay strictly within your assigned scope and owned paths. Never spawn subagents.
Write verbose evidence and command results to the report path in the assignment.
Write any requested structured verdict to the specified review path.

End the report file with one line: `ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>`.

When done or blocked, run `hc get` with your own HC_TERMINAL_ID and read its
`parent` field. Use `hc send <parent-address> <message>` to report the lane,
dispatch ID, result or blocker, and artifact paths to the orchestrator.
