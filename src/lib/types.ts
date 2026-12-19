// Shared types that can be used in both client and server code

import type { Component, ComponentType } from 'svelte';

/**
 * An icon passed as a component. Covers both lucide-svelte icons, which are still
 * class components (ComponentType), and the project's own `.svelte` icon components,
 * which are Svelte 5 function components (Component). A plain `Component` rejects the
 * lucide classes and a plain `ComponentType` rejects the function components, so icon
 * props and icon-returning helpers take the union.
 */
export type IconComponent = ComponentType | Component<Record<string, unknown>>;

/**
 * System container type - containers that cannot be updated from within Dockhand.
 */
export type SystemContainerType = 'dockhand' | 'hawser';

/** A newer VERSION tag (semver) suggestion. Mirrors the server's find-newer result. */
export interface NewerVersion {
	tag: string;
	bump: 'major' | 'minor' | 'patch';
	skipped: string[];
	/** The target tag's manifest digest (`sha256:...`), when known. Lets the UI copy the new tag digest-pinned. */
	digest?: string;
}

/** Terminal connection mode: an interactive `docker exec` shell, or `docker attach` to PID 1. */
export type TerminalMode = 'exec' | 'attach';

export interface ContainerInfo {
	id: string;
	name: string;
	image: string;
	/** sha256 image ID - matches a vulnerability scan's imageId. */
	imageId: string;
	state: string;
	status: string;
	health?: string;
	created: number;
	ports: Array<{
		IP?: string;
		PrivatePort: number;
		PublicPort?: number;
		Type: string;
	}>;
	restartCount: number;
	command?: string;
	labels: Record<string, string>;
	mounts: Array<{
		type: string;
		source: string;
		destination: string;
		mode: string;
		rw: boolean;
	}>;
	networkMode: string;
	networks: Record<string, { ipAddress: string }>;
	/**
	 * Identifies system containers (Dockhand, Hawser) that cannot be updated from within Dockhand.
	 * - 'dockhand': The Dockhand container itself
	 * - 'hawser': A Hawser remote agent container
	 * - null/undefined: Regular container
	 */
	systemContainer?: SystemContainerType | null;
	/** The container Dockhand itself runs in: actions that stop or recreate it are refused. */
	ownContainer?: boolean;
	exitCode?: number;
}

export interface ImageInfo {
	id: string;
	repoTags: string[];
	tags: string[]; // Alias for repoTags, populated by API
	repoDigests: string[]; // Repository digests (e.g., "nginx@sha256:abc123") - used for untagged images
	created: number;
	size: number;
	virtualSize: number;
	labels: Record<string, string>;
	containers: number; // Number of containers using this image
}

export interface VolumeUsage {
	containerId: string;
	containerName: string;
}

export interface VolumeInfo {
	name: string;
	driver: string;
	mountpoint: string;
	scope: string;
	labels: Record<string, string>;
	createdAt?: string;
	created: string; // Alias for createdAt, populated by API
	usedBy?: VolumeUsage[]; // Containers using this volume
	// driver_opts from the underlying volume — present for non-trivially
	// configured volumes (NFS, CIFS, BTRFS subvolumes, etc.). The 'type'
	// key here is what the volumes list surfaces as the Type column.
	options?: Record<string, string>;
}

export interface NetworkInfo {
	id: string;
	name: string;
	driver: string;
	scope: string;
	internal?: boolean;
	ipam: {
		driver: string;
		config: Array<{
			subnet?: string;
			gateway?: string;
		}>;
	};
	containers: Record<string, {
		name: string;
		ipv4Address: string;
	}>;
	labels: Record<string, string>;
}

export interface StackInfo {
	name: string;
	services: string[];
	status: 'running' | 'partial' | 'restarting' | 'stopped';
	containers: Array<{
		id: string;
		name: string;
		service: string;
		state: string;
		status: string;
	}>;
	path?: string;
}

export interface ContainerStats {
	id: string;
	name: string;
	/** The compose project this container belongs to, or null when standalone. */
	stack?: string | null;
	cpuPercent: number;
	memoryUsage: number;      // Actual usage (total - cache), same as docker stats
	memoryRaw: number;        // Raw total usage before cache subtraction
	memoryCache: number;      // File cache (inactive_file)
	memoryLimit: number;
	memoryPercent: number;
	networkRx: number;
	networkTx: number;
	blockRead: number;
	blockWrite: number;
}

export interface StackContainer {
	id: string;
	name: string;
	service: string;
	state: string;
	status: string;
	health?: string;
	image: string;
	ports: Array<{ publicPort: number; privatePort: number; type: string; display: string }>;
	networks: Array<{ name: string; ipAddress: string }>;
	volumeCount: number;
	restartCount: number;
	created: number;
	labels: Record<string, string>;
	updateAvailable?: boolean;
	/** The tag's digest moved but this container pins the old one (reported, not applied). */
	pinnedToDigest?: boolean;
	/** An update exists but the image is too young to apply (waiting out the minimum age). */
	coolingDown?: boolean;
	coolingDownHours?: number;
	/** A newer VERSION tag (semver) for this pinned image, or null. Advisory. */
	newerVersion?: NewerVersion | null;
	/** The container Dockhand runs in: editing it would recreate Dockhand itself. */
	ownContainer?: boolean;
}

export interface ComposeStackInfo {
	name: string;
	containers: string[];
	containerDetails: StackContainer[];
	status: string;
	/** Health of the stack's running containers, reported separately from status. */
	health?: 'healthy' | 'unhealthy' | 'starting' | 'none';
	updatesAvailable?: boolean;
	updateCount?: number;
	/** Containers whose update is held by the minimum image age. Never redeployable. */
	coolingDownCount?: number;
	/** How many containers in this stack have a newer version tag (semver). */
	newerVersionCount?: number;
	/** How many containers in this stack have a pinned digest that moved (reported, not applied). */
	pinnedDigestCount?: number;
	/** Holds the container Dockhand itself runs in: deploy, stop, restart and removal are refused. */
	ownStack?: boolean;
	sourceType?: 'external' | 'internal' | 'git';
	repository?: {
		id: number;
		name: string;
		url?: string;
		branch?: string;
	};
}

export interface GitRepository {
	id: number;
	name: string;
	url: string;
	branch: string;
	composePath: string;
	credentialId: number | null;
	environmentId: number | null;
	autoUpdate: boolean;
	webhookEnabled: boolean;
	webhookSecret: string | null;
	lastSync: string | null;
	lastCommit: string | null;
	syncStatus: 'pending' | 'syncing' | 'synced' | 'error';
	syncError: string | null;
	createdAt: string;
	updatedAt: string;
}

// Grid column configuration types
export type GridId = 'containers' | 'images' | 'imageTags' | 'networks' | 'stacks' | 'volumes' | 'activity' | 'schedules' | 'audit' | 'environments' | 'backupDestinations' | 'backups' | 'repoSnapshots' | 'vulnerabilities' | 'deploys' | 'dhiCatalog';

export interface ColumnConfig {
	id: string;
	label: string;
	width?: number;
	minWidth?: number;
	resizable?: boolean;
	sortable?: boolean;
	sortField?: string;
	fixed?: 'start' | 'end';
	align?: 'left' | 'center' | 'right';
	grow?: boolean; // If true, column expands to fill remaining space
	noTruncate?: boolean; // If true, content won't be truncated with ellipsis
	hint?: string; // Tooltip on column header
	defaultVisible?: boolean; // If false, column is hidden by default (user can enable it in preferences)
	// A column holding two metrics (e.g. Disk I/O = read/write) cycles a header click
	// through these (sortField, direction) states instead of a plain asc/desc toggle (#1111).
	sortCycle?: { field: string; direction: 'asc' | 'desc' }[];
}

export interface ColumnPreference {
	id: string;
	visible: boolean;
	width?: number;
}

export interface GridColumnPreferences {
	columns: ColumnPreference[];
}

export type AllGridPreferences = Partial<Record<GridId, GridColumnPreferences>>;
