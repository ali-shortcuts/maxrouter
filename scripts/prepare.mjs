#!/usr/bin/env node
// prepare guard: build when the TypeScript compiler is installed (local dev
// and git-dependency installs), skip when a complete prebuilt dist/ already
// ships in the package (release tarball consumers install with --omit=dev,
// so tsc is absent and an unguarded `npm run build` fails rc127), and fail
// loudly with the exact cause when neither is available instead of
// shipping broken.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), ".."));
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
const tscCommand = "node node_modules/typescript/bin/tsc -p tsconfig.json";
const dist = join(root, "dist");
// dist/ existing is not proof of a complete build, and neither is an
// entry file that exists but is empty or truncated to zero bytes.
// Require every entry point the package surface declares in
// package.json (./plugin and ./config, plus the top-level types) to be
// a non-empty regular file.
const distEntries = ["plugin.js", "plugin.d.ts", "config.js", "config.d.ts"];

function fail(detail, why, nextStep, exitCode = 1) {
  console.error(
    `maxrouter prepare failed: ${detail} ` +
      `Why: ${why} ` +
      "Where: scripts/prepare.mjs (npm prepare). " +
      `Next step: ${nextStep}`,
  );
  process.exit(exitCode);
}

function failNoBuild(detail) {
  fail(
    detail,
    "this install has neither devDependencies nor the shipped build output, so the package cannot be built or used as-is.",
    "run `npm install` including devDependencies in a source checkout, or install the published release tarball (maxrouter-0.8.tgz) which ships dist/.",
  );
}

function failBuild(detail, exitCode = 1) {
  fail(
    detail,
    `the TypeScript build command \`${tscCommand}\` did not produce a complete dist/, so the package cannot be used as-is; any compiler output above is the underlying cause.`,
    "fix the compiler error above, or if the compiler installation itself is damaged run `npm install` including devDependencies to restore node_modules/typescript, then rerun the install.",
    exitCode,
  );
}

// Exact problems with the declared dist/ entry points, or [] when the
// build output is complete. Missing, non-regular and empty entries are
// named individually so the failure says precisely what is wrong.
function distProblems() {
  const problems = [];
  for (const entry of distEntries) {
    let stats;
    try {
      stats = statSync(join(dist, entry));
    } catch (error) {
      problems.push(
        error && error.code === "ENOENT"
          ? `dist/${entry} is missing`
          : `dist/${entry} could not be inspected (${(error && (error.code || error.message)) || "unknown error"})`,
      );
      continue;
    }
    if (!stats.isFile()) {
      problems.push(`dist/${entry} is not a regular file`);
    } else if (stats.size === 0) {
      problems.push(`dist/${entry} is empty`);
    }
  }
  return problems;
}

let tscStats = null;
try {
  tscStats = statSync(tsc);
} catch (error) {
  if (!error || error.code !== "ENOENT") {
    failBuild(
      `the TypeScript compiler at node_modules/typescript/bin/tsc could not be inspected (${(error && (error.code || error.message)) || "unknown error"}).`,
    );
  }
}

if (tscStats) {
  if (!tscStats.isFile() || tscStats.size === 0) {
    failBuild(
      `the TypeScript compiler at node_modules/typescript/bin/tsc is ${tscStats.isFile() ? "empty" : "not a regular file"}, so \`${tscCommand}\` cannot run.`,
    );
  }
  const result = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json")], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) {
    failBuild(
      `the TypeScript compiler could not be started with \`${tscCommand}\` (${result.error.code || result.error.message}).`,
    );
  }
  if (result.status === null) {
    failBuild(
      `the TypeScript compiler was terminated by signal ${result.signal || "unknown"} before finishing \`${tscCommand}\`.`,
    );
  }
  if (result.status !== 0) {
    failBuild(
      `the TypeScript compiler exited with code ${result.status} running \`${tscCommand}\`.`,
      result.status,
    );
  }
  const problems = distProblems();
  if (problems.length > 0) {
    failBuild(
      `the TypeScript compiler exited with code 0 running \`${tscCommand}\` but dist/ is incomplete (${problems.join("; ")}).`,
    );
  }
  process.exit(0);
}

let distState = "missing";
try {
  distState = statSync(dist).isDirectory() ? "present" : "not-a-directory";
} catch (error) {
  if (error && error.code !== "ENOENT") {
    failNoBuild(`the prebuilt dist/ directory could not be inspected (${error.code || error.message}).`);
  }
}

if (distState === "present") {
  const problems = distProblems();
  if (problems.length === 0) {
    console.log(
      "maxrouter prepare: TypeScript compiler not installed and prebuilt dist/ is present; skipping build (release tarball install).",
    );
    process.exit(0);
  }
  failNoBuild(
    `no TypeScript compiler at node_modules/typescript/bin/tsc and dist/ is incomplete (${problems.join("; ")}; non-empty dist/plugin.js, dist/plugin.d.ts, dist/config.js and dist/config.d.ts are all required).`,
  );
}

failNoBuild(
  distState === "not-a-directory"
    ? "no TypeScript compiler at node_modules/typescript/bin/tsc and dist exists but is not a directory."
    : "no TypeScript compiler at node_modules/typescript/bin/tsc and no prebuilt dist/ directory.",
);
