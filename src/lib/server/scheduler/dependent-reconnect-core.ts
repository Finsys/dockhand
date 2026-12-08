// Pure helpers for repointing containers that share a parent's network namespace
// (`network_mode: service:X` / `container:X`, lowered by Docker to
// HostConfig.NetworkMode = "container:<parentId>") after the parent is recreated with a
// new id. See scheduler/tasks/container-update.ts for the Docker-side runtime.

/**
 * Whether a container's HostConfig.NetworkMode points at the given (old) parent id, so it
 * must be repointed after the parent's recreate. Matches a full id, a short (12-char) id,
 * or an id prefix - Docker stores any of these in the child's NetworkMode. A mode that is
 * not `container:<ref>` (bridge, host, a named network) is never a dependent.
 */
export function networkModeTargetsParent(networkMode: string, oldParentId: string): boolean {
	if (!networkMode.startsWith('container:')) return false;
	if (!oldParentId) return false;
	const ref = networkMode.slice('container:'.length);
	if (!ref) return false;
	return ref === oldParentId || ref === oldParentId.slice(0, 12) || oldParentId.startsWith(ref);
}

export interface DependentReconnectResult {
	/** Dependents successfully repointed at the new parent. */
	reconnected: number;
	/** Names of dependents that could NOT be repointed (left pointing at the dead parent). */
	failed: string[];
}

/**
 * Human summary of a dependent-reconnect outcome, or null when there was nothing to report
 * (no dependents touched). A non-empty `failed` is the reportable case: the parent updated
 * but those dependents are stranded on the old namespace and stay down until redeployed.
 */
export function describeDependentFailures(result: DependentReconnectResult): string | null {
	if (result.failed.length === 0) return null;
	const names = result.failed.join(', ');
	return `${result.failed.length} dependent container${result.failed.length === 1 ? '' : 's'} could not be reconnected to the new parent and may be stopped: ${names}`;
}

export interface DependentRunOutcome {
	/** Whether the parent's own update succeeded but a dependent was left stranded. */
	hasStrandedDependent: boolean;
	/** The run status: a stranded dependent makes an otherwise-successful parent update a
	 *  failed run, so an unattended update does not silently report success. */
	status: 'success' | 'failed';
	/** The run's error message, or undefined when nothing is stranded. */
	errorMessage?: string;
	/** Whether to raise the auto_update_failed notification for the stranded dependents. */
	notifyFailure: boolean;
}

/**
 * The run-reporting decision for a SUCCESSFUL parent update that may have stranded some
 * dependents. The parent update itself stands (it succeeded); this decides only how the
 * RUN is recorded and whether the failure notification fires. Pure so it can be pinned by
 * a unit test instead of only by the scheduler's source text.
 */
export function decideDependentRunOutcome(dependentFailures: string[]): DependentRunOutcome {
	const message = describeDependentFailures({ reconnected: 0, failed: dependentFailures });
	if (!message) {
		return { hasStrandedDependent: false, status: 'success', notifyFailure: false };
	}
	return { hasStrandedDependent: true, status: 'failed', errorMessage: message, notifyFailure: true };
}
