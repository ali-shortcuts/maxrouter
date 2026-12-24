import { readFileSync, writeFileSync, rmSync } from "node:fs"

// Exactly two forms: no arguments (generate) or --clean (remove the
// generated file, the postpack step). Anything else — a typo'd flag,
// --clean combined with extra arguments, a stray positional — is a
// usage error, never silently treated as generate or clean: a
// mistyped postpack must not leave a stale generated version file
// behind while reporting success.
const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && args[0] !== "--clean")) {
  console.error("USAGE_ERROR: build-version takes no arguments (generate) or exactly --clean (remove the generated version file).")
  process.exit(2)
}
const output = new URL("../src/core/version.generated.mjs", import.meta.url)
if (args[0] === "--clean") {
  rmSync(output, { force: true })
} else {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  writeFileSync(output, `export default ${JSON.stringify(version)}\n`)
}
