/**
 * Which restore targets already hold data, and whether the overwrite acknowledgement can be
 * reached. The two must agree: a target counted into the gate but never rendered leaves the
 * restore button disabled with nothing on screen to tick.
 */

export type ProbeKind = 'has-data' | 'empty' | 'missing' | 'helper-failed' | 'unreadable';

/** How many targets a restore would overwrite. The stack dir counts on its own. */
export function countTargetsWithData(
	volumes: Array<{ hasData?: ProbeKind }>,
	stackFiles: { hasData?: ProbeKind } | null | undefined
): number {
	return volumes.filter((v) => v.hasData === 'has-data').length + (stackFiles?.hasData === 'has-data' ? 1 : 0);
}

/**
 * Is the acknowledgement reachable for this count? It is rendered whenever something holds data,
 * independent of how many volume rows are selected - a stack with no volumes still replaces its
 * stack dir, and gating the checkbox on the volume list made that restore impossible to confirm.
 */
export function overwriteAckReachable(targetsWithData: number): boolean {
	return targetsWithData > 0;
}

/** A clone destination row as the restore modal edits it. */
export type CloneDestRow = {
	/** Clone destination kind: a named volume or a host path (bind). */
	destKind: 'volume' | 'path';
	/** The edited destination (a volume name or a host path). */
	dest: string;
	/** The original name/path captured from the snapshot. */
	origName: string;
};

/**
 * Whether any row moves data away from where the source mounted it, which recreate cannot
 * follow: it rebuilds the container from the snapshot's stored mounts verbatim, so a renamed
 * volume, a re-pointed bind or a volume turned into a path leaves the restored data unmounted.
 * The modal removes recreate as an option when this is true.
 */
export function renamedVolumeBreaksRecreate(rows: CloneDestRow[]): boolean {
	return rows.some((r) => r.dest.trim() !== r.origName);
}
