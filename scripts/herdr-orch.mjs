#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const usage = [
  'preflight [--cwd DIR]',
  'worktree create --slug SLUG --lane LANE [--base REF] [--cwd DIR]',
  'worktree diff --slug SLUG --lane LANE [--owned PATHS] [--cwd DIR]',
  'worktree cleanup --slug SLUG [--lane LANE] [--cwd DIR]',
  'dispatch --slug SLUG --lane LANE --role ROLE --family FAMILY (--template NAME | --cmd JSON_ARGV) (--task TEXT | --brief-file FILE) [--name NAME] [--cwd DIR] [--worktree PATH] [--on MACHINE] [--no-notify] [--keep]',
  'repair --slug SLUG --lane LANE (--message TEXT | --message-file FILE) [--terminal ADDRESS] [--if working|idle] [--interrupt] [--force] [--cwd DIR]',
  'status --slug SLUG [--cwd DIR]',
  'wait --slug SLUG [--timeout SECONDS] [--cwd DIR]',
  'relaunch --slug SLUG --lane LANE [--cmd JSON_ARGV] [--message TEXT] [--cwd DIR]',
  'respond --slug SLUG --lane LANE (--surface | --deny | --answer TEXT) [--message TEXT] [--cwd DIR]',
  'resume --slug SLUG [--cwd DIR]',
  'inspect --terminal ADDRESS [--lines N]',
  'steer --terminal ADDRESS (--message TEXT | --message-file FILE) [--if working|idle] [--interrupt] [--force]',
  'validate-review --file FILE [--require-scenario NAMES]',
  'install-templates [--dest DIR] [--force]',
  'install-hooks [--dest FILE] [--force]',
  'teardown --slug SLUG [--keep-worktrees] [--cwd DIR]',
]
const switches = new Set(['no-notify', 'keep', 'interrupt', 'force', 'keep-worktrees', 'surface', 'deny'])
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
  const cli = Object.fromEntries(Object.entries({ hc: hcBin, herdr: herdrBin, agy: 'agy', claude: 'claude', codex: 'codex', git: 'git', sh: 'sh' })
    .map(([name, bin]) => [name, available(bin)]))
  const server = cli.hc ? optional(() => hc(['server', 'status', '--json'])) : null
  const hcReachable = Boolean(server && server.running !== false)
  const parentTerminal = process.env.HC_TERMINAL_ID || null
  const insideHerdr = Boolean(parentTerminal)
  const coreEnv = parentTerminal || process.env.HC_TERMINAL_SOCKET || process.env.HC_SESSION
  const legacyEnv = process.env.HERDR_ENV === '1' || process.env.HERDR_PANE_ID || process.env.HERDR_WORKSPACE_ID
  const runtime = coreEnv ? 'hc' : legacyEnv ? 'herdr-legacy' : hcReachable ? 'hc-outside' : 'none'
  const templates = hcReachable ? hc(['templates', '--json']) : []
  const gitStatus = optional(() => ({
    branch: optional(() => git(cwd, 'symbolic-ref', '--short', 'HEAD').trim()),
    headSha: optional(() => git(cwd, 'rev-parse', '--verify', 'HEAD').trim()),
    clean: git(cwd, 'status', '--porcelain', '--untracked-files=normal').length === 0,
  }))
  return { runtime, insideHerdr, cli, hcReachable, parentTerminal, templates: templates.templates ?? templates, git: gitStatus }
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
  const repoId = crypto.createHash('sha256').update(root).digest('hex').slice(0, 12)
  const scratch = (...parts) => within(root, '.herdr-orch', ...parts)
  return { root, repoId, scratch, stateFile: scratch('state', o.slug + '.json') }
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

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

async function locked(ctx, slug, action) {
  fs.mkdirSync(ctx.scratch('state'), { recursive: true })
  const lock = ctx.scratch('state', slug + '.lock')
  const ownerFile = path.join(lock, 'owner.json')
  const until = Date.now() + 120000
  for (;;) {
    try {
      fs.mkdirSync(lock)
      fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, createdAt: Date.now() }) + '\n')
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const owner = optional(() => JSON.parse(fs.readFileSync(ownerFile, 'utf8')))
      const age = Date.now() - (owner?.createdAt ?? fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())
      if (owner && !pidAlive(owner.pid) && age > 2000) {
        fs.rmSync(lock, { recursive: true, force: true })
        continue
      }
      if (Date.now() >= until) fail('STATE_BUSY', 'Timed out waiting for ' + lock + '. Check for an interrupted helper before removing this lock.')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  try {
    ignoreScratch(ctx.root)
    return await action(readState(ctx, slug))
  } finally { fs.rmSync(lock, { recursive: true, force: true }) }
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
  const removedBranchTips = Object.create(null)
  for (const branch of branches) {
    removedBranchTips[branch] = optional(() => git(ctx.root, 'rev-parse', '--verify', 'refs/heads/' + branch).trim())
  }
  for (const file of worktrees) {
    git(ctx.root, 'worktree', 'remove', '--force', '--', file)
    if (fs.existsSync(file)) fail('WORKTREE_LOCKED', 'Worktree directory still exists after removal (check open handles): ' + file, { worktreePath: file })
  }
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
  return { slug, worktrees, branches, removedBranchTips }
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
  return {
    reportPath: ctx.scratch('reports', slug, stem + '.md'),
    reviewPath: ctx.scratch('reviews', slug, stem + '.json'),
    promptPath: ctx.scratch('briefs', slug, stem + '.prompt.md'),
  }
}

function expandBrief(text, { dispatchId, reportPath, reviewPath, parentId }) {
  let out = text
    .replaceAll('<dispatchId>', () => dispatchId)
    .replaceAll('<report_path>', () => reportPath)
    .replaceAll('<verdict_path>', () => reviewPath)
  if (parentId) out = out.replaceAll('<neon_terminal>', () => parentId)
  return out
}

function prepareDispatch(ctx, o, state, argv, task) {
  const { slug, lane, role, family } = o
  const record = state.lanes[lane] ??= {}
  const history = record.dispatches ??= []
  const dispatchId = 'd' + (history.length + 1)
  const name = o.name ?? defaultName(slug, lane, dispatchId)
  if (!/^[a-z0-9_-]{1,32}$/.test(name)) fail('USAGE', 'Invalid hc terminal name')
  const cwd = o.on
    ? (o.worktree ?? o.cwd ?? null)
    : path.resolve(o.worktree ?? record.worktreePath ?? o.cwd ?? ctx.root)
  const { reportPath, reviewPath, promptPath } = receiptPaths(ctx, slug, lane, dispatchId)
  for (const file of [reportPath, reviewPath, promptPath]) fs.mkdirSync(path.dirname(file), { recursive: true })
  const parentId = process.env.HC_TERMINAL_ID || null
  const expandedTask = expandBrief(task, { dispatchId, reportPath, reviewPath, parentId })
  const reportTarget = parentId
    ? 'hc send ' + parentId + ' "[' + lane + '/' + dispatchId + '] DONE|BLOCKED: <summary>; report: ' + reportPath + '"'
    : 'hc get on your own HC_TERMINAL_ID to read its parent field, then hc send <parent-address>'
  const prompt = [
    'Assignment ' + slug + '/' + lane + '/' + dispatchId + ' (' + role + ', ' + family + ').',
    'Work strictly within the assigned scope and owned paths. Never spawn subagents.',
    'Write detailed evidence to ' + reportPath + '.',
    'If assigned a structured review, write the verdict to ' + reviewPath + '.',
    ...(o.on ? ['These artifact paths are on the orchestrator machine. Use the shared filesystem or hc file write on the parent machine.'] : []),
    'End the report file with one line the orchestrator parses: ULW-RESULT: DONE|BLOCKED|FAILED <one-line summary>.',
    'When finished or blocked, report back via ' + reportTarget + '. Include the assignment ID and artifact path.',
    '', expandedTask,
  ].join('\n')
  fs.writeFileSync(promptPath, prompt + '\n')
  // On local launches, send a compact 1-line brief-file pointer over PTY instead of pasting multi-KB
  // text (avoids Windows ConPTY paste-buffer lag and dropped Enter keys). Remote --on lanes receive
  // the inline prompt since promptPath lives on the orchestrator machine.
  const launchMessage = o.on
    ? prompt
    : 'Assignment ' + slug + '/' + lane + '/' + dispatchId + ': read and execute your full instructions at ' + promptPath +
      (parentId ? '. Report back to ' + parentId + ' when done or blocked.' : '. Report back to your parent terminal when done or blocked.')
  const nameArgs = name.startsWith('-') ? ['--name=' + name] : ['--name', name]
  const args = ['run', '--bg', '--json', ...nameArgs]
  if (cwd) args.push('--cwd', cwd)
  if (o.on) args.push('--on', o.on)
  if (o['no-notify']) args.push('--no-notify')
  // A kept lane survives a core restart or reboot as a shell at the same address (hc never reruns its task).
  if (o.keep) args.push('--keep')
  // ulw.root lets other tools (a dashboard, a later session) find this run's state from the lane alone.
  for (const [k, v] of Object.entries({ slug, lane, role, dispatch: dispatchId, family, repo: ctx.repoId, root: ctx.root })) {
    args.push('--label', 'ulw.' + k + '=' + v)
  }
  const entry = { dispatchId, name, cwd, role, family, machine: o.on, keep: Boolean(o.keep), command: argv, launcherPid: process.pid, phase: 'launching', reportPath, reviewPath, promptPath, launchMessage }
  history.push(entry)
  // Reserve before spawning. Even an ambiguous launch or process failure must
  // not reuse a generation already printed on a live terminal.
  save(ctx, state)
  // A resume command must start bare (`codex resume --last <x>` reads <x> as a session name): its task is sent after launch.
  return { args: o[SEPARATE_TASK] ? [...args, ...argv] : [...args, ...argv, launchMessage], dispatchId, launchMessage, promptPath }
}

async function dispatch(ctx, o) {
  const { slug, lane } = o
  const argv = commandArgv(o)
  const task = readInput(o, 'task', 'brief-file')
  const { args, dispatchId, launchMessage, promptPath } = await locked(ctx, slug, state => prepareDispatch(ctx, o, state, argv, task))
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
  if (o[SEPARATE_TASK]) {
    const sent = optional(() => hc(['send', '--json', '--', terminal, launchMessage]))
    result.first_message = sent ? { sent: true, started: sent.started ?? null } : { sent: false, reason: 'resume note not delivered' }
  }
  const firstMessageSent = result.first_message?.sent ?? (o.template ? false : null)
  let firstMessageStarted = result.first_message?.started ?? (o.template ? null : null)
  const firstMessageReason = result.first_message?.reason ?? (o.template
    ? (firstMessageSent ? null : 'No first_message receipt from hc') : 'Task supplied as a program argument')
  let autoSubmittedDraft = false
  // Guard against Windows ConPTY paste-burst dropping Enter: if sent===true but started===false,
  // inspect live state/screen and press Enter ONCE if an unsubmitted draft sits in an idle prompt.
  if (firstMessageSent === true && firstMessageStarted === false) {
    const live = optional(() => hc(['get', terminal, '--json']))
    const liveState = live?.status?.state ?? live?.status
    if (live?.state === 'live' && liveState === 'idle' && (live?.turn ?? 0) === 0) {
      const screen = optional(() => run(hcBin, ['read', terminal, '--lines', '15'])) ?? ''
      if (screen.includes(promptPath) || screen.includes('[Pasted Content') || screen.includes(slug + '/' + lane + '/' + dispatchId)) {
        if (optional(() => hc(['keys', terminal, 'enter', '--json']))) {
          autoSubmittedDraft = true
          const after = optional(() => hc(['get', terminal, '--json']))
          const afterState = after?.status?.state ?? after?.status
          if (afterState === 'working' || (after?.turn ?? 0) > 0) firstMessageStarted = true
        }
      }
    }
  }
  const { name, cwd, reportPath, reviewPath } = await locked(ctx, slug, state => {
    const record = state.lanes[lane]
    const history = record.dispatches
    const index = history.findIndex(item => item.dispatchId === dispatchId)
    const previous = history.findIndex(item => item.dispatchId === record.activeDispatchId)
    const entry = history[index]
    Object.assign(entry, { terminal, firstMessageSent, firstMessageStarted, firstMessageReason, autoSubmittedDraft, phase: 'superseded' })
    if (index > previous) {
      if (previous >= 0) history[previous].phase = 'superseded'
      entry.phase = 'active'
      record.activeDispatchId = dispatchId
    }
    save(ctx, state)
    return entry
  })
  const receipt = {
    slug, lane, dispatchId, terminal, name, cwd, firstMessageSent, firstMessageStarted,
    firstMessageReason, autoSubmittedDraft, reportPath, reviewPath, promptPath, launchMessage,
  }
  if (firstMessageSent === false) {
    receipt.nextAction = 'Inspect hc read ' + terminal + ', resolve the startup/trust dialog with hc keys ' + terminal + ' down enter if appropriate, then send the compact launch pointer via hc send ' + terminal + ' ' + JSON.stringify(launchMessage) + ' (full brief is saved at ' + promptPath + ').'
  } else if (firstMessageSent === true && firstMessageStarted === false) {
    receipt.nextAction = 'First message was pasted but the turn did not start. Inspect hc read ' + terminal + ' --lines 20: if text is sitting unsubmitted in the input box, run hc keys ' + terminal + ' enter (do NOT resend the whole prompt).'
  }
  return receipt
}

// How each agent family picks its last session back up in the same folder. A template lane resumes with
// the template's own command (models and flags kept) plus these arguments.
const SEPARATE_TASK = Symbol('separate task')
const RESUME_ARGS = { codex: ['resume', '--last'], claude: ['--continue'], agy: ['--continue'] }
function resumeArgv(command) {
  let base = Array.isArray(command) && command.length ? command : null
  if (!base) fail('NO_RESUME', 'This dispatch predates recorded commands; pass --cmd with the agent\'s resume command')
  if (base.length === 1 && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(base[0])) {
    const listed = hc(['templates', '--json'])
    const template = (listed.templates ?? listed).find(x => x.name === base[0])
    if (template?.command) base = template.command.trim().split(/\s+/)
  }
  const program = path.basename(base[0]).replace(/\.(?:cmd|exe|bat|ps1)$/i, '').toLowerCase()
  if (!RESUME_ARGS[program]) fail('NO_RESUME', 'No known resume command for ' + base[0] + '; pass --cmd with the agent\'s resume command')
  return [...base, ...RESUME_ARGS[program]]
}

const shellWord = arg => /^[\w@%+=:,./-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'"

// Bring back a lane the core lost (status next: relaunch-lost). A kept lane is a shell at its old address:
// start the resume command there. Otherwise start a new fenced generation in the same worktree.
async function relaunch(ctx, o) {
  const { slug, lane } = o
  const state = readState(ctx, slug)
  const record = state.lanes[lane]
  const entry = record?.dispatches?.find(d => d.dispatchId === record.activeDispatchId)
  if (!entry) fail('NO_LANE', 'No active dispatch for lane ' + lane)
  const row = status(ctx, o, state).terminals.find(t => t.lane === lane && t.active)
  if (row && row.next !== 'relaunch-lost') fail('NOT_LOST', 'Lane ' + lane + ' is not lost (next: ' + row.next + '); steer or repair it instead', { next: row.next })
  const argv = o.cmd ? commandArgv({ cmd: o.cmd }) : resumeArgv(entry.command)
  const { promptPath, reportPath } = receiptPaths(ctx, slug, lane, entry.dispatchId)
  const note = o.message ?? ('Resuming ' + slug + '/' + lane + ' after its session was lost (core restart or reboot). Re-read ' + promptPath +
    ', check ' + reportPath + ' and the worktree for what is already done, then continue.')
  if (row?.keep && row.state === 'live') {
    hc(['send', '--json', '--', row.terminal, argv.map(shellWord).join(' ')])
    const sent = optional(() => hc(['send', '--json', '--', row.terminal, note]))
    await locked(ctx, slug, s => {
      const e = s.lanes[lane].dispatches.find(d => d.dispatchId === entry.dispatchId)
      ;(e.relaunches ??= []).push({ mode: 'in-place', argv, at: new Date().toISOString() })
      save(ctx, s)
    })
    return { slug, lane, mode: 'in-place', terminal: row.terminal, dispatchId: entry.dispatchId, argv, noteSent: Boolean(sent),
      ...(sent ? {} : { nextAction: 'The resume note was not delivered: hc read ' + row.terminal + ', then hc send it once the agent is ready.' }) }
  }
  const receipt = await dispatch(ctx, {
    slug, lane, role: entry.role, family: entry.family, cmd: JSON.stringify(argv), task: note,
    keep: Boolean(entry.keep), worktree: entry.cwd ?? undefined, on: entry.machine ?? undefined, [SEPARATE_TASK]: true,
  })
  return { mode: 'redispatch', ...receipt, argv }
}

// SKILL.md's blocked safety as one command, for the lane the core says is blocked. surface hands the dialog
// to the user untouched; deny escapes it and re-steers (never for auth: only the user signs in); answer
// types an answer and is only for a question, never a permission or a login.
function respond(ctx, o) {
  const modes = ['surface', 'deny', 'answer'].filter(m => m in o)
  if (modes.length !== 1) fail('USAGE', 'Supply exactly one of --surface, --deny and --answer')
  const mode = modes[0]
  const row = status(ctx, o, readState(ctx, o.slug)).terminals.find(t => t.lane === o.lane && t.active)
  if (!row || row.state !== 'live') fail('NOT_LIVE', 'No live active terminal for lane ' + o.lane)
  if (row.report?.state !== 'blocked') fail('NOT_BLOCKED', 'Lane ' + o.lane + ' is not blocked (' + (row.report?.state ?? 'no report') + ')', { next: row.next })
  const { kind, msg, title } = row.report
  const base = { slug: o.slug, lane: o.lane, terminal: row.terminal, kind, msg, title, mode }
  if (mode === 'surface') return { ...base, screen: run(hcBin, ['read', row.terminal, '--lines', '40']), next: 'ask-user' }
  if (mode === 'answer') {
    if (kind !== 'question') fail('ANSWER_REFUSED', 'Only a question is answered for the user; a ' + (kind ?? 'unlabeled') + ' block is denied or surfaced', { kind, msg })
    return { ...base, sent: hc(['send', '--json', '--force', '--', row.terminal, required(o.answer, '--answer')]) }
  }
  if (kind === 'auth') fail('ASK_USER', 'A login is the user\'s: surface it instead', { kind, msg })
  const keys = hc(['keys', row.terminal, 'esc', '--json'])
  const steered = o.message ? hc(['send', '--json', '--', row.terminal, o.message]) : null
  return { ...base, keys, steered, next: steered ? 'keep-waiting' : 'steer' }
}

// Where a run stands, in one call, for an orchestrator coming back after a restart, a reboot or a compaction:
// the ledger, every lane's next step (including lanes whose terminal is gone), git and the run's worktrees.
function resumeView(ctx, o) {
  const state = readState(ctx, o.slug)
  const snapshot = status(ctx, o, state)
  const ledgerPath = ctx.scratch(o.slug + '.md')
  const ledgerTail = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8').split(/\r?\n/).slice(-40).join('\n') : null
  const lanes = Object.entries(state.lanes).flatMap(([lane, record]) => {
    const entry = record.dispatches?.find(d => d.dispatchId === record.activeDispatchId)
    if (!entry) return []
    const row = snapshot.terminals.find(t => t.lane === lane && t.active)
    if (row) return [{ lane, dispatchId: row.dispatchId, terminal: row.terminal, state: row.state, keep: row.keep, report: row.report, result: row.result, next: row.next }]
    // Its terminal is gone (removed, or never listed again): trust the lane's own verdict if it left one.
    const result = resultOf(receiptPaths(ctx, o.slug, lane, entry.dispatchId).reportPath)
    const next = result ? (result.verdict === 'DONE' ? 'verify-result' : 'read-then-decide') : 'relaunch-lost'
    return [{ lane, dispatchId: entry.dispatchId, terminal: entry.terminal ?? null, state: 'gone', keep: Boolean(entry.keep), report: null, result, next }]
  })
  const head = optional(() => git(ctx.root, 'rev-parse', '--short', 'HEAD').trim())
  return {
    slug: o.slug, root: ctx.root, ledgerPath: ledgerTail == null ? null : ledgerPath, ledgerTail,
    git: { branch: optional(() => git(ctx.root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()), head, dirty: optional(() => git(ctx.root, 'status', '--porcelain').trim().length > 0) },
    worktrees: optional(() => inventory(ctx, o.slug).worktrees) ?? [],
    lanes, attention: snapshot.attention, counts: snapshot.counts,
    lost: lanes.filter(l => l.next === 'relaunch-lost').map(l => l.lane),
    nextActions: lanes.filter(l => !['keep-waiting', 'stale'].includes(l.next)).map(l => l.lane + ': ' + l.next),
  }
}

function runInterruptAndSend(terminal, message, { ifStatus, interrupt, force }) {
  const meta = hc(['get', terminal, '--json'])
  if (meta.state === 'finished') fail('TERMINAL_FINISHED', 'Terminal has already exited: ' + terminal, { terminal })
  if ((meta.status?.state ?? meta.status) === 'blocked' && !force) {
    fail('TERMINAL_BLOCKED', 'Read the blocked terminal before answering its dialog', {
      terminal, screen: run(hcBin, ['read', terminal, '--lines', '40']),
    })
  }
  let interruptResult = null
  if (interrupt) {
    interruptResult = hc(['interrupt', terminal, '--json'])
    if (interruptResult?.outcome !== 'stopped') {
      fail('INTERRUPT_FAILED', 'Interrupt did not confirm stopped (' + String(interruptResult?.outcome ?? 'missing') + '); inspect before sending', {
        terminal, interrupt: interruptResult,
      })
    }
  }
  const effectiveIf = ifStatus ?? (interrupt ? 'idle' : undefined)
  const flags = ['--json']
  if (effectiveIf) flags.push('--if', effectiveIf)
  if (force) flags.push('--force')
  const sent = hc(['send', ...flags, '--', terminal, message])
  return { meta, interrupt: interruptResult, sent }
}

async function repair(ctx, o) {
  const { slug, lane } = o
  if ('if' in o && !['idle', 'working'].includes(o.if)) fail('USAGE', '--if must be working or idle')
  const rawMessage = readInput(o, 'message', 'message-file')
  return locked(ctx, slug, state => {
    const record = state.lanes[lane]
    if (!record || !(record.dispatches ?? []).length) fail('NO_LANE', 'No existing dispatches for lane ' + slug + '/' + lane)
    const active = record.dispatches.find(d => d.dispatchId === record.activeDispatchId) ?? record.dispatches.at(-1)
    const terminal = address(o.terminal ?? active.terminal)
    const laneTerminals = new Set(record.dispatches.map(d => d.terminal).filter(Boolean))
    if (!laneTerminals.has(terminal)) {
      fail('FOREIGN_TERMINAL', 'Terminal does not belong to lane ' + slug + '/' + lane + ': ' + terminal, { terminal, activeTerminal: active.terminal })
    }
    const meta = hc(['get', terminal, '--json'])
    const labels = meta.labels ?? {}
    if (labels['ulw.slug'] !== slug || labels['ulw.lane'] !== lane || (labels['ulw.repo'] && labels['ulw.repo'] !== ctx.repoId)) {
      fail('FOREIGN_TERMINAL', 'Terminal live labels do not match ' + slug + '/' + lane + ' in this repo: ' + terminal, { terminal, labels })
    }
    if (meta.state === 'finished') fail('TERMINAL_FINISHED', 'Terminal has exited; relaunch via dispatch instead: ' + terminal, { terminal })
    if ((meta.status?.state ?? meta.status) === 'blocked' && !o.force) {
      fail('TERMINAL_BLOCKED', 'Read the blocked terminal before answering its dialog', {
        terminal, screen: run(hcBin, ['read', terminal, '--lines', '40']),
      })
    }
    const history = record.dispatches
    const dispatchId = 'd' + (history.length + 1)
    const { reportPath, reviewPath, promptPath } = receiptPaths(ctx, slug, lane, dispatchId)
    for (const file of [reportPath, reviewPath, promptPath]) fs.mkdirSync(path.dirname(file), { recursive: true })
    const parentId = process.env.HC_TERMINAL_ID || null
    const expanded = expandBrief(rawMessage, { dispatchId, reportPath, reviewPath, parentId })
    const reportTarget = parentId
      ? 'hc send ' + parentId + ' "[' + lane + '/' + dispatchId + '] DONE|BLOCKED: <summary>; report: ' + reportPath + '"'
      : 'hc get on your own HC_TERMINAL_ID to read its parent field, then hc send <parent-address>'
    const fullMessage = [
      'Repair assignment ' + slug + '/' + lane + '/' + dispatchId + ' (replaces ' + (record.activeDispatchId ?? 'prior') + ').',
      'Write updated evidence to ' + reportPath + '. Report back via ' + reportTarget + '.',
      '', expanded,
    ].join('\n')
    fs.writeFileSync(promptPath, fullMessage + '\n')
    const repairWireMessage = (!active.machine && fullMessage.length > 500)
      ? 'Repair assignment ' + slug + '/' + lane + '/' + dispatchId + ': read and execute your updated instructions at ' + promptPath +
        (parentId ? '. Report back to ' + parentId + ' when done or blocked.' : '. Report back to your parent terminal when done or blocked.')
      : fullMessage
    const prevActive = record.activeDispatchId
    let interrupt = null
    if (o.interrupt) {
      interrupt = hc(['interrupt', terminal, '--json'])
      if (interrupt?.outcome !== 'stopped') {
        fail('INTERRUPT_FAILED', 'Interrupt did not confirm stopped (' + String(interrupt?.outcome ?? 'missing') + '); state unchanged', {
          terminal, interrupt,
        })
      }
    }
    const entry = {
      dispatchId, name: active.name, cwd: active.cwd, role: active.role, family: active.family,
      machine: active.machine, terminal, launcherPid: process.pid, phase: 'sending',
      repairedFrom: prevActive, reportPath, reviewPath, promptPath,
    }
    history.push(entry)
    // Reserve the generation without invalidating the active dispatch until delivery succeeds.
    save(ctx, state)
    const effectiveIf = o.if ?? (o.interrupt ? 'idle' : undefined)
    const flags = ['--json']
    if (effectiveIf) flags.push('--if', effectiveIf)
    if (o.force) flags.push('--force')
    let sent
    try {
      sent = hc(['send', ...flags, '--', terminal, repairWireMessage])
    } catch (error) {
      entry.phase = 'send-failed'
      save(ctx, state)
      throw error
    }
    const priorEntry = history.find(d => d.dispatchId === prevActive)
    if (priorEntry) priorEntry.phase = 'superseded'
    entry.phase = 'active'
    record.activeDispatchId = dispatchId
    save(ctx, state)
    hc(['label', terminal, 'ulw.dispatch=' + dispatchId, '--json'])
    return { slug, lane, dispatchId, previousDispatchId: prevActive, terminal, reportPath, reviewPath, promptPath, interrupt, sent }
  })
}

function queryTerminals(slug) {
  const filter = slug ? ['--label', 'ulw.slug=' + slug] : []
  const list = hc(['ls', '--all', ...filter, '--json'])
  const rows = list.terminals ?? list
  if (!Array.isArray(rows)) fail('HC_RESPONSE', 'Expected a terminal list from hc ls')
  return { rows, machines: list.machines ?? [] }
}

function listTerminals(ctx, slug, state, verifyMachines = false) {
  const { rows, machines } = queryTerminals(slug)
  if (verifyMachines && state) {
    const known = new Set(Object.values(state.lanes).flatMap(l => (l.dispatches ?? []).map(d => d.machine).filter(Boolean)))
    for (const name of known) {
      if (!machines.some(m => m.name === name && m.state === 'connected')) {
        fail('MACHINE_UNAVAILABLE', 'Cannot verify remote terminals until ' + name + ' reconnects')
      }
    }
  }
  const recordedAddresses = new Set(
    Object.values(state?.lanes ?? {}).flatMap(l => (l.dispatches ?? []).map(d => d.terminal).filter(Boolean))
  )
  // hc's compact CLI list omits labels even though the server filtered by them.
  // Also scope strictly to this repository (ulw.repo === ctx.repoId or recorded in this repo's state).
  return rows.map(t => t.labels ? t : hc(['get', address(t.address ?? t.terminal), '--json']))
    .filter(t => {
      if (t.labels?.['ulw.slug'] !== slug) return false
      const addr = address(t.address ?? t.terminal)
      const labelRepo = t.labels?.['ulw.repo']
      if (labelRepo) return labelRepo === ctx.repoId
      return recordedAddresses.has(addr)
    })
}

// A lane's OSC 7501 record as hc keeps it: `hc get` has the whole report, `hc ls` rows only the word.
// Plain programs report nothing (null). The words are the agent's own; never fill them from screen text.
function osc7501(status) {
  if (!status) return null
  if (typeof status === 'string') return { state: status, kind: null, msg: null, title: null, progress: null, app: null }
  const { state = null, kind = null, msg = null, title = null, progress = null, app = null } = status
  return { state, kind, msg, title, progress, app }
}

// What a lane's report asks of the orchestrator, after SKILL.md's blocked safety: a question within your
// rulings authority you answer; a permission is never approved for the user (deny and re-steer, or surface
// it); auth needs the user. Errors and unlabeled blocks are read before anything is sent.
const ATTENTION = { blocked: { auth: 'ask-user', permission: 'deny-or-surface', question: 'answer-or-surface' }, error: 'read-then-decide' }
// A live lane that has never reported an OSC 7501 status for this long is likely stuck before its first
// turn (a dialog, a login, a wrong command): look at it rather than wait on it.
const SILENT_SECONDS = Number(process.env.HERDR_ORCH_SILENT_SECONDS ?? 120)

// The lane's own verdict, from the last `ULW-RESULT:` line of its report file (the brief asks for one).
const RESULT_LINE = /^ULW-RESULT:\s*(DONE|BLOCKED|FAILED)\b[\s:—-]*(.*)$/gm
function resultOf(reportPath) {
  if (!reportPath || !fs.existsSync(reportPath)) return null
  const text = fs.readFileSync(reportPath, 'utf8')
  const last = [...text.slice(-65536).matchAll(RESULT_LINE)].at(-1)
  return last ? { verdict: last[1], summary: last[2].trim() || null } : null
}

function attentionOf(t) {
  if (!t.active || t.state !== 'live') return null
  if (!t.report && !t.recovered && t.silentForSeconds != null && t.silentForSeconds >= SILENT_SECONDS) return 'inspect-silent'
  const r = t.report
  if (r?.state === 'blocked') return ATTENTION.blocked[r.kind] ?? 'read-then-decide'
  if (r?.state === 'error') return ATTENTION.error
  return null
}

// A lane the core lost rather than one that ended: a core restart or reboot stops every program
// (`stopped_by_restart`, no exit code), and a death by signal is loss too. An explicit kill is not.
function lost(t) {
  // A death by signal ends with no exit code (hc says reason exited, signal 9); only an explicit kill is final.
  if (t.state === 'finished') return t.reason === 'stopped_by_restart' || (t.exitCode == null && t.reason !== 'killed')
  return t.recovered
}

// A kept lane comes back from a loss as the user's login shell at the same address: hc rewrites its argv to that
// shell and, once the shell is up, clears `reason`. Its agent is gone until someone resumes it there.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'nu', 'pwsh', 'powershell', 'cmd'])
function recovered(t, entry) {
  if (!t.keep || t.state !== 'live' || osc7501(t.status)) return false
  if (t.reason === 'stopped_by_restart') return true
  const argv = t.argv ?? []
  const shell = SHELLS.has(path.basename(String(argv[0] ?? '')).replace(/\.exe$/i, '').toLowerCase())
  return shell && JSON.stringify(argv) !== JSON.stringify(entry?.command ?? null)
}

// The orchestrator's next step for any lane: attention first, then what its state leaves to do.
function nextOf(t) {
  if (!t.active) return 'stale'
  if (lost(t)) return 'relaunch-lost'
  // A lane that wrote its verdict: DONE still needs verifying, anything else needs a decision.
  const byResult = t.result && (t.result.verdict === 'DONE' ? 'verify-result' : 'read-then-decide')
  if (t.state === 'finished') return byResult || 'inspect-exit'
  const urgent = attentionOf(t)
  if (urgent) return urgent
  if (t.report?.state === 'working' || !t.report) return 'keep-waiting'
  if (t.report.state === 'done' || t.report.state === 'idle') return byResult || 'read-report'
  return 'read-then-decide'
}

function status(ctx, o, state) {
  const terminals = listTerminals(ctx, o.slug, state).map(t => {
    const lane = t.labels['ulw.lane']
    const dispatchId = t.labels['ulw.dispatch']
    const record = state.lanes[lane]
    const terminal = address(t.address ?? t.terminal)
    const entry = record?.dispatches?.find(d => d.dispatchId === dispatchId && d.terminal === terminal)
    const active = Boolean(entry && record.activeDispatchId === dispatchId)
    const paths = entry ? receiptPaths(ctx, o.slug, lane, dispatchId) : {}
    return {
      terminal, name: t.name, lane, dispatchId, role: t.labels['ulw.role'], family: t.labels['ulw.family'],
      active, stale: !active, parent: t.parent ?? null, machine: terminal.includes('/') ? terminal.split('/')[0] : null, state: t.state, reason: t.reason ?? null, exitCode: t.exit_code ?? null, signal: t.signal ?? null,
      keep: Boolean(t.keep), recovered: recovered(t, entry), status: t.status, report: osc7501(t.status), cwd: t.foreground?.cwd ?? t.cwd,
      silentForSeconds: t.state === 'live' && !osc7501(t.status) && t.created_ms ? Math.max(0, Math.floor((Date.now() - t.created_ms) / 1000)) : null,
      ...paths, reportExists: Boolean(paths.reportPath && fs.existsSync(paths.reportPath)), result: resultOf(paths.reportPath),
      reviewExists: Boolean(paths.reviewPath && fs.existsSync(paths.reviewPath)),
    }
  }).map(t => ({ ...t, next: nextOf(t) }))
  const unlistedDispatches = []
  for (const [lane, record] of Object.entries(state.lanes)) {
    for (const d of record.dispatches ?? []) {
      if (!terminals.some(t => t.lane === lane && t.dispatchId === d.dispatchId)) {
        unlistedDispatches.push({ lane, dispatchId: d.dispatchId, terminal: d.terminal ?? null, phase: d.phase, machine: d.machine })
      }
    }
  }
  const attention = terminals.flatMap(t => {
    const next = attentionOf(t)
    return next ? [{ terminal: t.terminal, lane: t.lane, dispatchId: t.dispatchId, state: t.report?.state ?? null, kind: t.report?.kind ?? null, msg: t.report?.msg ?? null, silentForSeconds: t.silentForSeconds, next }] : []
  })
  const counts = {}
  for (const t of terminals) if (t.active && t.state === 'live') counts[t.report?.state ?? 'unreported'] = (counts[t.report?.state ?? 'unreported'] ?? 0) + 1
  return { slug: o.slug, terminals, attention, counts, unlistedDispatches }
}

// One wake of the run loop: exactly one `hc wait --children any` (the zero-poll rule), then the lanes'
// own OSC 7501 records. hc names the children that stopped but not why, and an exited child may not be
// named at all, so the snapshot taken after the wake is what says which lane needs what.
function waitLanes(ctx, o) {
  if (o.timeout !== undefined && (!/^\d+$/.test(o.timeout) || Number(o.timeout) < 1)) fail('USAGE', '--timeout must be a positive number of seconds')
  const raw = hc(['wait', '--children', 'any', '--json', ...(o.timeout ? ['--timeout', o.timeout] : [])])
  // On a timeout (or a message to the parent) hc lists every child that isn't working, news or not: only
  // a real wake names the lanes that just stopped. Known blocks stay visible through `attention`.
  const stopped = []
  const walk = rows => { for (const c of rows ?? []) { if (c.ended) stopped.push(address(c.terminal)); walk(c.children) } }
  if (raw.reason !== 'timeout' && raw.reason !== 'message') walk(raw.children)
  const snapshot = status(ctx, o, readState(ctx, o.slug))
  const woke = snapshot.terminals.filter(t => stopped.includes(t.terminal))
  const event = raw.reason === 'timeout' ? 'timeout' : raw.reason === 'message' ? 'message' : stopped.length ? 'lane' : 'idle'
  return {
    slug: o.slug, event, woke,
    // Helpers outside this slug (checks, servers) that stopped: not lanes, but the wake was theirs.
    otherChildren: stopped.filter(a => !woke.some(t => t.terminal === a)),
    attention: snapshot.attention, counts: snapshot.counts,
    finished: snapshot.terminals.filter(t => t.active && t.state === 'finished').map(t => ({ terminal: t.terminal, lane: t.lane, dispatchId: t.dispatchId, reason: t.reason, exitCode: t.exitCode, next: t.next })),
    // Lanes the core lost (a restart or reboot), finished or back as a kept shell: resume or redispatch them.
    lost: snapshot.terminals.filter(t => t.next === 'relaunch-lost').map(t => ({ terminal: t.terminal, lane: t.lane, dispatchId: t.dispatchId, state: t.state, keep: t.keep, reason: t.reason })),
  }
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
  const { interrupt, sent } = runInterruptAndSend(terminal, message, {
    ifStatus: o.if, interrupt: Boolean(o.interrupt), force: Boolean(o.force),
  })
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
      if (section === 'scenarios') {
        check(['PASS', 'FAIL', 'UNVERIFIED'].includes(row.status), location + '.status')
        check(row.name.trim().length > 0, location + '.name')
        check(row.evidence.trim().length > 0, location + '.evidence')
      }
    }
  }
  check(Array.isArray(review.followUps) && review.followUps.every(item => typeof item === 'string'), 'followUps')
  const requiredScenarios = o['require-scenario']
    ? o['require-scenario'].split(',').map(s => s.trim()).filter(Boolean)
    : []
  for (const name of requiredScenarios) {
    if (!review.scenarios.some(s => s.name === name)) {
      fail('MISSING_SCENARIO', 'Required acceptance scenario missing from review: ' + name, { missingScenario: name })
    }
  }
  if (review.verdict === 'APPROVE' && (!review.scenarios.length || review.blocking.length || review.scenarios.some(s => s.status !== 'PASS'))) {
    fail('INCONSISTENT_APPROVE', 'APPROVE requires at least one scenario, zero blockers, and every scenario PASS (no FAIL or UNVERIFIED)')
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

function installHooks(o) {
  const hookScript = fs.realpathSync(new URL('./ulw-stop-hook.mjs', import.meta.url))
  const dest = path.resolve(o.dest ?? path.join(os.homedir(), '.gemini', 'config', 'hooks.json'))
  const key = 'herdr-neon-ulw-continuation'
  const command = 'node "' + hookScript.replaceAll('\\', '/') + '"'
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  let existing = {}
  if (fs.existsSync(dest)) {
    const parsed = parseJson(fs.readFileSync(dest, 'utf8'), 'INVALID_JSON', dest)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('INVALID_HOOKS', 'Existing hooks file must be a JSON object: ' + dest)
    }
    existing = parsed
  }
  if (Object.hasOwn(existing, key) && !o.force) {
    return { dest, hookName: key, installed: false, skipped: true, command }
  }
  existing[key] = {
    enabled: true,
    Stop: [{ type: 'command', command, timeout: 10 }],
  }
  const tmp = dest + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(existing, null, 2) + '\n', { flag: 'wx' })
  try { fs.renameSync(tmp, dest) } finally { fs.rmSync(tmp, { force: true }) }
  return { dest, hookName: key, installed: true, skipped: false, command }
}

function teardown(ctx, o, state) {
  const { slug } = o
  // Validate deletion targets before ending any workers. Evidence survives partial failures.
  const artifacts = [ctx.scratch('briefs', slug), ctx.scratch('reports', slug), ctx.scratch('reviews', slug), ctx.scratch(slug + '.md')]
  const before = inventory(ctx, slug)
  const removedTerminals = []
  const targets = listTerminals(ctx, slug, state, true)
  const addresses = new Set(targets.map(t => address(t.address ?? t.terminal)))
  // Killing a parent can also kill its children. Real hc ls rows omit parent, so
  // inspect every live non-target terminal via hc get before killing any target.
  if (addresses.size) {
    for (const row of queryTerminals().rows) {
      const rowAddr = address(row.address ?? row.terminal)
      if (row.state === 'finished' || addresses.has(rowAddr)) continue
      const child = hc(['get', rowAddr, '--json'])
      if (!addresses.has(child.parent)) continue
      if (child.die_with_parent !== false) fail('FOREIGN_CHILD', 'A foreign terminal depends on this task', { terminal: rowAddr, parent: child.parent })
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
    if (meta.labels?.['ulw.repo'] && meta.labels['ulw.repo'] !== ctx.repoId) continue
    if (meta.state !== 'finished') hc(['kill', terminal, '--json'])
    hc(['rm', terminal, '--json'])
    removedTerminals.push(terminal)
  }
  const keep = Boolean(o['keep-worktrees'])
  const cleanup = keep ? { worktrees: [], branches: [], removedBranchTips: {} } : cleanWorktrees(ctx, o, state)
  const remaining = inventory(ctx, slug)
  const remainingTerminals = listTerminals(ctx, slug, state, true).map(t => t.address ?? t.terminal)
  if (remainingTerminals.length || (!keep && (remaining.worktrees.length || remaining.branches.length))) {
    fail('TEARDOWN_INCOMPLETE', 'Task resources remain', { remainingTerminals, ...remaining })
  }
  for (const file of artifacts) fs.rmSync(file, { recursive: true, force: true })
  if (keep && remaining.worktrees.length) {
    for (const record of Object.values(state.lanes)) {
      delete record.dispatches
      delete record.activeDispatchId
    }
    save(ctx, state)
  } else {
    fs.rmSync(ctx.stateFile, { force: true })
  }
  return {
    slug, removedTerminals, removedWorktrees: cleanup.worktrees, removedBranches: cleanup.branches,
    removedBranchTips: cleanup.removedBranchTips, remainingTerminals, remainingWorktrees: remaining.worktrees,
    keptWorktrees: keep ? before.worktrees : [],
  }
}

async function main(args) {
  const help = args.at(-1) === '--help' || args.at(-1) === '-h'
  if (help && args.length <= (args[0] === 'worktree' ? 3 : 2)) return { usage }
  const { command, options: o } = parse(args)
  if (command === 'preflight') return preflight(o)
  if (command === 'install-templates') return installTemplates(o)
  if (command === 'install-hooks') return installHooks(o)
  if (command === 'validate-review') return validateReview(o)
  if (command === 'inspect') return inspect(o)
  if (command === 'steer') return steer(o)
  const ctx = repo(o)
  if (command === 'status') return status(ctx, o, readState(ctx, o.slug))
  if (command === 'wait') return waitLanes(ctx, o)
  if (command === 'relaunch') return relaunch(ctx, o)
  if (command === 'respond') return respond(ctx, o)
  if (command === 'resume') return resumeView(ctx, o)
  if (command === 'worktree diff') return diffWorktree(ctx, o, readState(ctx, o.slug))
  if (command === 'dispatch') return dispatch(ctx, o)
  if (command === 'repair') return repair(ctx, o)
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
