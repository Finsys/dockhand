// Whether a registry URL points at Docker Hardened Images (dhi.io). Used on both the
// client (to swap the Registry view to the DHI browser) and the server (to gate the DHI
// endpoints), so a registry the user added by hand with url=dhi.io is recognized the same
// way everywhere. Mirrors the existing isDockerHub() host check.

/** True when the registry URL's host is dhi.io (or a subdomain of it). */
export function isDhiRegistry(registryUrl: string | null | undefined): boolean {
	if (!registryUrl) return false;
	let host: string;
	try {
		host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(registryUrl) ? registryUrl : `https://${registryUrl}`).hostname.toLowerCase();
	} catch {
		return false;
	}
	return host === 'dhi.io' || host.endsWith('.dhi.io');
}

export const DHI_REGISTRY_NAME = 'Docker Hardened Images';
export const DHI_REGISTRY_URL = 'https://dhi.io';

/**
 * Whether startup adds the default dhi.io registry: once per install (so one the user
 * deleted stays deleted), and only when no dhi.io registry exists and the name is free.
 */
export function shouldSeedDhiRegistry(alreadyOffered: boolean, registries: { name: string; url: string }[]): boolean {
	if (alreadyOffered) return false;
	return !registries.some((r) => isDhiRegistry(r.url) || r.name === DHI_REGISTRY_NAME);
}
