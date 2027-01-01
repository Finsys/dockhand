<script lang="ts">
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import CodeEditor, { type VariableMarker } from '$lib/components/CodeEditor.svelte';
	import StackEnvVarsPanel from '$lib/components/StackEnvVarsPanel.svelte';
	import { type EnvVar, type ValidationResult } from '$lib/components/StackEnvVarsEditor.svelte';
	import SecretProviderPicker from '$lib/components/SecretProviderPicker.svelte';
	import { SELECTOR_VARS } from '$lib/utils/bulk-selector';
	import { parseEnvFileForForm } from '$lib/utils/env-file-values';
	import { classifyMarker, isInlineProviderRef, resolvedRefVarNames } from '$lib/utils/invault-markers';
	import { applyQuickFix, findingKey } from '$lib/utils/compose-quick-fix';
	import { classifyComposeLoad } from '$lib/utils/stack-compose-load-core';
	import { Layers, Save, Play, Code, FileText, GitGraph, GitBranch, GitCommitHorizontal, Github, Loader2, AlertCircle, X, Sun, Moon, TriangleAlert, GripVertical, GripHorizontal, FolderOpen, Copy, Check, XCircle, MapPin, ArrowRight, ArrowDown, Info, Box, FolderSync, Archive, ListChecks, History, ChevronDown, EllipsisVertical } from 'lucide-svelte';
	import ComposeValidatePanel from './ComposeValidatePanel.svelte';
	import BackupPanel from '../containers/BackupPanel.svelte';
	import DeploysPanel from './DeploysPanel.svelte';
	import DeployOutputHeader from './DeployOutputHeader.svelte';
	import { deployTallyFromRuns } from '$lib/utils/deploy-run-view';
	import { volumesForStack, type VolumeInfo } from '$lib/utils/mounts';
	import { fetchBackupExecutions } from '$lib/utils/backup';
	import type { IconComponent } from '$lib/types';
	import FilesystemBrowser from './FilesystemBrowser.svelte';
	import DetectedComposeFile from './DetectedComposeFile.svelte';
	import { canAccess, canBrowseDockhandHost } from '$lib/stores/auth';
	import IconPickerModal from './IconPickerModal.svelte';
	import StackIcon from '$lib/components/StackIcon.svelte';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import HeaderEnvPicker from '$lib/components/HeaderEnvPicker.svelte';
	import StackTagsSection from '$lib/components/StackTagsSection.svelte';
	import PathBarItem from './PathBarItem.svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { Badge } from '$lib/components/ui/badge';
	import { environments, appendEnvParam } from '$lib/stores/environment';
	import { fallbackEnv } from '$lib/stores/environment-scope';
	import { persistStackIcon } from '$lib/utils/stack-icon';
	import { appSettings } from '$lib/stores/settings';
	import { page } from '$app/stores'; // BETA GATE: backups feature flag
	import { focusFirstInput } from '$lib/utils';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import * as Alert from '$lib/components/ui/alert';
	import { ErrorDialog } from '$lib/components/ui/error-dialog';
	import { readJobResponse } from '$lib/utils/sse-fetch';
	import { saveCloseTiming } from '$lib/utils/save-close-policy';
	import { clampNumber } from '$lib/utils/clamp-number';
	import LogViewer from '$lib/components/LogViewer.svelte';
	import { formatRunStatus } from '$lib/utils/run-status';
	import { toast } from 'svelte-sonner';
	import ComposeGraphViewer from './ComposeGraphViewer.svelte';
	import RedeployPopover from './RedeployPopover.svelte';
	import { hasBuildSection as detectBuildSection } from '$lib/utils/compose-build-detect';
	import { m } from '$lib/paraglide/messages.js';
	import { gitStackDeployedEnvVars } from '$lib/env-merge';


	// localStorage key for persisted split ratio
	const STORAGE_KEY_SPLIT = 'dockhand-stack-modal-split';
	// Own key: this ratio has nothing to do with the compose/env split ratio above --
	// reusing STORAGE_KEY_SPLIT would mean resizing the editor/env divider also resizes
	// the unrelated output panel on the next load.
	const STORAGE_KEY_OUTPUT_SPLIT = 'dockhand-stack-modal-output-split';

	// How long a successful deploy leaves the modal open before auto-closing, so the
	// operator still glimpses the success and the compose output before it goes away
	// (operator decision, 30.08.2026 -- see save-close-policy.ts). The plain-save flash-
	// then-close delay (500ms, below) predates this and is left as it was.
	const DEPLOY_SUCCESS_CLOSE_DELAY_MS = 1500;

	// Options picked in the RedeployPopover next to "Save & redeploy" / "Create & Start"
	// (see the pull/build/forceRecreate contract RedeployPopover.svelte already uses for
	// the stack-grid redeploy actions).
	type DeployOptions = { pull: boolean; respectPullPolicy?: boolean; build: boolean; pullBase?: boolean; forceRecreate: boolean };

	interface Props {
		open: boolean;
		mode: 'create' | 'edit';
		stackName?: string; // Required for edit mode, optional for create
		initialCompose?: string; // Pre-fill compose content (for library deploy)
		initialStackName?: string; // Pre-fill stack name (for library deploy)
		readonly?: boolean; // View compose content without allowing local changes
		gitInfo?: { commit?: string; url?: string; branch?: string } | null; // Git provenance for read-only git stacks
		/** The environment to operate in; falls back to the current one (multi-env view). */
		envId?: number | null;
		/** The stack runs Dockhand itself: it can be saved but not deployed from here. */
		ownStack?: boolean;
		/** Environments the create-mode target picker offers; empty hides it (single view). */
		envChoices?: { id: number; name: string }[];
		onClose: () => void;
		onConvertToGit?: (() => void) | null;
		onSuccess: () => void; // Called after create or save
	}

	let { open = $bindable(), mode: propMode, stackName: propStackName = '', initialCompose, initialStackName, readonly = false, gitInfo = null, envId: envIdProp = null, ownStack = false, envChoices = [], onClose, onConvertToGit = null, onSuccess }: Props = $props();

	// The environment every operation in this modal targets: the row's environment in
	// the multi-environment view (envIdProp), or a create-mode picked target, else the
	// current one. One choke point so no fetch silently hits the wrong daemon.
	let pickedCreateEnvId = $state<number | null>(null);
	// Gate on propMode (the modal's ORIGINAL mode), not the mutable `mode`: after a
	// failed "Create & Start" flips mode to 'edit' the picked target must still apply,
	// or the follow-up save/deploy would hit the current environment instead.
	const activeEnvId = $derived(
		propMode === 'create' && envChoices.length > 0
			? (pickedCreateEnvId ?? envIdProp ?? $fallbackEnv?.id ?? null)
			: (envIdProp ?? $fallbackEnv?.id ?? null)
	);
	const activeEnvName = $derived(
		$environments.find((e) => e.id === activeEnvId)?.name ?? $fallbackEnv?.name
	);
	// The default create target: the current environment when it is one of the choices,
	// else the first choice (in the multi view the current env may not be ticked).
	const defaultCreateEnvId = $derived(
		envChoices.some((c) => c.id === $fallbackEnv?.id)
			? ($fallbackEnv?.id ?? null)
			: (envIdProp ?? envChoices[0]?.id ?? $fallbackEnv?.id ?? null)
	);
	$effect(() => {
		if (open && propMode === 'create' && pickedCreateEnvId == null) {
			pickedCreateEnvId = defaultCreateEnvId;
		}
		if (!open) pickedCreateEnvId = null;
	});

	let gitCommitCopied = $state<'ok' | 'error' | null>(null);
	let gitUrlCopied = $state<'ok' | 'error' | null>(null);

	// Local effective state - can transition from create → edit after failed deploy
	let mode = $state(propMode);
	let stackName = $state(propStackName);
	let formIcon = $state<string | null>(null);
	let showIconPicker = $state(false);
	// Create mode has no stack to POST to yet - stash the pending upload data URL and
	// send it once the stack is created (see persistPendingIcon after handleCreate).
	let pendingUploadImage = $state<string | null>(null);

	// The picker value is one of: '' (clear), 'upload:<dataUrl>' (custom upload), or a
	// lucide name / 'selfhst:<ref>'. In edit mode it persists immediately via the /icon
	// endpoint; in create mode it is held locally until the stack exists.
	async function onIconSelect(value: string) {
		if (mode !== 'edit' || !stackName) {
			// Create mode: hold locally, persist after the stack is created.
			if (!value) {
				formIcon = null;
				pendingUploadImage = null;
			} else if (value.startsWith('upload:')) {
				pendingUploadImage = value.slice('upload:'.length);
				formIcon = 'custom:stack';
			} else {
				pendingUploadImage = null;
				formIcon = value;
			}
			return;
		}
		const envId = activeEnvId;
		const target = appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/icon`, envId);
		try {
			const next = await persistStackIcon(target, value);
			if (next !== undefined) formIcon = next; // undefined = POST failed, keep current
			onSuccess?.();
		} catch (e) {
			console.error('Failed to set stack icon:', e);
		}
	}

	// After a stack is created, persist the icon picked in create mode to the new stack.
	async function persistPendingIcon(name: string, envId: number | null) {
		if (!formIcon) return;
		const target = appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/icon`, envId);
		const body = pendingUploadImage ? { image: pendingUploadImage } : { icon: formIcon };
		try {
			await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
		} catch (e) {
			console.error('Failed to set stack icon:', e);
		}
	}

	// Form state
	let newStackName = $state('');
	let loading = $state(false);
	let saving = $state(false);
	let savingWithRestart = $state(false); // Track which save action is in progress
	let error = $state<string | null>(null);
	let loadError = $state<string | null>(null);
	// The stored compose path whose file could not be read, shown with the load error.
	let loadErrorPath = $state<string | null>(null);
	let errors = $state<{ stackName?: string; compose?: string }>({});
	let composeContent = $state('');
	// Whether the current compose content declares a build: section for any service --
	// pre-checks "Build images" in the Save & redeploy / Create & Start popover
	// (RedeployPopover's defaultBuild). Logic lives in compose-build-detect.ts, not
	// inline, so it has its own unit test independent of mounting this component.
	let hasBuildSection = $derived(detectBuildSection(composeContent));
	// Single source of truth for "what does a direct click on the main button do",
	// shared between the button's own onclick AND the split-button popover's
	// defaultPull/defaultBuild/defaultForceRecreate props next to it -- so the two
	// paths (one-click vs pick-then-Deploy) can never drift into deploying with
	// different options for what looks like the same defaults.
	//
	// pull is always false on both: Save/Create already run against whatever images
	// are already local, pulling is an explicit extra step the operator reaches for
	// via the popover, not something either main button does silently.
	//
	// forceRecreate is pre-checked only for a stack that HAS env vars: compose sees a
	// changed compose file on its own, but not a changed shell variable, so without the
	// flag an env edit would not reach the container. With no env vars there is nothing
	// compose can miss, so leaving it off recreates just the services that changed
	// instead of the whole stack. Create & Start defaults to false -- there is nothing
	// to recreate on a stack that doesn't exist yet.

	// Environment variables state. Declared here because the defaults below read the
	// count; a blank row the user has not named yet does not count as a variable.
	let envVars = $state<EnvVar[]>([]);
	const envVarCount = $derived(envVars.filter(v => v.key.trim()).length);

	let saveRedeployDefaults = $derived<DeployOptions>({ pull: false, build: hasBuildSection, forceRecreate: envVarCount > 0 });
	let createStartDefaults = $derived<DeployOptions>({ pull: false, build: hasBuildSection, forceRecreate: false });
	// Both editors stay mounted when switching files so raw .env edits, undo
	// history and the saved desktop split survive tab changes and rotation.
	const singlePane = new MediaQuery('(width < 64rem)'); // Tailwind max-lg
	let activeTab = $state<'editor' | 'env' | 'graph' | 'backups' | 'deploys'>('editor');
	const editing = $derived(activeTab === 'editor' || activeTab === 'env');
	const composeOnly = $derived(singlePane.current && activeTab === 'editor');
	const envOnly = $derived(singlePane.current && activeTab === 'env');
	let backupCount = $state(0);
	let backupTally = $state<{ ok: number; failed: number }>({ ok: 0, failed: 0 });
	let showConfirmClose = $state(false);
	let editorTheme = $state<'light' | 'dark'>('dark');
	// Ref to the embedded backup panel so close can check its inline form for unsaved edits.
	let backupPanelRef = $state<BackupPanel | undefined>(undefined);

	// Secret providers
	type SecretProviderOption = { id: number; name: string; type: string };
	let secretProviders = $state<SecretProviderOption[]>([]);
	let formSecretProviderId = $state<number | null>(null);
	// Whether the user has picked a provider themselves this open - "None" is null
	// too, so the value alone cannot tell an untouched form from a deliberate none.
	let secretProviderTouched = $state(false);
	// Provider-injected key NAMES from the last deploy (banner)
	let injectedSecretKeys = $state<string[]>([]);
	// Provider type/name for the injected-secrets banner in the env panel.
	const selectedProviderType = $derived(
		secretProviders.find((p) => p.id === formSecretProviderId)?.type ?? null
	);
	const selectedProviderName = $derived(
		secretProviders.find((p) => p.id === formSecretProviderId)?.name ?? null
	);
	// Whether a provider is currently bound AND still exists (a deleted provider leaves
	// formSecretProviderId pointing at a gone id) - drives the historical banner (#1522).
	const selectedProviderBound = $derived(
		formSecretProviderId != null && secretProviders.some((p) => p.id === formSecretProviderId)
	);
	// Live probe of the bound provider: key NAMES currently present (bulk + resolved
	// inline refs). Drives the editor's green IN VAULT marker. Empty when no provider
	// is bound or the probe failed; probeError holds the reason on failure.
	let providerKeySet = $state<Set<string>>(new Set());
	let probeError = $state<string | null>(null);
	let probeSeq = 0;

	let rawEnvContent = $state(''); // Raw .env file content (comments preserved)
	let envValidation = $state<ValidationResult | null>(null);
	let validating = $state(false);

	// SELECTOR_VARS (OP_ENVIRONMENT_ID / DOCKHAND_SECRET_SELECTOR) are consumed by the
	// secret provider, not the compose file, so they only count as "used" when a
	// provider is bound to the stack.
	const effectiveValidation = $derived.by<ValidationResult | null>(() => {
		if (!envValidation || formSecretProviderId === null) return envValidation;
		if (!envValidation.unused.some((v) => SELECTOR_VARS.includes(v))) return envValidation;
		return {
			...envValidation,
			unused: envValidation.unused.filter((v) => !SELECTOR_VARS.includes(v))
		};
	});
	let existingSecretKeys = $state<Set<string>>(new Set());
	let hadExistingDbVars = $state(false); // Track if DB had any vars on load (for proper cleanup)

	// Simple dirty flag - only set when user touches something
	let isDirty = $state(false);

	// Error dialog state
	let operationError = $state<{ title: string; message: string; details?: string } | null>(null);

	// Live compose output for deploying operations (Create & Start, Save & redeploy),
	// rendered inline below the editor instead of in a separate window -- the modal
	// stays open while it runs, and afterwards for exactly as long as saveCloseTiming
	// (see save-close-policy.ts) says it should, so the output stays visible where the
	// result or the error it might explain also lives.
	let outputTitle = $state('');
	let outputLines = $state<string[]>([]);
	let outputRunning = $state(false);
	let outputOk = $state<boolean | undefined>(undefined);
	let outputMs = $state<number | undefined>(undefined);
	let outputExitCode = $state<number | undefined>(undefined);
	let outputStartedAt = 0;

	function startOutput(title: string) {
		outputTitle = title;
		outputLines = [];
		outputRunning = true;
		outputStartedAt = Date.now();
		outputOk = undefined;
		outputMs = undefined;
		outputExitCode = undefined;
	}

	function appendOutputLine(line: string) {
		outputLines = [...outputLines, line];
	}

	// Bumped after a deploy finishes so the Deploys tab re-fetches and shows the new run.
	let deploysReloadKey = $state(0);
	// Deploys tab badge tally (total + ok/failed). Fetched cheaply when the modal
	// opens so the badge shows immediately (not only once the tab is first viewed);
	// DeploysPanel's onTally then keeps it fresh once the tab is open.
	let deploysTally = $state<{ total: number; ok: number; failed: number }>({ total: 0, ok: 0, failed: 0 });
	// Whether run history exists at all -- gates the Deploys tab for a read-only /
	// not-yet-synced stack. Set ONLY by the parent's own fetch below, never by the
	// panel's live onTally, so opening the tab (which briefly reports total 0 while
	// loading) can't make the tab hide itself out from under the user.
	let deploysHistoryExists = $state(false);

	async function loadDeploysCount() {
		// Deploy history is keyed by stackName+env (schedule_executions), independent of
		// whether a local compose file exists -- so load it even for a read-only /
		// not-yet-synced stack (needsFileLocation), letting the Deploys tab appear when
		// there ARE runs to show.
		if (mode !== 'edit' || !stackName) {
			deploysTally = { total: 0, ok: 0, failed: 0 };
			deploysHistoryExists = false;
			return;
		}
		try {
			const envId = activeEnvId;
			const res = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/deploys`, envId));
			if (!res.ok) return;
			const data = await res.json();
			deploysTally = deployTallyFromRuns(Array.isArray(data?.runs) ? data.runs : []);
			deploysHistoryExists = deploysTally.total > 0;
		} catch {
			// Non-fatal: the badge just stays at its current value.
		}
	}

	// Refresh the badge count when the modal opens (and after a deploy bumps the key).
	$effect(() => {
		if (open) {
			void deploysReloadKey; // re-count after a deploy finishes
			void loadDeploysCount();
		}
	});

	function finishOutput(output: string | undefined, ok: boolean, exitCode?: number) {
		outputRunning = false;
		outputOk = ok;
		outputMs = Date.now() - outputStartedAt;
		outputExitCode = exitCode;
		if (outputLines.length === 0 && output) {
			outputLines = output.split('\n');
		}
		deploysReloadKey++;
	}

	// Dismiss the output panel (only allowed once the run has finished; the run
	// keeps going regardless - this just hides its log).
	function closeOutput() {
		outputLines = [];
		outputTitle = '';
		outputOk = undefined;
		outputMs = undefined;
		outputExitCode = undefined;
	}

	const outputStatusLine = $derived(
		formatRunStatus({ running: outputRunning, ok: outputOk, ms: outputMs, exitCode: outputExitCode })
	);
	// DeployOutputHeader takes a verb + state (not the old title/running/ok): split the
	// stackName off the title and map running/ok to the shared state enum. (The output
	// title messages keep {name} last in every language so this split still works.)
	const outputVerb = $derived(
		stackName && outputTitle.endsWith(stackName) ? outputTitle.slice(0, -stackName.length).trim() : outputTitle
	);
	const outputState = $derived<'running' | 'complete' | 'error'>(
		outputRunning ? 'running' : outputOk === false ? 'error' : 'complete'
	);

	// Stack exists warning dialog state
	let showExistsWarning = $state(false);


	// ─── Path State (Simplified) ─────────────────────────────────────────────────
	// Working paths: what we're currently editing (always strings, never null)
	let workingComposePath = $state('');
	let workingEnvPath = $state('');

	// Original paths: loaded from server (for dirty/change detection in edit mode)
	let originalComposePath = $state<string | null>(null);
	let originalEnvPath = $state<string | null>(null);
	// Hashes of the compose and .env files as last read or written, sent back as
	// expectedHash so a save never overwrites a change made on disk meanwhile.
	let loadedComposeHash: string | null = null;
	let loadedEnvHash: string | null = null;
	let savedRawEnv: string | null = null;
	let fileConflict = $state<'compose' | 'env' | null>(null);
	let fileConflictProceed: (() => void) | null = null;

	// Auto-computed path from API (for create mode - tracks what the default would be)
	let autoComputedComposePath = $state('');

	// Path source info (for hint display)
	let pathSource = $state<'default' | 'custom' | 'browsed' | null>(null);

	// Base directory when user browsed to a directory (without stack name yet)
	let browsedBaseDirectory = $state<string | null>(null);


	// UI state
	let composePathCopied = $state<'ok' | 'error' | null>(null);
	let envPathCopied = $state<'ok' | 'error' | null>(null);
	let composeContentCopied = $state<'ok' | 'error' | null>(null);

	// --- Compose Validate (side panel) ------------------------------------------
	let validatePanelOpen = $state(false);
	let validateLoading = $state(false);
	let validateError = $state<string | null>(null);
	let validateActiveLine = $state<number | null>(null);
	let validateReport = $state<import('./ComposeValidatePanel.svelte').ValidateReport | null>(null);
	// Monotonic token: only the newest validate response is allowed to write the report,
	// so a slow silent re-validate can't overwrite a newer one (fix-spam race).
	let validateSeq = 0;
	// Findings mapped to editor lint markers (only those with a line).
	const validateMarkers = $derived(
		(validateReport?.findings ?? [])
			.filter((f) => typeof f.line === 'number')
			.map((f) => ({ line: f.line!, severity: f.severity, ruleId: f.ruleId, message: f.message }))
	);

	async function runComposeValidate(opts: { silent?: boolean } = {}) {
		if (!composeContent.trim()) return;
		// Silent re-validate (after a quick fix) keeps the current list visible so the
		// panel doesn't collapse to a spinner and lose the scroll position.
		if (!opts.silent) validateLoading = true;
		validateError = null;
		validatePanelOpen = true;
		// Claimed before the probe below, so reopening the modal (which bumps the counter)
		// still cancels a run parked on a slow provider.
		const seq = ++validateSeq;
		// A deliberate Validate re-reads the provider first: the probe otherwise only runs
		// on the env-edit debounce, so a key removed in the vault since then would still
		// count as present. A silent re-validate skips this - it follows a local quick fix,
		// and the provider cannot have changed in between.
		if (!opts.silent) {
			await runProbe();
			if (seq !== validateSeq) return; // modal reopened, or a newer validate started
		}
		try {
			const envId = activeEnvId;
			const name = (mode === 'edit' ? stackName : newStackName) || 'stack';
			// Send the editor's current env vars (incl. secrets) so `docker compose config`
			// resolves ${VAR} the same way a deploy will, instead of flagging "VAR not set".
			const validateEnvVars: Record<string, string> = {};
			for (const v of envVars) {
				const k = v.key.trim();
				if (k) validateEnvVars[k] = v.value ?? '';
			}
			const res = await fetch(
				appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/validate`, envId),
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
							compose: composeContent,
							envVars: validateEnvVars,
							// Key NAMES the bound provider currently supplies - the same probe set
							// behind the IN VAULT markers. The server fills them with a placeholder
							// so config stops calling them missing; no value is sent (#1621).
							providerKeys: [...providerKeySet],
							// Only an EDIT of an existing stack has "own" containers to exclude from
							// collision checks. A NEW stack with a name that clashes with a running
							// stack must still be flagged, so never self-exclude in create mode.
							existing: mode === 'edit'
						})
				}
			);
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				throw new Error(body.error || m.stacks_modal_validation_failed_status({ status: res.status }));
			}
			const fresh = await res.json();
			// Stale response (a newer validate started meanwhile): drop it entirely.
			if (seq !== validateSeq) return;
			// On a silent re-validate, only swap the report if the finding set actually
			// changed. When a fix succeeded the optimistic list already matches the fresh
			// one, so keeping the same object avoids re-rendering (and the flash) of the
			// surviving boxes.
			if (opts.silent && validateReport && sameFindingSet(validateReport.findings, fresh.findings)) {
				// no-op: current (optimistic) report is already correct
			} else {
				validateReport = fresh;
			}
		} catch (e) {
			if (seq !== validateSeq) return; // superseded - don't clobber a newer report
			validateError = e instanceof Error ? e.message : m.stacks_modal_validation_failed();
			validateReport = null;
		} finally {
			if (seq === validateSeq) validateLoading = false;
		}
	}

	// A report belongs to the environment it ran against: picking another target re-runs it.
	let lastValidateEnvId: number | null = null;
	$effect(() => {
		const env = activeEnvId;
		if (!open) {
			lastValidateEnvId = null;
			return;
		}
		const prev = lastValidateEnvId;
		lastValidateEnvId = env;
		if (prev !== null && prev !== env && untrack(() => validatePanelOpen)) {
			untrack(() => void runComposeValidate());
		}
	});

	// Two finding lists are "the same" set (order-independent) by their stable keys.
	function sameFindingSet(
		a: { ruleId: string; line?: number; message: string }[],
		b: { ruleId: string; line?: number; message: string }[]
	): boolean {
		if (a.length !== b.length) return false;
		const bag = new Map<string, number>();
		for (const f of a) bag.set(findingKey(f), (bag.get(findingKey(f)) ?? 0) + 1);
		for (const f of b) {
			const k = findingKey(f);
			const n = bag.get(k);
			if (!n) return false;
			bag.set(k, n - 1);
		}
		return true;
	}

	// Remove a finding from the current report immediately (optimistic), so its box
	// animates out without waiting for the round-trip.
	function dropFinding(target: { ruleId: string; line?: number; message: string }) {
		if (!validateReport) return;
		const targetKey = findingKey(target);
		const remaining = validateReport.findings.filter((f) => findingKey(f) !== targetKey);
		const counts = { error: 0, warn: 0, info: 0 };
		for (const f of remaining) counts[f.severity]++;
		validateReport = { findings: remaining, counts };
	}

	// Closing the panel clears the findings so the editor markers disappear too
	// (validateMarkers is derived from validateReport).
	function closeValidatePanel() {
		validatePanelOpen = false;
		validateReport = null;
		validateError = null;
		validateActiveLine = null;
	}

	// Clicking a gutter marker opens the panel, highlights that line's finding, and
	// scrolls the panel to it (the editor->panel direction).
	function openValidateAtLine(line: number) {
		if (validateReport) validatePanelOpen = true;
		validateActiveLine = line;
		validatePanelRef?.scrollToFinding?.(line);
	}

	// Clicking a finding in the panel jumps the editor to its line (panel stays open).
	function jumpToComposeLine(line: number) {
		codeEditorRef?.scrollToLine?.(line);
		validateActiveLine = line;
	}

	// Apply a quick fix from the panel: rewrite the compose in place, drop the fixed
	// finding's box immediately (it animates out), then re-validate silently so the list
	// stays put - no spinner, no scroll reset.
	function applyValidateFix(finding: {
		ruleId: string;
		line?: number;
		message: string;
		fix?: import('$lib/utils/compose-quick-fix').QuickFix;
	}) {
		if (!finding.fix) return;
		const next = applyQuickFix(composeContent, finding.fix);
		if (next === composeContent) return; // stale fix (text moved) - re-validate re-anchors
		composeContent = next;
		// The reactive editor sync suppresses onchange, so mark dirty ourselves.
		isDirty = true;
		validateActiveLine = null;
		dropFinding(finding); // optimistic: the box animates out now
		runComposeValidate({ silent: true }); // reconcile against the daemon without a flash
	}
	let needsFileLocation = $state(false);
	let pathHintEnvId = $state<number | null>(null);

	// Container info for untracked stacks
	let stackContainers = $state<{ name: string; state: string; image: string }[]>([]);
	// Volumes/binds of this stack's containers, for the backup panel picker.
	let stackVolumes = $state<VolumeInfo[]>([]);

	// Derived: has user customized the compose path from auto-computed default?
	const isComposePathCustom = $derived(
		workingComposePath !== '' && workingComposePath !== autoComputedComposePath
	);

	// Derived: suggested env path when workingEnvPath is empty
	const suggestedEnvPath = $derived(
		!workingEnvPath && workingComposePath
			? workingComposePath.replace(/\/[^/]+$/, '/.env')
			: null
	);

	// Derived: display path for env (actual or suggested)
	const displayEnvPath = $derived(workingEnvPath || suggestedEnvPath || '');

	// Derived: is env path just a suggestion (not explicitly set)?
	const isEnvPathSuggested = $derived(!workingEnvPath && !!suggestedEnvPath);

	// Derived: source hint text for the path bar (only in create mode)
	const pathSourceHint = $derived.by(() => {
		if (mode !== 'create') return undefined;
		// Show hint when user selected a directory but hasn't entered stack name yet
		if (browsedBaseDirectory && !workingComposePath) {
			return m.stacks_modal_path_hint_will_create_in({ dir: browsedBaseDirectory });
		}
		if (!workingComposePath) return undefined;
		switch (pathSource) {
			case 'browsed':
			case 'custom':
				return m.stacks_modal_path_hint_custom();
			case 'default':
				return m.stacks_modal_path_hint_default();
			default:
				return undefined;
		}
	});

	// Path change confirmation dialog state
	let showPathChangeConfirm = $state(false);
	let pathChangeOldDir = $state<string | null>(null); // Old directory to move files from
	let pathChangeFileCount = $state(0); // Number of files in old directory
	let pendingSaveRestart = $state(false); // Whether user clicked "Save & restart" vs "Save"
	// Pull/build/forceRecreate chosen in the "Save & redeploy" RedeployPopover (see
	// handleSave below) -- carried across the path-change confirmation dialog the same
	// way pendingSaveRestart is, so re-entering handleSave() after the user confirms a
	// path move still deploys with the options they actually picked.
	let pendingSaveOptions = $state<DeployOptions | undefined>(undefined);

	// Browse confirmation dialog state (when selecting different file would replace content)
	let showBrowseConfirm = $state(false);
	let pendingBrowsePath = $state<string | null>(null);
	let pendingBrowseName = $state<string | null>(null);

	// Single file browser with dynamic config
	let showFileBrowser = $state(false);
	let fileBrowserConfig = $state<{
		title: string;
		icon?: IconComponent;
		selectFilter?: RegExp;
		selectMode: 'file' | 'directory' | 'file_or_directory';
		onSelect: (path: string, name: string) => void;
	}>({
		title: '',
		icon: undefined,
		selectFilter: /.*/,
		selectMode: 'file',
		onSelect: () => {}
	});

	function openComposeBrowser() {
		// For untracked stacks (needsFileLocation), only allow selecting files
		// For tracked stacks, allow both files and directories
		const isUntracked = needsFileLocation;
		fileBrowserConfig = {
			title: isUntracked ? m.stacks_modal_browser_select_compose_file() : m.stacks_modal_browser_select_compose_file_or_dir(),
			selectFilter: /\.ya?ml$/,
			selectMode: isUntracked ? 'file' : 'file_or_directory',
			onSelect: handleComposeSelect
		};
		showFileBrowser = true;
	}

	function openEnvBrowser() {
		fileBrowserConfig = {
			title: m.stacks_modal_browser_select_env_file_or_dir(),
			selectFilter: /\.env($|\.)/,  // matches .env, .env.local, app.env, etc.
			selectMode: 'file_or_directory',
			onSelect: handleEnvSelect
		};
		showFileBrowser = true;
	}

	function openChangeLocationBrowser() {
		const displayName = mode === 'edit' ? stackName : newStackName;
		fileBrowserConfig = {
			title: m.stacks_modal_browser_relocate_title({ name: displayName }),
			icon: FolderSync,
			selectMode: 'directory',
			onSelect: handleChangeLocation
		};
		showFileBrowser = true;
	}

	// State for change location confirmation
	let pendingNewLocation = $state<string | null>(null);
	let pendingNewComposePath = $state<string | null>(null);
	let pendingNewEnvPath = $state<string | null>(null);
	let showChangeLocationConfirm = $state(false);
	let changeLocationFileCount = $state(0);
	let changeLocationOldDir = $state<string | null>(null);
	let movingLocation = $state(false);
	// Persistence warning: the chosen compose path is not under a Dockhand mount, so it
	// would vanish on a container recreate (#1524). Shown as a confirm before committing.
	let showPersistenceWarn = $state(false);
	let persistenceWarnText = $state('');
	let pendingHasFilesToMove = $state(false);
	// Continuation run when the user accepts the persistence warning ("Use it anyway").
	// Lets create / save / relocate share one dialog: each stashes what to do next.
	let persistenceWarnProceed: (() => void) | null = null;

	/**
	 * Pre-flight a compose path: if it is not under a Dockhand mount (would be lost on
	 * recreate, #1524), show the warning dialog and defer `proceed` until the user accepts;
	 * otherwise run `proceed` immediately. On any check failure, proceed (never block on the
	 * guard itself). Only meaningful for an absolute custom path.
	 */
	async function guardComposePersistence(composePath: string, proceed: () => void) {
		const envId = activeEnvId;
		const probeName = mode === 'edit' ? stackName : (newStackName.trim() || 'new-stack');
		try {
			const res = await fetch(
				appendEnvParam(`/api/stacks/${encodeURIComponent(probeName)}/check-path-change`, envId),
				{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newComposePath: composePath }) }
			);
			if (res.ok) {
				const data = await res.json();
				if (data.persistenceWarning) {
					persistenceWarnText = data.persistenceWarning;
					persistenceWarnProceed = proceed;
					showPersistenceWarn = true;
					return;
				}
			}
		} catch (e) {
			console.warn('Persistence pre-flight failed:', e);
		}
		proceed();
	}

	async function handleChangeLocation(selectedDir: string, _name: string) {
		showFileBrowser = false;

		// Get the current compose filename
		const currentComposePath = workingComposePath;
		const composeFilename = currentComposePath ? currentComposePath.split('/').pop() : 'compose.yaml';

		// Build new paths: create a subfolder with the stack name inside selected directory
		const displayName = mode === 'edit' ? stackName : newStackName;
		const newDir = `${selectedDir}/${displayName}`;
		const newComposePath = `${newDir}/${composeFilename}`;
		const newEnvPath = workingEnvPath ? `${newDir}/.env` : '';

		// Check if old directory has files to move
		const envId = activeEnvId;
		try {
			const response = await fetch(
				appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/check-path-change`, envId),
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ newComposePath })
				}
			);

			if (response.ok) {
				const data = await response.json();
				// Stash the target so a follow-up confirm (persistence and/or move) can act on it.
				pendingNewLocation = newDir;
				pendingNewComposePath = newComposePath;
				pendingNewEnvPath = newEnvPath;
				changeLocationOldDir = data.oldDir ?? null;
				changeLocationFileCount = data.fileCount ?? 0;
				pendingHasFilesToMove = !!(data.hasChanges && data.oldDir && data.fileCount > 0);

				// A non-persisted path is the more serious warning - confirm it FIRST; on
				// confirm we fall through to the move dialog (if any) or commit (#1524).
				if (data.persistenceWarning) {
					persistenceWarnText = data.persistenceWarning;
					showPersistenceWarn = true;
					return;
				}
				if (pendingHasFilesToMove) {
					showChangeLocationConfirm = true;
					return;
				}
			}
		} catch (e) {
			console.warn('Failed to check path changes:', e);
		}

		// No files to move, just update paths
		workingComposePath = newComposePath;
		workingEnvPath = newEnvPath;
		isDirty = true;
	}

	function confirmFileConflict() {
		const go = fileConflictProceed;
		fileConflict = null;
		fileConflictProceed = null;
		go?.();
	}

	function cancelFileConflict() {
		fileConflict = null;
		fileConflictProceed = null;
	}

	// "Use it anyway". A continuation (create/save) runs first; otherwise this is the
	// change-location flow, so continue to the move dialog or commit the new path.
	function confirmPersistenceWarn() {
		showPersistenceWarn = false;
		if (persistenceWarnProceed) {
			const go = persistenceWarnProceed;
			persistenceWarnProceed = null;
			go();
			return;
		}
		if (pendingHasFilesToMove) {
			showChangeLocationConfirm = true;
			return;
		}
		if (pendingNewComposePath) workingComposePath = pendingNewComposePath;
		if (pendingNewEnvPath !== null) workingEnvPath = pendingNewEnvPath;
		isDirty = true;
		clearPendingLocation();
	}

	function cancelPersistenceWarn() {
		showPersistenceWarn = false;
		persistenceWarnProceed = null;
		clearPendingLocation();
	}

	function clearPendingLocation() {
		pendingNewLocation = null;
		pendingNewComposePath = null;
		pendingNewEnvPath = null;
		changeLocationOldDir = null;
		changeLocationFileCount = 0;
		pendingHasFilesToMove = false;
	}

	function cancelChangeLocation() {
		showChangeLocationConfirm = false;
		pendingNewLocation = null;
		pendingNewComposePath = null;
		pendingNewEnvPath = null;
		changeLocationOldDir = null;
		changeLocationFileCount = 0;
	}

	async function confirmChangeLocation() {
		if (!pendingNewComposePath || !changeLocationOldDir) return;

		movingLocation = true;
		const envId = activeEnvId;

		try {
			// Call API to move files
			const response = await fetch(
				appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/relocate`, envId),
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						oldDir: changeLocationOldDir,
						newComposePath: pendingNewComposePath,
						newEnvPath: pendingNewEnvPath || undefined
					})
				}
			);

			if (!response.ok) {
				const data = await response.json();
				throw new Error((typeof data.error === 'string' ? data.error : data.message) || m.stacks_modal_move_files_failed());
			}

			const result = await response.json();

			// Update paths
			workingComposePath = pendingNewComposePath;
			workingEnvPath = pendingNewEnvPath || '';
			originalComposePath = pendingNewComposePath;
			originalEnvPath = pendingNewEnvPath || null;

			// Reload content from new location
			if (result.composeContent) {
				composeContent = result.composeContent;
			}
			if (result.envVars) {
				envVars = result.envVars;
			}
			if (result.rawEnvContent !== undefined) {
				rawEnvContent = result.rawEnvContent;
			}

			// Reset dirty flag since we just reloaded
			isDirty = false;

		} catch (e: any) {
			operationError = {
				title: m.stacks_modal_move_files_failed(),
				message: e.message || m.stacks_modal_move_files_error()
			};
		} finally {
			movingLocation = false;
			showChangeLocationConfirm = false;
			pendingNewLocation = null;
			pendingNewComposePath = null;
			pendingNewEnvPath = null;
			changeLocationOldDir = null;
			changeLocationFileCount = 0;
		}
	}

	// Generic copy function that returns a reset callback
	async function copyText(text: string | null, setCopied: (v: 'ok' | 'error' | null) => void) {
		if (text) {
			const ok = await copyToClipboard(text);
			setCopied(ok ? 'ok' : 'error');
			setTimeout(() => setCopied(null), 2000);
		}
	}

	// Parse env vars from raw content
	function parseEnvVarsFromRaw(content: string) {
		envVars = parseEnvFileForForm(content).map((row) => ({ ...row, isSecret: false }));
	}

	// Handle compose file selection from browser
	async function handleComposeSelect(path: string, name: string) {
		const isDirectory = !path.match(/\.ya?ml$/i);

		// If selecting a file in edit mode with existing content, show confirmation
		if (mode === 'edit' && !isDirectory && composeContent.trim()) {
			// Check if it's the same file (no confirmation needed)
			const normalizedPath = path.endsWith('/') ? path.slice(0, -1) : path;
			if (normalizedPath !== workingComposePath) {
				pendingBrowsePath = path;
				pendingBrowseName = name;
				showBrowseConfirm = true;
				showFileBrowser = false;
				return;
			}
		}

		// Continue with file selection
		await proceedWithComposeSelect(path, name);
	}

	// Proceed with compose file selection (after optional confirmation)
	async function proceedWithComposeSelect(path: string, name: string) {
		// Check if it's a directory (no extension or doesn't end with .yml/.yaml)
		const isDirectory = !path.match(/\.ya?ml$/i);
		const baseDir = path.endsWith('/') ? path.slice(0, -1) : path;
		let finalPath = path;

		if (isDirectory) {
			const stackName = newStackName.trim();
			// Store the base directory so effect can rebuild path if user changes stack name
			browsedBaseDirectory = baseDir;
			if (stackName) {
				// If we have a stack name, build the full path with subfolder
				finalPath = `${baseDir}/${stackName}/compose.yaml`;
			} else {
				// No stack name yet - path will be completed when stack name is entered
				finalPath = ''; // Don't set incomplete path
				pathSource = 'browsed';
				showFileBrowser = false;
				isDirty = true;
				return; // Exit early - path will be completed when stack name is entered
			}
		} else {
			browsedBaseDirectory = null; // Selected a file, not a directory
		}

		// In CREATE mode, we only want the content - don't store external paths
		// Files will be saved to the directory containing the selected compose file
		if (mode === 'create') {
			showFileBrowser = false;

			// Load compose file content when selecting a file (not directory)
			if (!isDirectory) {
				// Build potential env path in same directory as compose file
				const dir = finalPath.replace(/\/[^/]+$/, '');
				const potentialEnvPath = `${dir}/.env`;
				await loadFilesFromLocalFilesystem(finalPath, potentialEnvPath);
				// Use the selected file's path directly
				workingComposePath = finalPath;
				workingEnvPath = `${dir}/.env`;
				browsedBaseDirectory = null;
				// 'custom' prevents the path effect from overriding (it only acts on 'browsed')
				pathSource = 'custom';
			} else {
				pathSource = 'browsed';
			}
			isDirty = true;
			return;
		}

		// EDIT mode - store the selected path
		workingComposePath = finalPath;
		pathSource = 'browsed';
		showFileBrowser = false;

		// Auto-suggest .env in the same directory
		const dir = finalPath.replace(/\/[^/]+$/, '');
		if (!workingEnvPath) {
			workingEnvPath = `${dir}/.env`;
		}

		// Load compose file content when selecting a file (not directory)
		if (!isDirectory) {
			await loadFilesFromLocalFilesystem(finalPath, workingEnvPath || suggestedEnvPath || '');
		}
		isDirty = true;
	}

	// Cancel browse confirmation
	function cancelBrowseConfirm() {
		showBrowseConfirm = false;
		pendingBrowsePath = null;
		pendingBrowseName = null;
	}

	// Confirm browse and load the new file
	async function confirmBrowseAndLoad() {
		showBrowseConfirm = false;
		if (pendingBrowsePath && pendingBrowseName) {
			await proceedWithComposeSelect(pendingBrowsePath, pendingBrowseName);
		}
		pendingBrowsePath = null;
		pendingBrowseName = null;
	}

	// Handle env file selection from browser
	async function handleEnvSelect(path: string, name: string) {
		// Check if it's a directory (no extension or doesn't contain .env)
		const isDirectory = !path.match(/\.env($|\.)/i);
		let finalPath = path;
		if (isDirectory) {
			// Append default env filename
			finalPath = path.endsWith('/') ? `${path}.env` : `${path}/.env`;
		}

		showFileBrowser = false;

		// Load env content when selecting a file (not directory)
		if (!isDirectory) {
			try {
				const envResponse = await fetch(`/api/system/files/content?path=${encodeURIComponent(finalPath)}`);
				if (envResponse.ok) {
					const envData = await envResponse.json();
					rawEnvContent = envData.content || '';
					parseEnvVarsFromRaw(rawEnvContent);
				} else {
					rawEnvContent = '';
				}
			} catch (e) {
				console.error('Failed to load env file:', e);
			}
		}

		// Store the selected path:
		// - Always in EDIT mode
		// - In CREATE mode when user selected a custom compose location OR explicitly selected an env file
		if (mode !== 'create' || pathSource === 'custom' || pathSource === 'browsed' || !isDirectory) {
			workingEnvPath = finalPath;
		}
		// Otherwise CREATE mode with internal location uses default via suggestedEnvPath

		isDirty = true;
	}

	// Load files from local filesystem (when user selects paths)
	async function loadFilesFromLocalFilesystem(composeFilePath: string, envFilePath: string) {
		errors.compose = undefined;
		try {
			// Load compose file
			const composeResponse = await fetch(`/api/system/files/content?path=${encodeURIComponent(composeFilePath)}`);
			if (composeResponse.ok) {
				const composeData = await composeResponse.json();
				composeContent = composeData.content || '';
				// Only set workingComposePath in EDIT mode - CREATE mode uses internal defaults
				if (mode !== 'create') {
					workingComposePath = composeFilePath;
				}
				// Clear the needsFileLocation flag since we now have content
				needsFileLocation = false;
				stackContainers = [];
			} else {
				const err = await composeResponse.json();
				errors.compose = err.error || m.stacks_modal_load_compose_failed();
				return;
			}

			// Try to load .env file (only set workingEnvPath if it exists AND we're in edit mode)
			if (envFilePath) {
				const envResponse = await fetch(`/api/system/files/content?path=${encodeURIComponent(envFilePath)}`);
				if (envResponse.ok) {
					const envData = await envResponse.json();
					rawEnvContent = envData.content || '';
					// Only set workingEnvPath in EDIT mode - CREATE mode uses internal defaults
					if (mode !== 'create') {
						workingEnvPath = envFilePath;
					}
					parseEnvVarsFromRaw(rawEnvContent);
				} else {
					// .env file not found - clear env path
					rawEnvContent = '';
					if (mode !== 'create') {
						workingEnvPath = '';
					}
				}
			}
		} catch (e) {
			console.error('Failed to load files:', e);
			errors.compose = e instanceof Error ? e.message : m.stacks_modal_load_files_failed();
		}
	}

	// CodeEditor reference for explicit marker updates
	let codeEditorRef: CodeEditor | null = $state(null);
	let validatePanelRef: ComposeValidatePanel | null = $state(null);

	// ComposeGraphViewer reference for resize on panel toggle
	let graphViewerRef: ComposeGraphViewer | null = $state(null);

	// EnvVarsPanel reference for sync before save
	let envVarsPanelRef: StackEnvVarsPanel | null = $state(null);

	// Resizable split panel state
	let splitRatio = $state(60); // percentage for compose panel
	let isDraggingSplit = $state(false);
	let containerRef: HTMLDivElement | null = $state(null);

	// Resizable output-panel split state -- height (not width) of the live output
	// panel below the editor, as a percentage of the combined editor+output area.
	// Bounds (15/70, default 30): the editor must stay usable even at the output
	// panel's largest size (30% left for the editor is several lines, not one), and
	// the output panel must stay usable even at its smallest (15% is enough for the
	// status line plus a handful of log lines).
	const OUTPUT_SPLIT_MIN = 15;
	const OUTPUT_SPLIT_MAX = 70;
	let outputSplitRatio = $state(30); // percentage of the editor+output area given to output
	let isDraggingOutputSplit = $state(false);
	let outputAreaRef: HTMLDivElement | null = $state(null);

	// Debounce timer for validation
	let validateTimer: ReturnType<typeof setTimeout> | null = null;

	const defaultCompose = $appSettings.defaultComposeTemplate;

	// Build a lookup map from envVars for quick access
	const envVarMap = $derived.by(() => {
		const map = new Map<string, { value: string; isSecret: boolean }>();
		for (const v of envVars) {
			if (v.key.trim()) {
				map.set(v.key.trim(), { value: v.value, isSecret: v.isSecret });
			}
		}
		return map;
	});

	// Compute variable markers for the code editor (with values for overlay)
	const variableMarkers = $derived.by<VariableMarker[]>(() => {
		if (!envValidation) return [];

		const markers: VariableMarker[] = [];

		// Add missing required variables - but a var the bound provider currently has
		// (live probe) is 'invault' (green), not 'missing' (red). A failed probe forces
		// MISSING so we never show a false green.
		for (const name of envValidation.missing) {
			const env = envVarMap.get(name);
			markers.push({
				name,
				type: classifyMarker(name, true, providerKeySet, probeError !== null),
				value: env?.value,
				isSecret: env?.isSecret
			});
		}

		// Add defined required variables
		for (const name of envValidation.required) {
			if (!envValidation.missing.includes(name)) {
				const env = envVarMap.get(name);
				markers.push({
					name,
					type: 'required',
					value: env?.value,
					isSecret: env?.isSecret
				});
			}
		}

		// Add optional variables
		for (const name of envValidation.optional) {
			const env = envVarMap.get(name);
			markers.push({
				name,
				type: 'optional',
				value: env?.value,
				isSecret: env?.isSecret
			});
		}

		return markers;
	});

	// Stable callback for compose content changes - avoids stale closure issues
	function handleComposeChange(value: string) {
		composeContent = value;
		isDirty = true;
		debouncedValidate();
	}

	// Debounced validation to avoid too many API calls while typing. The live
	// provider probe rides the same cadence so it doesn't hammer the provider.
	function debouncedValidate() {
		if (validateTimer) clearTimeout(validateTimer);
		validateTimer = setTimeout(() => {
			validateEnvVars();
			runProbe();
		}, 1000);
	}

	// Inline provider references in the current env vars, mapped var -> ref, so a
	// resolved ref (the provider returns ref STRINGS) maps back to its var name.
	function inlineRefPairs(): { varName: string; ref: string }[] {
		const pairs: { varName: string; ref: string }[] = [];
		for (const v of envVars) {
			const key = v.key.trim();
			const val = (v.value ?? '').trim();
			if (key && isInlineProviderRef(val)) pairs.push({ varName: key, ref: val });
		}
		return pairs;
	}

	// Live-probe the bound provider for which required keys exist RIGHT NOW. Only
	// key NAMES cross the wire. Guardrails: a provider must be selected; on any
	// failure the key set is emptied and probeError is set (-> everything MISSING,
	// never a false green). Guarded by probeSeq to drop stale responses.
	async function runProbe() {
		if (formSecretProviderId === null) {
			providerKeySet = new Set();
			probeError = null;
			return;
		}
		const selector = (() => {
			for (const name of SELECTOR_VARS) {
				const hit = envVars.find((v) => v.key.trim() === name);
				if (hit && hit.value.trim()) return hit.value.trim();
			}
			return undefined;
		})();
		const refPairs = inlineRefPairs();
		// SOPS has no selector: the server decrypts this stack's env file instead.
		const stackProbe = selectedProviderType === 'sops' && mode === 'edit' && stackName
			? { stack: stackName, env: activeEnvId }
			: {};
		if (!selector && refPairs.length === 0 && !('stack' in stackProbe)) {
			providerKeySet = new Set();
			probeError = null;
			updateEditorMarkers();
			return;
		}
		const seq = ++probeSeq;
		try {
			const response = await fetch(`/api/secret-providers/${formSecretProviderId}/probe`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ selector, refs: refPairs.map((p) => p.ref), ...stackProbe })
			});
			if (seq !== probeSeq) return; // a newer probe superseded this one
			const data = await response.json();
			if (!response.ok || !data.ok) {
				providerKeySet = new Set();
				probeError = data.error || m.stacks_modal_provider_check_failed_status({ status: response.status });
			} else {
				const names = [
					...(data.bulkKeys ?? []),
					...resolvedRefVarNames(refPairs, data.resolvedRefs ?? [])
				];
				providerKeySet = new Set(names);
				probeError = null;
			}
		} catch (e) {
			if (seq !== probeSeq) return;
			providerKeySet = new Set();
			probeError = e instanceof Error ? e.message : m.stacks_modal_provider_check_failed();
		}
		updateEditorMarkers();
	}

	// Explicitly push markers to the editor (immediate=true since this is called after validation)
	function updateEditorMarkers() {
		if (!codeEditorRef) return;
		codeEditorRef.updateVariableMarkers(variableMarkers, true);
	}

	// Mark dirty when env vars change
	function markDirty() {
		isDirty = true;
	}

	// Display title
	const displayName = $derived(mode === 'edit' ? stackName : (newStackName || 'New stack'));

	onMount(() => {
		// Load saved editor theme, or fall back to app theme / system preference
		const savedEditorTheme = localStorage.getItem('dockhand-editor-theme');
		if (savedEditorTheme === 'dark' || savedEditorTheme === 'light') {
			editorTheme = savedEditorTheme;
		} else {
			const appTheme = localStorage.getItem('theme');
			if (appTheme === 'dark' || appTheme === 'light') {
				editorTheme = appTheme;
			} else {
				// Fallback to system preference
				editorTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
			}
		}

		// Load saved split ratio
		const savedSplit = localStorage.getItem(STORAGE_KEY_SPLIT);
		if (savedSplit) {
			const ratio = parseFloat(savedSplit);
			if (!isNaN(ratio) && ratio >= 30 && ratio <= 80) {
				splitRatio = ratio;
			}
		}

		// Load saved output-panel split ratio
		const savedOutputSplit = localStorage.getItem(STORAGE_KEY_OUTPUT_SPLIT);
		if (savedOutputSplit) {
			const ratio = parseFloat(savedOutputSplit);
			if (!isNaN(ratio) && ratio >= OUTPUT_SPLIT_MIN && ratio <= OUTPUT_SPLIT_MAX) {
				outputSplitRatio = ratio;
			}
		}

		// Add global mouse event listeners for split dragging
		window.addEventListener('mousemove', handleMouseMove);
		window.addEventListener('mouseup', handleMouseUp);

		fetchSecretProviders();
	});

	async function fetchSecretProviders() {
		try {
			const response = await fetch('/api/secret-providers');
			if (!response.ok) return;
			const data = await response.json();
			secretProviders = (data ?? []).map((p: any) => ({ id: p.id, name: p.name, type: p.type }));
		} catch (e) {
			console.warn('Failed to load secret providers:', e);
		}
	}

	/**
	 * Preselect the configured default on a NEW stack only, and only while the user
	 * has not picked one - an existing stack keeps its own binding, including none.
	 *
	 * The guard is the touched flag, not the value: "None" is also null, so a user
	 * who picks it while this request is in flight must not have it overwritten.
	 */
	async function applyDefaultSecretProvider() {
		if (mode !== 'create' || secretProviderTouched) return;
		try {
			const response = await fetch('/api/secret-providers/default');
			if (!response.ok) return;
			const data = await response.json();
			const id = data?.providerId ?? null;
			if (id === null || mode !== 'create' || secretProviderTouched) return;
			formSecretProviderId = id;
			// The probe in the open effect ran before this resolved, so without these
			// the IN VAULT markers stay empty until some later edit triggers a refresh.
			runProbe();
			validateEnvVars();
		} catch (e) {
			console.warn('Failed to load the default secret provider:', e);
		}
	}

	onDestroy(() => {
		window.removeEventListener('mousemove', handleMouseMove);
		window.removeEventListener('mouseup', handleMouseUp);
	});

	// Split panel drag handlers
	function startSplitDrag(e: MouseEvent) {
		e.preventDefault();
		isDraggingSplit = true;
	}

	// Output-panel split drag handler (vertical drag -- resizes height, not width).
	function startOutputSplitDrag(e: MouseEvent) {
		e.preventDefault();
		isDraggingOutputSplit = true;
	}

	// Validate side-panel width (px), drag-resizable, persisted.
	const STORAGE_KEY_VALIDATE_W = 'dockhand-validate-panel-width';
	let validatePanelWidth = $state(
		typeof localStorage !== 'undefined'
			? Math.max(320, Number(localStorage.getItem(STORAGE_KEY_VALIDATE_W)) || 320)
			: 320
	);
	let isDraggingValidate = $state(false);
	let editorRowRef = $state<HTMLDivElement | null>(null);
	function startValidateDrag(e: MouseEvent) {
		e.preventDefault();
		isDraggingValidate = true;
	}

	function handleMouseMove(e: MouseEvent) {
		if (isDraggingSplit && containerRef) {
			const rect = containerRef.getBoundingClientRect();
			const newRatio = ((e.clientX - rect.left) / rect.width) * 100;
			splitRatio = clampNumber(newRatio, 30, 80);
		}
		if (isDraggingValidate && editorRowRef) {
			const rect = editorRowRef.getBoundingClientRect();
			// panel is on the right: width = distance from cursor to the row's right edge.
			const w = rect.right - e.clientX;
			// Floor at 320px: below that the header's title + count chips + re-check button
			// no longer fit on one line and start clipping.
			validatePanelWidth = clampNumber(w, 320, 560);
		}
		if (isDraggingOutputSplit && outputAreaRef) {
			const rect = outputAreaRef.getBoundingClientRect();
			// output panel is on the bottom: its height = distance from cursor to the
			// area's bottom edge, as a percentage of the whole editor+output area.
			const newRatio = ((rect.bottom - e.clientY) / rect.height) * 100;
			outputSplitRatio = clampNumber(newRatio, OUTPUT_SPLIT_MIN, OUTPUT_SPLIT_MAX);
		}
	}

	function handleMouseUp() {
		if (isDraggingSplit) {
			isDraggingSplit = false;
			// Save split ratio
			localStorage.setItem(STORAGE_KEY_SPLIT, splitRatio.toString());
		}
		if (isDraggingValidate) {
			isDraggingValidate = false;
			localStorage.setItem(STORAGE_KEY_VALIDATE_W, String(validatePanelWidth));
		}
		if (isDraggingOutputSplit) {
			isDraggingOutputSplit = false;
			localStorage.setItem(STORAGE_KEY_OUTPUT_SPLIT, outputSplitRatio.toString());
		}
	}

	// Populate the backup picker's volume/bind list from this stack's containers'
	// mounts. Runs for BOTH the managed (internal) load path and the
	// needs-file-location path, so an internal stack's backup panel is never empty.
	async function loadStackVolumes(envId: number | null) {
		const contRes = await fetch(appendEnvParam('/api/containers', envId));
		if (contRes.ok) {
			stackVolumes = volumesForStack(await contRes.json(), stackName);
		}
	}

	async function loadComposeFile() {
		if (mode !== 'edit' || !stackName) return;

		loading = true;
		loadError = null;
		loadErrorPath = null;
		error = null;
		needsFileLocation = false;

		try {
			const envId = activeEnvId;

			// Load compose file
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/compose`, envId));
			// An error body that is not JSON (a proxy's HTML page) falls to the generic message.
			const data = response.ok ? await response.json() : await response.json().catch(() => null);

			const load = classifyComposeLoad(response.ok, data);
			if (load.kind !== 'loaded') {
				// Check if this stack needs file location selection
				if (load.kind === 'needsLocation') {
					needsFileLocation = true;
					// Initialize paths from response (may have suggested paths)
					workingComposePath = load.composePath;
					workingEnvPath = load.envPath;
					// Show empty editors - user can browse for files
					composeContent = '';
					rawEnvContent = '';
					loadError = null;
					loading = false; // Important: stop loading spinner

					// Fetch backup schedule count (BETA GATE: only when backups enabled)
					if ($page.data.backupsEnabled) try {
						const bp = new URLSearchParams({ target: stackName, type: 'stack' });
						if (envId) bp.set('env', String(envId));
						const bRes = await fetch(`/api/backup/configs?${bp}`);
						if (bRes.ok) {
							const bData = await bRes.json();
							const cfgs = Array.isArray(bData) ? bData : bData?.id ? [bData] : [];
							backupCount = cfgs.length;
							if (cfgs.length > 0) {
								const t = await fetchBackupExecutions(cfgs.map((c: any) => c.id));
								backupTally = { ok: t.ok, failed: t.failed };
							}
						}
					} catch {}

					// Fetch containers for this stack to show what's running
					try {
						const stacksRes = await fetch(appendEnvParam('/api/stacks', envId));
						if (stacksRes.ok) {
							const stacks = await stacksRes.json();
							const thisStack = stacks.find((s: any) => s.name === stackName);
							if (thisStack?.containerDetails) {
								stackContainers = thisStack.containerDetails.map((c: any) => ({
									name: c.name || m.stacks_modal_container_unknown(),
									state: c.state || 'unknown',
									image: c.image || 'unknown'
								}));
							}
						}

						// Volumes/binds for the backup picker — derived from this stack's
						// containers' mounts (same normalizer used by the other backup surfaces).
						await loadStackVolumes(envId);
					} catch (e) {
						console.error('Failed to fetch stack containers:', e);
					}

					// Load the stack's icon and secret provider even when the compose isn't local
					// (read-only git stack): both are Dockhand metadata, not repo content.
					try {
						const sourcesRes = await fetch(appendEnvParam('/api/stacks/sources', envId));
						if (sourcesRes.ok) {
							const sourceMap = await sourcesRes.json();
							formIcon = sourceMap?.[stackName]?.icon ?? null;
							formSecretProviderId = sourceMap?.[stackName]?.secretProviderId ?? null;
						}
					} catch (e) {
						console.warn('Failed to load stack source (icon / secret provider):', e);
					}
					return;
				}
				loadErrorPath = load.composePath;
				throw new Error(load.message || m.stacks_modal_load_compose_failed());
			}

			composeContent = data.content;
			loadedComposeHash = typeof data.hash === 'string' ? data.hash : null;
			// Set working paths
			workingComposePath = data.composePath || '';
			workingEnvPath = data.envPath || '';
			// Track original paths for detecting changes
			originalComposePath = data.composePath || null;
			originalEnvPath = data.envPath || null;

			// Load secret provider binding
			try {
				const sourcesRes = await fetch(appendEnvParam('/api/stacks/sources', envId));
				if (sourcesRes.ok) {
					const sourceMap = await sourcesRes.json();
					const source = sourceMap?.[stackName];
					formSecretProviderId = source?.secretProviderId ?? null;
					formIcon = source?.icon ?? null;
				}
			} catch (e) {
				console.warn('Failed to load stack source for secret provider binding:', e);
			}

			// Volumes/binds for the backup picker (managed/internal stack path).
			try {
				await loadStackVolumes(envId);
			} catch (e) {
				console.error('Failed to load stack volumes:', e);
			}

			const { loadedVars, loadedRawContent } = await fetchEnvState(envId);

			// Pass data directly to syncAfterLoad - no tick() needed
			// This sets both envVars and rawEnvContent synchronously via the panel
			loading = false;
			await tick(); // Wait for panel ref to be available
			savedRawEnv = envVarsPanelRef?.syncAfterLoad(loadedVars, loadedRawContent) ?? null;
			isDirty = false;

		} catch (e: any) {
			loadError = e.message;
			loading = false;
		}
	}

	// The stack's env vars (DB) and raw .env (disk), as the editor loads them.
	async function fetchEnvState(envId: number | null | undefined) {
		// Load both env endpoints in parallel, then process results together
		const [envResponse, rawEnvResponse] = await Promise.all([
			fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/env`, envId)),
			fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/env/raw`, envId))
		]);

		// Process env vars from DB
		let loadedVars: EnvVar[] = [];
		if (envResponse.ok) {
			const envData = await envResponse.json();
			loadedVars = envData.variables || [];
			hadExistingDbVars = loadedVars.length > 0;
			existingSecretKeys = new Set(
				loadedVars.filter(v => v.isSecret && v.key.trim()).map(v => v.key.trim())
			);
			// Provider-injected key names from the last deploy (banner)
			injectedSecretKeys = envData.injectedSecretKeys ?? [];
		}

		// Process raw .env file content
		let loadedRawContent = '';
		if (rawEnvResponse.ok) {
			const rawEnvData = await rawEnvResponse.json();
			loadedRawContent = rawEnvData.content || '';
			loadedEnvHash = typeof rawEnvData.hash === 'string' ? rawEnvData.hash : null;
			// A git stack's additional env file: show what the deploy applies, in its order.
			if (readonly && rawEnvData.additionalContent) {
				loadedVars = gitStackDeployedEnvVars(loadedRawContent, rawEnvData.additionalContent, loadedVars);
				loadedRawContent = '';
			}
		}
		return { loadedVars, loadedRawContent };
	}

	// "Reload from disk" in the conflict dialog: replace the editor's copy of the file
	// that changed with what is on disk now, keeping the other file's edits.
	async function reloadConflictedFile() {
		const which = fileConflict;
		cancelFileConflict();
		const envId = activeEnvId;
		try {
			if (which === 'compose') {
				const res = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/compose`, envId));
				const data = await res.json();
				if (!res.ok) throw new Error(data?.error || m.stacks_modal_load_compose_failed());
				composeContent = data.content;
				loadedComposeHash = typeof data.hash === 'string' ? data.hash : null;
			} else if (which === 'env') {
				const { loadedVars, loadedRawContent } = await fetchEnvState(envId);
				savedRawEnv = envVarsPanelRef?.syncAfterLoad(loadedVars, loadedRawContent) ?? null;
			}
		} catch (e: any) {
			operationError = { title: m.stacks_modal_save_failed(), message: e.message || m.stacks_modal_save_error() };
		}
	}

	async function validateEnvVars() {
		const content = composeContent || defaultCompose;
		if (!content.trim()) return;

		validating = true;
		try {
			const envId = activeEnvId;
			// Use 'new' as placeholder stack name for new stacks
			const stackNameForValidation = mode === 'edit' ? stackName : (newStackName.trim() || 'new');
			// Pass current UI env vars and non-secret values for validation
			const currentVars = envVars.filter(v => v.key.trim()).map(v => v.key.trim());
			const currentEnvValues: Record<string, string> = {};
			for (const v of envVars) {
				const k = v.key.trim();
				if (k && !v.isSecret && v.value) {
					currentEnvValues[k] = v.value;
				}
			}
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stackNameForValidation)}/env/validate`, envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ compose: content, variables: currentVars, envValues: currentEnvValues })
			});

			if (response.ok) {
				envValidation = await response.json();
				// Explicitly update markers in the editor after validation
				// Use setTimeout to ensure derived variableMarkers has updated
				setTimeout(() => updateEditorMarkers(), 0);
			}
		} catch (e) {
			console.error('Failed to validate env vars:', e);
		} finally {
			validating = false;
		}
	}

	function toggleEditorTheme() {
		editorTheme = editorTheme === 'light' ? 'dark' : 'light';
		localStorage.setItem('dockhand-editor-theme', editorTheme);
	}

	function handleGraphContentChange(newContent: string) {
		composeContent = newContent;
	}

	async function handleCreate(start: boolean = false, persistenceAcked = false, deployOptions?: DeployOptions) {
		errors = {};
		let hasErrors = false;

		if (!newStackName.trim()) {
			errors.stackName = m.stacks_modal_name_required();
			hasErrors = true;
		} else if (!/^[a-z0-9][a-z0-9_-]*$/.test(newStackName.trim())) {
			errors.stackName = m.stacks_modal_name_invalid();
			hasErrors = true;
		}

		const content = composeContent || defaultCompose;
		if (!content.trim()) {
			errors.compose = m.stacks_modal_compose_content_required();
			hasErrors = true;
		}

		if (hasErrors) return;

		// Warn if the chosen compose path won't survive a recreate (#1524) - before creating.
		if (!persistenceAcked && workingComposePath.trim()) {
			return guardComposePersistence(workingComposePath.trim(), () => handleCreate(start, true, deployOptions));
		}

		const envId = activeEnvId;

		// Check if stack already exists
		try {
			const stacksResponse = await fetch(appendEnvParam('/api/stacks', envId));
			if (stacksResponse.ok) {
				const stacks = await stacksResponse.json();
				const existingStack = stacks.find((s: { name: string }) =>
					s.name.toLowerCase() === newStackName.trim().toLowerCase()
				);
				if (existingStack) {
					showExistsWarning = true;
					return;
				}
			}
		} catch (e) {
			console.warn('Failed to check for existing stacks:', e);
			// Continue with creation if check fails
		}

		saving = true;
		error = null;

		// Prepare env vars for creating - syncs variables and rawContent
		// If env panel is unmounted (e.g. graph tab active), use bound state directly
		const prepared = envVarsPanelRef?.prepareForSave() || { rawContent: rawEnvContent, variables: envVars };

		let response: Response | undefined;
		try {
			// Build request body
			const requestBody: Record<string, unknown> = {
				name: newStackName.trim(),
				compose: content,
				start,
				// Send raw env content (non-secrets only, preserves comments/formatting)
				rawEnvContent: prepared.rawContent.trim() ? prepared.rawContent : undefined,
				// Also send parsed vars for DB secret tracking (includes secrets)
				envVars: prepared.variables.length > 0 ? prepared.variables.map(v => ({
					key: v.key.trim(),
					value: v.value,
					isSecret: v.isSecret
				})) : undefined
			};

			// Include custom paths if specified
			if (workingComposePath.trim()) {
				requestBody.composePath = workingComposePath.trim();
			}
			// Use working env path or suggested path
			const envPathToSave = workingEnvPath.trim() || suggestedEnvPath || '';
			if (envPathToSave) {
				requestBody.envPath = envPathToSave;
			}

			requestBody.secretProviderId = formSecretProviderId;

			// Only meaningful when start is true -- deployOptions is undefined for the
			// plain "Create" button, which never reaches deployStack server-side anyway.
			if (start && deployOptions) {
				requestBody.pull = deployOptions.pull;
				requestBody.respectPullPolicy = deployOptions.respectPullPolicy;
				requestBody.build = deployOptions.build;
				requestBody.pullBase = deployOptions.pullBase;
				requestBody.forceRecreate = deployOptions.forceRecreate;
			}

			if (start) startOutput(m.stacks_modal_output_starting({ name: newStackName.trim() }));

			// Create the stack
			response = await fetch(appendEnvParam('/api/stacks', envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(requestBody)
			});

			// When start=true, response is a job or JSON; when start=false, it's plain JSON
			const data = start
				? await readJobResponse(response, (line) => appendOutputLine(line))
				: await response.json();
			if (start) finishOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined
			);

			if (!response.ok && !data.success) {
				throw new Error((typeof data.error === 'string' ? data.error : data.message) || m.stacks_modal_create_failed());
			}
			if (data.success === false) {
				throw new Error(data.error || m.stacks_modal_create_failed());
			}

			await persistPendingIcon(newStackName.trim(), envId);

			toast.success(m.stacks_modal_toast_created({ name: newStackName.trim() }));
			onSuccess();
			switch (saveCloseTiming(start, Boolean(data.success))) {
				case 'close':
					handleClose();
					break;
				case 'close-delayed':
					setTimeout(() => handleClose(), DEPLOY_SUCCESS_CLOSE_DELAY_MS);
					break;
				case 'stay-open':
					// Reachable only if a future change to the create/deploy endpoint ever
					// resolves without throwing on failure -- today both throw checks above
					// always catch a failed deploy first, so this case is currently dead code
					// at this exact call site. Kept so the switch stays exhaustive and this
					// call site doesn't silently start closing on failure if that changes.
					break;
			}
		} catch (e: any) {
			// The success path above already calls finishOutput with the server's real
			// ok/exitCode before it throws (a deploy that ran but reported failure).
			// Only mark the run failed here if it never got that far -- overwriting a
			// real exit code with `undefined` would erase the very thing the docked
			// output panel exists to show.
			if (start && outputRunning) finishOutput(undefined, false);
			operationError = {
				title: m.stacks_modal_create_failed(),
				message: e.message || m.stacks_modal_create_error(),
				details: e.details
			};
			// Only transition to edit mode if the stack was actually persisted (response was ok
			// but deploy failed). A 400 from validation means nothing was saved — stay in create
			// mode so the name field remains visible and the user can fix the error.
			if (start && response?.ok) {
				mode = 'edit';
				stackName = newStackName.trim();
				onSuccess(); // refresh stack list so the new stack appears
			}
		} finally {
			saving = false;
		}
	}

	async function handleSave(restart = false, moveFromDir: string | null | undefined = undefined, persistenceAcked = false, deployOptions?: DeployOptions, overwrite: { env?: boolean; compose?: boolean } = {}) {
		errors = {};

		// Validate compose content (unless file location is needed and we have a path)
		if (!composeContent.trim() && !workingComposePath.trim()) {
			errors.compose = m.stacks_modal_compose_content_or_path_required();
			return;
		}

		// If file location is needed, require a compose path
		if (needsFileLocation && !workingComposePath.trim()) {
			errors.compose = m.stacks_modal_compose_location_required();
			return;
		}

		const envId = activeEnvId;

		// Check if directory has changed (edit mode only, and not already confirmed)
		// Use === undefined to distinguish "not checked yet" from "keep files" (empty string)
		if (mode === 'edit' && moveFromDir === undefined) {
			const newComposePath = workingComposePath.trim() || null;

			// Only check if compose path changed (which means directory changed)
			if (newComposePath && originalComposePath && newComposePath !== originalComposePath) {
				try {
					const checkResponse = await fetch(
						appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/check-path-change`, envId),
						{
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ newComposePath })
						}
					);
					if (checkResponse.ok) {
						const checkData = await checkResponse.json();
						// Non-persisted path is the more serious warning - surface it first (#1524).
						if (checkData.persistenceWarning && !persistenceAcked) {
							persistenceWarnText = checkData.persistenceWarning;
							persistenceWarnProceed = () => handleSave(restart, moveFromDir, true, deployOptions);
							showPersistenceWarn = true;
							return;
						}
						if (checkData.hasChanges && checkData.oldDir && checkData.fileCount > 0) {
							// Show confirmation dialog
							pathChangeOldDir = checkData.oldDir;
							pathChangeFileCount = checkData.fileCount;
							pendingSaveRestart = restart;
							pendingSaveOptions = deployOptions;
							showPathChangeConfirm = true;
							return;
						}
					}
				} catch (e) {
					console.warn('Failed to check path changes:', e);
					// Continue with save even if check fails
				}
			}
		}

		saving = true;
		savingWithRestart = restart;
		error = null;

		// Prepare env vars for saving - syncs variables and rawContent
		// If env panel is unmounted (e.g. graph tab active), use bound state directly
		const prepared = envVarsPanelRef?.prepareForSave() || { rawContent: rawEnvContent, variables: envVars };

		// Resolve env path (use working or suggested)
		const envPathToSave = workingEnvPath.trim() || suggestedEnvPath || '';

		try {
			// Build request body - include paths if they've been set/changed
			const requestBody: Record<string, unknown> = {
				content: composeContent,
				restart
			};

			// Include compose path if set (either custom path or user selected)
			if (workingComposePath.trim()) {
				requestBody.composePath = workingComposePath.trim();
			}

			// Include env path - empty string means "no env file", null/undefined means "use default"
			if (envPathToSave) {
				requestBody.envPath = envPathToSave;
			}

			// Include old paths for file move/rename operations
			if (originalComposePath && workingComposePath.trim() && originalComposePath !== workingComposePath.trim()) {
				requestBody.oldComposePath = originalComposePath;
			}
			if (originalEnvPath && envPathToSave && originalEnvPath !== envPathToSave) {
				requestBody.oldEnvPath = originalEnvPath;
			}

			// Include old directory to move files from if user confirmed
			if (moveFromDir) {
				requestBody.moveFromDir = moveFromDir;
			}

			requestBody.secretProviderId = formSecretProviderId;

			// Only meaningful when restart is true -- deployOptions is undefined for the
			// plain "Save" button, which never reaches deployStack server-side anyway.
			if (restart && deployOptions) {
				requestBody.pull = deployOptions.pull;
				requestBody.respectPullPolicy = deployOptions.respectPullPolicy;
				requestBody.build = deployOptions.build;
				requestBody.pullBase = deployOptions.pullBase;
				requestBody.forceRecreate = deployOptions.forceRecreate;
			}

			const conflictRetry = (file: 'env' | 'compose') => () => handleSave(restart, moveFromDir, true, deployOptions, { ...overwrite, [file]: true });

			// Save env files BEFORE compose to ensure deploy reads fresh values.
			// An .env the editor did not change is not written, so an edit made on disk stays.
			if (savedRawEnv === null || prepared.rawContent !== savedRawEnv) {
				const rawEnvResponse = await fetch(
					appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/env/raw`, envId),
					{
						method: 'PUT',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							content: prepared.rawContent,
							expectedHash: overwrite.env ? undefined : (loadedEnvHash ?? undefined)
						})
					}
				);

				if (rawEnvResponse.status === 409) {
					fileConflict = 'env';
					fileConflictProceed = conflictRetry('env');
					return;
				}
				if (!rawEnvResponse.ok) {
					const rawEnvError = await rawEnvResponse.json().catch(() => ({ error: m.stacks_modal_save_env_file_failed() }));
					throw new Error((typeof rawEnvError.error === 'string' ? rawEnvError.error : rawEnvError.message) || m.stacks_modal_save_env_file_failed());
				}
				// No hash means nothing was written (no env file, or no path yet): send it again next time.
				const rawEnvData = await rawEnvResponse.json().catch(() => null);
				const writtenHash = typeof rawEnvData?.hash === 'string' ? rawEnvData.hash : null;
				loadedEnvHash = writtenHash;
				savedRawEnv = writtenHash === null ? null : prepared.rawContent;
			}

			// Save secrets to DB (non-secrets live in the .env file written above). Run this
			// UNCONDITIONALLY: the PUT replaces the stack's DB rows with exactly the current
			// secrets, so emptying the env clears stale rows too. Skipping it when there were
			// no tracked secrets left old DB rows behind, which the deploy then re-injected -
			// the "emptied env still applies" bug.
			const secretVars = prepared.variables.filter(v => v.isSecret);
			const envResponse = await fetch(
				appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/env`, envId),
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						variables: secretVars.map(v => ({
							key: v.key.trim(),
							value: v.value,
							isSecret: true
						}))
					})
				}
			);

			if (!envResponse.ok) {
				// Log but don't fail - DB stores secret values
				console.warn('Failed to save secret variables to database');
			}

			hadExistingDbVars = secretVars.length > 0;
			existingSecretKeys = new Set(
				secretVars.filter(v => v.key.trim()).map(v => v.key.trim())
			);

			if (!overwrite.compose && loadedComposeHash) requestBody.expectedHash = loadedComposeHash;

			// Save compose file (with optional paths) - after env so deploy reads fresh .env
			const response = await fetch(
				appendEnvParam(`/api/stacks/${encodeURIComponent(stackName)}/compose`, envId),
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(requestBody)
				}
			);
			if (response.status === 409) {
				fileConflict = 'compose';
				fileConflictProceed = conflictRetry('compose');
				return;
			}
			if (restart) startOutput(m.stacks_modal_output_redeploying({ name: stackName }));

			// When restart=true, response is a job or JSON; when restart=false, it's plain JSON
			const data = restart
				? await readJobResponse(response, (line) => appendOutputLine(line))
				: await response.json();
			if (restart) finishOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined
			);

			if (!response.ok && !data.success) {
				throw new Error((typeof data.error === 'string' ? data.error : data.message) || m.stacks_modal_save_compose_failed());
			}
			if (typeof data.hash === 'string') loadedComposeHash = data.hash;
			if (data.success === false) {
				// On the restart path the server persists the compose+env BEFORE deploying,
				// so a success:false here is a failed DEPLOY, not a failed save -- the content
				// is already on disk. Clear the dirty flag so the footer doesn't claim
				// "Unsaved changes" for edits that were in fact saved; the deploy error still
				// surfaces via the throw below. (Plain save keeps isDirty on a real save fail.)
				if (restart) isDirty = false;
				throw new Error(data.error || m.stacks_modal_save_compose_failed());
			}

			isDirty = false; // Reset dirty flag after successful save
			toast.success(restart ? m.stacks_modal_toast_applied() : m.stacks_modal_toast_saved());
			onSuccess();

			switch (saveCloseTiming(restart, Boolean(data.success))) {
				case 'close':
					// Show success briefly then close.
					setTimeout(() => handleClose(), 500);
					break;
				case 'close-delayed':
					setTimeout(() => handleClose(), DEPLOY_SUCCESS_CLOSE_DELAY_MS);
					break;
				case 'stay-open':
					// Reachable only if a future change to the compose/deploy endpoint ever
					// resolves without throwing on failure -- today both throw checks above
					// always catch a failed deploy first, so this case is currently dead code
					// at this exact call site. Kept so the switch stays exhaustive and this
					// call site doesn't silently start closing on failure if that changes.
					break;
			}
		} catch (e: any) {
			// Same reasoning as handleCreate's catch block: don't clobber a real
			// ok/exitCode that finishOutput already recorded before this throw.
			if (restart && outputRunning) finishOutput(undefined, false);
			operationError = {
				title: restart ? m.stacks_modal_apply_failed() : m.stacks_modal_save_failed(),
				message: e.message || (restart ? m.stacks_modal_apply_error() : m.stacks_modal_save_error()),
				details: e.details
			};
		} finally {
			saving = false;
		}
	}

	// Handle path change confirmation - move files to new location and proceed
	function confirmPathChangeAndMove() {
		showPathChangeConfirm = false;
		handleSave(pendingSaveRestart, pathChangeOldDir, false, pendingSaveOptions);
	}

	// Handle path change - keep old files and proceed (just save without moving)
	function confirmPathChangeKeepFiles() {
		showPathChangeConfirm = false;
		// Pass empty string to skip move check (undefined means "not checked yet")
		handleSave(pendingSaveRestart, '', false, pendingSaveOptions);
	}

	function tryClose() {
		if (isDirty || backupPanelRef?.isDirty()) {
			showConfirmClose = true;
		} else {
			handleClose();
		}
	}

	function handleClose() {
		// Clear any pending validation timer
		if (validateTimer) {
			clearTimeout(validateTimer);
			validateTimer = null;
		}
		// Reset mode back to prop values
		mode = propMode;
		stackName = propStackName;
		// Reset all state
		newStackName = '';
		error = null;
		loadError = null;
		loadErrorPath = null;
		rawEnvContent = '';
		errors = {};
		formIcon = null;
		pendingUploadImage = null;
		composeContent = '';
		envVars = [];
		envValidation = null;
		isDirty = false;
		existingSecretKeys = new Set();
		hadExistingDbVars = false;
		activeTab = 'editor';
		showConfirmClose = false;
		codeEditorRef = null;
		operationError = null;
		// Reset path state
		workingComposePath = '';
		workingEnvPath = '';
		originalComposePath = null;
		originalEnvPath = null;
		loadedComposeHash = null;
		loadedEnvHash = null;
		savedRawEnv = null;
		fileConflict = null;
		fileConflictProceed = null;
		autoComputedComposePath = '';
		pathSource = null;
		browsedBaseDirectory = null;
		needsFileLocation = false;
		stackContainers = [];
		showFileBrowser = false;
		// Reset path change confirmation state
		showPathChangeConfirm = false;
		pathChangeOldDir = null;
		pathChangeFileCount = 0;
		pendingSaveRestart = false;
		pendingSaveOptions = undefined;
		// Reset browse confirmation state
		showBrowseConfirm = false;
		pendingBrowsePath = null;
		pendingBrowseName = null;
		onClose();
	}

	function discardAndClose() {
		showConfirmClose = false;
		handleClose();
	}

	// Initialize when dialog opens - ONLY ONCE per open
	let hasInitialized = $state(false);
	$effect(() => {
		if (open && !hasInitialized) {
			hasInitialized = true;
			// Reset mode to prop values on each open
			mode = propMode;
			stackName = propStackName;
			pathHintEnvId = activeEnvId;
			// Clear any compose-validate panel state from a previous open (the modal is
			// persistently mounted, so $state survives close/reopen - even across envs).
			validatePanelOpen = false;
			validateReport = null;
			validateError = null;
			validateLoading = false;
			validateActiveLine = null;
			validateSeq++;
			// Same reasoning: a pick from a previous open must not count as one here.
			secretProviderTouched = false;
			// Same reasoning for the docked deploy output: without this, reopening the
			// modal for a *different* stack would still show the previous stack's title,
			// lines and status ("Redeploying A" / "Succeeded" while looking at stack B).
			// A reopen of the *same* stack while its own deploy is still running loses the
			// lines accumulated so far, but only until the next line arrives (the poll loop
			// in sse-fetch.ts keeps running regardless of this modal's open state, same as
			// ComposeOutputModal) or the job finishes -- finishOutput's `outputLines.length
			// === 0 && output` fallback then refills the whole transcript from the job's
			// final output. That brief, self-correcting gap is preferable to a stale result
			// silently misattributed to the wrong stack.
			outputTitle = '';
			outputLines = [];
			outputRunning = false;
			outputOk = undefined;
			outputMs = undefined;
			outputExitCode = undefined;
			outputStartedAt = 0;
			if (mode === 'edit' && stackName) {
				loadComposeFile().then(() => {
					// Auto-validate after loading
					validateEnvVars();
					runProbe();
				});
			} else if (mode === 'create') {
				// Set default compose content for create mode (library templates override default)
				composeContent = initialCompose || defaultCompose;
				if (initialStackName) {
					newStackName = initialStackName;
				}
				isDirty = false; // Reset dirty flag for new modal
				loading = false;
				// The modal stays mounted, so a binding from a previous open would
				// otherwise carry into the new stack.
				formSecretProviderId = null;
				applyDefaultSecretProvider();
				// Auto-validate default compose
				validateEnvVars();
				runProbe();
			}
		} else if (!open) {
			hasInitialized = false; // Reset when modal closes
		}
	});

	// Re-validate when the env vars change (a name affects missing/defined status, a
	// value can be an inline provider ref). The dependency is the key=value shape alone:
	// validateEnvVars writes envValidation, so reading it reactively here would make
	// this effect re-trigger itself and probe the provider forever on an idle editor.
	$effect(() => {
		const shape = envVars.map((v) => `${v.key.trim()}=${(v.value ?? '').trim()}`).join('\u0000');
		if (!open || !untrack(() => envValidation)) return;
		void shape;

		// Debounce to avoid too many API calls while typing
		const timeout = setTimeout(() => {
			validateEnvVars();
			runProbe();
		}, 800);

		return () => clearTimeout(timeout);
	});

	// Pre-fetched default base directory for create mode (fetched once on open/env change)
	let defaultStackDir = $state<string | null>(null);

	async function fetchDefaultBasePath(envId: number | null, location: string | null) {
		const params = new URLSearchParams({ name: '__placeholder__' });
		if (envId) params.set('env', String(envId));
		if (location) params.set('location', location);
		try {
			const r = await fetch(`/api/stacks/default-path?${params}`);
			if (r.ok) {
				const data = await r.json();
				// Extract base dir by removing the placeholder name
				defaultStackDir = data.stackDir.replace('/__placeholder__', '');
			}
		} catch {
			// Ignore fetch errors
		}
	}

	// Fetch default base path when modal opens or environment changes
	$effect(() => {
		if (!open || mode !== 'create') return;
		const envId = activeEnvId;
		const location = $appSettings.primaryStackLocation;
		fetchDefaultBasePath(envId, location);
	});

	// Auto-update default paths when stack name changes in create mode
	// This unified effect handles both default paths and browsed directory paths
	$effect(() => {
		if (mode !== 'create' || !open) return;

		const name = newStackName.trim();

		// User selected a specific file - paths are locked, don't touch them
		if (pathSource === 'custom') return;

		// No name entered yet - clear paths but preserve browsed state
		if (!name) {
			workingComposePath = '';
			workingEnvPath = '';
			autoComputedComposePath = '';
			if (!browsedBaseDirectory) {
				pathSource = null;
			}
			return;
		}

		// User browsed and selected a directory - build path from that base
		if (browsedBaseDirectory) {
			workingComposePath = `${browsedBaseDirectory}/${name}/compose.yaml`;
			workingEnvPath = `${browsedBaseDirectory}/${name}/.env`;
			pathSource = 'browsed';
			return;
		}

		// Use pre-fetched default base directory
		if (defaultStackDir) {
			const dir = `${defaultStackDir}/${name}`;
			autoComputedComposePath = `${dir}/compose.yaml`;
			workingComposePath = `${dir}/compose.yaml`;
			workingEnvPath = `${dir}/.env`;
			pathSource = 'default';
		}
	});
</script>

<Dialog.Root
	bind:open
	onOpenChange={(isOpen) => {
		if (isOpen) {
			focusFirstInput();
		} else {
			// Prevent closing if there are unsaved changes (stack edits OR a half-edited
			// backup schedule in the embedded panel) - show confirmation instead
			if (isDirty || backupPanelRef?.isDirty()) {
				// Re-open the dialog and show confirmation
				open = true;
				showConfirmClose = true;
			} else {
				// No unsaved changes - reset state
				handleClose();
			}
		}
	}}
>
	<Dialog.Content
		class="max-w-none w-full h-dvh max-lg:top-0 max-lg:translate-y-0 max-lg:rounded-none lg:w-[calc(100vw-4rem)] lg:h-[95vh] flex flex-col p-0 gap-0 shadow-xl border-zinc-200 dark:border-zinc-700"
		showCloseButton={false}
	>
		<Dialog.Header class="px-3 py-1.5 lg:px-5 lg:py-3 border-b border-zinc-200 dark:border-zinc-700 flex-shrink-0">
			<div class="flex items-center justify-between">
				<div class="flex min-w-0 items-center gap-3">
					<div class="flex min-w-0 items-center gap-2">
						<!-- The stack icon is Dockhand metadata (stored via the /icon API), not
						     repo content, so it stays editable even for a read-only git stack. -->
						<button
							type="button"
							title={m.stacks_modal_change_icon()}
							onclick={() => (showIconPicker = true)}
							class="p-1.5 rounded-md bg-zinc-200 dark:bg-zinc-700 hover:ring-2 hover:ring-primary transition-shadow"
						>
							{#if pendingUploadImage}
								<img src={pendingUploadImage} alt="" class="w-4 h-4 rounded object-cover" />
							{:else if formIcon}
								<StackIcon icon={formIcon} {stackName} envId={activeEnvId} class="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
							{:else}
								<Layers class="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
							{/if}
						</button>
						<div class="min-w-0">
							<Dialog.Title class="text-sm font-semibold text-zinc-800 dark:text-zinc-100 flex items-center gap-1.5 flex-wrap max-lg:wrap-anywhere text-start">
								{#if mode === 'create'}
									{m.stacks_modal_create_title()}
								{:else}
									{stackName}
								{/if}
								{#if propMode === 'create' && envChoices.length > 1}
									<HeaderEnvPicker bind:value={pickedCreateEnvId} choices={envChoices} />
								{:else if activeEnvName}
									{@const activeEnvRow = $environments.find((e) => e.id === activeEnvId)}
									<span class="font-semibold inline-flex min-w-0 items-center gap-1">
										{m.modalheader_on_env()}
										{#if activeEnvRow}<EnvironmentIcon icon={activeEnvRow.icon || 'globe'} envId={activeEnvRow.id} class="w-4 h-4 text-amber-600 dark:text-amber-400" />{/if}
										<span class="text-amber-600 dark:text-amber-400">{activeEnvName}</span>
									</span>
								{/if}
							</Dialog.Title>
							<Dialog.Description class="max-lg:sr-only text-xs text-zinc-500 dark:text-zinc-400">
								{#if mode === 'create'}
									{m.stacks_modal_create_description()}
								{:else if readonly}
									{m.stacks_modal_view_description()}
								{:else}
									{m.stacks_modal_edit_description()}
								{/if}
							</Dialog.Description>
						</div>
					</div>
				</div>

				<div class="flex items-center gap-1">
					{#if !readonly && mode === 'edit' && onConvertToGit}
						<DropdownMenu.Root>
							<DropdownMenu.Trigger>
								<button
									class="p-1.5 rounded-md text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
									aria-label={m.stacks_modal_more_actions()}
								>
									<EllipsisVertical class="w-4 h-4" />
								</button>
							</DropdownMenu.Trigger>
							<DropdownMenu.Content align="end" class="w-44 border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-800">
								<DropdownMenu.Item class="flex items-center gap-2 cursor-pointer text-sm" onSelect={onConvertToGit} disabled={saving || loading}>
									<GitGraph class="w-4 h-4 shrink-0" />
									{m.stacks_git_convert_to_git()}
								</DropdownMenu.Item>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
					{/if}
					<!-- Close button -->
					<button
						onclick={tryClose}
						aria-label={m.ui_close()}
						class="p-2.5 lg:p-1.5 rounded-md text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
					>
						<X class="w-4 h-4" />
					</button>
				</div>
			</div>
		</Dialog.Header>

		<!-- View tabs — left-aligned underline bar under the header, matched to
		     GitStackModal for a consistent look across the stack modals. -->
		<div class="flex items-center gap-1 border-b border-zinc-200 px-1 lg:px-5 dark:border-zinc-700 flex-shrink-0 overflow-x-auto overflow-y-hidden whitespace-nowrap [&>button]:shrink-0 max-lg:[&>button]:px-2">
			<button
				type="button"
				aria-pressed={editing && !envOnly}
				class="relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors {editing && !envOnly ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
				onclick={() => activeTab = 'editor'}
			>
				<Code class="h-3.5 w-3.5" /> {singlePane.current ? m.containers_inspect_tab_compose() : m.stacks_modal_tab_editor()}
			</button>
			{#if singlePane.current}
				<button
					type="button"
					aria-pressed={envOnly}
					class="relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors {envOnly ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
					onclick={() => activeTab = 'env'}
				>
					<FileText class="h-3.5 w-3.5" /> {m.stacks_modal_env_file()}
				</button>
			{/if}
			<button
				type="button"
				aria-pressed={activeTab === 'graph'}
				class="relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors {activeTab === 'graph' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
				onclick={() => activeTab = 'graph'}
			>
				<GitGraph class="h-3.5 w-3.5" /> {m.stacks_modal_tab_graph()}
			</button>
			<!-- BETA GATE: Backups tab hidden unless FEAT_BACKUPS_ENABLED (see features.ts).
			     Also hidden for UNTRACKED stacks: with no known compose file the backup
			     would be incomplete (can't redeploy at restore), so the backend refuses
			     it (assertStackBackupable) — don't offer it in the UI either. -->
			{#if mode === 'edit' && $page.data.backupsEnabled && !needsFileLocation}
				<button
					type="button"
					aria-pressed={activeTab === 'backups'}
					class="relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors {activeTab === 'backups' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
					onclick={() => activeTab = 'backups'}
				>
					<Archive class="h-3.5 w-3.5" /> {m.nav_backups()}
					{#if backupCount > 0}<span class="bg-primary/15 text-primary text-[10px] px-1.5 rounded-full font-medium">{backupCount}</span>{/if}
					{#if backupTally.ok > 0}<span class="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 text-[10px] font-medium text-emerald-500"><Check class="w-2.5 h-2.5" />{backupTally.ok}</span>{/if}
					{#if backupTally.failed > 0}<span class="inline-flex items-center gap-0.5 rounded-full bg-red-500/15 px-1.5 text-[10px] font-semibold text-red-500"><X class="w-2.5 h-2.5" />{backupTally.failed}</span>{/if}
				</button>
			{/if}
			<!-- Deploys tab: recorded run history (keyed by stackName+env, independent of
			     the local compose file). Shown with a synced compose, OR -- for a
			     read-only / not-yet-synced git stack with no local compose -- only when
			     there is history to show, so an empty tab never appears. Edit mode only,
			     where stackName/envId are known. -->
			{#if mode === 'edit' && (!needsFileLocation || deploysHistoryExists)}
				<button
					type="button"
					aria-pressed={activeTab === 'deploys'}
					class="relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors {activeTab === 'deploys' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
					onclick={() => activeTab = 'deploys'}
				>
					<History class="h-3.5 w-3.5" /> {m.stacks_modal_tab_deploys()}
					{#if deploysTally.ok > 0}
						<span class="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 text-[10px] font-medium text-emerald-500"><Check class="h-2.5 w-2.5" />{deploysTally.ok}</span>
					{/if}
					{#if deploysTally.failed > 0}
						<span class="inline-flex items-center gap-0.5 rounded-full bg-red-500/15 px-1.5 text-[10px] font-semibold text-red-500"><X class="h-2.5 w-2.5" />{deploysTally.failed}</span>
					{/if}
					{#if deploysTally.total > 0 && deploysTally.ok === 0 && deploysTally.failed === 0}
						<Badge variant="secondary" class="ml-0.5 h-4 min-w-4 justify-center rounded-full px-1 text-[10px] tabular-nums">{deploysTally.total}</Badge>
					{/if}
				</button>
			{/if}
		</div>

		<!-- Wrapper spanning the editor area + the live output panel below it, so the
		     output panel's height can be a percentage of THIS combined space rather than
		     of the whole dialog (which also includes the fixed header/tabs/footer). -->
		<div
			bind:this={outputAreaRef}
			class="flex-1 min-h-0 flex flex-col {isDraggingOutputSplit ? 'select-none' : ''}"
		>
		<div class="flex-1 overflow-hidden max-lg:overflow-y-auto flex flex-col min-h-0">
			{#if errors.compose}
				<Alert.Root variant="destructive" class="mx-6 mt-4">
					<TriangleAlert class="h-4 w-4" />
					<Alert.Description>{errors.compose}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if mode === 'edit' && loading}
				<div class="flex-1 flex items-center justify-center">
					<div class="flex items-center gap-3 text-zinc-400 dark:text-zinc-500">
						<Loader2 class="w-5 h-5 animate-spin" />
						<span>{m.stacks_modal_loading_compose()}</span>
					</div>
				</div>
			{:else if mode === 'edit' && loadError && (editing || activeTab === 'graph')}
				<div class="flex-1 flex items-center justify-center p-6" data-testid="stack-compose-load-error">
					<div class="text-center max-w-xl">
						<div class="w-12 h-12 rounded-full bg-amber-500/10 flex items-center justify-center mx-auto mb-4">
							<AlertCircle class="w-6 h-6 text-amber-500" />
						</div>
						<h3 class="text-lg font-medium mb-2">{m.stacks_modal_load_compose_failed()}</h3>
						<p class="text-sm text-zinc-500 dark:text-zinc-400 break-words">{loadError}</p>
						{#if loadErrorPath && !loadError.includes(loadErrorPath)}
							<code class="mt-2 block text-xs text-zinc-500 break-all">{loadErrorPath}</code>
						{/if}
					</div>
				</div>
			{:else}
				<!-- Tags (edit mode: stack has a stable name+env key) -->
				{#if mode === 'edit' && stackName}
					<div class="px-3 py-1 lg:px-6 lg:py-3 border-b border-zinc-200 dark:border-zinc-700 flex items-center gap-2 flex-wrap">
						<Label class="text-xs text-zinc-500 dark:text-zinc-400">{m.stacks_modal_tags()}</Label>
						<StackTagsSection {stackName} envId={activeEnvId} />
					</div>
				{/if}

				<!-- Stack name and location inputs (create mode only) -->
				{#if mode === 'create'}
					<div class="px-3 py-2 lg:px-6 lg:py-4 border-b border-zinc-200 dark:border-zinc-700">
						<div class="flex gap-4 items-start">
							<div class="flex-1 max-w-xs space-y-1">
								<Label for="stack-name">{m.stacks_modal_stack_name()}</Label>
								<Input
									id="stack-name"
									bind:value={newStackName}
									placeholder="my-stack"
									class={errors.stackName ? 'border-destructive focus-visible:ring-destructive' : ''}
									oninput={() => errors.stackName = undefined}
								/>
								{#if errors.stackName}
									<p class="text-xs text-destructive">{errors.stackName}</p>
								{/if}
							</div>
						</div>
					</div>
				{/if}

				<!-- File location needed banner -->
				{#if mode === 'edit' && needsFileLocation && !readonly}
					<div class="px-4 py-3 border-b border-zinc-200 dark:border-zinc-700 bg-amber-50/50 dark:bg-amber-950/20">
						<div class="flex items-start gap-3">
							<AlertCircle class="w-4 h-4 shrink-0 text-amber-500 mt-0.5" />
							<div class="flex-1 min-w-0">
								<p class="text-sm text-zinc-600 dark:text-zinc-400 mb-2">
									<span class="font-medium text-amber-800 dark:text-amber-300">{m.stacks_modal_untracked_title()}</span> {m.stacks_modal_untracked_description()}
								</p>
								{#if stackContainers.length > 0}
									<div class="text-xs text-zinc-500 dark:text-zinc-400">
										<span class="font-medium text-zinc-700 dark:text-zinc-300">{m.stacks_modal_running_containers()}</span>
										<div class="mt-1.5 flex flex-wrap gap-1.5">
											{#each stackContainers as container}
												<span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs {container.state === 'running' ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'}">
													<Box class="w-3 h-3" />
													{container.name}
												</span>
											{/each}
										</div>
									</div>
								{/if}
							</div>
						</div>
					</div>
				{/if}

				<!-- Content area -->
				<div bind:this={containerRef} style:--compose-width={`${splitRatio}%`} class="flex-1 min-h-0 max-lg:min-h-64 flex flex-col {isDraggingSplit ? 'select-none' : ''}">
					{#if editing}
						<!-- Path bars row -->
						<div class="flex items-center max-lg:flex-wrap max-lg:[&_button]:min-h-8 max-lg:[&_button]:min-w-8 border-b border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/30">
							{#if readonly}
								<span class="ml-4 flex shrink-0 items-center gap-1 rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-2xs font-medium text-purple-600 dark:text-purple-400" title={m.stacks_modal_git_readonly_title()}>
									<GitBranch class="h-3 w-3" /> {m.stacks_modal_git_readonly()}
								</span>
								{#if gitInfo && (gitInfo.commit || gitInfo.url || gitInfo.branch)}
									<div class="mx-3 lg:mr-0 flex min-w-0 items-center gap-3 text-2xs text-muted-foreground max-lg:overflow-x-auto">
										{#if gitInfo.commit}
											<span class="flex shrink-0 items-center gap-1">
												<GitCommitHorizontal class="h-3.5 w-3.5 shrink-0 opacity-70" />
												<code class="font-mono">{gitInfo.commit}</code>
												<button type="button" class="rounded p-0.5 hover:bg-muted transition-colors" title={m.stacks_modal_copy_commit_hash()} onclick={() => copyText(gitInfo.commit ?? null, (v) => gitCommitCopied = v)}>
													{#if gitCommitCopied === 'ok'}<Check class="h-3 w-3 text-green-500" />{:else}<Copy class="h-3 w-3" />{/if}
												</button>
											</span>
										{/if}
										{#if gitInfo.url}
											<span class="flex min-w-0 items-center gap-1">
												<Github class="h-3.5 w-3.5 shrink-0 opacity-70" />
												<span class="truncate">{gitInfo.url}</span>
												<button type="button" class="rounded p-0.5 hover:bg-muted transition-colors shrink-0" title={m.stacks_modal_copy_repository_url()} onclick={() => copyText(gitInfo.url ?? null, (v) => gitUrlCopied = v)}>
													{#if gitUrlCopied === 'ok'}<Check class="h-3 w-3 text-green-500" />{:else}<Copy class="h-3 w-3" />{/if}
												</button>
											</span>
										{/if}
										{#if gitInfo.branch}
											<span class="flex shrink-0 items-center gap-1">
												<GitBranch class="h-3.5 w-3.5 shrink-0 opacity-70" />
												<span>{gitInfo.branch}</span>
											</span>
										{/if}
									</div>
								{/if}
								<div class="basis-full lg:hidden"></div>
							{/if}
							<!-- Compose path -->
							<div class="min-w-0 flex-1 lg:flex-none lg:w-[var(--compose-width)] px-2 py-1 lg:px-4 lg:py-2" class:hidden={envOnly}>
								<PathBarItem
									label={m.stacks_modal_compose_file()}
									path={workingComposePath || null}
									placeholder="/path/to/compose.yaml"
									copied={composePathCopied}
									onCopy={() => copyText(workingComposePath, (v) => composePathCopied = v)}
									onBrowse={readonly || !$canBrowseDockhandHost ? undefined : openComposeBrowser}
									onChangeLocation={mode === 'edit' && !needsFileLocation && !readonly && $canBrowseDockhandHost ? openChangeLocationBrowser : undefined}
									defaultText={mode === 'create' ? m.stacks_modal_path_enter_name_above() : m.stacks_modal_path_not_specified()}
									sourceHint={pathSourceHint}
								/>
							</div>
							<!-- Divider spacer -->
							<div class="w-1 flex-shrink-0 max-lg:hidden"></div>
							<!-- Env path -->
							<div class="flex-1 min-w-0 px-2 py-1 lg:px-4 lg:py-2 bg-zinc-100/50 dark:bg-zinc-800/50" class:hidden={composeOnly}>
								<PathBarItem
									label={m.stacks_modal_env_file()}
									path={displayEnvPath || null}
									placeholder={m.stacks_modal_env_path_placeholder()}
									copied={envPathCopied}
									onCopy={() => copyText(displayEnvPath, (v) => envPathCopied = v)}
									onBrowse={readonly || !$canBrowseDockhandHost ? undefined : openEnvBrowser}
									defaultText={mode === 'create' ? m.stacks_modal_path_enter_name_above() : m.stacks_modal_path_not_specified()}
									isSuggested={isEnvPathSuggested}
								/>
							</div>
							<!-- Theme toggle -->
							<div class="flex items-center px-2 shrink-0">
								<button
									onclick={toggleEditorTheme}
									class="p-1 rounded text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
									title={editorTheme === 'light' ? m.stacks_modal_theme_switch_dark() : m.stacks_modal_theme_switch_light()}
								>
									{#if editorTheme === 'light'}
										<Moon class="w-3.5 h-3.5" />
									{:else}
										<Sun class="w-3.5 h-3.5" />
									{/if}
								</button>
							</div>
						</div>
						<!-- Editor panels row -->
						<div class="flex-1 min-h-0 flex">
							<!-- Compose editor panel -->
							<div class="w-full lg:w-[var(--compose-width)] flex-shrink-0 flex flex-col min-w-0" class:hidden={envOnly}>
								{#if open}
									<div class="flex-1 p-1.5 lg:p-3 min-h-0">
										{#if readonly && needsFileLocation && !composeContent}
											<div class="h-full rounded-md border border-dashed border-zinc-300 dark:border-zinc-600 bg-zinc-50 dark:bg-zinc-800/30 flex flex-col items-center justify-center text-center px-8">
												<GitGraph class="w-12 h-12 text-zinc-300 dark:text-zinc-600 mb-4" />
												<h3 class="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">{m.stacks_modal_compose_not_available()}</h3>
												<p class="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm">
													{m.stacks_modal_compose_not_available_hint()}
												</p>
											</div>
										{:else if needsFileLocation && !composeContent}
											<!-- Empty state for untracked stacks -->
											<div class="h-full overflow-y-auto rounded-md border border-dashed border-zinc-300 dark:border-zinc-600 bg-zinc-50 dark:bg-zinc-800/30 flex flex-col items-center text-center px-4 py-6 sm:px-8">
												<FolderOpen class="w-12 h-12 text-zinc-300 dark:text-zinc-600 mb-4" />
												<h3 class="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">{m.stacks_modal_no_compose_selected()}</h3>
												<p class="text-xs text-zinc-500 dark:text-zinc-400 mb-4 max-w-sm">
													{m.stacks_modal_no_compose_selected_hint()}
												</p>
												{#if mode === 'edit' && pathHintEnvId && $canAccess('stacks', 'edit') && $canBrowseDockhandHost}
													<DetectedComposeFile
														{stackName}
														envId={pathHintEnvId}
														disabled={loading || saving || pathHintEnvId !== activeEnvId}
														onSelect={handleComposeSelect}
													/>
												{/if}
												{#if $canBrowseDockhandHost}
												<Button variant="outline" size="sm" onclick={openComposeBrowser}>
													<FolderOpen class="w-4 h-4" />
													{m.stacks_modal_browse_compose_file()}
												</Button>
												{/if}
												<!-- Info box explaining what happens -->
												<div class="mt-6 max-w-md flex items-start gap-2.5 text-xs bg-zinc-100 dark:bg-zinc-800/50 border border-zinc-200 dark:border-zinc-700 rounded-md px-3 py-2.5 text-left">
													<Info class="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
													<span><span class="font-medium text-amber-600 dark:text-amber-400">{m.stacks_modal_select_info_title()}</span> <span class="text-zinc-600 dark:text-zinc-400">{m.stacks_modal_select_info_text()}</span></span>
												</div>
											</div>
										{:else}
											<div class="h-full flex flex-col">
												<!-- Copy + Validate button row -->
												<div class="flex justify-end items-center gap-1 mb-1 max-lg:[&>button]:min-h-8">
													<Button
														variant="ghost"
														size="sm"
														class="h-6 px-2 text-xs text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
														onclick={runComposeValidate}
														disabled={!composeContent}
														title={m.stacks_modal_validate_title()}
													>
														{#if validateLoading}
															<Loader2 class="w-3 h-3 animate-spin" />
														{:else}
															<ListChecks class="w-3 h-3" />
														{/if}
														{m.stacks_modal_validate()}
													</Button>
													<Button
														variant="ghost"
														size="sm"
														class="h-6 px-2 text-xs text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
														onclick={() => copyText(composeContent, (v) => composeContentCopied = v)}
														disabled={!composeContent}
													>
														{#if composeContentCopied === 'error'}
															<Tooltip.Root open>
																<Tooltip.Trigger>
																	<XCircle class="w-3 h-3 text-red-500" />
																</Tooltip.Trigger>
																<Tooltip.Content>{m.stacks_modal_copy_requires_https()}</Tooltip.Content>
															</Tooltip.Root>
															{m.stacks_modal_copy_failed()}
														{:else if composeContentCopied === 'ok'}
															<Check class="w-3 h-3 text-green-500" />
															{m.stacks_modal_copied()}
														{:else}
															<Copy class="w-3 h-3" />
															{m.stacks_modal_copy()}
														{/if}
													</Button>
												</div>
												<div bind:this={editorRowRef} class="flex-1 min-h-0 flex max-lg:flex-col max-lg:gap-1">
													<CodeEditor
														bind:this={codeEditorRef}
														value={composeContent}
														language="yaml"
														{readonly}
														theme={editorTheme}
														onchange={readonly ? undefined : handleComposeChange}
														variableMarkers={variableMarkers}
														lintMarkers={validateMarkers}
														onLintClick={openValidateAtLine}
														class="flex-1 min-w-0 min-h-0 rounded-md overflow-hidden border border-zinc-200 dark:border-zinc-700"
													/>
													{#if validatePanelOpen}
														<!-- Resize handle -->
														<div
															class="max-lg:hidden w-1 mx-1 flex-shrink-0 rounded bg-zinc-200 dark:bg-zinc-700 hover:bg-blue-400 dark:hover:bg-blue-500 cursor-col-resize transition-colors flex items-center justify-center group {isDraggingValidate ? 'bg-blue-500 dark:bg-blue-400' : ''}"
															onmousedown={startValidateDrag}
															role="separator"
															aria-orientation="vertical"
															tabindex="0"
														>
															<div class="w-4 h-8 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity {isDraggingValidate ? 'opacity-100' : ''}">
																<GripVertical class="w-3 h-3 text-white" />
															</div>
														</div>
														<div class="shrink-0 min-h-0 max-lg:h-1/2" style:width={singlePane.current ? null : `${validatePanelWidth}px`}>
															<ComposeValidatePanel
																bind:this={validatePanelRef}
																report={validateReport}
																loading={validateLoading}
																error={validateError}
																activeLine={validateActiveLine}
																onClose={closeValidatePanel}
																onJumpToLine={jumpToComposeLine}
																onRevalidate={runComposeValidate}
																onApplyFix={applyValidateFix}
															/>
														</div>
													{/if}
												</div>
											</div>
										{/if}
									</div>
								{/if}
							</div>
							<!-- Resizable divider -->
							<div
								class="max-lg:hidden w-1 flex-shrink-0 bg-zinc-200 dark:bg-zinc-700 hover:bg-blue-400 dark:hover:bg-blue-500 cursor-col-resize transition-colors flex items-center justify-center group {isDraggingSplit ? 'bg-blue-500 dark:bg-blue-400' : ''}"
								onmousedown={startSplitDrag}
								role="separator"
								aria-orientation="vertical"
								tabindex="0"
							>
								<div class="w-4 h-8 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity {isDraggingSplit ? 'opacity-100' : ''}">
									<GripVertical class="w-3 h-3 text-white" />
								</div>
							</div>
							<!-- Environment variables panel -->
							<div class="flex-1 min-w-0 flex flex-col overflow-hidden bg-zinc-50 dark:bg-zinc-800/50" class:hidden={composeOnly}>
								<SecretProviderPicker
									bind:secretProviderId={formSecretProviderId}
									bind:envVars
									providers={secretProviders}
									{readonly}
									onchange={() => { secretProviderTouched = true; markDirty(); debouncedValidate(); }}
								/>
								<StackEnvVarsPanel
									bind:this={envVarsPanelRef}
									bind:variables={envVars}
									bind:rawContent={rawEnvContent}
									validation={effectiveValidation}
									existingSecretKeys={mode === 'edit' ? existingSecretKeys : new Set()}
									injectedSecretKeys={mode === 'edit' ? injectedSecretKeys : []}
									providerType={selectedProviderType}
									providerName={selectedProviderName}
									providerBound={selectedProviderBound}
									{probeError}
									{providerKeySet}
									{readonly}
									onchange={() => { markDirty(); debouncedValidate(); }}
									theme={editorTheme}
									infoText={m.stacks_modal_env_info()}
								/>
							</div>
						</div>
					{:else if activeTab === 'graph'}
						<!-- Graph tab: Full width -->
						<ComposeGraphViewer
							bind:this={graphViewerRef}
							composeContent={composeContent || (mode === 'create' ? defaultCompose : '')}
							class="h-full flex-1"
							onContentChange={readonly ? undefined : handleGraphContentChange}
							{readonly}
						/>
					{:else if activeTab === 'backups' && !needsFileLocation}
						<!-- Backups tab (never for untracked stacks — see the tab gate above) -->
						<div class="h-full flex-1 overflow-auto p-4">
							<BackupPanel
								bind:this={backupPanelRef}
								containerName={stackName}
								volumes={stackVolumes}
								type="stack"
								environmentId={activeEnvId ?? undefined}
								onTally={(t) => (backupTally = t)}
							/>
						</div>
					{:else if activeTab === 'deploys' && (!needsFileLocation || deploysHistoryExists)}
						<!-- Deploys tab: shown with a synced compose, or when a read-only /
						     not-yet-synced stack still has run history to show. -->
						<div class="flex h-full min-h-0 flex-1 flex-col p-4">
							<DeploysPanel {stackName} envId={activeEnvId} theme={editorTheme} reloadKey={deploysReloadKey} onTally={(t) => (deploysTally = t)} />
						</div>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Live output for Create & Start / Save & redeploy, rendered below the editor instead
		     of handing the user off to a separate window (see save-close-policy.ts for how long
		     the dialog then stays open). Only takes up space once there is something to show,
		     and only then does its resize divider exist -- a handle that drags nothing is worse
		     than no handle. -->
		{#if outputRunning || outputLines.length > 0}
			<!-- Resizable divider (height, not width -- drag up/down to resize the output panel) -->
			<div
				class="h-1 shrink-0 bg-zinc-200 dark:bg-zinc-700 hover:bg-blue-400 dark:hover:bg-blue-500 cursor-row-resize transition-colors flex items-center justify-center group {isDraggingOutputSplit ? 'bg-blue-500 dark:bg-blue-400' : ''}"
				onmousedown={startOutputSplitDrag}
				role="separator"
				aria-orientation="horizontal"
				tabindex="0"
			>
				<div class="w-8 h-4 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity {isDraggingOutputSplit ? 'opacity-100' : ''}">
					<GripHorizontal class="w-3 h-3 text-white" />
				</div>
			</div>
			<div class="shrink-0 flex flex-col min-h-0" style="height: {outputSplitRatio}%">
				<div class="px-5 py-1.5 text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-2 flex-shrink-0">
					<DeployOutputHeader
						verb={outputVerb}
						{stackName}
						stackIcon={formIcon}
						envId={activeEnvId}
						state={outputState}
						statusLine={outputStatusLine}
						iconClass="w-3.5 h-3.5"
					/>
					{#if !outputRunning}
						<button
							type="button"
							onclick={closeOutput}
							title={m.stacks_modal_close_output()}
							class="ml-auto p-0.5 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
						>
							<X class="w-3.5 h-3.5" />
						</button>
					{/if}
				</div>
				<LogViewer
					logs={outputLines.join('\n')}
					title={outputTitle}
					autoRefresh={false}
					autoScroll={outputRunning}
					class="flex-1 min-h-0"
					theme={editorTheme}
				/>
			</div>
		{/if}
		</div>

		<!-- Footer -->
		<div class="px-2 py-1.5 lg:px-5 lg:py-2.5 border-t border-zinc-200 dark:border-zinc-700 flex items-center justify-between flex-shrink-0 max-lg:gap-1 max-sm:flex-col">
			<div class="text-xs text-zinc-500 dark:text-zinc-400">
				{#if readonly}
					{m.stacks_modal_read_only()}
				{:else if isDirty}
					<span class="text-amber-600 dark:text-amber-500">{m.stacks_modal_unsaved_changes()}</span>
				{:else}
					{m.stacks_modal_no_changes()}
				{/if}
				{#if ownStack && !readonly && mode === 'edit'}
					<span class="mt-1 flex items-center gap-1.5 max-w-md">
						<Info class="w-3.5 h-3.5 shrink-0" />
						{m.stacks_modal_own_stack_deploy_disabled()}
					</span>
				{/if}
			</div>

			<div class="flex items-center gap-2 max-sm:w-full max-sm:grid max-sm:grid-cols-2 max-sm:gap-1.5">
				{#if readonly}
					<Button class="col-span-full" onclick={tryClose}>{m.ui_close()}</Button>
				{:else}
					<Button variant="outline" onclick={tryClose} disabled={saving}>
						{m.stacks_modal_cancel()}
					</Button>
				{/if}

				{#if !readonly && mode === 'create'}
					<!-- Create mode buttons -->
					<Button variant="outline" onclick={() => handleCreate(false)} disabled={saving}>
						{#if saving}
							<Loader2 class="w-4 h-4 animate-spin" />
							{m.stacks_modal_creating()}
						{:else}
							<Save class="w-4 h-4" />
							{m.stacks_modal_create()}
						{/if}
					</Button>
					<!-- Split button: the label itself stays a direct, one-click action (the
					     common case) with the current defaults baked in; the chevron opens a
					     popover to override pull/build/forceRecreate before deploying. Two
					     separate <button> elements, both independently reachable by keyboard --
					     never one element whose behavior depends on click position. -->
					<div class="inline-flex col-span-full">
						<Button
							class="rounded-r-none max-sm:flex-1 max-sm:h-auto max-sm:whitespace-normal"
							onclick={() => handleCreate(true, false, createStartDefaults)}
							disabled={saving}
						>
							{#if saving}
								<Loader2 class="w-4 h-4 animate-spin" />
								{m.stacks_modal_starting()}
							{:else}
								<Play class="w-4 h-4" />
								{m.stacks_modal_create_and_start()}
							{/if}
						</Button>
						<RedeployPopover
							stackName={newStackName}
							envId={activeEnvId}
							disabled={saving}
							triggerVariant="chevron"
							defaultPull={createStartDefaults.pull}
							defaultBuild={createStartDefaults.build}
							defaultForceRecreate={createStartDefaults.forceRecreate}
							showPresets
							reason={hasBuildSection ? m.stacks_modal_build_reason() : undefined}
							onDeploy={(options) => handleCreate(true, false, options)}
						>
							{#snippet children()}
								<ChevronDown class="w-4 h-4" />
							{/snippet}
						</RedeployPopover>
					</div>
				{:else if !readonly}
					<!-- Edit mode buttons -->
					<Button variant="outline" class="min-w-24" onclick={() => handleSave(false)} disabled={saving || loading || (needsFileLocation && !workingComposePath.trim()) || !!loadError}>
						{#if saving && !savingWithRestart}
							<Loader2 class="w-4 h-4 animate-spin" />
							{m.stacks_modal_saving()}
						{:else}
							<Save class="w-4 h-4" />
							{m.stacks_modal_save()}
						{/if}
					</Button>
					<!-- Same split-button shape as Create & Start above. -->
					<div class="inline-flex col-span-full">
						<Button
							class="min-w-36 rounded-r-none max-sm:flex-1 max-sm:h-auto max-sm:whitespace-normal"
							onclick={() => handleSave(true, undefined, false, saveRedeployDefaults)}
							disabled={ownStack || saving || loading || (needsFileLocation && !workingComposePath.trim()) || !!loadError}
						>
							{#if saving && savingWithRestart}
								<Loader2 class="w-4 h-4 animate-spin" />
								{m.stacks_modal_deploying()}
							{:else}
								<Play class="w-4 h-4" />
								{m.stacks_modal_save_and_redeploy()}
							{/if}
						</Button>
						<RedeployPopover
							{stackName}
							envId={activeEnvId}
							disabled={ownStack || saving || loading || (needsFileLocation && !workingComposePath.trim()) || !!loadError}
							triggerVariant="chevron"
							defaultPull={saveRedeployDefaults.pull}
							defaultBuild={saveRedeployDefaults.build}
							defaultForceRecreate={saveRedeployDefaults.forceRecreate}
							showPresets
							forceRecreateReason={envVarCount > 0
								? m.stacks_modal_force_recreate_reason_on()
								: m.stacks_modal_force_recreate_reason_off()}
							reason={hasBuildSection ? m.stacks_modal_build_reason() : undefined}
							onDeploy={(options) => handleSave(true, undefined, false, options)}
						>
							{#snippet children()}
								<ChevronDown class="w-4 h-4" />
							{/snippet}
						</RedeployPopover>
					</div>
				{/if}
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<IconPickerModal bind:open={showIconPicker} value={formIcon} onselect={onIconSelect} title={m.stacks_modal_choose_icon()} />

<!-- Unsaved changes confirmation dialog -->
<Dialog.Root bind:open={showConfirmClose}>
	<Dialog.Content class="max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{m.stacks_modal_unsaved_changes()}</Dialog.Title>
			<Dialog.Description>
				{m.stacks_modal_unsaved_description()}
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex max-sm:flex-col justify-end gap-1.5 mt-4">
			<Button variant="outline" size="sm" onclick={() => showConfirmClose = false}>
				{m.stacks_modal_continue_editing()}
			</Button>
			<Button variant="destructive" size="sm" onclick={discardAndClose}>
				{m.stacks_modal_discard_changes()}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Path change confirmation dialog -->
<Dialog.Root bind:open={showPathChangeConfirm}>
	<Dialog.Content class="max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.stacks_modal_path_change_title()}</Dialog.Title>
			<Dialog.Description>
				{m.stacks_modal_path_change_description({ count: pathChangeFileCount })}
			</Dialog.Description>
		</Dialog.Header>
		{#if pathChangeOldDir}
			<div class="my-3 text-sm">
				<div class="flex items-center gap-2 text-muted-foreground font-mono text-xs bg-muted/50 px-2 py-1 rounded">
					<FolderOpen class="w-3.5 h-3.5 shrink-0 text-amber-500" />
					{pathChangeOldDir}
				</div>
			</div>
		{/if}
		<p class="text-sm text-muted-foreground">
			{m.stacks_modal_path_change_question()}
		</p>
		<div class="flex justify-end gap-1.5 mt-4">
			<Button variant="outline" size="sm" onclick={() => showPathChangeConfirm = false}>
				{m.stacks_modal_cancel()}
			</Button>
			<Button variant="secondary" size="sm" onclick={confirmPathChangeKeepFiles}>
				{m.stacks_modal_leave_files()}
			</Button>
			<Button variant="default" size="sm" onclick={confirmPathChangeAndMove}>
				<ArrowRight class="w-3.5 h-3.5" />
				{m.stacks_modal_move_files()}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Browse confirmation dialog (when selecting different file would replace content) -->
<Dialog.Root bind:open={showBrowseConfirm}>
	<Dialog.Content class="max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{m.stacks_modal_browse_confirm_title()}</Dialog.Title>
			<Dialog.Description>
				{m.stacks_modal_browse_confirm_description()}
			</Dialog.Description>
		</Dialog.Header>
		<div class="my-3 space-y-2 text-sm">
			<div class="flex items-start gap-2 text-muted-foreground">
				<span class="text-xs font-medium text-zinc-500 shrink-0 pt-0.5">{m.stacks_modal_browse_confirm_current()}</span>
				<code class="text-xs font-mono bg-muted px-1.5 py-0.5 rounded break-all">
					{workingComposePath || m.stacks_modal_browse_confirm_unsaved()}
				</code>
			</div>
			<div class="flex items-start gap-2">
				<ArrowRight class="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
				<span class="text-xs font-medium text-zinc-500 shrink-0 pt-0.5">{m.stacks_modal_browse_confirm_new()}</span>
				<code class="text-xs font-mono bg-muted px-1.5 py-0.5 rounded break-all">
					{pendingBrowsePath}
				</code>
			</div>
		</div>
		<div class="flex justify-end gap-1.5 mt-4">
			<Button variant="outline" size="sm" onclick={cancelBrowseConfirm}>
				{m.stacks_modal_cancel()}
			</Button>
			<Button variant="default" size="sm" onclick={confirmBrowseAndLoad}>
				{m.stacks_modal_replace_content()}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Persistence warning: chosen compose path is not under a Dockhand mount (#1524) -->
<Dialog.Root bind:open={showPersistenceWarn}>
	<Dialog.Content class="max-w-lg">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<TriangleAlert class="w-5 h-5 text-amber-500 shrink-0" />
				{m.stacks_modal_persistence_title()}
			</Dialog.Title>
		</Dialog.Header>
		<p class="text-sm text-muted-foreground mt-1">
			{persistenceWarnText}
		</p>
		<div class="flex justify-end gap-1.5 mt-4">
			<Button variant="default" size="sm" onclick={cancelPersistenceWarn}>
				{m.stacks_modal_persistence_pick_another()}
			</Button>
			<Button variant="outline" size="sm" onclick={confirmPersistenceWarn}>
				{m.stacks_modal_persistence_use_anyway()}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- A file changed on disk after the stack was opened; saving would overwrite it -->
<Dialog.Root open={fileConflict !== null} onOpenChange={(open) => { if (!open) cancelFileConflict(); }}>
	<Dialog.Content class="max-w-lg" data-testid="stack-file-conflict">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<TriangleAlert class="w-5 h-5 text-amber-500 shrink-0" />
				{m.stacks_modal_file_conflict_title()}
			</Dialog.Title>
		</Dialog.Header>
		<p class="text-sm text-muted-foreground mt-1">
			{fileConflict === 'env' ? m.stacks_modal_file_conflict_env() : m.stacks_modal_file_conflict_compose()}
		</p>
		<div class="flex justify-end gap-1.5 mt-4">
			<Button variant="ghost" size="sm" onclick={cancelFileConflict}>
				{m.stacks_modal_file_conflict_cancel()}
			</Button>
			<Button variant="default" size="sm" onclick={reloadConflictedFile}>
				{m.stacks_modal_file_conflict_reload()}
			</Button>
			<Button variant="outline" size="sm" onclick={confirmFileConflict}>
				{m.stacks_modal_file_conflict_overwrite()}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Change location confirmation dialog -->
<Dialog.Root bind:open={showChangeLocationConfirm}>
	<Dialog.Content class="max-w-lg">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<FolderSync class="w-5 h-5" />
				{m.stacks_modal_relocate_title()}
			</Dialog.Title>
			<Dialog.Description>
				{m.stacks_modal_relocate_description({ count: changeLocationFileCount })}
			</Dialog.Description>
		</Dialog.Header>
		<div class="my-3 space-y-1 text-sm">
			<div class="flex items-start gap-2 text-muted-foreground">
				<span class="text-xs font-medium text-zinc-500 shrink-0 w-10">{m.stacks_modal_relocate_from()}</span>
				<code class="text-xs font-mono bg-muted px-1.5 py-0.5 rounded break-all">
					{changeLocationOldDir}
				</code>
			</div>
			<div class="flex justify-center py-3">
				<ArrowDown class="w-4 h-4 text-amber-500" />
			</div>
			<div class="flex items-start gap-2">
				<span class="text-xs font-medium text-zinc-500 shrink-0 w-10">{m.stacks_modal_relocate_to()}</span>
				<code class="text-xs font-mono bg-muted px-1.5 py-0.5 rounded break-all">
					{pendingNewLocation}
				</code>
			</div>
		</div>
		<div class="flex justify-end gap-1.5 mt-4">
			<Button variant="outline" size="sm" onclick={cancelChangeLocation} disabled={movingLocation}>
				{m.stacks_modal_cancel()}
			</Button>
			<Button variant="default" size="sm" onclick={confirmChangeLocation} disabled={movingLocation}>
				{#if movingLocation}
					<Loader2 class="w-3.5 h-3.5 animate-spin" />
					{m.stacks_modal_moving()}
				{:else}
					<FolderSync class="w-3.5 h-3.5" />
					{m.stacks_modal_move_files()}
				{/if}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Stack already exists warning dialog -->
<Dialog.Root bind:open={showExistsWarning}>
	<Dialog.Content class="max-w-sm">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<TriangleAlert class="w-5 h-5 text-amber-500" />
				{m.stacks_modal_exists_title()}
			</Dialog.Title>
			<Dialog.Description>
				{m.stacks_modal_exists_description({ name: newStackName })}
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex justify-end mt-4">
			<Button size="sm" onclick={() => showExistsWarning = false}>
				{m.stacks_modal_ok()}
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Error dialog for failed operations -->
{#if operationError}
	{@const errorDialogOpen = true}
	<ErrorDialog
		open={errorDialogOpen}
		title={operationError.title}
		message={operationError.message}
		details={operationError.details}
		onClose={() => operationError = null}
	/>
{/if}

<!-- File browser for compose/env/location selection -->
<FilesystemBrowser
	bind:open={showFileBrowser}
	title={fileBrowserConfig.title}
	icon={fileBrowserConfig.icon}
	selectFilter={fileBrowserConfig.selectFilter}
	selectMode={fileBrowserConfig.selectMode}
	onSelect={fileBrowserConfig.onSelect}
	onClose={() => showFileBrowser = false}
/>
