// test/version-consistency.test.mjs
//
// Every user-visible version surface must agree on the two-number
// display version derived from package.json: the extension
// manifest(s), the README current-version line, every named doc
// surface's latest-release claim (LATEST_RELEASE_SURFACES below),
// and the latest released CHANGELOG section. The changelog must
// also have no missing release section: 0.3 shipped (tag v0.3, 2026-12-21) while
// its section had been renamed forward into [0.4], leaving a silent
// 0.4 -> 0.2 jump. These tests fail if any surface drifts or a
// released section goes missing again. The latest-release claim is
// fail-closed against EXPECTED_LATEST_RELEASE below (the one value
// updated at a verified release flip); every other surface derives
// from package.json.

import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

const pkg = JSON.parse(read("package.json"))
const display = pkg.version.split(".").slice(0, 2).join(".")

const tuple = (v) => v.split(".").map(Number)
const cmp = (a, b) => {
  const [aMaj, aMin] = tuple(a)
  const [bMaj, bMin] = tuple(b)
  return aMaj - bMaj || aMin - bMin
}

function manifestPaths(dir) {
  return readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
    .flatMap((entry) => {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) return manifestPaths(rel)
      return entry.name === "manifest.json" ? [rel] : []
    })
}

const changelogSections = [...read("CHANGELOG.md").matchAll(/^## \[(\d+\.\d+)\]/gm)]
  .map((match) => match[1])

// The one place to update at a release flip: the latest published
// version every named doc surface must claim. Version 0.8 was
// released on 2026-12-28, so this is "0.8" and every surface's
// claim is exactly "(latest release: 0.8)" (the guard also rejects
// any secondary mention or unreleased annotation still naming the
// pre-flip state).
const EXPECTED_LATEST_RELEASE = "0.8"

// Doc surfaces that state the latest-release status for a reader
// deciding what to install or trust. Each must carry exactly one
// recognizable claim; a surface added here without the claim, or
// a claim dropped from one, fails closed instead of silently
// going stale at the next flip. Historical records (HANDOFF,
// COMPLETION-PLAN, SEVEN-SITE audits, dated CHANGELOG entries)
// are deliberately not surfaces: they record their date.
const LATEST_RELEASE_SURFACES = [
  "README.md",
  "docs/QUICKSTART.md",
  "docs/INSTALL-MAGPIE.md",
  "docs/READINESS.md",
  "docs/TESTING.md",
  "docs/EXISTING-BROWSER.md",
  "docs/LIVE-PROOF.md",
]

// Fail-closed latest-release guard. Exactly one recognizable claim
// must appear per surface, in one of two exact shapes:
//   "(latest release: X.Y)"                                    (released)
//   "(latest release: X.Y; Z.W is unreleased, pending publication)"
// Any other primary wording, a missing claim, or duplicate claims
// throw instead of being silently skipped: the previous
// optional-regex check never matched the annotated pre-release
// wording, so the claim went entirely unverified. Secondary
// mentions in the same surface ("latest published release is X.Y",
// "X.Y is the latest published", "X.Y is unreleased") are not a
// second claim shape, but they are version-checked too, so a flip
// that updates only the primary claim still fails on every stale
// secondary mention; a bare "latest release is/was ..." mention
// carrying no checkable version is unrecognized and fails, while a
// generic mechanism reference ("the repository's latest release,
// downloads ...") names no version and cannot go stale at a flip.
// The one exemption is an explicitly historical mention ("latest release at that
// date was X.Y", "at that checkpoint the latest release was X.Y"),
// which records its date and must not be rewritten at a flip.
const SECONDARY_LATEST_PATTERNS = [
  /latest\s+(?:published\s+)?release\s+(?:at that date\s+)?(?:is\s+|was\s+)?\**(\d+\.\d+)/gi,
  /latest published\s+\**(\d+\.\d+)/gi,
  /(\d+\.\d+)\s+is the latest published\b/gi,
]
const SECONDARY_UNRELEASED_PATTERNS = [
  /(\d+\.\d+)\s+is unreleased\b/gi,
  /(\d+\.\d+)\s+unreleased\b/gi,
]

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length
}

function assertLatestReleaseClaim(text, expected, currentDisplay, surface = "README.md") {
  const claims = [...text.matchAll(
    /\(latest release: (\d+\.\d+)(?:; (\d+\.\d+) is unreleased, pending publication)?\)/g,
  )]
  if (claims.length !== 1) {
    throw new Error(
      `${surface}: must carry exactly one recognizable latest-release claim ` +
      `("(latest release: ${expected})" or the exact unreleased-annotated ` +
      `form); found ${claims.length} recognizable claim(s) — unrecognized, ` +
      `missing, or duplicate wording fails closed. Next step: restore ` +
      `exactly one claim in an exact shape; change EXPECTED_LATEST_RELEASE ` +
      `only at a verified release flip`,
    )
  }
  const [, claimed, unreleased] = claims[0]
  if (claimed !== expected) {
    throw new Error(
      `${surface}:${lineOf(text, claims[0].index)}: latest-release claim ` +
      `is ${claimed}, expected published version ${expected} (update ` +
      `EXPECTED_LATEST_RELEASE only at a verified release flip). Next ` +
      `step: make the claim name ${expected}, or flip ` +
      `EXPECTED_LATEST_RELEASE and every surface together`,
    )
  }
  if (unreleased !== undefined) {
    if (unreleased !== currentDisplay || cmp(claimed, currentDisplay) >= 0) {
      throw new Error(
        `${surface}:${lineOf(text, claims[0].index)}: unreleased ` +
        `annotation names ${unreleased} after latest release ${claimed}, ` +
        `but the current display version is ${currentDisplay} and must ` +
        `be ahead of the latest release. Next step: name the current ` +
        `display version, or drop the annotation at the flip`,
      )
    }
  } else if (cmp(claimed, currentDisplay) > 0) {
    throw new Error(
      `${surface}:${lineOf(text, claims[0].index)}: latest-release claim ` +
      `${claimed} leads the current display version ${currentDisplay}. ` +
      `Next step: claim only a published version at or behind the ` +
      `current display version`,
    )
  }
  // Secondary mentions outside the one recognizable claim. Removing
  // the claim (single line, no newline) keeps line numbers exact.
  const rest = text.replace(claims[0][0], "")
  const checkedSpans = []
  for (const pattern of SECONDARY_LATEST_PATTERNS) {
    for (const match of rest.matchAll(pattern)) {
      checkedSpans.push([match.index, match.index + match[0].length])
      const historical = match[0].includes("at that date") ||
        rest.slice(Math.max(0, match.index - 60), match.index)
          .toLowerCase().includes("at that checkpoint")
      if (historical) continue
      if (match[1] !== expected) {
        throw new Error(
          `${surface}:${lineOf(rest, match.index)}: secondary ` +
          `latest-release mention names ${match[1]}, expected published ` +
          `version ${expected}. Next step: update this mention together ` +
          `with the recognizable claim at the flip, or remove the ` +
          `restated version`,
        )
      }
    }
  }
  for (const pattern of SECONDARY_UNRELEASED_PATTERNS) {
    for (const match of rest.matchAll(pattern)) {
      if (match[1] !== currentDisplay || cmp(expected, currentDisplay) >= 0) {
        throw new Error(
          `${surface}:${lineOf(rest, match.index)}: unreleased mention ` +
          `names ${match[1]}, but the current display version is ` +
          `${currentDisplay} and the expected latest release is ` +
          `${expected}. Next step: at the flip remove or rewrite every ` +
          `unreleased mention of the now-published version`,
        )
      }
    }
  }
  // A "latest release is/was ..." mention that no checked secondary
  // pattern covers asserts a status with no verifiable version (or
  // an unrecognized shape) and fails closed. A generic noun-phrase
  // reference with no status verb names no version and is allowed.
  for (const mention of rest.matchAll(/latest\s+(?:published\s+)?release|latest published/gi)) {
    const covered = checkedSpans.some(
      ([from, to]) => mention.index >= from && mention.index < to)
    const assertsStatus = /^\s+(?:is|was)\b/
      .test(rest.slice(mention.index + mention[0].length))
    if (!covered && assertsStatus) {
      throw new Error(
        `${surface}:${lineOf(rest, mention.index)}: unrecognized ` +
        `latest-release mention "${mention[0]}" with no checkable ` +
        `version; exactly one recognizable latest-release claim plus ` +
        `version-checked secondary mentions are allowed. Next step: ` +
        `name the published version in a checked shape, mark the ` +
        `mention historical ("at that date"), or remove it`,
      )
    }
  }
  return claimed
}

describe("version consistency across user-visible surfaces", () => {
  test("package version is internal semver with a two-number display form", () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(display).toMatch(/^\d+\.\d+$/)
  })

  test("every extension manifest carries the display version", () => {
    const manifests = [...manifestPaths("extension"), ...manifestPaths("integrations")]
    // The shipped extension manifest must always be among them.
    expect(manifests).toContain("extension/manifest.json")
    for (const rel of manifests) {
      const manifest = JSON.parse(read(rel))
      expect(manifest.version, rel).toBe(display)
    }
  })

  test("README current version agrees; latest release claim is fail-closed", () => {
    const readme = read("README.md")
    const current = readme.match(/\*\*Current version: (\d+\.\d+)\*\*/)
    expect(current, "README current-version line").not.toBeNull()
    expect(current[1]).toBe(display)
    // Exactly one recognizable latest-release claim, equal to the
    // expected published version, never ahead of the current
    // version, with a changelog section. Unrecognized wording,
    // a missing claim, or duplicates fail instead of skipping.
    const latest = assertLatestReleaseClaim(
      readme, EXPECTED_LATEST_RELEASE, display, "README.md")
    expect(changelogSections).toContain(latest)
  })

  test("every named doc surface carries the guarded latest-release claim", () => {
    // Before this guard only the README claim was checked; the
    // equivalent claims in these docs could be missed at a flip.
    expect(LATEST_RELEASE_SURFACES).toEqual([
      "README.md",
      "docs/QUICKSTART.md",
      "docs/INSTALL-MAGPIE.md",
      "docs/READINESS.md",
      "docs/TESTING.md",
      "docs/EXISTING-BROWSER.md",
      "docs/LIVE-PROOF.md",
    ])
    for (const surface of LATEST_RELEASE_SURFACES) {
      const latest = assertLatestReleaseClaim(
        read(surface), EXPECTED_LATEST_RELEASE, display, surface)
      expect(latest, surface).toBe(EXPECTED_LATEST_RELEASE)
      expect(changelogSections, surface).toContain(latest)
    }
  })

  test("README publish claim is qualified by the release gate", () => {
    // A merged upgrade is not a published release until the gate
    // passes; the unqualified wording claimed otherwise.
    const readme = read("README.md")
    expect(readme).toContain("once it\npasses the release gate, is published")
    expect(readme).toContain(
      "upgrade that has not yet passed that gate is not a published release")
    expect(readme).not.toContain(
      "merged upgrade bumps the two-number version (0.2 → 0.3 → …) and is published")
  })

  test("latest-release guard accepts the exact flip form", () => {
    // At the flip the claim becomes exactly "(latest release: 0.8)"
    // and EXPECTED_LATEST_RELEASE moves to "0.8" in the same change.
    expect(assertLatestReleaseClaim(
      "**Current version: 0.8** (latest release: 0.8)", "0.8", "0.8",
    )).toBe("0.8")
    expect(assertLatestReleaseClaim(
      "**Current version: 0.8** (latest release: 0.7; " +
      "0.8 is unreleased, pending publication)", "0.7", "0.8",
    )).toBe("0.7")
  })

  test("latest-release guard fails on unrecognized wording", () => {
    for (const wording of [
      "(latest release is 0.7)",
      "(latest release: 0.7, pending publication)",
      "(latest release: 0.7; coming soon)",
      "latest release: 0.7",
      "(Latest Release: 0.7)",
    ]) {
      expect(
        () => assertLatestReleaseClaim(wording, "0.7", "0.8"),
        wording,
      ).toThrow(/exactly one recognizable latest-release claim/)
    }
  })

  test("latest-release guard fails on a missing claim", () => {
    expect(
      () => assertLatestReleaseClaim(
        "**Current version: 0.8**", "0.7", "0.8"),
    ).toThrow(/exactly one recognizable latest-release claim/)
  })

  test("latest-release guard fails on duplicate claims", () => {
    expect(
      () => assertLatestReleaseClaim(
        "(latest release: 0.7) (latest release: 0.7)", "0.7", "0.8"),
    ).toThrow(/exactly one recognizable latest-release claim/)
    expect(
      () => assertLatestReleaseClaim(
        "(latest release: 0.7) and the latest release is old",
        "0.7", "0.8"),
    ).toThrow(/exactly one recognizable latest-release claim/)
  })

  test("latest-release guard fails on a wrong claimed version", () => {
    expect(
      () => assertLatestReleaseClaim(
        "(latest release: 0.8)", "0.7", "0.8"),
    ).toThrow(/expected published version 0\.7/)
  })

  test("latest-release guard checks secondary mentions in a surface", () => {
    const primary = "(latest release: 0.7; 0.8 is unreleased, pending publication)"
    // Agreeing secondary mentions, in each checked shape, pass.
    expect(assertLatestReleaseClaim(
      `${primary} The latest published release is **0.7**; ` +
      `install the latest published\n0.7 tarball; 0.7 is the latest ` +
      `published; 0.8 is unreleased until then.`,
      "0.7", "0.8", "docs/EXAMPLE.md",
    )).toBe("0.7")
    // A stale secondary mention fails even with a correct primary:
    // this is the flip that updates only the recognizable claim.
    for (const stale of [
      `${primary} The latest published release is **0.6**.`,
      `${primary} install the latest published 0.6 tarball.`,
      `${primary} 0.6 is the latest published.`,
      `${primary} 0.9 is unreleased.`,
    ]) {
      expect(
        () => assertLatestReleaseClaim(stale, "0.7", "0.8", "docs/EXAMPLE.md"),
        stale,
      ).toThrow(/docs\/EXAMPLE\.md:\d+:/)
    }
    // An unreleased mention left behind after the flip fails.
    expect(
      () => assertLatestReleaseClaim(
        "(latest release: 0.8) 0.8 is unreleased until then.",
        "0.8", "0.8", "docs/EXAMPLE.md"),
    ).toThrow(/unreleased mention names 0\.8/)
    // The flipped secondary state passes with the flipped primary.
    expect(assertLatestReleaseClaim(
      "(latest release: 0.8) The latest published release is **0.8**.",
      "0.8", "0.8", "docs/EXAMPLE.md",
    )).toBe("0.8")
  })

  test("latest-release guard allows explicitly historical mentions", () => {
    const primary = "(latest release: 0.7; 0.8 is unreleased, pending publication)"
    expect(assertLatestReleaseClaim(
      `${primary} Latest release at that date was 0.2. ` +
      `At that checkpoint the latest release was 0.2 (historical).`,
      "0.7", "0.8", "docs/EXAMPLE.md",
    )).toBe("0.7")
    // The same old version without the historical marker fails.
    expect(
      () => assertLatestReleaseClaim(
        `${primary} The latest release was 0.2.`,
        "0.7", "0.8", "docs/EXAMPLE.md"),
    ).toThrow(/secondary latest-release mention names 0\.2/)
  })

  test("latest-release guard fails on a bare uncheckable mention", () => {
    expect(
      () => assertLatestReleaseClaim(
        "(latest release: 0.7) The latest release is old.",
        "0.7", "0.8", "docs/EXAMPLE.md"),
    ).toThrow(/unrecognized latest-release mention/)
    // A generic mechanism reference names no version, cannot go
    // stale at a flip, and is allowed.
    expect(assertLatestReleaseClaim(
      "(latest release: 0.7) It checks the repository's latest " +
      "release, downloads that release's tarball, and verifies it.",
      "0.7", "0.8", "docs/EXAMPLE.md",
    )).toBe("0.7")
    expect(
      () => assertLatestReleaseClaim(
        "No version claim here.", "0.7", "0.8", "docs/EXAMPLE.md"),
    ).toThrow(/docs\/EXAMPLE\.md: must carry exactly one recognizable/)
  })

  test("latest released CHANGELOG section is the display version", () => {
    expect(changelogSections.length).toBeGreaterThan(0)
    expect(changelogSections[0]).toBe(display)
  })

  test("CHANGELOG release sections descend with none missing", () => {
    const unique = [...new Set(changelogSections)]
    for (let i = 1; i < unique.length; i++) {
      const [prevMaj, prevMin] = tuple(unique[i - 1])
      const [maj, min] = tuple(unique[i])
      expect(cmp(unique[i], unique[i - 1]),
        `${unique[i]} after ${unique[i - 1]}`).toBeLessThan(0)
      if (maj === prevMaj) {
        // Same major: minors step down by exactly one, so a shipped
        // release can never silently lose its section (the 0.3 gap).
        expect(prevMin - min,
          `missing section between ${unique[i - 1]} and ${unique[i]}`).toBe(1)
      } else {
        expect(prevMaj - maj,
          `major jump ${unique[i - 1]} -> ${unique[i]}`).toBe(1)
      }
    }
  })
})
