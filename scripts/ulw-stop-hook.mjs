#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

const MAX_CONTINUATIONS = 5

function readStdin() {
  try { return fs.readFileSync(0, 'utf8') } catch { return '' }
}

function inspectWorkspace(cwd) {
  if (!cwd) return null
  const scratch = path.join(cwd, '.herdr-orch')
  if (!fs.existsSync(scratch)) return null

  const stateDir = path.join(scratch, 'state')
  const worktreesDir = path.join(scratch, 'worktrees')
  const pending = []

  // 1. Active state files (.herdr-orch/state/<slug>.json)
  if (fs.existsSync(stateDir)) {
    for (const file of fs.readdirSync(stateDir).filter(f => f.endsWith('.json')).sort()) {
      const slug = file.slice(0, -'.json'.length)
      try {
        const state = JSON.parse(fs.readFileSync(path.join(stateDir, file), 'utf8'))
        const activeLanes = Object.entries(state.lanes ?? {})
          .filter(([, lane]) => lane?.activeDispatchId || lane?.worktreePath)
          .map(([name, lane]) => name + (lane.activeDispatchId ? '/' + lane.activeDispatchId : ''))
        pending.push(
          'run "' + slug + '" has uncleaned state' +
          (activeLanes.length ? ' (lanes: ' + activeLanes.join(', ') + ')' : '')
        )
      } catch {
        pending.push('run "' + slug + '" has unreadable state file')
      }
    }
  }

  // 2. Unchecked acceptance scenarios in active ledgers (.herdr-orch/<slug>.md)
  for (const file of fs.readdirSync(scratch).filter(f => f.endsWith('.md')).sort()) {
    const slug = file.slice(0, -'.md'.length)
    try {
      const text = fs.readFileSync(path.join(scratch, file), 'utf8')
      const unchecked = text.split(/\r?\n/).filter(line => /^\s*-\s*\[\s\]\s+/.test(line)).length
      if (unchecked > 0) {
        pending.push('ledger "' + slug + '" has ' + unchecked + ' unchecked scenario(s)')
      } else {
        pending.push('ledger "' + slug + '.md" still exists (teardown not completed)')
      }
    } catch { /* ignore */ }
  }

  // 3. Uncleaned worktrees (.herdr-orch/worktrees/<slug>/<lane>)
  if (fs.existsSync(worktreesDir)) {
    for (const slug of fs.readdirSync(worktreesDir).sort()) {
      const slugDir = path.join(worktreesDir, slug)
      try {
        if (!fs.statSync(slugDir).isDirectory()) continue
        const lanes = fs.readdirSync(slugDir)
        if (lanes.length) pending.push('uncleaned worktrees for "' + slug + '": ' + lanes.join(', '))
      } catch { /* ignore */ }
    }
  }

  return pending.length ? pending : null
}

function decide(input) {
  if (!input || typeof input !== 'object') return {}
  if (input.error) return {}
  if (input.fullyIdle === false) return {}
  if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return {}
  const attempt = Number(input.executionNum ?? 0)
  if (!Number.isFinite(attempt) || attempt >= MAX_CONTINUATIONS) return {}

  const candidates = [
    ...(input.cwd ? [input.cwd] : []),
    ...(Array.isArray(input.workspacePaths) ? input.workspacePaths : []),
  ]
  const seen = new Set()
  const allPending = []
  for (const dir of candidates) {
    if (typeof dir !== 'string' || !dir.trim()) continue
    const resolved = path.resolve(dir)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    const found = inspectWorkspace(resolved)
    if (found) allPending.push(...found)
  }
  if (!allPending.length) return {}

  return {
    decision: 'continue',
    reason:
      'herdr-neon-ulw continuation guard (' + (attempt + 1) + '/' + MAX_CONTINUATIONS + '): ' +
      'orchestration run is not finished yet — ' + allPending.join('; ') + '. ' +
      'Finish waiting on active lanes, verify every pre-dispatch scenario on its real surface after the last edit, ' +
      'complete cross-family review + validate-review, and run `teardown --slug <slug>` before finishing. ' +
      'If blocked on one of the 4 hard user boundaries (destructive op, security/secrets, external side effect, or broken premise), ' +
      'report the exact blocker clearly and clean up or pause safely.',
  }
}

const raw = readStdin().trim()
let parsed = null
if (raw) {
  try { parsed = JSON.parse(raw) } catch { parsed = null }
}
process.stdout.write(JSON.stringify(decide(parsed)) + '\n')
