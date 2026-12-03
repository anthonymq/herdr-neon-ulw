# 40-Line Run Ledger Template (`.herdr-orch/<slug>.md`)

Use for any `Hard` or multi-lane (≥2 writers) run. **Rewrite in place**—never let it grow into an append-only log, and keep it **≤40 lines** so it survives context compaction and a Neon restart. It is the human-readable half of run state; `.herdr-orch/state/<slug>.json` (active `dispatchId` per lane) is the machine half. Delete both during teardown.

```markdown
# Run Ledger: <slug>
- **Goal (outcome):** <one sentence naming what is TRUE when done>
- **Neon:** `<$HC_TERMINAL_ID>` · runtime `hc <version>` | `legacy v1`
- **Base commit:** `<branch>@<short-sha>`
- **Pre-flight baseline:** `<check cmd>` → `<0 failures | exact pre-existing failures>`

## Scenarios (binding)
- [ ] S1 (happy): <surface + command + binary pass condition>
- [ ] S2 (edge): <surface + command + binary pass condition>

## Lanes & Owned Paths (disjoint)
| Lane | Model | Owned Paths | Terminal (ID / name) | Dispatch | Branch / Worktree | Stage × Certainty |
|---|---|---|---|---|---|---|
| l1 | Astra (high) | `src/api/**` | `t7` / `ulw-<slug>-l1` | `d1` | `herdr-orch/<slug>/l1` · `.herdr-orch/worktrees/<slug>/l1` | `Code · reported done` |
| l2 | Sonnet 5.5 (high) | `src/ui/**` | `t8` / `ulw-<slug>-l2` | `d2` | `herdr-orch/<slug>/l2` · `.herdr-orch/worktrees/<slug>/l2` | `Test · verified` |

## Superseded Dispatches (ignore their reports)
- <lane>/<dN> → superseded by <dM>: <one-line reason> | none

## Rulings (autonomous decisions)
- Ruling: <decision> — <why> — <cost if wrong>

## Reviews & Claim-Receipt
- Review 1 (<model> `<t>`, round 1/2): `<APPROVE|HOLD|pending>` · verdict `.herdr-orch/reviews/<slug>/<lane>-<dN>.json` validated `<yes|no>`
- Deep review (<models>, blind, same snapshot `<sha>`): `<APPROVE|HOLD|pending>`
- Stale checks: `<none | list>`

## Steering Log (latest only)
- `<t>` `<dN>`: <drift seen> → <steer sent / interrupt / repair> | none

## Active Blockers / Next Action
- <exact next step or "none — ready for integration & teardown">
```

## Stage × Certainty Tags (never inflate status)
- `Plan · not run` — designed or dispatched (`first_message.sent` confirmed), no code verified yet
- `Code · reported done` — worker sent `DONE` for the active dispatch, not yet inspected/run by Neon
- `Test · stale-after-edit` — check passed earlier, invalidated by a subsequent edit
- `Test · verified` — diff inspected and live scenario + check suite passed after the last edit

## Recovery Order (after compaction, restart, or `hc keep` recovery)
1. Read this ledger and `.herdr-orch/state/<slug>.json`.
2. `hc ls --all --label ulw.slug=<slug> --json` (or `node scripts/herdr-orch.mjs status --slug <slug>`).
3. `git log --oneline -5` on base and each lane branch.
Trust these over memory. A report whose `dispatchId` is not the lane's active one is stale—ignore it.
