/**
 * Deciding whether an inspected container is really Dockhand, and picking Dockhand out of a
 * container list. Needed because /proc/self/mountinfo can name the WRONG container id: with
 * `network_mode: service:<other>`, Docker bind-mounts the network owner's /etc/hostname,
 * /etc/hosts and /etc/resolv.conf into Dockhand, and those are the only mountinfo lines that
 * carry a `docker/containers/<id>` path, so the id resolves to the sidecar (a Tailscale /
 * Gluetun / WireGuard container), not Dockhand. Kept free of node/fs/docker so it unit-tests.
 */

/** The subset of a container inspect / list entry this module reads. */
export interface ContainerIdentity {
	Image?: string;
	Config?: { Image?: string };
	Mounts?: Array<{ Destination?: string; Source?: string }>;
}

/**
 * Is this inspected container Dockhand? Two independent signals, either one is enough:
 *  - its image reference names dockhand as a repo/name component (fnsys/dockhand, a private
 *    mirror, any tag/digest) - anchored to a boundary so a `dockhand-helper` / `dockhand-backup`
 *    sidecar does NOT match, or
 *  - it mounts our DATA_DIR at the destination we expect (so an image renamed on a private
 *    registry still matches).
 * The sidecar in the shared-netns case is neither (tailscale/tailscale, no /app/data mount).
 */
export function isDockhandContainer(info: ContainerIdentity, dataDir: string): boolean {
	const image = (info.Config?.Image || info.Image || '').toLowerCase();
	// `dockhand` as a whole name segment: start-or-slash before, and end / tag / digest after.
	// Rejects `dockhand-helper` and `x/mydockhandish` while matching `fnsys/dockhand:v1`.
	if (/(^|\/)dockhand($|[:@])/.test(image)) return true;
	const dest = normalizeDest(dataDir);
	return (info.Mounts || []).some((m) => normalizeDest(m.Destination) === dest);
}

function normalizeDest(p: string | undefined | null): string {
	if (!p) return '';
	const trimmed = p.replace(/\/+$/, '');
	return trimmed || '/';
}

/** A container-list entry (/containers/json) with the id plus the identity fields. */
export interface ContainerListEntry extends ContainerIdentity {
	Id?: string;
	State?: string;
}

/**
 * Pick the real Dockhand container id from a /containers/json list, used only when the
 * /proc-derived candidate inspected to something that is NOT Dockhand. Prefer a running
 * one (State 'running'); among equals keep the first. Returns null when none qualifies -
 * the caller then keeps its original candidate rather than guessing.
 */
export function pickDockhandContainerId(
	containers: ContainerListEntry[],
	dataDir: string
): string | null {
	const matches = containers.filter((c) => c.Id && isDockhandContainer(c, dataDir));
	if (matches.length === 0) return null;
	const running = matches.find((c) => c.State === 'running');
	return (running ?? matches[0]).Id ?? null;
}

/**
 * Given a candidate container id and the data dir, return the id and inspect of the container
 * that is really Dockhand. If the candidate already is Dockhand, keep it. Otherwise (the
 * shared-netns case: the candidate is the network owner) list containers, pick the real one,
 * and re-inspect it. `inspect`/`list` are injected so this orchestration is testable without a
 * Docker socket, and it serves BOTH the socket self-inspect and the socket-proxy DB-env path.
 * Returns the original candidate untouched when no better container is found.
 */
export async function correctOwnContainerId(opts: {
	candidateId: string;
	candidateInspect: ContainerIdentity;
	dataDir: string;
	inspect: (id: string) => Promise<ContainerIdentity>;
	list: () => Promise<ContainerListEntry[]>;
}): Promise<{ id: string; inspect: ContainerIdentity; corrected: boolean }> {
	const { candidateId, candidateInspect, dataDir, inspect, list } = opts;
	if (isDockhandContainer(candidateInspect, dataDir)) {
		return { id: candidateId, inspect: candidateInspect, corrected: false };
	}
	const realId = pickDockhandContainerId(await list(), dataDir);
	if (!realId || realId === candidateId) {
		return { id: candidateId, inspect: candidateInspect, corrected: false };
	}
	return { id: realId, inspect: await inspect(realId), corrected: true };
}
