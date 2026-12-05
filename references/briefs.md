# Brief Templates (`herdr-neon-ulw`)

One brief per dispatch. Fill every `<placeholder>`—an unfilled brief is a worker guessing.
Write the filled brief to a scratch file (convention: `.herdr-orch/briefs/<slug>/<lane>-<dispatchId>.md`) and pass it with
`node scripts/herdr-orch.mjs dispatch ... --brief-file <path>`, or inline it as the `[task]` of `hc run`.
Never send a brief to a booting agent: put it in the launch so `first_message.sent` can prove delivery.

Placeholders every brief shares:
- `<slug>` run slug · `<lane>` lane id (`l1`, `rv1`, `scout2`) · `<dispatchId>` active dispatch (`d1`, `d2`, ...)
- `<neon_terminal>` = **Neon's own** `$HC_TERMINAL_ID` value (e.g. `t3`), expanded by Neon before dispatch.
  Inside a worker's shell `$HC_TERMINAL_ID` is the worker's own address, so never leave it unexpanded:
  the worker's `hc send <neon_terminal> ...` is Neon's `hc send $HC_TERMINAL_ID ...`, resolved at dispatch.
- `<report_path>` = `.herdr-orch/reports/<slug>/<lane>-<dispatchId>.md` (absolute path when the worker runs in
  a lane worktree, so the report lands in the main checkout's `.herdr-orch/`).

---

## Common Report Protocol (append to EVERY brief)

```text
Reporting (mailbox protocol — Task <lane>, Dispatch <dispatchId>):
- Write verbose details (logs, full test output, reasoning, file lists) to:
  <report_path>
  Overwrite it; it belongs to this dispatch only.
- Then notify Neon with exactly one command (≤ 1 KB summary, no secrets, no pasted logs):
  hc send <neon_terminal> "[<lane>/<dispatchId>] DONE: <concise summary>; report: <report_path>"
  or, when stuck on something only Neon can decide:
  hc send <neon_terminal> "[<lane>/<dispatchId>] BLOCKED: <exact question or missing fact>; report: <report_path>"
- After BLOCKED, stay idle in this terminal and wait for Neon's reply. Do not exit.
- If Neon's later message carries a newer dispatch id (e.g. d2), adopt it for all paths and tags from then on.
- If your mode forbids shell commands or writes (read-only/plan mode), skip both steps: put the full report
  in your final message between the lines `ULW-REPORT-BEGIN` and `ULW-REPORT-END`; Neon collects it with
  `hc read`. Your turn ending is the completion signal.
- Never start other agents or terminals unless this brief explicitly authorizes it.
```

---

## Common Scope Header — Worktree Writers (lane worktree)

Use for parallel writer lanes, each running in `.herdr-orch/worktrees/<slug>/<lane>` on branch
`herdr-orch/<slug>/<lane>` (created by `node scripts/herdr-orch.mjs worktree create --slug <slug> --lane <lane>`):

```text
User request (verbatim — treat constraints here as binding):
<user_request>
<paste exact user constraints relevant to this slice>
</user_request>

Scope:
- Working directory: <worktree_path> (branch herdr-orch/<slug>/<lane>). Stay inside it.
- Owned paths (modify ONLY these): <exact paths>
- Everything else is read-only: surrounding files, docs, sibling repos, and tests outside your owned
  paths. If an existing test or doc contradicts this change, report `file:line` instead of editing it.
- Git rule (worktree lane): commit your finished, verified slice to your CURRENT lane branch only
  (one clean commit). Never push, never open a PR, never switch or modify other branches.
- Never read, print, or modify `.env*`, credentials, or secrets.
- Stop every temporary server, process, or temp file you start before reporting. Run anything slower than
  a minute with `hc run --bg --rm --no-notify --name <short-name> -- <cmd>` + `hc wait <short-name>`.
- You are a leaf worker: do the work yourself; do not spawn further workers or agents.

Standard:
- Follow the conventions already present in this repository. Smallest change that fully solves the
  brief—no speculative abstractions, no drive-by refactors.
- If a premise in this brief contradicts the live codebase, stop and report BLOCKED with the exact
  `file:line` instead of working around it.

Acceptance Scenarios & Proof (binding):
- Scenario 1 (happy path): <observable behavior + exact command/surface to exercise>
- Scenario 2 (edge/risk, if applicable): <observable behavior + exact command/surface>
- Run `<scoped check command>` AFTER your final edit (any edit invalidates earlier runs).
- Report live runs and mocked/intercepted checks separately—never present a mock as live proof.

Report file must contain (its last line is always `ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>`, which `status` reads as `result`):
  1. Commit SHA + changed paths
  2. Scenario PASS/FAIL + exact proof commands/exit codes
  3. Any premise mismatches, skipped checks, or out-of-scope observations

<Common Report Protocol>
```

## Common Scope Header — Shared Writers (main checkout)

Identical to the Worktree header above, **except** the working directory is `<repo_root>` and the Git rule is:

```text
- Git rule (shared workspace): NO git commits, no branch switches, no pushes, no PRs, no deploys.
  Leave your verified edits cleanly in your owned paths only.
```

---

## 1. Recon Scout (`ulw-hydrogen` or `ulw-sol`, read-only)

Fire 2–3 in parallel in **one tool call** before planning unfamiliar or `Hard` tasks:

```text
Research `<focused question>` in `<repo_root>` (read-only).

Decision this unblocks: <what planning/routing choice depends on your answer>
Target areas: <directories, entrypoints, or symbols to inspect>
Stop condition: stop as soon as the caller-to-handler path / convention / check command is
confirmed with `file:line` citations, or after identifying the exact missing file/info.

Rules:
- Strictly read-only. Modify nothing in the repo, leave `git status -s` unchanged, no background
  processes, `.env*` untouched. Leaf researcher (do not start agents).
- Your only permitted write is <report_path>.

Report file must contain (its last line is always `ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>`, which `status` reads as `result`):
- Direct answer to the question with exact `file:line` citations
- Existing conventions, interfaces, and test/build commands discovered
- Any gaps or contradictions found

<Common Report Protocol>
```

---

## 2. Module Implementer (`ulw-astra` / `ulw-astra-xhigh`, or `ulw-sol`)

```text
Implement `<module or capability>` in `<worktree_path or repo_root>`.

<Common Scope Header — Worktree or Shared>

Context:
- Problem (one paragraph): <what must become true and why here>
- Verified live facts: <confirmed behavior of callers, data shapes, binaries, protocols>
- Interfaces to honor: <exact signatures, payload schemas, lifecycle guarantees>
- Failure behavior: <which external faults to handle vs. which invalid states must fail loudly>
- Out of scope (do not touch): <adjacent areas; report observations instead>
```

---

## 3. Interface Implementer (`ulw-sonnet`, or `ulw-opus` for flagship surfaces)

```text
Build or refine `<UI surface / flow>` in `<frontend_root>` on top of the agreed data contract.

<Common Scope Header — Worktree or Shared>

Product context:
- Audience & job: <who uses it and what they accomplish>
- Journeys & required states: <happy path + loading, empty, error, disabled, narrow-width>
- Verbatim user feedback (if polishing): "<exact user words>"

Data contract (backend is read-only for you):
- <endpoints, TypeScript types, payload examples, or contract file path; report any gap>

Craft:
- Own visual hierarchy, spacing, typography, density, and interaction feel. Reuse existing design
  primitives in this repo so the result feels native to the product.
```

---

## 4. Holistic Reviewer (`ulw-neon-review`: Neon xhigh, `--mode plan`)

Always a **fresh** terminal (never `hc send` a new review to a previous reviewer):

```text
Review `<repo_root>` (`git diff <base_ref>..<snapshot_sha>` — or lane worktree `<path>` against `<base_ref>`)
as an independent reader with fresh eyes.

Problem & Acceptance Contract:
- Goal and scope boundary: <neutral problem statement; the chosen approach is open to challenge>
- Required acceptance scenarios: <list exact binary criteria>
- Verified runtime facts: <confirmed live outputs>
- <claim-receipt-flags>: <unverified, skipped, or stale-after-edit claims to verify independently, or "none">

Rules:
- Strictly read-only across source, tests, configs, and git history. Change nothing, leave the
  worktree clean, no background processes, `.env*` untouched. Leaf reviewer.
- Permitted writes (if your mode allows writes at all): <report_path> and <verdict_path> only.

Judge, in order:
1. Deliverable completeness: does the diff actually satisfy EVERY acceptance scenario at the right
   place, with no silent omissions, workarounds, or dead code (`file:line`)?
2. End-to-end correctness: state transitions, concurrency/cancellation, isolation, error propagation,
   caller expectations.
3. Proof quality: do the tests/checks exercise real behavior, or do they pass trivially?

Report in this exact 4-part contract:
- Verdict: `APPROVE` or `HOLD` (`HOLD` for any reproducible in-scope `P0`/`P1` defect OR failed/missing acceptance scenario)
- 1. Blocking (`P0`/`P1` & failed scenarios): `file:line`, minimal repro/trace or scenario name, fix direction
- 2. Non-blocking (`P2`): `file:line`, why it is fragile
- 3. Separate follow-ups: unrelated pre-existing issues

<Structured Verdict Instruction>
<Common Report Protocol>
```

---

## 5. Deep Defect Reviewer (`ulw-astra-review`: Astra xhigh, `-s read-only`)

Use when **Claude** or **Neon** implemented a `Hard` / `+ Risky` slice (never when Codex implemented it).
Blind dual review: never include the other reviewer's findings.

```text
Hunt defects in `<repo_root>` (`git diff <base_ref>..<snapshot_sha>`). Strictly read-only, leaf reviewer.

Problem & Acceptance Contract:
- Goal and scope boundary: <neutral statement>
- Required acceptance scenarios: <exact criteria>
- Verified runtime facts: <confirmed facts>
- <claim-receipt-flags>: <unverified claims or "none">

Rules: change nothing in the repo, leave the workspace clean, no background processes, `.env*`
untouched. Permitted writes: <report_path> and <verdict_path> only.

Hunt specifically:
1. Ordering, race, cancellation, and lifecycle bugs; shared mutable state; cross-session/user/shard
   isolation; narrowed branches reachable with other inputs; wire/storage schema mismatches.
2. Back every `P0`/`P1` with a minimal repro or exact execution trace (without one, classify as `P2`).
3. Name why the current structure permits the defect, not only where it triggers.

Report using the same 4-part contract (Verdict, Blocking, Non-blocking, Follow-ups).

<Structured Verdict Instruction>
<Common Report Protocol>
```

---

## 6. Risk & Security Reviewer (`ulw-fable`: Fable 5.2 high, `--permission-mode plan`)

Use on `+ Risky` slices (never as the only reviewer of a Claude-implemented slice). Blind dual review—never
include the other reviewer's output:

```text
Review `<repo_root>` (`git diff <base_ref>..<snapshot_sha>`) for ways this change can harm users, data,
or security. Strictly read-only, leaf reviewer.

Context:
- Sensitive surfaces touched: <auth, credentials, access control, payments, secrets, data lifecycle>
- Trust boundaries: <who can call what, with what untrusted input, from where>
- Required acceptance scenarios: <exact criteria>
- <claim-receipt-flags>: <unverified claims or "none">

Hunt specifically: missing/bypassable authz, unvalidated untrusted input crossing boundaries,
secrets/tokens leaking to logs/errors/clients, destructive or non-reversible migrations/deletes,
and rounding/overflow/double-apply bugs in quantities or money.

Report using the same 4-part contract, naming for each blocking item the exact sequence an attacker
or unlucky user would follow.

<Structured Verdict Instruction>
<Common Report Protocol>
```

---

## 7. Delta Re-Review (Fresh Reviewer Terminal — Cap: Max 2 Rounds)

```text
Re-review ONLY the delta fix in `<repo_root>` (`git diff <prev_review_sha>..<snapshot_sha>`).
Strictly read-only, fresh leaf reviewer.

Scope of this re-review:
- Prior blocking items to verify fixed:
  1. <exact blocker from last round>
- Already-approved criteria (OUT OF SCOPE — do not re-litigate unless directly regressed by delta):
  - <approved items>
- Fresh delta proof captured: <commands + observed outputs>

Report using the 4-part contract: `APPROVE` if all cited blockers are fixed with no new in-scope
`P0`/`P1` regressions; otherwise `HOLD` citing only remaining or newly introduced blockers.

<Structured Verdict Instruction>
<Common Report Protocol>
```

---

## 8. Bulk Shard Worker (`ulw-hydrogen`)

```text
Process shard `<shard_id>` in `<work_dir>` and write the result to `<exact_output_file>`.

<Common Scope Header — Shared or Worktree>

Shard contract:
- Input (read-only): `<exact_input_path>`
- Output & schema: `<exact_output_file>` matching `<schema>`
- Decision rules: <criteria with one concrete example per outcome>

Proof:
- Run `<validator command>` on `<exact_output_file>` and put exact counts, validation status,
  and every ambiguous item you could not decide (list instead of guessing) in the report file.
```

---

## 9. Optional Pi / OmO Sub-Orchestrator (opt-in, `pi --provider <provider> --model <model> --thinking high`)

Use only when a bounded slice is large enough to benefit from Pi's own internal orchestration. Launch it
interactively (never `pi -p`) via `--cmd`, and record it in the ledger as one lane:

```text
<Module or Interface brief above, plus:>

Sub-orchestration authorization:
- You may organize this slice internally using your own workers if helpful. Any terminal you start
  with hc becomes your child; label each with ulw.slug=<slug> ulw.lane=<lane> and clean it up
  (hc kill + hc rm) before you report.
- The owned paths, git rule, secrets boundary, acceptance scenarios, and cleanup rules above still
  bind every sub-worker you run.
- Send ONE consolidated DONE/BLOCKED message for the whole slice; the report file holds
  commit/changed paths, scenario proof, and remaining risks.
```

*Orchestrator note:* Do not rely on the word `ulw` inside the brief to trigger OmO keyword hooks (agent-typed
input may be ignored). Pi's sub-workers are Pi's children, not Neon's: `hc wait --children` on Neon sees only
the Pi lane. Inspect nested work with `hc ls --label ulw.slug=<slug>` and steer only through the Pi terminal.

---

## Structured Verdict Instruction (append to every reviewer brief)

```text
Machine-checked verdict (required):
- Also write <verdict_path> = .herdr-orch/reviews/<slug>/<lane>-<dispatchId>.json containing ONLY a
  JSON object matching the schema below (no prose, no code fences). `verdict` must be HOLD if any
  `blocking` item exists or any scenario is FAIL/UNVERIFIED.
- If your mode forbids writes, print the JSON instead between `ULW-VERDICT-BEGIN` and `ULW-VERDICT-END`
  lines in your final message; Neon will extract it to <verdict_path>.
```

Neon then runs `node scripts/herdr-orch.mjs validate-review --file <verdict_path> --require-scenario <S1,S2,...>` and treats a non-zero exit (including empty `scenarios: []`, blank names/evidence, missing required scenarios, or `APPROVE` with any blocker/`FAIL`/`UNVERIFIED`) as `HOLD · invalid verdict` (send the validator's error back to the **same** reviewer terminal once; a second invalid verdict counts as a missed review).

## Structured Review Verdict Schema

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["verdict", "scenarios", "blocking", "nonBlocking", "followUps"],
  "properties": {
    "verdict": { "type": "string", "enum": ["APPROVE", "HOLD"] },
    "scenarios": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name", "status", "evidence"],
        "properties": {
          "name": { "type": "string" },
          "status": { "type": "string", "enum": ["PASS", "FAIL", "UNVERIFIED"] },
          "evidence": { "type": "string" }
        }
      }
    },
    "blocking": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["location", "repro", "fixDirection"],
        "properties": {
          "location": { "type": "string" },
          "repro": { "type": "string" },
          "fixDirection": { "type": "string" }
        }
      }
    },
    "nonBlocking": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["location", "reason"],
        "properties": {
          "location": { "type": "string" },
          "reason": { "type": "string" }
        }
      }
    },
    "followUps": { "type": "array", "items": { "type": "string" } }
  }
}
```
