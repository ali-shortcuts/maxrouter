#!/usr/bin/env node
// Doctor entry: same CLI, doctor command implied.
process.argv.splice(2, 0, "doctor")
await import("./maxrouter.mjs")
