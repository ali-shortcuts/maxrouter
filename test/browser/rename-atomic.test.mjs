import { describe, expect, test } from "bun:test"
import { renameAtomic } from "../../src/browser/local-text.mjs"

const err = (code) => Object.assign(new Error(code), { code })

describe("renameAtomic windows transient retry", () => {
  test("EPERM/EBUSY retried on win32 until success, same paths", async () => {
    const calls = []
    let failures = 2
    await renameAtomic("tmp", "target", {
      platform: "win32", sleepImpl: async () => {},
      renameImpl: async (from, to) => {
        calls.push([from, to])
        if (failures-- > 0) throw err(failures ? "EPERM" : "EBUSY")
      }
    })
    expect(calls).toEqual([["tmp", "target"], ["tmp", "target"], ["tmp", "target"]])
  })
  test("POSIX and non-transient errors fail immediately", async () => {
    let calls = 0
    await expect(renameAtomic("a", "b", {
      platform: "linux", sleepImpl: async () => {},
      renameImpl: async () => { calls++; throw err("EPERM") }
    })).rejects.toThrow("EPERM")
    expect(calls).toBe(1)
    await expect(renameAtomic("a", "b", {
      platform: "win32", sleepImpl: async () => {},
      renameImpl: async () => { calls++; throw err("ENOENT") }
    })).rejects.toThrow("ENOENT")
    expect(calls).toBe(2)
  })
  test("bounded: persistent EPERM eventually throws", async () => {
    let calls = 0
    await expect(renameAtomic("a", "b", {
      platform: "win32", sleepImpl: async () => {},
      renameImpl: async () => { calls++; throw err("EACCES") }
    })).rejects.toThrow("EACCES")
    expect(calls).toBe(7)
  })
})
