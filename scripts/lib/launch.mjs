const RESUME_ARGS = { codex: ['resume', '--last'], claude: ['--continue'], agy: ['--continue'] }

function noResume(message) {
  throw Object.assign(new Error(message + '; pass --cmd with the intended session resume command'), { code: 'NO_RESUME' })
}

// Tokenize template command quoting without invoking a shell or expanding input.
// Backslashes in quoted Windows paths remain literal except escaped quotes/backslashes.
export function commandWords(command) {
  const words = []
  let word = '', quote = null, started = false
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (char === '\\' && quote !== "'" && i + 1 < command.length
      && (quote === '"' ? /["\\]/ : /[\s"'\\]/).test(command[i + 1])) {
      word += command[++i]
      started = true
    } else if (char === quote) {
      quote = null
    } else if (!quote && (char === "'" || char === '"')) {
      quote = char
      started = true
    } else if (!quote && /\s/.test(char)) {
      if (started) words.push(word)
      word = ''
      started = false
    } else {
      word += char
      started = true
    }
  }
  if (quote) noResume('Unclosed quote in template command')
  if (started) words.push(word)
  return words
}

export function resumeArgv(spec, templates = []) {
  const command = spec.template
    ? templates.find(t => t.name === spec.template)?.command
    : null
  const base = spec.template ? (command ? commandWords(command) : null) : spec.command
  if (!Array.isArray(base) || !base.length) noResume('No recorded base command')
  const program = base[0].split(/[\\/]/).at(-1).replace(/\.(?:cmd|exe|bat|ps1)$/i, '').toLowerCase()
  const args = RESUME_ARGS[program]
  if (!args) noResume('No known resume command for ' + base[0])
  // This also reads older redispatch records that persisted the augmented command.
  const clean = [...base]
  while (clean.slice(-args.length).every((arg, i) => arg === args[i]) && clean.length >= args.length + 1) {
    clean.splice(-args.length)
  }
  return [...clean, ...args]
}

export const shellWord = arg => /^[\w@%+=:,./-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'"
