import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendBugRecord, bugMonitorSummary, readBugEvents, sanitizedBugRecord } from "../../src/browser/bug-monitor.mjs"

async function withRoot(fn){const root=await mkdtemp(join(tmpdir(),"mr-audit-"));try{return await fn(root)}finally{await rm(root,{recursive:true,force:true})}}

test("summary names events evicted before retained window", async () => {
  await withRoot(async (root) => {
    for (let i=0;i<5;i++) await appendBugRecord("duckai",{step:"model-discovery",outcome:"succeeded",counts:{models:i}},{root,maxEvents:3})
    const s=await bugMonitorSummary({root})
    expect(s.seqRange.first).toBeGreaterThan(1)
    expect(s.totals.evictedBeforeWindow).toBe(s.seqRange.first-1)
    expect(s.integrity.evictedBeforeWindow).toBe(s.seqRange.first-1)
  })
})

test("existing-browser failures get exact cause/next action, not unknown", () => {
  const e=sanitizedBugRecord("duckai",{step:"tab-focus",outcome:"failed",code:"EXISTING_BROWSER_NOT_CONNECTED",gate:"existing-browser",dispatchCount:0})
  expect(e.detail.cause).toBe("extension-not-connected")
  expect(e.detail.nextAction).toBe("open-browser-with-extension")
  const u=sanitizedBugRecord("arena",{step:"login-state",outcome:"blocked",code:"EXISTING_BROWSER_STATE_UNKNOWN",gate:"existing-browser",dispatchCount:0})
  expect(u.detail.cause).toBe("state-unproven")
  expect(u.detail.nextAction).toBe("check-site-tab-manually")
})

test("cookie-validate particle keeps row count and rejected cause", async () => {
  await withRoot(async(root)=>{
    await appendBugRecord("deepseek",{step:"cookie-validate",outcome:"failed",code:"COOKIE_IMPORT_WRONG_SITE",counts:{cookieRows:4},dispatchCount:0},{root})
    const {events}=await readBugEvents({root})
    expect(events[0].stage).toBe("cookie-validate")
    expect(events[0].counts.cookieRows).toBe(4)
    expect(events[0].detail.cause).toBe("cookie-rejected")
  })
})

test("monitor audit: DeepSeek cookie login stop diagnoses session-not-accepted", async () => {
  const { sanitizeBugEvent } = await import("../../src/browser/bug-monitor.mjs")
  const event = sanitizeBugEvent({ site: "deepseek", operation: "connect",
    stage: "connect-confirm", outcome: "blocked", code: "BROWSER_LOGIN_REQUIRED",
    detail: { authPath: "cookies", code: "BROWSER_LOGIN_REQUIRED" } })
  expect(event.detail.diagnosis).toBe("session-not-accepted")
  expect(event.detail.gate).toBe("deepseek-login")
})
