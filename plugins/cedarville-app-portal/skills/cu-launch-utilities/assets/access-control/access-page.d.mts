/**
 * Mounts the app-local Access UI. Every API read/write must authorize the current
 * access administrator on the server. GET /api/access-control may advertise
 * directoryLookupEnabled: true and return groups: { objectId, name }[] plus appId.
 * When enabled, the UI POSTs { kind, query } with its session-bound CSRF token to
 * /api/access-control/lookup and accepts version 1, tenant-bound directory results.
 * Lookup only discovers candidates; explicit Add, review and confirmation are
 * required before the existing policy PUT grants access.
 */
export function mountAccessPage(root: HTMLElement, options?: { fetchImpl?: typeof fetch }): {
  ready: Promise<void>;
  destroy(): void;
};
