import fs from 'node:fs'

// hc get carries the full OSC record; compact hc ls rows only carry its state.
export function osc7501(status) {
  if (!status) return null
  if (typeof status === 'string') return { state: status, kind: null, msg: null, title: null, progress: null, app: null }
  const { state = null, kind = null, msg = null, title = null, progress = null, app = null } = status
  return { state, kind, msg, title, progress, app }
}

const RESULT_LINE = /^ULW-RESULT:[ \t]*(DONE|BLOCKED|FAILED)(?:[ \t]+(.*)|$)/gm
export function resultOf(reportPath) {
  if (!reportPath || !fs.existsSync(reportPath)) return null
  const last = [...fs.readFileSync(reportPath, 'utf8').slice(-65536).matchAll(RESULT_LINE)].at(-1)
  return last ? { verdict: last[1], summary: last[2]?.trim() || null } : null
}

export function silentSeconds(value) {
  if (value === undefined) return 120
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw Object.assign(new Error('HERDR_ORCH_SILENT_SECONDS must be a positive integer'), { code: 'USAGE' })
  }
  return Number(value)
}

export function shellName(argv = []) {
  return String(argv[0] ?? '').split(/[\\/]/).at(-1).replace(/\.exe$/i, '').toLowerCase()
}

export const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const SHELLS = new Set([...POSIX_SHELLS, 'fish', 'nu', 'pwsh', 'powershell', 'cmd'])

export function recovered(t, entry) {
  if (!t.keep || t.state !== 'live' || osc7501(t.status)) return false
  if (t.reason === 'stopped_by_restart') return true
  const argv = t.argv ?? []
  if (entry?.launchedArgv && JSON.stringify(argv) === JSON.stringify(entry.launchedArgv)) return false
  // Only a bare shell (optionally its login flag) is recovery. Shell commands
  // with -c, -lc, -Command, /c, etc. are still the program hc launched.
  return SHELLS.has(shellName(argv)) && argv.slice(1).every(arg => ['-l', '--login', '-NoLogo', '-NoProfile'].includes(arg))
}

export function lost(t) {
  if (t.state === 'gone') return !t.unavailable
  if (t.state === 'finished') {
    return t.reason === 'stopped_by_restart'
      || (t.reason === 'exited' && t.exitCode == null && Number(t.signal) > 0)
  }
  return Boolean(t.recovered)
}

const BLOCKED = { auth: 'ask-user', permission: 'deny-or-surface', question: 'answer-or-surface' }
export function attentionOf(t, threshold) {
  if (!t.active || t.state !== 'live') return null
  if (!t.report && !t.recovered && t.silentForSeconds != null && t.silentForSeconds >= threshold) return 'inspect-silent'
  if (t.report?.state === 'blocked') return BLOCKED[t.report.kind] ?? 'read-then-decide'
  if (t.report?.state === 'error') return 'read-then-decide'
  return null
}

// Explicit precedence shared by status, wait, resume and relaunch:
// stale, unavailable, abnormal exit, live attention, own result, loss, lifecycle.
export function classifyLane(t, threshold) {
  if (!t.active) return 'stale'
  if (t.unavailable) return 'inspect-unavailable'
  if (t.state === 'finished' && t.exitCode != null && t.exitCode !== 0) return 'inspect-exit'
  const urgent = attentionOf(t, threshold)
  if (urgent) return urgent
  const byResult = t.result && (t.result.verdict === 'DONE' ? 'verify-result' : 'read-then-decide')
  if (byResult && (t.state !== 'live' || t.recovered || ['done', 'idle'].includes(t.report?.state))) return byResult
  if (lost(t)) return 'relaunch-lost'
  if (t.state === 'finished') return 'inspect-exit'
  if (t.report?.state === 'working' || !t.report) return 'keep-waiting'
  if (['done', 'idle'].includes(t.report.state)) return 'read-report'
  return 'read-then-decide'
}

export function lostLanes(terminals) {
  return terminals.filter(t => t.next === 'relaunch-lost').map(t => ({
    terminal: t.terminal, lane: t.lane, dispatchId: t.dispatchId,
    state: t.state, keep: t.keep, reason: t.reason,
  }))
}

// Old repair records omitted launch metadata. Read it through the lane history,
// Current raw commands have template:null. Only legacy records may infer the
// skill's reserved ulw-* template names from a one-word launch command.
export function launchSpec(record, entry) {
  const prior = record.dispatches.slice(0, record.dispatches.indexOf(entry) + 1).reverse()
  const value = key => prior.find(d => d[key] !== undefined)?.[key]
  const command = value('baseCommand') ?? value('command')
  const template = value('template')
  return {
    command,
    template: template === undefined && command?.length === 1 && /^ulw-/.test(command[0]) ? command[0] : template,
    keep: value('keep') ?? false,
    launchedArgv: value('launchedArgv'),
  }
}
