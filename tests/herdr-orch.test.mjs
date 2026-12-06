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
    output = { templates: state.templates ?? [{ name: 'ulw-astra' }] }; break
  case 'run': {
    if (!args.includes('--bg') || !args.includes('--json')) throw Error('not background JSON')
    const labels = Object.fromEntries(args.flatMap((arg, i) => arg === '--label' ? [args[i+1].split('=')] : []))
    const id = 't' + state.next++
    const address = args.includes('--on') ? value('--on') + '/' + id : id
    const promptMatch = args.at(-1).match(/at (.+?\.prompt\.md)/)
    const promptBody = (promptMatch && fs.existsSync(promptMatch[1])) ? fs.readFileSync(promptMatch[1], 'utf8') : args.at(-1)
    const blocked = promptBody.includes('TRUST_DIALOG')
    const unsubmitted = promptBody.includes('UNSUBMITTED_DRAFT')
    const failSpawn = promptBody.includes('FAIL_AFTER_SPAWN')
    const cwd = args.includes('--cwd') ? value('--cwd') : null
    const argv = args.slice(args.findLastIndex(arg => arg.startsWith('ulw.root=')) + 1)
    const terminal = { address, name: value('--name'), labels, cwd, state: 'live', turn: 0, keep: args.includes('--keep'), parent: process.env.HC_TERMINAL_ID ?? null,
      argv,
      status: { state: blocked ? 'blocked' : 'idle' }, foreground: { cwd },
      draftScreen: unsubmitted ? '> [Pasted Content 14621 chars] ' + args.at(-1) : null,
      first_message: blocked ? { sent: false, reason: 'startup_timeout' } : (unsubmitted ? { sent: true, started: false } : null) }
    state.terminals.push(terminal)
    if (failSpawn) { fs.writeFileSync(db, JSON.stringify(state)); process.exit(1) }
    output = { ...terminal, first_message: args.at(-2).startsWith('ulw-')
      ? terminal.first_message || { sent: true, started: true } : null }; break
  }
  case 'ls':
    if (!args.includes('--all')) throw Error('missing list scope')
    // Real CLI short rows omit labels and parent and stringify status. Also return a
    // foreign row despite the filter to exercise the helper's second check.
    output = { terminals: state.terminals.map(({labels, parent, die_with_parent, status, ...t}) => ({ ...t, status: status?.state })),
      hidden_finished: 0, machines: state.machines ?? [] }; break
  case 'wait':
    if (args.slice(0, 3).join(' ') !== '--children any --json') throw Error('wait must be one hc wait --children any --json')
    output = state.waitResponse ?? { reason: 'timeout', ended: false, children: [] }; break
  case 'get':
    output = get(args[0])
    if (output?.getReports?.length) output.status = output.getReports.shift()
    if (output?.getTurns?.length) output.turn = output.getTurns.shift()
    break
  case 'keys': {
    const t = get(args[0])
    if (args.includes('esc') && t.status?.state === 'blocked') t.status = { state: 'idle' }
    if (args.includes('enter') && t.draftScreen) {
      t.status = { state: 'working' }
      t.draftScreen = null
    }
    output = { ok: true }; break
  }
  case 'label': {
    const t = get(args[0])
    for (const pair of args.slice(1).filter(a => a.includes('='))) {
      const idx = pair.indexOf('=')
      t.labels[pair.slice(0, idx)] = pair.slice(idx + 1)
    }
    output = { labels: t.labels }; break
  }
  case 'read': {
    const t = get(args[0])
    if (!t || !args.includes('--lines')) throw Error('bad read')
    output = t.draftScreen || ('screen: ' + args[0] + ' (' + value('--lines') + ')'); break
  }
  case 'interrupt': {
    const t = get(args[0])
    if (t.interruptResponse) { output = t.interruptResponse; break }
    if (t.interruptOutcome && t.interruptOutcome !== 'stopped') {
      output = { outcome: t.interruptOutcome }; break
    }
    t.status = { state: 'idle' }; output = { outcome: 'stopped' }; break
  }
  case 'send': {
    const end = args.indexOf('--')
    const [target, message] = end < 0 ? args : args.slice(end + 1)
    const t = get(target)
    if ((t.status?.state === 'blocked' && !args.includes('--force')) ||
      (args.includes('--if') && t.status?.state !== value('--if'))) process.exit(10)
    if ('sendStatus' in t) t.status = t.sendStatus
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

function updateTerminal(f, terminal, patch) {
  const db = f.state()
  Object.assign(db.terminals.find(t => t.address === terminal), patch)
  fs.writeFileSync(f.db, JSON.stringify(db))
}

const rebooted = { state: 'finished', reason: 'stopped_by_restart', exit_code: null, status: null }

test('preflight reports runtime, reachable templates, executable availability and Git baseline', t => {
  const f = fixture(t)
  const r = f.ok('preflight', '--cwd', f.repo)
  assert.equal(r.runtime, 'hc')
  assert.equal(r.hcReachable, true)
  assert.deepEqual(r.git, { branch: 'main', headSha: f.git(f.repo, 'rev-parse', 'HEAD'), clean: true })
  assert.deepEqual(r.templates, [{ name: 'ulw-astra' }])
  for (const key of ['hc','herdr','agy','claude','codex','git','sh']) assert.equal(typeof r.cli[key], 'boolean')
  fs.writeFileSync(path.join(f.repo, 'dirty'), '')
  assert.equal(f.ok('preflight').git.clean, false)
  const absent = {
    HERDR_ORCH_HC_BIN: path.join(f.tmp, 'missing-hc'), HC_TERMINAL_ID: '', HC_TERMINAL_SOCKET: '',
    HC_SESSION: '', HERDR_ENV: '', HERDR_PANE_ID: '', HERDR_WORKSPACE_ID: '',
  }
  assert.equal(f.invoke(['preflight'], absent).runtime, 'none')
  assert.equal(f.invoke(['preflight'], { ...absent, HERDR_ENV: '1' }).runtime, 'herdr-legacy')
  const outside = f.invoke(['preflight'], { HC_TERMINAL_ID: '', HC_TERMINAL_SOCKET: '', HC_SESSION: '', HERDR_ENV: '', HERDR_PANE_ID: '', HERDR_WORKSPACE_ID: '' })
  assert.equal(outside.runtime, 'hc-outside')
  assert.equal(outside.insideHerdr, false)
  assert.equal(f.ok('-h').usage.length, 17)
  assert.equal(f.ok('worktree', 'diff', '--help').usage.length, 17)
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
  assert.equal(a.firstMessageStarted, true)
  assert.equal(a.cwd, w.worktreePath)
  const run = f.state().calls.at(-1)
  assert.equal(run.at(-2), 'ulw-astra')
  // Local launch sends compact 1-line brief-file pointer over PTY (not multi-line inline brief)
  assert.ok(!run.at(-1).includes('\n'))
  assert.ok(run.at(-1).includes(a.promptPath))
  const savedPrompt = fs.readFileSync(a.promptPath, 'utf8')
  assert.ok(savedPrompt.includes('Fix "A & B"; $(literal)'))
  assert.ok(savedPrompt.includes('hc send tparent with d1 at ' + a.reportPath + ' and ' + a.reviewPath + '.'))
  assert.ok(!savedPrompt.includes('<neon_terminal>'))
  assert.ok(run.includes('--no-notify'))
  for (const pair of ['slug=widgets','lane=core','role=implement','dispatch=d1','family=codex']) assert.ok(run.includes('ulw.' + pair))
  fs.writeFileSync(a.reportPath, 'first evidence')
  const b = f.ok(...assign, '--template', 'ulw-astra', '--task', 'TRUST_DIALOG', '--name', 'retry')
  assert.equal(b.firstMessageSent, false)
  assert.equal(b.firstMessageReason, 'startup_timeout')
  assert.equal(fs.existsSync(b.promptPath), true)
  for (const cmd of ['hc read', 'hc keys', 'hc send']) assert.ok(b.nextAction.includes(cmd + ' ' + b.terminal))
  assert.ok(b.nextAction.includes(b.promptPath))
  // Unsubmitted draft (sent:true, started:false on idle screen) auto-nudges Enter once and flips started:true
  const draft = f.ok(...assign, '--template', 'ulw-astra', '--task', 'UNSUBMITTED_DRAFT')
  assert.equal(draft.firstMessageSent, true)
  assert.equal(draft.autoSubmittedDraft, true)
  assert.equal(draft.firstMessageStarted, true)
  fs.writeFileSync(b.reviewPath, '{}')
  const st = f.ok('status', ...slug).terminals
  assert.deepEqual(st.map(x => [x.dispatchId, x.active, x.stale, x.reportExists, x.reviewExists]),
    [['d1', false, true, true, false], ['d2', false, true, false, true], ['d3', true, false, false, false]])
  assert.equal(st[1].status.state, 'blocked')
  const c = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', task, '--on', 'builder', '--worktree', '/remote/work here')
  assert.equal(c.cwd, '/remote/work here')
  assert.equal(c.firstMessageSent, null)
  assert.equal(c.terminal, 'builder/t4')
  assert.deepEqual(f.state().calls.at(-1).slice(-3, -1), ['codex', '--no-daemon'])
  const dRemoteNoCwd = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'remote default home', '--on', 'builder')
  assert.equal(dRemoteNoCwd.cwd, null)
  assert.ok(!f.state().calls.at(-1).includes('--cwd'))
  const disk = JSON.parse(fs.readFileSync(path.join(f.repo, '.herdr-orch/state/widgets.json'), 'utf8'))
  assert.deepEqual(disk.lanes.core.dispatches.map(e => e.phase), ['superseded','superseded','superseded','superseded','active'])
})

test('status reports each lane\'s OSC 7501 record and which lanes need the orchestrator', t => {
  const f = fixture(t)
  const lanes = { auth: { state: 'blocked', kind: 'auth', msg: 'sign in needed', title: 'Login', app: 'claude' },
    perm: { state: 'blocked', kind: 'permission', msg: 'run rm -rf build?' }, crash: { state: 'error', msg: 'model unavailable' },
    ok: { state: 'done', progress: 100 }, quiet: null }
  const terminal = {}
  for (const name of Object.keys(lanes)) {
    terminal[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'codex',
      '--cmd', '["codex","--no-daemon"]', '--task', 'lane ' + name).terminal
  }
  const db = f.state()
  for (const [name, status] of Object.entries(lanes)) db.terminals.find(x => x.address === terminal[name]).status = status
  fs.writeFileSync(f.db, JSON.stringify(db))
  const st = f.ok('status', ...slug)
  const byLane = Object.fromEntries(st.terminals.map(x => [x.lane, x.report]))
  assert.deepEqual(byLane.auth, { state: 'blocked', kind: 'auth', msg: 'sign in needed', title: 'Login', progress: null, app: 'claude' })
  assert.equal(byLane.ok.progress, 100)
  assert.equal(byLane.quiet, null)
  assert.deepEqual(st.attention.map(a => [a.lane, a.state, a.kind, a.msg, a.next]).sort(), [
    ['auth', 'blocked', 'auth', 'sign in needed', 'ask-user'],
    ['crash', 'error', null, 'model unavailable', 'read-then-decide'],
    ['perm', 'blocked', 'permission', 'run rm -rf build?', 'deny-or-surface'],
  ])
  assert.deepEqual(st.counts, { blocked: 2, error: 1, done: 1, unreported: 1 })
})

test('wait makes one hc wait and names each woken lane with its 7501 record and next step', t => {
  const f = fixture(t)
  const lanes = { gate: { state: 'blocked', kind: 'permission', msg: 'run rm -rf build?' }, build: { state: 'working' },
    crash: { state: 'error', msg: 'model unavailable' }, ship: { state: 'done', msg: 'slice landed' }, quit: { state: 'done' } }
  const terminal = {}
  for (const name of Object.keys(lanes)) {
    terminal[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'codex',
      '--cmd', '["codex","--no-daemon"]', '--task', 'lane ' + name).terminal
  }
  const db = f.state()
  for (const [name, status] of Object.entries(lanes)) db.terminals.find(x => x.address === terminal[name]).status = status
  Object.assign(db.terminals.find(x => x.address === terminal.quit), { state: 'finished', reason: 'exited', exit_code: 3 })
  // hc names the lanes that stopped (nested under a helper here) but not why; an exited child is not named.
  db.waitResponse = { reason: 'children', ended: true, children: [
    { terminal: terminal.gate, ended: true, status: 'blocked', children: [] },
    { terminal: 'thelper', ended: true, children: [{ terminal: terminal.crash, ended: true, status: 'error', children: [] }] },
    { terminal: terminal.build, ended: false, status: 'working', children: [] },
  ] }
  fs.writeFileSync(f.db, JSON.stringify(db))
  const before = f.state().calls.length
  const w = f.ok('wait', ...slug, '--timeout', '30')
  assert.deepEqual(f.state().calls.slice(before).filter(c => c[0] === 'wait'), [['wait', '--children', 'any', '--json', '--timeout', '30']])
  assert.equal(w.event, 'lane')
  assert.deepEqual(w.woke.map(x => [x.lane, x.report.state, x.report.kind, x.report.msg, x.next]).sort(), [
    ['crash', 'error', null, 'model unavailable', 'read-then-decide'],
    ['gate', 'blocked', 'permission', 'run rm -rf build?', 'deny-or-surface'],
  ])
  assert.deepEqual(w.otherChildren, ['thelper'])
  assert.deepEqual(w.finished.map(x => [x.lane, x.next]), [['quit', 'inspect-exit']])
  assert.deepEqual(w.attention.map(a => a.lane).sort(), ['crash', 'gate'])
  const next = Object.fromEntries(f.ok('status', ...slug).terminals.map(x => [x.lane, x.next]))
  assert.deepEqual(next, { gate: 'deny-or-surface', build: 'keep-waiting', crash: 'read-then-decide', ship: 'read-report', quit: 'inspect-exit' })

  const db2 = f.state()
  db2.waitResponse = { reason: 'timeout', ended: false, children: [{ terminal: terminal.build, ended: false, status: 'working', children: [] },
    { terminal: terminal.gate, ended: true, status: 'blocked', children: [] }] }
  fs.writeFileSync(f.db, JSON.stringify(db2))
  const idle = f.ok('wait', ...slug)
  assert.equal(idle.event, 'timeout')
  assert.deepEqual(idle.woke, [])
  assert.deepEqual(idle.attention.map(a => a.lane).sort(), ['crash', 'gate'])
  assert.deepEqual(f.state().calls.filter(c => c[0] === 'wait').at(-1), ['wait', '--children', 'any', '--json'])
  for (const bad of ['0', 'abc', '-5']) f.error('USAGE', 'wait', ...slug, '--timeout', bad)
})

test('after a core restart or reboot, lanes the core lost are told apart from lanes that exited', t => {
  const f = fixture(t)
  const names = ['gone', 'back', 'shell', 'resumed', 'exited', 'killed', 'signaled', 'bashlane']
  const terminal = {}
  for (const name of names) {
    terminal[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'codex',
      '--cmd', name === 'bashlane' ? '["bash","-lc","make check"]' : '["codex","--no-daemon"]', '--task', 'lane ' + name,
      ...(['back', 'shell', 'resumed', 'bashlane'].includes(name) ? ['--keep'] : [])).terminal
  }
  const runs = f.state().calls.filter(c => c[0] === 'run')
  assert.deepEqual(runs.map(r => r.includes('--keep')), [false, true, true, true, false, false, false, true])
  const saved = JSON.parse(fs.readFileSync(path.join(f.repo, '.herdr-orch', 'state', 'widgets.json'), 'utf8'))
  assert.equal(saved.lanes.back.dispatches[0].keep, true)
  assert.deepEqual(saved.lanes.bashlane.dispatches[0].command, ['bash', '-lc', 'make check'])
  assert.equal(saved.lanes.gone.dispatches[0].keep, false)
  // What hc reports after the restart (reasons as a real core gives them).
  const db = f.state()
  const set = (name, fields) => Object.assign(db.terminals.find(x => x.address === terminal[name]), fields)
  set('gone', { state: 'finished', reason: 'stopped_by_restart', exit_code: null, signal: null, status: null })
  // A kept lane mid-recovery still says stopped_by_restart; once its shell is up hc clears the reason and its argv is that shell.
  set('back', { state: 'live', reason: 'stopped_by_restart', status: null })
  set('shell', { state: 'live', reason: null, argv: ['/bin/zsh', '-l'], status: null })
  set('bashlane', { state: 'live', reason: null, argv: ['bash', '-lc', 'make check', 'Assignment widgets/bashlane/d1: run'], status: null })
  set('resumed', { state: 'live', reason: 'stopped_by_restart', status: { state: 'working' } })
  set('exited', { state: 'finished', reason: 'exited', exit_code: 3, signal: null, status: null })
  set('killed', { state: 'finished', reason: 'killed', exit_code: null, signal: 1, status: null })
  set('signaled', { state: 'finished', reason: 'exited', exit_code: null, signal: 9, status: null })
  db.waitResponse = { reason: 'children', ended: true, children: [] }
  fs.writeFileSync(f.db, JSON.stringify(db))
  const st = f.ok('status', ...slug)
  const row = Object.fromEntries(st.terminals.map(x => [x.lane, x]))
  assert.deepEqual(Object.fromEntries(names.map(n => [n, row[n].next])), {
    gone: 'relaunch-lost', back: 'relaunch-lost', shell: 'relaunch-lost', resumed: 'keep-waiting', exited: 'inspect-exit',
    killed: 'inspect-exit', signaled: 'relaunch-lost', bashlane: 'keep-waiting' })
  assert.deepEqual([row.exited.reason, row.exited.exitCode, row.killed.signal, row.back.keep, row.gone.keep], ['exited', 3, 1, true, false])
  const w = f.ok('wait', ...slug)
  assert.equal(w.event, 'working')
  assert.deepEqual(w.lost.map(x => [x.lane, x.state, x.keep]).sort(), [['back', 'live', true], ['gone', 'finished', false], ['shell', 'live', true], ['signaled', 'finished', false]])
  assert.deepEqual(w.finished.map(x => [x.lane, x.reason, x.exitCode, x.next]).sort(), [
    ['exited', 'exited', 3, 'inspect-exit'], ['gone', 'stopped_by_restart', null, 'relaunch-lost'],
    ['killed', 'killed', null, 'inspect-exit'], ['signaled', 'exited', null, 'relaunch-lost']])
})

test('status flags lanes silent past the threshold and reads each lane\'s ULW-RESULT verdict', t => {
  const f = fixture(t)
  const names = ['quiet', 'fresh', 'ok', 'failed', 'bare', 'exitok']
  const lane = {}
  for (const name of names) {
    lane[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'codex', '--cmd', '["codex","--no-daemon"]', '--task', 'lane ' + name)
  }
  const run = f.state().calls.filter(c => c[0] === 'run')[0]
  assert.ok(run.includes('ulw.root=' + fs.realpathSync(f.repo)))
  assert.ok(fs.readFileSync(lane.ok.promptPath, 'utf8').includes('ULW-RESULT: DONE|BLOCKED|FAILED'))
  fs.writeFileSync(lane.ok.reportPath, 'evidence\nULW-RESULT: BLOCKED first try\nmore\nULW-RESULT: DONE all scenarios pass\n')
  fs.writeFileSync(lane.failed.reportPath, 'ULW-RESULT: FAILED tests red\n')
  fs.writeFileSync(lane.bare.reportPath, 'no trailer here\n')
  fs.writeFileSync(lane.exitok.reportPath, 'ULW-RESULT: DONE\n')
  const db = f.state()
  const set = (name, fields) => Object.assign(db.terminals.find(x => x.address === lane[name].terminal), fields)
  set('quiet', { status: null, created_ms: Date.now() - 300000 })
  set('fresh', { status: null, created_ms: Date.now() - 5000 })
  set('ok', { status: { state: 'done' } })
  set('failed', { status: { state: 'idle' } })
  set('bare', { status: { state: 'done' } })
  set('exitok', { state: 'finished', reason: 'exited', exit_code: 0, status: null })
  fs.writeFileSync(f.db, JSON.stringify(db))
  const st = f.ok('status', ...slug)
  const row = Object.fromEntries(st.terminals.map(x => [x.lane, x]))
  assert.deepEqual(Object.fromEntries(names.map(n => [n, row[n].next])), {
    quiet: 'inspect-silent', fresh: 'keep-waiting', ok: 'verify-result', failed: 'read-then-decide', bare: 'read-report', exitok: 'verify-result' })
  assert.deepEqual(row.ok.result, { verdict: 'DONE', summary: 'all scenarios pass' })
  assert.deepEqual([row.ok.parent, row.ok.machine], ['tparent', null])
  assert.deepEqual(row.exitok.result, { verdict: 'DONE', summary: null })
  assert.equal(row.bare.result, null)
  assert.ok(row.quiet.silentForSeconds >= 299)
  assert.deepEqual(st.attention.map(a => [a.lane, a.next]), [['quiet', 'inspect-silent']])
  assert.equal(f.ok('status', ...slug, '--cwd', f.repo).attention.length, 1)
  const loose = f.invoke(['status', ...slug], { HERDR_ORCH_SILENT_SECONDS: '600' })
  assert.deepEqual(loose.attention, [])
})

test('relaunch resumes a lost lane in place when kept, or as a new generation with its family resume command', t => {
  const f = fixture(t)
  const lanes = {
    codex: ['--cmd', '["codex","--no-daemon","-m","astra"]'], kept: ['--template', 'ulw-astra', '--keep'],
    claude: ['--cmd', '["claude","--model","opus"]'], tool: ['--cmd', '["mytool"]'], alive: ['--cmd', '["codex","--no-daemon"]'],
  }
  const term = {}
  for (const [name, how] of Object.entries(lanes)) {
    f.ok('worktree', 'create', ...slug, '--lane', name)
    term[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'x', ...how, '--task', 'lane ' + name).terminal
  }
  const db = f.state()
  db.templates = [{ name: 'ulw-astra', command: 'codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high' }]
  const set = (name, fields) => Object.assign(db.terminals.find(x => x.address === term[name]), fields)
  for (const name of ['codex', 'tool']) set(name, { state: 'finished', reason: 'stopped_by_restart', exit_code: null, status: null })
  set('claude', { state: 'finished', reason: 'exited', exit_code: null, signal: 9, status: null })
  set('kept', { state: 'live', reason: null, argv: ['/bin/zsh', '-l'], status: null, sendStatus: { state: 'idle' } })
  set('alive', { status: { state: 'working' } })
  fs.writeFileSync(f.db, JSON.stringify(db))
  const mark = () => f.state().calls.length
  let from = mark()
  const a = f.ok('relaunch', ...slug, '--lane', 'codex')
  assert.equal(a.mode, 'redispatch')
  assert.equal(a.dispatchId, 'd2')
  assert.deepEqual(a.argv, ['codex', '--no-daemon', '-m', 'astra', 'resume', '--last'])
  let calls = f.state().calls.slice(from)
  const run = calls.find(c => c[0] === 'run')
  assert.deepEqual(run.slice(-6), ['codex', '--no-daemon', '-m', 'astra', 'resume', '--last'])
  assert.ok(calls.some(c => c[0] === 'send' && c.at(-1).includes('codex/d2: read and execute')))
  const saved = JSON.parse(fs.readFileSync(path.join(f.repo, '.herdr-orch', 'state', 'widgets.json'), 'utf8'))
  assert.equal(saved.lanes.codex.activeDispatchId, 'd2')
  assert.ok(fs.readFileSync(a.promptPath, 'utf8').includes('Resuming widgets/codex after its session was lost'))
  from = mark()
  const k = f.ok('relaunch', ...slug, '--lane', 'kept')
  assert.deepEqual([k.mode, k.terminal, k.dispatchId], ['in-place', term.kept, 'd1'])
  calls = f.state().calls.slice(from).filter(c => c[0] === 'send')
  assert.deepEqual(calls.map(c => c.at(-1).split(' ').slice(0, 3).join(' ')), ['codex --no-daemon -m', 'Resuming widgets/kept after'])
  assert.ok(calls[0].at(-1).endsWith('model_reasoning_effort=high resume --last'))
  assert.deepEqual(f.ok('relaunch', ...slug, '--lane', 'claude').argv, ['claude', '--model', 'opus', '--continue'])
  f.error('NO_RESUME', 'relaunch', ...slug, '--lane', 'tool')
  assert.deepEqual(f.ok('relaunch', ...slug, '--lane', 'tool', '--cmd', '["mytool","--resume"]').argv, ['mytool', '--resume'])
  f.error('NOT_LOST', 'relaunch', ...slug, '--lane', 'alive')
  f.error('NO_LANE', 'relaunch', ...slug, '--lane', 'nobody')
})

test('double reboot relaunch keeps the immutable base command and resume arguments once', t => {
  const f = fixture(t)
  f.ok('worktree', 'create', ...lane)
  let a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run', '--keep')
  for (const id of ['d2', 'd3']) {
    updateTerminal(f, a.terminal, rebooted)
    a = f.ok('relaunch', ...lane)
    assert.equal(a.dispatchId, id)
    assert.deepEqual(a.argv, ['codex', '--no-daemon', 'resume', '--last'])
    assert.equal(f.state().terminals.find(t => t.address === a.terminal).keep, true)
  }
})

test('repair retains keep command template and launched argv through legacy repair records', t => {
  const f = fixture(t)
  f.ok('worktree', 'create', ...lane)
  const a = f.ok(...assign, '--template', 'ulw-astra', '--task', 'run', '--keep')
  f.ok('repair', ...lane, '--message', 'fix')
  // Existing versions wrote repair generations without launch metadata.
  const file = path.join(f.repo, '.herdr-orch/state/widgets.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  const first = state.lanes.core.dispatches[0]
  const repaired = state.lanes.core.dispatches[1]
  assert.deepEqual([repaired.keep, repaired.command, repaired.template, repaired.launchedArgv],
    [true, ['ulw-astra'], 'ulw-astra', first.launchedArgv])
  delete first.template
  for (const key of ['keep', 'command', 'baseCommand', 'template', 'launchedArgv']) delete state.lanes.core.dispatches[1][key]
  fs.writeFileSync(file, JSON.stringify(state))
  f.ok('repair', ...lane, '--message', 'fix again')
  updateTerminal(f, a.terminal, rebooted)
  const db = f.state()
  db.templates = [{ name: 'ulw-astra', command: 'codex --no-daemon -m astra' }]
  fs.writeFileSync(f.db, JSON.stringify(db))
  const r = f.ok('relaunch', ...lane)
  assert.deepEqual(r.argv, ['codex', '--no-daemon', '-m', 'astra', 'resume', '--last'])
  assert.equal(f.state().terminals.find(t => t.address === r.terminal).keep, true)
})

test('Windows recovery shells redispatch instead of receiving POSIX command text', t => {
  const f = fixture(t)
  for (const [name, shell] of [['ps', ['C:\\Windows\\pwsh.exe', '-NoLogo']], ['cmd', ['cmd.exe']]]) {
    const args = [...slug, '--lane', name]
    f.ok('worktree', 'create', ...args)
    const a = f.ok('dispatch', ...args, '--role', 'implement', '--family', 'x', '--cmd', '["codex","--no-daemon"]', '--task', 'run', '--keep')
    updateTerminal(f, a.terminal, { state: 'live', argv: shell, status: null, reason: null })
    const r = f.ok('relaunch', ...args)
    assert.equal(r.mode, 'redispatch')
    assert.notEqual(r.terminal, a.terminal)
    assert.equal(f.state().calls.some(c => c[0] === 'send' && c.includes(a.terminal)), false)
  }
})

test('in-place relaunch gates the note and refuses another attempt while the agent boots', t => {
  const f = fixture(t)
  f.ok('worktree', 'create', ...lane)
  const a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run', '--keep')
  updateTerminal(f, a.terminal, { state: 'live', argv: ['/bin/zsh', '-l'], status: null, reason: null })
  const r = f.ok('relaunch', ...lane, '--message', 'touch should-never-run-in-shell')
  assert.deepEqual([r.mode, r.noteSent], ['in-place', false])
  f.error('RELAUNCH_PENDING', 'relaunch', ...lane)
  assert.equal(f.state().calls.filter(c => c[0] === 'send' && c.includes(a.terminal)).length, 1)
  assert.equal(f.state().terminals.find(t => t.address === a.terminal).message, 'codex --no-daemon resume --last')
})

test('shared checkout refuses implicit last session and accepts an explicit session command', t => {
  const f = fixture(t)
  const a = f.ok(...assign, '--cmd', '["claude"]', '--task', 'run')
  updateTerminal(f, a.terminal, rebooted)
  f.error('SESSION_ISOLATION', 'relaunch', ...lane)
  const r = f.ok('relaunch', ...lane, '--cmd', '["claude","--resume","session-core"]')
  assert.deepEqual(r.argv, ['claude', '--resume', 'session-core'])
})

test('template resume preserves quoted arguments and raw one-word commands skip template lookup', t => {
  const f = fixture(t)
  f.ok('worktree', 'create', ...lane)
  const a = f.ok(...assign, '--template', 'ulw-astra', '--task', 'run')
  updateTerminal(f, a.terminal, rebooted)
  const db = f.state()
  db.templates = [{ name: 'ulw-astra', command: '"C:\\Program Files\\codex.cmd" --no-daemon -c "model_name=two words" -c \'literal=it works\'' }]
  fs.writeFileSync(f.db, JSON.stringify(db))
  assert.deepEqual(f.ok('relaunch', ...lane).argv, ['C:\\Program Files\\codex.cmd', '--no-daemon', '-c', 'model_name=two words', '-c', 'literal=it works', 'resume', '--last'])
  const args = [...slug, '--lane', 'raw']
  f.ok('worktree', 'create', ...args)
  const raw = f.ok('dispatch', ...args, '--role', 'implement', '--family', 'x', '--cmd', '["claude"]', '--task', 'run')
  updateTerminal(f, raw.terminal, rebooted)
  const before = f.state().calls.length
  assert.deepEqual(f.ok('relaunch', ...args).argv, ['claude', '--continue'])
  assert.equal(f.state().calls.slice(before).some(c => c[0] === 'templates'), false)
})

test('concurrent relaunches reserve exactly one replacement writer', async t => {
  const f = fixture(t)
  f.ok('worktree', 'create', ...lane)
  const a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run')
  updateTerminal(f, a.terminal, rebooted)
  const launch = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'relaunch', ...lane], { cwd: f.repo, env: f.env })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => resolve(JSON.parse(code === 0 ? stdout : stderr)))
  })
  const results = await Promise.all([launch(), launch()])
  assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results))
  assert.ok(['RELAUNCH_PENDING', 'NOT_LOST'].includes(results.find(r => !r.ok).error.code))
  assert.equal(f.state().calls.filter(c => c[0] === 'run').length, 2)
})

test('respond applies the blocked safety: surface any block, deny and re-steer, answer only questions', t => {
  const f = fixture(t)
  const lanes = { perm: { state: 'blocked', kind: 'permission', msg: 'run rm -rf build?' }, ask: { state: 'blocked', kind: 'question', msg: 'which file?' },
    login: { state: 'blocked', kind: 'auth', msg: 'sign in' }, busy: { state: 'working' } }
  const term = {}
  for (const name of Object.keys(lanes)) term[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'x', '--cmd', '["codex","--no-daemon"]', '--task', 'lane ' + name).terminal
  const db = f.state()
  for (const [name, status] of Object.entries(lanes)) db.terminals.find(x => x.address === term[name]).status = status
  fs.writeFileSync(f.db, JSON.stringify(db))
  const since = () => { const n = f.state().calls.length; return () => f.state().calls.slice(n).filter(c => ['keys', 'send'].includes(c[0])) }
  let typed = since()
  const s = f.ok('respond', ...slug, '--lane', 'login', '--surface')
  assert.deepEqual([s.kind, s.msg, s.next], ['auth', 'sign in', 'ask-user'])
  assert.ok(s.screen.includes(term.login))
  assert.deepEqual(typed(), [])
  f.error('ASK_USER', 'respond', ...slug, '--lane', 'login', '--deny')
  f.error('ANSWER_REFUSED', 'respond', ...slug, '--lane', 'perm', '--answer', 'yes')
  f.error('ANSWER_REFUSED', 'respond', ...slug, '--lane', 'login', '--answer', 'hunter2')
  assert.deepEqual(typed(), [])
  typed = since()
  const q = f.ok('respond', ...slug, '--lane', 'ask', '--answer', 'src/x.rs only')
  assert.equal(q.next, 'keep-waiting')
  assert.deepEqual(typed(), [['send', '--json', '--force', '--', term.ask, 'src/x.rs only']])
  typed = since()
  const d = f.ok('respond', ...slug, '--lane', 'perm', '--deny', '--message', 'Stay in your owned paths; do not delete build/.')
  assert.deepEqual(typed(), [['keys', term.perm, 'esc', '--json'], ['send', '--json', '--', term.perm, 'Stay in your owned paths; do not delete build/.']])
  assert.equal(d.next, 'keep-waiting')
  f.error('NOT_BLOCKED', 'respond', ...slug, '--lane', 'busy', '--deny')
  f.error('USAGE', 'respond', ...slug, '--lane', 'perm', '--deny', '--surface')
  f.error('USAGE', 'respond', ...slug, '--lane', 'perm')
})

test('respond refuses unlabeled denial without typing and denies labeled questions consistently', t => {
  const f = fixture(t)
  const a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run')
  updateTerminal(f, a.terminal, { status: { state: 'blocked', msg: 'confirm sign in' } })
  f.error('INSPECT_REQUIRED', 'respond', ...lane, '--deny')
  assert.equal(f.state().calls.some(c => ['keys', 'send'].includes(c[0])), false)
  updateTerminal(f, a.terminal, { status: { state: 'blocked', kind: 'question', msg: 'which file?' } })
  assert.equal(f.ok('respond', ...lane, '--deny').next, 'keep-waiting')
})

test('respond rechecks question kind message turn and state immediately before answering', t => {
  const f = fixture(t)
  const a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run')
  const question = { state: 'blocked', kind: 'question', msg: 'which file?' }
  for (const changed of [
    { ...question, kind: 'permission' },
    { ...question, msg: 'which password?' },
    { state: 'idle' },
  ]) {
    updateTerminal(f, a.terminal, { status: question, getReports: [question, changed] })
    f.error('BLOCK_CHANGED', 'respond', ...lane, '--answer', 'src/x.rs')
  }
  // The fake emits real get shapes with a newer turn between the two reads.
  const db = f.state()
  const terminal = db.terminals.find(t => t.address === a.terminal)
  terminal.status = question
  terminal.getReports = [question, question]
  terminal.getTurns = [0, 1]
  fs.writeFileSync(f.db, JSON.stringify(db))
  f.error('BLOCK_CHANGED', 'respond', ...lane, '--answer', 'src/x.rs')
  assert.equal(f.state().calls.some(c => c[0] === 'send'), false)
})

test('respond rejects multiline answers and misplaced message options before sending', t => {
  const f = fixture(t)
  const a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run')
  updateTerminal(f, a.terminal, { status: { state: 'blocked', kind: 'question', msg: 'which file?' } })
  for (const answer of ['src/x.rs\ny', 'src/x.rs\ry', 'src/x.rs\u2028y']) f.error('USAGE', 'respond', ...lane, '--answer', answer)
  f.error('USAGE', 'respond', ...lane, '--surface', '--message', 'ignored')
  f.error('USAGE', 'respond', ...lane, '--answer', 'src/x.rs', '--message', 'ignored')
  assert.equal(f.state().calls.some(c => ['keys', 'send'].includes(c[0])), false)
})

test('resume gathers ledger, every lane\'s next step (gone terminals included), git and worktrees in one call', t => {
  const f = fixture(t)
  const names = ['lost', 'busy', 'gonedone', 'gonebare']
  const term = {}, rec = {}
  for (const name of names) { rec[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'x', '--cmd', '["codex","--no-daemon"]', '--task', 'lane ' + name); term[name] = rec[name].terminal }
  fs.writeFileSync(rec.gonedone.reportPath, 'ULW-RESULT: DONE merged\n')
  fs.writeFileSync(path.join(f.repo, '.herdr-orch', 'widgets.md'), '# Run Ledger: widgets\n- **Goal (outcome):** widgets ship\n')
  const db = f.state()
  Object.assign(db.terminals.find(x => x.address === term.lost), { state: 'finished', reason: 'stopped_by_restart', status: null })
  db.terminals.find(x => x.address === term.busy).status = { state: 'working' }
  db.terminals = db.terminals.filter(x => x.address !== term.gonedone && x.address !== term.gonebare)
  fs.writeFileSync(f.db, JSON.stringify(db))
  fs.writeFileSync(path.join(f.repo, 'dirty.txt'), 'x')
  const r = f.ok('resume', ...slug)
  assert.deepEqual(Object.fromEntries(r.lanes.map(l => [l.lane, [l.state, l.next]])), {
    lost: ['finished', 'relaunch-lost'], busy: ['live', 'keep-waiting'], gonedone: ['gone', 'verify-result'], gonebare: ['gone', 'relaunch-lost'] })
  assert.deepEqual(r.lost.map(x => x.lane).sort(), ['gonebare', 'lost'])
  assert.deepEqual(r.nextActions.sort(), ['gonebare: relaunch-lost', 'gonedone: verify-result', 'lost: relaunch-lost'])
  assert.ok(r.ledgerTail.includes('widgets ship'))
  assert.equal(r.ledgerPath, path.join(fs.realpathSync(f.repo), '.herdr-orch', 'widgets.md'))
  assert.deepEqual([r.git.branch, r.git.head, r.git.dirty], ['main', f.git(f.repo, 'rev-parse', '--short', 'HEAD'), true])
  assert.deepEqual(r.worktrees, [])
  assert.equal(r.lanes.find(l => l.lane === 'gonedone').result.summary, 'merged')
})

test('result trailers keep adjacent verdicts separate and reject echoed alternatives', t => {
  const f = fixture(t)
  const a = f.ok(...assign, '--cmd', '["codex","--no-daemon"]', '--task', 'run')
  for (const [body, expected] of [
    ['ULW-RESULT: BLOCKED\nULW-RESULT: DONE fixed\n', { verdict: 'DONE', summary: 'fixed' }],
    ['ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>\n', null],
    ['ULW-RESULT:\tDONE\tpassed\n', { verdict: 'DONE', summary: 'passed' }],
    ['ULW-RESULT:\nDONE fixed\n', null],
    ['ULW-RESULT: DONE\n', { verdict: 'DONE', summary: null }],
    ['ULW-RESULT: DONE\r\n', { verdict: 'DONE', summary: null }],
  ]) {
    fs.writeFileSync(a.reportPath, body)
    assert.deepEqual(f.ok('status', ...slug).terminals.find(x => x.active).result, expected, body)
  }
})

test('review dispatch omits the machine result directive while implement dispatch keeps it', t => {
  const f = fixture(t)
  for (const role of ['review', 'implement']) {
    const r = f.ok('dispatch', ...slug, '--lane', role, '--role', role, '--family', 'x',
      '--cmd', '["codex","--no-daemon"]', '--task', 'Do the assigned role.')
    assert.equal(fs.readFileSync(r.promptPath, 'utf8').includes('ULW-RESULT:'), role === 'implement')
  }
})

test('silent threshold rejects empty noninteger and unsafe environment values', t => {
  const f = fixture(t)
  for (const value of ['', 'abc', '0', '-1', '1.5', '9007199254740992']) {
    const r = f.invoke(['status', ...slug], { HERDR_ORCH_SILENT_SECONDS: value })
    assert.equal(r.error?.code, 'USAGE', JSON.stringify(r))
  }
})

test('classification preserves results across pruning and never masks abnormal exit codes', t => {
  const f = fixture(t)
  const receipts = {}
  for (const name of ['restart', 'crash', 'unknown', 'pending', 'remote']) {
    receipts[name] = f.ok('dispatch', ...slug, '--lane', name, '--role', 'implement', '--family', 'x',
      '--cmd', '["codex","--no-daemon"]', '--task', 'run', ...(name === 'remote' ? ['--on', 'offline'] : []))
  }
  for (const name of ['restart', 'crash']) fs.writeFileSync(receipts[name].reportPath, 'ULW-RESULT: DONE checked\n')
  const db = f.state()
  const set = (name, patch) => Object.assign(db.terminals.find(x => x.address === receipts[name].terminal), patch)
  set('restart', { state: 'finished', reason: 'stopped_by_restart', exit_code: null, status: null })
  set('crash', { state: 'finished', reason: 'exited', exit_code: 3, status: null })
  set('unknown', { state: 'finished', reason: 'holder_lost', exit_code: null, status: null })
  set('pending', { state: 'finished', reason: 'spawn_pending', exit_code: null, status: null })
  db.terminals = db.terminals.filter(x => x.address !== receipts.remote.terminal)
  fs.writeFileSync(f.db, JSON.stringify(db))
  let st = f.ok('status', ...slug)
  const next = Object.fromEntries(st.terminals.filter(x => x.active).map(x => [x.lane, x.next]))
  assert.deepEqual(next, { restart: 'verify-result', crash: 'inspect-exit', unknown: 'inspect-exit', pending: 'inspect-exit', remote: 'inspect-unavailable' })
  f.error('NOT_LOST', 'relaunch', ...slug, '--lane', 'restart')
  f.error('NOT_LOST', 'relaunch', ...slug, '--lane', 'remote')
  const pruned = f.state()
  pruned.terminals = pruned.terminals.filter(x => x.address !== receipts.restart.terminal && x.address !== receipts.unknown.terminal)
  fs.writeFileSync(f.db, JSON.stringify(pruned))
  st = f.ok('status', ...slug)
  assert.equal(st.terminals.find(x => x.lane === 'restart').next, 'verify-result')
  f.error('NOT_LOST', 'relaunch', ...slug, '--lane', 'restart')
  assert.deepEqual(f.ok('wait', ...slug).lost, f.ok('resume', ...slug).lost)
  assert.deepEqual(f.ok('wait', ...slug).lost.map(x => x.lane), ['unknown'])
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
    [{ scenarios: [] }, 'INCONSISTENT_APPROVE'],
    [{ scenarios: [{ ...scenario, name: '   ' }] }, 'INVALID_REVIEW'],
    [{ scenarios: [{ ...scenario, evidence: '' }] }, 'INVALID_REVIEW'],
    [{ scenarios: [{ ...scenario, status: 'FAIL' }] }, 'INCONSISTENT_APPROVE'],
    [{ scenarios: [{ ...scenario, status: 'UNVERIFIED' }] }, 'INCONSISTENT_APPROVE'],
    [{ scenarios: [{ ...scenario, extra: true }] }, 'INVALID_REVIEW'],
    [{ followUps: [42] }, 'INVALID_REVIEW'], [{ extra: true }, 'INVALID_REVIEW'],
    [{ blocking: [{}] }, 'INVALID_REVIEW'], [{ nonBlocking: [{ location: 5, reason: 'x' }] }, 'INVALID_REVIEW'],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...good, ...patch }))
    f.error(code, ...args)
  }
  fs.writeFileSync(file, JSON.stringify(good))
  assert.equal(f.ok(...args, '--require-scenario', 'run').verdict, 'APPROVE')
  f.error('MISSING_SCENARIO', ...args, '--require-scenario', 'run,edge')
  fs.writeFileSync(file, JSON.stringify({ ...good, verdict: 'HOLD', blocking: [blocker] }))
  assert.equal(f.ok(...args).verdict, 'HOLD')
})

test('install-templates validates and installs the nine agent commands with default readiness', t => {
  const f = fixture(t)
  const { installed, dest } = f.ok('install-templates')
  const expected = {
    astra: 'codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high -c service_tier=fast --dangerously-bypass-approvals-and-sandbox',
    'astra-xhigh': 'codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=xhigh -c service_tier=fast --dangerously-bypass-approvals-and-sandbox',
    'astra-review': 'codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=xhigh -c service_tier=fast -s read-only -a never',
    sol: 'codex --no-daemon -m gpt-6.2-sol -c model_reasoning_effort=medium -c service_tier=fast --dangerously-bypass-approvals-and-sandbox',
    sonnet: 'claude --model sonnet --effort high --permission-mode bypassPermissions',
    opus: 'claude --model opus --effort high --permission-mode bypassPermissions',
    fable: 'claude --model fable --effort high --permission-mode plan',
    'neon-review': 'agy --model gemini-4-neon-xhigh --mode plan',
    hydrogen: 'agy --model gemini-4-hydrogen-medium --dangerously-skip-permissions',
  }
  assert.deepEqual(installed, Object.keys(expected).map(k => 'ulw-' + k + '.md').sort())
  for (const [key, cmd] of Object.entries(expected)) {
    const lines = fs.readFileSync(path.join(dest, 'ulw-' + key + '.md'), 'utf8').split(/\r?\n/)
    assert.equal(lines[0], '---')
    assert.ok(lines.includes('command: ' + cmd))
    if (cmd.startsWith('codex ')) assert.ok(lines.includes('paste_gap_ms: 500'))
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
  for (const file of ['briefs/widgets','reports/widgets','reviews/widgets','widgets.md']) assert.equal(fs.existsSync(path.join(scratch, file)), false)
  // Kept worktrees remain diffable via state baseSha until cleaned up:
  assert.equal(f.ok('worktree', 'diff', ...lane).baseSha, w.baseSha)
  const receipt = f.ok('teardown', ...slug)
  assert.deepEqual(receipt.removedBranches, [w.branch])
  assert.equal(receipt.removedBranchTips[w.branch], w.baseSha)
  assert.equal(fs.existsSync(path.join(scratch, 'state/widgets.json')), false)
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

test('repair advances fencing in-place, steer rejects failed interrupt, and teardown isolates repos sharing a slug', t => {
  const f = fixture(t)
  // Seed another repository's live terminal using the exact same slug 'widgets'
  const db0 = f.state()
  db0.terminals.push({
    address: 'totherrepo', state: 'live', status: { state: 'working' },
    labels: { 'ulw.slug': 'widgets', 'ulw.lane': 'core', 'ulw.dispatch': 'd1', 'ulw.repo': 'deadbeef0000' },
  })
  fs.writeFileSync(f.db, JSON.stringify(db0))
  const first = f.ok(...assign, '--template', 'ulw-astra', '--task', 'initial slice')
  // Simulate failed interrupt (still_working and empty {}) -> steer & repair must refuse without sending or mutating state
  const db1 = f.state()
  db1.terminals.find(x => x.address === first.terminal).interruptOutcome = 'still_working'
  fs.writeFileSync(f.db, JSON.stringify(db1))
  f.error('INTERRUPT_FAILED', 'steer', '--terminal', first.terminal, '--interrupt', '--message', 'redirect')
  f.error('INTERRUPT_FAILED', 'repair', ...lane, '--interrupt', '--message', 'fix bug')
  const db1b = f.state()
  delete db1b.terminals.find(x => x.address === first.terminal).interruptOutcome
  db1b.terminals.find(x => x.address === first.terminal).interruptResponse = {}
  fs.writeFileSync(f.db, JSON.stringify(db1b))
  f.error('INTERRUPT_FAILED', 'steer', '--terminal', first.terminal, '--interrupt', '--message', 'redirect empty')
  f.error('INTERRUPT_FAILED', 'repair', ...lane, '--interrupt', '--message', 'fix empty')
  // Repair must refuse a foreign terminal from another repo sharing the same slug
  f.error('FOREIGN_TERMINAL', 'repair', ...lane, '--terminal', 'totherrepo', '--message', 'hijack')
  // Repair must keep d1 active & labeled d1 if hc send fails on status mismatch
  const db1c = f.state()
  const t1c = db1c.terminals.find(x => x.address === first.terminal)
  delete t1c.interruptResponse
  t1c.status = { state: 'working' }
  fs.writeFileSync(f.db, JSON.stringify(db1c))
  f.error('COMMAND_FAILED', 'repair', ...lane, '--if', 'idle', '--message', 'should reject')
  const stAfterReject = f.ok('status', ...slug).terminals
  assert.equal(stAfterReject[0].dispatchId, 'd1')
  assert.equal(stAfterReject[0].active, true)
  // Clear simulated working state and run warm same-terminal repair (allocates d3 because d2 was reserved on send-failed)
  const rep = f.ok('repair', ...lane, '--interrupt', '--message', 'Apply delta for <dispatchId> at <report_path> via <neon_terminal>')
  assert.equal(rep.dispatchId, 'd3')
  assert.equal(rep.previousDispatchId, 'd1')
  assert.equal(rep.terminal, first.terminal)
  const st = f.ok('status', ...slug).terminals
  assert.equal(st.length, 1)
  assert.equal(st[0].dispatchId, 'd3')
  assert.equal(st[0].active, true)
  assert.equal(st[0].stale, false)
  // Teardown must remove ONLY this repo's terminal and preserve totherrepo with same slug
  const td = f.ok('teardown', ...slug)
  assert.deepEqual(td.removedTerminals, [first.terminal])
  assert.ok(f.state().terminals.some(x => x.address === 'totherrepo'))
})

test('stale dead-PID lock is reclaimed automatically', t => {
  const f = fixture(t)
  const lockDir = path.join(f.repo, '.herdr-orch', 'state', 'widgets.lock')
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: 999999, createdAt: Date.now() - 10000 }))
  const w = f.ok('worktree', 'create', ...lane)
  assert.equal(w.branch, 'herdr-orch/widgets/core')
})

test('install-hooks merges cleanly and ulw-stop-hook enforces OmO continuation only during active runs', t => {
  const f = fixture(t)
  const hooksFile = path.join(f.tmp, 'hooks.json')
  fs.writeFileSync(hooksFile, JSON.stringify({ customUserHook: { enabled: true, Stop: [] } }))
  const first = f.ok('install-hooks', '--dest', hooksFile)
  assert.equal(first.installed, true)
  const saved = JSON.parse(fs.readFileSync(hooksFile, 'utf8'))
  assert.ok(saved.customUserHook)
  assert.equal(saved['herdr-neon-ulw-continuation'].enabled, true)
  assert.equal(f.ok('install-hooks', '--dest', hooksFile).skipped, true)
  assert.equal(f.ok('install-hooks', '--dest', hooksFile, '--force').installed, true)

  const hookCli = fs.realpathSync(new URL('../scripts/ulw-stop-hook.mjs', import.meta.url))
  const runHook = payload => {
    const r = spawnSync(process.execPath, [hookCli], { input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  // 1. Completely inert when no .herdr-orch run exists
  assert.deepEqual(runHook({ executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, cwd: f.repo }), {})
  // 2. Forces continue when active state/worktree/ledger exists
  f.ok('worktree', 'create', ...lane)
  fs.writeFileSync(path.join(f.repo, '.herdr-orch', 'widgets.md'), '# Run Ledger\n- [ ] S1: live test\n')
  const cont = runHook({ executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, cwd: f.repo })
  assert.equal(cont.decision, 'continue')
  assert.ok(cont.reason.includes('widgets'))
  assert.ok(cont.reason.includes('1 unchecked scenario'))
  // 3. Stops cleanly on error, non-idle, non-NO_TOOL_CALL, or max continuations
  assert.deepEqual(runHook({ executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: 'boom', fullyIdle: true, cwd: f.repo }), {})
  assert.deepEqual(runHook({ executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: false, cwd: f.repo }), {})
  assert.deepEqual(runHook({ executionNum: 5, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, cwd: f.repo }), {})
  // 4. Inert again right after teardown
  f.ok('teardown', ...slug)
  assert.deepEqual(runHook({ executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, cwd: f.repo }), {})
})
