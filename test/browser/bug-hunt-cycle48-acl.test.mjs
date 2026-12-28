import { test, expect } from "bun:test"
import { classifyWindowsAcl, parseIcaclsAcl, runWindowsAclProbe,
  windowsAclIssues, windowsAclProbeCandidates, windowsAclProbeFailure }
  from "../../src/browser/local-text.mjs"

// Cycle 48 (H47-4/H47-5): the Windows ACL probe must never spawn a
// bare powershell.exe/icacls.exe name (PATH/current-directory
// resolution is hijackable by a planted binary), and generic-write
// ACL grants must never classify clean. Fixture/mock based, so the
// whole slice runs on Linux.
const me = "S-1-5-21-1000-2000-3000-1001"
const base = { ownerSid: me, currentUserSid: me }
const allow = (sid, rights, propagation = "None") =>
  ({ sid, type: "Allow", rights, propagation })

test("generic-write grants classify writable-by-others, never clean", () => {
  // Named generic rights, alone and combined with Synchronize.
  for (const rights of ["GenericWrite", "GenericAll",
    "GenericWrite, Synchronize", "GenericAll, Synchronize",
    "CreateFiles", "CreateDirectories"])
    expect(classifyWindowsAcl({ ...base,
      rules: [allow("S-1-1-0", rights)] }), rights)
      .toEqual(["acl-writable-by-others"])
  // Numeric ACE masks carrying only the generic bits:
  // GENERIC_WRITE 0x40000000, GENERIC_ALL 0x10000000, and
  // GENERIC_WRITE|GENERIC_READ 0xC0000000 (above 2^31).
  for (const rights of ["1073741824", "268435456", "3221225472",
    1073741824, 268435456])
    expect(classifyWindowsAcl({ ...base,
      rules: [allow("S-1-5-32-545", rights)] }), String(rights))
      .toEqual(["acl-writable-by-others"])
  // Generic read/execute grant no write and stay clean, as do
  // deny and inherit-only generic-write ACEs and trusted holders.
  for (const rights of ["GenericRead", "GenericExecute",
    "GenericRead, GenericExecute, Synchronize", "2147483648",
    "536870912"])
    expect(classifyWindowsAcl({ ...base,
      rules: [allow("S-1-1-0", rights)] }), rights).toEqual([])
  expect(classifyWindowsAcl({ ...base, rules: [
    { sid: "S-1-1-0", type: "Deny", rights: "GenericAll",
      propagation: "None" },
    allow("S-1-3-0", "GenericWrite", "InheritOnly"),
    allow(me, "GenericAll"), allow("S-1-5-18", "GenericWrite")
  ] })).toEqual([])
  // icacls prints generic rights as (GA)/(GW); (GR)/(GE) are not
  // write grants. The fallback must prove the broad grant.
  const generic = parseIcaclsAcl([
    "C:\\Temp\\generic Everyone:(OI)(CI)(GW)",
    "                  BUILTIN\\Users:(OI)(CI)(GA)",
    "                  NT AUTHORITY\\Authenticated Users:(OI)(CI)(GR,GE)"
  ].join("\r\n"), "C:\\Temp\\generic")
  expect(generic.rules.map((rule) => rule.sid))
    .toEqual(["S-1-1-0", "S-1-5-32-545"])
  const issues = windowsAclIssues(["C:\\Temp\\generic"], {
    platform: "win32", runImpl: () => [generic] })
  expect(issues.get("C:\\Temp\\generic"))
    .toEqual(["acl-unverified", "acl-writable-by-others"])
})

test("ACL probe candidates are absolute SystemRoot paths only", () => {
  expect(windowsAclProbeCandidates({ SystemRoot: "C:\\Windows" }))
    .toEqual([
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "C:\\Windows\\System32\\icacls.exe"])
  // A valid windir is used when SystemRoot is absent or unusable;
  // a trailing separator on the root does not double up.
  expect(windowsAclProbeCandidates({ windir: "D:\\WinNT\\" }))
    .toEqual([
      "D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "D:\\WinNT\\System32\\icacls.exe"])
  expect(windowsAclProbeCandidates(
    { SystemRoot: "Windows", windir: "C:\\Windows" }))
    .toEqual(windowsAclProbeCandidates({ SystemRoot: "C:\\Windows" }))
  // No trusted root: no candidates at all. Bare names, relative,
  // drive-relative, UNC (a network share can serve a planted
  // binary), traversal and control-character roots all fail closed
  // instead of falling back to PATH/current-directory resolution.
  for (const env of [{}, { SystemRoot: "" }, { SystemRoot: "Windows" },
    { SystemRoot: "C:Windows" }, { SystemRoot: "\\Windows" },
    { SystemRoot: "\\\\evil\\share\\Windows" },
    { SystemRoot: "C:\\Windows\\..\\Users\\evil" },
    { SystemRoot: "C:\\Windows\n" }, { PATH: "C:\\Windows\\System32" }])
    expect(windowsAclProbeCandidates(env), JSON.stringify(env))
      .toEqual([])
})

test("probe fails closed without spawning when no trusted root exists", () => {
  let spawns = 0
  let thrown = null
  try {
    runWindowsAclProbe(["C:\\Temp\\x"], {
      env: { PATH: "C:\\planted" },
      spawnImpl: () => { spawns++; return { status: 0, stdout: "[]" } }
    })
  } catch (error) { thrown = error }
  expect(spawns).toBe(0)
  expect(thrown).not.toBeNull()
  // Exact why/where/innerStage/next step, without echoing env values.
  expect(thrown.innerStage).toBe("acl-probe-resolve-system-binary")
  expect(thrown.message).toContain("bare")
  expect(thrown.message).toContain("SystemRoot")
  expect(thrown.message).toContain("next step")
  expect(thrown.message).not.toContain("C:\\planted")
  expect(windowsAclProbeFailure()).toBe("no-trusted-system-binary")
  // Callers still get the honest acl-unverified verdict, never trust.
  const issues = windowsAclIssues(["C:\\Temp\\x"], {
    platform: "win32",
    runImpl: (paths) => runWindowsAclProbe(paths, {
      env: {}, spawnImpl: () => { throw new Error("must not spawn") } })
  })
  expect(issues.get("C:\\Temp\\x")).toEqual(["acl-unverified"])
})

test("probe spawns only absolute binaries with a pinned system cwd", () => {
  const calls = []
  const entries = runWindowsAclProbe(["C:\\trusted\\browser.exe"], {
    env: { SystemRoot: "C:\\Windows" },
    spawnImpl: (exe, args, options) => {
      calls.push({ exe, cwd: options.cwd })
      return { status: 0, stdout: JSON.stringify(
        [{ path: "C:\\trusted\\browser.exe", me, owner: me, rules: [] }]) }
    }
  })
  expect(entries).toHaveLength(1)
  expect(calls).toEqual([{
    exe: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    cwd: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0" }])
  // icacls fallback: same absolute-only rule, cwd pinned to System32
  // so a planted DLL/binary in the host cwd is never consulted.
  const fallbackCalls = []
  const fallback = runWindowsAclProbe(["C:\\Temp\\writable"], {
    env: { SystemRoot: "C:\\Windows" },
    spawnImpl: (exe, args, options) => {
      fallbackCalls.push({ exe, cwd: options.cwd })
      return /powershell\.exe$/i.test(exe)
        ? { error: Object.assign(new Error("enoent"), { code: "ENOENT" }) }
        : { status: 0, stdout: "C:\\Temp\\writable Everyone:(OI)(CI)(GW)\r\n" }
    }
  })
  expect(fallback[0].partial).toBe(true)
  expect(fallback[0].rules.map((rule) => rule.sid)).toContain("S-1-1-0")
  expect(fallbackCalls).toEqual([
    { exe: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      cwd: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0" },
    { exe: "C:\\Windows\\System32\\icacls.exe",
      cwd: "C:\\Windows\\System32" }])
})
