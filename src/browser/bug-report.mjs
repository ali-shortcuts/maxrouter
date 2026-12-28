// One-command owner bug report (owner rule 2026-12-24): a compact
// copy-paste block that answers, per site, whether it works, exactly
// why not (root cause + stage chain), since when, whether it worked
// before, and the single exact next step. Built only from the
// allowlisted bug-monitor summary verdicts and the bundle
// environment fingerprint: no prompt/reply text, cookies, tokens,
// URLs or local paths can ride in.
const plain = (value) => value !== null && typeof value === "object"
  && !Array.isArray(value)
const token = (value, fallback = "-") =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)
    ? value : fallback
// M30-9/H43-12: timestamps normalize to ISO; a parseable string
// with a parenthetical suffix must never ride verbatim (secret
// smuggle through a support report).
const stamp = (value) => typeof value === "string"
  && !Number.isNaN(Date.parse(value))
  ? new Date(value).toISOString() : "-"
const count = (value) => Number.isInteger(value) && value >= 0
  ? Math.min(value, 1_000_000) : 0

// H86-7: a code token in the copy-paste report obeys the same
// carrier rules as the monitor (no secret-word segment, no long
// opaque segment); anything else prints as "-".
const codeToken = (value) => typeof value === "string"
  && /^[A-Z][A-Z0-9_]{2,47}$/.test(value) && !/\d{4,}/.test(value)
  && value.split("_").every((segment) => segment.length <= 16
    && !["TOKEN", "PASSWORD", "PASSWD", "SECRET", "CREDENTIAL",
      "CREDENTIALS", "PRIVATE", "APIKEY"].includes(segment))
  ? value : "-"
// Doctor why/next text crosses only as bounded single-line
// guidance with no URL/email/path/long-token shape (the bundle
// already screened it; a planted summary object gets the same
// screen here).
const guidance = (value) => {
  if (typeof value !== "string") return null
  const text = value.replace(/\s+/g, " ").trim()
  if (!text || text.length > 600) return null
  if (/https?:\/\/|www\.|[^\s@]+@[^\s@]+\.[^\s@]+/.test(text))
    return null
  if (/(^|\s)(\/home\/|\/Users\/|\/tmp\/|\/var\/|[A-Za-z]:\\)/
    .test(text)) return null
  if (/[A-Za-z0-9+/=_-]{32,}/.test(text)) return null
  return text
}

export function formatBugReport(summary, environment = null,
  doctor = null) {
  const source = plain(summary) ? summary : {}
  const verdicts = plain(source.verdicts) ? source.verdicts : {}
  const totals = plain(source.totals) ? source.totals : {}
  const integrity = plain(source.integrity) ? source.integrity : {}
  const lines = [
    `MaxRouter bug report v${token(source.version, "unknown")}`
      + ` events=${count(totals.events)} failures=${count(totals.failures)}`
      + ` successes=${count(totals.successes)}`
      + ` cancelled=${count(totals.cancelled
        ?? source.byOutcome?.cancelled)}`
      + ` selfTests=${count(source.selfTest?.count)}`
  ]
  if (plain(environment)) {
    lines.push("Environment:"
      + ` extension=${token(environment.extensionVersion, "unknown")}`
      + ` host=${token(environment.hostVersion, "unknown")}`
      + ` skew=${token(environment.versionSkew, "unknown")}`
      + ` runtime=${token(environment.runtime, "unknown")}`
      + `/${token(environment.runtimeVersion, "unknown")}`
      + ` platform=${token(environment.platform, "unknown")}`
      + ` browser=${token(environment.browserKind, "unknown")}`
      + ` root=${token(environment.rootKind, "unknown")}`
      + ` monitorFolder=${token(environment.bugMonitorFolderState, "unknown")}`
      + ` recording=${environment.recordingEnabled === true ? "on"
        : environment.recordingEnabled === false ? "off" : "unknown"}`)
  }
  lines.push("Site verdicts (state | exact next step):")
  for (const verdict of Object.values(verdicts)) {
    if (!plain(verdict)) continue
    const failure = plain(verdict.lastFailure) ? verdict.lastFailure : null
    let line = `- ${token(verdict.site)}: ${token(verdict.state)}`
      + ` next=${token(verdict.nextStep)}`
      + ` streak=${count(verdict.failureStreak)}`
      + ` lastSuccess=${stamp(verdict.lastSuccessAt)}`
    if (failure) {
      line += ` lastFailure=${stamp(failure.timestamp)}`
        + ` code=${codeToken(failure.errorCode)}`
        + ` rootCause=${token(failure.rootCause ?? failure.cause)}`
        + ` stage=${token(failure.stage)}`
        + ` innerStage=${token(failure.innerStage)}`
        + ` dispatched=${token(failure.dispatchedState, "unknown")}`
      if (failure.operation)
        line += ` operation=${token(failure.operation)}`
      if (failure.authState) line += ` auth=${token(failure.authState)}`
      if (failure.quotaGate) line += ` quota=${token(failure.quotaGate)}`
      if (failure.gate) line += ` gate=${token(failure.gate)}`
      if (failure.gateSignal)
        line += ` gateSignal=${token(failure.gateSignal)}`
      if (failure.challengeKind)
        line += ` challenge=${token(failure.challengeKind)}`
      if (Number.isInteger(failure.httpStatus)
          && failure.httpStatus >= 100 && failure.httpStatus <= 599)
        line += ` http=${failure.httpStatus}`
      if (failure.bridgeCommand)
        line += ` bridge=${token(failure.bridgeCommand)}`
      if (Array.isArray(failure.missingControls)
          && failure.missingControls.length)
        line += " missingControls="
          + failure.missingControls.slice(0, 14).map((c) => token(c === "busy or done" ? "busy-or-done"
            : c === "model picker" ? "model-picker" : c)).join(",")
      if (failure.validationField)
        line += ` field=${token(failure.validationField)}`
      if (failure.identityField)
        line += ` identityField=${token(failure.identityField)}`
      const evidence = plain(failure.evidence) ? failure.evidence : null
      if (evidence) line += evidence.complete === true
        ? " evidence=complete"
        : ` evidence=missing:${(Array.isArray(evidence.missing)
            ? evidence.missing.slice(0, 16).map((field) => token(field)).join(",")
            : "-")} completeWith=${token(evidence.completeWith)}`
    }
    // H39-2: name the exact open/hung operation, not just state.
    if (plain(verdict.openOperation))
      line += ` openOperation=${token(verdict.openOperation.operation)}`
        + `/${token(verdict.openOperation.stage)}`
        + ` since=${stamp(verdict.openOperation.timestamp)}`
        + ` startedWithoutTerminal=${count(verdict.openOperation.startedWithoutTerminal)}`
    if (verdict.workedBefore && verdict.brokeAt)
      line += ` workedBefore=true brokeAt=${stamp(verdict.brokeAt)}`
    if (verdict.newCauseSinceLastSuccess)
      line += " newCauseSinceLastSuccess=true"
    if (count(verdict.latestFailureCount) > 1)
      line += ` repeat=${count(verdict.latestFailureCount)}`
        + ` firstSeen=${stamp(verdict.latestFailureFirstSeenAt)}`
    lines.push(line)
  }
  // H39-3: unknown-site (bridge) failure named, not vanished.
  if (plain(source.unknownSite)) {
    const verdict = source.unknownSite
    const failure = plain(verdict.lastFailure) ? verdict.lastFailure : null
    lines.push(`- unknown: ${token(verdict.state)}`
      + ` next=${token(verdict.nextStep)}`
      + (failure ? ` code=${codeToken(failure.errorCode)}`
        + ` rootCause=${token(failure.rootCause ?? failure.cause)}`
        + ` innerStage=${token(failure.innerStage)}` : ""))
  }
  const byCause = plain(source.byCause) ? source.byCause : {}
  const topCauses = Object.entries(byCause)
    .filter(([cause, n]) => token(cause, "") && count(n) > 0)
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
  lines.push(`Top causes: ${topCauses.length
    ? topCauses.map(([cause, n]) => `${cause}=${count(n)}`).join(" ")
    : "none"}`)
  lines.push("Integrity:"
    + ` droppedLines=${count(integrity.droppedLines)}`
    + ` deepNestedLines=${count(integrity.deepNestedLines)}`
    + ` oversized=${integrity.oversized === true}`
    + ` missingSeq=${count(integrity.missingGlobalSeq)}`
    + ` duplicateSeq=${count(integrity.duplicateGlobalSeq)}`
    + ` outOfOrderSeq=${count(integrity.outOfOrderGlobalSeq)}`
    + ` startedWithoutTerminal=${count(integrity.startedWithoutTerminal)}`
    + (count(integrity.quarantinedLines) > 0
        || integrity.quarantinedOversized === true
      ? ` quarantinedLines=${count(integrity.quarantinedLines)}`
        + ` quarantinedOversized=${integrity.quarantinedOversized === true}`
      : ""))
  // C1: failed doctor checks name code/innerStage/why/next in
  // the copy-paste report too, not only in the bundle JSON.
  const doctorChecks = plain(doctor) && Array.isArray(doctor.checks)
    ? doctor.checks.filter((check) => plain(check)
      && check.ok !== true) : []
  if (doctorChecks.length) {
    lines.push("Doctor checks (failed):")
    for (const check of doctorChecks.slice(0, 24)) {
      const why = guidance(check.why)
      const next = guidance(check.nextStep)
      lines.push(`- ${token(check.id)}: code=${codeToken(check.code)}`
        + ` innerStage=${token(check.innerStage)}`
        + (why ? ` why=${why}` : "")
        + (next && next !== why ? ` next=${next}` : ""))
    }
  }
  lines.push("Send the bug bundle file for full evidence:"
    + " maxrouter bugs bundle (or the maxrouter_bug_bundle tool).")
  return lines.join("\n")
}
