/** Browser-only public configuration. No endpoint, credential or solver options. */
export type SiteId = "duckai" | "g4f" | "askai" | "t3-chat" | "gemma" | "infinall" | "arena";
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
  channel?: "chrome" | "msedge" | "chromium";
  /**
   * Absolute path to a trusted local browser binary. Relative paths
   * and targets owned by another user or world-writable are
   * refused (INVALID_BROWSER_EXECUTABLE) where POSIX checks apply.
   */
  executablePath?: string;
  timeoutMs?: number;
  maxConversations?: number;
  conversationIdleMs?: number;
  /** How long a probe pauses for a human to solve a site CAPTCHA. */
  captchaWaitMs?: number;
  /**
   * Owner tool opt-ins: offer host tools to an exact scoped model
   * identity (ui2-…, or ui3-… on an account-bound entry) that has no L4 tool-marker proof. Risk
   * acceptance only — the model is labelled "tools untested (owner
   * enabled)", no tier is claimed, and expiry/revoke turn it off.
   * `acknowledged` must be exactly "enable tools (untested)".
   */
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
