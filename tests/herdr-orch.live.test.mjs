// Live end-to-end test against a real herdr-core: opt in with HERDR_ORCH_LIVE=1.
// It starts its own core (own HC_SESSION, scratch XDG directories, a short runtime directory), never the
// user's, and drives herdr-orch from inside a kept "Neon" shell so lanes are that terminal's real children.
// Lane scripts publish real OSC 7501 reports and react to real keystrokes; a fake `codex` records when it is
// started with `resume`. The run covers blocked/error/exit wakes, respond, a silent lane, a timeout, a
// simulated reboot (every process of the test core killed), resume and relaunch. Waits are on conditions
// (a file appearing, a send being accepted) with deadlines, never fixed sleeps.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const live = process.env.HERDR_ORCH_LIVE === '1'
const cli = fs.realpathSync(new URL('../scripts/herdr-orch.mjs', import.meta.url))

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-orch-live-')))
  // A Unix socket path must fit in about 100 bytes: the runtime directory lives directly under /tmp.
  const runtime = fs.mkdtempSync(path.join(fs.existsSync('/tmp') ? '/tmp' : os.tmpdir(), 'hl'))
  fs.chmodSync(runtime, 0o700)
  const env = { ...process.env, HC_SESSION: 'hl' + (process.pid % 10000), XDG_CONFIG_HOME: path.join(root, 'cfg'),
    XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state'), XDG_CACHE_HOME: path.join(root, 'cache'),
    XDG_RUNTIME_DIR: runtime }
  delete env.HC_TERMINAL_ID
  delete env.HC_SOCKET
  delete env.HC_TERMINAL_SOCKET
  for (const dir of ['cfg', 'data', 'state', 'cache', 'repo', 'out', 'bin']) fs.mkdirSync(path.join(root, dir), { recursive: true })
  return { root, runtime, env }
}

function hcIn(env, args, { ok = true } = {}) {
  const r = spawnSync('hc', [...args], { env, encoding: 'utf8' })
  if (ok) assert.equal(r.status, 0, 'hc ' + args.join(' ') + ': ' + r.stderr)
  return r.stdout.trim() ? JSON.parse(r.stdout) : null
}

async function until(label, fn, ms = 60000) {
  const end = Date.now() + ms
  for (;;) {
    const value = fn()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for ' + label)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

function script(file, body) {
  fs.writeFileSync(file, '#!/bin/bash\n' + body + '\n')
  fs.chmodSync(file, 0o755)
  return file
}

const b64 = text => Buffer.from(text).toString('base64')
const report = fields => "printf '\\033]7501;" + fields + "\\007'"

test('live: lanes block, answer, error, exit, go silent, survive a reboot and come back', { skip: !live && 'set HERDR_ORCH_LIVE=1 to run against a scratch herdr-core', timeout: 300000 }, async t => {
  const { root, runtime, env } = setup()
  const out = name => path.join(root, 'out', name)
  t.after(() => {
    spawnSync('hc', ['server', 'stop', '--json'], { env })
    for (const pid of fs.existsSync(out('pids')) ? fs.readFileSync(out('pids'), 'utf8').split(/\s+/).filter(Boolean) : []) {
      try { process.kill(Number(pid), 'SIGKILL') } catch {}
    }
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(runtime, { recursive: true, force: true })
  })
  hcIn(env, ['server', 'start', '--json'])
  const repo = path.join(root, 'repo')
  for (const args of [['init', '-q', '-b', 'main'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base']]) {
    assert.equal(spawnSync('git', args, { cwd: repo }).status, 0)
  }

  // Lanes. gate asks permission and reacts to Escape then a re-steer; ask asks a question and takes the answer;
  // crash and quit fail on cue; mute never reports; keepc/plainc are a fake codex that marks resumes.
  const cue = name => path.join(root, 'out', 'cue-' + name)
  const lane = {
    gate: script(path.join(root, 'bin', 'gate'), report('state=blocked:kind=permission:app=qa:msg=' + b64('run rm -rf build?')) +
      '\nread -rsn1 key; ' + report('state=idle:app=qa') + '\nIFS= read -r line; printf %s "$line" > ' + out('gate-steer') + '; ' + report('state=working:app=qa') + '; exec sleep 600'),
    ask: script(path.join(root, 'bin', 'ask'), report('state=blocked:kind=question:app=qa:msg=' + b64('which file?')) +
      '\nIFS= read -r line; printf %s "$line" > ' + out('ask-answer') + '; ' + report('state=done:app=qa') + '; exec sleep 600'),
    crash: script(path.join(root, 'bin', 'crash'), report('state=working:app=qa') + '\nwhile [ ! -e ' + cue('crash') + ' ]; do sleep 0.2; done\n' +
      report('state=error:app=qa:msg=' + b64('model unavailable')) + '; exec sleep 600'),
    quit: script(path.join(root, 'bin', 'quit'), report('state=working:app=qa') + '\nwhile [ ! -e ' + cue('quit') + ' ]; do sleep 0.2; done\nexit 3'),
    mute: script(path.join(root, 'bin', 'mute'), 'exec sleep 600'),
  }
  const codex = script(path.join(root, 'bin', 'codex'), 'if [ "${@: -2:1}" = resume ] || [ "${@: -1}" = --last ]; then touch ' + out('resumed-') + '"$HC_TERMINAL_ID"; fi\n' +
    report('state=working:app=qa') + '\nexec sleep 600')

  // herdr-orch runs inside the Neon shell, so every lane is a real child of that terminal.
  const neon = hcIn(env, ['run', '--bg', '--json', '--keep', '--outlive-parent', '--name', 'neon', '--', '/bin/sh']).address
  let step = 0
  async function orch(args, extraEnv = '') {
    const id = ++step
    const runner = script(path.join(root, 'bin', 'step' + id), 'cd ' + repo + '\n' + extraEnv + ' node ' + cli + ' ' +
      args.map(a => "'" + a.replaceAll("'", "'\\''") + "'").join(' ') + ' > ' + out('step' + id + '.json') + ' 2>&1; echo $? > ' + out('step' + id + '.done'))
    await until('neon to accept step ' + id, () => spawnSync('hc', ['send', '--json', '--', neon, runner], { env }).status === 0, 60000)
    await until('step ' + id + ' (' + args[0] + ')', () => fs.existsSync(out('step' + id + '.done')), 120000)
    const text = fs.readFileSync(out('step' + id + '.json'), 'utf8')
    return JSON.parse(text.trim().split('\n').pop())
  }
  const dispatch = (name, cmd, more = []) => orch(['dispatch', '--slug', 'live', '--lane', name, '--role', 'implement', '--family', 'qa', '--cmd', JSON.stringify(cmd), '--task', 'lane ' + name, '--no-notify', ...more])

  const term = {}
  for (const name of ['gate', 'ask', 'crash', 'quit', 'mute']) term[name] = (await dispatch(name, [lane[name]])).terminal
  for (const name of ['keepc', 'plainc']) {
    assert.equal((await orch(['worktree', 'create', '--slug', 'live', '--lane', name])).ok, true)
  }
  term.keepc = (await dispatch('keepc', [codex, '--no-daemon'], ['--keep'])).terminal
  term.plainc = (await dispatch('plainc', [codex, '--no-daemon'])).terminal

  // Wakes: gate and ask block with their kind and msg.
  const seen = new Map()
  for (let i = 0; i < 6 && !(seen.has('gate') && seen.has('ask')); i++) {
    const w = await orch(['wait', '--slug', 'live', '--timeout', '10'])
    assert.equal(w.ok, true, JSON.stringify(w))
    for (const x of w.woke) seen.set(x.lane, x)
  }
  assert.deepEqual([seen.get('gate')?.report.kind, seen.get('gate')?.next], ['permission', 'deny-or-surface'])
  assert.deepEqual([seen.get('ask')?.report.kind, seen.get('ask')?.report.msg, seen.get('ask')?.next], ['question', 'which file?', 'answer-or-surface'])

  // respond: a permission is never answered; a question is; a permission is denied and re-steered.
  assert.equal((await orch(['respond', '--slug', 'live', '--lane', 'gate', '--answer', 'yes'])).error.code, 'ANSWER_REFUSED')
  const surfaced = await orch(['respond', '--slug', 'live', '--lane', 'gate', '--surface'])
  assert.deepEqual([surfaced.kind, surfaced.msg, surfaced.next], ['permission', 'run rm -rf build?', 'ask-user'])
  assert.equal((await orch(['respond', '--slug', 'live', '--lane', 'ask', '--answer', 'src/x.rs only'])).ok, true)
  assert.equal(await until('the answer', () => fs.existsSync(out('ask-answer')) && fs.readFileSync(out('ask-answer'), 'utf8')), 'src/x.rs only')
  assert.equal((await orch(['respond', '--slug', 'live', '--lane', 'gate', '--deny', '--message', 'Stay in your owned paths.'])).ok, true)
  assert.equal(await until('the re-steer', () => fs.existsSync(out('gate-steer')) && fs.readFileSync(out('gate-steer'), 'utf8')), 'Stay in your owned paths.')

  // An error and an exit wake the parent with the right next step; a lane that never reports is flagged.
  fs.writeFileSync(cue('crash'), '')
  fs.writeFileSync(cue('quit'), '')
  const after = new Map()
  for (let i = 0; i < 6 && !(after.has('crash') && after.has('quit')); i++) {
    const w = await orch(['wait', '--slug', 'live', '--timeout', '10'])
    for (const x of [...w.woke, ...w.finished]) after.set(x.lane, x)
  }
  assert.deepEqual([after.get('crash')?.report?.msg, after.get('crash')?.next], ['model unavailable', 'read-then-decide'])
  assert.deepEqual([after.get('quit')?.exitCode, after.get('quit')?.next], [3, 'inspect-exit'])
  const silent = await orch(['status', '--slug', 'live'], 'HERDR_ORCH_SILENT_SECONDS=1')
  assert.ok(silent.attention.some(a => a.lane === 'mute' && a.next === 'inspect-silent'), JSON.stringify(silent.attention))
  const quiet = await orch(['wait', '--slug', 'live', '--timeout', '2'])
  assert.deepEqual([quiet.event, quiet.woke], ['timeout', []])

  // Reboot: every process of the test core dies at once, then the core starts again.
  const core = hcIn(env, ['server', 'status', '--json'])
  const pids = [core.pid, ...core.holders.map(h => h.pid)]
  for (const row of hcIn(env, ['ls', '--json']).terminals) pids.push(hcIn(env, ['get', row.address, '--json']).pid)
  fs.writeFileSync(out('pids'), pids.filter(Boolean).join(' '))
  for (const pid of pids.filter(Boolean)) { try { process.kill(pid, 'SIGKILL') } catch {} }
  hcIn(env, ['server', 'start', '--json'])

  const r = await orch(['resume', '--slug', 'live'])
  const next = Object.fromEntries(r.lanes.map(l => [l.lane, l.next]))
  assert.deepEqual([next.keepc, next.plainc, next.quit], ['relaunch-lost', 'relaunch-lost', 'inspect-exit'])
  assert.ok(r.lost.some(x => x.lane === 'keepc') && r.lost.some(x => x.lane === 'plainc'))
  const kept = r.lanes.find(l => l.lane === 'keepc')
  assert.deepEqual([kept.terminal, kept.keep], [term.keepc, true])

  const inPlace = await orch(['relaunch', '--slug', 'live', '--lane', 'keepc'])
  assert.deepEqual([inPlace.mode, inPlace.terminal, inPlace.argv.slice(-2)], ['in-place', term.keepc, ['resume', '--last']])
  await until('keepc to resume', () => fs.existsSync(out('resumed-' + term.keepc)))
  assert.equal((await orch(['relaunch', '--slug', 'live', '--lane', 'keepc'])).error.code, 'NOT_LOST')
  const again = await orch(['relaunch', '--slug', 'live', '--lane', 'plainc'])
  assert.deepEqual([again.mode, again.dispatchId], ['redispatch', 'd2'])
  await until('plainc d2 to resume', () => fs.existsSync(out('resumed-' + again.terminal)))
  assert.equal((await orch(['relaunch', '--slug', 'live', '--lane', 'plainc'])).error.code, 'NOT_LOST')

  // Leave the core's processes listed for the cleanup above.
  const now = hcIn(env, ['server', 'status', '--json'])
  const leftover = [now.pid, ...now.holders.map(h => h.pid)]
  for (const row of hcIn(env, ['ls', '--json']).terminals) leftover.push(hcIn(env, ['get', row.address, '--json']).pid)
  fs.writeFileSync(out('pids'), leftover.filter(Boolean).join(' '))
})
