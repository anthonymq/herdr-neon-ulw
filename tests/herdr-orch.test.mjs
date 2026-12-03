import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const cli = fs.realpathSync(new URL('../scripts/herdr-orch.mjs', import.meta.url))
const fakeSource = `import fs from 'node:fs'
const db = process.env.TEST_HC_DATABASE
// Model atomic hc RPCs when multiple OS processes launch at the same time.
const lock = db + '.lock'
for (;;) {
  try { fs.mkdirSync(lock); break } catch (error) {
    if (error.code !== 'EEXIST') throw error
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
process.on('exit', () => fs.rmdirSync(lock))
const state = JSON.parse(fs.readFileSync(db, 'utf8'))
const [cmd, ...args] = process.argv.slice(2)
const value = key => args[args.indexOf(key) + 1]
const get = id => state.terminals.find(t => t.address === id)
state.calls.push([cmd, ...args])
let output
switch (cmd) {
  case 'server':
    if (args.join(' ') !== 'status --json') throw Error('bad server status')
    output = { version: 'test' }; break
  case 'templates':
    output = { templates: [{ name: 'ulw-astra' }] }; break
  case 'run': {
    if (!args.includes('--bg') || !args.includes('--json')) throw Error('not background JSON')
    const labels = Object.fromEntries(args.flatMap((arg, i) => arg === '--label' ? [args[i+1].split('=')] : []))
    const id = 't' + state.next++
    const address = args.includes('--on') ? value('--on') + '/' + id : id
    const blocked = args.at(-1).includes('TRUST_DIALOG')
    const terminal = { address, name: value('--name'), labels, cwd: value('--cwd'), state: 'live',
      status: { state: blocked ? 'blocked' : 'idle' }, foreground: { cwd: value('--cwd') },
      first_message: blocked ? { sent: false, reason: 'startup_timeout' } : null }
    state.terminals.push(terminal)
    if (args.at(-1).includes('FAIL_AFTER_SPAWN')) { fs.writeFileSync(db, JSON.stringify(state)); process.exit(1) }
    output = { ...terminal, first_message: args.at(-2).startsWith('ulw-')
      ? terminal.first_message || { sent: true } : null }; break
  }
  case 'ls':
    if (!args.includes('--all')) throw Error('missing list scope')
    // Real CLI short rows omit labels and stringify status. Also return a
    // foreign row despite the filter to exercise the helper's second check.
    output = { terminals: state.terminals.map(({labels, status, ...t}) => ({ ...t, status: status?.state })),
      hidden_finished: 0, machines: state.machines ?? [] }; break
  case 'get':
    output = get(args[0]); break
  case 'read':
    if (!get(args[0]) || !args.includes('--lines')) throw Error('bad read')
    output = 'screen: ' + args[0] + ' (' + value('--lines') + ')'; break
  case 'interrupt':
    get(args[0]).status = { state: 'idle' }; output = { outcome: 'stopped' }; break
  case 'send': {
    const end = args.indexOf('--')
    const [target, message] = end < 0 ? args : args.slice(end + 1)
    const t = get(target)
    if ((t.status.state === 'blocked' && !args.includes('--force')) ||
      (args.includes('--if') && t.status.state !== value('--if'))) process.exit(10)
    t.message = message; output = { turn: 1, started: true }; break
  }
  case 'kill':
    if (get(args[0]).state === 'finished') throw Error('already finished')
    get(args[0]).state = 'finished'; output = {}; break
  case 'rm':
    if (get(args[0]).state !== 'finished') throw Error('still alive')
    state.terminals = state.terminals.filter(t => t.address !== args[0]); output = {}; break
  default: throw Error('unexpected hc command ' + cmd)
}
fs.writeFileSync(db, JSON.stringify(state))
console.log(cmd === 'read' ? output : JSON.stringify(output))
`

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr orch-'))
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(tmp)), fs.realpathSync(os.tmpdir()))
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
  })
  const repo = path.join(tmp, 'project space')
  const shim = path.join(tmp, 'fake hc.mjs')
  const db = path.join(tmp, 'hc.json')
  const config = path.join(tmp, 'config')
  fs.mkdirSync(repo)
  fs.writeFileSync(shim, fakeSource)
  fs.writeFileSync(db, JSON.stringify({ next: 1, calls: [], terminals: [
    { address: 'tforeign', state: 'live', labels: { 'ulw.slug': 'widgets-old' } },
  ] }))
  const env = {
    ...process.env, HERDR_ORCH_HC_BIN: shim, HERDR_ORCH_HERDR_BIN: shim, TEST_HC_DATABASE: db,
    XDG_CONFIG_HOME: config, HC_TERMINAL_ID: 'tparent', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(tmp, 'no-global-config'), GIT_TERMINAL_PROMPT: '0',
  }
  const state = () => JSON.parse(fs.readFileSync(db, 'utf8'))
  function git(cwd, ...args) {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true })
    assert.equal(r.status, 0, String(r.error || r.stderr))
    return r.stdout.trim()
  }
  function invoke(args, overrides = {}) {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true })
    if (r.error) throw r.error
    assert.ok([0, 1].includes(r.status), r.stderr)
    assert.equal(r.status === 0 ? r.stderr : r.stdout, '')
    const json = JSON.parse(r.status === 0 ? r.stdout : r.stderr)
    assert.equal(json.ok, r.status === 0)
    return json
  }
  function ok(...args) {
    const r = invoke(args)
    assert.equal(r.ok, true, JSON.stringify(r))
    return r
  }
  function error(code, ...args) {
    const r = invoke(args)
    assert.equal(r.error?.code, code, JSON.stringify(r))
    return r.error
  }
  git(repo, 'init', '-b', 'main')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  fs.writeFileSync(path.join(repo, 'outside.txt'), 'original\n')
  git(repo, 'add', '--', 'outside.txt')
  git(repo, 'commit', '-m', 'baseline')
  return { repo, tmp, shim, db, state, env, git, ok, error, invoke }
}

const slug = ['--slug', 'widgets']
const lane = [...slug, '--lane', 'core']
const assign = ['dispatch', ...lane, '--role', 'implement', '--family', 'codex']

test('preflight reports runtime, reachable templates, executable availability and Git baseline', t => {
  const f = fixture(t)
  const r = f.ok('preflight', '--cwd', f.repo)
  assert.equal(r.runtime, 'hc')
  assert.equal(r.hcReachable, true)
  assert.deepEqual(r.git, { branch: 'main', headSha: f.git(f.repo, 'rev-parse', 'HEAD'), clean: true })
  assert.deepEqual(r.templates, [{ name: 'ulw-astra' }])
  for (const key of ['hc','herdr','agy','claude','codex','git']) assert.equal(typeof r.cli[key], 'boolean')
  fs.writeFileSync(path.join(f.repo, 'dirty'), '')
  assert.equal(f.ok('preflight').git.clean, false)
  const absent = {
    HERDR_ORCH_HC_BIN: path.join(f.tmp, 'missing-hc'), HC_TERMINAL_ID: '', HC_TERMINAL_SOCKET: '',
    HC_SESSION: '', HERDR_ENV: '', HERDR_PANE_ID: '', HERDR_WORKSPACE_ID: '',
  }
  assert.equal(f.invoke(['preflight'], absent).runtime, 'none')
  assert.equal(f.invoke(['preflight'], { ...absent, HERDR_ENV: '1' }).runtime, 'herdr-legacy')
  assert.equal(f.ok('-h').usage.length, 11)
  assert.equal(f.ok('worktree', 'diff', '--help').usage.length, 11)
  f.error('USAGE', 'unexpected')
})

test('worktree create, diff and cleanup check the committed range and exact ownership', t => {
  const f = fixture(t)
  f.error('USAGE', 'worktree', 'create', '--slug', '../escape', '--lane', 'core')
  f.error('USAGE', 'worktree', 'cleanup', ...slug, '--lane', '..')
  const baseSha = f.git(f.repo, 'rev-parse', 'HEAD')
  const w = f.ok('worktree', 'create', ...lane, '--base', baseSha, '--cwd', f.repo)
  assert.equal(w.baseSha, baseSha)
  assert.equal(w.branch, 'herdr-orch/widgets/core')
  assert.equal(w.worktreePath, path.join(fs.realpathSync(f.repo), '.herdr-orch', 'worktrees', 'widgets', 'core'))
  assert.equal(f.git(f.repo, 'status', '--porcelain'), '')
  const files = ['moved.txt', 'src/app.js', 'src/deep/feature/file.js', 'docs/owned.md', 'docs-other/unowned.md']
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(w.worktreePath, file)), { recursive: true })
    fs.writeFileSync(path.join(w.worktreePath, file), 'original\n')
  }
  fs.unlinkSync(path.join(w.worktreePath, 'outside.txt'))
  f.git(w.worktreePath, 'add', '-A')
  f.git(w.worktreePath, 'commit', '-m', 'lane')
  const d = f.ok('worktree', 'diff', ...lane, '--owned', 'moved.txt,src/**/*.js,docs')
  assert.deepEqual(d.changedFiles.sort(), [...files, 'outside.txt'].sort())
  assert.deepEqual(d.ownedPathsCheck, { passed: false, violations: ['docs-other/unowned.md', 'outside.txt'] })
  assert.ok(d.stat.includes('file'))
  const star = f.ok('worktree', 'diff', ...lane, '--owned', '*.txt,src/*.js,docs,docs-other').ownedPathsCheck
  assert.deepEqual(star.violations, ['src/deep/feature/file.js'])
  assert.equal(f.ok('worktree', 'diff', ...lane, '--owned', '**').ownedPathsCheck.passed, true)
  const other = f.ok('worktree', 'create', ...slug, '--lane', 'second')
  f.ok('worktree', 'cleanup', ...lane)
  assert.equal(fs.existsSync(w.worktreePath), false)
  assert.equal(fs.existsSync(other.worktreePath), true)
  assert.equal(f.git(f.repo, 'branch', '--list', w.branch), '')
})

test('dispatch fences generations, forwards paths and argv literally, and reports first-message failures', t => {
  const f = fixture(t)
  const w = f.ok('worktree', 'create', ...lane)
  f.error('CODEX_DAEMON', ...assign, '--cmd', '["codex","--","--no-daemon"]', '--task', 'bad')
  f.error('CODEX_DAEMON', ...assign, '--cmd', '["codex","-m","any"]', '--task', 'bad')
  const task = 'Fix "A & B"; $(literal)\nReport via hc send <neon_terminal> with <dispatchId> at <report_path> and <verdict_path>.'
  const brief = path.join(f.tmp, 'brief with spaces')
  fs.writeFileSync(brief, task)
  const a = f.ok(...assign, '--template', 'ulw-astra', '--brief-file', brief, '--no-notify')
  assert.equal(a.dispatchId, 'd1')
  assert.equal(a.firstMessageSent, true)
  assert.equal(a.cwd, w.worktreePath)
  const run = f.state().calls.at(-1)
  assert.equal(run.at(-2), 'ulw-astra')
  assert.ok(run.at(-1).includes('Fix "A & B"; $(literal)'))
  assert.ok(run.at(-1).includes('hc send tparent with d1 at ' + a.reportPath + ' and ' + a.reviewPath + '.'))
  assert.ok(!run.at(-1).includes('<neon_terminal>'))
  assert.ok(run.includes('--no-notify'))
  for (const pair of ['slug=widgets','lane=core','role=implement','dispatch=d1','family=codex']) assert.ok(run.includes('ulw.' + pair))
  fs.writeFileSync(a.reportPath, 'first evidence')
  const b = f.ok(...assign, '--template', 'ulw-astra', '--task', 'TRUST_DIALOG', '--name', 'retry')
  assert.equal(b.firstMessageSent, false)
  assert.equal(b.firstMessageReason, 'startup_timeout')
  for (const cmd of ['hc read', 'hc keys', 'hc send']) assert.ok(b.nextAction.includes(cmd + ' ' + b.terminal))
  fs.writeFileSync(b.reviewPath, '{}')
  const st = f.ok('status', ...slug).terminals
  assert.deepEqual(st.map(x => [x.dispatchId, x.active, x.stale, x.reportExists, x.reviewExists]),
    [['d1', false, true, true, false], ['d2', true, false, false, true]])
  assert.equal(st[1].status.state, 'blocked')
  const c = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', task, '--on', 'builder', '--worktree', '/remote/work here')
  assert.equal(c.cwd, '/remote/work here')
  assert.equal(c.firstMessageSent, null)
  assert.equal(c.terminal, 'builder/t3')
  assert.deepEqual(f.state().calls.at(-1).slice(-3, -1), ['codex', '--no-daemon'])
  const disk = JSON.parse(fs.readFileSync(path.join(f.repo, '.herdr-orch/state/widgets.json'), 'utf8'))
  assert.deepEqual(disk.lanes.core.dispatches.map(e => e.phase), ['superseded','superseded','active'])
})

test('inspect and steer preserve screen evidence, refuse blocked terminals, and order intentional overrides', t => {
  const f = fixture(t)
  const a = f.ok(...assign, '--template', 'ulw-astra', '--task', 'TRUST_DIALOG')
  const target = ['--terminal', a.terminal]
  assert.equal(f.ok('inspect', ...target).screen, 'screen: t1 (80)\n')
  assert.equal(f.ok('inspect', ...target, '--lines', '0').meta.foreground.cwd, a.cwd)
  const err = f.error('TERMINAL_BLOCKED', 'steer', ...target, '--message', 'hi', '--interrupt')
  assert.equal(err.details.screen.trim(), 'screen: t1 (40)')
  assert.ok(!f.state().calls.some(call => ['interrupt','send'].includes(call[0])))
  const file = path.join(f.tmp, 'message')
  fs.writeFileSync(file, '--literal text\nsecond line')
  f.ok('steer', ...target, '--message-file', file, '--force', '--interrupt', '--if', 'idle')
  assert.deepEqual(f.state().calls.slice(-3).map(c => c[0]), ['get','interrupt','send'])
  assert.equal(f.state().terminals.at(-1).message, '--literal text\nsecond line')
  f.ok('steer', ...target, '--message', 'continue', '--if', 'idle')
  assert.ok(!f.state().calls.at(-1).includes('--force'))
})

test('validate-review rejects malformed, extra, mistyped and inconsistent verdicts', t => {
  const f = fixture(t)
  const file = path.join(f.tmp, 'review.json')
  const args = ['validate-review', '--file', file]
  fs.writeFileSync(file, 'invalid')
  f.error('INVALID_JSON', ...args)
  const scenario = { name: 'run', status: 'PASS', evidence: 'Exit 0' }
  const good = { verdict: 'APPROVE', scenarios: [scenario], blocking: [], nonBlocking: [], followUps: [] }
  fs.writeFileSync(file, JSON.stringify(good))
  assert.equal(f.ok(...args).verdict, 'APPROVE')
  const blocker = { location: 'a:1', repro: 'start', fixDirection: 'handle input' }
  for (const [patch, code] of [
    [{ blocking: [blocker] }, 'INCONSISTENT_APPROVE'],
    [{ scenarios: [{ ...scenario, status: 'FAIL' }] }, 'INCONSISTENT_APPROVE'],
    [{ scenarios: [{ ...scenario, status: 'UNVERIFIED' }] }, 'INCONSISTENT_APPROVE'],
    [{ scenarios: [{ ...scenario, extra: true }] }, 'INVALID_REVIEW'],
    [{ followUps: [42] }, 'INVALID_REVIEW'], [{ extra: true }, 'INVALID_REVIEW'],
    [{ blocking: [{}] }, 'INVALID_REVIEW'], [{ nonBlocking: [{ location: 5, reason: 'x' }] }, 'INVALID_REVIEW'],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...good, ...patch }))
    f.error(code, ...args)
  }
  fs.writeFileSync(file, JSON.stringify({ ...good, verdict: 'HOLD', blocking: [blocker] }))
  assert.equal(f.ok(...args).verdict, 'HOLD')
})

test('install-templates validates and installs the eight agent commands with default readiness', t => {
  const f = fixture(t)
  const { installed, dest } = f.ok('install-templates')
  const expected = {
    astra: 'codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high -c service_tier=fast',
    'astra-xhigh': 'codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=xhigh -c service_tier=fast',
    sol: 'codex --no-daemon -m gpt-6.2-sol -c model_reasoning_effort=medium -c service_tier=fast',
    sonnet: 'claude --model sonnet --effort high', opus: 'claude --model opus --effort high',
    fable: 'claude --model fable --effort high --permission-mode plan',
    'neon-review': 'agy --model gemini-4-neon-xhigh --mode plan', hydrogen: 'agy --model gemini-4-hydrogen-medium',
  }
  assert.deepEqual(installed, Object.keys(expected).map(k => 'ulw-' + k + '.md').sort())
  for (const [key, cmd] of Object.entries(expected)) {
    const lines = fs.readFileSync(path.join(dest, 'ulw-' + key + '.md'), 'utf8').split(/\r?\n/)
    assert.equal(lines[0], '---')
    assert.ok(lines.includes('command: ' + cmd))
    assert.ok(!lines.some(line => line.startsWith('ready:')))
  }
  const file = path.join(dest, installed[0])
  fs.writeFileSync(file, 'user edit')
  assert.deepEqual(f.ok('install-templates', '--dest', dest).skipped, installed)
  assert.equal(fs.readFileSync(file, 'utf8'), 'user edit')
  assert.deepEqual(f.ok('install-templates', '--dest', dest, '--force').installed, installed)
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('---'))
})

test('teardown keeps foreign worktrees, branches, terminals and artifacts; supports keep and retry', t => {
  const f = fixture(t)
  const w = f.ok('worktree', 'create', ...lane)
  const foreign = f.ok('worktree', 'create', '--slug', 'widgets-old', '--lane', 'core')
  const a = f.ok(...assign, '--template', 'ulw-astra', '--task', 'test')
  const scratch = path.join(f.repo, '.herdr-orch')
  fs.writeFileSync(path.join(scratch, 'widgets.md'), 'ledger')
  fs.writeFileSync(path.join(scratch, 'widgets-old.md'), 'foreign')
  const keep = f.ok('teardown', ...slug, '--keep-worktrees')
  assert.deepEqual(keep.keptWorktrees, [w.worktreePath])
  assert.deepEqual(keep.removedTerminals, [a.terminal])
  for (const file of ['state/widgets.json','reports/widgets','reviews/widgets','widgets.md']) assert.equal(fs.existsSync(path.join(scratch, file)), false)
  const receipt = f.ok('teardown', ...slug)
  assert.deepEqual(receipt.removedBranches, [w.branch])
  assert.deepEqual(receipt.remainingTerminals, [])
  assert.deepEqual(receipt.remainingWorktrees, [])
  assert.ok(fs.existsSync(foreign.worktreePath))
  assert.equal(f.git(f.repo, 'rev-parse', foreign.branch), foreign.baseSha)
  assert.ok(fs.existsSync(path.join(scratch, 'widgets-old.md')))
  assert.deepEqual(f.state().terminals.map(t => t.address), ['tforeign'])
  assert.ok(!f.state().calls.some(call => ['kill','rm'].includes(call[0]) && call[1] === 'tforeign'))
  assert.deepEqual(f.ok('teardown', ...slug).removedWorktrees, [])
})

test('cleanup refuses a matching branch checked out outside the task directory', t => {
  const f = fixture(t)
  const outside = path.join(f.tmp, 'keep this')
  f.git(f.repo, 'worktree', 'add', '-b', 'herdr-orch/widgets/core', outside)
  f.error('UNSAFE_WORKTREE', 'worktree', 'cleanup', ...slug)
  assert.ok(fs.existsSync(path.join(outside, 'outside.txt')))
})

test('cleanup preserves a foreign checkout nested inside the task worktree', t => {
  const f = fixture(t)
  const w = f.ok('worktree', 'create', ...lane)
  const nested = path.join(w.worktreePath, 'foreign')
  f.git(f.repo, 'worktree', 'add', '-b', 'unrelated', nested)
  f.error('UNSAFE_WORKTREE', 'teardown', ...slug)
  assert.ok(fs.existsSync(path.join(nested, 'outside.txt')))
  assert.equal(f.git(f.repo, 'rev-parse', w.branch), w.baseSha)
})

test('simultaneous dispatches have distinct durable generations', async t => {
  const f = fixture(t)
  const args = [...assign, '--template', 'ulw-astra', '--task', 'parallel']
  const launch = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: f.repo, env: f.env, windowsHide: true })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(Error(stderr)))
  })
  const results = await Promise.all([launch(), launch()])
  assert.deepEqual(results.map(r => r.dispatchId).sort(), ['d1','d2'])
  assert.deepEqual(f.ok('status', ...slug).terminals.sort((a,b) => a.dispatchId.localeCompare(b.dispatchId)).map(t => t.active), [false, true])
})

test('a failed launch preserves the active generation and never reuses a reserved ID', t => {
  const f = fixture(t)
  const launch = [...assign, '--template', 'ulw-astra', '--task']
  f.ok(...launch, 'start')
  f.error('COMMAND_FAILED', ...launch, 'FAIL_AFTER_SPAWN')
  const st = f.ok('status', ...slug).terminals
  assert.deepEqual(st.map(t => [t.dispatchId, t.active]), [['d1', true], ['d2', false]])
  assert.equal(f.ok(...launch, 'retry').dispatchId, 'd3')
  assert.equal(f.ok('teardown', ...slug).removedTerminals.length, 3)
})

test('teardown retains evidence for a disconnected machine and protects foreign dependent children', t => {
  const f = fixture(t)
  const receipt = f.ok(...assign, '--template', 'ulw-astra', '--task', 'test', '--on', 'builder', '--worktree', '/work')
  f.error('MACHINE_UNAVAILABLE', 'teardown', ...slug)
  const db = f.state()
  db.machines = [{ name: 'builder', state: 'connected' }]
  db.terminals[0].parent = receipt.terminal
  db.terminals[0].die_with_parent = true
  fs.writeFileSync(f.db, JSON.stringify(db))
  f.error('FOREIGN_CHILD', 'teardown', ...slug)
  assert.equal(f.state().terminals.length, 2)
  db.terminals[0].die_with_parent = false
  fs.writeFileSync(f.db, JSON.stringify(db))
  assert.deepEqual(f.ok('teardown', ...slug).removedTerminals, [receipt.terminal])
})
