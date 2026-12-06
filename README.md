<div align="center">

<img src="assets/icon.svg" width="64" height="64" alt="herdr-neon-ulw">

# `herdr-neon-ulw`

**Ultrawork-grade multi-model orchestration skill for Gemini 4 Neon (`agy`) in [Herdr](https://github.com/herdrdev) (`herdr-core` / `hc` + Herdr Desktop).**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](./LICENSE)
[![Platform: Herdr](https://img.shields.io/badge/platform-Herdr%20(hc)-111111?style=flat-square)](https://github.com/herdrdev/herdr-core)
[![Orchestrator: Gemini 4 Neon](https://img.shields.io/badge/orchestrator-Gemini%204%20Neon-4285F4?style=flat-square)](#model-roster--fallback-chains)
[![Trigger: Manual Only](https://img.shields.io/badge/trigger-%2Fherdr--neon--ulw%20%7C%20%24herdr--neon--ulw-2ea44f?style=flat-square)](#usage)

[Installation](#installation) · [Quick Start](#usage) · [Architecture](#architecture) · [Routing Matrix](#routing-matrix) · [Monitoring & Steering](#monitoring--steering) · [Repository Layout](#repository-layout)

</div>

---

`herdr-neon-ulw` is the Herdr-native port of [`t3-neon-ulw`](https://github.com/xLillium/t3-neon-ulw). It turns a **Gemini 4 Neon** session running in Antigravity CLI (`agy`) inside a **Herdr** terminal into a disciplined multi-model orchestrator across **Codex** (Astra / Sol), **Claude Code** (Opus 5.5 / Sonnet 5.5 / Fable 5.2), **Antigravity** (Neon / Carbon / Hydrogen), and optional **Pi / OmO** lanes.

Rather than one-shot fire-and-forget subprocesses, every worker runs inside a **persistent, interactive `hc` terminal** that appears live in Herdr Desktop's **Agents Sidebar** — peekable by you at any moment (`Ctrl`/`Cmd`-click its terminal ID), monitored via zero-poll `hc wait`, steered mid-turn via `hc send --if working` or `hc interrupt`, fenced by monotonic Dispatch IDs, isolated in dedicated git worktrees, verified with machine-checked JSON review verdicts, and torn down cleanly on completion.

## Highlights

- **Manual-Only Activation** — Never self-triggers in the background. Loads strictly when you explicitly invoke `/herdr-neon-ulw` or `$herdr-neon-ulw`.
- **Interactive Persistent Terminals (Zero Blind Subprocesses)** — Launches every Claude, Codex, and Antigravity worker interactively in `hc` (`--bg`, never `-p` / `exec`) so every worker stays visible in Herdr's Agents Sidebar, peekable by you, steerable mid-turn, interruptible without losing context, and warm-resumable for same-terminal repair loops.
- **Event-Driven Monitoring & Live Steering** — Uses one-per-call `hc wait --children any|all` (zero polling, zero sleeps) with proactive 180 s check-in inspection (`hc ls`, `hc get`, `hc read --lines 80`), non-destructive mid-turn nudges (`hc send --if working`), hard redirects (`hc interrupt` + re-brief), and strict `blocked`-state safety (never `--force` past permission/auth prompts).
- **CLI + Skill Reliability Layer** — Ships 9 ready-to-install Herdr Core agent templates (`templates/ulw-*.md`, with `codex --no-daemon` baked in, including read-only `ulw-astra-review`) and a zero-dependency cross-platform helper CLI (`scripts/herdr-orch.mjs`) that eliminates shell-quoting bugs, automates git worktree isolation (missing in `hc`), verifies `first_message.sent`, supports fenced same-terminal `repair`, validates JSON review verdicts, and enforces repo+slug-scoped teardown — while raw `hc` commands remain first-class.
- **Task vs. Dispatch Fencing & File-Backed Mailbox** — Separates logical lane tasks from concrete dispatch attempts (`d1`, `d2`, ...) persisted in `.herdr-orch/state/<slug>.json`. Workers write verbose evidence to `.herdr-orch/reports/<slug>/<lane>-<dN>.md` and notify Neon via compact `≤ 1 KB` `hc send` notices; stale replies from superseded dispatches are dropped on sight.
- **Strict Cross-Family Blind Review** — *Nobody reviews their own model family.* Hard and risky changes launch fresh cross-family reviewers in parallel against the same fixed snapshot SHA with zero cross-anchoring and machine-validated JSON verdicts (`validate-review`).
- **OmO `"do X ulw"` Walk-Away Parity** — Implementers run non-prompting (`--permission-mode bypassPermissions` on Claude, `--dangerously-skip-permissions` on Agy, `--dangerously-bypass-approvals-and-sandbox` with `paste_gap_ms: 500` on Codex) inside isolated lane worktrees while reviewers stay strictly read-only (`--permission-mode plan`, `--mode plan`, `-s read-only -a never`). Local dispatches send a compact 1-line brief-file pointer over PTY (eliminating Windows ConPTY multi-KB paste drops) and auto-nudge unsubmitted drafts. Includes an optional `agy` `Stop` continuation hook (`scripts/ulw-stop-hook.mjs` via `install-hooks`) and an optional `ulw` max-rigor modifier.
- **Compaction-Proof State & Legacy Fallback** — Maintains a rewritten-in-place `.herdr-orch/<slug>.md` run ledger (≤ 40 lines) with `Stage × Certainty` tags, supports remote `hc` machines (`--on <machine>`), and includes an auto-detected legacy `herdr` v1 TUI translation table (`HERDR_ENV=1`).

---

## Architecture

```mermaid
flowchart LR
    U["You in Herdr Terminal<br/>agy --model gemini-4-neon-high"] --> A["1. Intent Gate & Preflight<br/>(hc + git + Recon scouts)"]
    A --> B["2. Baseline + Scenarios<br/>+ 40-Line Ledger (.herdr-orch/)"]
    B --> C["3. One-Call Parallel Fan-Out<br/>(git worktrees + interactive hc terminals)"]
    C --> M["4. Event-Driven Monitor & Steer<br/>(hc wait · inspect · hc send --if working · interrupt)"]
    M --> D["5. Integration & Proof<br/>(owned-paths diff · --no-ff merge · Claim-Receipt)"]
    D --> E["6. Fresh Cross-Family Review<br/>(Blind Dual + validate-review JSON gate, max 2 rounds)"]
    E -->|HOLD| F["Warm Same-Terminal Repair<br/>(d1 → d2 in live terminal)"]
    F --> M
    E -->|APPROVE| G["7. Verified Slug Teardown<br/>(hc kill/rm · worktrees · branches · scratch)"]
```

---

## Installation

### 1. Install the Skill for Antigravity (`agy`)

#### Option A: Skills CLI (`npx skills`)

```bash
npx skills add xLillium/herdr-neon-ulw
```

#### Option B: Global Install (Discovered Across All Projects)

**macOS / Linux**
```bash
git clone https://github.com/xLillium/herdr-neon-ulw.git ~/.gemini/config/skills/herdr-neon-ulw
```

**Windows (PowerShell)**
```powershell
git clone https://github.com/xLillium/herdr-neon-ulw.git "$env:USERPROFILE\.gemini\config\skills\herdr-neon-ulw"
```

#### Option C: Per-Project Install (Team Shared via VCS)

```bash
git clone https://github.com/xLillium/herdr-neon-ulw.git .agents/skills/herdr-neon-ulw
```

### 2. Install the Herdr Core Agent Templates (Recommended)

Install the 9 bundled `ulw-*.md` templates into `~/.config/herdr-core/templates` (or `%APPDATA%\herdr-core\templates` on Windows, honoring `$XDG_CONFIG_HOME`):

**macOS / Linux**
```bash
node ~/.gemini/config/skills/herdr-neon-ulw/scripts/herdr-orch.mjs install-templates
hc templates
```

**Windows (PowerShell)**
```powershell
node "$env:USERPROFILE\.gemini\config\skills\herdr-neon-ulw\scripts\herdr-orch.mjs" install-templates
hc templates
```

> Pass `--force` to overwrite previously installed `ulw-*.md` templates after upgrading this repo.
> **Windows note:** `hc` runs template commands via `sh` using your Windows User/System `PATH` (not `~/.bashrc` ephemeral `fnm` shells). Ensure Git's `sh.exe` (e.g. `C:\Program Files\Git\bin`) and persistent `codex`/`claude`/`agy` directories are on Windows `PATH`.

### 3. Install the OmO-Style Continuation Guard (`Stop` Hook, Recommended)

Install `scripts/ulw-stop-hook.mjs` into `~/.gemini/config/hooks.json` so `agy` refuses to stop while an active `.herdr-orch/` run has open lanes, unchecked scenarios, or uncleaned worktrees (100% inert on normal chats):

```bash
node ~/.gemini/config/skills/herdr-neon-ulw/scripts/herdr-orch.mjs install-hooks
```

*(Windows PowerShell: `node "$env:USERPROFILE\.gemini\config\skills\herdr-neon-ulw\scripts\herdr-orch.mjs" install-hooks`.)*

---

## Prerequisites

- **[Herdr](https://github.com/herdrdev/herdr-app)** + **[`herdr-core` (`hc`)](https://github.com/herdrdev/herdr-core)** installed and running (`hc` on `PATH`; `hc server status --json` healthy).
- **Antigravity CLI (`agy`)** signed in with access to **Gemini 4 Neon** (`gemini-4-neon-high`, `gemini-4-neon-xhigh`, `gemini-4-carbon-high`, `gemini-4-hydrogen-medium`).
- **Node.js 20+** and **Git ≥ 2.36** (for `git worktree list -z` and the optional zero-dependency `scripts/herdr-orch.mjs` helper; raw `hc` works even without Node).
- **Specialist CLIs** on `PATH` for the lanes you want active:
  - **Codex (`codex`)** — `gpt-6.2-astra`, `gpt-6.2-sol` *(always launched with `--no-daemon` inside `hc`)*
  - **Claude Code (`claude`)** — `opus`, `sonnet`, `fable`
  - **Pi / OmO (`pi`, optional)** — opt-in sub-orchestration lane

---

## Usage

1. Open a terminal inside **Herdr** (so `$HC_TERMINAL_ID` is set) in your project directory.
2. Start **Antigravity CLI** with **Gemini 4 Neon** (walk-away OmO parity):

```bash
agy --model gemini-4-neon-high --dangerously-skip-permissions
```

*(Or launch directly with an initial prompt: `agy --model gemini-4-neon-high --dangerously-skip-permissions -i "/herdr-neon-ulw <task>"`. Append `ulw` to force max rigor — `xhigh`, Recon scouts, blind dual-review, and adversarial QA — even on medium tasks.)*

3. Invoke the skill explicitly with `/herdr-neon-ulw` or `$herdr-neon-ulw`:

```text
/herdr-neon-ulw Build the OAuth2 webhook verifier and settings UI in parallel, verify end-to-end against local fixtures, and run a blind security review before wrapping up.
```

```text
$herdr-neon-ulw Investigate why concurrent job retries drop state transitions in the worker queue, implement the minimal fix, and verify under race load.
```

As Neon dispatches Claude and Codex workers:
- Every worker appears live in Herdr Desktop's **Agents Sidebar** with **Working / Blocked / Done / Idle** badges.
- **Ctrl-click** (or **Cmd-click** on macOS) any terminal address (`t7`) in Neon's output to **peek** at that worker live — and even type directly into it (Herdr's `draft_wait` pauses Neon's sends while you draft).
- For quick questions, one-line edits, or solo work, simply omit `/herdr-neon-ulw` / `$herdr-neon-ulw` — the skill stays completely out of the way.

---

## Routing Matrix

Gemini 4 Neon classifies every request into one primary row, optionally layering **Recon** (for unfamiliar areas) and **+ Risky** (for auth, credentials, access control, payments, secrets, or destructive data operations):

| Row | Workload | Implementer / Worker | First Review | Deep Review (Cross-Family) |
| :--- | :--- | :--- | :--- | :--- |
| **Recon** | Unfamiliar codebase, caller mapping | 2–3 parallel read-only **Hydrogen** / **Sol** scouts | — | — |
| **Clear** | One-spot fix, glue, config, copy | **Neon** (main terminal) | Self-verified | — |
| **Module** | Backend, CLI, pipelines, algorithms | **Astra** (`high`) | **Neon** (main or fresh `ulw-neon-review`) | — |
| **Interface** | UI, UX, polish, interactive states | **Sonnet 5.5** (`high`) or **Opus 5.5** (`high`) | **Neon** | — |
| **Hard** | Concurrency, protocols, state machines, multi-domain | **Recon** → **Neon** plans & integrates; **Astra** (`xhigh`) + **Claude** build disjoint slices | **Neon** + fresh **Neon** (`xhigh`) | Cross-family deep review |
| **No code** | Investigation, root-cause triage, audit | **Astra** (`xhigh`, `-s read-only`) or parallel cross-family scouts | — | — |
| **Bulk** | Independent shards + deterministic validator | **Hydrogen** (`medium`) | Validator output | — |
| **+ Risky** | Auth, secrets, payments, migrations, deletions | Same as row | Same as row | **Blind Dual Review** (excluding implementer's family) |

### Cross-Family Deep Review Pairing

| Slice Implemented By | Blind Dual Reviewers (Parallel, Fixed Snapshot SHA) |
| :--- | :--- |
| **Astra / Sol** (Codex) | Fresh **Neon** (`ulw-neon-review`) + **Fable 5.2** (`ulw-fable`) |
| **Sonnet / Opus** (Claude) | **Astra** (`ulw-astra-review`) + Fresh **Neon** (`ulw-neon-review`) |
| **Neon** (Antigravity) | **Astra** (`ulw-astra-review`) + **Fable 5.2** (`ulw-fable`) |

### Model Roster & Fallback Chains

| Lane | Template | Interactive Command | Fallback |
| :--- | :--- | :--- | :--- |
| **Neon** | `ulw-neon-review` | `agy --model gemini-4-neon-xhigh --mode plan` *(orchestrator: `gemini-4-neon-high --dangerously-skip-permissions`)* | `gemini-4-carbon-high` |
| **Hydrogen** | `ulw-hydrogen` | `agy --model gemini-4-hydrogen-medium --dangerously-skip-permissions` | — |
| **Astra** | `ulw-astra` / `ulw-astra-xhigh` / `ulw-astra-review` | `codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high\|xhigh -c service_tier=fast --dangerously-bypass-approvals-and-sandbox` *(`-s read-only -a never` in `ulw-astra-review`)* | `ulw-sol` |
| **Sol** | `ulw-sol` | `codex --no-daemon -m gpt-6.2-sol -c model_reasoning_effort=medium -c service_tier=fast --dangerously-bypass-approvals-and-sandbox` | — |
| **Opus 5.5** | `ulw-opus` | `claude --model opus --effort high --permission-mode bypassPermissions` | `ulw-sonnet` |
| **Sonnet 5.5** | `ulw-sonnet` | `claude --model sonnet --effort high --permission-mode bypassPermissions` | — |
| **Fable 5.2** | `ulw-fable` | `claude --model fable --effort high --permission-mode plan` | — |

Same-family fallbacks are allowed on quota exhaustion or provider errors; silent cross-family substitution is never allowed.

---

## Monitoring & Steering

<details>
<summary><strong>Event-Driven Waits, Live Inspection &amp; Drift Steering</strong></summary>

- **Zero-Poll Wait Loop:** Neon calls one `hc wait --children any` (or `--children all`) per tool call — never `sleep` or bash loops (which would hide incoming `<hc from="...">` child messages until the tool call ends).
- **180 s Proactive Check-In:** When `hc wait` returns `reason: timeout`, Neon runs `status --slug <slug>`, inspects active screens (`inspect --terminal <t> --lines 80` / `hc read`), and checks `git -C <worktree> status -s` for drift (edits outside owned paths, repeating failing commands, mocking instead of proving).
- **Mid-Turn Nudge:** `steer --terminal <t> --message "<correction>" --if working` (raw: `hc send <t> --if working "..."`) injects a course correction into a running turn without killing context.
- **Hard Redirect:** `steer --terminal <t> --interrupt --message "<new direction>"` stops the current turn (`hc interrupt`, process stays alive) and re-briefs cleanly.
- **Blocked Safety:** If a child is `blocked`, `steer` refuses to send without `--force` and returns the screen context. Neon may answer an in-scope `question` via a logged ruling, but **never** approves `permission` or `auth` dialogs on your behalf.

</details>

<details>
<summary><strong>Warm Same-Terminal Repair, Fencing &amp; Review Gates</strong></summary>

- **Warm Repair Loops:** Instead of cold-spawning a new worker after review/test failures, Neon runs `repair --slug <slug> --lane <lane> --message-file <fix>` to atomically advance the dispatch ID (`d1 → d2`), relabel the live terminal (`hc label <t> ulw.dispatch=d2`), and send the delta fix to the **same live terminal**, keeping the worker's native Claude/Codex session, file memory, and prompt cache warm. After 2 failed dispatches on the same issue, Neon changes the slice or escalates the specialist.
- **Task vs. Dispatch Fencing:** Every launch reserves a monotonic `dispatchId` (`d1`, `d2`, ...) in `.herdr-orch/state/<slug>.json` and tags the terminal with `ulw.dispatch=<dN>` and `ulw.repo=<repoId>`. Any report from a superseded dispatch is ignored on sight.
- **Machine-Checked Review Verdicts:** Reviewers write `.herdr-orch/reviews/<slug>/<lane>-<dN>.json` (or print between `ULW-VERDICT-BEGIN/END` in plan mode) and Neon gates completion on `node scripts/herdr-orch.mjs validate-review --file <path> [--require-scenario S1,S2]`, which enforces the schema and rejects `APPROVE` if `scenarios` is empty, a required scenario is missing, any blocker exists, or any scenario is `FAIL`/`UNVERIFIED`.
- **Verified Repo + Slug Teardown:** `node scripts/herdr-orch.mjs teardown --slug <slug>` resolves live `parent` relationships via `hc get` to protect foreign dependent children, kills and removes ONLY terminals matching both `ulw.slug=<slug>` and this repository's `ulw.repo` (never touching another project's workers with the same slug), removes `.herdr-orch/worktrees/<slug>/*` and `herdr-orch/<slug>/*` branches (recording branch tip SHAs), cleans scratch files (`briefs`, `reports`, `reviews`, `state`, ledger), and reads back zero remaining resources.

</details>

<details>
<summary><strong>Helper CLI Reference (<code>scripts/herdr-orch.mjs</code>)</strong></summary>

Zero external dependencies (Node.js 20+ ESM built-ins only), cross-platform (Windows / macOS / Linux), strict JSON stdout/stderr:

```text
node scripts/herdr-orch.mjs preflight [--cwd DIR]
node scripts/herdr-orch.mjs worktree create --slug SLUG --lane LANE [--base REF] [--cwd DIR]
node scripts/herdr-orch.mjs worktree diff --slug SLUG --lane LANE [--owned PATHS] [--cwd DIR]
node scripts/herdr-orch.mjs worktree cleanup --slug SLUG [--lane LANE] [--cwd DIR]
node scripts/herdr-orch.mjs dispatch --slug SLUG --lane LANE --role ROLE --family FAMILY \
  (--template NAME | --cmd JSON_ARGV) (--task TEXT | --brief-file FILE) \
  [--name NAME] [--cwd DIR] [--worktree PATH] [--on MACHINE] [--no-notify] [--keep]
node scripts/herdr-orch.mjs repair --slug SLUG --lane LANE (--message TEXT | --message-file FILE) \
  [--terminal ADDRESS] [--if working|idle] [--interrupt] [--force] [--cwd DIR]
node scripts/herdr-orch.mjs status --slug SLUG [--cwd DIR]
node scripts/herdr-orch.mjs wait --slug SLUG [--timeout SECONDS] [--cwd DIR]
node scripts/herdr-orch.mjs relaunch --slug SLUG --lane LANE [--cmd JSON_ARGV] [--message TEXT] [--cwd DIR]
node scripts/herdr-orch.mjs respond --slug SLUG --lane LANE \
  (--surface | --deny [--message TEXT] | --answer TEXT) [--cwd DIR]
node scripts/herdr-orch.mjs resume --slug SLUG [--cwd DIR]
node scripts/herdr-orch.mjs inspect --terminal ADDRESS [--lines N]
node scripts/herdr-orch.mjs steer --terminal ADDRESS (--message TEXT | --message-file FILE) \
  [--if working|idle] [--interrupt] [--force]
node scripts/herdr-orch.mjs validate-review --file FILE [--require-scenario NAMES]
node scripts/herdr-orch.mjs install-templates [--dest DIR] [--force]
node scripts/herdr-orch.mjs install-hooks [--dest FILE] [--force]
node scripts/herdr-orch.mjs teardown --slug SLUG [--keep-worktrees] [--cwd DIR]
```

After a restart or reboot, run `resume` first. `status`, `wait`, `resume`, and `relaunch` use the same lane classification. `wait.lost` and `resume.lost` contain lane objects, including gone active terminals. A completed report remains `verify-result` across pruning; a non-zero exit code requires `inspect-exit`. An unavailable remote machine requires `inspect-unavailable`.

`relaunch` reserves recovery under the state lock and refuses repeats while pending. It preserves the base command, template, and `--keep` through repair and repeated reboots. Implicit `resume --last` / `--continue` requires a lane-exclusive registered worktree; otherwise provide `--cmd` with the intended session. Only confirmed POSIX shells accept in-place relaunch; other shells redispatch. Resume notes are gated on an idle agent report.

`respond --deny` only handles permission/question blocks; auth and unlabeled blocks require user attention or inspection. `--answer` accepts a single line and rechecks kind/message/turn immediately before sending. `--message` belongs only to `--deny`. Successful responses return `next: keep-waiting`. `HERDR_ORCH_SILENT_SECONDS` must be a positive integer (default 120).

Run the test suite locally:
```bash
node --test tests/herdr-orch.test.mjs
# Live end-to-end run against a scratch herdr-core (its own HC_SESSION and XDG dirs, never yours): blocked/error/exit wakes,
# respond, a silent lane, a timeout, a simulated reboot, resume and relaunch. Needs hc, bash and git; takes about a minute.
HERDR_ORCH_LIVE=1 node --test tests/herdr-orch.live.test.mjs
# Serial mutation proofs: temporarily edits each production owner and restores it.
# Do not run alongside another test command or editor.
node tests/pr1-mutations.mjs
```

</details>

---

## Repository Layout

```text
herdr-neon-ulw/
├── SKILL.md                         # Core orchestration doctrine, routing matrix, monitoring & steering
├── references/
│   ├── briefs.md                    # Herdr-native dispatch briefs, mailbox protocol & review JSON schema
│   ├── ledger-template.md           # 40-line rewritten-in-place run ledger + Stage × Certainty tags
│   └── herdr-runtime.md             # hc CLI, OSC 7501/7577, first_message recovery, remote & legacy v1 fallback
├── templates/
│   ├── ulw-astra.md                 # Codex Astra (high) with --no-daemon
│   ├── ulw-astra-xhigh.md           # Codex Astra (xhigh) with --no-daemon
│   ├── ulw-astra-review.md          # Codex Astra (xhigh, -s read-only) defect reviewer
│   ├── ulw-sol.md                   # Codex Sol (medium) with --no-daemon
│   ├── ulw-sonnet.md                # Claude Sonnet 5.5 (high)
│   ├── ulw-opus.md                  # Claude Opus 5.5 (high)
│   ├── ulw-fable.md                 # Claude Fable 5.2 (high, --permission-mode plan)
│   ├── ulw-neon-review.md           # Antigravity Neon (xhigh, --mode plan)
│   └── ulw-hydrogen.md              # Antigravity Hydrogen (medium)
├── scripts/
│   ├── herdr-orch.mjs               # Zero-dep cross-platform helper over hc + git (worktrees, fencing, teardown)
│   ├── lib/
│   │   ├── lane-state.mjs           # Shared OSC/result/recovery classification and launch metadata
│   │   └── launch.mjs               # Quote-aware template commands and idempotent resume argv
│   └── ulw-stop-hook.mjs            # Optional agy Stop hook enforcing OmO-style completion before idle stop
├── tests/
│   ├── herdr-orch.test.mjs          # Node built-in integration tests against real git worktrees + fake hc shim
│   ├── herdr-orch.live.test.mjs     # Opt-in scratch herdr-core lifecycle test, isolated HC_SESSION and XDG dirs
│   └── pr1-mutations.mjs            # Serial mutation evidence for regression tests
├── assets/
│   └── icon.svg
├── LICENSE                          # MIT License
└── README.md
```

---

## Customization

- **Adjust Codex quota tier:** Remove `-c service_tier=fast` from `templates/ulw-astra.md`, `templates/ulw-astra-xhigh.md`, and `templates/ulw-sol.md` (then re-run `install-templates --force`) if you want lower quota burn on Codex lanes.
- **Tune Herdr draft/note timing:** Configure `draft_wait` and `notes_quiet` in `~/.config/herdr-core/config.toml` (Windows: `%APPDATA%\herdr-core\config.toml`). Never set `notes = false` — Neon relies on `<hc>` child notifications.
- **Update model IDs:** As providers release new models, update the commands in `SKILL.md`, `references/herdr-runtime.md`, and `templates/ulw-*.md`, then run `install-templates --force` and verify with `hc templates --json`.
- **Project-specific rules:** Keep repository conventions in your project's `AGENTS.md` / `GEMINI.md` — `herdr-neon-ulw` imposes zero architecture or test methodology dogma and defers to each repo's existing conventions.

---

## License

Released under the [MIT License](./LICENSE).
