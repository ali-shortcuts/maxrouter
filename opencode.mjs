// OpenCode 1.x / Magpie: seven provider functions. OpenCode 2.x loads
// this "./server" entrypoint (verified on 2.6.4, not exports["."]) and
// requires the default {id, setup}; V1 hosts read the named functions
// and ignore the default. Both faces share one implementation, one
// scoped model identity (ui2-…, legacy migrated once with verifiable
// scope) and one capability-honesty projection (index.mjs
// projectModelRecords): untested models say so in their name, the
// tool marker is claimed only on L4 evidence, and tool_call downgrades
// after >=2 consecutive marker failures. Invalid session/agent
// identity fails closed via F11 sentinel headers on both faces, stall
// errors surface a human-needed form with the checkpoint id, and
// auxiliary kinds (compaction included) never become website turns.
export {
  InfinallAuthPlugin, ArenaAuthPlugin, G4FPlugin, AskAIPlugin,
  DuckAIPlugin, GemmaPlugin, T3ChatPlugin
} from "./index.mjs"
export { default } from "./opencode2.mjs"
