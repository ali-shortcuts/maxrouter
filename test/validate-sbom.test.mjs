import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not URL.pathname: on Windows pathname is
// "/D:/a/..." and Node cannot find that module path.
const script = fileURLToPath(
  new URL("../scripts/validate-sbom.mjs", import.meta.url));

function run(sbomText, version = "0.8.0") {
  const dir = mkdtempSync(join(tmpdir(), "maxrouter-sbom-test-"));
  const path = join(dir, "sbom.cyclonedx.json");
  writeFileSync(path, sbomText);
  try {
    const stdout = execFileSync("node", [script, path, version], {
      encoding: "utf8",
    });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status, stderr: String(error.stderr || "") };
  }
}

const valid = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  metadata: {
    component: {
      "bom-ref": "maxrouter@0.8.0",
      type: "library",
      name: "maxrouter",
      version: "0.8.0",
      purl: "pkg:npm/maxrouter@0.8.0",
    },
  },
  components: [{ type: "library", name: "left-pad", version: "1.3.0" }],
};

describe("validate-sbom release gate", () => {
  test("accepts a well-formed CycloneDX SBOM for the release version", () => {
    const result = run(JSON.stringify(valid));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("maxrouter@0.8.0");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses an empty SBOM file", () => {
    const result = run("");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("empty");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses unparseable JSON", () => {
    const result = run("{not json");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not parseable");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses a wrong-identity SBOM the self-updater would reject", () => {
    const wrong = structuredClone(valid);
    wrong.metadata.component.purl = "pkg:npm/other@0.8.0";
    wrong.metadata.component["bom-ref"] = "other@0.8.0";
    const result = run(JSON.stringify(wrong));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("identity");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses a root component name that is not maxrouter even when purl identity matches", () => {
    // npm derives metadata.component.name from the checkout
    // directory name; the release job checks out into a directory
    // named maxrouter, so any other name means the SBOM came from
    // outside the release checkout or from another product.
    const wrong = structuredClone(valid);
    wrong.metadata.component.name = "some-other-checkout";
    const result = run(JSON.stringify(wrong));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "metadata.component name is some-other-checkout, expected maxrouter",
    );
    expect(result.stderr).toContain("next step: regenerate the SBOM");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses a missing root component name", () => {
    const missing = structuredClone(valid);
    delete missing.metadata.component.name;
    const result = run(JSON.stringify(missing));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "metadata.component name is missing or not a plain name, expected maxrouter",
    );
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("does not echo an unprintable root component name into the refusal", () => {
    const hostile = structuredClone(valid);
    hostile.metadata.component.name = "evil\nSBOM valid: forged";
    const result = run(JSON.stringify(hostile));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("missing or not a plain name");
    expect(result.stderr).not.toContain("forged");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses a version mismatch against package.json", () => {
    const result = run(JSON.stringify(valid), "0.9.0");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("expected maxrouter@0.9.0");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses an SBOM with no components", () => {
    const empty = structuredClone(valid);
    empty.components = [];
    const result = run(JSON.stringify(empty));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("components is missing or empty");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default

  test("refuses an SBOM carrying an absolute local path", () => {
    const leaky = structuredClone(valid);
    leaky.components[0].properties = [
      { name: "cdx:npm:package:path", value: "/home/runner/work/maxrouter" },
    ];
    const result = run(JSON.stringify(leaky));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("absolute local path");
  }, 30000); // one real node process; measured 0.9-2.4s at load ~5, lane load ~20-27 exceeds the 5s default
});
