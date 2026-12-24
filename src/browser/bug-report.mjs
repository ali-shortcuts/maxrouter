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
const stamp = (value) => typeof value === "string"
  && !Number.isNaN(Date.parse(value)) ? value : "-"
const count = (value) => Number.isInteger(value) && value >= 0 ? value : 0

export function formatBugReport(summary, environment = null) {
  const source = plain(summary) ? summary : {}
  const verdicts = plain(source.verdicts) ? source.verdicts : {}
  const totals = plain(source.totals) ? source.totals : {}
  const integrity = plain(source.integrity) ? source.integrity : {}
  const lines = [
    `MaxRouter bug report v${token(source.version, "unknown")}`
      + ` events=${count(totals.events)} failures=${count(totals.failures)}`
      + ` successes=${count(totals.successes)}`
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
      + ` recording=${environment.recordingEnabled === true ? "on" : "off"}`)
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
        + ` code=${token(failure.errorCode)}`
        + ` rootCause=${token(failure.rootCause ?? failure.cause)}`
        + ` stage=${token(failure.stage)}`
        + ` innerStage=${token(failure.innerStage)}`
        + ` dispatched=${token(failure.dispatchedState, "unknown")}`
      if (failure.authState) line += ` auth=${token(failure.authState)}`
      if (failure.quotaGate) line += ` quota=${token(failure.quotaGate)}`
      if (failure.validationField)
        line += ` field=${token(failure.validationField)}`
      if (failure.identityField)
        line += ` identityField=${token(failure.identityField)}`
      const evidence = plain(failure.evidence) ? failure.evidence : null
      if (evidence) line += evidence.complete === true
        ? " evidence=complete"
        : ` evidence=missing:${(Array.isArray(evidence.missing)
            ? evidence.missing.map((field) => token(field)).join(",")
            : "-")} completeWith=${token(evidence.completeWith)}`
    }
    if (verdict.workedBefore && verdict.brokeAt)
      line += ` workedBefore=true brokeAt=${stamp(verdict.brokeAt)}`
    if (verdict.newCauseSinceLastSuccess)
      line += " newCauseSinceLastSuccess=true"
    if (count(verdict.latestFailureCount) > 1)
      line += ` repeat=${count(verdict.latestFailureCount)}`
        + ` firstSeen=${stamp(verdict.latestFailureFirstSeenAt)}`
    lines.push(line)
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
    + ` oversized=${integrity.oversized === true}`
    + ` missingSeq=${count(integrity.missingGlobalSeq)}`
    + ` duplicateSeq=${count(integrity.duplicateGlobalSeq)}`
    + ` outOfOrderSeq=${count(integrity.outOfOrderGlobalSeq)}`
    + ` startedWithoutTerminal=${count(integrity.startedWithoutTerminal)}`)
  lines.push("Send the bug bundle file for full evidence:"
    + " maxrouter bugs bundle (or the maxrouter_bug_bundle tool).")
  return lines.join("\n")
}
