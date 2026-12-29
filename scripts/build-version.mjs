import { readFileSync, writeFileSync, rmSync, readdirSync, existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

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
const root = fileURLToPath(new URL("../", import.meta.url))
if (args[0] === "--clean") {
  rmSync(output, { force: true })
  // T10: postpack also removes dist/ so no stale build output
  // survives into the next pack or checkout state.
  rmSync(join(root, "dist"), { recursive: true, force: true })
} else {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  writeFileSync(output, `export default ${JSON.stringify(version)}\n`)
  // T10: tsc never deletes outputs for removed/renamed sources,
  // and package.json ships all of dist/. Prune every dist file
  // that is not a current tsc output of a src/**/*.ts source, so
  // a stale file can never ride the tarball.
  const dist = join(root, "dist")
  if (existsSync(dist)) {
    const expected = new Set()
    const walkSrc = (dir, rel) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) walkSrc(join(dir, entry.name), `${rel}${entry.name}/`)
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
          const base = `${rel}${entry.name.slice(0, -3)}`
          for (const suffix of [".js", ".js.map", ".d.ts", ".d.ts.map"])
            expected.add(base + suffix)
        }
      }
    }
    walkSrc(join(root, "src"), "")
    const prune = (dir, rel) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          prune(path, `${rel}${entry.name}/`)
          if (readdirSync(path).length === 0) rmSync(path, { recursive: true, force: true })
        } else if (!expected.has(rel + entry.name)) {
          rmSync(path, { force: true })
        }
      }
    }
    prune(dist, "")
  }
}
