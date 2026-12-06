// Opt-in mutation evidence for PR 1. Run serially, never alongside another test
// or editor: each mutation restores its owner before the next test starts.
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'

const root = new URL('../', import.meta.url)
const mutations = [
  ['result adjacency', 'scripts/lib/lane-state.mjs', '(?:[ \\t]+(.*)|$)', '[\\s:—-]*(.*)', 'result trailers'],
  ['result alternatives', 'scripts/lib/lane-state.mjs', '(?:[ \\t]+(.*)|$)', '\\b[ \\t]*(.*)', 'result trailers'],
  ['result CRLF', 'scripts/lib/lane-state.mjs', '(?:[ \\t]+(.*)|$)', '(?:[ \\t]+(.*)|(?=\\n))', 'result trailers'],
  ['silent validation', 'scripts/lib/lane-state.mjs', "!/^[1-9]\\d*$/.test(value) || !Number.isSafeInteger(Number(value))", 'false', 'silent threshold'],
  ['recovery shell commands', 'scripts/lib/lane-state.mjs', "argv.slice(1).every(arg => ['-l', '--login', '-NoLogo', '-NoProfile'].includes(arg))", 'true', 'after a core restart'],
  ['known loss reasons', 'scripts/lib/lane-state.mjs', "(t.reason === 'exited' && t.exitCode == null && Number(t.signal) > 0)", "(t.exitCode == null && t.reason !== 'killed')", 'classification preserves'],
  ['abnormal exit precedence', 'scripts/lib/lane-state.mjs', "if (t.state === 'finished' && t.exitCode != null && t.exitCode !== 0)", 'if (false)', 'classification preserves'],
  ['completed result precedence', 'scripts/lib/lane-state.mjs', "if (byResult && (t.state !== 'live'", "if (false && byResult && (t.state !== 'live'", 'classification preserves'],
  ['idle guard', 'scripts/herdr-orch.mjs', "snapshot.counts.working ? 'working' : 'idle'", "'idle'", 'after a core restart'],
  ['double resume arguments', 'scripts/lib/launch.mjs', 'return [...clean, ...args]', 'return [...clean, ...args, ...args]', 'double reboot'],
  ['repair metadata', 'scripts/herdr-orch.mjs', 'machine: active.machine, terminal, ...spec,', 'machine: active.machine, terminal,', 'repair retains'],
  ['legacy repair fallback', 'scripts/lib/lane-state.mjs', 'prior.find(d => d[key] !== undefined)?.[key]', 'entry[key]', 'repair retains'],
  ['legacy template metadata', 'scripts/lib/lane-state.mjs', 'template === undefined && command?.length === 1', 'false && template === undefined && command?.length === 1', 'repair retains'],
  ['Windows shell dispatch', 'scripts/herdr-orch.mjs', 'POSIX_SHELLS.has(shellName(meta.argv))', 'true', 'Windows recovery'],
  ['resume readiness', 'scripts/herdr-orch.mjs',
    "  const meta = hc(['get', terminal, '--json'])\n  if (meta.state !== 'live' || osc7501(meta.status)?.state !== 'idle') return null\n  return optional(() => hc(['send', '--json', '--if', 'idle', '--', terminal, note]))",
    "  return optional(() => hc(['send', '--json', '--', terminal, note]))", 'in-place relaunch gates'],
  ['pending relaunch', 'scripts/herdr-orch.mjs', "if (entry.relaunches?.some(r => r.phase === 'pending') && !row.report)", 'if (false)', 'in-place relaunch gates'],
  ['session isolation', 'scripts/herdr-orch.mjs', 'if (!o.cmd && !exclusiveWorktree(ctx, record, entry, state))', 'if (false)', 'shared checkout refuses'],
  ['template quoting', 'scripts/lib/launch.mjs', 'command ? commandWords(command) : null', "command ? command.trim().split(/\\s+/) : null", 'template resume preserves'],
  ['raw template lookup', 'scripts/herdr-orch.mjs', '!o.cmd && spec.template ? hc', '!o.cmd ? hc', 'template resume preserves'],
  ['atomic relaunch claim', 'scripts/herdr-orch.mjs', 'const claim = await locked(ctx, slug, state => {', 'const claim = await (async (_ctx, _slug, action) => action(readState(_ctx, _slug)))(ctx, slug, state => {', 'concurrent relaunches'],
  ['gone NOT_LOST', 'scripts/herdr-orch.mjs', "if (row.next !== 'relaunch-lost')", "if (row.state !== 'gone' && row.next !== 'relaunch-lost')", 'classification preserves'],
  ['resume lost objects', 'scripts/herdr-orch.mjs', 'lost: lostLanes(snapshot.terminals)', 'lost: lostLanes(snapshot.terminals).map(t => t.lane)', 'classification preserves'],
  ['deny allowlist', 'scripts/herdr-orch.mjs', "if (!['permission', 'question'].includes(kind))", 'if (false)', 'respond refuses unlabeled'],
  ['answer kind TOCTOU', 'scripts/herdr-orch.mjs', 'report.kind !== kind', 'false', 'respond rechecks'],
  ['answer message TOCTOU', 'scripts/herdr-orch.mjs', 'report.msg !== msg', 'false', 'respond rechecks'],
  ['answer turn TOCTOU', 'scripts/herdr-orch.mjs', '(fresh.turn ?? null) !== row.turn', 'false', 'respond rechecks'],
  ['answer newline', 'scripts/herdr-orch.mjs', 'if (/[\\r\\n\\u2028\\u2029]/.test(answer))', 'if (false)', 'respond rejects multiline'],
  ['message misuse', 'scripts/herdr-orch.mjs', "if ('message' in o && mode !== 'deny')", 'if (false)', 'respond rejects multiline'],
  ['answer next', 'scripts/herdr-orch.mjs', "row.terminal, answer]), next: 'keep-waiting'", 'row.terminal, answer])', 'respond applies'],
  ['deny next', 'scripts/herdr-orch.mjs', "keys, steered, next: 'keep-waiting'", "keys, steered, next: 'steer'", 'respond refuses unlabeled'],
  ['review result directive', 'scripts/herdr-orch.mjs', "role !== 'review' ?", 'true ?', 'review dispatch omits'],
]

let failures = 0
const selected = process.argv[2] ? mutations.filter(row => new RegExp(process.argv[2]).test(row[0])) : mutations
if (!selected.length) throw new Error('No mutations selected')
for (const [name, file, before, after, pattern] of selected) {
  const url = new URL(file, root)
  const original = fs.readFileSync(url, 'utf8')
  if (!original.includes(before) || before === after) throw new Error('Mutation not applicable: ' + name)
  try {
    fs.writeFileSync(url, original.replace(before, after))
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', pattern, 'tests/herdr-orch.test.mjs'], {
      cwd: root, env: process.env, encoding: 'utf8',
    })
    const red = r.status === 1 && r.stdout.includes('not ok') && !r.stdout.includes('SyntaxError')
    console.log((red ? 'KILLED ' : 'SURVIVED ') + name)
    console.log(r.stdout)
    if (!red) failures++
  } finally {
    fs.writeFileSync(url, original)
  }
}
console.log('Mutation survivors: ' + failures)
process.exitCode = failures ? 1 : 0
