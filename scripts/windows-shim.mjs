// Windows .cmd/.bat shim spawning for the acceptance scripts.
//
// Node cannot spawn a .cmd/.bat file without a shell, and with
// `shell: true` Node concatenates command + argv into one cmd.exe
// command line WITHOUT quoting: a command path under "C:\Program
// Files\..." splits at the space, and an argument containing spaces
// or cmd metacharacters (& | < > ^) is split or interpreted by
// cmd.exe instead of reaching the program as one argument.
//
// quoteCmdCommandLine builds that command line explicitly: every
// token is wrapped in double quotes (inside quotes cmd.exe treats
// spaces and & | < > ^ literally), with trailing backslashes doubled
// so the closing quote is not escaped for the receiving program's
// C-runtime argument parser. Tokens containing a double quote, a
// percent sign, or CR/LF cannot be quoted safely for cmd.exe at all
// (%VAR% expands even inside quotes), so they are refused precisely
// instead of being mangled or expanded — fail closed, never guess.

const UNSAFE_CMD_TOKEN = /["%\r\n]/

export function isCmdShim(command, platform = process.platform) {
  return platform === "win32" && /\.(cmd|bat)$/i.test(command)
}

export function quoteCmdToken(token) {
  const value = String(token)
  if (UNSAFE_CMD_TOKEN.test(value))
    throw new Error(
      "WINDOWS_CMD_SHIM_UNSAFE_ARGUMENT: a .cmd/.bat shim command or argument " +
      "contains a double quote, percent sign, or newline, which cmd.exe " +
      "cannot pass through safely; refusing to spawn instead of mangling it")
  // Double trailing backslashes so they cannot escape the closing quote.
  return `"${value.replace(/(\\+)$/, "$1$1")}"`
}

export function quoteCmdCommandLine(command, argv) {
  return [command, ...argv].map(quoteCmdToken).join(" ")
}

/**
 * Spawn target for `command` + `argv`: on Windows with a .cmd/.bat
 * shim, cmd.exe /d /s /c with the whole pre-quoted command line as
 * one verbatim argument (the cross-spawn construction; Node must not
 * re-quote it). Everywhere else the plain argv form with no shell.
 * Throws the coded refusal above for unquotable tokens. Callers pass
 * `windowsVerbatimArguments` through to spawn/spawnSync.
 */
export function shimSpawn(command, argv, platform = process.platform, comSpec = process.env.ComSpec) {
  if (!isCmdShim(command, platform))
    return { command, args: argv, shell: false, windowsVerbatimArguments: false }
  return {
    command: comSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${quoteCmdCommandLine(command, argv)}"`],
    shell: false,
    windowsVerbatimArguments: true,
  }
}
