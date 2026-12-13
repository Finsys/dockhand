/**
 * Feature flags (env-var gated).
 *
 * The containers & stacks backup feature is ON by default. Set
 * FEAT_BACKUPS_ENABLED=false to disable it on an instance (hides the backup page,
 * every /api/backup/* route, the scheduler recovery, and the backup permission,
 * notification and settings surfaces). Read once at boot.
 *
 * The gate machinery is kept so it can still be switched off. To retire it fully
 * (always on, no opt-out):
 *   1. Delete this flag.
 *   2. Delete the backups gate block in src/hooks.server.ts.
 *   3. Drop `backupsEnabled` from src/routes/+layout.server.ts.
 *   4. Drop the `feature` field / filter on the backups item in app-sidebar.svelte.
 *   5. Drop the BACKUPS_ENABLED guards in src/lib/server/scheduler/index.ts.
 */
export const BACKUPS_ENABLED = process.env.FEAT_BACKUPS_ENABLED !== 'false';

/**
 * API docs (OpenAPI spec + Scalar viewer at /api/docs and /api/docs/ui).
 * Off by default: the docs routes are unauthenticated, so exposing the full
 * API surface is opt-in per instance with FEAT_API_DOCS=true. Read once at boot.
 */
export const API_DOCS_ENABLED = process.env.FEAT_API_DOCS === 'true';

/**
 * Whether git webhooks may be enabled WITHOUT a secret (isolated-network escape hatch).
 * Surfaced to the client so the git-stack form can relax its "secret required" validation
 * to match the server, which gates the same rule via allowSecretlessWebhook(). Read once at
 * boot. Default false: a secret is required.
 */
export const ALLOW_WEBHOOKS_WITHOUT_SECRET = process.env.ALLOW_WEBHOOKS_WITHOUT_SECRET === 'true';

/**
 * Whether logging out also ends the session at the OIDC provider.
 *
 * On by default, because leaving the provider's session open means the next visit
 * signs straight back in without being asked for anything. Set
 * OIDC_END_SESSION=false where a provider's end-session endpoint misbehaves - for
 * instance one that rejects the return address and shows its own error page. The
 * local session is destroyed either way, so turning this off never leaves anybody
 * signed in to Dockhand. Read once at boot.
 */
export const OIDC_END_SESSION = process.env.OIDC_END_SESSION !== 'false';
