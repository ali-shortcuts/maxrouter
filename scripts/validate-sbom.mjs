// Release gate: refuse to publish an SBOM the self-updater would
// reject on the owner's machine. Mirrors validateSbom() in
// src/browser/self-update.mjs (CycloneDX shape, specVersion,
// metadata.component purl/bom-ref identity maxrouter@<version>,
// component version) and adds publish-side hygiene the updater does
// not check: metadata.component name exactly "maxrouter", a
// non-empty components array, and no absolute local paths or
// credential-shaped strings anywhere in the document. npm derives
// the component name from the checkout directory name (not from
// package.json), and the release job checks out into a directory
// named after this repository (maxrouter) with no path override,
// so a different name here means the SBOM was generated outside
// the release checkout or belongs to another product.
// Usage: node scripts/validate-sbom.mjs <sbom-path> <package-version>
import { readFileSync } from "node:fs";

const [path, version] = process.argv.slice(2);
if (!path || !/^\d+\.\d+\.\d+$/.test(version || "")) {
  console.error("usage: validate-sbom.mjs <sbom-path> <x.y.z version>");
  process.exit(2);
}

let raw;
try {
  raw = readFileSync(path, "utf8");
} catch (error) {
  console.error(`SBOM unreadable at ${path}: ${error.code || error.message}`);
  process.exit(1);
}
if (!raw.trim()) {
  console.error(`SBOM at ${path} is empty; refusing to publish`);
  process.exit(1);
}

let sbom;
try {
  sbom = JSON.parse(raw);
} catch {
  console.error(`SBOM at ${path} is not parseable JSON; refusing to publish`);
  process.exit(1);
}

const component = sbom?.metadata?.component;
const purl = typeof component?.purl === "string" ? component.purl : "";
const bomRef =
  typeof component?.["bom-ref"] === "string" ? component["bom-ref"] : "";
const identity =
  /^pkg:npm\/maxrouter@(.+)$/.exec(purl)?.[1] ??
  /^maxrouter@(.+)$/.exec(bomRef)?.[1];

const problems = [];
if (sbom?.bomFormat !== "CycloneDX") problems.push("bomFormat is not CycloneDX");
if (!/^\d+\.\d+$/.test(sbom?.specVersion || ""))
  problems.push("specVersion is not a CycloneDX x.y version");
if (identity !== version)
  problems.push(
    `metadata.component identity is ${identity || "missing"}, expected maxrouter@${version}`,
  );
if (component?.version !== version)
  problems.push(
    `metadata.component version is ${component?.version || "missing"}, expected ${version}`,
  );
if (component?.name !== "maxrouter") {
  // Echo only a plain name token; the SBOM is untrusted input and
  // its name field must never inject log lines or control bytes.
  const shown =
    typeof component?.name === "string" &&
    /^[A-Za-z0-9._-]{1,64}$/.test(component.name)
      ? component.name
      : "missing or not a plain name";
  problems.push(
    `metadata.component name is ${shown}, expected maxrouter ` +
      `(where: SBOM root component in ${path}; why: npm derives ` +
      `this field from the checkout directory name, so a mismatch ` +
      `means the SBOM was generated outside the maxrouter release ` +
      `checkout or belongs to another product; next step: ` +
      `regenerate the SBOM in the release job, or in a checkout ` +
      `directory named maxrouter, and re-run this gate before ` +
      `publishing)`,
  );
}
if (!Array.isArray(sbom?.components) || sbom.components.length === 0)
  problems.push("components is missing or empty");

// Publish-side hygiene: the SBOM is a public release asset, so it
// must never carry the build machine's filesystem layout or anything
// credential-shaped.
if (/(^|["\s])\/(home|Users|root|tmp|var|private)\//.test(raw))
  problems.push("SBOM contains an absolute local path");
if (/[A-Za-z]:\\(Users|Windows|Program Files)\\/.test(raw))
  problems.push("SBOM contains an absolute Windows path");
if (
  /(ghp|gho|github_pat)_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(
    raw,
  )
)
  problems.push("SBOM contains a credential-shaped string");

if (problems.length) {
  for (const problem of problems) console.error(`SBOM invalid: ${problem}`);
  process.exit(1);
}
console.log(
  `SBOM valid: CycloneDX ${sbom.specVersion}, maxrouter@${version}, ${sbom.components.length} components`,
);
