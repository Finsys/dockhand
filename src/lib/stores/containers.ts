import { writable, get } from 'svelte/store';
import { browser } from '$app/environment';
import { splitPendingUpdates } from '$lib/utils/pending-update-rows';
import { createEnvFetchGuard, type EnvFetchToken } from '$lib/utils/scoped-fetch-core';
import type { ContainerInfo, ContainerStats } from '$lib/types';
import { appendEnvParam, clearStaleEnvironment, environments } from '$lib/stores/environment';
import { appSettings } from '$lib/stores/settings';
import { toast } from 'svelte-sonner';
import type { NewerVersion } from '$lib/types';
import { m } from '$lib/paraglide/messages.js';

export interface AutoUpdateSetting {
	enabled: boolean;
	label: string;
	tooltip: string;
	vulnerabilityCriteria?: string;
}

export interface ContainerStoreState {
	/** Container list */
	data: ContainerInfo[];
	/** Live stats keyed by container ID */
	stats: Map<string, ContainerStats>;
	/** Previous stats snapshot for change detection */
	previousStats: Map<string, ContainerStats>;
	/** Auto-update settings keyed by container name */
	autoUpdateSettings: Map<string, AutoUpdateSetting>;
	/** Container IDs with pending updates */
	pendingUpdateIds: string[];
	/** Container names for pending updates, keyed by ID */
	pendingUpdateNames: Map<string, string>;
	/** Container IDs whose last update check failed (e.g. registry rate-limited) */
	failedUpdateIds: string[];
	/** Update-check error message keyed by container ID (for tooltip) */
	failedUpdateErrors: Map<string, string>;
	/** Newer VERSION tag (semver) suggestions from the last check, keyed by container ID. Advisory. */
	newerVersions: Map<string, NewerVersion>;
	/**
	 * Hours left on a held update, keyed by container ID. An entry means an update
	 * exists but the image is too young to apply, so it is shown as waiting and is
	 * deliberately NOT offered for a bulk update.
	 */
	coolingDown: Map<string, number>;
	/**
	 * Containers running `repo:tag@sha256:...` whose tag now resolves to a different
	 * digest. An entry means the move was found but cannot be applied here: pulling that
	 * reference returns the pinned manifest, so the digest in the compose file is what has
	 * to change. Like coolingDown, deliberately NOT offered for a bulk update.
	 */
	pinnedDigest: Set<string>;
	/** The version each pending image update installs, keyed by container ID, where the new image has a version label (#1501). */
	newImageVersions: Map<string, string>;
	/** Whether the current environment has vulnerability scanning */
	envHasScanning: boolean;
	/** Environment-level vulnerability criteria */
	envVulnerabilityCriteria: 'never' | 'any' | 'critical_high' | 'critical' | 'more_than_current';
	/** True during initial load (no cached data for this env) */
	loading: boolean;
	/** The environment ID this data belongs to */
	envId: number | null;
	/** Why the last container-list fetch failed, kept instead of a toast by a quiet store */
	loadError: string | null;
}

const INITIAL_STATE: ContainerStoreState = {
	data: [],
	stats: new Map(),
	previousStats: new Map(),
	autoUpdateSettings: new Map(),
	pendingUpdateIds: [],
	pendingUpdateNames: new Map(),
	failedUpdateIds: [],
	failedUpdateErrors: new Map(),
	newerVersions: new Map(),
	coolingDown: new Map(),
	pinnedDigest: new Set(),
	newImageVersions: new Map(),
	envHasScanning: false,
	envVulnerabilityCriteria: 'never',
	loading: true,
	envId: null,
	loadError: null
};

/**
 * One environment's container state. `quiet` records a failed list fetch in `loadError`
 * instead of toasting: a view of several environments refreshes all of them on a timer,
 * and one offline host must not raise a toast every cycle.
 */
export function createContainerStore({ quiet = false }: { quiet?: boolean } = {}) {
	const { subscribe, set, update } = writable<ContainerStoreState>({ ...INITIAL_STATE });

	// In-flight request tracking to avoid duplicate concurrent fetches
	let fetchingStats = false;

	function patch(partial: Partial<ContainerStoreState>) {
		update((s) => ({ ...s, ...partial }));
	}

	function formatSchedule(
		scheduleType: string,
		cronExpression: string
	): { label: string; tooltip: string } {
		if (!cronExpression) return { label: m.containersstore_label_on(), tooltip: m.dashboard_status_auto_update() };

		const parts = cronExpression.split(' ');
		if (parts.length < 5) return { label: 'cron', tooltip: cronExpression };

		const [min, hr, , , dow] = parts;
		const hourNum = parseInt(hr);
		const minNum = parseInt(min);
		const is12Hour = get(appSettings).timeFormat === '12h';

		let timeStr: string;
		if (is12Hour) {
			const ampm = hourNum >= 12 ? 'PM' : 'AM';
			const hour12 = hourNum === 0 ? 12 : hourNum > 12 ? hourNum - 12 : hourNum;
			timeStr = `${hour12}:${minNum.toString().padStart(2, '0')} ${ampm}`;
		} else {
			timeStr = `${hourNum.toString().padStart(2, '0')}:${minNum.toString().padStart(2, '0')}`;
		}

		if (scheduleType === 'daily' || dow === '*') {
			return { label: m.containersstore_label_daily(), tooltip: m.containersstore_tooltip_daily({ time: timeStr }) };
		}

		if (scheduleType === 'weekly') {
			const days = [m.containersstore_day_sun, m.containersstore_day_mon, m.containersstore_day_tue, m.containersstore_day_wed, m.containersstore_day_thu, m.containersstore_day_fri, m.containersstore_day_sat];
			const dayName = days[parseInt(dow)]?.() || dow;
			const fullDayNames = [m.cron_sunday, m.cron_monday, m.cron_tuesday, m.cron_wednesday, m.cron_thursday, m.cron_friday, m.cron_saturday];
			return {
				label: dayName,
				tooltip: m.containersstore_tooltip_weekly({ day: fullDayNames[parseInt(dow)]?.() || dow, time: timeStr })
			};
		}

		return { label: 'cron', tooltip: cronExpression };
	}

	// These per-env settings loads trail the container fetch (same env switch race): a load
	// superseded by a switch to another env must not paint its env's scanning/auto-update
	// state onto the newer env. `stale` reports whether this load was superseded; its fetches
	// carry the guard signal so a switch also aborts them.
	async function checkScannerSettings(envId: number | null, token?: EnvFetchToken) {
		const stale = () => token !== undefined && containersGuard.isStale(token);
		if (!envId) {
			if (!stale()) patch({ envHasScanning: false, envVulnerabilityCriteria: 'never' });
			return;
		}
		try {
			const [scannerResponse, updateCheckResponse] = await Promise.all([
				fetch(`/api/settings/scanner?env=${envId}&settingsOnly=true`, { signal: token?.signal }),
				fetch(`/api/environments/${envId}/update-check`, { signal: token?.signal })
			]);

			let envHasScanning = false;
			let envVulnerabilityCriteria: ContainerStoreState['envVulnerabilityCriteria'] = 'never';

			if (scannerResponse.ok) {
				const data = await scannerResponse.json();
				const settings = data.settings || data;
				envHasScanning = settings.scanner !== 'none';
			}

			if (updateCheckResponse.ok) {
				const data = await updateCheckResponse.json();
				envVulnerabilityCriteria = data.settings?.vulnerabilityCriteria || 'never';
			}

			if (!stale()) patch({ envHasScanning, envVulnerabilityCriteria });
		} catch {
			if (!stale()) patch({ envHasScanning: false, envVulnerabilityCriteria: 'never' });
		}
	}

	async function fetchAutoUpdateSettings(envId: number | null, token?: EnvFetchToken) {
		const stale = () => token !== undefined && containersGuard.isStale(token);
		const settings = new Map<string, AutoUpdateSetting>();
		const envParam = envId ? `?env=${envId}` : '';

		await checkScannerSettings(envId, token);

		try {
			const response = await fetch(`/api/auto-update${envParam}`, { signal: token?.signal });
			if (response.ok) {
				const data = await response.json();
				for (const [containerName, setting] of Object.entries(data)) {
					if (
						setting &&
						typeof setting === 'object' &&
						'enabled' in setting &&
						(setting as any).enabled
					) {
						const s = setting as {
							enabled: boolean;
							scheduleType: string;
							cronExpression: string | null;
							vulnerabilityCriteria: string;
						};
						const { label, tooltip } = formatSchedule(
							s.scheduleType,
							s.cronExpression || ''
						);
						settings.set(containerName, {
							enabled: true,
							label,
							tooltip,
							vulnerabilityCriteria: s.vulnerabilityCriteria || 'never'
						});
					}
				}
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			console.error('Failed to fetch auto-update settings:', err);
		}

		if (!stale()) patch({ autoUpdateSettings: settings });
	}

	const containersGuard = createEnvFetchGuard();

	async function fetchContainersInternal(envId: number | null) {
		if (!browser || !envId) return;

		// A switch to a slow env A followed by a switch to env B must NOT end with A's late
		// response painting A's containers under B's header. The guard aborts the previous
		// load and makes this one the only non-stale token, so a superseded load neither
		// applies its result nor clears the loading flag for the newer env.
		const token = containersGuard.begin(envId);
		// The same env already loading: it finishes, then loads once more (see the guard).
		if (!token) return;

		const state = get({ subscribe });
		// Only show loading spinner if we have no cached data for this env
		const showLoading = state.data.length === 0 || state.envId !== envId;
		if (showLoading) {
			patch({ loading: true });
		}

		try {
			const response = await fetch(appendEnvParam('/api/containers', envId), { signal: token.signal });
			if (!response.ok) {
				if (response.status === 404 && envId) {
					clearStaleEnvironment(envId);
					environments.refresh();
					return;
				}
				// Blank the rows on a hard failure so a flagged-failed env in the multi
				// view does not also keep contributing the previous load's stale rows.
				if (containersGuard.isStale(token)) return;
				if (quiet) patch({ data: [], loadError: `HTTP ${response.status}` });
				else toast.error(m.containersstore_load_failed());
				return;
			}
			const data: ContainerInfo[] = await response.json();
			// A newer load (env switch) started while this one was in flight: drop this
			// result rather than overwrite the newer env's data.
			if (containersGuard.isStale(token)) return;
			const envError = quiet ? response.headers.get('X-Dockhand-Env-Error') : null;
			patch({ data, envId, loadError: envError });

			// Fetch auto-update settings after containers load
			await fetchAutoUpdateSettings(envId, token);
		} catch (error) {
			// An abort is an intentional supersede, not a failure: stay silent and leave the
			// newer load to own the state.
			if (error instanceof DOMException && error.name === 'AbortError') return;
			if (containersGuard.isStale(token)) return;
			console.error('Failed to fetch containers:', error);
			if (quiet) patch({ data: [], loadError: error instanceof Error ? error.message : String(error) });
			else toast.error(m.containersstore_load_failed());
		} finally {
			// Only the current (non-superseded) load clears the loading flag.
			if (!containersGuard.isStale(token)) {
				patch({ loading: false });
			}
			if (containersGuard.end(token)) void fetchContainersInternal(envId);
		}
	}

	let statsAbortController: AbortController | null = null;

	async function fetchStatsInternal(envId: number | null) {
		if (!browser || !envId || fetchingStats) return;
		fetchingStats = true;

		// Abort any previous in-flight stream
		statsAbortController?.abort();
		statsAbortController = new AbortController();

		// Snapshot previous stats once at cycle start
		update((s) => ({ ...s, previousStats: new Map(s.stats) }));

		try {
			const response = await fetch(
				appendEnvParam('/api/containers/stats/stream', envId),
				{ signal: statsAbortController.signal }
			);

			if (!response.ok || !response.body) {
				return;
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				buffer += decoder.decode(value, { stream: true });

				const lines = buffer.split('\n');
				buffer = lines.pop() || '';

				let currentEvent = '';
				// One store update per network chunk: an update per stat re-renders every
				// subscriber once per running container.
				const batch: ContainerStats[] = [];
				for (const line of lines) {
					if (line.startsWith(':')) continue;

					if (line.startsWith('event: ')) {
						currentEvent = line.slice(7).trim();
					} else if (line.startsWith('data: ')) {
						if (currentEvent === 'stat') {
							try {
								batch.push(JSON.parse(line.slice(6)));
							} catch {
								// Skip malformed data
							}
						}
						// done/error events — just let the loop finish
						currentEvent = '';
					}
				}
				if (batch.length > 0) {
					update((s) => {
						const newStats = new Map(s.stats);
						for (const stat of batch) newStats.set(stat.id, stat);
						return { ...s, stats: newStats };
					});
				}
			}
		} catch (error: any) {
			if (error?.name !== 'AbortError') {
				console.error('Failed to fetch container stats:', error);
			}
		} finally {
			fetchingStats = false;
		}
	}

	async function loadPendingUpdatesInternal(envId: number | null) {
		if (!browser || !envId) return;
		try {
			const response = await fetch(appendEnvParam('/api/containers/pending-updates', envId));
			if (!response.ok) return;
			const data = await response.json();
			// A persisted row can carry a digest update, a newer-version (semver)
			// suggestion, or both. Split them: only hasImageUpdate rows drive the amber
			// "update available" state; newerVersion rows drive the Tag badge. Always
			// patch (even on an empty list) so a cleared server state clears the store -
			// otherwise stale badges/counters linger after the last update is applied.
			const split = splitPendingUpdates(data);
			patch({
				pendingUpdateIds: split.updatable.map((u) => u.containerId),
				pendingUpdateNames: new Map(split.updatable.map((u) => [u.containerId, u.containerName])),
				newerVersions: split.newerVersions as Map<string, NewerVersion>,
				coolingDown: split.coolingDown,
				pinnedDigest: split.pinnedDigest,
				newImageVersions: split.newImageVersions
			});
		} catch {
			// Ignore errors - background load
		}
	}

	return {
		subscribe,

		/** Full refresh: containers + auto-update settings */
		refreshContainers(envId: number | null) {
			return fetchContainersInternal(envId);
		},

		/** Stats-only refresh (called on 5s interval) */
		refreshStats(envId: number | null) {
			return fetchStatsInternal(envId);
		},

		/** Full refresh: containers + stats + settings + pending updates */
		async refresh(envId: number | null) {
			await Promise.all([
				fetchContainersInternal(envId),
				fetchStatsInternal(envId),
				loadPendingUpdatesInternal(envId)
			]);
		},

		/** Reload pending updates from database */
		loadPendingUpdates(envId: number | null) {
			return loadPendingUpdatesInternal(envId);
		},

		/** Clear all data (environment switch) */
		invalidate() {
			statsAbortController?.abort();
			fetchingStats = false;
			// Abort an in-flight container load so the previous env's late response cannot
			// repaint the new env's list.
			containersGuard.abort();
			set({
				...INITIAL_STATE,
				loading: true
			});
		},

		/** Stop the stats stream but keep the data (environment left the multi-env scope). */
		stopStats() {
			statsAbortController?.abort();
			fetchingStats = false;
		},

		/** Clear data without loading state (no environment selected) */
		clear() {
			statsAbortController?.abort();
			fetchingStats = false;
			containersGuard.abort();
			set({ ...INITIAL_STATE, loading: false });
		},

		/** Update pending update IDs and names directly (from check-updates action) */
		setPendingUpdates(ids: string[], names: Map<string, string>) {
			patch({ pendingUpdateIds: ids, pendingUpdateNames: names });
		},

		/** Record which containers' last update check failed, with error text (#1255) */
		setFailedUpdates(ids: string[], errors: Map<string, string>) {
			patch({ failedUpdateIds: ids, failedUpdateErrors: errors });
		},

		/** Record newer-version-tag (semver) suggestions from the last check. Session-only, advisory. */
		setNewerVersions(map: Map<string, NewerVersion>) {
			patch({ newerVersions: map });
		},

		/** Record which containers are waiting out the minimum image age, as id -> hours left. */
		setCoolingDown(map: Map<string, number>) {
			patch({ coolingDown: map });
		},

		/** Record which containers hold a digest their tag has moved away from. */
		setPinnedDigest(ids: Set<string>) {
			patch({ pinnedDigest: ids });
		},

		/** Patch arbitrary fields */
		patch
	};
}

export const containerStore = createContainerStore();
