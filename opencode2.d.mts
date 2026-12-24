// OpenCode 2.x face: default { id, setup } plus testable helpers.
export interface MaxRouterServerPlugin {
  id: string
  setup: (ctx: unknown) => Promise<() => Promise<void>>
}
declare const plugin: MaxRouterServerPlugin
export default plugin
export declare function setup(ctx: unknown, mod?: unknown, options?: Record<string, unknown>): Promise<() => Promise<void>>
export declare function modelsFrom(list: unknown, providerID: string, now?: number, expectedAccountId?: string | null): Array<Record<string, unknown>>
export declare function pluginsOf(mod: unknown): Array<(...args: unknown[]) => unknown>
export declare function optionsFor(authID: string, options: unknown): Record<string, unknown>
export declare function wrapFetch(next: unknown, base: unknown, options: () => Promise<Record<string, unknown>>): (...args: unknown[]) => Promise<unknown>
export declare function credentialOf(methodID: string, result: unknown): Record<string, unknown>
