// v1.0.12
import '$lib/server/crash-guard.js';
import '$lib/server/dns-dispatcher.js';
import { initDatabase, hasAnyUser } from '$lib/server/db';
import { startSubprocesses, stopSubprocesses } from '$lib/server/subprocess-manager';
import { startScheduler } from '$lib/server/scheduler';
import { isAuthEnabled, validateSession, SESSION_COOKIE } from '$lib/server/auth';
import { validateApiToken } from '$lib/server/api-tokens';
import { requestContext } from '$lib/server/request-context';
import { setServerStartTime } from '$lib/server/uptime';
import { checkLicenseExpiry, getHostname } from '$lib/server/license';
import { initCryptoFallback } from '$lib/server/crypto-fallback';
import { detectHostDataDir } from '$lib/server/host-path';
import { listContainers, removeContainer } from '$lib/server/docker';
import { migrateCredentials } from '$lib/server/encryption';
import { validateStacksDirAtStartup } from '$lib/server/stacks';
import { gzipSync } from 'node:zlib';
import { rmSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';
import type { HandleServerError, Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { base } from '$app/paths';
import { sequence } from '@sveltejs/kit/hooks';
import { startRssTracker, stopRssTracker, rssBeforeOp, rssAfterOp } from '$lib/server/rss-tracker';
import { getClientIp } from '$lib/server/client-ip';
import { isPublicPath } from '$lib/server/public-paths-core';
import { isForbiddenCrossOrigin, isCsrfExemptPath, parseTrustedOrigins, csrfOriginCheckDisabled } from '$lib/server/csrf-origin-core';
import { frameProtectionEnabled } from '$lib/server/frame-protection-core';
import { evaluateExposure } from '$lib/server/exposure-warning';
import { METRICS_PUBLIC } from '$lib/server/metrics';
import { BACKUPS_ENABLED, API_DOCS_ENABLED } from '$lib/server/features';
// Side-effect import: installs globalThis.__authenticateWsUpgrade and
// globalThis.__canAccessEnvForUser used by the raw WS upgrade handlers in
// server.js / vite.config.ts to authenticate /api/containers/*/exec.
import '$lib/server/ws-auth';

// Content types worth compressing
const COMPRESSIBLE_TYPES = [
	'application/json',
	'text/html',
	'text/plain',
	'text/css',
	'application/javascript',
	'text/javascript',
	'application/xml',
	'text/xml',
	'image/svg+xml'
];

// Minimum response size to bother compressing (1KB)
const MIN_COMPRESS_SIZE = 1024;

function shouldCompress(request: Request, response: Response): boolean {
	const acceptEncoding = request.headers.get('accept-encoding') || '';
	if (!acceptEncoding.includes('gzip')) return false;

	if (response.headers.has('content-encoding')) return false;

	const contentType = response.headers.get('content-type') || '';
	if (contentType.includes('text/event-stream')) return false;
	if (contentType.includes('octet-stream')) return false;
	if (contentType.startsWith('image/') && !contentType.includes('svg')) return false;

	const isCompressible = COMPRESSIBLE_TYPES.some(type => contentType.includes(type));
	if (!isCompressible) return false;

	const contentLength = response.headers.get('content-length');
	if (contentLength && parseInt(contentLength) < MIN_COMPRESS_SIZE) return false;

	return true;
}

async function compressResponse(request: Request, response: Response): Promise<Response> {
	if (!shouldCompress(request, response)) return response;

	const body = await response.arrayBuffer();
	if (body.byteLength < MIN_COMPRESS_SIZE) return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers
	});

	const gzipBefore = rssBeforeOp();
	const compressed = gzipSync(new Uint8Array(body));
	rssAfterOp('gzip', gzipBefore);

	const headers = new Headers(response.headers);
	headers.set('content-encoding', 'gzip');
	headers.set('vary', 'Accept-Encoding');
	headers.delete('content-length');

	return new Response(compressed, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

// Cleanup orphaned scanner version containers from previous runs
async function cleanupOrphanedScannerContainers() {
	try {
		const containers = await listContainers(true);
		const orphaned = containers.filter(c =>
			c.name?.startsWith('dockhand-grype-version-') ||
			c.name?.startsWith('dockhand-trivy-version-')
		);
		for (const c of orphaned) {
			try {
				await removeContainer(c.id, true);
			} catch { /* ignore */ }
		}
		if (orphaned.length > 0) {
			console.log(`[Startup] Cleaned up ${orphaned.length} orphaned scanner containers`);
		}
	} catch (error) {
		// Silently ignore - Docker may not be available yet or no containers to clean
	}
}

// License expiry check interval (24 hours)
const LICENSE_CHECK_INTERVAL = 86400000;

// HMR guard for license check interval
declare global {
	var __licenseCheckInterval: ReturnType<typeof setInterval> | undefined;
}

// Initialize database on server start (synchronous with SQLite)
let initialized = false;

if (!initialized) {
	try {
		// Initialize crypto fallback first (detects old kernels and logs status)
		initCryptoFallback();

		// Cleanup orphaned TLS temp directories from previous crashes
		const dataDir = process.env.DATA_DIR || './data';
		const tmpDir = join(dataDir, 'tmp');
		if (existsSync(tmpDir)) {
			try {
				const entries = readdirSync(tmpDir);
				for (const entry of entries) {
					if (entry.startsWith('tls-')) {
						const path = join(tmpDir, entry);
						try {
							rmSync(path, { recursive: true, force: true });
							console.log(`[Startup] Cleaned orphaned TLS temp dir: ${entry}`);
						} catch { /* ignore */ }
					}
				}
			} catch { /* ignore */ }
		}

		setServerStartTime(); // Track when server started
		initDatabase();
		validateStacksDirAtStartup();

		// Migrate plain text credentials to encrypted storage.
		// This also handles key rotation if ENCRYPTION_KEY env var differs from the
		// key file. Rotation flips the in-memory key while re-encrypting rows, so
		// anything that decrypts credentials (the scheduler's backups, subprocesses)
		// must not run until this settles — gate them on this promise below.
		const credentialsReady = migrateCredentials().catch(err => {
			console.error('[Startup] Failed to migrate credentials:', err);
		});

		// Log hostname for license validation (set by entrypoint in Docker, or os.hostname() outside)
		console.log('Hostname for license validation:', getHostname());

		// Detect host data directory for path translation
		// This allows Dockhand to translate container paths to host paths for compose volume mounts
		detectHostDataDir().then(hostPath => {
			if (hostPath) {
				console.log(`[Startup] Host data directory detected: ${hostPath}`);
			} else {
				console.warn('[Startup] Could not detect host data path.');
				console.warn('[Startup] Git stacks with relative volume paths may not work correctly.');
				console.warn('[Startup] Consider setting HOST_DATA_DIR or using matching volume paths (-v /app/data:/app/data)');
			}
		}).catch(err => {
			console.error('[Startup] Failed to detect host data directory:', err);
		});
		// Cleanup orphaned scanner containers from previous runs (non-blocking).
		cleanupOrphanedScannerContainers().catch(err => {
			console.error('Failed to cleanup orphaned scanner containers:', err);
		});
		// Warn once at startup if this instance is listening beyond localhost with auth
		// off and the Docker socket writable - the config that makes it one request from
		// host takeover. The UI shows the same warning; this covers headless operators.
		evaluateExposure(process.env.HOST || '0.0.0.0').then(warn => {
			if (warn) {
				console.warn('[SECURITY] Dockhand is listening beyond localhost with authentication disabled and the Docker socket mounted read-write. If this instance is reachable from the internet, enable authentication (Settings > Authentication) or keep Dockhand behind a firewall or VPN.');
			}
		}).catch(() => { /* best-effort */ });
		// Start background subprocesses and the scheduler only AFTER credential
		// migration/rotation has settled, so a scheduled backup can't decrypt a
		// destination password mid-rotation (new key against old-key ciphertext).
		credentialsReady.then(() => {
			startSubprocesses().catch(err => {
				console.error('Failed to start background subprocesses:', err);
			});
			startScheduler(); // Start unified scheduler for auto-updates and git syncs (async)
		});
		startRssTracker(); // Start RSS memory tracking (no-op unless MEMORY_MONITOR=true)

		// Check license expiry on startup and then daily (with HMR guard)
		checkLicenseExpiry().catch(err => {
			console.error('Failed to check license expiry:', err);
		});
		if (!globalThis.__licenseCheckInterval) {
			globalThis.__licenseCheckInterval = setInterval(() => {
				checkLicenseExpiry().catch(err => {
					console.error('Failed to check license expiry:', err);
				});
			}, LICENSE_CHECK_INTERVAL);
		}

		// Graceful shutdown handling
		const shutdown = async () => {
			console.log('[Server] Shutting down...');
			stopRssTracker();
			await stopSubprocesses();
			process.exit(0);
		};
		process.on('SIGTERM', shutdown);
		process.on('SIGINT', shutdown);

		initialized = true;
	} catch (error) {
		console.error('Failed to initialize database:', error);
	}
}

// Bearer token auth failure rate limiting (per IP, 5-minute cooldown after 10 failures)
const bearerFailCounts = new Map<string, { count: number; firstFail: number }>();
const BEARER_FAIL_WINDOW_MS = 60_000; // 1-minute sliding window
const BEARER_FAIL_MAX = 15; // max failures per window
const BEARER_COOLDOWN_MS = 5 * 60 * 1000; // 5-minute cooldown after exceeding limit
const bearerCooldowns = new Map<string, number>(); // IP → cooldown-until timestamp

// Periodic cleanup
setInterval(() => {
	const now = Date.now();
	for (const [ip, until] of bearerCooldowns) {
		if (now > until) bearerCooldowns.delete(ip);
	}
	for (const [ip, entry] of bearerFailCounts) {
		if (now - entry.firstFail > BEARER_FAIL_WINDOW_MS) bearerFailCounts.delete(ip);
	}
}, BEARER_COOLDOWN_MS).unref?.();

function recordBearerFailure(ip: string): void {
	const now = Date.now();
	const entry = bearerFailCounts.get(ip);
	if (!entry || now - entry.firstFail > BEARER_FAIL_WINDOW_MS) {
		bearerFailCounts.set(ip, { count: 1, firstFail: now });
		return;
	}
	entry.count++;
	if (entry.count >= BEARER_FAIL_MAX) {
		bearerCooldowns.set(ip, now + BEARER_COOLDOWN_MS);
		bearerFailCounts.delete(ip);
	}
}

function isBearerRateLimited(ip: string): boolean {
	const until = bearerCooldowns.get(ip);
	if (!until) return false;
	if (Date.now() > until) {
		bearerCooldowns.delete(ip);
		return false;
	}
	return true;
}

// True only for real static files. API routes are never static, even when a path
// ends in an asset-like extension (a route parameter can), so they always go through
// the normal request handling below.
function appPath(pathname: string): string {
	return base && pathname.startsWith(base) ? pathname.slice(base.length) || '/' : pathname;
}

function isStaticAsset(pathname: string): boolean {
	if (pathname.startsWith('/api/')) return false;
	return pathname.startsWith('/_app/') ||
		pathname.startsWith('/favicon') ||
		pathname.endsWith('.webp') ||
		pathname.endsWith('.png') ||
		pathname.endsWith('.jpg') ||
		pathname.endsWith('.svg') ||
		pathname.endsWith('.ico') ||
		pathname.endsWith('.css') ||
		pathname.endsWith('.js');
}

const authHandle: Handle = async ({ event, resolve }) => {
	const path = appPath(event.url.pathname);
	// Skip auth for static assets
	if (isStaticAsset(path)) {
		return resolve(event);
	}

	// BETA GATE — REMOVE WHEN BACKUPS GOES GA (see $lib/server/features.ts).
	// When FEAT_BACKUPS_ENABLED is off, the backup page and every /api/backup/*
	// endpoint 404 as if they don't exist. Single chokepoint so no endpoint can
	// leak; delete this block to remove the gate.
	if (!BACKUPS_ENABLED) {
		const p = path;
		if (p === '/backups' || p.startsWith('/backups/') || p.startsWith('/api/backup/')) {
			return new Response('Not found', { status: 404 });
		}
	}

	// API docs gate (see $lib/server/features.ts). Enforced HERE, not in the
	// docs +page.server load, because the app runs ssr=false so a page load
	// never fires on a cold server render. Single chokepoint covers the spec
	// endpoint and the Scalar viewer.
	if (!API_DOCS_ENABLED) {
		const p = path.replace(/\/$/, '');
		if (p === '/api/docs' || p === '/api/docs/ui') {
			return new Response('Not found', { status: 404 });
		}
	}

	const httpBefore = rssBeforeOp();
	try {
		// Check if auth is enabled
		const authEnabled = await isAuthEnabled();

		// If auth is disabled, allow everything
		if (!authEnabled) {
			event.locals.user = null;
			event.locals.authEnabled = false;
			const ctx = { user: null, authEnabled: false, authMethod: 'none' as const };
			return requestContext.run(ctx, async () => compressResponse(event.request, await resolve(event)));
		}

		// Auth is enabled - check session first
		let user = await validateSession(event.cookies);
		let authMethod: 'cookie' | 'bearer' | 'none' = user ? 'cookie' : 'none';

		// If no session, try Bearer token on API routes (and /metrics, which
		// Prometheus scrapes with a Bearer token when app auth is enabled).
		if (!user && (path.startsWith('/api/') || path === '/metrics')) {
			const authHeader = event.request.headers.get('authorization');
			if (authHeader && authHeader.startsWith('Bearer dh_') && authHeader.length <= 207) {
				const clientIp = getClientIp(event);

				// Rate limit failed Bearer attempts
				if (isBearerRateLimited(clientIp)) {
					return new Response(
						JSON.stringify({ error: 'Too many failed authentication attempts' }),
						{ status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '300' } }
					);
				}

				const token = authHeader.substring(7); // strip "Bearer "
				user = await validateApiToken(token);

				if (user) {
					authMethod = 'bearer';
				} else {
					recordBearerFailure(clientIp);
				}
			}
		}

		event.locals.user = user;
		event.locals.authEnabled = true;

		const ctx = { user, authEnabled: true, authMethod };

		// Public paths don't require authentication
		if (isPublicPath(path, METRICS_PUBLIC)) {
			return requestContext.run(ctx, async () => compressResponse(event.request, await resolve(event)));
		}

		// If not authenticated
		if (!user) {
			// Initial setup only: allow creating the very first account when NO user exists
			// yet (there is no one to authenticate as). Once any account exists, creation
			// goes through the normal authenticated path. Bounding this on any-user (not the
			// Admin role) keeps it from reopening when accounts exist but no admin does.
			const firstRunSetup = !(await hasAnyUser());
			if (firstRunSetup && path === '/api/users' && event.request.method === 'POST') {
				return requestContext.run(ctx, async () => compressResponse(event.request, await resolve(event)));
			}

			// /metrics returns a plain 401 (Prometheus scrape) — never a login redirect.
			if (path === '/metrics') {
				return new Response('Unauthorized', {
					status: 401,
					headers: { 'WWW-Authenticate': 'Bearer' }
				});
			}

			// API routes return 401
			if (path.startsWith('/api/')) {
				return new Response(
					JSON.stringify({ error: 'Unauthorized', message: 'Authentication required' }),
					{
						status: 401,
						headers: { 'Content-Type': 'application/json' }
					}
				);
			}

			// UI routes redirect to login
			const redirectUrl = encodeURIComponent(event.url.pathname + event.url.search);
			redirect(307, `${base}/login?redirect=${redirectUrl}`);
		}

		return requestContext.run(ctx, async () => compressResponse(event.request, await resolve(event)));
	} finally {
		rssAfterOp('http', httpBefore);
	}
};

// Framing protection on content responses: no cross-origin page can embed the UI in a
// frame and overlay it, so a click on the attacker's page cannot be redressed onto a
// Dockhand control. On by default (`DENY` / `frame-ancestors 'none'`); an operator who
// embeds Dockhand in a trusted parent page (a Home Assistant / homelab dashboard iframe)
// opts out with DISABLE_FRAME_PROTECTION. nosniff is unaffected - it stops a response
// being read as a type the server did not send and always applies. These land on
// responses that flow back through resolve(); a thrown redirect/error exit is built by
// SvelteKit outside the hook chain and carries no framable content anyway.
const securityHeaders: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	if (frameProtectionEnabled(process.env.DISABLE_FRAME_PROTECTION)) {
		response.headers.set('X-Frame-Options', 'DENY');
		// Do not clobber a route that set its own CSP (e.g. the icon proxy's sandbox policy
		// over untrusted SVG bytes); only add framing protection where there is none.
		if (!response.headers.has('Content-Security-Policy')) {
			response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
		}
	}
	response.headers.set('X-Content-Type-Options', 'nosniff');
	// Do not leak internal paths (stack/container names in the URL) to an external site via
	// the Referer when a user follows an outbound link, and deny device APIs the UI never uses.
	response.headers.set('Referrer-Policy', 'no-referrer');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	return response;
};

// Cross-site request protection (see csrf-origin-core.ts). Read once at startup: the trusted
// origins are TRUSTED_ORIGINS plus ORIGIN, and DISABLE_CSRF_ORIGIN_CHECK turns the check off.
const CSRF_TRUSTED_ORIGINS = parseTrustedOrigins(process.env.TRUSTED_ORIGINS, process.env.ORIGIN);
const CSRF_ORIGIN_CHECK_DISABLED = csrfOriginCheckDisabled(process.env.DISABLE_CSRF_ORIGIN_CHECK);

const csrfHandle: Handle = async ({ event, resolve }) => {
	const headers = event.request.headers;
	if (
		isForbiddenCrossOrigin({
			method: event.request.method,
			contentType: headers.get('content-type'),
			origin: headers.get('origin'),
			secFetchSite: headers.get('sec-fetch-site'),
			host: headers.get('host'),
			isExemptPath: isCsrfExemptPath(appPath(event.url.pathname)),
			hasSessionCookie: !!event.cookies.get(SESSION_COOKIE),
			hasBearerToken: /^bearer\s/i.test(headers.get('authorization') ?? ''),
			trustedOrigins: CSRF_TRUSTED_ORIGINS,
			disabled: CSRF_ORIGIN_CHECK_DISABLED
		})
	) {
		return new Response('Cross-site form submissions are forbidden', { status: 403 });
	}
	return resolve(event);
};

export const handle: Handle = sequence(securityHeaders, csrfHandle, authHandle);

export const handleError: HandleServerError = ({ error, event }) => {
	// Skip logging 404 errors - they're expected for missing routes
	const status = (error as { status?: number })?.status;
	if (status === 404) {
		return {
			message: 'Not found',
			code: 'NOT_FOUND'
		};
	}

	// Log only essential error info without code snippets
	const message = error instanceof Error ? error.message : 'Unknown error';
	console.error(`[Error] ${event.url.pathname}: ${message}`);

	return {
		message,
		code: 'INTERNAL_ERROR'
	};
};
