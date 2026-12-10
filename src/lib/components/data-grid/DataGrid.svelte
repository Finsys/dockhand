<script lang="ts" generics="T">
	import { onMount, onDestroy } from 'svelte';
	import type { Snippet } from 'svelte';
	import { CheckSquare, SquareMinus, Square as SquareIcon, ArrowUp, ArrowDown, ArrowUpDown, ChevronDown, ChevronRight } from 'lucide-svelte';
	import { columnResize } from '$lib/actions/column-resize';
	import { gridPreferencesStore } from '$lib/stores/grid-preferences';
	import { getAllColumnConfigs, resolveOrderedColumns } from '$lib/config/grid-columns';
	import { localizeColumn } from '$lib/i18n/grid-columns';
	import { nextIoSortState } from '$lib/utils/io-sort-cycle';
	import ColumnSettingsPopover from '$lib/components/ColumnSettingsPopover.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import type { GridId, ColumnConfig, ColumnPreference } from '$lib/types';
	import type { DataGridSortState, DataGridRowState } from './types';
	import { setDataGridContext } from './context';
	import { groupData, type GroupDescriptor, type DataGridGroup } from './grouping-core';
	import { buildOffsets, visibleRange } from './virtual-window-core';
	import { m } from '$lib/paraglide/messages.js';

	// Props
	interface Props {
		// Required
		data: T[];
		keyField: keyof T;
		gridId: GridId;

		// Virtual Scroll Mode (OFF by default)
		virtualScroll?: boolean;
		rowHeight?: number;
		bufferRows?: number;
		/**
		 * Standard/grouped mode: render only the rows near the viewport once there are
		 * more than this many. Row heights are measured, so rows may differ in height.
		 */
		virtualizeAbove?: number;

		/** Columns shown regardless of the saved layout (placed after the first column when the layout lacks them). */
		showColumns?: string[];
		/** Columns hidden regardless of the saved layout. */
		hideColumns?: string[];

		// Selection
		selectable?: boolean;
		selectedKeys?: Set<unknown>;
		onSelectionChange?: (keys: Set<unknown>) => void;

		// Sorting
		sortState?: DataGridSortState;
		onSortChange?: (state: DataGridSortState) => void;

		// Infinite scroll (virtual mode)
		hasMore?: boolean;
		onLoadMore?: () => void;
		loadMoreThreshold?: number;

		// Sliding-window mode (opt-in, fully isolated). When `windowed` is false
		// (default) every windowed branch below is skipped and the grid behaves
		// byte-for-byte as before. When true, `data` holds only rows from absolute
		// index `windowOffset` of `windowTotal` total; unloaded positions render a
		// loading row, and `onWindowShift(target)` is called to fetch a new window.
		windowed?: boolean;
		windowOffset?: number;
		windowTotal?: number;
		onWindowShift?: (targetStart: number) => void;

		// Visible range callback (for virtual scroll)
		onVisibleRangeChange?: (start: number, end: number, total: number) => void;

		// Row interaction
		onRowClick?: (item: T, event: MouseEvent) => void;
		highlightedKey?: unknown;
		rowClass?: (item: T) => string;

		// Selection filter - return false to make an item non-selectable
		selectableFilter?: (item: T) => boolean;

		// Visual grouping (standard, non-virtual mode only; OFF by default).
		// When `groupBy` is set, rows are partitioned into collapsible sections with
		// a coloured header. When it is undefined the render path is byte-for-byte
		// the ungrouped grid.
		groupBy?: (item: T) => GroupDescriptor | null;
		collapsedGroups?: Set<string>;
		ungroupedLabel?: string;
		/** Draw the coloured left accent band spanning each group (default true). */
		showGroupBands?: boolean;
		/** Optional custom header content (e.g. tag chips/icons) rendered inside the group pill. */
		groupHeaderLabel?: Snippet<[DataGridGroup<T>]>;

		// Expandable rows
		expandable?: boolean;
		expandedKeys?: Set<unknown>;
		onExpandChange?: (key: unknown, expanded: boolean) => void;
		expandedRow?: Snippet<[T, DataGridRowState]>;

		// State
		loading?: boolean;
		skeletonRows?: number;

		// CSS
		class?: string;
		wrapperClass?: string;

		// Snippets for customization
		headerCell?: Snippet<[ColumnConfig, DataGridSortState | undefined]>;
		cell?: Snippet<[ColumnConfig, T, DataGridRowState]>;
		emptyState?: Snippet;
		loadingState?: Snippet;
		footer?: Snippet;
	}

	let {
		data,
		keyField,
		gridId,
		virtualScroll = false,
		rowHeight = 33,
		bufferRows = 10,
		virtualizeAbove,
		selectable = false,
		showColumns = [],
		hideColumns = [],
		selectedKeys = $bindable(new Set<unknown>()),
		onSelectionChange,
		sortState,
		onSortChange,
		hasMore = false,
		onLoadMore,
		loadMoreThreshold = 200,
		windowed = false,
		windowOffset = 0,
		windowTotal,
		onWindowShift,
		onVisibleRangeChange,
		groupBy,
		collapsedGroups = $bindable(new Set<string>()),
		ungroupedLabel = undefined,
		showGroupBands = true,
		groupHeaderLabel,
		onRowClick,
		highlightedKey,
		rowClass,
		selectableFilter,
		expandable = false,
		expandedKeys = $bindable(new Set<unknown>()),
		onExpandChange,
		expandedRow,
		loading = false,
		skeletonRows = 8,
		class: className = '',
		wrapperClass = '',
		headerCell,
		cell,
		emptyState,
		loadingState,
		footer
	}: Props = $props();

	// Column configuration (label and hint in the UI language, also for headerCell snippets)
	const columnConfigs = getAllColumnConfigs(gridId).map((c) => localizeColumn(gridId, c));
	const columnConfigMap = new Map(columnConfigs.map((c) => [c.id, c]));
	const fixedStartCols = columnConfigs.filter((c) => c.fixed === 'start').map((c) => c.id);
	const fixedEndCols = columnConfigs.filter((c) => c.fixed === 'end').map((c) => c.id);

	// Grid preferences (reactive)
	const gridPrefs = $derived($gridPreferencesStore);

	// Columns visible per the saved layout (excluding fixed columns)
	const layoutColumns = $derived.by(() => {
		const prefs = gridPrefs[gridId];
		if (!prefs?.columns?.length) {
			// Default: configurable columns visible (honoring per-column defaultVisible)
			return columnConfigs.filter((c) => !c.fixed && c.defaultVisible !== false).map((c) => c.id);
		}
		// Filter out fixed columns - they're rendered separately via fixedStartCols/fixedEndCols
		const fixedIds = new Set([...fixedStartCols, ...fixedEndCols]);
		return prefs.columns.filter((c) => c.visible && !fixedIds.has(c.id)).map((c) => c.id);
	});

	// The saved layout, adjusted by the page's showColumns / hideColumns.
	const orderedColumns = $derived(
		resolveOrderedColumns(layoutColumns, showColumns, hideColumns, (id) => columnConfigMap.has(id))
	);

	// Identify visible grow columns (columns with grow: true that are currently visible)
	const visibleGrowCols = $derived(
		orderedColumns.filter((id) => columnConfigMap.get(id)?.grow)
	);

	// Helper to check if column is a grow column
	function isGrowColumn(colId: string): boolean {
		return visibleGrowCols.includes(colId);
	}

	// Saved column widths from preferences
	const savedWidths = $derived.by(() => {
		const prefs = gridPrefs[gridId];
		const widths = new Map<string, number>();
		if (prefs?.columns) {
			for (const col of prefs.columns) {
				if (col.width !== undefined) {
					widths.set(col.id, col.width);
				}
			}
		}
		return widths;
	});

	// Local widths for smooth resize feedback (not persisted until mouseup)
	let localWidths = $state<Map<string, number>>(new Map());

	// RAF throttling for performance
	let resizeRAF: number | null = null;
	let scrollRAF: number | null = null;
	let visibleRangeRAF: number | null = null;
	let containerResizeRAF: number | null = null;
	let loadMorePending = false;

	// Helper to get base width for a column (without grow calculation)
	function getBaseWidth(colId: string): number {
		if (localWidths.has(colId)) return localWidths.get(colId)!;
		if (savedWidths.has(colId)) return savedWidths.get(colId)!;
		return columnConfigMap.get(colId)?.width ?? 100;
	}

	// Calculate width for grow columns (distributes remaining space equally)
	const growColumnWidth = $derived.by(() => {
		if (!scrollContainerWidth || visibleGrowCols.length === 0) return null;

		// Sum of all fixed-width columns (non-grow)
		let fixedTotal = 0;

		// Fixed start columns (select, expand)
		for (const colId of fixedStartCols) {
			fixedTotal += getBaseWidth(colId);
		}

		// Visible non-grow columns
		for (const colId of orderedColumns) {
			if (!visibleGrowCols.includes(colId)) {
				fixedTotal += getBaseWidth(colId);
			}
		}

		// Fixed end columns (actions)
		for (const colId of fixedEndCols) {
			fixedTotal += getBaseWidth(colId);
		}

		// Distribute remaining space equally among grow columns
		// No buffer - grow columns absorb all remaining space
		const remaining = Math.max(0, scrollContainerWidth - fixedTotal);
		const perGrowCol = remaining / visibleGrowCols.length;

		// Respect minimum widths
		const minWidth = Math.max(
			...visibleGrowCols.map((id) => columnConfigMap.get(id)?.minWidth ?? 60)
		);

		return Math.max(perGrowCol, minWidth);
	});

	// Calculate total table width (sum of all column widths)
	const totalTableWidth = $derived.by(() => {
		let total = 0;
		for (const colId of fixedStartCols) {
			total += getBaseWidth(colId);
		}
		for (const colId of orderedColumns) {
			total += getDisplayWidth(colId);
		}
		for (const colId of fixedEndCols) {
			total += getBaseWidth(colId);
		}
		return total;
	});

	// Get display width for a column (priority: local > saved > grow-calculated > default)
	function getDisplayWidth(colId: string): number {
		// For non-grow columns, use base width
		if (!isGrowColumn(colId)) {
			return getBaseWidth(colId);
		}

		// For grow columns: if user has resized, use their width
		if (localWidths.has(colId)) return localWidths.get(colId)!;
		if (savedWidths.has(colId)) return savedWidths.get(colId)!;

		// Otherwise use calculated grow width
		if (growColumnWidth) {
			return growColumnWidth;
		}

		return columnConfigMap.get(colId)?.width ?? 100;
	}

	// Get column config by ID
	function getColumnConfig(colId: string): ColumnConfig | undefined {
		return columnConfigMap.get(colId);
	}

	// Handle resize during drag (RAF throttled for performance)
	function handleResize(colId: string, width: number) {
		if (resizeRAF) return; // Skip if already pending
		resizeRAF = requestAnimationFrame(() => {
			resizeRAF = null;
			localWidths.set(colId, width);
			localWidths = new Map(localWidths); // Trigger reactivity
		});
	}

	// Handle resize end - persist to store
	async function handleResizeEnd(colId: string, width: number) {
		await gridPreferencesStore.setColumnWidth(gridId, colId, width);
		localWidths.delete(colId);
		localWidths = new Map(localWidths);
	}

	// Selection helpers
	function isItemSelectable(item: T): boolean {
		return selectableFilter ? selectableFilter(item) : true;
	}

	const selectableData = $derived(data.filter(isItemSelectable));
	// The DOM identity of a row. A multi-environment row carries an env-qualified rowKey;
	// while a page switches between the single and multi views, keyField can already name
	// the new mode while the rows are still the old ones, so the rows' own key wins.
	// A row with neither (keyField already names the multi rowKey, the rows are still
	// single-view ones) keys by object identity until the new rows arrive.
	const objectKeys = new WeakMap<object, string>();
	let objectKeySeq = 0;
	function renderKey(item: any): unknown {
		const key = item?.rowKey ?? item?.[keyField];
		if (key !== undefined || item === null || typeof item !== 'object') return key;
		let k = objectKeys.get(item);
		if (!k) objectKeys.set(item, (k = `obj:${++objectKeySeq}`));
		return k;
	}

	const allSelected = $derived(selectableData.length > 0 && selectableData.every((item) => selectedKeys.has(item[keyField])));
	const someSelected = $derived(selectableData.some((item) => selectedKeys.has(item[keyField])) && !allSelected);

	function isSelected(key: unknown): boolean {
		return selectedKeys.has(key);
	}

	function toggleSelection(key: unknown) {
		const newKeys = new Set(selectedKeys);
		if (newKeys.has(key)) {
			newKeys.delete(key);
		} else {
			newKeys.add(key);
		}
		selectedKeys = newKeys;
		onSelectionChange?.(newKeys);
	}

	function selectAll() {
		// Add all selectable items to existing selection (preserves filtered-out selections)
		const newKeys = new Set(selectedKeys);
		for (const item of selectableData) {
			newKeys.add(item[keyField]);
		}
		selectedKeys = newKeys;
		onSelectionChange?.(newKeys);
	}

	function selectNone() {
		// Remove only selectable items from selection (preserves filtered-out selections)
		const newKeys = new Set(selectedKeys);
		for (const item of selectableData) {
			newKeys.delete(item[keyField]);
		}
		selectedKeys = newKeys;
		onSelectionChange?.(newKeys);
	}

	function toggleSelectAll() {
		if (allSelected) {
			selectNone();
		} else {
			selectAll();
		}
	}

	// Expand helpers
	function isExpanded(key: unknown): boolean {
		return expandedKeys.has(key);
	}

	function toggleExpand(key: unknown) {
		const newKeys = new Set(expandedKeys);
		const nowExpanded = !newKeys.has(key);
		if (nowExpanded) {
			newKeys.add(key);
		} else {
			newKeys.delete(key);
		}
		expandedKeys = newKeys;
		onExpandChange?.(key, nowExpanded);
	}

	// Sort persistence
	const SORT_STORAGE_KEY = `dockhand-${gridId}-sort`;
	let sortInitialized = false;

	// Restore saved sort on mount
	onMount(() => {
		if (!onSortChange) return;
		try {
			const saved = localStorage.getItem(SORT_STORAGE_KEY);
			if (saved) {
				const parsed = JSON.parse(saved) as DataGridSortState;
				if (parsed.field && parsed.direction) {
					onSortChange(parsed);
				}
			}
		} catch {}
		sortInitialized = true;
	});

	// Persist sort state whenever it changes (after init)
	$effect(() => {
		if (!sortInitialized || !sortState) return;
		try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sortState)); } catch {}
	});

	// Sort helpers
	// One-char badge for the active I/O sub-metric next to a sortCycle column's label.
	// Char + colour mirror the cell glyphs (Disk r=green/w=yellow, Net d=blue/u=orange).
	const IO_METRIC_LABELS: Record<string, string> = {
		diskRead: 'r', diskWrite: 'w', netRx: 'd', netTx: 'u'
	};
	const IO_METRIC_COLORS: Record<string, string> = {
		diskRead: 'text-green-400', diskWrite: 'text-yellow-400',
		netRx: 'text-blue-400', netTx: 'text-orange-400'
	};
	function ioMetricLabel(field: string): string {
		return IO_METRIC_LABELS[field] ?? '';
	}
	function ioMetricColor(field: string): string {
		return IO_METRIC_COLORS[field] ?? 'text-primary';
	}

	function toggleSort(colId: string) {
		if (!onSortChange) return;

		const cycle = columnConfigMap.get(colId)?.sortCycle;
		if (cycle?.length) {
			// A two-metric column (e.g. Disk I/O) cycles read/write x asc/desc (#1111).
			onSortChange(nextIoSortState(cycle as any, {
				field: sortState?.field ?? '',
				direction: sortState?.direction ?? 'asc'
			}));
			return;
		}

		const field = getSortField(colId);
		const newState: DataGridSortState = sortState?.field === field
			? { field, direction: sortState.direction === 'asc' ? 'desc' : 'asc' }
			: { field, direction: 'asc' };

		onSortChange(newState);
	}

	// Virtual scroll state
	let scrollContainer = $state<HTMLDivElement | null>(null);
	let scrollTop = $state(0);
	let containerHeight = $state(600);

	// Container width for grow column calculation
	let scrollContainerWidth = $state(0);

	// Scroll-height row count. In non-windowed mode `rowCount === data.length`, so
	// every use below is identical to the original `data.length`.
	const rowCount = $derived(windowed ? (windowTotal ?? data.length) : data.length);

	// Virtual scroll calculations
	const totalHeight = $derived(virtualScroll ? rowCount * rowHeight : 0);

	// Memoization state for visibleData to prevent creating new arrays on every scroll
	let prevStartIndex = -1;
	let prevEndIndex = -1;
	let prevDataRef: T[] | null = null;
	let cachedVisibleData: T[] = [];

	// Memoized startIndex/endIndex — ABSOLUTE indices. Non-windowed: rowCount is
	// data.length, so this equals the original.
	const startIndex = $derived(virtualScroll ? Math.max(0, Math.floor(scrollTop / rowHeight) - bufferRows) : 0);
	const endIndex = $derived(
		virtualScroll ? Math.min(rowCount, Math.ceil((scrollTop + containerHeight) / rowHeight) + bufferRows) : rowCount
	);

	// Memoized visibleData (ORIGINAL, unchanged) — used by the non-windowed paths.
	// In windowed mode the offsets are absolute, so this slice would be wrong; the
	// windowed table uses `windowedVisible` instead (below).
	const visibleData = $derived.by(() => {
		if (!virtualScroll) return data;

		// If data reference changed, we must reslice
		const dataChanged = data !== prevDataRef;

		// Only create new array if bounds or data actually changed
		if (!dataChanged && startIndex === prevStartIndex && endIndex === prevEndIndex && cachedVisibleData.length > 0) {
			return cachedVisibleData;
		}

		prevStartIndex = startIndex;
		prevEndIndex = endIndex;
		prevDataRef = data;
		cachedVisibleData = data.slice(startIndex, endIndex);
		return cachedVisibleData;
	});

	// Grouping (standard mode only). Empty when `groupBy` is not supplied, so the
	// ungrouped body is chosen and nothing here runs.
	const groups = $derived.by<DataGridGroup<T>[]>(() =>
		groupBy ? groupData(data, groupBy, ungroupedLabel ?? m.grid_untagged()) : []
	);
	function toggleGroup(key: string) {
		const collapsed = collapsedGroups.has(key);
		const next = new Set(collapsedGroups);
		if (collapsed) next.delete(key); else next.add(key);
		collapsedGroups = next;
	}
	// Global, stable row index across all groups (for getRowState cache validity).
	const groupIndexMap = $derived.by(() => {
		const m = new Map<T, number>();
		let i = 0;
		for (const g of groups) for (const item of g.items) m.set(item, i++);
		return m;
	});
	function groupRowIndex(item: T): number {
		return groupIndexMap.get(item) ?? 0;
	}
	function groupBand(group: DataGridGroup<T>): string {
		return !showGroupBands ? 'transparent' : (group.color ?? 'var(--color-muted-foreground)');
	}

	// Measured windowing (virtualizeAbove): headers and rows flattened into one list,
	// each entry's height measured once rendered and estimated until then.
	type FlatEntry =
		| { kind: 'header'; vkey: string; group: DataGridGroup<T> }
		| { kind: 'row'; vkey: string; item: T; index: number; accent?: string };
	const measuredMode = $derived(!virtualScroll && virtualizeAbove !== undefined && data.length > virtualizeAbove);
	const flatEntries = $derived.by<FlatEntry[]>(() => {
		if (!measuredMode) return [];
		const out: FlatEntry[] = [];
		if (!groupBy) {
			data.forEach((item, index) => out.push({ kind: 'row', vkey: `r:${String(renderKey(item))}`, item, index }));
			return out;
		}
		let index = 0;
		for (const group of groups) {
			out.push({ kind: 'header', vkey: `g:${group.key}`, group });
			if (collapsedGroups.has(group.key)) { index += group.items.length; continue; }
			const accent = groupBand(group);
			for (const item of group.items) out.push({ kind: 'row', vkey: `r:${String(renderKey(item))}`, item, index: index++, accent });
		}
		return out;
	});
	const measuredHeights = new Map<string, number>();
	let heightsVersion = $state(0);
	let measuredBody = $state<HTMLTableSectionElement | null>(null);
	const entryOffsets = $derived.by(() => {
		heightsVersion;
		return buildOffsets(flatEntries.map((e) => measuredHeights.get(e.vkey) ?? rowHeight));
	});
	// Overscan two viewports each side (not one): a fast scroll flick jumps several
	// viewports between frames, and with a one-viewport buffer the window cannot keep up,
	// so the spacer shows as a blank gap until the next frame renders the rows.
	const measuredRange = $derived(visibleRange(entryOffsets, scrollTop, containerHeight, containerHeight * 2));
	// Plain numbers, so a scroll frame that keeps the same range re-renders nothing.
	const measuredStart = $derived(measuredRange.start);
	const measuredEnd = $derived(measuredRange.end);
	const measuredVisible = $derived(flatEntries.slice(measuredStart, measuredEnd));
	const measuredTop = $derived(entryOffsets[measuredStart] ?? 0);
	const measuredBottom = $derived((entryOffsets[entryOffsets.length - 1] ?? 0) - (entryOffsets[measuredEnd] ?? 0));

	function measureRows() {
		if (!measuredBody) return;
		const sums = new Map<string, number>();
		for (const tr of measuredBody.querySelectorAll<HTMLTableRowElement>('tr[data-vkey]')) {
			const k = tr.dataset.vkey!;
			sums.set(k, (sums.get(k) ?? 0) + tr.getBoundingClientRect().height);
		}
		let changed = false;
		for (const [k, h] of sums) {
			if (Math.abs((measuredHeights.get(k) ?? -1) - h) > 0.5) { measuredHeights.set(k, h); changed = true; }
		}
		if (changed) heightsVersion++;
	}
	$effect(() => {
		measuredVisible;
		if (!measuredBody) return;
		const raf = requestAnimationFrame(measureRows);
		return () => cancelAnimationFrame(raf);
	});
	$effect(() => {
		if (!measuredBody) return;
		let raf = 0;
		const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measureRows); });
		ro.observe(measuredBody);
		return () => { cancelAnimationFrame(raf); ro.disconnect(); };
	});

	// Windowed rows for the absolute range [startIndex, endIndex): each position is
	// the loaded row or undefined (→ a loading placeholder row).
	const windowedVisible = $derived.by<(T | undefined)[]>(() => {
		if (!windowed) return [];
		const out: (T | undefined)[] = [];
		for (let abs = startIndex; abs < endIndex; abs++) {
			const local = abs - windowOffset;
			out.push(local >= 0 && local < data.length ? data[local] : undefined);
		}
		return out;
	});

	// Count of rendered virtual rows (loaded slice, or the windowed range).
	const renderedCount = $derived(windowed ? windowedVisible.length : visibleData.length);

	const offsetY = $derived(virtualScroll ? startIndex * rowHeight : 0);

	// Windowed only: when the viewport nears/leaves the loaded window, ask the
	// parent to shift it. Fire once per viewport position while a fetch is pending;
	// re-arm when the window actually moves so a failed/superseded shift (window
	// never advanced to cover startIndex) can ask again instead of stranding blank
	// rows. Keyed on (startIndex, windowOffset): same request suppressed only until
	// either the viewport or the loaded window changes.
	//
	// Failed-shift recovery: if a fetch settles (loading→false) without moving the
	// window to cover us, retry ONCE for this exact (startIndex, windowOffset) so a
	// transient error doesn't leave permanent blank rows — but not in a loop, so a
	// hard-failing endpoint just shows loading placeholders until the user scrolls.
	let lastReqStart = -1;
	let lastReqOffset = -1;
	let retriedUncovered = false;
	let wasLoading = false;
	$effect(() => {
		if (!virtualScroll || !windowed || !onWindowShift) return;
		const loadedEnd = windowOffset + data.length;
		const needsBelow = endIndex > loadedEnd && loadedEnd < rowCount;
		const needsAbove = startIndex < windowOffset && windowOffset > 0;
		const settledEdge = wasLoading && !loading; // a fetch just finished
		wasLoading = loading;
		if (!needsBelow && !needsAbove) { lastReqStart = -1; lastReqOffset = -1; retriedUncovered = false; return; }
		const sameRequest = startIndex === lastReqStart && windowOffset === lastReqOffset;
		if (sameRequest) {
			// Still uncovered for the same (viewport, window). Only re-request on the
			// loading→false edge, and only once, so we recover from a failed fetch
			// without spinning against a persistently failing endpoint.
			if (!(settledEdge && !retriedUncovered)) return;
			retriedUncovered = true;
		} else {
			retriedUncovered = false;
		}
		lastReqStart = startIndex;
		lastReqOffset = windowOffset;
		onWindowShift(startIndex);
	});

	// Notify parent of visible range changes (throttled via RAF)
	$effect(() => {
		if (virtualScroll && onVisibleRangeChange && data.length > 0) {
			// Capture values for RAF callback
			const st = scrollTop;
			const ch = containerHeight;
			const len = rowCount; // === data.length when not windowed
			const rh = rowHeight;
			const cb = onVisibleRangeChange;

			if (visibleRangeRAF) cancelAnimationFrame(visibleRangeRAF);
			visibleRangeRAF = requestAnimationFrame(() => {
				visibleRangeRAF = null;
				// Calculate actual visible range (without buffer)
				const visibleStart = Math.max(1, Math.floor(st / rh) + 1);
				const visibleEnd = Math.min(len, Math.ceil((st + ch) / rh));
				cb(visibleStart, Math.max(visibleEnd, visibleStart), len);
			});
		}
	});

	// Handle scroll for virtual mode (RAF throttled for performance)
	function handleScroll(event: Event) {
		// Tracked whenever measured mode is possible, so the window is right when it turns on.
		if (!virtualScroll && virtualizeAbove === undefined) return;
		if (scrollRAF) return; // Skip if already pending

		scrollRAF = requestAnimationFrame(() => {
			scrollRAF = null;
			const target = event.target as HTMLDivElement;
			scrollTop = target.scrollTop;

			// Update container height on scroll (in case of resize)
			containerHeight = target.clientHeight;

			// Infinite scroll trigger (with guard to prevent repeated calls)
			if (hasMore && onLoadMore && !loadMorePending) {
				const scrollBottom = target.scrollHeight - target.scrollTop - target.clientHeight;
				if (scrollBottom < loadMoreThreshold) {
					loadMorePending = true;
					onLoadMore();
					// Reset after a short delay to allow the next load
					setTimeout(() => { loadMorePending = false; }, 100);
				}
			}
		});
	}

	// Update container dimensions on mount and resize
	onMount(() => {
		if (scrollContainer) {
			// Track width for grow column calculation (always needed)
			scrollContainerWidth = scrollContainer.clientWidth;

			// Track height for virtual scroll
			containerHeight = scrollContainer.clientHeight;

			const resizeObserver = new ResizeObserver((entries) => {
				// Throttle with RAF to prevent "ResizeObserver loop" warnings
				if (containerResizeRAF) return;
				containerResizeRAF = requestAnimationFrame(() => {
					containerResizeRAF = null;
					for (const entry of entries) {
						scrollContainerWidth = entry.contentRect.width;
						containerHeight = entry.contentRect.height;
					}
				});
			});
			resizeObserver.observe(scrollContainer);

			return () => {
				resizeObserver.disconnect();
			};
		}
	});

	// Cleanup RAF handles on destroy
	onDestroy(() => {
		if (resizeRAF) cancelAnimationFrame(resizeRAF);
		if (scrollRAF) cancelAnimationFrame(scrollRAF);
		if (visibleRangeRAF) cancelAnimationFrame(visibleRangeRAF);
		if (containerResizeRAF) cancelAnimationFrame(containerResizeRAF);
	});

	// Set context for child components
	setDataGridContext({
		gridId,
		keyField: keyField as keyof unknown,
		orderedColumns,
		getDisplayWidth,
		getColumnConfig,
		selectable,
		isSelected,
		toggleSelection,
		selectAll,
		selectNone,
		allSelected,
		someSelected,
		sortState,
		toggleSort,
		handleResize,
		handleResizeEnd,
		highlightedKey
	});

	// Row state cache to prevent creating new objects on every scroll
	// Use $derived to track dependencies synchronously (unlike $effect which is async)
	let rowStateCache = new WeakMap<object, DataGridRowState>();

	// Track cache invalidation keys - when these change, cache is stale
	let cachedSelectedKeysRef: Set<unknown> | null = null;
	let cachedExpandedKeysRef: Set<unknown> | null = null;
	let cachedHighlightedKeyRef: unknown = undefined;

	// Helper to get row state (memoized via WeakMap)
	// Cache is invalidated synchronously when selection/expansion changes
	function getRowState(item: T, index: number): DataGridRowState {
		const actualIndex = virtualScroll ? startIndex + index : index;

		// Check if cache needs to be cleared (synchronous check)
		if (selectedKeys !== cachedSelectedKeysRef ||
			expandedKeys !== cachedExpandedKeysRef ||
			highlightedKey !== cachedHighlightedKeyRef) {
			rowStateCache = new WeakMap();
			cachedSelectedKeysRef = selectedKeys;
			cachedExpandedKeysRef = expandedKeys;
			cachedHighlightedKeyRef = highlightedKey;
		}

		// Try to get cached state
		const cached = rowStateCache.get(item as object);
		if (cached && cached.index === actualIndex) {
			return cached;
		}

		// Create new state object and cache it
		const state: DataGridRowState = {
			isSelected: isSelected(item[keyField]),
			isHighlighted: highlightedKey === item[keyField],
			isSelectable: isItemSelectable(item),
			isExpanded: isExpanded(item[keyField]),
			index: actualIndex
		};

		rowStateCache.set(item as object, state);
		return state;
	}

	// Helper to check if column is resizable
	function isResizable(colId: string): boolean {
		const config = columnConfigMap.get(colId);
		// Fixed columns are not resizable by default, but can be made resizable explicitly
		if (config?.fixed) {
			return config.resizable === true;
		}
		return config?.resizable !== false;
	}

	// Helper to check if column is sortable
	function isSortable(colId: string): boolean {
		const config = columnConfigMap.get(colId);
		return config?.sortable === true;
	}

	// Helper to get sort field
	function getSortField(colId: string): string {
		const config = columnConfigMap.get(colId);
		return config?.sortField ?? colId;
	}

	// Generate skeleton row indices
	const skeletonIndices = $derived(Array.from({ length: skeletonRows }, (_, i) => i));
</script>

{#snippet skeletonContent()}
	<table class="text-sm table-fixed data-grid {className}" style="width: {totalTableWidth}px">
		<thead class="bg-muted sticky top-0 z-10">
			<tr>
				<!-- Fixed start columns -->
				{#each fixedStartCols as colId (colId)}
					<th class="py-2 px-1 font-medium {colId === 'select' ? 'select-col' : ''} {colId === 'expand' ? 'expand-col' : ''}" style="width: {getDisplayWidth(colId)}px"></th>
				{/each}

				<!-- Configurable columns -->
				{#each orderedColumns as colId (colId)}
					{@const colConfig = columnConfigMap.get(colId)}
					{#if colConfig}
						<th class="{colConfig.align === 'right' ? 'text-right' : colConfig.align === 'center' ? 'text-center' : 'text-left'} py-2 px-2 font-medium" style="width: {getDisplayWidth(colId)}px">
							{colConfig.label}
						</th>
					{/if}
				{/each}

				<!-- Fixed end columns (actions) -->
				{#each fixedEndCols as colId (colId)}
					<th class="text-right py-2 px-2 font-medium actions-col" style="width: {getDisplayWidth(colId)}px">
						{#if colId === 'actions'}
							<div class="flex items-center justify-end gap-1">
								<span>{m.grid_actions()}</span>
								<ColumnSettingsPopover {gridId} managedColumns={[...showColumns, ...hideColumns]} />
							</div>
						{/if}
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each skeletonIndices as i (i)}
				<tr class="border-b border-muted">
					<!-- Fixed start columns -->
					{#each fixedStartCols as colId (colId)}
						<td class="py-1.5 px-1 {colId === 'select' ? 'select-col' : ''} {colId === 'expand' ? 'expand-col' : ''}" style="width: {getDisplayWidth(colId)}px">
							<Skeleton class="h-4 w-4" />
						</td>
					{/each}

					<!-- Configurable columns -->
					{#each orderedColumns as colId (colId)}
						{@const colConfig = columnConfigMap.get(colId)}
						{#if colConfig}
							{@const width = getDisplayWidth(colId)}
							<td class="py-1.5 px-2 {colConfig.noTruncate ? 'no-truncate' : ''}" style="width: {width}px">
								<Skeleton class="h-4" style="width: {Math.max(30, Math.min(width - 16, width * 0.7))}px" />
							</td>
						{/if}
					{/each}

					<!-- Fixed end columns -->
					{#each fixedEndCols as colId (colId)}
						<td class="py-1.5 px-2 actions-col" style="width: {getDisplayWidth(colId)}px">
							<Skeleton class="h-4 w-12" />
						</td>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
{/snippet}

{#snippet tableHeader()}
	<thead class="bg-muted sticky top-0 z-10">
		<tr>
			<!-- Fixed start columns (select checkbox, expand chevron) -->
			{#each fixedStartCols as colId (colId)}
				{@const colConfig = columnConfigMap.get(colId)}
				<th class="py-2 px-1 font-medium {colId === 'select' ? 'select-col' : ''} {colId === 'expand' ? 'expand-col' : ''}" style="width: {getDisplayWidth(colId)}px">
					{#if colId === 'select' && selectable}
						<button
							type="button"
							onclick={toggleSelectAll}
							class="flex items-center justify-center transition-colors opacity-40 hover:opacity-100 cursor-pointer"
							title={allSelected ? m.grid_deselect_all() : m.grid_select_all()}
						>
							{#if allSelected}
								<CheckSquare class="w-3.5 h-3.5 text-muted-foreground" />
							{:else if someSelected}
								<SquareMinus class="w-3.5 h-3.5 text-muted-foreground" />
							{:else}
								<SquareIcon class="w-3.5 h-3.5 text-muted-foreground" />
							{/if}
						</button>
					{:else if colId === 'expand' && expandable}
						<!-- Expand column header is empty -->
					{:else if headerCell}
						{@render headerCell(colConfig!, sortState)}
					{:else}
						{colConfig?.label ?? ''}
					{/if}
				</th>
			{/each}

			<!-- Configurable columns -->
			{#each orderedColumns as colId (colId)}
				{@const colConfig = columnConfigMap.get(colId)}
				{#if colConfig}
					<th
						class="{colConfig.align === 'right' ? 'text-right' : colConfig.align === 'center' ? 'text-center' : 'text-left'} py-2 px-2 font-medium overflow-hidden"
						style="width: {getDisplayWidth(colId)}px"
						title={colConfig.hint || colConfig.label}
					>
						{#if headerCell}
							{@render headerCell(colConfig, sortState)}
						{:else if isSortable(colId)}
							{@const cycleActive = colConfig.sortCycle?.some((s) => s.field === sortState?.field)}
							<button
								type="button"
								onclick={() => toggleSort(colId)}
								class="flex items-center gap-1 hover:text-foreground transition-colors w-full min-w-0 {colConfig.align === 'right' ? 'justify-end' : colConfig.align === 'center' ? 'justify-center' : ''}"
							>
								<span class="min-w-0 truncate">{colConfig.label}</span>
								{#if colConfig.sortCycle}
									{#if cycleActive}
										<span class="text-xs font-semibold {ioMetricColor(sortState!.field)}">{ioMetricLabel(sortState!.field)}</span>
										{#if sortState!.direction === 'asc'}
											<ArrowUp class="w-3 h-3 shrink-0" />
										{:else}
											<ArrowDown class="w-3 h-3 shrink-0" />
										{/if}
									{:else}
										<ArrowUpDown class="w-3 h-3 opacity-30 shrink-0" />
									{/if}
								{:else if sortState?.field === getSortField(colId)}
									{#if sortState.direction === 'asc'}
										<ArrowUp class="w-3 h-3 shrink-0" />
									{:else}
										<ArrowDown class="w-3 h-3 shrink-0" />
									{/if}
								{:else}
									<ArrowUpDown class="w-3 h-3 opacity-30 shrink-0" />
								{/if}
							</button>
						{:else}
							<span class="block truncate">{colConfig.label}</span>
						{/if}

						<!-- Resize handle -->
						{#if isResizable(colId)}
							<div
								class="resize-handle"
								use:columnResize={{
									onResize: (w) => handleResize(colId, w),
									onResizeEnd: (w) => handleResizeEnd(colId, w),
									minWidth: colConfig.minWidth
								}}
							></div>
						{/if}
					</th>
				{/if}
			{/each}

			<!-- Fixed end columns (actions) -->
			{#each fixedEndCols as colId (colId)}
				{@const colConfig = columnConfigMap.get(colId)}
				<th class="text-right py-2 px-2 font-medium actions-col" style="width: {getDisplayWidth(colId)}px">
					{#if colId === 'actions'}
						<div class="flex items-center justify-end gap-1">
							<span>{m.grid_actions()}</span>
							<ColumnSettingsPopover {gridId} managedColumns={[...showColumns, ...hideColumns]} />
						</div>
					{:else if headerCell}
						{@render headerCell(colConfig!, sortState)}
					{:else}
						{colConfig?.label ?? ''}
					{/if}

					<!-- Resize handle for fixed end columns -->
					{#if isResizable(colId)}
						<div
							class="resize-handle resize-handle-left"
							use:columnResize={{
								onResize: (w) => handleResize(colId, w),
								onResizeEnd: (w) => handleResizeEnd(colId, w),
								minWidth: colConfig?.minWidth
							}}
						></div>
					{/if}
				</th>
			{/each}
		</tr>
	</thead>
{/snippet}

<!--
	One data row + its optional expanded row. Shared by the plain virtual body
	(tableBody, iterating visibleData), the windowed body (iterating
	windowedVisible), the grouped body and the measured body (measuredContent). Keeping the row markup in one place means a change reaches
	both render paths — the windowed branch used to be a ~85-line copy of this.
-->
{#snippet dataRow(item: T, rowState: ReturnType<typeof getRowState>, vkey?: string, accent?: string)}
	<tr
		class="group cursor-pointer {rowState.isHighlighted ? 'selected' : ''} {rowState.isSelected ? 'checkbox-selected' : ''} {rowState.isExpanded ? 'row-expanded' : ''} {accent ? 'grouped-row' : ''} {rowClass?.(item) ?? ''}"
		style={accent ? `--group-accent: ${accent};` : undefined}
		data-vkey={vkey}
		onclick={(e) => onRowClick?.(item, e)}
	>
		<!-- Fixed start columns (select checkbox, expand chevron) -->
		{#each fixedStartCols as colId (colId)}
			{@const colConfig = columnConfigMap.get(colId)}
			<td class="py-1.5 px-1 {colId === 'select' ? 'select-col' : ''} {colId === 'expand' ? 'expand-col' : ''}" style="width: {getDisplayWidth(colId)}px">
				{#if colId === 'select' && selectable}
					{#if rowState.isSelectable}
						<button
							type="button"
							onclick={(e) => {
								e.stopPropagation();
								toggleSelection(item[keyField]);
							}}
							class="flex items-center justify-center w-full h-full min-h-[24px] transition-colors cursor-pointer {rowState.isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-40 hover:!opacity-100'}"
						>
							{#if rowState.isSelected}
								<CheckSquare class="w-3.5 h-3.5 text-muted-foreground" />
							{:else}
								<SquareIcon class="w-3.5 h-3.5 text-muted-foreground" />
							{/if}
						</button>
					{/if}
				{:else if colId === 'expand' && expandable}
					<button
						type="button"
						onclick={(e) => {
							e.stopPropagation();
							toggleExpand(item[keyField]);
						}}
						class="flex items-center justify-center transition-colors cursor-pointer opacity-50 hover:opacity-100"
						title={rowState.isExpanded ? m.grid_collapse_row() : m.grid_expand_row()}
					>
						{#if rowState.isExpanded}
							<ChevronDown class="w-4 h-4 text-muted-foreground" />
						{:else}
							<ChevronRight class="w-4 h-4 text-muted-foreground" />
						{/if}
					</button>
				{:else if cell}
					{@render cell(colConfig!, item, rowState)}
				{/if}
			</td>
		{/each}

		<!-- Configurable columns -->
		{#each orderedColumns as colId (colId)}
			{@const colConfig = columnConfigMap.get(colId)}
			{#if colConfig}
				<td class="py-1.5 px-2 {colConfig.noTruncate ? 'no-truncate' : ''}" style="width: {getDisplayWidth(colId)}px">
					{#if cell}
						{@render cell(colConfig, item, rowState)}
					{:else}
						<!-- Default: render as text -->
						{String(item[colId as keyof T] ?? '')}
					{/if}
				</td>
			{/if}
		{/each}

		<!-- Fixed end columns (actions) -->
		{#each fixedEndCols as colId (colId)}
			{@const colConfig = columnConfigMap.get(colId)}
			<td class="py-1.5 px-2 text-right actions-col" style="width: {getDisplayWidth(colId)}px" onclick={(e) => e.stopPropagation()}>
				{#if cell}
					{@render cell(colConfig!, item, rowState)}
				{/if}
			</td>
		{/each}
	</tr>

	<!-- Expanded row content -->
	{#if rowState.isExpanded && expandedRow}
		<tr class="expanded-row" data-vkey={vkey}>
			<td colspan={fixedStartCols.length + orderedColumns.length + fixedEndCols.length}>
				{@render expandedRow(item, rowState)}
			</td>
		</tr>
	{/if}
{/snippet}

{#snippet tableBody()}
	<tbody>
		{#each visibleData as item, index (renderKey(item))}
			{@render dataRow(item, getRowState(item, index))}
		{/each}
	</tbody>
{/snippet}

<!--
	Grouped body (opt-in via `groupBy`, standard mode only). Emits a coloured
	collapsible header row before each group; the group's data rows reuse the SAME
	`dataRow` snippet as the ungrouped path, and carry a left accent band in the
	group colour. When a group is collapsed its rows are omitted. The row index is
	a running global counter so `getRowState` caching stays correct.
-->
{#snippet groupedBody()}
	{@const totalCols = fixedStartCols.length + orderedColumns.length + fixedEndCols.length}
	<!-- One <tbody> per group so the accent band (inset box-shadow on each row's
	     first cell) spans the whole group - header AND every data row. -->
	{#each groups as group (group.key)}
		{@const collapsed = collapsedGroups.has(group.key)}
		<tbody class="tag-group" style="--group-accent: {groupBand(group)};">
			{@render groupHeaderRow(group, totalCols)}
			{#if !collapsed}
				{#each group.items as item (renderKey(item))}
					{@render dataRow(item, getRowState(item, groupRowIndex(item)))}
				{/each}
			{/if}
		</tbody>
	{/each}
{/snippet}

{#snippet groupHeaderRow(group: DataGridGroup<T>, totalCols: number, vkey?: string)}
	{@const collapsed = collapsedGroups.has(group.key)}
	{@const hex = group.color}
	<tr class="group-header-row {vkey ? 'grouped-row' : ''}" data-vkey={vkey} style={vkey ? `--group-accent: ${groupBand(group)};` : undefined}>
		<td colspan={totalCols} class="p-0">
			<button type="button" onclick={() => toggleGroup(group.key)}
				class="flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-muted/60">
				{#if collapsed}
					<ChevronRight class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
				{:else}
					<ChevronDown class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
				{/if}
				<span class="inline-flex items-center gap-1 rounded-full border px-2 py-0 text-xs font-medium"
					style={hex ? `color: ${hex}; background-color: ${hex}1a; border-color: ${hex}33;` : ''}>
					{@render groupHeaderLabel?.(group)}
					{#if !groupHeaderLabel}{group.label}{/if}
				</span>
				<span class="text-2xs text-muted-foreground">({group.items.length})</span>
			</button>
		</td>
	</tr>
{/snippet}

<!-- Measured windowing: one <tbody>, spacer rows above and below the rendered slice. -->
{#snippet measuredContent()}
	{@const totalCols = fixedStartCols.length + orderedColumns.length + fixedEndCols.length}
	<table class="text-sm table-fixed data-grid {className}" style="width: {totalTableWidth}px">
		{@render tableHeader()}
		<tbody bind:this={measuredBody}>
			{#if measuredTop > 0}
				<tr aria-hidden="true"><td colspan={totalCols} style="height: {measuredTop}px; padding: 0; border: none;"></td></tr>
			{/if}
			{#each measuredVisible as entry (entry.vkey)}
				{#if entry.kind === 'header'}
					{@render groupHeaderRow(entry.group, totalCols, entry.vkey)}
				{:else}
					{@render dataRow(entry.item, getRowState(entry.item, entry.index), entry.vkey, entry.accent)}
				{/if}
			{/each}
			{#if measuredBottom > 0}
				<tr aria-hidden="true"><td colspan={totalCols} style="height: {measuredBottom}px; padding: 0; border: none;"></td></tr>
			{/if}
		</tbody>
	</table>
{/snippet}

{#snippet tableContent()}
	<table class="text-sm table-fixed data-grid {className}" style="width: {totalTableWidth}px">
		{@render tableHeader()}
		{#if groupBy}
			{@render groupedBody()}
		{:else}
			{@render tableBody()}
		{/if}
	</table>
{/snippet}

<div class="flex-1 min-h-0 overflow-auto rounded-lg data-grid-wrapper {wrapperClass}" data-grid-scroll bind:this={scrollContainer} onscroll={handleScroll}>
	<!-- Re-mount the body when the key field changes (single vs multi-environment view). The
	     column set changes with it, and a keyed-each cannot reconcile rows whose key field just
	     switched, so without this the old rows keep their old cell layout under the new headers. -->
	{#key keyField}
	{#if loading && data.length === 0}
		{#if loadingState}
			{@render loadingState()}
		{:else}
			{@render skeletonContent()}
		{/if}
	{:else if data.length === 0 && emptyState}
		{@render emptyState()}
	{:else if virtualScroll}
		<!-- Virtual scroll mode with spacer rows for sticky header support -->
		<table class="text-sm table-fixed data-grid {className}" style="width: {totalTableWidth}px">
			{@render tableHeader()}
			<tbody>
				<!-- Top spacer -->
				{#if offsetY > 0}
					<tr><td colspan={fixedStartCols.length + orderedColumns.length + fixedEndCols.length} style="height: {offsetY}px; padding: 0; border: none;"></td></tr>
				{/if}
				<!-- Visible rows -->
				{#each (windowed ? windowedVisible : visibleData) as item, index (windowed ? startIndex + index : renderKey(item!))}
					{#if item === undefined}
						<!-- Windowed: this absolute row isn't loaded yet — show a loading row. -->
						<tr class="animate-pulse">
							<td colspan={fixedStartCols.length + orderedColumns.length + fixedEndCols.length} style="height: {rowHeight}px" class="px-2">
								<div class="h-3 bg-muted rounded" style="width: 30%"></div>
							</td>
						</tr>
					{:else}
						{@render dataRow(item, getRowState(item, index))}
					{/if}
				{/each}
				<!-- Bottom spacer -->
				{#if totalHeight - offsetY - (renderedCount * rowHeight) > 0}
					<tr><td colspan={fixedStartCols.length + orderedColumns.length + fixedEndCols.length} style="height: {totalHeight - offsetY - (renderedCount * rowHeight)}px; padding: 0; border: none;"></td></tr>
				{/if}
				<!-- Footer (rendered at the bottom of virtual scroll) -->
				{#if footer}
					<tr><td colspan={fixedStartCols.length + orderedColumns.length + fixedEndCols.length} class="p-0 border-none">{@render footer()}</td></tr>
				{/if}
			</tbody>
		</table>
	{:else}
		<!-- Standard mode -->
		{#if measuredMode}
			{@render measuredContent()}
		{:else}
			{@render tableContent()}
		{/if}
	{/if}
	{/key}
</div>

<style>
	/* Group accent band: a coloured left stripe spanning the whole group
	   (header + every data/expanded row). Rendered as an inset shadow on each
	   row's first cell so it works reliably inside a table. */
	tbody.tag-group > tr > td:first-child,
	tr.grouped-row > td:first-child {
		box-shadow: inset 2px 0 0 var(--group-accent);
	}
</style>
