// Durable per-profile Arena switch snapshot store + runtime
// registry: absent driver touches no store, installed driver
// restores per profile untrusted, corrupt records fail closed and
// are never reset or deleted.
import { test, expect } from "bun:test"
import { mkdtemp, readFile, writeFile, symlink, mkdir, stat }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { ArenaSwitchStore } from "../../src/browser/arena-switch-store.mjs"
import {
  ArenaSectionSwitcher, createArenaSwitcherFixtureDom,
  ARENA_SWITCHER_FIXTURE_SECTIONS, ARENA_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((section) => [
  section.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { profileHashOf } from "../../src/browser/checkpoint.mjs"

const HASH_A = "a".repeat(64)
const HASH_B = "b".repeat(64)
const tempRoot = () => mkdtemp(join(tmpdir(), "maxrouter-arena-switch-"))

function fixtureSnapshot() {
  const fixture = createArenaSwitcherFixtureDom({ section: "text" })
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true })
  return switcher.snapshot()
}

test("arena switch store: save/load roundtrip, per-profile isolation", async () => {
  const root = await tempRoot()
  const store = new ArenaSwitchStore({ root })
  const snapshot = fixtureSnapshot()
  expect(await store.load(HASH_A)).toBeNull()
  await store.save(HASH_A, snapshot)
  expect(await store.load(HASH_A)).toEqual(snapshot)
  expect(await store.load(HASH_B)).toBeNull()
  if (process.platform !== "win32") {
    const file = await stat(join(root, "arena-switch", `${HASH_A}.json`))
    expect(file.mode & 0o7777).toBe(0o600)
    const dir = await stat(join(root, "arena-switch"))
    expect(dir.mode & 0o7777).toBe(0o700)
  }
})

test("arena switch store: corrupt record fails closed, never deleted", async () => {
  const root = await tempRoot()
  const store = new ArenaSwitchStore({ root })
  await store.save(HASH_A, fixtureSnapshot())
  const path = join(root, "arena-switch", `${HASH_A}.json`)
  await writeFile(path, "{not json", { mode: 0o600 })
  await expect(store.load(HASH_A)).rejects.toMatchObject({
    code: "BROWSER_ARENA_SWITCH_RECORD_INVALID", automaticRetry: false })
  expect(await readFile(path, "utf8")).toBe("{not json")
  // Tampered integrity is refused the same way.
  const snapshot = { ...fixtureSnapshot(), phase: "completed" }
  await writeFile(path, JSON.stringify(snapshot), { mode: 0o600 })
  await expect(store.load(HASH_A)).rejects.toMatchObject({
    code: "BROWSER_ARENA_SWITCH_RECORD_INVALID" })
})

test("arena switch store: symlinked record and bad hash refused", async () => {
  const root = await tempRoot()
  const store = new ArenaSwitchStore({ root })
  await mkdir(join(root, "arena-switch"), { recursive: true, mode: 0o700 })
  const outside = join(root, "outside.json")
  await writeFile(outside, JSON.stringify(fixtureSnapshot()))
  await symlink(outside, join(root, "arena-switch", `${HASH_A}.json`))
  await expect(store.load(HASH_A)).rejects.toMatchObject({
    code: "BROWSER_ARENA_SWITCH_RECORD_UNSAFE" })
  await expect(store.load("../escape")).rejects.toMatchObject({
    code: "BROWSER_ARENA_SWITCH_RECORD_INVALID" })
  await expect(store.save(HASH_A, { kind: "nope" })).rejects.toMatchObject({
    code: "BROWSER_ARENA_SWITCH_RECORD_INVALID" })
})

test("runtime: candidate driver never touches the switch store", async () => {
  const root = await tempRoot()
  const runtime = new BrowserRuntime("arena", {})
  try {
  let touched = 0
  runtime.arenaSwitchStore = {
    load: async () => { touched++; return null },
    save: async () => { touched++ }
  }
  const profile = randomUUID()
  const switcher = await runtime.arenaSwitcherFor(profile)
  expect(switcher.driverAbsent).toBe(false)
  await runtime.persistArenaSwitch(profile, switcher)
  expect(touched).toBe(0)
  void root
  } finally { await runtime.dispose() }
})

test("runtime: per-profile switchers restore untrusted, isolated", async () => {
  const root = await tempRoot()
  const runtime = new BrowserRuntime("arena", {})
  let runtime2
  try {
  runtime.arenaSwitchStore = new ArenaSwitchStore({ root })
  const fixture = createArenaSwitcherFixtureDom({ section: "text" })
  runtime.installArenaDriver(fixture.driver, { sections: SIGNED_IN })
  const profileA = randomUUID()
  const profileB = randomUUID()
  const a = await runtime.arenaSwitcherFor(profileA)
  const b = await runtime.arenaSwitcherFor(profileB)
  expect(a).not.toBe(b)
  expect(await runtime.arenaSwitcherFor(profileA)).toBe(a)
  await runtime.persistArenaSwitch(profileA, a)
  // A fresh runtime over the same store restores A's record only;
  // restored state is never dispatch-eligible without re-verification.
  runtime2 = new BrowserRuntime("arena", {})
  runtime2.arenaSwitchStore = new ArenaSwitchStore({ root })
  const fixture2 = createArenaSwitcherFixtureDom({ section: "text" })
  runtime2.installArenaDriver(fixture2.driver, { sections: SIGNED_IN })
  const restored = await runtime2.arenaSwitcherFor(profileA)
  expect(restored).not.toBe(a)
  expect(restored.dispatchEligible("text")).toBe(false)
  const record = await runtime2.arenaSwitchStore.load(
    profileHashOf("arena", profileA))
  expect(record.kind).toBe("arena-section-switch")
  expect(await runtime2.arenaSwitchStore.load(
    profileHashOf("arena", profileB))).toBeNull()
  // Removing the driver drops the registry and store access.
  runtime2.installArenaDriver(null)
  expect((await runtime2.arenaSwitcherFor(profileA)).driverAbsent)
    .toBe(true)
  } finally {
    // Shared per-site state is refcounted: an undisposed runtime keeps
    // catalogues/contexts alive for every later test file in the
    // process (the full-suite policy.test pollution).
    await runtime2?.dispose()
    await runtime.dispose()
  }
})
