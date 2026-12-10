/**
 * Pure parser for Dockhand's own container id, from the three sources host-path.ts reads
 * (/proc/self/cgroup, /proc/self/mountinfo, $HOSTNAME). Kept free of node/fs so it is
 * unit-testable; host-path.ts reads the files and passes their contents here.
 */

/** A full 64-hex container id found anywhere in the cgroup file (cgroup v1 layouts). */
export function containerIdFromCgroup(cgroup: string): string | null {
	return cgroup.match(/[a-f0-9]{64}/)?.[0] ?? null;
}

/**
 * The container id from a `.../docker/containers/<64hex>/...` mount line. The prefix is
 * NOT anchored to `/docker`: some daemons expose the store under a subvolume so the path
 * reads `/@docker/containers/<id>/...` (UGREEN NAS) rather than `/var/lib/docker/containers/`.
 * Matching on `docker/containers/` covers both and still refuses a bare `/containers/<id>`.
 */
export function containerIdFromMountinfo(mountinfo: string): string | null {
	return mountinfo.match(/docker\/containers\/([a-f0-9]{64})/)?.[1] ?? null;
}

/** A short 12-hex hostname is the container id on daemons that leave the hostname at its default. */
export function containerIdFromHostname(hostname: string | undefined): string | null {
	return hostname && /^[a-f0-9]{12}$/.test(hostname) ? hostname : null;
}

/**
 * Resolve the container id from the three sources in order of reliability: the mount path
 * (an exact 64-hex id tied to the daemon's store) is tried before the hostname, because a
 * renamed hostname can be a 12-hex string that is NOT this container's id and makes inspect
 * 404. cgroup first for the common v1 case.
 */
export function resolveOwnContainerId(sources: {
	cgroup?: string | null;
	mountinfo?: string | null;
	hostname?: string | undefined;
}): string | null {
	return (
		(sources.cgroup != null ? containerIdFromCgroup(sources.cgroup) : null) ??
		(sources.mountinfo != null ? containerIdFromMountinfo(sources.mountinfo) : null) ??
		containerIdFromHostname(sources.hostname)
	);
}
