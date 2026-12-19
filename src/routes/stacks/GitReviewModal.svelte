<script lang="ts">
	import { tick } from 'svelte';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import {
		GitBranch,
		GitCommitHorizontal,
		GitCompareArrows,
		RefreshCw,
		Loader2,
		Columns2,
		AlignJustify,
		FoldVertical,
		UnfoldVertical,
		CircleCheck,
		AlertTriangle,
		Rocket,
		ArrowRight,
		Server,
		FileDiff,
		Info,
		ListChecks,
		CircleX,
		TriangleAlert,
		GripVertical
	} from 'lucide-svelte';
	import CodeDiffView from '$lib/components/CodeDiffView.svelte';
	import HeaderEnvPicker from '$lib/components/HeaderEnvPicker.svelte';
	import ComposeValidatePanel, { type ValidateReport, type ValidateFinding } from './ComposeValidatePanel.svelte';
	import { compareFindings, buildValidateInputs } from '$lib/utils/validate-diff-core';
	import { gitStackDeployedEnvVars } from '$lib/env-merge';
	import type { EnvVar } from '$lib/env-var';
	import GitDeployProgressPopover from './GitDeployProgressPopover.svelte';
	import { diffLanguageForPath, diffLineStats } from '$lib/utils/diff-core';
	import { formatDateTime } from '$lib/stores/settings';
	import { m } from '$lib/paraglide/messages.js';

	interface ReviewFile {
		path: string;
		oldPath?: string;
		status: 'added' | 'modified' | 'deleted' | 'renamed';
		binary: boolean;
		tooLarge: boolean;
		oldContent: string | null;
		newContent: string | null;
	}
	interface ReviewCommit {
		sha: string;
		shortSha: string;
		author: string;
		date: string;
		subject: string;
	}
	interface HostFile {
		path: string;
		hostPath: string;
		size: number;
		executable: boolean;
		symlink: boolean;
	}
	interface Review {
		state: 'not-synced' | 'busy' | 'error' | 'up-to-date' | 'changes';
		error?: string;
		branch?: string;
		deployedCommit?: string;
		availableCommit?: string;
		paths?: string[];
		baseDir?: string;
		hostDir?: string;
		agentEnvironment?: string | null;
		hostFiles?: HostFile[];
		envFileOutside?: string | null;
		composePath?: string;
		envFilePath?: string | null;
		commits?: ReviewCommit[];
		files?: ReviewFile[];
		truncatedFiles?: number;
	}

	interface Props {
		open: boolean;
		gitStackId: number;
		stackName: string;
		stackIcon?: string | null;
		envId?: number | null;
		canDeploy?: boolean;
		recreates?: boolean;
		onDeployed?: () => void;
	}

	let { open = $bindable(), gitStackId, stackName, stackIcon = null, envId = null, canDeploy = false, recreates = false, onDeployed }: Props = $props();

	const LAYOUT_KEY = 'dockhand-git-review-layout';
	const COLLAPSE_KEY = 'dockhand-git-review-collapse';

	let review = $state<Review | null>(null);
	let loading = $state(false);
	let selectedPath = $state<string | null>(null);
	let layout = $state<'split' | 'unified'>(readLayout());
	let collapse = $state(readCollapse());
	let theme = $state<'light' | 'dark'>('dark');
	let tab = $state<'changes' | 'server'>('changes');

	// Compose Validate of the reviewed compose, as in the compose editor.
	let validateReport = $state<ValidateReport | null>(null);
	let validateIntroduced = $state<ValidateFinding[]>([]);
	let validateLoading = $state(false);
	let validateError = $state<string | null>(null);
	let validatePanelOpen = $state(false);
	let validateActiveLine = $state<number | null>(null);
	let deployWarned = $state(false);
	let diffRef = $state<CodeDiffView | null>(null);
	let validatePanelRef = $state<ComposeValidatePanel | null>(null);

	// Drag-resizable widths, kept per browser: the old side of a split diff (percent of
	// the diff area) and the validation panel (px).
	const SPLIT_KEY = 'dockhand-review-diff-split';
	const VALIDATE_W_KEY = 'dockhand-review-validate-width';
	function storedNumber(key: string, fallback: number, min: number, max: number): number {
		try {
			const v = Number(localStorage.getItem(key));
			return v ? Math.min(max, Math.max(min, v)) : fallback;
		} catch {
			return fallback;
		}
	}
	let diffSplit = $state(storedNumber(SPLIT_KEY, 50, 20, 80));
	let validateWidth = $state(storedNumber(VALIDATE_W_KEY, 360, 300, 720));
	let dragging = $state<'split' | 'validate' | null>(null);
	let diffAreaRef = $state<HTMLDivElement | null>(null);
	let diffRowRef = $state<HTMLDivElement | null>(null);

	function onDragMove(e: MouseEvent) {
		if (dragging === 'split' && diffAreaRef) {
			const r = diffAreaRef.getBoundingClientRect();
			diffSplit = Math.min(80, Math.max(20, ((e.clientX - r.left) / r.width) * 100));
		} else if (dragging === 'validate' && diffRowRef) {
			validateWidth = Math.min(720, Math.max(300, diffRowRef.getBoundingClientRect().right - e.clientX));
		}
	}
	function onDragEnd() {
		if (!dragging) return;
		try {
			if (dragging === 'split') localStorage.setItem(SPLIT_KEY, String(Math.round(diffSplit)));
			else localStorage.setItem(VALIDATE_W_KEY, String(Math.round(validateWidth)));
		} catch {
			// the width stays for this session
		}
		dragging = null;
	}
	let validateSeq = 0;
	// The deployed compose when the change leaves it alone, shown so its findings have a place.
	let composeUnchangedText = $state<string | null>(null);

	function readLayout(): 'split' | 'unified' {
		try { return localStorage.getItem(LAYOUT_KEY) === 'unified' ? 'unified' : 'split'; } catch { return 'split'; }
	}
	function readCollapse(): boolean {
		try { return localStorage.getItem(COLLAPSE_KEY) !== '0'; } catch { return true; }
	}
	function setLayout(value: 'split' | 'unified') {
		layout = value;
		try { localStorage.setItem(LAYOUT_KEY, value); } catch { /* per-browser preference only */ }
	}
	function toggleCollapse() {
		collapse = !collapse;
		try { localStorage.setItem(COLLAPSE_KEY, collapse ? '1' : '0'); } catch { /* per-browser preference only */ }
	}
	function resolveTheme(): 'light' | 'dark' {
		try {
			for (const key of ['dockhand-editor-theme', 'theme']) {
				const saved = localStorage.getItem(key);
				if (saved === 'dark' || saved === 'light') return saved;
			}
		} catch { /* fall through */ }
		return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
	}

	let requestSeq = 0;

	async function load() {
		const seq = ++requestSeq;
		loading = true;
		let result: Review;
		try {
			const res = await fetch(`/api/git/stacks/${gitStackId}/review`);
			const data = await res.json();
			result = res.ok ? data : { state: 'error', error: data.error ?? res.statusText };
		} catch (e) {
			result = { state: 'error', error: e instanceof Error ? e.message : String(e) };
		}
		// A slower answer for an earlier open (maybe another stack) must not replace this one.
		if (seq !== requestSeq) return;
		review = result;
		loading = false;
		const files = review?.files ?? [];
		if (!files.some((f) => f.path === selectedPath)) selectedPath = files[0]?.path ?? null;
		if (review?.state === 'up-to-date') tab = 'server';
		void runValidate();
	}

	const NO_FINDINGS: ValidateReport = { findings: [], counts: { error: 0, warn: 0, info: 0 } };

	// Validates the deployed and the reviewed compose, each with the env files it deploys
	// with, so the findings the change brings in can be told apart from existing ones.
	async function runValidate() {
		const r = review;
		const seq = ++validateSeq;
		validateReport = null;
		validateIntroduced = [];
		composeUnchangedText = null;
		if (!r?.composePath || (r.state !== 'changes' && r.state !== 'up-to-date')) {
			validateLoading = false;
			return;
		}
		validateLoading = true;
		validateError = null;
		try {
			const q = envId ? `?env=${envId}` : '';
			const name = encodeURIComponent(stackName);
			const [envRes, rawRes, composeRes] = await Promise.all([
				fetch(`/api/stacks/${name}/env${q}`),
				fetch(`/api/stacks/${name}/env/raw${q}`),
				fetch(`/api/stacks/${name}/compose${q}`)
			]);
			const envData = envRes.ok ? await envRes.json() : {};
			const raw = rawRes.ok ? await rawRes.json() : {};
			const deployed = composeRes.ok ? await composeRes.json() : {};
			const dbVars: EnvVar[] = envData.variables ?? [];
			const inputs = buildValidateInputs({
				composePath: r.composePath,
				envFilePath: r.envFilePath ?? null,
				files: r.files ?? [],
				deployedCompose: deployed.content ?? null,
				deployedDotEnv: raw.content ?? '',
				deployedAdditional: raw.additionalContent ?? ''
			});
			// Contents the review left out (too large, binary) cannot be validated: show nothing.
			if (inputs.unavailable) return;
			const validate = async (compose: string | null, texts: [string, string]): Promise<ValidateReport> => {
				if (compose === null) return NO_FINDINGS;
				const envVars = Object.fromEntries(gitStackDeployedEnvVars(texts[0], texts[1], dbVars).map((v) => [v.key, v.value]));
				const res = await fetch(`/api/stacks/${name}/validate${q}`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ compose, envVars, providerKeys: envData.injectedSecretKeys ?? [], existing: true })
				});
				const data = await res.json();
				if (!res.ok) throw new Error(data.error ?? res.statusText);
				return data;
			};
			const [before, after] = await Promise.all([
				validate(inputs.oldCompose, inputs.oldEnvTexts),
				validate(inputs.newCompose, inputs.newEnvTexts)
			]);
			if (seq !== validateSeq) return;
			validateReport = after;
			validateIntroduced = compareFindings(before.findings, after.findings).introduced;
			deployWarned = false;
			if (!(r.files ?? []).some((f) => f.path === r.composePath)) composeUnchangedText = inputs.newCompose;
		} catch (e) {
			if (seq === validateSeq) validateError = e instanceof Error ? e.message : String(e);
		} finally {
			if (seq === validateSeq) validateLoading = false;
		}
	}

	const showsCompose = $derived(!!review?.composePath && selectedPath === review.composePath);
	const validateMarkers = $derived(
		showsCompose
			? (validateReport?.findings ?? [])
					.filter((f) => typeof f.line === 'number')
					.map((f) => ({ line: f.line!, severity: f.severity, ruleId: f.ruleId, message: f.message }))
			: []
	);
	const validateErrors = $derived(validateReport?.counts.error ?? 0);

	function selectCompose() {
		if (!review?.composePath) return;
		if ((review.files ?? []).some((f) => f.path === review!.composePath) || composeUnchangedText !== null) {
			tab = 'changes';
			selectedPath = review.composePath;
		}
	}

	function openValidateAtLine(line: number) {
		validatePanelOpen = true;
		validateActiveLine = line;
		validatePanelRef?.scrollToFinding?.(line);
	}

	async function jumpToLine(line: number) {
		validateActiveLine = line;
		if (collapse) {
			collapse = false;
			await tick();
		}
		diffRef?.scrollToLine(line);
	}

	// Errors in the reviewed compose: the first Deploy click warns, the second deploys.
	function confirmDeploy(): boolean {
		if (validateErrors === 0 || deployWarned) return true;
		deployWarned = true;
		return false;
	}

	$effect(() => {
		if (open) {
			theme = resolveTheme();
			review = null;
			selectedPath = null;
			validateReport = null;
			validateIntroduced = [];
			validateError = null;
			validatePanelOpen = false;
			deployWarned = false;
			tab = 'changes';
			void load();
		}
	});

	const files = $derived(review?.files ?? []);
	const stats = $derived(
		new Map(files.map((f) => [f.path, f.binary || f.tooLarge ? { added: 0, removed: 0 } : diffLineStats(f.oldContent ?? '', f.newContent ?? '')]))
	);
	const totals = $derived([...stats.values()].reduce((t, s) => ({ added: t.added + s.added, removed: t.removed + s.removed }), { added: 0, removed: 0 }));
	type ServerRow = { hostPath: string; path: string; status: 'added' | 'modified' | 'deleted' | 'renamed' | null; size: number; executable: boolean; symlink: boolean };
	const serverRows = $derived.by((): ServerRow[] => {
		const prefix = review?.baseDir ? review.baseDir + '/' : '';
		const byPath = new Map(files.map((f) => [f.path, f]));
		const rows: ServerRow[] = (review?.hostFiles ?? []).map((h) => ({ ...h, status: byPath.get(h.path)?.status ?? null }));
		// A deleted file, or the old name of a renamed one, leaves the stack directory.
		for (const f of files) {
			const gone = f.status === 'deleted' ? f.path : f.status === 'renamed' ? f.oldPath : undefined;
			if (gone && gone.startsWith(prefix)) rows.push({ hostPath: gone.slice(prefix.length), path: f.path, status: 'deleted', size: 0, executable: false, symlink: false });
		}
		return rows.sort((a, b) => a.hostPath.localeCompare(b.hostPath));
	});
	const serverCounts = $derived({
		total: review?.hostFiles?.length ?? 0,
		changed: serverRows.filter((r) => r.status && r.status !== 'deleted').length,
		removed: serverRows.filter((r) => r.status === 'deleted').length
	});

	function formatSize(bytes: number) {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	}

	const selected = $derived(
		files.find((f) => f.path === selectedPath) ??
			(review?.composePath && selectedPath === review.composePath && composeUnchangedText !== null
				? { path: review.composePath, status: 'modified' as const, binary: false, tooLarge: false, oldContent: composeUnchangedText, newContent: composeUnchangedText }
				: null)
	);
	// The compose file shown although the change leaves it alone (its findings come from the env files).
	const selectedUnchanged = $derived(!!selected && !files.some((f) => f.path === selected.path));

	const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } as const;
	const STATUS_CLASS = {
		added: 'text-emerald-500',
		modified: 'text-amber-500',
		deleted: 'text-red-500',
		renamed: 'text-sky-500'
	} as const;

	function fileName(path: string) {
		return path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path;
	}
	function fileDir(path: string) {
		return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
	}

	// Up/down arrows walk the file list, like the SCM view.
	function onListKey(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		const i = files.findIndex((f) => f.path === selectedPath);
		const next = files[Math.min(files.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
		if (next) selectedPath = next.path;
	}
</script>

<svelte:window onmousemove={onDragMove} onmouseup={onDragEnd} />

<Dialog.Root bind:open>
	<Dialog.Content onInteractOutside={(e) => e.preventDefault()} class="flex h-[90vh] max-h-[90vh] w-[96vw] max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[96vw] xl:w-[1500px] xl:max-w-[1500px]">
		<!-- Header: what is being compared, and the view controls. -->
		<div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 pr-12">
			<div class="flex min-w-0 items-center gap-2">
				<GitCompareArrows class="h-4 w-4 shrink-0 text-muted-foreground" />
				<Dialog.Title class="truncate text-base font-semibold">{m.stacks_review_title()} <span class="font-normal text-muted-foreground">- {stackName}</span></Dialog.Title>
				{#if envId != null}<span class="shrink-0 text-sm"><HeaderEnvPicker value={envId} /></span>{/if}
			</div>
			{#if review?.branch}
				<div class="flex min-w-0 items-center gap-2 font-mono text-xs text-muted-foreground">
					<span class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5"><GitBranch class="h-3 w-3" />{review.branch}</span>
					<span title={m.stacks_review_deployed()} class="rounded bg-muted px-1.5 py-0.5">{review.deployedCommit?.slice(0, 7)}</span>
					<ArrowRight class="h-3 w-3" />
					<span title={m.stacks_review_available()} class="rounded bg-muted px-1.5 py-0.5 {review.state === 'changes' ? 'text-foreground' : ''}">{review.availableCommit?.slice(0, 7)}</span>
					{#if review.state === 'changes'}
						<span class="ml-1 font-sans">
							<span class="text-emerald-500">+{totals.added}</span>
							<span class="text-red-500">-{totals.removed}</span>
						</span>
					{/if}
				</div>
			{/if}
			<div class="ml-auto flex items-center gap-1.5">
				{#if review?.state === 'changes'}
					<div class="flex overflow-hidden rounded-md border">
						<button type="button" class="px-2 py-1 text-xs {layout === 'split' ? 'bg-muted' : 'hover:bg-muted/60'}" title={m.stacks_review_side_by_side()} aria-pressed={layout === 'split'} onclick={() => setLayout('split')}>
							<Columns2 class="h-3.5 w-3.5" />
						</button>
						<button type="button" class="border-l px-2 py-1 text-xs {layout === 'unified' ? 'bg-muted' : 'hover:bg-muted/60'}" title={m.stacks_review_inline()} aria-pressed={layout === 'unified'} onclick={() => setLayout('unified')}>
							<AlignJustify class="h-3.5 w-3.5" />
						</button>
					</div>
					<Button size="icon-sm" variant="outline" onclick={toggleCollapse} title={collapse ? m.stacks_review_expand_unchanged() : m.stacks_review_collapse_unchanged()} aria-label={collapse ? m.stacks_review_expand_unchanged() : m.stacks_review_collapse_unchanged()}>
						{#if collapse}<UnfoldVertical class="h-3.5 w-3.5" />{:else}<FoldVertical class="h-3.5 w-3.5" />{/if}
					</Button>
				{/if}
				<Button size="icon-sm" variant="outline" onclick={load} disabled={loading} title={m.stacks_review_refresh()} aria-label={m.stacks_review_refresh()}>
					<RefreshCw class="h-3.5 w-3.5 {loading ? 'animate-spin' : ''}" />
				</Button>
				{#if validateLoading || validateReport}
					<button
						type="button"
						class="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs hover:bg-muted/60"
						title={m.stacks_validate_title()}
						onclick={() => { selectCompose(); validatePanelOpen = true; }}
					>
						{#if validateLoading}
							<Loader2 class="h-3.5 w-3.5 animate-spin" />
						{:else if validateReport}
							<ListChecks class="h-3.5 w-3.5 text-muted-foreground" />
							<span class="flex items-center gap-0.5 {validateReport.counts.error ? 'text-red-500' : 'text-muted-foreground'}" title={m.stacks_validate_errors()}><CircleX class="h-3 w-3" />{validateReport.counts.error}</span>
							<span class="flex items-center gap-0.5 {validateReport.counts.warn ? 'text-amber-500' : 'text-muted-foreground'}" title={m.stacks_validate_warnings()}><TriangleAlert class="h-3 w-3" />{validateReport.counts.warn}</span>
							{#if validateIntroduced.length}<span class="text-muted-foreground">{m.stacks_review_validate_new({ count: validateIntroduced.length })}</span>{/if}
						{/if}
					</button>
				{/if}
				{#if canDeploy && review && review.state !== 'busy'}
					<GitDeployProgressPopover stackId={gitStackId} {stackName} {stackIcon} {envId} expectedCommit={review?.availableCommit} {recreates} onTrigger={confirmDeploy} onComplete={() => { onDeployed?.(); void load(); }}>
						{#snippet children()}
							<Button size="sm" variant={review?.state === 'changes' ? 'default' : 'outline'} title={m.stacks_review_deploy_title({ commit: review?.availableCommit?.slice(0, 7) ?? '' })}>
								<Rocket class="h-3.5 w-3.5" />{review?.state === 'changes' ? m.stacks_review_deploy() : m.stacks_review_redeploy()}
							</Button>
						{/snippet}
					</GitDeployProgressPopover>
				{/if}
			</div>
		</div>

		{#if deployWarned && validateErrors > 0}
			<div class="flex items-center gap-2 border-b bg-red-500/10 px-4 py-2 text-xs text-red-600 dark:text-red-400">
				<CircleX class="h-3.5 w-3.5 shrink-0" />
				<span>{m.stacks_review_validate_deploy_warning({ count: validateErrors, action: review?.state === 'changes' ? m.stacks_review_deploy() : m.stacks_review_redeploy() })}</span>
			</div>
		{/if}

		<!-- Body -->
		{#if !review || (loading && review.state !== 'changes')}
			<div class="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
				<Loader2 class="h-4 w-4 animate-spin" />{m.stacks_review_loading()}
			</div>
		{:else if review.state === 'changes' || review.state === 'up-to-date'}
			<div class="flex min-h-0 flex-1">
				<!-- Sidebar: changed files, then the commits that touched them. -->
				<div class="flex w-80 shrink-0 flex-col overflow-y-auto border-r bg-muted/20 text-sm" role="listbox" tabindex="0" aria-label={m.stacks_review_files()} onkeydown={onListKey}>
					<div class="sticky top-0 z-10 flex border-b bg-background text-xs">
						<button type="button" class="flex flex-1 items-center justify-center gap-1.5 py-2 {tab === 'changes' ? 'border-b-2 border-primary font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}" onclick={() => (tab = 'changes')}>
							<FileDiff class="h-3.5 w-3.5" />{m.stacks_review_files()} ({files.length})
						</button>
						<button type="button" class="flex flex-1 items-center justify-center gap-1.5 py-2 {tab === 'server' ? 'border-b-2 border-primary font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}" onclick={() => (tab = 'server')}>
							<Server class="h-3.5 w-3.5" />{m.stacks_review_on_server()} ({serverCounts.total})
						</button>
					</div>
					{#if tab === 'server'}
						<div class="space-y-1 border-b px-3 py-2 text-[11px] text-muted-foreground">
							{#if review.agentEnvironment}
								<div>{m.stacks_review_server_target_agent({ env: review.agentEnvironment })}</div>
							{:else}
								<div>{m.stacks_review_server_target()}</div>
								<div class="break-all font-mono text-foreground" title={review.hostDir}>{review.hostDir}</div>
							{/if}
							<div>{m.stacks_review_server_source({ dir: review.baseDir || '/' })}</div>
							<div>{m.stacks_review_server_counts({ total: serverCounts.total, changed: serverCounts.changed, removed: serverCounts.removed })}</div>
						</div>
						{#if review.envFileOutside}
							<div class="flex gap-1.5 border-b bg-amber-500/10 px-3 py-2 text-[11px] text-amber-600 dark:text-amber-400">
								<Info class="mt-0.5 h-3 w-3 shrink-0" />
								<span>{m.stacks_review_env_outside({ path: review.envFileOutside, name: '.dockhand-additional.env' })}</span>
							</div>
						{/if}
						{#each serverRows as row (row.hostPath + (row.status ?? ''))}
							{@const clickable = row.status !== null && files.some((f) => f.path === row.path)}
							<button
								type="button"
								disabled={!clickable}
								class="flex w-full items-center gap-2 px-3 py-1 text-left {clickable && row.path === selectedPath ? 'bg-primary/10' : clickable ? 'hover:bg-muted/60' : 'cursor-default'}"
								onclick={() => (selectedPath = row.path)}
								title={row.path}
							>
								<span class="min-w-0 flex-1 truncate font-mono text-xs {row.status === 'deleted' ? 'line-through opacity-60' : row.status ? '' : 'text-muted-foreground'}">{row.hostPath}{row.symlink ? ' @' : row.executable ? ' *' : ''}</span>
								{#if row.status !== 'deleted'}<span class="shrink-0 font-mono text-[10px] text-muted-foreground">{formatSize(row.size)}</span>{/if}
								<span class="w-3 shrink-0 text-center font-mono text-xs font-bold {row.status ? STATUS_CLASS[row.status] : ''}">{row.status ? STATUS_LETTER[row.status] : ''}</span>
							</button>
						{/each}
					{:else}
					{#each files as file (file.path)}
						{@const s = stats.get(file.path)}
						<button
							type="button"
							role="option"
							aria-selected={file.path === selectedPath}
							class="flex w-full items-center gap-2 px-3 py-1 text-left {file.path === selectedPath ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/60'}"
							onclick={() => (selectedPath = file.path)}
							title={file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path}
						>
							<span class="min-w-0 flex-1 truncate">
								<span class={file.status === 'deleted' ? 'line-through opacity-70' : ''}>{fileName(file.path)}</span>
								{#if fileDir(file.path)}<span class="ml-1.5 text-xs text-muted-foreground">{fileDir(file.path)}</span>{/if}
							</span>
							{#if s && (s.added || s.removed)}
								<span class="shrink-0 font-mono text-[11px]"><span class="text-emerald-500">+{s.added}</span> <span class="text-red-500">-{s.removed}</span></span>
							{/if}
							<span class="w-3 shrink-0 text-center font-mono text-xs font-bold {STATUS_CLASS[file.status]}" title={file.status}>{STATUS_LETTER[file.status]}</span>
						</button>
					{/each}
					{#if files.length === 0}
						<div class="px-3 py-2 text-xs text-muted-foreground">{m.stacks_review_up_to_date()}</div>
					{/if}
					{#if review.truncatedFiles}
						<div class="px-3 py-1 text-xs text-muted-foreground">{m.stacks_review_truncated({ count: review.truncatedFiles })}</div>
					{/if}

					<div class="mt-3 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{m.stacks_review_commits()} ({review.commits?.length ?? 0})</div>
					{#each review.commits ?? [] as commit (commit.sha)}
						<div class="flex gap-2 px-3 py-1.5" title={commit.sha}>
							<GitCommitHorizontal class="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
							<div class="min-w-0">
								<div class="truncate">{commit.subject}</div>
								<div class="truncate text-[11px] text-muted-foreground"><span class="font-mono">{commit.shortSha}</span> - {commit.author} - {formatDateTime(commit.date)}</div>
							</div>
						</div>
					{/each}
					{/if}

					<div class="mt-auto border-t px-3 py-2 text-[11px] text-muted-foreground" title={review.paths?.join('\n')}>
						{m.stacks_review_paths({ paths: (review.paths ?? []).join(', ') })}
					</div>
				</div>

				<!-- Diff of the selected file -->
				<div class="flex min-w-0 flex-1 flex-col">
					{#if selected}
						{@const s = stats.get(selected.path)}
						<div class="flex items-center gap-2 border-b px-3 py-1.5 text-xs">
							{#if selectedUnchanged}
								<span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{m.stacks_review_compose_unchanged()}</span>
							{:else}
								<span class="font-mono font-bold {STATUS_CLASS[selected.status]}">{STATUS_LETTER[selected.status]}</span>
							{/if}
							<span class="truncate font-mono">{selected.path}</span>
							{#if selected.oldPath}<span class="truncate text-muted-foreground">{m.stacks_review_renamed_from({ path: selected.oldPath })}</span>{/if}
							{#if s}<span class="ml-auto shrink-0 font-mono"><span class="text-emerald-500">+{s.added}</span> <span class="text-red-500">-{s.removed}</span></span>{/if}
							{#if showsCompose && selected.status !== 'deleted'}
								<Button
									variant="ghost"
									size="sm"
									class="h-6 shrink-0 px-2 text-xs text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200 {s ? '' : 'ml-auto'}"
									onclick={() => (validatePanelOpen ? (validatePanelOpen = false) : (validatePanelOpen = true))}
									title={m.stacks_modal_validate_title()}
								>
									{#if validateLoading}<Loader2 class="h-3 w-3 animate-spin" />{:else}<ListChecks class="h-3 w-3" />{/if}
									{m.stacks_modal_validate()}
								</Button>
							{/if}
						</div>
						{#if selected.binary || selected.tooLarge}
							<div class="flex flex-1 items-center justify-center text-sm text-muted-foreground">
								{selected.binary ? m.stacks_review_binary() : m.stacks_review_too_large()}
							</div>
						{:else}
							<div bind:this={diffRowRef} class="flex min-h-0 flex-1">
								<div class="flex min-w-0 flex-1 flex-col">
									{#if layout === 'split'}
										<div class="grid border-b text-[11px] text-muted-foreground" style="grid-template-columns: {diffSplit}% 1fr">
											<div class="truncate px-3 py-1">{selected.status === 'added' ? '-' : `${m.stacks_review_deployed()} ${review.deployedCommit?.slice(0, 7)}`}</div>
											<div class="truncate border-l px-3 py-1">{selected.status === 'deleted' ? '-' : `${m.stacks_review_available()} ${review.availableCommit?.slice(0, 7)}`}</div>
										</div>
									{/if}
									<div bind:this={diffAreaRef} class="relative min-h-0 flex-1">
										<CodeDiffView
											bind:this={diffRef}
											class="h-full"
											oldText={selected.oldContent ?? ''}
											newText={selected.newContent ?? ''}
											language={diffLanguageForPath(selected.path)}
											{layout}
											{theme}
											splitPercent={diffSplit}
											collapseUnchanged={collapse && !selectedUnchanged}
											lintMarkers={validateMarkers}
											onLintClick={openValidateAtLine}
										/>
										{#if layout === 'split'}
											<div
												class="group absolute inset-y-0 z-10 -ml-1 flex w-2 cursor-col-resize items-center justify-center"
												style="left: {diffSplit}%"
												onmousedown={(e) => { e.preventDefault(); dragging = 'split'; }}
												role="separator"
												aria-orientation="vertical"
												tabindex="-1"
											>
												<div class="h-full w-px transition-colors group-hover:w-1 group-hover:bg-blue-400 {dragging === 'split' ? 'w-1 bg-blue-500' : ''}"></div>
											</div>
										{/if}
									</div>
								</div>
								{#if showsCompose && validatePanelOpen}
									<div
										class="group flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-zinc-200 transition-colors hover:bg-blue-400 dark:bg-zinc-700 dark:hover:bg-blue-500 {dragging === 'validate' ? 'bg-blue-500 dark:bg-blue-400' : ''}"
										onmousedown={(e) => { e.preventDefault(); dragging = 'validate'; }}
										role="separator"
										aria-orientation="vertical"
										tabindex="-1"
									>
										<GripVertical class="h-3 w-3 text-white opacity-0 group-hover:opacity-100 {dragging === 'validate' ? 'opacity-100' : ''}" />
									</div>
									<div class="min-h-0 shrink-0 p-2" style="width: {validateWidth}px">
										<ComposeValidatePanel
											bind:this={validatePanelRef}
											report={validateReport}
											loading={validateLoading}
											error={validateError}
											activeLine={validateActiveLine}
											onClose={() => (validatePanelOpen = false)}
											onJumpToLine={jumpToLine}
											onRevalidate={runValidate}
										/>
									</div>
								{/if}
							</div>
						{/if}
					{:else}
						<div class="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
							<CircleCheck class="h-6 w-6 text-emerald-500" />{m.stacks_review_up_to_date()}
						</div>
					{/if}
				</div>
			</div>
		{:else}
			<div class="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground">
				{#if review.state === 'not-synced'}
					<AlertTriangle class="h-6 w-6 text-amber-500" />{m.stacks_review_not_synced()}
				{:else if review.state === 'busy'}
					<Loader2 class="h-6 w-6 animate-spin" />{m.stacks_review_busy()}
				{:else}
					<AlertTriangle class="h-6 w-6 text-red-500" />
					<div class="max-w-xl whitespace-pre-wrap break-words">{review.error}</div>
				{/if}
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
