/**
 * Shared utilities for container and environment auto-update tasks.
 */

import type { VulnerabilityCriteria } from '../../db';
import type { VulnerabilitySeverity } from '../../scanner';
import type { IndexRead } from '../../registry/manifest-digest';

export type { IndexRead };

/**
 * Parse image name and tag from a full image reference.
 * Handles various formats:
 * - nginx → ["nginx", "latest"]
 * - nginx:1.25 → ["nginx", "1.25"]
 * - registry.example.com:5000/myimage:v1 → ["registry.example.com:5000/myimage", "v1"]
 * - nginx:latest-dockhand-pending → ["nginx", "latest-dockhand-pending"]
 */
export function parseImageNameAndTag(imageName: string): [string, string] {
	// Handle digest-based images (return as-is with empty tag)
	if (imageName.includes('@sha256:')) {
		return [imageName, ''];
	}

	// Find the last colon that's part of the tag (not part of registry port)
	const lastColon = imageName.lastIndexOf(':');
	if (lastColon === -1) {
		return [imageName, 'latest'];
	}

	// Check if this colon is part of a registry port
	// Registry ports appear before a slash: registry:5000/image
	const afterColon = imageName.substring(lastColon + 1);
	if (afterColon.includes('/')) {
		// The colon is part of the registry, not the tag
		return [imageName, 'latest'];
	}

	// The colon separates repo from tag
	return [imageName.substring(0, lastColon), afterColon];
}

/**
 * Classify a container whose RUNNING image carries NO local repo digests (#1288).
 *
 * An empty RepoDigests set is ambiguous: it is what you see BOTH for a genuinely
 * local/built image (nothing to check against a registry) AND for a registry image
 * whose tag has since moved to a newer pull — leaving the container on an old,
 * now-untagged, digest-less image. The old code assumed "empty digests ⇒ local" and
 * skipped the update check forever, stranding exactly the containers that DO need an
 * update.
 *
 * The tie-breaker is whether the registry could resolve the container's Config.Image
 * tag (looked up separately, since that's async I/O):
 *  - registry answered  ⇒ it's a registry image, and since the running image has no
 *    digest to match, an update is available.
 *  - registry didn't    ⇒ truly local (or unreachable) ⇒ leave it classified local.
 *
 * @param registryDigest the digest returned for Config.Image's tag, or null/undefined
 *                        if the registry couldn't resolve it.
 */
export function classifyEmptyDigestImage(
	registryDigest: string | null | undefined
): { hasUpdate: boolean; isLocalImage: boolean; registryDigest?: string } {
	if (!registryDigest) {
		return { hasUpdate: false, isLocalImage: true };
	}
	return { hasUpdate: true, isLocalImage: false, registryDigest };
}

/**
 * On the containerd image store every image, pulled or built, lists `name@<Id>` in
 * RepoDigests, so digests equal to the Id only say the image is on that store. It counts
 * as local when the registry does not know the reference: a 404, or a 401/403 after its
 * token service issued a token (Docker Hub refuses a missing repo that way, with or without
 * credentials). A private image the stored credentials cannot read answers the same way
 * and is reported local too; wrong credentials get no token and stay an error.
 */
export function isUnpublishedImage(
	imageId: string,
	localDigests: string[],
	failure: { status?: number; tokenIssued?: boolean }
): boolean {
	if (localDigests.length === 0 || !localDigests.every((d) => d === imageId)) return false;
	if (failure.status === 404) return true;
	return (failure.status === 401 || failure.status === 403) && failure.tokenIssued === true;
}

/**
 * Extract the per-architecture child manifest digests from a fetched manifest-list /
 * OCI image-index body. Returns [] for anything that isn't an index (single-arch
 * manifest, error body, garbage) - the caller treats "no children" as "no match".
 * Pure + defensive so it can be unit-tested without touching the network (#1367).
 */
export function indexChildDigests(indexBody: unknown): string[] {
	const manifests = (indexBody as { manifests?: unknown })?.manifests;
	if (!Array.isArray(manifests)) return [];
	return manifests
		.map((m) => (m as { digest?: unknown })?.digest)
		.filter((d): d is string => typeof d === 'string' && d.length > 0);
}

/**
 * True if any of the running image's local digests is one of the index's per-arch
 * child digests - i.e. the local image IS the current multi-arch tag, just recorded
 * by its per-arch digest instead of the index digest (#1367).
 */
export function localDigestIsIndexChild(localDigests: string[], indexBody: unknown): boolean {
	const children = indexChildDigests(indexBody);
	return children.some((d) => localDigests.includes(d));
}

/**
 * The digest of the index entry for one platform, or null if the body is not an index or
 * has no entry for that platform. Match is os + architecture, and variant only when the
 * entry declares one (so a plain arm64 entry still matches a daemon that reports no
 * variant). Attestation/unknown entries carry no usable platform and are skipped.
 */
export function platformChildDigest(
	indexBody: unknown,
	platform: { os: string; architecture: string; variant?: string }
): string | null {
	const manifests = (indexBody as { manifests?: unknown })?.manifests;
	if (!Array.isArray(manifests)) return null;
	for (const entry of manifests) {
		const p = (entry as { platform?: { os?: unknown; architecture?: unknown; variant?: unknown } })?.platform;
		const digest = (entry as { digest?: unknown })?.digest;
		if (!p || typeof digest !== 'string' || !digest) continue;
		if (p.os !== platform.os || p.architecture !== platform.architecture) continue;
		if (typeof p.variant === 'string' && p.variant && platform.variant && p.variant !== platform.variant) continue;
		return digest;
	}
	return null;
}

/**
 * The digest of the image the container is ACTUALLY running, from a containerd image store's
 * `GET /images/{id}/json?manifests=true` `Manifests[]`. The running platform's child is the
 * entry that is an `image` (not an `attestation`) AND locally `Available` AND matches the
 * daemon platform. Unlike the image's RepoDigests index, this does NOT float when a sibling
 * tag is later pulled, so it is the correct "what is running" signal for the update check.
 *
 * Returns null when the array is absent/empty or no available image entry matches - the
 * classic (non-containerd) store and pre-1.48 daemons report no `Manifests`, so the caller
 * falls back to the RepoDigests-index comparison. Pure + defensive for unit testing.
 */
export function runningPlatformChildDigest(
	manifests: unknown,
	platform: { os: string; architecture: string; variant?: string }
): string | null {
	if (!Array.isArray(manifests)) return null;
	for (const entry of manifests) {
		const e = entry as { Kind?: unknown; Available?: unknown; Descriptor?: { digest?: unknown; platform?: { os?: unknown; architecture?: unknown; variant?: unknown } } };
		if (e?.Kind !== 'image' || e?.Available !== true) continue;
		const p = e.Descriptor?.platform;
		const digest = e.Descriptor?.digest;
		if (!p || typeof digest !== 'string' || !digest) continue;
		if (p.os !== platform.os || p.architecture !== platform.architecture) continue;
		if (typeof p.variant === 'string' && p.variant && platform.variant && p.variant !== platform.variant) continue;
		return digest;
	}
	return null;
}

/**
 * Whether two multi-arch indexes carry the SAME image for one platform. A tag republished
 * with only another architecture or the attestations rebuilt moves the index digest while
 * the platform image is byte-for-byte unchanged, so comparing index digests reports a
 * phantom update. Returns true only when BOTH bodies are indexes AND each has an
 * entry for the platform AND those entries' digests are equal - any other case returns
 * false so the caller keeps its existing verdict.
 */
export function samePlatformImage(
	localIndexBody: unknown,
	registryIndexBody: unknown,
	platform: { os: string; architecture: string; variant?: string }
): boolean {
	const local = platformChildDigest(localIndexBody, platform);
	const registry = platformChildDigest(registryIndexBody, platform);
	return local !== null && local === registry;
}

/** Read once more after `delayMs` when the first read failed transiently. */
export async function readWithRetry(
	read: () => Promise<IndexRead>,
	sleep: (ms: number) => Promise<void>,
	delayMs = 2000
): Promise<IndexRead> {
	const first = await read();
	if (first.ok || !first.retryable) return first;
	await sleep(delayMs);
	return read();
}

/**
 * What a digest names never changes, so a read by digest is kept - the index, or that it
 * is no index (404) - keyed by `scope` (registry and repository), bounded, oldest out. A
 * check repeated while an update waits then costs no manifest GETs, which Docker Hub
 * counts as pulls. Reads by tag and failed reads are not kept.
 */
export function cachedIndexReader(
	read: (reference: string) => Promise<IndexRead>,
	cache: Map<string, unknown>,
	scope: string,
	max = 500
): (reference: string) => Promise<IndexRead> {
	return async (reference) => {
		if (!reference.startsWith('sha256:')) return read(reference);
		const key = `${scope}@${reference}`;
		if (cache.has(key)) return { ok: true, body: cache.get(key) };
		const result = await read(reference);
		if (result.ok) {
			if (cache.size >= max) cache.delete(cache.keys().next().value as string);
			cache.set(key, result.body);
		}
		return result;
	};
}

/**
 * same: the running image is the tag's current image for the daemon's platform.
 * different: it is not - a real update. unknown: a read failed, so neither can be shown;
 * the caller reports an error instead of guessing either way.
 */
export type MultiArchVerdict = { kind: 'same' } | { kind: 'different' } | { kind: 'unknown'; reason: string };

/**
 * Decide whether an index-digest mismatch is a real update, for a tag whose HEAD digest
 * matched no local digest. Two shapes are the same image: the local digest is a per-arch
 * CHILD of the tag's current index, or it is an OLD index whose entry for the daemon's
 * platform equals the current index's entry (republished with only another architecture
 * or new attestations). A per-arch pin always reaches this point, because HEAD returns the
 * index digest, never the child.
 */
/**
 * The per-arch image a container is ACTUALLY running, resolved lazily for a platform:
 * - `{ digest }`      the running platform child (containerd store) - the authoritative local side.
 * - `{ noSignal: true }` the daemon genuinely cannot report it (classic store / API < 1.48,
 *                      a 200 with no Manifests) - fall back to the RepoDigests index loop.
 * - `{ unknown, reason }` the lookup FAILED (a transient 5xx / connection error) - the read is
 *                      undecidable, so the verdict is `unknown`, never a guessed `same`.
 */
export type RunningDigestResult =
	| { digest: string }
	| { noSignal: true }
	| { unknown: true; reason: string };

export async function multiArchVerdict(opts: {
	tag: string;
	/** The index digest the tag resolved to; read by it rather than the tag when known. */
	currentDigest?: string;
	localDigests: string[];
	/** Resolve the running platform child LAZILY, only after the child-match short-circuit has
	 * been ruled out (so an up-to-date pin costs no daemon round-trip). Omitted = no running
	 * digest available (fall back to the index loop), matching a caller that cannot read it. */
	runningDigest?: (platform: { os: string; architecture: string; variant?: string }) => Promise<RunningDigestResult>;
	readIndex: (reference: string) => Promise<IndexRead>;
	platform: () => Promise<{ os: string; architecture: string; variant?: string } | null>;
}): Promise<MultiArchVerdict> {
	const current = await opts.readIndex(opts.currentDigest ?? opts.tag);
	if (!current.ok) return { kind: 'unknown', reason: current.reason };
	if (current.body === null) return { kind: 'different' };

	// A per-arch pin that is a child of the current index is up to date regardless of store,
	// and costs no platform read or running-digest lookup - keep it first.
	if (localDigestIsIndexChild(opts.localDigests, current.body)) return { kind: 'same' };
	if (indexChildDigests(current.body).length === 0) return { kind: 'different' };

	const platform = await opts.platform();
	if (!platform) return { kind: 'unknown', reason: 'could not read the daemon platform' };

	// Authoritative path: the daemon can tell us the per-arch image the container actually runs.
	// Compare it to the tag's current platform child. This does not float with a sibling-tag
	// pull, so a moved RepoDigests index can no longer alias us onto a child we are not running
	// and report a false "same". Only a daemon that genuinely cannot answer (noSignal) falls
	// back to the index loop; a failed lookup is `unknown`, never a guessed verdict.
	if (opts.runningDigest) {
		const running = await opts.runningDigest(platform);
		if ('unknown' in running) return { kind: 'unknown', reason: running.reason };
		if ('digest' in running) {
			const currentChild = platformChildDigest(current.body, platform);
			if (currentChild === null) return { kind: 'different' };
			return currentChild === running.digest ? { kind: 'same' } : { kind: 'different' };
		}
		// noSignal: fall through to the RepoDigests index loop below.
	}

	let failure: string | null = null;
	for (const digest of opts.localDigests) {
		const local = await opts.readIndex(digest);
		if (!local.ok) {
			failure ??= local.reason;
			continue;
		}
		if (local.body !== null && samePlatformImage(local.body, current.body, platform)) return { kind: 'same' };
	}
	return failure ? { kind: 'unknown', reason: failure } : { kind: 'different' };
}

/**
 * Determine if an update should be blocked based on vulnerability criteria.
 */
export function shouldBlockUpdate(
	criteria: VulnerabilityCriteria,
	newScanSummary: VulnerabilitySeverity,
	currentScanSummary?: VulnerabilitySeverity
): { blocked: boolean; reason: string } {
	const totalVulns = newScanSummary.critical + newScanSummary.high + newScanSummary.medium + newScanSummary.low;

	switch (criteria) {
		case 'any':
			if (totalVulns > 0) {
				return {
					blocked: true,
					reason: `Found ${totalVulns} vulnerabilities (${newScanSummary.critical} critical, ${newScanSummary.high} high, ${newScanSummary.medium} medium, ${newScanSummary.low} low)`
				};
			}
			break;
		case 'critical_high':
			if (newScanSummary.critical > 0 || newScanSummary.high > 0) {
				return {
					blocked: true,
					reason: `Found ${newScanSummary.critical} critical and ${newScanSummary.high} high severity vulnerabilities`
				};
			}
			break;
		case 'critical':
			if (newScanSummary.critical > 0) {
				return {
					blocked: true,
					reason: `Found ${newScanSummary.critical} critical vulnerabilities`
				};
			}
			break;
		case 'more_than_current':
			if (currentScanSummary) {
				const currentTotal = currentScanSummary.critical + currentScanSummary.high + currentScanSummary.medium + currentScanSummary.low;
				if (totalVulns > currentTotal) {
					return {
						blocked: true,
						reason: `New image has ${totalVulns} vulnerabilities vs ${currentTotal} in current image`
					};
				}
			}
			break;
		case 'never':
		default:
			break;
	}

	return { blocked: false, reason: '' };
}

/**
 * Check if a container is the Dockhand application itself.
 * Used to prevent Dockhand from updating its own container.
 */
export function isDockhandContainer(imageName: string): boolean {
	const lower = imageName.toLowerCase();
	// Match fnsys/dockhand, registry.example.com/dockhand, or plain dockhand
	return lower.includes('fnsys/dockhand') || /(?:^|\/)dockhand(?::|$)/.test(lower);
}

/**
 * Check if a container is a Hawser agent.
 * Official image: ghcr.io/finsys/hawser
 */
export function isHawserContainer(imageName: string): boolean {
	const lower = imageName.toLowerCase();
	return lower.includes('finsys/hawser') || lower.includes('ghcr.io/finsys/hawser');
}

/** What a container would have to look like to be an environment's transport. */
export interface TransportCandidate {
	name?: string;
	/** Host paths this container mounts, as the daemon reports them. */
	mountSources?: (string | null | undefined)[];
	/** The HOST side of each published port, with the address it is bound to.
	 *  The host port is the one the environment is reached on; the container port
	 *  can differ (`-p 12375:2375`). */
	publishedPorts?: ({ port?: number | null; hostIp?: string | null } | number | null | undefined)[];
}

/**
 * Whether a container is the one carrying Dockhand's connection to this
 * environment's daemon.
 *
 * Stopping it severs the connection mid-update, so the recreate can never finish
 * and every later call fails until somebody restarts it by hand - the same reason
 * Dockhand and the Hawser agent are off limits (#1689).
 *
 * Identified by what it DOES, not by what it is called: a socket proxy mounts the
 * docker socket AND publishes the port the environment is reached on. Both are
 * required, because either alone is common - plenty of containers mount the socket
 * read-only, and any container may publish a port. A name match is accepted too,
 * for a host addressed as a container (`socket-proxy:2375`) where the port is
 * published inside a user network rather than on the host.
 *
 * Deliberately not matched on the image name: there are many proxy images, and a
 * list of them would be wrong the day someone uses a different one.
 */
export function isEnvironmentTransportContainer(
	candidate: TransportCandidate | string | undefined,
	environmentHost: string | null | undefined,
	environmentPort?: number | null
): boolean {
	const c: TransportCandidate =
		typeof candidate === 'string' ? { name: candidate } : (candidate ?? {});

	// Every branch needs the socket: a container that cannot talk to the daemon is
	// not carrying anyone's connection to it, and without this the name branch alone
	// lets a container named after the environment's host exempt itself from updates.
	const mountsSocket = (c.mountSources ?? []).some(
		(src) => typeof src === 'string' && DOCKER_SOCKET.test(src)
	);
	if (!mountsSocket) return false;

	if (matchesHostName(c.name, environmentHost)) return true;

	// The functional signal: the socket in, the environment's port out. The caller
	// passes a port only for a connection that is actually made over one - a socket
	// or edge environment stores 2375 in the same column without reaching anything
	// through it, and reading that would skip an unrelated container that happens to
	// publish 2375.
	if (environmentPort == null) return false;
	return (c.publishedPorts ?? []).some((p) => {
		const binding = typeof p === 'number' ? { port: p } : p;
		if (!binding || binding.port !== environmentPort) return false;
		// Two proxies on one machine both publish 2375, each on its own address, so
		// a bound address must be the environment's host to count. A wildcard binding
		// answers for every address and cannot narrow anything.
		return bindingReaches(binding.hostIp, environmentHost);
	});
}

/** Whether a port binding's address is one the environment's host would arrive on. */
function bindingReaches(hostIp: string | null | undefined, environmentHost: string | null | undefined): boolean {
	const ip = (hostIp ?? '').trim();
	if (ip === '' || ip === '0.0.0.0' || ip === '::' || ip === '[::]') return true;
	const host = (environmentHost ?? '').trim().toLowerCase();
	if (!host) return true;
	return ip.toLowerCase() === host;
}

/** The daemon socket, at its usual path or a rootless one. */
const DOCKER_SOCKET = /(^|\/)docker\.sock$/;

/**
 * A host that is an IP address names a machine, not a container, so it can never
 * match; only a DNS-style host (`socket-proxy`, or `socket-proxy.lan` for a
 * container called `socket-proxy`) is compared, case-insensitively because docker
 * names are case-sensitive but DNS is not.
 */
function matchesHostName(
	containerName: string | undefined,
	environmentHost: string | null | undefined
): boolean {
	if (!containerName || !environmentHost) return false;
	const host = environmentHost.trim().toLowerCase();
	if (!host || IP_LIKE_HOST.test(host) || host.includes(':')) return false;
	return host.split('.')[0] === containerName.trim().toLowerCase();
}

/** An IPv4 literal, or anything bracketed as IPv6 - a machine, never a container. */
const IP_LIKE_HOST = /^(\d{1,3}\.){3}\d{1,3}$|^\[/;

/**
 * Whether a batch selection is still worth acting on, given what the last update
 * check recorded for that container.
 *
 * A selection is made from a list the browser already has, and the world can move
 * under it: updating a container outside Dockhand (a compose pull, say) leaves the
 * pending row behind, so the batch would pull and recreate a container that is
 * already current (#1689). The recorded image is the evidence - when the container
 * no longer runs it, the row describes a container that no longer exists.
 *
 * Absent evidence means PROCEED: a container with no pending row may simply have
 * been selected by hand, and refusing those would break updating on demand.
 */
export function batchUpdateStillApplies(
	recordedImage: string | null | undefined,
	currentImage: string | null | undefined
): boolean {
	if (!recordedImage || !currentImage) return true;
	return recordedImage.trim() === currentImage.trim();
}

/**
 * System container type - containers that cannot be updated from within Dockhand.
 */
export type SystemContainerType = 'dockhand' | 'hawser';

/**
 * Check if a container is a system container (Dockhand or Hawser).
 * System containers cannot be updated from within Dockhand because:
 * - Dockhand: Would need to stop itself to update
 * - Hawser: Would disconnect from the environment it's managing
 */
export function isSystemContainer(imageName: string): SystemContainerType | null {
	if (isDockhandContainer(imageName)) return 'dockhand';
	if (isHawserContainer(imageName)) return 'hawser';
	return null;
}

/**
 * Podman creates a hidden "pod-infra" container per pod, always named
 * `<pod-id-or-name>-infra` (#1221). The infra image is locally generated
 * and can be overridden via --infra-image, so neither image nor label is
 * universal — the name suffix is the only reliable signal.
 *
 * Anchored to the end so user containers like "my-infrastructure" don't match.
 */
export function isPodmanInfraContainer(containerName: string | undefined): boolean {
	return !!containerName && /[-_]infra$/i.test(containerName);
}

/**
 * Combine multiple scan summaries by taking the maximum of each severity level.
 */
export function combineScanSummaries(results: { summary: VulnerabilitySeverity }[]): VulnerabilitySeverity {
	return results.reduce((acc, result) => ({
		critical: Math.max(acc.critical, result.summary.critical),
		high: Math.max(acc.high, result.summary.high),
		medium: Math.max(acc.medium, result.summary.medium),
		low: Math.max(acc.low, result.summary.low),
		negligible: Math.max(acc.negligible, result.summary.negligible),
		unknown: Math.max(acc.unknown, result.summary.unknown)
	}), { critical: 0, high: 0, medium: 0, low: 0, negligible: 0, unknown: 0 });
}
