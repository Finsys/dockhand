import {
	DEFAULT_GRYPE_IMAGE,
	DEFAULT_TRIVY_IMAGE,
	DEFAULT_GRYPE_ARGS,
	DEFAULT_TRIVY_ARGS
} from '$lib/utils/scanner-images';
import { writable, derived, get } from 'svelte/store';
import { browser } from '$app/environment';
import {
	buildFormatters,
	formatDatePartWith,
	formatCalendarDate as formatCalendarDatePart,
	formatTimePartWith,
	parseTimestamp,
	type DateTimeFormatters
} from '$lib/utils/date-format';
import {
	DEFAULT_STACK_LOG_OPERATIONS,
	sanitizeStackLogOperations,
	type StackLogOperation
} from '$lib/utils/stack-log-operations';

export type TimeFormat = '12h' | '24h';
export type DateFormat = 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'DD.MM.YYYY';
export type DownloadFormat = 'tar' | 'tar.gz' | 'raw';
export type EventCollectionMode = 'stream' | 'poll';
export type LabelFilterMode = 'any' | 'all';

export interface AppSettings {
	confirmDestructive: boolean;
	showStoppedContainers: boolean;
	highlightUpdates: boolean;
	showGitCommitHash: boolean;
	reviewGitDeploys: boolean;
	timeFormat: TimeFormat;
	dateFormat: DateFormat;
	downloadFormat: DownloadFormat;
	defaultGrypeArgs: string;
	defaultTrivyArgs: string;
	scheduleRetentionDays: number;
	eventRetentionDays: number;
	scheduleCleanupCron: string;
	eventCleanupCron: string;
	scheduleCleanupEnabled: boolean;
	eventCleanupEnabled: boolean;
	scannerCleanupCron: string;
	scannerCleanupEnabled: boolean;
	deployLogReconcileCron: string;
	deployLogReconcileEnabled: boolean;
	scanRetentionCron: string;
	scanRetentionEnabled: boolean;
	scanRetentionKeep: number;
	scanRetentionGraceDays: number;
	logBufferSizeKb: number;  // legacy, retained for migration — UI uses logMaxLines
	logMaxLines: number;       // line-count cap for the log buffer (replaces KB-based limit)
	defaultTimezone: string;
	eventCollectionMode: EventCollectionMode;
	eventPollInterval: number;
	metricsCollectionInterval: number;
	compactPorts: boolean;
	showExposedPorts: boolean;
	formatLogTimestamps: boolean;
	externalStackPaths: string[];
	primaryStackLocation: string | null;
	defaultGrypeImage: string;
	defaultTrivyImage: string;
	defaultComposeTemplate: string;
	labelFilterMode: LabelFilterMode;
	defaultBackupImage: string;
	defaultBackupNetworkMode: string;   // '' | 'host' | 'bridge' | 'none' | <custom-network>
	defaultBackupDns: string[];         // empty = inherit from the daemon
	honorProxyLabels: boolean;
	showImageChangelogLinks: boolean;
	// Fetch app logos from selfh.st for container icons (off by default; opt-in).
	useSelfhstIcons: boolean;
	showWhatsNew: boolean;   // show the "What's New" modal after an upgrade (#1235)
	protectScannerImages: boolean;
	protectLabelledContainers: boolean;   // keep dockhand.prune=false containers on prune
	// Scanner Advanced settings (#1219). Empty values = use auto-detection.
	defaultScannerNetworkMode: string;   // '' | 'host' | 'bridge' | 'none' | <custom-network>
	defaultScannerDns: string[];         // ['1.1.1.1', '8.8.8.8']; empty = inherit
	stackLogOperations: StackLogOperation[]; // stack ops that show the log popover (#1558)
}

const DEFAULT_SETTINGS: AppSettings = {
	confirmDestructive: true,
	showStoppedContainers: true,
	highlightUpdates: true,
	showGitCommitHash: false,
	reviewGitDeploys: false,
	timeFormat: '24h',
	dateFormat: 'DD.MM.YYYY',
	downloadFormat: 'tar',
	defaultGrypeArgs: DEFAULT_GRYPE_ARGS,
	defaultTrivyArgs: DEFAULT_TRIVY_ARGS,
	scheduleRetentionDays: 30,
	eventRetentionDays: 30,
	scheduleCleanupCron: '0 3 * * *',
	eventCleanupCron: '30 3 * * *',
	scheduleCleanupEnabled: true,
	eventCleanupEnabled: true,
	scannerCleanupCron: '0 3 * * 0',
	scannerCleanupEnabled: true,
	deployLogReconcileCron: '0 4 * * *',
	deployLogReconcileEnabled: true,
	scanRetentionCron: '30 4 * * *',
	scanRetentionEnabled: true,
	scanRetentionKeep: 10,
	scanRetentionGraceDays: 7,
	logBufferSizeKb: 500,
	logMaxLines: 2000,
	defaultTimezone: 'UTC',
	eventCollectionMode: 'stream',
	eventPollInterval: 60000,
	metricsCollectionInterval: 30000,
	compactPorts: false,
	showExposedPorts: false,
	formatLogTimestamps: false,
	externalStackPaths: [],
	primaryStackLocation: null,
	defaultGrypeImage: DEFAULT_GRYPE_IMAGE,
	defaultTrivyImage: DEFAULT_TRIVY_IMAGE,
	labelFilterMode: 'any',
	honorProxyLabels: true,
	showImageChangelogLinks: true,
	useSelfhstIcons: false,
	showWhatsNew: true,
	protectScannerImages: true,
	protectLabelledContainers: false,
	defaultScannerNetworkMode: '',
	defaultScannerDns: [],
	stackLogOperations: DEFAULT_STACK_LOG_OPERATIONS,
	defaultComposeTemplate: `version: "3.8"

services:
  app:
    image: nginx:alpine
    ports:
      - "8080:80"
    environment:
      - APP_ENV=\${APP_ENV:-production}
    volumes:
      - ./html:/usr/share/nginx/html:ro
    restart: unless-stopped

# Add more services as needed
# networks:
#   default:
#     driver: bridge
`,
	// Empty until the API responds with the real version-pinned default — never
	// flash a hardcoded `:latest` (which the backup engine never actually uses).
	defaultBackupImage: '',
	defaultBackupNetworkMode: '',
	defaultBackupDns: []
};

// Derive logMaxLines from a settings payload — prefers the new field; if absent
// (older DB), converts the legacy KB value at ~8 lines/KB (Docker log lines
// average ~120 chars). Clamps to a sensible range.
function deriveLogMaxLines(s: { logMaxLines?: number; logBufferSizeKb?: number }): number {
	// Cap at 2000 — anything larger thrashes the browser when rendering with no
	// virtualization. Old DBs may have absurd values from when the cap was 50K;
	// snap them down here so users don't get a stuck page after upgrade.
	if (typeof s.logMaxLines === 'number' && s.logMaxLines > 0) {
		return Math.min(2000, Math.max(100, s.logMaxLines));
	}
	const kb = s.logBufferSizeKb ?? DEFAULT_SETTINGS.logBufferSizeKb;
	return Math.min(2000, Math.max(100, Math.round(kb * 8)));
}

// Create a writable store for app settings
function createSettingsStore() {
	const { subscribe, set, update } = writable<AppSettings>(DEFAULT_SETTINGS);
	let initialized = false;

	// Load settings from database on initialization
	async function loadSettings() {
		if (!browser || initialized) return;
		initialized = true;

		try {
			const response = await fetch('/api/settings/general');
			if (response.ok) {
				const settings = await response.json();
				set({
					confirmDestructive: settings.confirmDestructive ?? DEFAULT_SETTINGS.confirmDestructive,
					showStoppedContainers: settings.showStoppedContainers ?? DEFAULT_SETTINGS.showStoppedContainers,
					highlightUpdates: settings.highlightUpdates ?? DEFAULT_SETTINGS.highlightUpdates,
					showGitCommitHash: settings.showGitCommitHash ?? DEFAULT_SETTINGS.showGitCommitHash,
					reviewGitDeploys: settings.reviewGitDeploys ?? DEFAULT_SETTINGS.reviewGitDeploys,
					timeFormat: settings.timeFormat ?? DEFAULT_SETTINGS.timeFormat,
					dateFormat: settings.dateFormat ?? DEFAULT_SETTINGS.dateFormat,
					downloadFormat: settings.downloadFormat ?? DEFAULT_SETTINGS.downloadFormat,
					defaultGrypeArgs: settings.defaultGrypeArgs ?? DEFAULT_SETTINGS.defaultGrypeArgs,
					defaultTrivyArgs: settings.defaultTrivyArgs ?? DEFAULT_SETTINGS.defaultTrivyArgs,
					scheduleRetentionDays: settings.scheduleRetentionDays ?? DEFAULT_SETTINGS.scheduleRetentionDays,
					eventRetentionDays: settings.eventRetentionDays ?? DEFAULT_SETTINGS.eventRetentionDays,
					scheduleCleanupCron: settings.scheduleCleanupCron ?? DEFAULT_SETTINGS.scheduleCleanupCron,
					eventCleanupCron: settings.eventCleanupCron ?? DEFAULT_SETTINGS.eventCleanupCron,
					scheduleCleanupEnabled: settings.scheduleCleanupEnabled ?? DEFAULT_SETTINGS.scheduleCleanupEnabled,
					eventCleanupEnabled: settings.eventCleanupEnabled ?? DEFAULT_SETTINGS.eventCleanupEnabled,
					scannerCleanupCron: settings.scannerCleanupCron ?? DEFAULT_SETTINGS.scannerCleanupCron,
					scannerCleanupEnabled: settings.scannerCleanupEnabled ?? DEFAULT_SETTINGS.scannerCleanupEnabled,
					deployLogReconcileCron: settings.deployLogReconcileCron ?? DEFAULT_SETTINGS.deployLogReconcileCron,
					deployLogReconcileEnabled: settings.deployLogReconcileEnabled ?? DEFAULT_SETTINGS.deployLogReconcileEnabled,
					scanRetentionCron: settings.scanRetentionCron ?? DEFAULT_SETTINGS.scanRetentionCron,
					scanRetentionEnabled: settings.scanRetentionEnabled ?? DEFAULT_SETTINGS.scanRetentionEnabled,
					scanRetentionKeep: settings.scanRetentionKeep ?? DEFAULT_SETTINGS.scanRetentionKeep,
					scanRetentionGraceDays: settings.scanRetentionGraceDays ?? DEFAULT_SETTINGS.scanRetentionGraceDays,
					logBufferSizeKb: settings.logBufferSizeKb ?? DEFAULT_SETTINGS.logBufferSizeKb,
					logMaxLines: deriveLogMaxLines(settings),
					defaultTimezone: settings.defaultTimezone ?? DEFAULT_SETTINGS.defaultTimezone,
					eventCollectionMode: settings.eventCollectionMode ?? DEFAULT_SETTINGS.eventCollectionMode,
					eventPollInterval: settings.eventPollInterval ?? DEFAULT_SETTINGS.eventPollInterval,
					metricsCollectionInterval: settings.metricsCollectionInterval ?? DEFAULT_SETTINGS.metricsCollectionInterval,
					compactPorts: settings.compactPorts ?? DEFAULT_SETTINGS.compactPorts,
					showExposedPorts: settings.showExposedPorts ?? DEFAULT_SETTINGS.showExposedPorts,
					formatLogTimestamps: settings.formatLogTimestamps ?? DEFAULT_SETTINGS.formatLogTimestamps,
					externalStackPaths: settings.externalStackPaths ?? DEFAULT_SETTINGS.externalStackPaths,
					primaryStackLocation: settings.primaryStackLocation ?? DEFAULT_SETTINGS.primaryStackLocation,
					defaultGrypeImage: settings.defaultGrypeImage ?? DEFAULT_SETTINGS.defaultGrypeImage,
					defaultTrivyImage: settings.defaultTrivyImage ?? DEFAULT_SETTINGS.defaultTrivyImage,
					defaultComposeTemplate: settings.defaultComposeTemplate ?? DEFAULT_SETTINGS.defaultComposeTemplate,
					labelFilterMode: settings.labelFilterMode ?? DEFAULT_SETTINGS.labelFilterMode,
					defaultBackupImage: settings.defaultBackupImage ?? DEFAULT_SETTINGS.defaultBackupImage,
					defaultBackupNetworkMode: settings.defaultBackupNetworkMode ?? DEFAULT_SETTINGS.defaultBackupNetworkMode,
					defaultBackupDns: Array.isArray(settings.defaultBackupDns) ? settings.defaultBackupDns : DEFAULT_SETTINGS.defaultBackupDns,
					honorProxyLabels: settings.honorProxyLabels ?? DEFAULT_SETTINGS.honorProxyLabels,
					showImageChangelogLinks: settings.showImageChangelogLinks ?? DEFAULT_SETTINGS.showImageChangelogLinks,
					useSelfhstIcons: settings.useSelfhstIcons ?? DEFAULT_SETTINGS.useSelfhstIcons,
					showWhatsNew: settings.showWhatsNew ?? DEFAULT_SETTINGS.showWhatsNew,
					protectScannerImages: settings.protectScannerImages ?? DEFAULT_SETTINGS.protectScannerImages,
					protectLabelledContainers: settings.protectLabelledContainers ?? DEFAULT_SETTINGS.protectLabelledContainers,
					defaultScannerNetworkMode: settings.defaultScannerNetworkMode ?? DEFAULT_SETTINGS.defaultScannerNetworkMode,
					defaultScannerDns: Array.isArray(settings.defaultScannerDns) ? settings.defaultScannerDns : DEFAULT_SETTINGS.defaultScannerDns,
					stackLogOperations: sanitizeStackLogOperations(settings.stackLogOperations)
				});
			}
		} catch {
			// Silently use defaults if settings can't be loaded
		}
	}

	// Save settings to database
	async function saveSettings(settings: Partial<AppSettings>) {
		if (!browser) return;

		try {
			const response = await fetch('/api/settings/general', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(settings)
			});
			if (response.ok) {
				const updatedSettings = await response.json();
				set({
					confirmDestructive: updatedSettings.confirmDestructive ?? DEFAULT_SETTINGS.confirmDestructive,
					showStoppedContainers: updatedSettings.showStoppedContainers ?? DEFAULT_SETTINGS.showStoppedContainers,
					highlightUpdates: updatedSettings.highlightUpdates ?? DEFAULT_SETTINGS.highlightUpdates,
					showGitCommitHash: updatedSettings.showGitCommitHash ?? DEFAULT_SETTINGS.showGitCommitHash,
					reviewGitDeploys: updatedSettings.reviewGitDeploys ?? DEFAULT_SETTINGS.reviewGitDeploys,
					timeFormat: updatedSettings.timeFormat ?? DEFAULT_SETTINGS.timeFormat,
					dateFormat: updatedSettings.dateFormat ?? DEFAULT_SETTINGS.dateFormat,
					downloadFormat: updatedSettings.downloadFormat ?? DEFAULT_SETTINGS.downloadFormat,
					defaultGrypeArgs: updatedSettings.defaultGrypeArgs ?? DEFAULT_SETTINGS.defaultGrypeArgs,
					defaultTrivyArgs: updatedSettings.defaultTrivyArgs ?? DEFAULT_SETTINGS.defaultTrivyArgs,
					scheduleRetentionDays: updatedSettings.scheduleRetentionDays ?? DEFAULT_SETTINGS.scheduleRetentionDays,
					eventRetentionDays: updatedSettings.eventRetentionDays ?? DEFAULT_SETTINGS.eventRetentionDays,
					scheduleCleanupCron: updatedSettings.scheduleCleanupCron ?? DEFAULT_SETTINGS.scheduleCleanupCron,
					eventCleanupCron: updatedSettings.eventCleanupCron ?? DEFAULT_SETTINGS.eventCleanupCron,
					scheduleCleanupEnabled: updatedSettings.scheduleCleanupEnabled ?? DEFAULT_SETTINGS.scheduleCleanupEnabled,
					eventCleanupEnabled: updatedSettings.eventCleanupEnabled ?? DEFAULT_SETTINGS.eventCleanupEnabled,
					scannerCleanupCron: updatedSettings.scannerCleanupCron ?? DEFAULT_SETTINGS.scannerCleanupCron,
					scannerCleanupEnabled: updatedSettings.scannerCleanupEnabled ?? DEFAULT_SETTINGS.scannerCleanupEnabled,
					deployLogReconcileCron: updatedSettings.deployLogReconcileCron ?? DEFAULT_SETTINGS.deployLogReconcileCron,
					deployLogReconcileEnabled: updatedSettings.deployLogReconcileEnabled ?? DEFAULT_SETTINGS.deployLogReconcileEnabled,
					scanRetentionCron: updatedSettings.scanRetentionCron ?? DEFAULT_SETTINGS.scanRetentionCron,
					scanRetentionEnabled: updatedSettings.scanRetentionEnabled ?? DEFAULT_SETTINGS.scanRetentionEnabled,
					scanRetentionKeep: updatedSettings.scanRetentionKeep ?? DEFAULT_SETTINGS.scanRetentionKeep,
					scanRetentionGraceDays: updatedSettings.scanRetentionGraceDays ?? DEFAULT_SETTINGS.scanRetentionGraceDays,
					logBufferSizeKb: updatedSettings.logBufferSizeKb ?? DEFAULT_SETTINGS.logBufferSizeKb,
					logMaxLines: deriveLogMaxLines(updatedSettings),
					defaultTimezone: updatedSettings.defaultTimezone ?? DEFAULT_SETTINGS.defaultTimezone,
					eventCollectionMode: updatedSettings.eventCollectionMode ?? DEFAULT_SETTINGS.eventCollectionMode,
					eventPollInterval: updatedSettings.eventPollInterval ?? DEFAULT_SETTINGS.eventPollInterval,
					metricsCollectionInterval: updatedSettings.metricsCollectionInterval ?? DEFAULT_SETTINGS.metricsCollectionInterval,
					compactPorts: updatedSettings.compactPorts ?? DEFAULT_SETTINGS.compactPorts,
					showExposedPorts: updatedSettings.showExposedPorts ?? DEFAULT_SETTINGS.showExposedPorts,
					formatLogTimestamps: updatedSettings.formatLogTimestamps ?? DEFAULT_SETTINGS.formatLogTimestamps,
					externalStackPaths: updatedSettings.externalStackPaths ?? DEFAULT_SETTINGS.externalStackPaths,
					primaryStackLocation: updatedSettings.primaryStackLocation ?? DEFAULT_SETTINGS.primaryStackLocation,
					defaultGrypeImage: updatedSettings.defaultGrypeImage ?? DEFAULT_SETTINGS.defaultGrypeImage,
					defaultTrivyImage: updatedSettings.defaultTrivyImage ?? DEFAULT_SETTINGS.defaultTrivyImage,
					defaultComposeTemplate: updatedSettings.defaultComposeTemplate ?? DEFAULT_SETTINGS.defaultComposeTemplate,
					labelFilterMode: updatedSettings.labelFilterMode ?? DEFAULT_SETTINGS.labelFilterMode,
					defaultBackupImage: updatedSettings.defaultBackupImage ?? DEFAULT_SETTINGS.defaultBackupImage,
					defaultBackupNetworkMode: updatedSettings.defaultBackupNetworkMode ?? DEFAULT_SETTINGS.defaultBackupNetworkMode,
					defaultBackupDns: Array.isArray(updatedSettings.defaultBackupDns) ? updatedSettings.defaultBackupDns : DEFAULT_SETTINGS.defaultBackupDns,
					honorProxyLabels: updatedSettings.honorProxyLabels ?? DEFAULT_SETTINGS.honorProxyLabels,
					showImageChangelogLinks: updatedSettings.showImageChangelogLinks ?? DEFAULT_SETTINGS.showImageChangelogLinks,
					useSelfhstIcons: updatedSettings.useSelfhstIcons ?? DEFAULT_SETTINGS.useSelfhstIcons,
					showWhatsNew: updatedSettings.showWhatsNew ?? DEFAULT_SETTINGS.showWhatsNew,
					protectScannerImages: updatedSettings.protectScannerImages ?? DEFAULT_SETTINGS.protectScannerImages,
					protectLabelledContainers: updatedSettings.protectLabelledContainers ?? DEFAULT_SETTINGS.protectLabelledContainers,
					defaultScannerNetworkMode: updatedSettings.defaultScannerNetworkMode ?? DEFAULT_SETTINGS.defaultScannerNetworkMode,
					defaultScannerDns: Array.isArray(updatedSettings.defaultScannerDns) ? updatedSettings.defaultScannerDns : DEFAULT_SETTINGS.defaultScannerDns,
					stackLogOperations: sanitizeStackLogOperations(updatedSettings.stackLogOperations)
				});
			}
		} catch (error) {
			console.error('Failed to save settings:', error);
		}
	}

	// Load settings on store creation
	if (browser) {
		loadSettings();
	}

	return {
		subscribe,
		set: (value: AppSettings) => {
			set(value);
			saveSettings(value);
		},
		update: (fn: (settings: AppSettings) => AppSettings) => {
			update((current) => {
				const newSettings = fn(current);
				saveSettings(newSettings);
				return newSettings;
			});
		},
		// Convenience methods for individual settings
		setConfirmDestructive: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, confirmDestructive: value };
				saveSettings({ confirmDestructive: value });
				return newSettings;
			});
		},
		setStackLogOperations: (value: StackLogOperation[]) => {
			const clean = sanitizeStackLogOperations(value);
			update((current) => {
				saveSettings({ stackLogOperations: clean });
				return { ...current, stackLogOperations: clean };
			});
		},
		setShowStoppedContainers: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, showStoppedContainers: value };
				saveSettings({ showStoppedContainers: value });
				return newSettings;
			});
		},
		setHighlightUpdates: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, highlightUpdates: value };
				saveSettings({ highlightUpdates: value });
				return newSettings;
			});
		},
		setUseSelfhstIcons: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, useSelfhstIcons: value };
				saveSettings({ useSelfhstIcons: value });
				return newSettings;
			});
		},
		setShowGitCommitHash: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, showGitCommitHash: value };
				saveSettings({ showGitCommitHash: value });
				return newSettings;
			});
		},
		setReviewGitDeploys: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, reviewGitDeploys: value };
				saveSettings({ reviewGitDeploys: value });
				return newSettings;
			});
		},
		setTimeFormat: (value: TimeFormat) => {
			update((current) => {
				const newSettings = { ...current, timeFormat: value };
				saveSettings({ timeFormat: value });
				return newSettings;
			});
		},
		setDateFormat: (value: DateFormat) => {
			update((current) => {
				const newSettings = { ...current, dateFormat: value };
				saveSettings({ dateFormat: value });
				return newSettings;
			});
		},
		setDownloadFormat: (value: DownloadFormat) => {
			update((current) => {
				const newSettings = { ...current, downloadFormat: value };
				saveSettings({ downloadFormat: value });
				return newSettings;
			});
		},
		setDefaultGrypeArgs: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultGrypeArgs: value };
				saveSettings({ defaultGrypeArgs: value });
				return newSettings;
			});
		},
		setDefaultTrivyArgs: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultTrivyArgs: value };
				saveSettings({ defaultTrivyArgs: value });
				return newSettings;
			});
		},
		setDefaultScannerNetworkMode: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultScannerNetworkMode: value };
				saveSettings({ defaultScannerNetworkMode: value });
				return newSettings;
			});
		},
		setDefaultScannerDns: (value: string[]) => {
			update((current) => {
				const newSettings = { ...current, defaultScannerDns: value };
				saveSettings({ defaultScannerDns: value });
				return newSettings;
			});
		},
		setScheduleRetentionDays: (value: number) => {
			update((current) => {
				const newSettings = { ...current, scheduleRetentionDays: value };
				saveSettings({ scheduleRetentionDays: value });
				return newSettings;
			});
		},
		setEventRetentionDays: (value: number) => {
			update((current) => {
				const newSettings = { ...current, eventRetentionDays: value };
				saveSettings({ eventRetentionDays: value });
				return newSettings;
			});
		},
		setScheduleCleanupCron: (value: string) => {
			update((current) => {
				const newSettings = { ...current, scheduleCleanupCron: value };
				saveSettings({ scheduleCleanupCron: value });
				return newSettings;
			});
		},
		setEventCleanupCron: (value: string) => {
			update((current) => {
				const newSettings = { ...current, eventCleanupCron: value };
				saveSettings({ eventCleanupCron: value });
				return newSettings;
			});
		},
		setScheduleCleanupEnabled: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, scheduleCleanupEnabled: value };
				saveSettings({ scheduleCleanupEnabled: value });
				return newSettings;
			});
		},
		setEventCleanupEnabled: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, eventCleanupEnabled: value };
				saveSettings({ eventCleanupEnabled: value });
				return newSettings;
			});
		},
		setScannerCleanupCron: (value: string) => {
			update((current) => {
				const newSettings = { ...current, scannerCleanupCron: value };
				saveSettings({ scannerCleanupCron: value });
				return newSettings;
			});
		},
		setScannerCleanupEnabled: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, scannerCleanupEnabled: value };
				saveSettings({ scannerCleanupEnabled: value });
				return newSettings;
			});
		},
		setDeployLogReconcileCron: (value: string) => {
			update((current) => {
				const newSettings = { ...current, deployLogReconcileCron: value };
				saveSettings({ deployLogReconcileCron: value });
				return newSettings;
			});
		},
		setDeployLogReconcileEnabled: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, deployLogReconcileEnabled: value };
				saveSettings({ deployLogReconcileEnabled: value });
				return newSettings;
			});
		},
		setScanRetentionCron: (value: string) => {
			update((current) => {
				const newSettings = { ...current, scanRetentionCron: value };
				saveSettings({ scanRetentionCron: value });
				return newSettings;
			});
		},
		setScanRetentionEnabled: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, scanRetentionEnabled: value };
				saveSettings({ scanRetentionEnabled: value });
				return newSettings;
			});
		},
		setScanRetentionKeep: (value: number) => {
			update((current) => {
				const newSettings = { ...current, scanRetentionKeep: value };
				saveSettings({ scanRetentionKeep: value });
				return newSettings;
			});
		},
		setScanRetentionGraceDays: (value: number) => {
			update((current) => {
				const newSettings = { ...current, scanRetentionGraceDays: value };
				saveSettings({ scanRetentionGraceDays: value });
				return newSettings;
			});
		},
		setLogBufferSizeKb: (value: number) => {
			update((current) => {
				const newSettings = { ...current, logBufferSizeKb: value };
				saveSettings({ logBufferSizeKb: value });
				return newSettings;
			});
		},
		setLogMaxLines: (value: number) => {
			update((current) => {
				const newSettings = { ...current, logMaxLines: value };
				saveSettings({ logMaxLines: value });
				return newSettings;
			});
		},
		setDefaultTimezone: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultTimezone: value };
				saveSettings({ defaultTimezone: value });
				return newSettings;
			});
		},
		setEventCollectionMode: (value: EventCollectionMode) => {
			update((current) => {
				const newSettings = { ...current, eventCollectionMode: value };
				saveSettings({ eventCollectionMode: value });
				return newSettings;
			});
		},
		setEventPollInterval: (value: number) => {
			update((current) => {
				const newSettings = { ...current, eventPollInterval: value };
				saveSettings({ eventPollInterval: value });
				return newSettings;
			});
		},
		setMetricsCollectionInterval: (value: number) => {
			update((current) => {
				const newSettings = { ...current, metricsCollectionInterval: value };
				saveSettings({ metricsCollectionInterval: value });
				return newSettings;
			});
		},
		setCompactPorts: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, compactPorts: value };
				saveSettings({ compactPorts: value });
				return newSettings;
			});
		},
		setShowExposedPorts: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, showExposedPorts: value };
				saveSettings({ showExposedPorts: value });
				return newSettings;
			});
		},
		setFormatLogTimestamps: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, formatLogTimestamps: value };
				saveSettings({ formatLogTimestamps: value });
				return newSettings;
			});
		},
		setExternalStackPaths: (value: string[]) => {
			update((current) => {
				const newSettings = { ...current, externalStackPaths: value };
				saveSettings({ externalStackPaths: value });
				return newSettings;
			});
		},
		setPrimaryStackLocation: (value: string | null) => {
			update((current) => {
				const newSettings = { ...current, primaryStackLocation: value };
				saveSettings({ primaryStackLocation: value });
				return newSettings;
			});
		},
		setDefaultGrypeImage: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultGrypeImage: value };
				saveSettings({ defaultGrypeImage: value });
				return newSettings;
			});
		},
		setDefaultTrivyImage: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultTrivyImage: value };
				saveSettings({ defaultTrivyImage: value });
				return newSettings;
			});
		},
		setDefaultComposeTemplate: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultComposeTemplate: value };
				saveSettings({ defaultComposeTemplate: value });
				return newSettings;
			});
		},
		setLabelFilterMode: (value: LabelFilterMode) => {
			update((current) => {
				const newSettings = { ...current, labelFilterMode: value };
				saveSettings({ labelFilterMode: value });
				return newSettings;
			});
		},
		setDefaultBackupImage: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultBackupImage: value };
				saveSettings({ defaultBackupImage: value });
				return newSettings;
			});
		},
		setDefaultBackupNetworkMode: (value: string) => {
			update((current) => {
				const newSettings = { ...current, defaultBackupNetworkMode: value };
				saveSettings({ defaultBackupNetworkMode: value });
				return newSettings;
			});
		},
		setDefaultBackupDns: (value: string[]) => {
			update((current) => {
				const newSettings = { ...current, defaultBackupDns: value };
				saveSettings({ defaultBackupDns: value });
				return newSettings;
			});
		},
		setHonorProxyLabels: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, honorProxyLabels: value };
				saveSettings({ honorProxyLabels: value });
				return newSettings;
			});
		},
		setProtectScannerImages: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, protectScannerImages: value };
				saveSettings({ protectScannerImages: value });
				return newSettings;
			});
		},
		setProtectLabelledContainers: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, protectLabelledContainers: value };
				saveSettings({ protectLabelledContainers: value });
				return newSettings;
			});
		},
		setShowImageChangelogLinks: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, showImageChangelogLinks: value };
				saveSettings({ showImageChangelogLinks: value });
				return newSettings;
			});
		},
		setShowWhatsNew: (value: boolean) => {
			update((current) => {
				const newSettings = { ...current, showWhatsNew: value };
				saveSettings({ showWhatsNew: value });
				return newSettings;
			});
		},
		// Manual refresh from database
		refresh: () => {
			initialized = false;
			return loadSettings();
		}
	};
}

export const appSettings = createSettingsStore();

// Cache current settings for synchronous access (updated reactively)
let cachedTimeFormat: TimeFormat = DEFAULT_SETTINGS.timeFormat;
let cachedDateFormat: DateFormat = DEFAULT_SETTINGS.dateFormat;
let cachedDefaultTimezone: string = DEFAULT_SETTINGS.defaultTimezone;

// Intl.DateTimeFormat construction is expensive; build once per timezone
// change and reuse for every format call (activity log can render hundreds of
// rows). Built lazily on first format call so the heavy work runs only when
// needed and after the store subscription has populated cachedDefaultTimezone.
let formatters: DateTimeFormatters | null = null;

function getFormatters(): DateTimeFormatters {
	if (formatters === null) {
		formatters = buildFormatters(cachedDefaultTimezone);
	}
	return formatters;
}

// Subscribe once to keep cache updated
if (browser) {
	appSettings.subscribe((s) => {
		cachedTimeFormat = s.timeFormat;
		cachedDateFormat = s.dateFormat;
		if (s.defaultTimezone !== cachedDefaultTimezone) {
			cachedDefaultTimezone = s.defaultTimezone;
			formatters = buildFormatters(cachedDefaultTimezone);
		}
	});
}

/**
 * Format a date part according to user's date format preference.
 * This is a low-level helper - prefer formatDateTime for most uses.
 */
function formatDatePart(d: Date): string {
	return formatDatePartWith(d, getFormatters().date, cachedDateFormat);
}

/**
 * Format a time part according to user's time format preference.
 * This is a low-level helper - prefer formatDateTime for most uses.
 */
function formatTimePart(d: Date, includeSeconds = false): string {
	return formatTimePartWith(d, getFormatters().time, cachedTimeFormat, includeSeconds);
}

/**
 * Format a timestamp according to user's time and date format preferences.
 * Performant: uses cached settings, no store subscription per call.
 *
 * @param date - Date object, ISO string, or timestamp
 * @param options - Formatting options
 * @returns Formatted string
 */
export function formatTime(
	date: Date | string | number,
	options: { includeDate?: boolean; includeSeconds?: boolean } = {}
): string {
	const d = parseTimestamp(date);
	const { includeDate = false, includeSeconds = false } = options;

	if (includeDate) {
		return `${formatDatePart(d)} ${formatTimePart(d, includeSeconds)}`;
	}

	return formatTimePart(d, includeSeconds);
}

/**
 * Format a timestamp with date according to user's preferences.
 * Convenience wrapper around formatTime.
 */
export function formatDateTime(date: Date | string | number, includeSeconds = false): string {
	return formatTime(date, { includeDate: true, includeSeconds });
}

/**
 * Format just the date part according to user's preferences.
 */
export function formatDate(date: Date | string | number): string {
	const d = parseTimestamp(date);
	return formatDatePart(d);
}

/**
 * Format a bare `YYYY-MM-DD` CALENDAR date (no wall-clock, no timezone) per the user's
 * dateFormat preference. Use this for dates that are a day on a calendar - a DHI
 * end-of-life/release date - never routing them through a timezone-shifting Date instant.
 */
export function formatCalendarDate(ymd: string | undefined | null): string {
	return formatCalendarDatePart(ymd, cachedDateFormat);
}

/**
 * Compact relative time like "just now", "5m ago", "2d ago", "3mo ago".
 * For display ONLY, alongside the absolute date - sort still uses the raw
 * timestamp, never this string.
 */
// Re-exported in the UI language from $lib/i18n/time, which reuses the rounding of the
// import-light utils/format module (that one stays English and unit-testable without
// pulling $app/environment). Kept exported here for existing callers.
export { formatRelativeTime } from '$lib/i18n/time';

/**
 * Get the current time format setting (for components that need it).
 */
export function getTimeFormat(): TimeFormat {
	return cachedTimeFormat;
}

/**
 * Get the current date format setting (for components that need it).
 */
export function getDateFormat(): DateFormat {
	return cachedDateFormat;
}

/**
 * Get the global default timezone setting (for components that format a time and have
 * no more-specific timezone to use). Falls back to UTC via DEFAULT_SETTINGS.
 */
export function getDefaultTimezone(): string {
	return cachedDefaultTimezone;
}

// Regex matching ISO 8601 timestamps at the start of log lines (after optional container prefix)
// Matches: 2026-01-12T07:47:44.449821093Z or 2026-01-12T07:47:44Z
const ISO_TIMESTAMP_RE = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z/g;

/**
 * Replace ISO 8601 timestamps in log text with formatted local timestamps.
 * Uses the user's configured date/time format settings.
 */
export function formatLogTimestamps(text: string): string {
	return text.replace(ISO_TIMESTAMP_RE, (_match, dateTimePart) => {
		const d = new Date(_match);
		if (isNaN(d.getTime())) return _match;
		return `${formatDatePart(d)} ${formatTimePart(d, true)}`;
	});
}
