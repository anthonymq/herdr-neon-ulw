// Opt-in mutation evidence for PR 1. Run serially, never alongside another test
// or editor: each mutation restores its owner before the next test starts.
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'

const root = new URL('../', import.meta.url)
const mutations = [
  ['result adjacency', 'scripts/lib/lane-state.mjs', '(?:[ \\t]+(.*)|$)', '[\\s:—-]*(.*)', 'result trailers'],
  ['result alternatives', 'scripts/lib/lane-state.mjs', '(?:[ \\t]+(.*)|$)', '\\b[ \\t]*(.*)', 'result trailers'],
  ['silent validation', 'scripts/lib/lane-state.mjs', "!/^[1-9]\\d*$/.test(value) || !Number.isSafeInteger(Number(value))", 'false', 'silent threshold'],
  ['recovery shell commands', 'scripts/lib/lane-state.mjs', "argv.slice(1).every(arg => ['-l', '--login', '-NoLogo', '-NoProfile'].includes(arg))", 'true', 'after a core restart'],
  ['known loss reasons', 'scripts/lib/lane-state.mjs', "(t.reason === 'exited' && t.exitCode == null && Number(t.signal) > 0)", "(t.exitCode == null && t.reason !== 'killed')", 'classification preserves'],
  ['abnormal exit precedence', 'scripts/lib/lane-state.mjs', "if (t.state === 'finished' && t.exitCode != null && t.exitCode !== 0)", 'if (false)', 'classification preserves'],
  ['completed result precedence', 'scripts/lib/lane-state.mjs', "if (byResult && (t.state !== 'live'", "if (false && byResult && (t.state !== 'live'", 'classification preserves'],
  ['idle guard', 'scripts/herdr-orch.mjs', "snapshot.counts.working ? 'working' : 'idle'", "'idle'", 'after a core restart'],
]

let failures = 0
for (const [name, file, before, after, pattern] of mutations) {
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
