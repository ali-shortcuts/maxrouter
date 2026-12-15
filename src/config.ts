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
}
export interface BrowserSiteOptions {
  selectors?: BrowserSelectors;
  channel?: "chrome" | "msedge" | "chromium";
  executablePath?: string;
  timeoutMs?: number;
  maxConversations?: number;
  conversationIdleMs?: number;
  /** How long a probe pauses for a human to solve a site CAPTCHA. */
  captchaWaitMs?: number;
}
export interface BrowserConfig { sites: Partial<Record<SiteId, BrowserSiteOptions>> }
// @ts-ignore The JavaScript runtime is shared with the host and harness entries.
import * as browserRuntime from "../src/browser/config.mjs";
// Explicit signatures keep emitted declarations independent of an untyped .mjs
// re-export, so strict TypeScript consumers do not require allowJs/skipLibCheck.
export const configFile: () => string = browserRuntime.configFile;
export const readBrowserConfig: () => BrowserConfig = browserRuntime.readBrowserConfig;
export const optionsForSite: (site: SiteId, overrides?: BrowserSiteOptions) => BrowserSiteOptions = browserRuntime.optionsForSite;
