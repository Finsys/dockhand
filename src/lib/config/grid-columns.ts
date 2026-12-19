import type { ColumnConfig, GridId } from '$lib/types';

// The Disk I/O and Net I/O columns each hold two metrics; a header click cycles
// through read/write (or rx/tx) x desc/asc so both hogs are reachable (#1111).
// "biggest first" (desc) leads because hunting a hog is the common case.
const DISK_IO_SORT_CYCLE = [
	{ field: 'diskRead', direction: 'desc' as const },
	{ field: 'diskRead', direction: 'asc' as const },
	{ field: 'diskWrite', direction: 'desc' as const },
	{ field: 'diskWrite', direction: 'asc' as const }
];
const NET_IO_SORT_CYCLE = [
	{ field: 'netRx', direction: 'desc' as const },
	{ field: 'netRx', direction: 'asc' as const },
	{ field: 'netTx', direction: 'desc' as const },
	{ field: 'netTx', direction: 'asc' as const }
];

// Container grid columns
export const containerColumns: ColumnConfig[] = [
	{ id: 'select', label: '', fixed: 'start', width: 32, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'name', width: 140, minWidth: 140, grow: true },
	{ id: 'image', label: 'Image', sortable: true, sortField: 'image', width: 180, minWidth: 100, grow: true },
	{ id: 'state', label: 'State', sortable: true, sortField: 'state', width: 90, minWidth: 70, noTruncate: true },
	{ id: 'health', label: 'Health', sortable: true, sortField: 'health', width: 55, minWidth: 40 },
	{ id: 'uptime', label: 'Uptime', sortable: true, sortField: 'uptime', width: 80, minWidth: 60 },
	{ id: 'restartCount', label: 'Restarts', width: 70, minWidth: 50 },
	{ id: 'cpu', label: 'CPU', sortable: true, sortField: 'cpu', width: 50, minWidth: 40, align: 'right' },
	{ id: 'memory', label: 'Memory', sortable: true, sortField: 'memory', width: 95, minWidth: 70, align: 'right' },
	{ id: 'networkIO', label: 'Net I/O', width: 85, minWidth: 70, align: 'right', sortable: true, sortCycle: NET_IO_SORT_CYCLE },
	{ id: 'diskIO', label: 'Disk I/O', width: 85, minWidth: 70, align: 'right', sortable: true, sortCycle: DISK_IO_SORT_CYCLE },
	{ id: 'ip', label: 'IP', sortable: true, sortField: 'ip', width: 100, minWidth: 80 },
	{ id: 'ports', label: 'Ports', sortable: true, sortField: 'ports', width: 120, minWidth: 60 },
	{ id: 'autoUpdate', label: 'Auto-update', width: 95, minWidth: 70 },
	{ id: 'cooldown', label: 'Cooldown', width: 85, minWidth: 60, align: 'right', defaultVisible: false },
	{ id: 'stack', label: 'Stack', sortable: true, sortField: 'stack', width: 100, minWidth: 60 },
	// Shown only while several environments are on screen (the page passes showColumns).
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'environment', width: 110, minWidth: 70, defaultVisible: false },
	{ id: 'actions', label: '', fixed: 'end', width: 200, minWidth: 150, resizable: true }
];

// Image grid columns
export const imageColumns: ColumnConfig[] = [
	{ id: 'select', label: '', fixed: 'start', width: 32, resizable: false },
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'image', label: 'Image', sortable: true, sortField: 'name', width: 220, minWidth: 120, grow: true },
	{ id: 'tags', label: 'Tags', sortable: true, sortField: 'tags', width: 80, minWidth: 50 },
	{ id: 'size', label: 'Size', sortable: true, sortField: 'size', width: 80, minWidth: 60 },
	{ id: 'updated', label: 'Updated', sortable: true, sortField: 'created', width: 140, minWidth: 100 },
	// Shown only while several environments are on screen (the page passes showColumns).
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'environment', width: 140, minWidth: 90, defaultVisible: false },
	{ id: 'actions', label: '', fixed: 'end', width: 120, minWidth: 80, resizable: true }
];

// Image tags grid columns (nested inside expanded image row)
export const imageTagColumns: ColumnConfig[] = [
	{ id: 'tag', label: 'Tag', width: 180, minWidth: 60 },
	{ id: 'id', label: 'ID', width: 120, minWidth: 80 },
	{ id: 'size', label: 'Size', width: 80, minWidth: 60 },
	{ id: 'created', label: 'Created', width: 140, minWidth: 100 },
	// Docker Hardened Image status + end-of-life date; blank for non-hardened tags.
	{ id: 'dhi', label: 'Hardened', width: 120, minWidth: 90 },
	{ id: 'dhiEol', label: 'Support ends', width: 130, minWidth: 100 },
	{ id: 'used', label: 'Used by', width: 100, minWidth: 70 },
	{ id: 'actions', label: '', fixed: 'end', width: 200, minWidth: 120, resizable: true }
];

// Network grid columns
export const networkColumns: ColumnConfig[] = [
	{ id: 'select', label: '', fixed: 'start', width: 32, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'name', width: 260, minWidth: 120, grow: true },
	{ id: 'driver', label: 'Driver', sortable: true, sortField: 'driver', width: 100, resizable: false },
	{ id: 'scope', label: 'Scope', width: 80, minWidth: 50 },
	{ id: 'subnet', label: 'Subnet', sortable: true, sortField: 'subnet', width: 160, minWidth: 100 },
	{ id: 'gateway', label: 'Gateway', sortable: true, sortField: 'gateway', width: 140, minWidth: 100 },
	{ id: 'containers', label: 'Containers', sortable: true, sortField: 'containers', width: 100, minWidth: 70 },
	// Shown only while several environments are on screen (the page passes showColumns).
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'environment', width: 140, minWidth: 90, defaultVisible: false },
	{ id: 'actions', label: '', fixed: 'end', width: 160, minWidth: 120, resizable: true }
];

// Stack grid columns
export const stackColumns: ColumnConfig[] = [
	{ id: 'select', label: '', fixed: 'start', width: 32, resizable: false },
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'name', width: 180, minWidth: 100, grow: true },
	// Wide enough for the status badge plus the health icon beside it. Deliberately
	// still truncating: a saved width from before this widening is never re-clamped,
	// so overflowing content would paint over the next column instead of clipping.
	{ id: 'status', label: 'Status', sortable: true, sortField: 'status', width: 142, minWidth: 116 },
	{ id: 'source', label: 'Source', width: 100, minWidth: 100, noTruncate: true },
	{ id: 'webhook', label: 'Webhook', width: 90, minWidth: 70, defaultVisible: false, hint: 'Git-stack webhook id and URL (for wiring Gitea/GitHub/GitLab)' },
	{ id: 'location', label: 'Location', width: 180, minWidth: 100 },
	{ id: 'containers', label: 'Containers', sortable: true, sortField: 'containers', width: 100, minWidth: 70 },
	{ id: 'cpu', label: 'CPU', sortable: true, sortField: 'cpu', width: 60, minWidth: 50, align: 'right' },
	{ id: 'memory', label: 'Memory', sortable: true, sortField: 'memory', width: 70, minWidth: 50, align: 'right' },
	{ id: 'networkIO', label: 'Net I/O', width: 100, minWidth: 70, align: 'right', sortable: true, sortCycle: NET_IO_SORT_CYCLE },
	{ id: 'diskIO', label: 'Disk I/O', width: 100, minWidth: 70, align: 'right', sortable: true, sortCycle: DISK_IO_SORT_CYCLE },
	{ id: 'networks', label: 'Networks', width: 80, minWidth: 60 },
	{ id: 'volumes', label: 'Volumes', width: 80, minWidth: 60 },
	// Shown only while several environments are on screen (the page passes showColumns).
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'environment', width: 140, minWidth: 90, defaultVisible: false },
	{ id: 'actions', label: '', fixed: 'end', width: 180, minWidth: 140, resizable: true }
];

// Volume grid columns
export const volumeColumns: ColumnConfig[] = [
	{ id: 'select', label: '', fixed: 'start', width: 32, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'name', width: 400, minWidth: 150, grow: true },
	{ id: 'driver', label: 'Driver', sortable: true, sortField: 'driver', width: 80, minWidth: 60 },
	{ id: 'type', label: 'Type', sortable: true, sortField: 'type', width: 80, minWidth: 60 },
	{ id: 'scope', label: 'Scope', width: 70, minWidth: 50 },
	{ id: 'stack', label: 'Stack', sortable: true, sortField: 'stack', width: 120, minWidth: 80 },
	{ id: 'usedBy', label: 'Used by', width: 150, minWidth: 80 },
	{ id: 'created', label: 'Created', sortable: true, sortField: 'created', width: 160, minWidth: 120 },
	// Shown only while several environments are on screen (the page passes showColumns).
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'environment', width: 140, minWidth: 90, defaultVisible: false },
	{ id: 'actions', label: '', fixed: 'end', width: 160, minWidth: 120, resizable: true }
];

// Activity grid columns (no selection, no column reordering - simpler grid)
export const activityColumns: ColumnConfig[] = [
	{ id: 'timestamp', label: 'Timestamp', width: 160, minWidth: 140 },
	{ id: 'environment', label: 'Environment', width: 180, minWidth: 100 },
	{ id: 'action', label: 'Action', width: 60, resizable: false },
	{ id: 'container', label: 'Container', width: 240, minWidth: 120, grow: true },
	{ id: 'image', label: 'Image', width: 260, minWidth: 120 },
	{ id: 'exitCode', label: 'Exit', width: 50, minWidth: 40 },
	{ id: 'actions', label: '', fixed: 'end', width: 50, resizable: false }
];

// Audit log grid columns
export const auditColumns: ColumnConfig[] = [
	{ id: 'timestamp', label: 'Timestamp', width: 165, minWidth: 140 },
	{ id: 'environment', label: 'Environment', width: 140, minWidth: 100 },
	{ id: 'user', label: 'User', width: 120, minWidth: 80 },
	{ id: 'action', label: 'Action', width: 55, resizable: false },
	{ id: 'entity', label: 'Entity', width: 100, minWidth: 80 },
	{ id: 'name', label: 'Name', width: 200, minWidth: 100, grow: true },
	{ id: 'ip', label: 'IP address', width: 120, minWidth: 90 },
	{ id: 'actions', label: '', fixed: 'end', width: 50, resizable: false }
];

// Schedule grid columns
export const scheduleColumns: ColumnConfig[] = [
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'schedule', label: 'Schedule', width: 450, minWidth: 300, grow: true },
	{ id: 'environment', label: 'Environment', width: 140, minWidth: 100 },
	{ id: 'cron', label: 'Schedule', width: 180, minWidth: 120 },
	{ id: 'lastRun', label: 'Last run', width: 160, minWidth: 120 },
	{ id: 'nextRun', label: 'Next run', width: 160, minWidth: 100 },
	{ id: 'status', label: 'Status', width: 70, resizable: false },
	{ id: 'actions', label: '', fixed: 'end', width: 100, minWidth: 80, resizable: true }
];

// Environment grid columns (dashboard list view)
export const environmentColumns: ColumnConfig[] = [
	{ id: 'status', label: '', width: 36, resizable: false },
	{ id: 'name', label: 'Environment', sortable: true, sortField: 'name', width: 180, minWidth: 100, grow: true },
	{ id: 'connection', label: 'Connection', sortable: true, sortField: 'connection', width: 110, minWidth: 80 },
	{ id: 'host', label: 'Host', sortable: true, sortField: 'host', width: 150, minWidth: 80 },
	{ id: 'containers', label: 'Containers', sortable: true, sortField: 'containers', width: 100, minWidth: 70 },
	{ id: 'updates', label: 'Updates', sortable: true, sortField: 'updates', width: 75, minWidth: 55 },
	{ id: 'cpu', label: 'CPU', sortable: true, sortField: 'cpu', width: 110, minWidth: 80 },
	{ id: 'memory', label: 'Memory', sortable: true, sortField: 'memory', width: 110, minWidth: 80 },
	{ id: 'images', label: 'Images', sortable: true, sortField: 'images', width: 65, minWidth: 50 },
	{ id: 'volumes', label: 'Volumes', sortable: true, sortField: 'volumes', width: 70, minWidth: 50 },
	{ id: 'stacks', label: 'Stacks', sortable: true, sortField: 'stacks', width: 85, minWidth: 65 },
	{ id: 'events', label: 'Events', sortable: true, sortField: 'events', width: 65, minWidth: 50 },
	{ id: 'labels', label: 'Labels', width: 150, minWidth: 80 }
];

// Backups page grid columns (parent-child: configs → snapshots)
export const backupColumns: ColumnConfig[] = [
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'targetName', width: 160, minWidth: 100, grow: true },
	{ id: 'type', label: 'Type', sortable: true, sortField: 'type', width: 50, minWidth: 40, resizable: false, align: 'center' as any, hint: 'Container or stack backup' },
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'environmentName', width: 120, minWidth: 80 },
	{ id: 'repository', label: 'Repository', sortable: true, sortField: 'destinationName', width: 120, minWidth: 80, hint: 'Backup destination (S3, REST, local, etc.)' },
	{ id: 'snapshots', label: 'Snapshots', width: 75, minWidth: 55, align: 'center' as any },
	{ id: 'lastBackup', label: 'Last backup', sortable: true, sortField: 'lastBackupAt', width: 150, minWidth: 100 },
	{ id: 'retention', label: 'Retention', width: 120, minWidth: 80 },
	{ id: 'schedule', label: 'Schedule', width: 110, minWidth: 80 },
	{ id: 'status', label: 'Status', sortable: true, sortField: 'lastBackupStatus', width: 75, resizable: false, align: 'center' as any, hint: 'Last backup status' },
	{ id: 'actions', label: '', fixed: 'end', width: 100, minWidth: 80, resizable: true }
];

// Repository-snapshots grid columns (the "Repository snapshots on X" dialog).
// Groups the repo's snapshots by environment + target name; source is the repo's
// own snapshot tags, NOT backup_configs (so it works on a fresh instance with no
// configs). No repository column (the dialog IS one repo), no select column.
export const repoSnapshotColumns: ColumnConfig[] = [
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'name', width: 200, minWidth: 120, grow: true },
	{ id: 'type', label: 'Type', sortable: true, sortField: 'type', width: 50, minWidth: 40, resizable: false, align: 'center' as any, hint: 'Container or stack backup' },
	{ id: 'environment', label: 'Environment', sortable: true, sortField: 'envLabel', width: 160, minWidth: 100 },
	{ id: 'latest', label: 'Latest', sortable: true, sortField: 'latest', width: 150, minWidth: 100 },
	{ id: 'snapshots', label: 'Snapshots', sortable: true, sortField: 'count', width: 90, minWidth: 60, align: 'center' as any }
];

// Backup destination grid columns
export const backupDestinationColumns: ColumnConfig[] = [
	{ id: 'type', label: 'Type', sortable: true, sortField: 'type', width: 130, minWidth: 100, resizable: false },
	{ id: 'name', label: 'Name', sortable: true, sortField: 'name', width: 180, minWidth: 120, grow: true },
	{ id: 'repository', label: 'Repository', sortable: true, sortField: 'repository', width: 280, minWidth: 150, grow: true },
	{ id: 'usage', label: 'Usage', width: 100, minWidth: 70 },
	{ id: 'stats', label: 'Stats', width: 140, minWidth: 100 },
	{ id: 'status', label: 'Status', sortable: true, sortField: 'status', width: 110, minWidth: 80 },
	{ id: 'actions', label: '', fixed: 'end', width: 300, resizable: false }
];

// Vulnerabilities dashboard grid columns
export const vulnerabilityColumns: ColumnConfig[] = [
	// Shown only in the multi-environment view (the page passes showColumns); not sortable,
	// since the vuln grid sorts server-side and findings merge across environments.
	{ id: 'environment', label: 'Environment', width: 140, minWidth: 90, defaultVisible: false },
	{ id: 'cve', label: 'CVE', sortable: true, sortField: 'cve', width: 160, minWidth: 110 },
	{ id: 'package', label: 'Package', sortable: true, sortField: 'package', width: 160, minWidth: 100 },
	{ id: 'severity', label: 'Severity', sortable: true, sortField: 'severity', width: 110, minWidth: 90, noTruncate: true },
	{ id: 'installed', label: 'Installed version', sortable: true, sortField: 'installed', width: 150, minWidth: 100 },
	{ id: 'fixed', label: 'Fixed version', sortable: true, sortField: 'fixed', width: 150, minWidth: 100 },
	{ id: 'image', label: 'Image', sortable: true, sortField: 'image', width: 220, minWidth: 120, grow: true },
	{ id: 'container', label: 'Container', sortable: true, sortField: 'container', width: 180, minWidth: 120 },
	{ id: 'stack', label: 'Stack', sortable: true, sortField: 'stack', width: 150, minWidth: 100 },
	{ id: 'scannedAt', label: 'Scanned', sortable: true, sortField: 'scannedAt', width: 170, minWidth: 130, noTruncate: true },
	// Empty fixed-end column: hosts the column-settings (customize columns) control in its header.
	{ id: 'actions', label: '', fixed: 'end', width: 44, resizable: false }
];

// Deploy-history grid columns (the "Deploys" panel on a stack). A dense, tabular
// view of past deploy runs; expanding a row reveals that run's log + details.
// Merged summary column carries option pills + error text, so it grows.
export const deployColumns: ColumnConfig[] = [
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'status', label: 'Status', width: 120, minWidth: 96, resizable: false, sortable: true, sortField: 'status' },
	{ id: 'when', label: 'When', width: 230, minWidth: 140, sortable: true, sortField: 'startedAt' },
	{ id: 'duration', label: 'Duration', width: 90, minWidth: 70, align: 'right', sortable: true, sortField: 'duration' },
	{ id: 'trigger', label: 'Trigger', width: 120, minWidth: 90, sortable: true, sortField: 'triggeredBy' },
	{ id: 'summary', label: 'Summary', width: 260, minWidth: 140, grow: true, noTruncate: true },
	{ id: 'actions', label: '', fixed: 'end', width: 44, resizable: false }
];

// Map of grid ID to column definitions
// Docker Hardened Images catalog grid (the DHI browser in the Registry view).
export const dhiCatalogColumns: ColumnConfig[] = [
	{ id: 'expand', label: '', fixed: 'start', width: 24, resizable: false },
	{ id: 'image', label: 'Image', sortable: true, sortField: 'name', width: 340, minWidth: 110 },
	{ id: 'description', label: 'Description', width: 300, minWidth: 160, grow: true },
	{ id: 'fips', label: 'FIPS', sortable: true, sortField: 'fips', width: 70, minWidth: 56, align: 'center' },
	{ id: 'stig', label: 'STIG', sortable: true, sortField: 'stig', width: 70, minWidth: 56, align: 'center' },
	{ id: 'els', label: 'ELS', sortable: true, sortField: 'els', width: 70, minWidth: 56, align: 'center' },
	{ id: 'pulls', label: 'Pulls', sortable: true, sortField: 'pulls', width: 90, minWidth: 70, align: 'right' }
];

export const gridColumnConfigs: Record<GridId, ColumnConfig[]> = {
	containers: containerColumns,
	images: imageColumns,
	imageTags: imageTagColumns,
	networks: networkColumns,
	stacks: stackColumns,
	volumes: volumeColumns,
	activity: activityColumns,
	schedules: scheduleColumns,
	audit: auditColumns,
	environments: environmentColumns,
	backupDestinations: backupDestinationColumns,
	backups: backupColumns,
	repoSnapshots: repoSnapshotColumns,
	vulnerabilities: vulnerabilityColumns,
	deploys: deployColumns,
	dhiCatalog: dhiCatalogColumns
};

// Get configurable columns (not fixed)
export function getConfigurableColumns(gridId: GridId): ColumnConfig[] {
	return gridColumnConfigs[gridId].filter((col) => !col.fixed);
}

// Get fixed columns at start
export function getFixedStartColumns(gridId: GridId): ColumnConfig[] {
	return gridColumnConfigs[gridId].filter((col) => col.fixed === 'start');
}

// Get fixed columns at end
export function getFixedEndColumns(gridId: GridId): ColumnConfig[] {
	return gridColumnConfigs[gridId].filter((col) => col.fixed === 'end');
}

// Get default column visibility preferences for a grid
export function getDefaultColumnPreferences(gridId: GridId): { id: string; visible: boolean }[] {
	return getConfigurableColumns(gridId).map((col) => ({
		id: col.id,
		visible: col.defaultVisible !== false
	}));
}

// Get all column configs (fixed + configurable in order)
export function getAllColumnConfigs(gridId: GridId): ColumnConfig[] {
	return gridColumnConfigs[gridId];
}

/**
 * Resolve the rendered column order from the saved layout and the page's forced
 * show/hide lists. A force-shown column is always placed just after the first column
 * and dropped from any saved position, so the page owns its placement and it never also
 * appears where the preferences put it (the duplicate/trailing Environment column bug in
 * the multi-environment views). `has` reports whether a column id exists in the grid config.
 */
export function resolveOrderedColumns(
	layoutColumns: string[],
	showColumns: string[],
	hideColumns: string[],
	has: (id: string) => boolean
): string[] {
	if (!showColumns.length && !hideColumns.length) return layoutColumns;
	const cols = layoutColumns.filter((id) => !hideColumns.includes(id) && !showColumns.includes(id));
	for (const id of showColumns) {
		if (has(id)) cols.splice(Math.min(1, cols.length), 0, id);
	}
	return cols;
}
