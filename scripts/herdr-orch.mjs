#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const usage = [
  'preflight [--cwd DIR]',
  'worktree create --slug SLUG --lane LANE [--base REF] [--cwd DIR]',
  'worktree diff --slug SLUG --lane LANE [--owned PATHS] [--cwd DIR]',
  'worktree cleanup --slug SLUG [--lane LANE] [--cwd DIR]',
  'dispatch --slug SLUG --lane LANE --role ROLE --family FAMILY (--template NAME | --cmd JSON_ARGV) (--task TEXT | --brief-file FILE) [--name NAME] [--cwd DIR] [--worktree PATH] [--on MACHINE] [--no-notify]',
  'status --slug SLUG [--cwd DIR]',
  'inspect --terminal ADDRESS [--lines N]',
  'steer --terminal ADDRESS (--message TEXT | --message-file FILE) [--if working|idle] [--interrupt] [--force]',
  'validate-review --file FILE',
  'install-templates [--dest DIR] [--force]',
  'teardown --slug SLUG [--keep-worktrees] [--cwd DIR]',
]
const switches = new Set(['no-notify', 'interrupt', 'force', 'keep-worktrees'])
const identifier = /^[a-z0-9][a-z0-9_-]{0,31}$/
const hcBin = process.env.HERDR_ORCH_HC_BIN || 'hc'
const herdrBin = process.env.HERDR_ORCH_HERDR_BIN || 'herdr'

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, details })
}

function parse(args) {
  const command = args[0] === 'worktree' ? args.splice(0, 2).join(' ') : args.shift()
  const synopsis = usage.find(line => line.startsWith(command + ' '))
  if (!synopsis) fail('USAGE', 'Unknown command. Run with --help for usage.')
  const options = Object.create(null)
  const allowed = new Set(synopsis.match(/--[a-z-]+/g))
  while (args.length) {
    const flag = args.shift()
    const key = flag.slice(2)
    if (!allowed.has(flag) || key in options) fail('USAGE', 'Unexpected or repeated option ' + flag)
    if (switches.has(key)) options[key] = true
    else {
      if (!args.length || allowed.has(args[0])) fail('USAGE', 'Missing value for ' + flag)
      options[key] = args.shift()
    }
  }
  for (const key of ['slug', 'lane', 'role', 'family']) {
    if (!synopsis.includes('--' + key)) continue
    if (options[key] === undefined && synopsis.includes('[--' + key)) continue
    if (!identifier.test(options[key] ?? '')) fail('USAGE', 'Invalid or missing --' + key)
  }
  return { command, options }
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail('USAGE', 'Missing or empty ' + label)
  return value
}

function oneOf(options, first, second) {
  if ((first in options) === (second in options)) fail('USAGE', 'Supply exactly one of --' + first + ' and --' + second)
  return first in options ? first : second
}

function readInput(o, inline, file) {
  const key = oneOf(o, inline, file)
  const value = required(o[key], '--' + key)
  return key === inline ? value : required(fs.readFileSync(value, 'utf8'), '--' + file)
}

function run(bin, args, cwd, includeStderr = false) {
  const script = /\.[cm]?js$/i.test(bin)
  const result = spawnSync(script ? process.execPath : bin, script ? [bin, ...args] : args, {
    cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    fail('COMMAND_FAILED', path.basename(bin) + ' ' + args[0] + ' failed', {
      status: result.status, reason: result.error?.message ?? result.stderr.trim(),
    })
  }
  return includeStderr ? result.stdout + result.stderr : result.stdout
}

function parseJson(text, code, label) {
  try { return JSON.parse(text) } catch { fail(code, label + ' is not valid JSON') }
}

function hc(args) {
  return parseJson(run(hcBin, args), 'HC_RESPONSE', 'hc ' + args[0] + ' output')
}

function git(cwd, ...args) {
  return run('git', args, cwd)
}

function optional(fn) {
  try { return fn() } catch { return null }
}

function available(bin) {
  // npm launchers may be .cmd files. Discover them without starting an agent or a shell.
  const qualified = path.isAbsolute(bin) || bin.includes('/') || bin.includes('\\')
  const dirs = qualified ? [''] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const extensions = process.platform === 'win32' && !path.extname(bin)
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : ['']
  return dirs.some(dir => extensions.some(ext => {
    const target = path.resolve(dir.replace(/^"|"$/g, ''), bin + ext)
    return optional(() => {
      fs.accessSync(target, /\.[cm]?js$/i.test(bin) ? fs.constants.R_OK : fs.constants.X_OK)
      return fs.statSync(target).isFile()
    })
  }))
}

function preflight(o) {
  const cwd = path.resolve(o.cwd ?? '.')
  const cli = Object.fromEntries(Object.entries({ hc: hcBin, herdr: herdrBin, agy: 'agy', claude: 'claude', codex: 'codex', git: 'git' })
    .map(([name, bin]) => [name, available(bin)]))
  const server = cli.hc ? optional(() => hc(['server', 'status', '--json'])) : null
  const hcReachable = Boolean(server && server.running !== false)
  const parentTerminal = process.env.HC_TERMINAL_ID || null
  const coreEnv = parentTerminal || process.env.HC_TERMINAL_SOCKET || process.env.HC_SESSION
  const legacyEnv = process.env.HERDR_ENV === '1' || process.env.HERDR_PANE_ID || process.env.HERDR_WORKSPACE_ID
  const runtime = coreEnv ? 'hc' : legacyEnv ? 'herdr-legacy' : hcReachable ? 'hc' : 'none'
  const templates = hcReachable ? hc(['templates', '--json']) : []
  const gitStatus = optional(() => ({
    branch: optional(() => git(cwd, 'symbolic-ref', '--short', 'HEAD').trim()),
    headSha: optional(() => git(cwd, 'rev-parse', '--verify', 'HEAD').trim()),
    clean: git(cwd, 'status', '--porcelain', '--untracked-files=normal').length === 0,
  }))
  return { runtime, cli, hcReachable, parentTerminal, templates: templates.templates ?? templates, git: gitStatus }
}

// All scratch mutations go through this path guard, including state reads used
// to make deletion decisions. Never follow a redirected workspace directory.
function within(root, ...parts) {
  const target = path.resolve(root, ...parts)
  const rel = path.relative(root, target)
  if (!rel || rel.split(path.sep)[0] === '..' || path.isAbsolute(rel)) fail('UNSAFE_PATH', 'Outside workspace: ' + target)
  let current = root
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part)
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) fail('UNSAFE_PATH', 'Refusing symbolic link: ' + current)
  }
  return target
}

function repo(o) {
  const root = fs.realpathSync(git(path.resolve(o.cwd ?? '.'), 'rev-parse', '--show-toplevel').trimEnd())
  const scratch = (...parts) => within(root, '.herdr-orch', ...parts)
  return { root, scratch, stateFile: scratch('state', o.slug + '.json') }
}

function ignoreScratch(root) {
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trimEnd()
  const file = path.join(common, 'info', 'exclude')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (!old.split(/\r?\n/).some(line => line === '/.herdr-orch/' || line === '.herdr-orch/')) {
    fs.appendFileSync(file, (old && !old.endsWith('\n') ? '\n' : '') + '/.herdr-orch/\n')
  }
}

function readState(ctx, slug) {
  if (!fs.existsSync(ctx.stateFile)) return { slug, lanes: Object.create(null) }
  const state = parseJson(fs.readFileSync(ctx.stateFile, 'utf8'), 'INVALID_STATE', ctx.stateFile)
  if (state?.slug !== slug || !state.lanes || Array.isArray(state.lanes) || typeof state.lanes !== 'object') {
    fail('INVALID_STATE', 'Invalid lane state in ' + ctx.stateFile)
  }
  state.lanes = Object.assign(Object.create(null), state.lanes)
  return state
}

function save(ctx, state) {
  const tmp = ctx.scratch('state', state.slug + '.' + process.pid + '.tmp')
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' })
  try { fs.renameSync(tmp, ctx.stateFile) } finally { fs.rmSync(tmp, { force: true }) }
}

async function locked(ctx, slug, action) {
  fs.mkdirSync(ctx.scratch('state'), { recursive: true })
  const lock = ctx.scratch('state', slug + '.lock')
  const until = Date.now() + 120000
  for (;;) {
    try { fs.mkdirSync(lock); break } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (Date.now() >= until) fail('STATE_BUSY', 'Timed out waiting for ' + lock + '. Check for an interrupted helper before removing this lock.')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  try {
    ignoreScratch(ctx.root)
    return action(readState(ctx, slug))
  } finally { fs.rmdirSync(lock) }
}

function lanePaths(ctx, slug, lane) {
  return { branch: 'herdr-orch/' + slug + '/' + lane, worktreePath: ctx.scratch('worktrees', slug, lane) }
}

function createWorktree(ctx, o, state) {
  const { slug, lane } = o
  const { branch, worktreePath } = lanePaths(ctx, slug, lane)
  const baseSha = git(ctx.root, 'rev-parse', '--verify', '--end-of-options', (o.base ?? 'HEAD') + '^{commit}').trim()
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true })
  git(ctx.root, 'worktree', 'add', '-b', branch, '--', worktreePath, baseSha)
  state.lanes[lane] = { ...state.lanes[lane], branch, worktreePath, baseSha }
  save(ctx, state)
  return { slug, lane, branch, worktreePath, baseSha }
}

function ownedPattern(raw) {
  const pattern = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!pattern || pattern.startsWith('/') || pattern.split('/').includes('..')) fail('USAGE', 'Invalid owned path: ' + raw)
  if (!pattern.includes('*')) return file => file === pattern || file.startsWith(pattern + '/')
  const source = pattern.match(/\*\*\/|\*\*|\*|[^*]+/gs).map(token => {
    if (token === '**/') return '(?:.*/)?'
    if (token === '**') return '.*'
    if (token === '*') return '[^/]*'
    return token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
  const re = new RegExp('^' + source + '$', 's')
  return file => re.test(file)
}

function diffWorktree(ctx, o, state) {
  const { slug, lane } = o
  const { branch } = lanePaths(ctx, slug, lane)
  const baseSha = state.lanes[lane]?.baseSha
  if (!/^(?:[\da-f]{40}|[\da-f]{64})$/.test(baseSha ?? '')) fail('NO_WORKTREE', 'No recorded base for ' + branch)
  const range = baseSha + '..refs/heads/' + branch
  // Disable rename detection so moving an unowned file into an owned path is visible.
  const changedFiles = git(ctx.root, 'diff', '--name-only', '--no-renames', '-z', range, '--').split('\0').filter(Boolean)
  const stat = git(ctx.root, 'diff', '--stat', range, '--').trimEnd()
  const patterns = o.owned === undefined ? null : o.owned.split(',').map(ownedPattern)
  const violations = patterns ? changedFiles.filter(file => !patterns.some(matches => matches(file))) : []
  return { slug, lane, baseSha, branch, changedFiles, stat, ownedPathsCheck: { passed: !violations.length, violations } }
}

function inventory(ctx, slug, lane) {
  const parent = ctx.scratch('worktrees', slug)
  const prefix = 'herdr-orch/' + slug + '/'
  const branches = git(ctx.root, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/' + prefix)
    .split(/\r?\n/).filter(branch => branch.startsWith(prefix) && (!lane || branch === prefix + lane))
  const worktrees = []
  const registered = []
  for (const record of git(ctx.root, 'worktree', 'list', '--porcelain', '-z').split('\0\0').filter(Boolean)) {
    const fields = record.split('\0')
    const location = path.resolve(fields[0].slice('worktree '.length))
    registered.push(location)
    const name = fields.find(f => f.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)
    const leaf = path.basename(location)
    const inside = path.relative(parent, path.dirname(location)) === '' && (!lane || leaf === lane)
    if (!inside && !branches.includes(name)) continue
    if (!inside || !identifier.test(leaf) || name !== prefix + leaf) {
      fail('UNSAFE_WORKTREE', 'Worktree path and branch namespace disagree', { location, branch: name })
    }
    worktrees.push(ctx.scratch('worktrees', slug, leaf))
  }
  for (const target of worktrees) {
    const nested = registered.find(dir => {
      const rel = path.relative(target, dir)
      return rel && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..'
    })
    if (nested) fail('UNSAFE_WORKTREE', 'Another registered worktree is inside ' + target, { nested })
  }
  return { worktrees, branches }
}

function cleanWorktrees(ctx, o, state) {
  const { slug, lane } = o
  const { worktrees, branches } = inventory(ctx, slug, lane)
  for (const file of worktrees) git(ctx.root, 'worktree', 'remove', '--force', '--', file)
  for (const branch of branches) git(ctx.root, 'branch', '-D', '--', branch)
  // A normal global prune could unregister an unrelated, temporarily absent checkout.
  const prunable = run('git', ['worktree', 'prune', '--dry-run', '--verbose'], ctx.root, true)
  if (!prunable.trim()) git(ctx.root, 'worktree', 'prune', '--expire=never')
  const parent = ctx.scratch('worktrees', slug)
  if (fs.existsSync(parent) && !fs.readdirSync(parent).length) fs.rmdirSync(parent)
  for (const [key, record] of Object.entries(state.lanes)) {
    if (!lane || key === lane) {
      delete record.branch
      delete record.baseSha
      delete record.worktreePath
    }
  }
  return { slug, worktrees, branches }
}

function commandArgv(o) {
  const source = oneOf(o, 'template', 'cmd')
  if (source === 'template') {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(o.template)) fail('USAGE', 'Invalid template name')
    return [o.template]
  }
  const argv = parseJson(o.cmd, 'USAGE', '--cmd')
  if (!Array.isArray(argv) || !argv.length || !argv.every(arg => typeof arg === 'string') || !argv[0].trim() || argv[0].startsWith('-')) {
    fail('USAGE', '--cmd must be a JSON array containing a program and string arguments')
  }
  const program = argv[0].split(/[\\/]/).at(-1)
  const optionEnd = argv.indexOf('--')
  if (/^codex(?:\.(?:cmd|exe|bat|ps1))?$/i.test(program) && !argv.slice(1, optionEnd < 0 ? undefined : optionEnd).includes('--no-daemon')) {
    fail('CODEX_DAEMON', 'Codex must run with --no-daemon so its commands stay inside hc')
  }
  return argv
}

function defaultName(slug, lane, dispatchId) {
  const full = slug + '-' + lane + '-' + dispatchId
  if (full.length <= 32) return full
  // Keep the generation visible and distinguish names with the same long prefix.
  let hash = 2166136261
  for (const char of full) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  const suffix = '-' + (hash >>> 0).toString(36) + '-' + dispatchId
  return full.slice(0, 32 - suffix.length) + suffix
}

function address(value) {
  if (typeof value !== 'string' || !/^(?:[\w][\w.-]*\/)?[a-zA-Z0-9_][\w-]*$/.test(value)) fail('INVALID_TERMINAL', 'Expected a terminal address or name')
  return value
}

function receiptPaths(ctx, slug, lane, dispatchId) {
  const stem = lane + '-' + dispatchId
  return { reportPath: ctx.scratch('reports', slug, stem + '.md'), reviewPath: ctx.scratch('reviews', slug, stem + '.json') }
}

function prepareDispatch(ctx, o, state, argv, task) {
  const { slug, lane, role, family } = o
  const record = state.lanes[lane] ??= {}
  const history = record.dispatches ??= []
  const dispatchId = 'd' + (history.length + 1)
  const name = o.name ?? defaultName(slug, lane, dispatchId)
  if (!/^[a-z0-9_-]{1,32}$/.test(name)) fail('USAGE', 'Invalid hc terminal name')
  const cwd = o.on && o.worktree ? o.worktree : path.resolve(o.worktree ?? record.worktreePath ?? o.cwd ?? ctx.root)
  const { reportPath, reviewPath } = receiptPaths(ctx, slug, lane, dispatchId)
  for (const file of [reportPath, reviewPath]) fs.mkdirSync(path.dirname(file), { recursive: true })
  const parentId = process.env.HC_TERMINAL_ID || null
  let expandedTask = task
    .replaceAll('<dispatchId>', dispatchId)
    .replaceAll('<report_path>', reportPath)
    .replaceAll('<verdict_path>', reviewPath)
  if (parentId) expandedTask = expandedTask.replaceAll('<neon_terminal>', parentId)
  const reportTarget = parentId
    ? 'hc send ' + parentId + ' "[' + lane + '/' + dispatchId + '] DONE|BLOCKED: <summary>; report: ' + reportPath + '"'
    : 'hc get on your own HC_TERMINAL_ID to read its parent field, then hc send <parent-address>'
  const prompt = [
    'Assignment ' + slug + '/' + lane + '/' + dispatchId + ' (' + role + ', ' + family + ').',
    'Work strictly within the assigned scope and owned paths. Never spawn subagents.',
    'Write detailed evidence to ' + reportPath + '.',
    'If assigned a structured review, write the verdict to ' + reviewPath + '.',
    ...(o.on ? ['These artifact paths are on the orchestrator machine. Use the shared filesystem or hc file write on the parent machine.'] : []),
    'When finished or blocked, report back via ' + reportTarget + '. Include the assignment ID and artifact path.',
    '', expandedTask,
  ].join('\n')
  const nameArgs = name.startsWith('-') ? ['--name=' + name] : ['--name', name]
  const args = ['run', '--bg', '--json', ...nameArgs, '--cwd', cwd]
  if (o.on) args.push('--on', o.on)
  if (o['no-notify']) args.push('--no-notify')
  for (const [k,v] of Object.entries({ slug, lane, role, dispatch: dispatchId, family })) args.push('--label', 'ulw.' + k + '=' + v)
  const entry = { dispatchId, name, cwd, role, family, machine: o.on, launcherPid: process.pid, phase: 'launching', reportPath, reviewPath }
  history.push(entry)
  // Reserve before spawning. Even an ambiguous launch or process failure must
  // not reuse a generation already printed on a live terminal.
  save(ctx, state)
  return { args: [...args, ...argv, prompt], dispatchId }
}

async function dispatch(ctx, o) {
  const { slug, lane } = o
  const argv = commandArgv(o)
  const task = readInput(o, 'task', 'brief-file')
  const { args, dispatchId } = await locked(ctx, slug, state => prepareDispatch(ctx, o, state, argv, task))
  // Readiness can take a minute. Other lanes must be able to reserve and
  // launch while this agent boots. Fence completions by generation order.
  let result, terminal
  try {
    result = hc(args)
    terminal = address(result.address ?? result.terminal?.address ?? result.terminal)
  } catch (error) {
    await locked(ctx, slug, state => {
      state.lanes[lane].dispatches.find(d => d.dispatchId === dispatchId).phase = 'launch-unconfirmed'
      save(ctx, state)
    })
    throw error
  }
  const firstMessageSent = result.first_message?.sent ?? (o.template ? false : null)
  const firstMessageReason = result.first_message?.reason ?? (o.template
    ? (firstMessageSent ? null : 'No first_message receipt from hc') : 'Task supplied as a program argument')
  const { name, cwd, reportPath, reviewPath } = await locked(ctx, slug, state => {
    const record = state.lanes[lane]
    const history = record.dispatches
    const index = history.findIndex(item => item.dispatchId === dispatchId)
    const previous = history.findIndex(item => item.dispatchId === record.activeDispatchId)
    const entry = history[index]
    Object.assign(entry, { terminal, firstMessageSent, firstMessageReason, phase: 'superseded' })
    if (index > previous) {
      if (previous >= 0) history[previous].phase = 'superseded'
      entry.phase = 'active'
      record.activeDispatchId = dispatchId
    }
    save(ctx, state)
    return entry
  })
  const receipt = { slug, lane, dispatchId, terminal, name, cwd, firstMessageSent, firstMessageReason, reportPath, reviewPath }
  if (firstMessageSent === false) receipt.nextAction = 'Inspect hc read ' + terminal + ', resolve the startup/trust dialog with hc keys ' + terminal + ' if appropriate, then use hc send ' + terminal + ' with the assignment.'
  return receipt
}

function queryTerminals(slug) {
  const filter = slug ? ['--label', 'ulw.slug=' + slug] : []
  const list = hc(['ls', '--all', ...filter, '--json'])
  const rows = list.terminals ?? list
  if (!Array.isArray(rows)) fail('HC_RESPONSE', 'Expected a terminal list from hc ls')
  return { rows, machines: list.machines ?? [] }
}

function listTerminals(slug, verifyState) {
  const { rows, machines } = queryTerminals(slug)
  if (verifyState) {
    const known = new Set(Object.values(verifyState.lanes).flatMap(l => (l.dispatches ?? []).map(d => d.machine).filter(Boolean)))
    for (const name of known) {
      if (!machines.some(m => m.name === name && m.state === 'connected')) {
        fail('MACHINE_UNAVAILABLE', 'Cannot verify remote terminals until ' + name + ' reconnects')
      }
    }
  }
  // hc's compact CLI list omits labels even though the server filtered by them.
  return rows.map(t => t.labels ? t : hc(['get', address(t.address ?? t.terminal), '--json']))
    .filter(t => t.labels?.['ulw.slug'] === slug)
}

function status(ctx, o, state) {
  const terminals = listTerminals(o.slug).map(t => {
    const lane = t.labels['ulw.lane']
    const dispatchId = t.labels['ulw.dispatch']
    const record = state.lanes[lane]
    const terminal = address(t.address ?? t.terminal)
    const entry = record?.dispatches?.find(d => d.dispatchId === dispatchId && d.terminal === terminal)
    const active = Boolean(entry && record.activeDispatchId === dispatchId)
    const paths = entry ? receiptPaths(ctx, o.slug, lane, dispatchId) : {}
    return {
      terminal, name: t.name, lane, dispatchId, role: t.labels['ulw.role'], family: t.labels['ulw.family'],
      active, stale: !active, state: t.state, status: t.status, cwd: t.foreground?.cwd ?? t.cwd,
      ...paths, reportExists: Boolean(paths.reportPath && fs.existsSync(paths.reportPath)),
      reviewExists: Boolean(paths.reviewPath && fs.existsSync(paths.reviewPath)),
    }
  })
  const unlistedDispatches = []
  for (const [lane, record] of Object.entries(state.lanes)) {
    for (const d of record.dispatches ?? []) {
      if (!terminals.some(t => t.lane === lane && t.dispatchId === d.dispatchId)) {
        unlistedDispatches.push({ lane, dispatchId: d.dispatchId, terminal: d.terminal ?? null, phase: d.phase, machine: d.machine })
      }
    }
  }
  return { slug: o.slug, terminals, unlistedDispatches }
}

function inspect(o) {
  const terminal = address(o.terminal)
  const lines = Number(o.lines ?? 80)
  if (!/^\d+$/.test(o.lines ?? '80') || !Number.isSafeInteger(lines)) fail('USAGE', '--lines must be a nonnegative integer')
  return { terminal, meta: hc(['get', terminal, '--json']), screen: run(hcBin, ['read', terminal, '--lines', String(lines)]), lines }
}

function steer(o) {
  const terminal = address(o.terminal)
  const message = readInput(o, 'message', 'message-file')
  if ('if' in o && !['idle', 'working'].includes(o.if)) fail('USAGE', '--if must be working or idle')
  const meta = hc(['get', terminal, '--json'])
  if ((meta.status?.state ?? meta.status) === 'blocked' && !o.force) {
    fail('TERMINAL_BLOCKED', 'Read the blocked terminal before answering its dialog', {
      terminal, screen: run(hcBin, ['read', terminal, '--lines', '40']),
    })
  }
  const interrupt = o.interrupt ? hc(['interrupt', terminal, '--json']) : null
  const flags = ['--json']
  if (o.if) flags.push('--if', o.if)
  if (o.force) flags.push('--force')
  const sent = hc(['send', ...flags, '--', terminal, message])
  return { terminal, interrupt, sent }
}

function validateReview(o) {
  const file = required(o.file, '--file')
  const review = parseJson(fs.readFileSync(file, 'utf8'), 'INVALID_JSON', file)
  function check(condition, location) {
    if (!condition) fail('INVALID_REVIEW', 'Invalid review at ' + location)
  }
  function fields(obj, keys, location) {
    check(obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)), location)
  }
  fields(review, ['verdict', 'scenarios', 'blocking', 'nonBlocking', 'followUps'], 'root')
  check(['APPROVE', 'HOLD'].includes(review.verdict), 'verdict')
  for (const [section, keys] of Object.entries({
    scenarios: ['name', 'status', 'evidence'], blocking: ['location', 'repro', 'fixDirection'], nonBlocking: ['location', 'reason'],
  })) {
    check(Array.isArray(review[section]), section)
    for (const [i, row] of review[section].entries()) {
      const location = section + '[' + i + ']'
      fields(row, keys, location)
      for (const key of keys) check(typeof row[key] === 'string', location + '.' + key)
      if (section === 'scenarios') check(['PASS', 'FAIL', 'UNVERIFIED'].includes(row.status), location + '.status')
    }
  }
  check(Array.isArray(review.followUps) && review.followUps.every(item => typeof item === 'string'), 'followUps')
  if (review.verdict === 'APPROVE' && (review.blocking.length || review.scenarios.some(s => s.status !== 'PASS'))) {
    fail('INCONSISTENT_APPROVE', 'APPROVE requires zero blockers and every scenario PASS (no FAIL or UNVERIFIED)')
  }
  return { verdict: review.verdict, review }
}

function installTemplates(o) {
  const src = fs.realpathSync(new URL('../templates/', import.meta.url))
  const config = process.env.XDG_CONFIG_HOME || (process.platform === 'win32' && process.env.APPDATA) || path.join(os.homedir(), '.config')
  const dest = path.resolve(o.dest ?? path.join(config, 'herdr-core', 'templates'))
  const names = fs.readdirSync(src).filter(n => /^ulw-.*\.md$/.test(n)).sort()
  if (!names.length) fail('INVALID_TEMPLATE', 'No ulw templates found')
  for (const name of names) {
    const lines = fs.readFileSync(path.join(src, name), 'utf8').split(/\r?\n/)
    const end = lines.indexOf('---', 1)
    if (lines[0] !== '---' || end <= 1) fail('INVALID_TEMPLATE', 'Missing header in ' + name)
    const fields = new Map()
    for (const line of lines.slice(1, end)) {
      const match = /^(description|command|submit|stop|paste_gap_ms|ready):\s*(\S.*)$/.exec(line)
      if (!match || fields.has(match[1]) || /^['"|>]/.test(match[2]) || match[1] === 'ready') fail('INVALID_TEMPLATE', 'Invalid header in ' + name)
      fields.set(match[1], match[2])
    }
    const cmd = fields.get('command')
    if (!cmd || (/^codex\b/i.test(cmd) && !cmd.split(/\s+/).includes('--no-daemon'))) fail('INVALID_TEMPLATE', 'Invalid command in ' + name)
  }
  fs.mkdirSync(dest, { recursive: true })
  const installed = [], skipped = []
  for (const name of names) {
    const file = path.join(dest, name)
    if (fs.lstatSync(file, { throwIfNoEntry: false }) && !o.force) { skipped.push(name); continue }
    within(dest, name)
    fs.copyFileSync(path.join(src, name), file, o.force ? 0 : fs.constants.COPYFILE_EXCL)
    installed.push(name)
  }
  return { dest, installed, skipped }
}

function teardown(ctx, o, state) {
  const { slug } = o
  // Validate deletion targets before ending any workers. Evidence survives partial failures.
  const artifacts = [ctx.scratch('reports', slug), ctx.scratch('reviews', slug), ctx.scratch(slug + '.md')]
  const before = inventory(ctx, slug)
  const removedTerminals = []
  const targets = listTerminals(slug, state)
  const addresses = new Set(targets.map(t => address(t.address ?? t.terminal)))
  // Killing a parent can also kill its children. Refuse when another task
  // depends on a target; end task-owned children before their parents.
  if (addresses.size) {
    for (const row of queryTerminals().rows) {
      if (row.state === 'finished' || !addresses.has(row.parent) || addresses.has(row.address)) continue
      const child = hc(['get', address(row.address), '--json'])
      if (child.die_with_parent !== false) fail('FOREIGN_CHILD', 'A foreign terminal depends on this task', { terminal: row.address, parent: row.parent })
    }
  }
  const pending = new Map(targets.map(row => [address(row.address ?? row.terminal), row]))
  while (pending.size) {
    const parents = new Set([...pending.values()].map(row => row.parent))
    const row = [...pending.values()].find(item => !parents.has(item.address ?? item.terminal))
    if (!row) fail('HC_RESPONSE', 'Cycle in terminal parent relationships')
    const terminal = address(row.address ?? row.terminal)
    pending.delete(terminal)
    const meta = hc(['get', terminal, '--json'])
    if (meta.labels?.['ulw.slug'] !== slug) continue
    if (meta.state !== 'finished') hc(['kill', terminal, '--json'])
    hc(['rm', terminal, '--json'])
    removedTerminals.push(terminal)
  }
  const keep = Boolean(o['keep-worktrees'])
  const cleanup = keep ? { worktrees: [], branches: [] } : cleanWorktrees(ctx, o, state)
  const remaining = inventory(ctx, slug)
  const remainingTerminals = listTerminals(slug, state).map(t => t.address ?? t.terminal)
  if (remainingTerminals.length || (!keep && (remaining.worktrees.length || remaining.branches.length))) {
    fail('TEARDOWN_INCOMPLETE', 'Task resources remain', { remainingTerminals, ...remaining })
  }
  for (const file of artifacts) fs.rmSync(file, { recursive: true, force: true })
  fs.rmSync(ctx.stateFile, { force: true })
  return {
    slug, removedTerminals, removedWorktrees: cleanup.worktrees, removedBranches: cleanup.branches,
    remainingTerminals, remainingWorktrees: remaining.worktrees, keptWorktrees: keep ? before.worktrees : [],
  }
}

async function main(args) {
  const help = args.at(-1) === '--help' || args.at(-1) === '-h'
  if (help && args.length <= (args[0] === 'worktree' ? 3 : 2)) return { usage }
  const { command, options: o } = parse(args)
  if (command === 'preflight') return preflight(o)
  if (command === 'install-templates') return installTemplates(o)
  if (command === 'validate-review') return validateReview(o)
  if (command === 'inspect') return inspect(o)
  if (command === 'steer') return steer(o)
  const ctx = repo(o)
  if (command === 'status') return status(ctx, o, readState(ctx, o.slug))
  if (command === 'worktree diff') return diffWorktree(ctx, o, readState(ctx, o.slug))
  if (command === 'dispatch') return dispatch(ctx, o)
  return locked(ctx, o.slug, state => {
    if (command === 'worktree create') return createWorktree(ctx, o, state)
    for (const [lane, record] of Object.entries(state.lanes)) {
      if (o.lane && o.lane !== lane) continue
      for (const entry of record.dispatches ?? []) {
        if (entry.phase !== 'launching') continue
        try { process.kill(entry.launcherPid, 0) } catch (error) {
          if (error.code === 'ESRCH') continue
          throw error
        }
        fail('DISPATCH_BUSY', 'Launch still in progress for ' + lane + '/' + entry.dispatchId)
      }
    }
    if (command === 'teardown') return teardown(ctx, o, state)
    const receipt = cleanWorktrees(ctx, o, state)
    save(ctx, state)
    return receipt
  })
}

try {
  console.log(JSON.stringify({ ok: true, ...await main(process.argv.slice(2)) }))
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: { code: error.code ?? 'ERROR', message: error.message, details: error.details } }))
  process.exitCode = 1
}
