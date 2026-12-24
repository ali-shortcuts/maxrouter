/** Browser-only public configuration. No endpoint, credential or solver options. */
export type SiteId = "duckai" | "g4f" | "askai" | "t3-chat" | "gemma" | "infinall" | "arena" | "deepseek";
export interface BrowserSelectors {
  composer?: string;
  send?: string;
  newChat?: string;
  assistant?: string;
  busy?: string;
  /** A completion marker INSIDE the new assistant element. */
  done?: string;
  error?: string;
  modelSelect?: string;
  /** Reviewed provider select scoping the model catalogue (G4F); its options are providers, never models. */
  providerSelect?: string;
  modelTrigger?: string;
  modelOptions?: string;
  modelIdAttribute?: string;
  /** Opt-in turn-pair extraction for sites with no user/assistant class split. */
  turnMode?: "assistant" | "turn-pair";
  turn?: string;
  turnAnswer?: string;
  /** Reviewed metadata descendants removed structurally before comparison. */
  turnExclude?: string;
  doneScope?: "answer" | "page";
}
export interface BrowserSiteOptions {
  selectors?: BrowserSelectors;
  /**
   * Browser channel: "chrome" (Google Chrome), "msedge" (Microsoft
   * Edge; exactly this spelling, not "edge") or "chromium" (bundled
   * Chromium). An explicit channel is never silently substituted:
   * doctor warns when that browser is not found. A standard Edge
   * install needs only "msedge", no executablePath.
   */
  channel?: "chrome" | "msedge" | "chromium";
  /**
   * Absolute path to a trusted local browser binary; overrides
   * `channel` when both are set. Relative paths and targets owned
   * by another user or world-writable are refused
   * (INVALID_BROWSER_EXECUTABLE) where POSIX checks apply.
   */
  executablePath?: string;
  /**
   * Per-send observation budget; also the default total active
   * host-turn budget (queue + prep + repair/chunk + generation)
   * when turnTimeoutMs is not set.
   */
  timeoutMs?: number;
  /**
   * Total active host-turn budget in ms, covering queueing,
   * preparation and every internal repair/chunk send together.
   * Human CAPTCHA pause time is credited separately, up to
   * captchaWaitMs in total per turn. Expiry before dispatch is a
   * precise BROWSER_HOST_TURN_TIMEOUT; expiry during generation
   * observation is the precise BROWSER_RESPONSE_TIMEOUT stall
   * diagnostic with the expired budget noted. A dispatched turn
   * is never resent.
   */
  turnTimeoutMs?: number;
  maxConversations?: number;
  conversationIdleMs?: number;
  /** How long a probe pauses for a human to solve a site CAPTCHA. */
  captchaWaitMs?: number;
  /**
   * Owner tool opt-ins: offer host tools to an exact scoped model
   * identity (ui2-…, or ui3-… on an account-bound entry) that has no L4 tool-marker proof. Risk
   * acceptance only — structured toolOptIn state labels it tools
   * untested (owner enabled), no tier is claimed, and expiry/revoke
   * turn it off. Display names stay the exact site label.
   * `acknowledged` must be exactly "enable tools (untested)".
   */
  /**
   * Arena-only reviewed catalogue scope: model identity is scoped
   * by mode/modality, never guessed from page text. Only the exact
   * Chat/Text and Chat/Code shapes are accepted; any other site or
   * shape fails closed. Scope alone never enables Arena chat — a
   * reviewed selector map is still required.
   */
  catalogueScope?: { mode: "Chat"; modality: "Text" | "Code" };
  /**
   * Existing-browser mode is the default: absent or true opens/focuses
   * a site tab in the already-open Chrome/Edge through the reviewed
   * extension bridge (discovery/chat wired for Duck.ai, Gemma AI,
   * Arena and DeepSeek Chat; other sites open their tab and fail
   * closed, and per-account entries fail closed). No cookie paste is
   * used and no cookie/session is read or copied. Only an explicit
   * false opts into the isolated browser profile (a second Chrome
   * window/profile with its Confirm tab/cookie paste).
   */
  existingBrowser?: boolean;
  toolOptIns?: Array<{
    modelId: string;
    acknowledged: "enable tools (untested)";
    issuedAt: number;
    expiresAt: number;
  } | { modelId: string; revoked: true }>;
}
export interface BrowserConfig { sites: Partial<Record<SiteId, BrowserSiteOptions>> }
// @ts-ignore The JavaScript runtime is shared with the host and harness entries.
import * as browserRuntime from "../src/browser/config.mjs";
// Explicit signatures keep emitted declarations independent of an untyped .mjs
// re-export, so strict TypeScript consumers do not require allowJs/skipLibCheck.
export const configFile: () => string = browserRuntime.configFile;
/** MaxRouter config directory (write target); legacy dir is dual-read. */
export const configDir: () => string = browserRuntime.configDir;
export const legacyConfigDir: () => string | null = browserRuntime.legacyConfigDir;
export const legacyConfigFile: () => string | null = browserRuntime.legacyConfigFile;
/**
 * Reads merge legacy under current config. Either file is refused
 * (BROWSER_CONFIG_UNTRUSTED) when it or its directory is a symlink,
 * owned by another user, or world-writable where POSIX
 * ownership/mode checks apply; Windows ACLs are not verified.
 */
export const readBrowserConfig: () => BrowserConfig = browserRuntime.readBrowserConfig;
export const optionsForSite: (site: SiteId, overrides?: BrowserSiteOptions) => BrowserSiteOptions = browserRuntime.optionsForSite;
