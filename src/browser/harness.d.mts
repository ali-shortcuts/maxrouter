import type { SiteId } from "../../dist/config.js";
export interface HarnessTool { type: "function"; function: { name: string; description?: string; parameters: Record<string, unknown> } }
export interface HarnessToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export type HarnessMessage =
  | { role: "system" | "developer" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: HarnessToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string; name?: string; is_error?: boolean }
export interface HarnessIdentity { site: SiteId; agent: string; conversationId: string }
/**
 * Multi-account selector (docs/ACCOUNTS.md): the stable account ID
 * from the accounts list; omit to select the site's active account.
 * Only meaningful when the harness was constructed with an
 * accountRegistry; model IDs are then account-scoped ui3- ids.
 */
export type HarnessAccountSelector = string;
export interface HarnessAccount {
  accountId: string; label: string; slot: number; active: boolean;
}
export interface HarnessAccountEntry extends HarnessAccount {
  enabled: boolean;
  state: "connected" | "not-connected" | "needs-sign-in" | "disabled" | "unknown";
  providerRoute: string; legacyRoute: string | null;
  displayName: string; mcpAccount: string | null;
  readiness: HarnessReadiness & { account: Record<string, unknown> };
  lastDiscoveryError: HarnessDiscoveryError | null;
}
export type HarnessToolChoice = "auto" | "none" | "required"
  | { type: "function"; function: { name: string } }
  | { type: "function"; name: string };
export interface HarnessChat extends HarnessIdentity {
  account?: HarnessAccountSelector;
  model: string; messages: HarnessMessage[]; tools?: HarnessTool[];
  toolChoice?: HarnessToolChoice;
  /** Accepted for host compatibility; calls are always sequential, one per turn. */
  parallelToolCalls?: boolean;
  /** Routing hints only (Arena section/intent/explicit owner choice
   * under `maxrouter`); validated at the dispatch boundary, unknown
   * values fail closed. Bounded plain object. */
  metadata?: Record<string, unknown>;
}
/** Arena routing decision at the dispatch boundary. A switch/fallback
 * is announced here and happens only between turns; dispatchAllowed
 * false means nothing was dispatched and no section/model substituted. */
export interface HarnessArenaRouting {
  action: "stay" | "switch" | "fail-closed";
  code: string | null; targetSection: string | null;
  dispatchAllowed: boolean; substitution: string;
  announcement: string | null;
  sectionSwitch?: {
    state: string; from: string | null; to: string | null;
    announced: boolean; fixture: boolean;
  };
}
/** Verified scoped catalogue identity (recomputed from the row scope;
 * absent when the row proves none). Arena tool claims require a
 * named Chat+Text/Code identity; other sections/router labels are
 * capped below L4 with no owner opt-in. */
export interface HarnessCatalogueIdentity {
  site: SiteId; mode: string | null; modality: string | null;
  provider: string | null; kind: "named" | "router";
  accountId?: string;
}
/**
 * The one tool bridge offered: sequential text markers, host executes.
 * Website models have no native tool calling or streaming here.
 */
export interface HarnessToolBridge {
  type: "text-marker-sequential"; kind: "text-marker"; mode: "sequential";
  native: false; parallel: false; maxCallsPerTurn: 1; hostExecutes: true;
}
export const TOOL_BRIDGE: Readonly<HarnessToolBridge>;
/**
 * Structured tested flags from the tiered model-test protocol
 * (L0 Listed .. L5 Coding loop). A flag is true only when that tier
 * was proven, unexpired, for the exact identity key. Level -1 is the
 * untested baseline: discovery alone claims nothing.
 */
export interface HarnessTested {
  level: number; listed: boolean; selectable: boolean; answers: boolean;
  continues: boolean; toolMarker: boolean; codingLoop: boolean;
  toolCallClaim: boolean; codingAgentClaim: boolean;
  repairAssisted: boolean; expiresAt: number | null;
  /** Recorded L4 marker failure (only below L4); outranks opt-in. */
  failed?: boolean;
}
export interface HarnessCapabilities {
  textOnly: true; nativeTools: false; nativeStreaming: false;
  /** Explicit, never omitted: true only on validated L4+ flags for
   *  the exact identity; a per-model owner opt-in rides the model
   *  row (toolOptIn), never upgraded here. */
  tool_call: boolean;
  toolBridge: HarnessToolBridge;
  /** Exact-identity flags where an identity was supplied; the
   *  all-false baseline where none was (no site-wide claim). */
  tested: HarnessTested;
}
/** Sanitized discovery failure. Codes/timestamps only, never detail. */
export interface HarnessDiscoveryError {
  code: string; site: SiteId; operation: "models";
  at: number | null; automaticRetry: false;
}
export interface HarnessResult {
  text: string; conversationId: string; cached: boolean;
  account?: HarnessAccount;
  toolCall?: HarnessToolCall;
  arenaRouting?: HarnessArenaRouting;
  toolBridge: HarnessToolBridge; capabilities: HarnessCapabilities;
}
export type HarnessConnections = Partial<Record<SiteId, string>>;
export const MAX_HARNESS_CALLS: 32;
export const MODEL_TEST_TIERS: ReadonlyArray<Readonly<{
  level: number; id: string; label: string;
}>>;
/** Exact model-test identity. Auth is explicit; Arena requires
 *  mode+modality, G4F requires provider. */
export interface HarnessModelIdentity {
  site: SiteId; model: string; auth: "guest" | "signed-in";
  mode?: string; modality?: string; provider?: string | null;
}
export interface HarnessModelTestInput extends HarnessModelIdentity {
  account?: HarnessAccountSelector;
  /** Highest tier to prove (default 1, dispatch-free). */
  upTo?: number;
  /** Run one tier instead; cannot skip ahead of the proven claim. */
  level?: number;
}
export interface HarnessModelTestTierResult {
  level: number; tierId: string;
  status: "pass" | "fail" | "blocked"; code: string | null;
  dispatched: boolean; evidence: Record<string, unknown> | null;
}
export interface HarnessModelTestResult {
  site: SiteId;
  account?: HarnessAccount;
  key: { site: SiteId; mode: string; modality: string;
    provider: string | null; model: string; auth: "guest" | "signed-in" };
  keyId: string;
  status: "pass" | "fail" | "blocked"; code: string | null;
  dispatched: boolean; results: HarnessModelTestTierResult[];
  claim: Record<string, unknown>;
  tested: HarnessTested; capabilities: HarnessCapabilities;
  lastDiscoveryError: HarnessDiscoveryError | null;
  missingProbeMethods?: string[]; causeCode?: string;
  /** Durable claim-file outcome; persisted:false names why not. */
  claimPersistence?: { persisted: boolean; code?: string };
}
/** Model-tests probe interface (see src/browser/model-tests.mjs).
 *  A probe that cannot prove a field reports it false/absent. */
export interface HarnessModelTestProbe {
  listModels?: (key: HarnessModelTestResult["key"]) => Promise<unknown>;
  selectModel?: (key: HarnessModelTestResult["key"]) => Promise<unknown>;
  sendTurn?: (request: Record<string, unknown>) => Promise<unknown>;
  sendToolResult?: (request: Record<string, unknown>) => Promise<unknown>;
  runCodingLoop?: (request: Record<string, unknown>) => Promise<unknown>;
}
export interface HarnessCheckpointStatus {
  checkpointId: string | null; site: SiteId; modelId: string | null;
  phase: string | null; sequence: number | null;
  resumable: boolean; expired: boolean;
  createdAt: number | null; updatedAt: number | null;
  expiresAt: number | null; parentCheckpointId: string | null;
  pendingToolCall: { name: string } | null;
  history: { messageCount: number | null; answerCount: number | null } | null;
  lastErrorCode: string | null;
  stall: HarnessStall | null;
}
export interface HarnessStall {
  kind: string; atPhase: string; dispatchState: string;
  since: number | null; deadline: number | null;
}

/**
 * Per-model readiness (doctor modelReadiness): proven tier, map state,
 * whether tool_call is advertised and why, and exactly one next
 * action. tool_call is advertised only on unexpired L4+ proof for the
 * exact identity ("l4-proven") or a live owner tool opt-in for that
 * exact scoped identity ("opt-in-enabled", labelled untested, never
 * a tier claim); a missing/invalid map overrides both. When tools
 * are not offered for an exact ui2- identity, nextAction may carry
 * the toolOptIns configExample that owner-enables them untested.
 */
export interface HarnessReadiness {
  site: SiteId; model: string | null; auth: "guest" | "signed-in" | null;
  mode?: string; modality?: string; provider?: string;
  identityExact: boolean;
  tier: { level: number; id: string; label: string; display: string;
    expiresAt: number | null };
  toolCall: { advertised: boolean; reason: string; detail: string };
  map: { state: "ready" | "picker-missing" | "missing" | "invalid" | "unknown" | "candidate";
    chatReady: boolean; pickerReady: boolean; missing: string[];
    error: string | null; candidateDriver?: string };
  nextAction: { id: string; summary: string; command?: string;
    steps: string[];
    configExample?: { sites: Record<string, { toolOptIns: Array<{
      modelId: string; acknowledged: "enable tools (untested)";
      issuedAt: number; expiresAt: number }> }> } };
}
export interface HarnessDiscoveryState {
  state: "discovering" | "failed" | "idle"; partial: boolean;
  site: SiteId; operation: "models"; automaticRetry: false;
  startedAt?: number | null; code?: string; at?: number | null;
}
export interface HarnessStatus {
  site: SiteId; connectionConfigured: boolean; attributed: boolean;
  existingBrowser: boolean; discoveryState: HarnessDiscoveryState;
  account?: HarnessAccount;
  accounts?: HarnessAccountEntry[];
  mappingReady: boolean; candidateDriver: string | null; configError?: string; liveChatVerified: false;
  readiness: HarnessReadiness;
  capabilities: HarnessCapabilities; tested: HarnessTested;
  toolBridge: HarnessToolBridge;
  lastDiscoveryError: HarnessDiscoveryError | null;
  checkpoint: HarnessCheckpointStatus | null;
  stall: (HarnessStall & {
    challengeWaiting: boolean; paused: boolean; resumable: boolean;
    checkpointId: string | null; phase: string | null;
  }) | null;
  checkpoints: { total: number; corrupt: number; expired: number;
    byPhase: Record<string, number> };
}
export interface HarnessStatusInput {
  site: SiteId; account?: HarnessAccountSelector;
  conversationId?: string; agent?: string;
  model?: string; auth?: "guest" | "signed-in";
  mode?: string; modality?: string; provider?: string | null;
}
export interface HarnessSite {
  id: SiteId; name: string; connectionConfigured: boolean;
  existingBrowser: boolean; discoveryState: HarnessDiscoveryState;
  /** Present in account-registry mode: every account of this site. */
  accounts?: HarnessAccountEntry[];
  mappingReady: boolean; candidateDriver: string | null; configError?: string; liveChatVerified: false;
  /** Per-site readiness; no exact model identity, so no tier claim. */
  readiness: HarnessReadiness;
  capabilities: HarnessCapabilities;
  lastDiscoveryError: HarnessDiscoveryError | null;
}
export function connectionsFile(): string;
export function legacyConnectionsFile(): string | null;
export function readHarnessConnections(file?: string): Readonly<HarnessConnections>;
export interface ConnectionSaveResult { cleanupPending: boolean }
export function rememberConnection(site: SiteId, profile: string, file?: string): Promise<ConnectionSaveResult>;
export function forgetConnection(site: SiteId, profile: string, file?: string): Promise<ConnectionSaveResult>;
/** One managed account view (never a profile reference/path). */
export interface HarnessManagedAccount {
  accountId: string; label: string; slot: number;
  enabled: boolean; active: boolean;
  state: "connected" | "not-connected" | "disabled";
  providerRoute: string; displayName: string;
}
export interface HarnessAccountsInput {
  action: "list" | "add" | "rename" | "enable" | "disable"
    | "set-active" | "remove" | "connect";
  site?: SiteId;
  /** Stable account ID (never a label, slot, email or profile). */
  account?: string;
  label?: string; enabled?: boolean;
  /** Required true for remove. */
  confirm?: boolean;
  /** Required for remove: keep or delete the isolated profile. */
  profileDisposition?: "retain" | "delete";
  method?: "browser" | "google" | "cookies" | "cookie-paste";
}
export interface HarnessAccountsResult {
  action: HarnessAccountsInput["action"];
  sites?: Array<{ siteId: SiteId; siteLabel: string;
    accounts: HarnessManagedAccount[] }>;
  account?: HarnessManagedAccount;
  removed?: HarnessManagedAccount;
  profileDisposition?: "retain" | "delete";
  profileDeleted?: boolean; profileRetained?: boolean;
  profileDeletionFailed?: boolean; connectionForgotten?: boolean;
  /** connect: interactive next step; nothing was launched. */
  interactive?: boolean; method?: string;
  cliCommand?: string; hostNextStep?: string; nextStep?: string;
}
export class BrowserHarness {
  constructor(options?: {
    connections?: HarnessConnections;
    runtimeFactory?: (
      site: SiteId, existingBrowser: boolean
    ) => unknown;
    /** Persisted model-test claims to re-seed (exportModelTestClaims). */
    modelTestClaims?: unknown[];
    /** Durable claim file to reseed from and persist to; null/absent
     *  keeps claims in memory only. The shipped factory defaults it
     *  to model-test-claims.json in the shared config directory. */
    modelTestClaimsFile?: string | null;
    /** Host probe supplier; without it (and without a runtime
     *  modelTestProbe) modelTest fails closed as blocked. */
    modelTestProbeFactory?: (
      site: SiteId, profile: string, signal?: AbortSignal
    ) => Promise<HarnessModelTestProbe> | HarnessModelTestProbe;
    checkpointStore?: {
      list: (site: SiteId) => Promise<unknown[]>;
      load: (site: SiteId, checkpointId: string,
        options?: { allowExpired?: boolean }) => Promise<unknown>;
    };
    /**
     * Parsed multi-account registry (src/browser/accounts.mjs).
     * When supplied, calls resolve `account` explicitly (omitted =
     * active), route to that account's isolated profile, and
     * advertise/select only ui3 model ids. Without it the legacy
     * single-connection behaviour is unchanged.
     */
    accountRegistry?: unknown;
    accountLeases?: {
      acquire: (site: SiteId, accountId: string) => { release: () => void };
      isInUse: (site: SiteId, accountId: string) => boolean;
    };
    /** Connection-state seam; default: legacy connection or profile dir exists. */
    accountConnected?: (site: SiteId, account: HarnessAccount & {
      id: string; enabled: boolean; isActive: boolean;
    }) => boolean;
    /** Durable registry store enabling accounts() management. */
    accountStore?: unknown;
  });
  listSites(): HarnessSite[];
  lastDiscoveryError(site: SiteId, account?: HarnessAccountSelector | null): HarnessDiscoveryError | null;
  models(input: { site: SiteId; account?: HarnessAccountSelector;
    auth?: "guest" | "signed-in";
    mode?: string; modality?: string; provider?: string | null },
    signal?: AbortSignal): Promise<{
      site: SiteId;
      account?: HarnessAccount;
      models: Array<{ id: string; name: string;
        /** Explicit on every row: false unless validated L4+ flags
         *  or a live labelled owner opt-in for this exact identity. */
        tool_call: boolean; tested: HarnessTested;
        identity?: HarnessCatalogueIdentity;
        modelTestFlags: HarnessTested; legacyId?: string;
        /** ui2 base of a ui3 id; migration/diagnostic only. */
        baseModelId?: string;
        /** Live config owner tool opt-in for this exact identity
         *  (risk acceptance, labelled untested; never row-supplied,
         *  never over L4 proof or a recorded marker failure). */
        toolOptIn?: { modelId: string;
          acknowledged: "enable tools (untested)";
          issuedAt: number; expiresAt: number } }>;
      capabilities: HarnessCapabilities;
      lastDiscoveryError: null;
    }>;
  chat(input: HarnessChat, signal?: AbortSignal): Promise<HarnessResult>;
  modelTest(input: HarnessModelTestInput,
    signal?: AbortSignal): Promise<HarnessModelTestResult>;
  exportModelTestClaims(): unknown[];
  status(input: HarnessStatusInput, signal?: AbortSignal): Promise<HarnessStatus>;
  closeConversation(input: HarnessIdentity & { account?: HarnessAccountSelector },
    signal?: AbortSignal): Promise<{ closed: boolean; message: string; account?: HarnessAccount }>;
  /** Account management (maxrouter_accounts); strict per-action fields. */
  accounts(input: HarnessAccountsInput,
    signal?: AbortSignal): Promise<HarnessAccountsResult>;
  dispose(): Promise<void>;
}
/**
 * Production harness with the multi-account registry wired in
 * (legacy connections migrate to Account 1 in place; omitted account
 * = active; ui3 model ids). Shared by MCP and the DSH adapter.
 */
export function createAccountBrowserHarness(options?: {
  connections?: HarnessConnections;
  runtimeFactory?: (
      site: SiteId, existingBrowser: boolean
    ) => unknown;
  modelTestClaims?: unknown[];
  /** Defaults to the shared config-dir claim file; null disables. */
  modelTestClaimsFile?: string | null;
  accountRegistryStore?: unknown;
}): Promise<BrowserHarness>;
