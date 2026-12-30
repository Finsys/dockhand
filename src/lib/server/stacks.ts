/**
 * Stack Management Module
 *
 * Provides compose-first stack operations for internal, git, and external stacks.
 * All lifecycle operations use docker compose commands.
 */

import type { ContainerInfo } from './docker';
import { existsSync, mkdirSync, rmSync, readdirSync, cpSync, statSync, lstatSync, readlinkSync, unlinkSync, renameSync, readFileSync, writeFileSync, realpathSync, accessSync, constants as fsConstants } from 'node:fs';
import { attachResolvedSecrets } from './resolved-secrets.js';
import { join, resolve, relative, dirname, basename, isAbsolute, normalize as pathNormalize, sep as pathSep } from 'node:path';
import { judgeSymlink } from './stack-symlinks';
import { isForbiddenStackPath, holdsForbiddenStackPath, isProtectedPath } from './fs-guard';
import { composeEnvFiles } from './compose-env-files-core';
import { stripReservedEnvKeys } from './env-key-guard';
import { spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { StackSourceWithRepo } from './db';
import { redactSecretVars } from './secret-redact';
import { collectProcess } from './process-output-core';
import { dockerTlsEnv } from './docker-tls-env';
import { makeLineForwarder, makeRedactedLineSink } from './secret-redaction';
import {
	applyFileDeletions,
	hashDirFiles,
	skipReasonMessage,
	normalizeSkipReason,
	type FileToDelete,
	type DeletionApplyResult,
	type DeletionSkipReason
} from './git-deletions';
import { buildComposeOperationArgs, runsSeparateBuild, pullThenUp, pullBuildThenUp, stepOptions, deployPlan } from './compose-args';
import { findStackNameCollision, getStackPathHintsFromContainers, moveStackFilePathCrossDevice, resolveStackDirForLayout } from './stack-path-utils';
import { isValidStackName } from './stack-name-guard';
import { readDirFilesAsMap, reportSkippedStackFiles, StackPayloadTooLargeError, fitStackFilesForHawser, hawserTransferLimit, type StackFilesPayload } from './stack-files-core';
import { db, environments, eq } from './db/drizzle.js';
import { isAllowedStackFilename } from './stack-filename';
import { coolingDown as coolingDownRows, containerCooldownFields } from '$lib/utils/pending-update-rows';
import { getMinimumReleaseAgeConfig } from './minimum-release-age';

import { deriveStackStatus, deriveStackHealth } from './stack-status';
import {
	getEnvironment,
	getSecretEnvVarsAsRecord,
	getNonSecretEnvVarsAsRecord,
	getStackEnvVars,
	setStackEnvVars,
	getStackSource,
	getStackSources,
	upsertStackSource,
	deleteStackSource,
	getGitStackByName,
	deleteGitStack,
	deleteStackEnvVars,
	removePendingContainerUpdate,
	getPendingContainerUpdates,
	deleteAutoUpdateSchedule,
	getAutoUpdateSetting,
	getStackSourceByComposePath,
	getSecretProviderById,
	setStackInjectedSecretKeys
} from './db';
import { getProvider } from './secretproviders';
import { stripSurroundingQuotes } from './secretproviders/shared';
import { envFileKeys, isSopsDotenv, mergeDecryptedEnvFile, withoutSopsArtifacts } from './secretproviders/sops-core';
import { gitStackEnvFileRelPath } from './git-stack-env-path';
import { resolveComposeDockerHost, buildComposeBaseArgs } from './compose-docker-args';
import { unregisterSchedule, forgetScheduledContainerAction } from './scheduler';
import { sendEventNotification } from './notifications';
import { deleteGitStackFiles, parseEnvFileContent } from './git';
import { isDeletableStackDir } from './stack-delete-guard';
import { cleanPem } from '$lib/utils/pem';
import { quoteForEnvFile } from '$lib/utils/env-file-values';
import { rewriteComposeVolumePaths, getHostDataDir, getOwnContainerId } from './host-path';
import { SELF_STOPPING_COMPOSE_OPS, wouldStopOwnContainer, OWN_STACK_REFUSED } from './own-container-core';
import { compareContainerOrder } from './container-labels';
import { stackLabelTags, type LabelTagSpec } from '$lib/utils/tags-core';
import { pendingRowsToClear } from './pending-updates-core';
import { shouldCleanupStackContainer } from './stack-orphan-core';
import { buildDockhandOverrideFile, planDockhandOverrideFile } from './dockhand-override-file';
import { withComposeRateLimitRetry } from './pull-retry';

// =============================================================================
// TYPES
// =============================================================================

/**
 * TLS configuration for remote Docker connections
 */
interface TlsConfig {
	ca?: string;
	cert?: string;
	key?: string;
	skipVerify?: boolean;
}

/**
 * Stack source types
 */
export type StackSourceType = 'internal' | 'git' | 'external';

/**
 * Stack operation result
 */
export interface StackOperationResult {
	success: boolean;
	output?: string;
	error?: string;
	/**
	 * A non-fatal problem the operation chose to continue past. removeStack sets it
	 * when a forced removal swallows a failed `docker compose down`: the stack is gone
	 * but `down` never reached volume cleanup, so volumes may be left behind. Callers
	 * surface it to the user instead of reporting a clean success.
	 */
	warning?: string;
	/** The docker compose command that was executed (for debugging/testing) */
	command?: string;
	/** Result of applying git deletion sync (files removed / kept, with reasons) */
	deletion?: DeletionApplyResult;
	/**
	 * The process's real exit code, when one exists to report -- the local/direct
	 * compose path runs the command itself and knows it. Left unset on a timeout
	 * (the process was killed, not exited) and on the Hawser path (the agent
	 * protocol doesn't return one). Callers needing an exit code regardless
	 * (deploy-run-record.ts) fall back to a value consistent with success/failure.
	 */
	exitCode?: number;
	/**
	 * Set by deployStack() only: every secret value (DB AND provider-resolved --
	 * Bitwarden/1Password/etc. bulk pulls or inline refs, resolveProviderEnvVars) that
	 * actually reached the container for THIS run. Provider resolution happens inside
	 * deployStack(), after any caller-built stack_deploy run recorder was already
	 * constructed from DB-only vars -- callers MUST feed this into the recorder via
	 * RunRecorder.addSecrets() before closing it, or a provider-resolved secret that
	 * surfaces in compose's raw error text is stored unredacted (see deploy-run-record.ts).
	 *
	 * NON-ENUMERABLE, via attachResolvedSecrets below: a result travels to the client as
	 * a webhook reply or an SSE `result` event, and a plaintext secret must never ride
	 * along. Declaring a narrower return type does not stop that - TypeScript checks
	 * excess properties only on literals, while JSON.stringify serializes whatever the
	 * object actually holds - so the guarantee has to hold at runtime. Reading the field
	 * is unaffected; JSON.stringify, a spread and structuredClone all skip it.
	 */
	resolvedSecrets?: string[];
}

/**
 * Container detail within a stack
 */
export interface ContainerDetail {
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
	exitCode?: number;
	created: number;
	labels: Record<string, string>;
	/** The tag's digest moved but this container pins the old one (reported, not applied). */
	pinnedToDigest?: boolean;
	/** An update exists but the image is too young to apply (waiting out the minimum age). */
	coolingDown?: boolean;
	/** Hours still left on that minimum-age wait. */
	coolingDownHours?: number;
}

/**
 * Compose stack information
 */
export interface ComposeStackInfo {
	name: string;
	containers: string[];
	containerDetails: ContainerDetail[];
	/** Holds the container Dockhand itself runs in (see refuseOwnStack). */
	ownStack?: boolean;
	status: 'running' | 'stopped' | 'partial' | 'restarting' | 'created';
	sourceType?: StackSourceType;
	hasComposeFile?: boolean;
	/**
	 * Tags the stack's containers name in their `dockhand.tags` labels, each with
	 * the colour and icon it asks for. Derived from what is on the containers, so
	 * a stack started outside Dockhand carries them too. Compose keeps
	 * project-level labels off the containers, so a service label is the only one
	 * that reaches the daemon.
	 */
	labelTags?: LabelTagSpec[];
}

/**
 * Stack deployment options
 */
export interface DeployStackOptions {
	name: string;
	compose: string;
	envId?: number | null;
	sourceDir?: string; // Directory to copy all files from (for git stacks)
	forceRecreate?: boolean;
	build?: boolean; // Build images before starting (--build)
	noBuildCache?: boolean; // Disable build cache (--no-cache, requires --build)
	pullBase?: boolean; // Pull newer base images in a separate `build --pull` (requires build)
	pullPolicy?: string; // Pull policy: 'always' | 'missing' | 'never'
	composePath?: string; // Custom compose file path (for adopted/imported stacks)
	envPath?: string; // Custom env file path (for adopted/imported stacks)
	composeFileName?: string; // Compose filename to use (e.g., "docker-compose.yaml") for git stacks
	envFileName?: string; // Env filename relative to compose dir (e.g., ".env") for git stacks
	/** Git deletion sync (#966): files confirmed safe to delete from the stack dir */
	filesToDelete?: FileToDelete[];
	/** Set by both git deploys (deployGitStack and deployGitStackWithProgress), which send
	 * git_sync_success / git_sync_failed after the deploy: stack_deployed /
	 * stack_deploy_failed then goes only to the channels not subscribed to that git_sync
	 * event, so no channel gets both. */
	isGitDeploy?: boolean;
	/** Optional callback invoked per redacted output line as the compose command runs. */
	onLine?: (line: string) => void;
}

// =============================================================================
// ERRORS
// =============================================================================

/**
 * Error when compose file is missing for a managed stack
 */
export class ComposeFileNotFoundError extends Error {
	public readonly stackName: string;

	constructor(stackName: string) {
		super(
			`Compose file not found for stack "${stackName}". ` +
				`The stack may have been deleted or was created outside of Dockhand.`
		);
		this.name = 'ComposeFileNotFoundError';
		this.stackName = stackName;
	}
}

// =============================================================================
// INTERNAL STATE
// =============================================================================

// Cache stacks directory
let _defaultStacksDir: string | null = null;
let _localStacksDir: string | null = null;

// Per-stack locking mechanism to prevent race conditions during concurrent operations
const stackLocks = new Map<string, Promise<void>>();

// Track active TLS temp directories for cleanup on unexpected process exit
const activeTlsDirs = new Set<string>();

// Register cleanup handlers once at module load
if (typeof process !== 'undefined') {
	const cleanupTlsDirs = () => {
		for (const dir of activeTlsDirs) {
			try {
				rmSync(dir, { recursive: true, force: true });
			} catch { /* ignore */ }
		}
		activeTlsDirs.clear();
	};
	process.on('exit', cleanupTlsDirs);
	process.on('SIGINT', () => { cleanupTlsDirs(); process.exit(130); });
	process.on('SIGTERM', () => { cleanupTlsDirs(); process.exit(143); });
}

/**
 * Execute a function with exclusive lock on a stack.
 * Prevents race conditions when multiple operations target the same stack.
 */
async function withStackLock<T>(stackName: string, fn: () => Promise<T>): Promise<T> {
	const lockKey = stackName;

	// Wait for any existing lock to release
	while (stackLocks.has(lockKey)) {
		await stackLocks.get(lockKey);
	}

	// Create new lock
	let releaseLock: () => void;
	const lockPromise = new Promise<void>((resolve) => {
		releaseLock = resolve;
	});
	stackLocks.set(lockKey, lockPromise);

	try {
		return await fn();
	} finally {
		stackLocks.delete(lockKey);
		releaseLock!();
	}
}

// Timeout configuration for compose operations (configurable via COMPOSE_TIMEOUT env var in seconds)
const COMPOSE_TIMEOUT_MS = parseInt(process.env.COMPOSE_TIMEOUT || '900') * 1000; // Default 15 min
const COMPOSE_KILL_GRACE_MS = 5000; // 5 seconds grace period before SIGKILL

// collectProcess lives in ./process-output-core (imported above) -- pure,
// dependency-free, so it stays unit-testable without dragging in the DB
// module chain. Re-exported here so existing call sites (loginToRegistries,
// executeLocalCompose) are unaffected.
export { collectProcess };

/**
 * Stack-dir files for a LIFECYCLE op (start/stop/restart/down) on Hawser.
 *
 * Deploy ships the stack dir as stackFiles so the agent materializes the tree and runs
 * `-f <dir>/compose.yaml`; the lifecycle ops didn't, so the agent fell back to `-f -`
 * (stdin) and any include:/sibling file the compose references was ABSENT on the agent,
 * breaking down/stop (#1240). Give them the same map. Read only for a Hawser env:
 * local/socket/direct run from the stack dir on disk (executeLocalCompose has no stackFiles).
 * Best-effort: a missing/unreadable dir returns undefined -> exact prior behavior.
 */
async function lifecycleStackFiles(stackDir?: string, requireFiles = false, envId?: number | null): Promise<StackFilesPayload | undefined> {
	if (!stackDir || !existsSync(stackDir)) return undefined;
	try {
		if (!envId || !isHawserConnection(await getEnvironment(envId))) return undefined;
		// A Hawser recreate checks the heap-based send cap here, before its stop runs.
		const { files, modes, skipped } = await readDirFilesAsMap(stackDir, requireFiles ? hawserTransferLimit() : undefined);
		return Object.keys(files).length > 0 ? { files, modes, skipped } : undefined;
	} catch (e) {
		// stop/down/start operate on running containers and do not need the tree, so a
		// read error (or an oversize tree) degrades to the prior no-files path. A recreate
		// DOES rebuild from the tree, so there `requireFiles` lets the too-large error fail
		// the operation loudly instead of recreating from the compose file alone.
		if (requireFiles && e instanceof StackPayloadTooLargeError) throw e;
		return undefined;
	}
}

/** Spread a StackFilesPayload into the ComposeCommandOptions fields. */
function stackFileOpts(p: StackFilesPayload | undefined): { stackFiles?: Record<string, string>; stackFileModes?: Record<string, number>; stackFilesSkipped?: string[] } {
	return { stackFiles: p?.files, stackFileModes: p?.modes, stackFilesSkipped: p?.skipped };
}

// =============================================================================
// DEBUG UTILITIES
// =============================================================================

/**
 * Redact all env var values for safe logging. Only key names are preserved.
 */
function redactEnvVarsForLog(vars: Record<string, string>): Record<string, string> {
	const redacted: Record<string, string> = {};
	for (const key of Object.keys(vars)) {
		redacted[key] = '***';
	}
	return redacted;
}

// =============================================================================
// UTILITIES
// =============================================================================

function getDataDir(): string {
	return process.env.DATA_DIR || './data';
}

/** True when the Dockhand-managed flat local root env var is set (non-empty). */
export function isStacksDirEnvSet(): boolean {
	return !!process.env.STACKS_DIR?.trim();
}

/**
 * Hawser staging root: always $DATA_DIR/stacks (env-scoped leaves).
 * Creates the directory if missing.
 */
export function getDefaultStacksDir(): string {
	if (_defaultStacksDir) return _defaultStacksDir;
	_defaultStacksDir = resolve(join(getDataDir(), 'stacks'));
	if (!existsSync(_defaultStacksDir)) {
		mkdirSync(_defaultStacksDir, { recursive: true });
	}
	return _defaultStacksDir;
}

/**
 * Local managed stacks root: STACKS_DIR when set, otherwise the default staging root.
 * Does not mkdir when STACKS_DIR is set — startup validation requires an existing writable dir.
 */
export function getLocalStacksDir(): string {
	if (!isStacksDirEnvSet()) {
		return getDefaultStacksDir();
	}
	if (_localStacksDir) return _localStacksDir;
	_localStacksDir = resolve(process.env.STACKS_DIR!);
	return _localStacksDir;
}

/**
 * @deprecated Prefer getDefaultStacksDir() for Hawser staging or getLocalStacksDir() for local managed paths.
 */
export function getStacksDir(): string {
	return getDefaultStacksDir();
}

export function isHawserConnection(env: { connectionType?: string | null } | null | undefined): boolean {
	return env?.connectionType === 'hawser-standard' || env?.connectionType === 'hawser-edge';
}

export function isLocalConnection(env: { connectionType?: string | null } | null | undefined): boolean {
	if (!env) return true;
	const ct = env.connectionType;
	return ct === 'socket' || ct === 'direct' || !ct;
}

/** Flat STACKS_DIR/<stackName>/ layout applies to socket/direct (and no-env) when STACKS_DIR is set. */
export async function usesFlatLocalStacksDir(envId?: number | null): Promise<boolean> {
	if (!isStacksDirEnvSet()) return false;
	if (envId === undefined || envId === null) return true;
	const env = await getEnvironment(envId);
	return isLocalConnection(env);
}

/** Base path shown to the UI for stack file placement for the given environment. */
export async function getStacksBasePathForEnv(envId?: number | null): Promise<string> {
	if (await usesFlatLocalStacksDir(envId)) {
		return getLocalStacksDir();
	}
	return getDefaultStacksDir();
}

/** True when dirPath is under the Hawser staging root ($DATA_DIR/stacks). */
export function isManagedStagingDir(dirPath: string): boolean {
	const resolved = resolve(dirPath);
	const stagingRoot = resolve(getDefaultStacksDir());
	return resolved === stagingRoot || resolved.startsWith(stagingRoot + pathSep);
}

/** True when dirPath is under either managed root (staging or flat local STACKS_DIR). */
export function isManagedStackDir(dirPath: string): boolean {
	const resolved = resolve(dirPath);
	if (isManagedStagingDir(resolved)) return true;
	if (isStacksDirEnvSet()) {
		const localRoot = resolve(getLocalStacksDir());
		return resolved === localRoot || resolved.startsWith(localRoot + pathSep);
	}
	return false;
}

/**
 * Get stack directory path for a specific environment.
 * When STACKS_DIR is set for local envs: STACKS_DIR/<stackName>/ (flat).
 * Otherwise: $DATA_DIR/stacks/<envName>/<stackName>/ (or legacy flat).
 */
export async function getStackDir(stackName: string, envId?: number | null): Promise<string> {
	const flatLocal = await usesFlatLocalStacksDir(envId);
	const env = !flatLocal && envId ? await getEnvironment(envId) : undefined;
	return resolveStackDirForLayout(getDefaultStacksDir(), getLocalStacksDir(), stackName, env?.name, flatLocal);
}

/**
 * Resolve a path against the parent's realpath when the parent exists, so
 * symlinks resolve to their canonical location. We can't realpath the leaf
 * because the file may not exist yet (new stack).
 */
function resolveStackPath(input: string): string {
	const abs = resolve(input);
	const parent = dirname(abs);
	try {
		if (existsSync(parent)) {
			return join(realpathSync(parent), basename(abs));
		}
	} catch {
		// realpath may fail on permission errors; fall through to the plain resolve.
	}
	return abs;
}

export interface StackPathValidation {
	ok: boolean;
	error?: string;
	resolved?: string;
}

/**
 * Validate that a custom compose or env file path is writable by this code
 * path. A path is accepted when:
 *   - filename matches the stack-filename gate (.yml/.yaml/.env family)
 *   - normalized form contains no .. segments (parent directory resolved
 *     via realpath so a symlinked component can't smuggle traversal in)
 *   - it does not reach Dockhand's own secrets, /proc or a .ssh/.git path (isForbiddenStackPath)
 */
export async function validateStackPath(input: string): Promise<StackPathValidation> {
	if (!input || typeof input !== 'string') {
		return { ok: false, error: 'Path is required' };
	}

	const resolvedPath = resolveStackPath(input);

	// Normalized form must not contain a .. segment.
	const segments = pathNormalize(resolvedPath).split(pathSep);
	if (segments.includes('..')) {
		return { ok: false, error: 'Path traversal not allowed' };
	}

	const filename = basename(resolvedPath);
	if (!isAllowedStackFilename(filename)) {
		return {
			ok: false,
			error: `File "${filename}" is not an allowed stack filename (must end in .yml, .yaml, or .env)`
		};
	}

	if (isForbiddenStackPath(resolvedPath)) {
		return { ok: false, error: 'Path is not allowed' };
	}

	// Block system-critical roots (/etc, /root, /proc) so a crafted composePath/envPath
	// cannot write a cron unit or into a home dir. This is a WRITE-path guard: a stack
	// whose files live under /etc or /root can be adopted, read and deployed (those paths
	// use the narrower isForbiddenStackPath), but not saved, relocated or env-edited
	// through here - editing such a stack is unsupported, the cost of closing the write
	// vector.
	if (isProtectedPath(resolvedPath)) {
		return { ok: false, error: 'Path is not allowed' };
	}

	return { ok: true, resolved: resolvedPath };
}

/**
 * Find stack directory, checking paths in order:
 * 1. Database: Custom composePath in stackSources table (adopted/imported stacks)
 * 2. New path (envName): $DATA_DIR/stacks/<envName>/<stackName>/
 * 3. ID-based path (envId): $DATA_DIR/stacks/<envId>/<stackName>/
 * 4. Legacy path: $DATA_DIR/stacks/<stackName>/
 *
 * Automatically looks up environment name from database.
 * Always checks legacy path for backwards compatibility with pre-env stacks.
 */
export async function findStackDir(stackName: string, envId?: number | null): Promise<string | null> {
	// Defence in depth: this builds candidate paths with bare join(root, ..., name), so a
	// name that is not a plain stack name could escape the root the same way the routes'
	// own join would. The routes reject it before here, but guarding at this builder too
	// makes it, with getStackDir, a path builder no future caller can turn into a traversal.
	if (!isValidStackName(stackName)) {
		return null;
	}
	// 1. Check database for custom compose path first (adopted/imported stacks)
	const source = await getStackSource(stackName, envId);
	if (source?.composePath) {
		const customDir = dirname(source.composePath);
		if (existsSync(customDir)) {
			return customDir;
		}
	}

	const flatLocal = await usesFlatLocalStacksDir(envId);

	if (flatLocal) {
		const flatPath = join(getLocalStacksDir(), stackName);
		if (existsSync(flatPath)) {
			return flatPath;
		}
		// Safety net: pre-migration paths under $DATA_DIR/stacks
		const defaultStacksDir = getDefaultStacksDir();
		if (envId) {
			const env = await getEnvironment(envId);
			if (env) {
				const namePath = join(defaultStacksDir, env.name, stackName);
				if (existsSync(namePath)) {
					return namePath;
				}
			}
			const idPath = join(defaultStacksDir, String(envId), stackName);
			if (existsSync(idPath)) {
				return idPath;
			}
		}
		const legacyPath = join(defaultStacksDir, stackName);
		if (existsSync(legacyPath)) {
			return legacyPath;
		}
		return null;
	}

	const stacksDir = getDefaultStacksDir();

	// Look up environment name if we have an ID
	if (envId) {
		const env = await getEnvironment(envId);

		// 2. Check new path (with envName)
		if (env) {
			const namePath = join(stacksDir, env.name, stackName);
			if (existsSync(namePath)) {
				return namePath;
			}
		}

		// 3. Check ID-based path
		const idPath = join(stacksDir, String(envId), stackName);
		if (existsSync(idPath)) {
			return idPath;
		}
	}

	// 4. Always check legacy path (stacks created before env-scoping was added)
	const legacyPath = join(stacksDir, stackName);
	if (existsSync(legacyPath)) {
		return legacyPath;
	}

	return null;
}

/** Count the env vars GET /api/stacks/[name]/env would return for a stack, without
 *  reading values - just for the list badge. Mirrors that endpoint's build EXACTLY
 *  (same env param, same source lookup, git = all DB rows, internal = .env keys +
 *  DB secret rows) so the badge count equals what the env editor shows. Returns 0 on
 *  any error (a missing badge is harmless). */
export async function countStackEnvVars(stackName: string, envId?: number | null): Promise<number> {
	try {
		// Same three lookups GET /env does, with the same env param.
		const dbVars = await getStackEnvVars(stackName, envId, true);
		const src = await getStackSource(stackName, envId);

		if (src?.sourceType === 'git') {
			// Git stacks: ALL vars (overrides + secrets) come from the DB.
			return dbVars.length;
		}

		// Internal/adopted: non-secrets from the .env file + secrets from the DB.
		let count = dbVars.filter((v) => v.isSecret).length;

		let envFilePath: string | null = null;
		if (src?.envPath === '') envFilePath = null;
		else if (src?.envPath) envFilePath = src.envPath;
		else if (src?.composePath) envFilePath = join(dirname(src.composePath), '.env');
		else {
			const stackDir = await findStackDir(stackName, envId);
			if (stackDir) envFilePath = join(stackDir, '.env');
		}
		if (envFilePath && existsSync(envFilePath)) {
			try {
				// Same parse GET /env uses (key=value lines, skip blanks/comments). Inlined
				// to count keys without the verbose git-env parser's per-stack logging.
				const keys = new Set<string>();
				for (const line of readFileSync(envFilePath, 'utf-8').split('\n')) {
					const t = line.trim();
					if (!t || t.startsWith('#')) continue;
					const eq = t.indexOf('=');
					if (eq > 0) keys.add(t.slice(0, eq).trim());
				}
				count += keys.size;
			} catch {
				// ignore file read errors, mirror GET /env
			}
		}
		return count;
	} catch {
		return 0;
	}
}

/** Fall back to the default layout when STACKS_DIR cannot safely be used. */
export function validateStacksDirAtStartup(): void {
	const raw = process.env.STACKS_DIR?.trim();
	if (!raw) return;

	const resolved = resolve(raw);
	try {
		if (!statSync(resolved).isDirectory()) throw new Error('not a directory');
		accessSync(resolved, fsConstants.W_OK);
	} catch {
		console.warn(`[StacksDir] STACKS_DIR="${raw}" (resolved: ${resolved}) is missing, not a directory, or not writable; falling back to $DATA_DIR/stacks.`);
		delete process.env.STACKS_DIR;
		return;
	}

	console.log(`[StacksDir] Using STACKS_DIR=${resolved}`);
}

// =============================================================================
// COMPOSE FILE MANAGEMENT
// =============================================================================

/**
 * Result type for getStackComposeFile
 */
export interface GetComposeFileResult {
	success: boolean;
	content?: string;
	stackDir?: string;
	error?: string;
	needsFileLocation?: boolean;
	composePath?: string | null;
	envPath?: string | null;
	suggestedEnvPath?: string;
	/** Stack source type (internal/git/external), from the stack_sources lookup already done here */
	sourceType?: StackSourceType;
}

/**
 * Get compose file content for a stack.
 *
 * Unified logic for all stacks:
 * - If composePath is set in DB → use custom path
 * - If composePath is NULL → use default location (data/stacks/{env}/{name}/)
 * - If no source record and no files found → return needsFileLocation: true
 */
export async function getStackComposeFile(
	stackName: string,
	envId?: number | null,
	composeConfigPath?: string
): Promise<GetComposeFileResult> {
	let source = await getStackSource(stackName, envId);

	// Fallback: try lookup by compose file path from Docker labels
	if (!source && composeConfigPath) {
		source = await getStackSourceByComposePath(composeConfigPath, envId);
	}

	// Case 1: Stack not in database = untracked (discovered from Docker but not imported)
	// User must select the compose file location - don't guess from default location
	if (!source) {
		return {
			success: false,
			needsFileLocation: true,
			error: `Select the compose file location for stack "${stackName}"`
		};
	}

	// Case 2: Stack has custom composePath set - use it
	if (source.composePath) {
		// Checked on every read, so a path stored before the check existed is refused too.
		// isProtectedPath blocks a compose whose (symlink-resolved) target reaches /etc, /root
		// or /proc, matching the write path - so this endpoint cannot be turned into an
		// arbitrary host-file reader; isForbiddenStackPath covers Dockhand's own secrets.
		if (isForbiddenStackPath(source.composePath) || isProtectedPath(source.composePath)) {
			return { success: false, error: 'Compose path is not allowed', composePath: source.composePath, envPath: source.envPath };
		}
		try {
			if (!existsSync(source.composePath)) {
				return {
					success: false,
					error: `Compose file no longer accessible at ${source.composePath}. The file may have been moved or deleted.`,
					composePath: source.composePath,
					envPath: source.envPath
				};
			}

			const content = readFileSync(source.composePath, 'utf-8');
			const stackDir = dirname(source.composePath);

			// For custom paths, suggest .env next to compose if envPath not set
			let suggestedEnvPath: string | undefined;
			if (source.envPath === null) {
				suggestedEnvPath = source.composePath.replace(/\/[^/]+$/, '/.env');
			}

			return {
				success: true,
				content,
				stackDir,
				composePath: source.composePath,
				envPath: source.envPath,
				suggestedEnvPath,
				sourceType: source.sourceType
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Unknown error';
			return {
				success: false,
				error: `Failed to read compose file: ${message}`,
				composePath: source.composePath,
				envPath: source.envPath
			};
		}
	}

	// Case 3: Stack is in DB but no custom path - check default location
	// This is for stacks created in Dockhand using the default data directory
	const stackDir = await findStackDir(stackName, envId);

	if (stackDir) {
		// Check all common compose file names (prefer new style first)
		const composeFileNames = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

		for (const fileName of composeFileNames) {
			const actualComposePath = join(stackDir, fileName);
			// A compose file in the stack dir can be a committed symlink; refuse one whose
			// target reaches Dockhand's secrets or a system location rather than reading it.
			if (existsSync(actualComposePath) && !isForbiddenStackPath(actualComposePath) && !isProtectedPath(actualComposePath)) {
				// Check for .env file in the same directory
				const envFilePath = join(stackDir, '.env');
				const envExists = existsSync(envFilePath) && !isForbiddenStackPath(envFilePath) && !isProtectedPath(envFilePath);

				return {
					success: true,
					content: readFileSync(actualComposePath, 'utf-8'),
					stackDir,
					// Always return the actual resolved paths for display
					composePath: actualComposePath,
					envPath: envExists ? envFilePath : null,
					sourceType: source.sourceType
				};
			}
		}
	}

	// Case 4: Stack is in DB but compose file not found - need user to specify location
	return {
		success: false,
		needsFileLocation: true,
		error: `Select the compose file location for stack "${stackName}"`
	};
}

/** A symlink whose target, links followed, is a forbidden stack path. */
function linksIntoForbidden(p: string): boolean {
	try {
		return lstatSync(p).isSymbolicLink() && isForbiddenStackPath(p);
	} catch {
		return false;
	}
}

/**
 * Save or create a stack compose file without deploying.
 * @param name - Stack name
 * @param content - Compose file content
 * @param create - If true, creates a new stack (fails if exists). If false, updates existing (fails if not exists).
 * @param envId - Environment ID for path scoping
 */
export async function saveStackComposeFile(
	name: string,
	content: string,
	create = false,
	envId?: number | null,
	options?: {
		composePath?: string;  // Custom compose file path
		envPath?: string | null;  // Custom env path (null = default, '' = none)
		moveFromDir?: string;  // Old directory to move all files from when path changes
		oldComposePath?: string;  // Old compose file path for renaming
		oldEnvPath?: string;  // Old env file path for renaming
		secretProviderId?: number | null;  // secret provider binding (undefined = unchanged)
	}
): Promise<{ success: boolean; error?: string; composePath?: string }> {
	// Validate stack name - Docker Compose requires lowercase alphanumeric, hyphens, underscores
	// Must also start with a letter or number
	if (!isValidStackName(name)) {
		return {
			success: false,
			error: 'Stack name must be lowercase, start with a letter or number, and contain only letters, numbers, hyphens, and underscores'
		};
	}

	// Check if this stack has a custom compose path configured, or if one was provided
	const source = await getStackSource(name, envId);
	const composePath = options?.composePath || source?.composePath;

	// Validate every caller-supplied or stored path before any disk write.
	// See validateStackPath() docs.
	const pathsToCheck = [
		composePath,
		options?.envPath ?? source?.envPath,
		options?.oldComposePath,
		options?.oldEnvPath
	].filter((p): p is string => !!p);
	for (const path of pathsToCheck) {
		const v = await validateStackPath(path);
		if (!v.ok) return { success: false, error: v.error };
	}

	// The paths a save moves FROM must be this stack's own: its stored files or its current
	// directory. Anything else would let a save move another stack's (or any) files.
	if (options?.oldComposePath || options?.oldEnvPath || options?.moveFromDir) {
		const currentDir = source?.composePath ? dirname(source.composePath) : await findStackDir(name, envId);
		const own = (p: string, stored: string | null | undefined) =>
			(!!stored && resolve(p) === resolve(stored)) || (!!currentDir && dirname(resolve(p)) === resolve(currentDir));
		if (
			(options.oldComposePath && !own(options.oldComposePath, source?.composePath)) ||
			(options.oldEnvPath && !own(options.oldEnvPath, source?.envPath)) ||
			(options.moveFromDir && (!currentDir || resolve(options.moveFromDir) !== resolve(currentDir)))
		) {
			return { success: false, error: 'Path is not allowed' };
		}
	}

	// Handle compose file move/rename when path changes
	if (options?.oldComposePath && options?.composePath &&
		options.oldComposePath !== options.composePath &&
		existsSync(options.oldComposePath)) {
		const newDir = dirname(options.composePath);

		// Ensure target directory exists
		if (!existsSync(newDir)) {
			try {
				mkdirSync(newDir, { recursive: true });
			} catch (err: any) {
				console.warn(`[Stack] Failed to create directory ${newDir}: ${err.message}`);
			}
		}

		moveStackFilePathCrossDevice(options.oldComposePath, options.composePath, 'compose file');
	}

	// Handle env file move/rename when path changes
	if (options?.oldEnvPath && options?.envPath &&
		options.oldEnvPath !== options.envPath &&
		existsSync(options.oldEnvPath)) {
		const newDir = dirname(options.envPath);

		// Ensure target directory exists
		if (!existsSync(newDir)) {
			try {
				mkdirSync(newDir, { recursive: true });
			} catch (err: any) {
				console.warn(`[Stack] Failed to create directory ${newDir}: ${err.message}`);
			}
		}

		moveStackFilePathCrossDevice(options.oldEnvPath, options.envPath, 'env file');
	}

	// Move all files from old directory to new directory when path changes
	// Get the new directory from composePath
	const newDir = options?.composePath ? dirname(options.composePath) : null;

	// Every entry of moveFromDir is moved, so neither directory may hold a protected location.
	if (options?.moveFromDir && newDir && (holdsForbiddenStackPath(options.moveFromDir) || holdsForbiddenStackPath(newDir))) {
		return { success: false, error: 'Path is not allowed' };
	}
	if (options?.moveFromDir && newDir && options.moveFromDir !== newDir && existsSync(options.moveFromDir)) {
		try {
			// Ensure new directory exists
			if (!existsSync(newDir)) {
				mkdirSync(newDir, { recursive: true });
			}

			// Move all files from old directory to new directory
			const files = readdirSync(options.moveFromDir);
			for (const file of files) {
				const oldFilePath = join(options.moveFromDir, file);
				const newFilePath = join(newDir, file);

				try {
					// Use rename for atomic move (same filesystem) or copy+delete for cross-filesystem
					renameSync(oldFilePath, newFilePath);
					console.log(`[Stack] Moved file: ${oldFilePath} -> ${newFilePath}`);
				} catch (renameErr: any) {
					// If rename fails (e.g., cross-filesystem), try copy+delete
					if (renameErr.code === 'EXDEV') {
						// The copy follows a link at either end; the stack's own .git or .ssh is copied.
						if (linksIntoForbidden(oldFilePath) || linksIntoForbidden(newFilePath)) {
							console.warn(`[Stack] Skipped ${file}: path is not allowed`);
							continue;
						}
						const stat = statSync(oldFilePath);
						if (stat.isDirectory()) {
							// For directories, use recursive copy
							cpSync(oldFilePath, newFilePath, { recursive: true });
							rmSync(oldFilePath, { recursive: true, force: true });
						} else {
							// For files, read and write
							const data = readFileSync(oldFilePath);
							writeFileSync(newFilePath, data);
							unlinkSync(oldFilePath);
						}
						console.log(`[Stack] Copied file (cross-fs): ${oldFilePath} -> ${newFilePath}`);
					} else {
						throw renameErr;
					}
				}
			}

			// Remove old directory if it's now empty
			try {
				const remaining = readdirSync(options.moveFromDir);
				if (remaining.length === 0) {
					rmSync(options.moveFromDir, { recursive: true, force: true });
					console.log(`[Stack] Removed empty old directory: ${options.moveFromDir}`);
				}
			} catch {
				// Ignore errors when checking/removing old directory
			}
		} catch (err: any) {
			console.warn(`[Stack] Failed to move files from ${options.moveFromDir} to ${newDir}: ${err.message}`);
			// Continue with save even if move fails - new files will be written anyway
		}
	}

	// If a custom composePath, envPath, or 1Password binding is being set (new or update), save it to the database
	if (
		options?.composePath ||
		options?.envPath !== undefined ||
		options?.secretProviderId !== undefined
	) {
		await upsertStackSource({
			stackName: name,
			environmentId: envId ?? null,
			sourceType: 'internal',
			composePath: options?.composePath || source?.composePath || null,
			envPath: options?.envPath !== undefined ? options.envPath : (source?.envPath ?? null),
			secretProviderId:
				options?.secretProviderId !== undefined
					? options.secretProviderId
					: (source?.secretProviderId ?? null),
		});
	}

	if (composePath) {
		// Write directly to the custom compose file path
		// Ensure parent directory exists for custom paths
		const parentDir = dirname(composePath);
		if (!existsSync(parentDir)) {
			try {
				mkdirSync(parentDir, { recursive: true });
			} catch (err: any) {
				return { success: false, error: `Failed to create directory for compose file: ${err.message}` };
			}
		}
		try {
			writeFileSync(composePath, content);
			return { success: true };
		} catch (err: any) {
			return { success: false, error: `Failed to save compose file: ${err.message}` };
		}
	}

	// For creates, use new path; for updates, find existing path first
	let stackDir: string;
	if (create) {
		if (await usesFlatLocalStacksDir(envId)) {
			const collisionError = await checkFlatLocalStackNameCollision(name, envId);
			if (collisionError) {
				return { success: false, error: collisionError };
			}
		}
		stackDir = await getStackDir(name, envId);
	} else {
		const existingDir = await findStackDir(name, envId);
		if (!existingDir) {
			return { success: false, error: `Stack "${name}" not found` };
		}
		stackDir = existingDir;
	}

	const composeFile = join(stackDir, 'compose.yaml');
	const exists = existsSync(stackDir);

	if (create) {
		// Creating new stack - if directory exists, it's orphaned (clean it up)
		if (exists) {
			try {
				console.log(`Cleaning up orphaned stack directory: ${stackDir}`);
				rmSync(stackDir, { recursive: true, force: true });
			} catch (err: any) {
				return { success: false, error: `Stack directory exists and cleanup failed: ${err.message}` };
			}
		}
		try {
			mkdirSync(stackDir, { recursive: true });
		} catch (err: any) {
			return { success: false, error: `Failed to create stack directory: ${err.message}` };
		}
	}

	try {
		writeFileSync(composeFile, content);
		// Return the path actually written so the caller can persist it even when it
		// supplied no explicit composePath (else the stored path is null while the file
		// exists at the default location - #1515).
		return { success: true, composePath: composeFile };
	} catch (err: any) {
		return { success: false, error: `Failed to ${create ? 'create' : 'save'} compose file: ${err.message}` };
	}
}

async function checkFlatLocalStackNameCollision(stackName: string, envId?: number | null): Promise<string | null> {
	const allSources = await getStackSources();
	const conflict = findStackNameCollision(allSources, stackName, envId);
	if (conflict) {
		const conflictEnv = conflict.environmentId ? await getEnvironment(conflict.environmentId) : undefined;
		return `Stack name "${stackName}" is already used by environment "${conflictEnv?.name ?? conflict.environmentId}". With STACKS_DIR set, local stack names must be unique across environments.`;
	}
	const flatDir = join(getLocalStacksDir(), stackName);
	if (existsSync(flatDir)) {
		const existing = await getStackSource(stackName, envId);
		if (!existing) {
			return `Stack directory "${flatDir}" already exists. With STACKS_DIR set, local stack names must be unique across environments.`;
		}
	}
	return null;
}

// =============================================================================
// REGISTRY AUTHENTICATION
// =============================================================================

/**
 * Login to all configured Docker registries before running compose commands.
 * This ensures that `docker compose up` can pull images from private registries.
 */
// TLS material for a registry login against an HTTPS Docker daemon. `certDir` is the
// temp dir compose already wrote ca/cert/key.pem into, reused so certs aren't written
// twice; `skipVerify` mirrors the compose spawn's DOCKER_TLS_VERIFY.
interface LoginTlsOptions {
	certDir: string;
	skipVerify?: boolean;
}

async function loginToRegistries(dockerHost?: string, logPrefix = '[Stack]', apiVersion?: string, tls?: LoginTlsOptions): Promise<void> {
	const { getRegistries } = await import('./db.js');
	const registries = await getRegistries();

	if (registries.length === 0) {
		return;
	}

	const spawnEnv: Record<string, string> = { ...(process.env as Record<string, string>) };
	if (dockerHost) {
		spawnEnv.DOCKER_HOST = dockerHost;
	}
	// Pass through explicit DOCKER_API_VERSION if provided by caller
	if (apiVersion) {
		spawnEnv.DOCKER_API_VERSION = apiVersion;
	}
	// Speak TLS to an HTTPS daemon (mTLS proxy on :2376), same material compose uses -
	// otherwise `docker login` talks plaintext HTTP and the terminator rejects it (#1557).
	if (tls) {
		Object.assign(spawnEnv, dockerTlsEnv(tls.certDir, tls.skipVerify));
	}

	for (const reg of registries) {
		if (!reg.username || !reg.password) {
			continue; // Skip registries without credentials
		}

		try {
			// Extract registry host from URL (parseRegistryUrl handles bare hostnames like 'ghcr.io')
			const { parseRegistryUrl } = await import('./docker.js');
			const { host } = parseRegistryUrl(reg.url);
			const registryHost = host;

			console.log(`${logPrefix} Logging into registry: ${registryHost}`);

			const proc = nodeSpawn(
				'docker', ['login', '-u', reg.username, '--password-stdin', registryHost],
				{
					env: spawnEnv,
					stdio: ['pipe', 'pipe', 'pipe']
				}
			);

			// Write password to stdin
			proc.stdin!.write(reg.password);
			proc.stdin!.end();

			const { exitCode, stderr } = await collectProcess(proc);

			if (exitCode === 0) {
				console.log(`${logPrefix} Successfully logged into ${registryHost}`);
			} else {
				console.error(`${logPrefix} Failed to login to ${registryHost}: ${stderr}`);
			}
		} catch (e) {
			const errorMsg = e instanceof Error ? e.message : String(e);
			console.error(`${logPrefix} Error logging into registry ${reg.name}:`, errorMsg);
		}
	}
}

// =============================================================================
// COMPOSE COMMAND EXECUTION
// =============================================================================

interface ComposeCommandOptions {
	stackName: string;
	envId?: number | null;
	forceRecreate?: boolean;
	build?: boolean; // Build images before starting (--build)
	noBuildCache?: boolean; // Disable build cache (--no-cache, requires --build)
	pullBase?: boolean; // Pull newer base images in a separate `build --pull` (requires build)
	noBuild?: boolean; // up only: --no-build, after the separate build step built the images
	pullPolicy?: string; // Pull policy: 'always' | 'missing' | 'never'
	removeVolumes?: boolean;
	stackFiles?: Record<string, string>; // All files to send to Hawser
	stackFileModes?: Record<string, number>; // Sparse exec-bit modes for stackFiles (old agents ignore it)
	/** Files NOT sent to the agent (too large or a symlink), each with a reason, surfaced in the deploy log. */
	stackFilesSkipped?: string[];
	/** Working directory for compose execution (for imported stacks) */
	workingDir?: string;
	/** Full path to the compose file (for imported stacks, to avoid writing to internal dir) */
	composePath?: string;
	/** Full path to the env file (for --env-file flag, supports custom names) */
	envPath?: string;
	/** When true, write non-secret envVars to .env.dockhand override file (git stacks only) */
	useOverrideFile?: boolean;
	/** Target specific service only (with --no-deps) for single-service updates */
	serviceName?: string;
	/** Compose filename for Hawser (e.g., "docker-compose.prod.yml") - extracted from composePath */
	composeFileName?: string;
	/** Git deletion sync (#966): files to delete on the Hawser agent's stack dir */
	filesToDelete?: FileToDelete[];
	/** On down: ask the Hawser agent to remove the stack directory entirely (#1162, stack deletion only) */
	removeFiles?: boolean;
	/** Direct env staging: stack-dir-relative bind sources to leave as they are on the host
	 *  (an in-place restore has just written them there from the snapshot). */
	keepOnHost?: string[];
}

/**
 * Find a Docker Compose override file alongside the main compose file.
 * Docker Compose auto-discovers these when no -f flag is used, but when -f is required
 * we need to explicitly include the override file.
 */
function findComposeOverrideFile(stackDir: string, composeFileName: string): string | null {
	const overrideMap: Record<string, string[]> = {
		'compose.yaml': ['compose.override.yaml', 'compose.override.yml'],
		'compose.yml': ['compose.override.yaml', 'compose.override.yml'],
		'docker-compose.yaml': ['docker-compose.override.yaml', 'docker-compose.override.yml'],
		'docker-compose.yml': ['docker-compose.override.yaml', 'docker-compose.override.yml'],
	};
	const candidates = overrideMap[composeFileName] || [];
	for (const name of candidates) {
		const fullPath = join(stackDir, name);
		if (existsSync(fullPath)) return fullPath;
	}
	return null;
}

/**
 * Execute a docker compose command locally via child_process.spawn.
 *
 * Heads up on paths: `stackDir` is the cpSync target / fallback working
 * directory, but it's not always where the compose file lives — git stacks
 * with a contextDir can put the compose file in a subdirectory. Anything
 * compose-adjacent (spawn cwd, .env discovery, compose.override.yaml
 * lookup, .env.dockhand write, volume-path rewriter) anchors on
 * `composeFileDir = dirname(composeFile)`. The two are equal for the
 * common case and the change is transparent; only the subdir case is
 * affected. If you add anything new that touches a compose-adjacent file,
 * use `composeFileDir`, not `stackDir`.
 *
 * @param tlsConfig - TLS configuration for remote Docker connections (certs written to temp files)
 * @param envVars - Non-secret environment variables (from .env file, passed for backward compat)
 * @param secretVars - Secret environment variables (injected via shell env, NEVER written to disk)
 * @param workingDir - Optional working directory for compose execution (for imported stacks)
 * @param customComposePath - Optional path to existing compose file (for imported stacks, skips writing)
 * @param onLine - Optional callback invoked per output line, redacted against envVars/secretVars
 *   (NOT spawnEnv — that also carries PATH/HOME/DOCKER_CONFIG and would over-redact)
 */
async function executeLocalCompose(
	operation: 'up' | 'down' | 'stop' | 'start' | 'restart' | 'pull' | 'build',
	stackName: string,
	composeContent: string,
	dockerHost?: string,
	tlsConfig?: TlsConfig,
	envVars?: Record<string, string>,
	secretVars?: Record<string, string>,
	forceRecreate?: boolean,
	removeVolumes?: boolean,
	envId?: number | null,
	workingDir?: string,
	customComposePath?: string,
	customEnvPath?: string,
	useOverrideFile?: boolean,
	serviceName?: string,
	build?: boolean,
	noBuildCache?: boolean,
	pullPolicy?: string,
	pullBase?: boolean,
	noBuild?: boolean,
	// direct-remote only: when the stack folder was staged to <remoteStackHostDir> on the target
	// host, rewrite the compose's same-dir relative binds (`./x`) to <remoteStackHostDir>/x so the
	// remote daemon binds the staged files. undefined = no staging, compose unchanged.
	remoteStackHostDir?: string,
	onLine?: (line: string) => void
): Promise<StackOperationResult> {
	const logPrefix = `[Stack:${stackName}]`;

	// Determine working directory and compose file path
	// For imported stacks (custom paths), use the provided workingDir and composePath
	// For internal stacks, use the default data directory
	let stackDir: string;
	let composeFile: string;

	if (customComposePath && workingDir) {
		// Custom compose path provided - use the provided working directory and compose file
		// This applies to:
		// - Imported/adopted stacks: files exist at original location, no copying needed
		// - Git stacks: files were already copied to workingDir by deployStack(), use them in-place
		// In both cases, we don't write the compose file - it already exists
		stackDir = workingDir;
		composeFile = customComposePath;
	} else {
		// Internal stack: use default data directory
		stackDir = operation === 'up'
			? await getStackDir(stackName, envId)
			: (await findStackDir(stackName, envId) || await getStackDir(stackName, envId));
		mkdirSync(stackDir, { recursive: true });
		composeFile = join(stackDir, 'compose.yaml');
		writeFileSync(composeFile, composeContent);
	}

	// Anchor for everything compose-adjacent: the directory the compose file
	// itself lives in. Equal to stackDir for the common case (compose at
	// stack root), but different when a git stack puts the compose file in
	// a subdirectory of the context dir. Bugs #1136 and #1139 both stemmed
	// from anchoring on stackDir instead of this.
	const composeFileDir = dirname(composeFile);

	// Rewrite relative volume paths for host path translation (in memory only, not saved to disk)
	// This is needed when Dockhand runs inside Docker - the Docker daemon on the host
	// can't see container paths like /app/data/..., so we translate them to host paths
	// Only do this for local Docker (no dockerHost) - for remote Docker the paths wouldn't make sense
	// Resolve relative paths against the COMPOSE FILE'S directory, not stackDir, so
	// subdir compose files with ./ and ../ binds resolve correctly (#1139).
	let finalComposeContent = composeContent;
	if (!dockerHost && getHostDataDir()) {
		const rewriteResult = rewriteComposeVolumePaths(composeContent, composeFileDir);
		if (rewriteResult.modified) {
			finalComposeContent = rewriteResult.content;
			console.log(`${logPrefix} [HostPath] Translating relative volume paths for Docker host:`);
			for (const change of rewriteResult.changes) {
				console.log(`${logPrefix} [HostPath]${change}`);
			}
			console.debug(`${logPrefix} [HostPath] Translated compose content:\n${finalComposeContent}`);
		}
	}

	// direct-remote: the stack folder was copied to <remoteStackHostDir> on the target host, so
	// rewrite same-dir relative binds (`./x`) to <remoteStackHostDir>/x. This resolves them on the
	// remote daemon without --project-directory (which would break `include:`). include stays local.
	if (remoteStackHostDir) {
		const { rewriteBindsToHostDir } = await import('./remote-staging-plan');
		const rw = rewriteBindsToHostDir(finalComposeContent, remoteStackHostDir);
		if (rw.modified) {
			finalComposeContent = rw.content;
			console.log(`${logPrefix} direct env: rewrote ${rw.changes.length} relative bind(s) to the staged host dir:`);
			for (const change of rw.changes) console.log(`${logPrefix}${change}`);
		}
	}

	// Build spawn environment with ONLY essential system variables.
	// CRITICAL: Do NOT spread process.env! Docker Compose shell env has higher
	// priority than --env-file, so Dockhand's vars would override user's .env values.
	const spawnEnv: Record<string, string> = {
		PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
		HOME: process.env.HOME || '/root',
	};

	// Docker connection config. Pass the daemon via the `docker -H` CLI FLAG (built
	// into `args` below), NOT via DOCKER_HOST in the shell env: shell env leaks into
	// services that pass through or interpolate DOCKER_HOST (e.g. a socket-proxy
	// sidecar), overriding the value the stack set for itself (#1393). `-H` connects
	// compose to the right daemon without polluting the compose interpolation env.
	const composeDockerHost = resolveComposeDockerHost(dockerHost, process.env.DOCKER_HOST);

	// Honor explicit DOCKER_API_VERSION override from environment (user-controlled).
	// Otherwise let compose negotiate natively — 5.0.2 handles old daemons correctly.
	if (process.env.DOCKER_API_VERSION) {
		spawnEnv.DOCKER_API_VERSION = process.env.DOCKER_API_VERSION;
	}

	// DOCKER_CONFIG points the Docker CLI at its config dir (where `docker login` writes
	// credentials). loginToRegistries() runs with the full process env and writes to
	// $DOCKER_CONFIG/config.json; without passing it through here, compose would read from
	// $HOME/.docker instead and every private-image pull falls back to anonymous -> 401
	// (#1376). It's a CLI-config var, not a Compose interpolation var, so it can't collide
	// with user .env values - safe to allow-list next to the other DOCKER_* vars.
	if (process.env.DOCKER_CONFIG) {
		spawnEnv.DOCKER_CONFIG = process.env.DOCKER_CONFIG;
	}

	// Check if .env file exists on disk (for legacy support decision)
	const defaultEnvPath = join(composeFileDir, '.env');
	const hasEnvFile = existsSync(defaultEnvPath) || (customEnvPath && existsSync(customEnvPath));

	// One-line audit of all path notions used below. Next time something is
	// off (compose can't find a file, volume bind points at the wrong
	// place, env vars don't reach the container), grep for "[PathAudit]"
	// in the log — the mismatch is usually obvious. The "subdir=yes" flag
	// is the canary for the case where stackDir and composeFileDir diverge.
	console.log(
		`${logPrefix} [PathAudit] ` +
		`stackDir=${stackDir} ` +
		`composeFile=${composeFile} ` +
		`composeFileDir=${composeFileDir} ` +
		`subdir=${composeFileDir !== stackDir ? 'yes' : 'no'} ` +
		`defaultEnvPath=${defaultEnvPath} (exists=${existsSync(defaultEnvPath)}) ` +
		`customEnvPath=${customEnvPath ?? '(none)'}` +
		(customEnvPath ? ` (exists=${existsSync(customEnvPath)})` : '')
	);

	// LEGACY SUPPORT: Only inject envVars via shell if NO .env file exists
	// This is for stacks created with older Dockhand versions that stored env vars
	// in DB but didn't write .env files to disk.
	// For modern stacks with .env files, Docker Compose reads them via --env-file.
	if (!hasEnvFile && envVars) {
		Object.assign(spawnEnv, stripReservedEnvKeys(envVars));
	}

	// SECRET vars: always injected via shell env (NEVER written to .env files).
	// Reserved keys (PATH, LD_*, DOCKER_*, ...) are stripped so a stack cannot steer
	// which binary this deploy subprocess runs.
	if (secretVars) {
		Object.assign(spawnEnv, stripReservedEnvKeys(secretVars));
	}

	// Handle TLS certificates for remote Docker connections
	// Docker CLI requires file paths, so we write certs to a temp directory
	let tlsCertDir: string | undefined;

	if (tlsConfig && (tlsConfig.ca || tlsConfig.cert)) {
		// Create temp directory for TLS certs in DATA_DIR (guaranteed writable in Docker)
		// Use resolve() to get absolute path - docker compose runs from a different working dir
		const dataDir = resolve(process.env.DATA_DIR || './data');
		tlsCertDir = join(dataDir, 'tmp', `tls-${stackName}-${Date.now()}`);
		mkdirSync(tlsCertDir, { recursive: true });

		// Track for cleanup on unexpected process exit
		activeTlsDirs.add(tlsCertDir);

		// Write certs to files (docker-compose expects specific filenames)
		if (tlsConfig.ca) {
			const cleanedCa = cleanPem(tlsConfig.ca);
			if (cleanedCa) writeFileSync(join(tlsCertDir, 'ca.pem'), cleanedCa);
		}
		if (tlsConfig.cert) {
			const cleanedCert = cleanPem(tlsConfig.cert);
			if (cleanedCert) writeFileSync(join(tlsCertDir, 'cert.pem'), cleanedCert);
		}
		if (tlsConfig.key) {
			const cleanedKey = cleanPem(tlsConfig.key);
			if (cleanedKey) writeFileSync(join(tlsCertDir, 'key.pem'), cleanedKey);
		}

		// Set Docker TLS environment variables (shared with the registry-login spawn, #1557)
		Object.assign(spawnEnv, dockerTlsEnv(tlsCertDir, tlsConfig.skipVerify));

		console.log(`${logPrefix} TLS enabled: DOCKER_CERT_PATH=${tlsCertDir}, DOCKER_TLS_VERIFY=${spawnEnv.DOCKER_TLS_VERIFY}`);
	}

	// Build command based on operation
	// If we have modified compose content (host path translation), use stdin instead of file
	const useStdin = finalComposeContent !== composeContent;
	// `-H` is a GLOBAL docker flag, so it goes before `compose`. This connects to the
	// daemon without putting DOCKER_HOST in the shell env (#1393 - see above).
	const args = buildComposeBaseArgs(stackName, composeDockerHost);

	// Temp file for path-translated override content (cleaned up in finally block)
	let tempOverridePath: string | undefined;

	if (useStdin) {
		// Host path translation: must pipe modified content via stdin
		args.push('-f', '-');
		// Also include override file if it exists (needs path translation too)
		const overrideFile = findComposeOverrideFile(composeFileDir, basename(composeFile));
		if (overrideFile) {
			let overrideContent = readFileSync(overrideFile, 'utf-8');
			if (getHostDataDir()) {
				const rewrite = rewriteComposeVolumePaths(overrideContent, composeFileDir);
				if (rewrite.modified) overrideContent = rewrite.content;
			}
			tempOverridePath = join(composeFileDir, '.compose.override.translated.yaml');
			writeFileSync(tempOverridePath, overrideContent);
			args.push('-f', tempOverridePath);
			console.log(`${logPrefix} Including override file (path-translated): ${basename(overrideFile)}`);
		}
	} else if (customComposePath) {
		// Custom path (imported/adopted stacks): must use -f to point to non-standard location
		args.push('-f', composeFile);
		const overrideFile = findComposeOverrideFile(composeFileDir, basename(composeFile));
		if (overrideFile) {
			args.push('-f', overrideFile);
			console.log(`${logPrefix} Including override file: ${basename(overrideFile)}`);
		}
	}
	// else: internal stack without path translation - no -f needed.
	// Docker Compose auto-discovers compose.yaml + compose.override.yaml from cwd.

	// Always auto-detect .env in compose directory (defaultEnvPath already defined above)
	if (existsSync(defaultEnvPath)) {
		args.push('--env-file', defaultEnvPath);
	}

	// Add custom env file if configured and different from auto-detected .env
	if (customEnvPath && resolve(customEnvPath) !== resolve(defaultEnvPath) && existsSync(customEnvPath)) {
		args.push('--env-file', customEnvPath);
	}

	// For git stacks: write non-secret overrides to .env.dockhand.
	// Docker Compose applies env files in order, so later files override earlier ones.
	// This lets the repo's .env provide defaults while our overrides take precedence.
	// Secrets are still injected via shell env only (never written to disk).
	// Always write the file (header-only when empty) so a removed override is cleared on
	// disk and a compose referencing env_file: .env.dockhand still resolves. Attach the
	// CLI --env-file only when overrides exist: any --env-file suppresses Compose's
	// auto-discovery of the adjacent default .env, so a zero-var stack must not pass one
	// or it blanks a subdir compose's own .env interpolation. Internal/adopted stacks
	// already have their non-secrets in the .env file written by the UI.
	const overridePlan = planDockhandOverrideFile(!!useOverrideFile, envVars);
	if (overridePlan.shouldWrite) {
		const overrideEnvPath = join(composeFileDir, '.env.dockhand');
		writeFileSync(overrideEnvPath, overridePlan.content);
		if (overridePlan.attachCliArg) {
			args.push('--env-file', overrideEnvPath);
		}
	}

	if (useStdin) {
		console.log(`${logPrefix} [HostPath] Using stdin for compose content (paths translated)`);
	}

	args.push(...buildComposeOperationArgs(operation, { forceRecreate, removeVolumes, build, noBuildCache, pullBase, noBuild, pullPolicy, serviceName }));

	const commandStr = args.join(' ');

	console.log(`${logPrefix} ----------------------------------------`);
	console.log(`${logPrefix} EXECUTE LOCAL COMPOSE`);
	console.log(`${logPrefix} ----------------------------------------`);
	console.log(`${logPrefix} Operation:`, operation);
	console.log(`${logPrefix} Command:`, commandStr);
	console.log(`${logPrefix} Working directory:`, stackDir);
	console.log(`${logPrefix} Compose file:`, composeFile);
	console.log(`${logPrefix} DOCKER_HOST:`, dockerHost || '(local socket)');
	console.log(`${logPrefix} DOCKER_API_VERSION:`, spawnEnv.DOCKER_API_VERSION || '(not set - native negotiation)');
	console.log(`${logPrefix} Force recreate:`, forceRecreate ?? false);
	console.log(`${logPrefix} Remove volumes:`, removeVolumes ?? false);
	console.log(`${logPrefix} Service name:`, serviceName ?? '(all services)');
	console.log(`${logPrefix} Env vars count:`, envVars ? Object.keys(envVars).length : 0);
	if (envVars && Object.keys(envVars).length > 0) {
		console.log(`${logPrefix} Env vars being injected (masked):`, JSON.stringify(redactEnvVarsForLog(envVars), null, 2));
	}

	// Login to registries before pulling images (a build pulls its base images)
	if (operation === 'up' || operation === 'pull' || operation === 'build') {
		await loginToRegistries(dockerHost, logPrefix, spawnEnv.DOCKER_API_VERSION,
			tlsCertDir ? { certDir: tlsCertDir, skipVerify: tlsConfig?.skipVerify } : undefined);
	}

	try {
		console.log(`${logPrefix} Spawning docker compose process from ${composeFileDir}: ${args.join(' ')}`);
		const proc = nodeSpawn(args[0], args.slice(1), {
			cwd: composeFileDir,
			env: spawnEnv,
			stdio: [useStdin ? 'pipe' : 'inherit', 'pipe', 'pipe']
		});

		// If using stdin (host path translation), write the modified compose content
		if (useStdin && proc.stdin) {
			proc.stdin.write(finalComposeContent);
			proc.stdin.end();
		}

		// Set up timeout with SIGTERM -> SIGKILL escalation
		let timedOut = false;
		const timeoutId = setTimeout(() => {
			timedOut = true;
			console.log(`${logPrefix} TIMEOUT: Process exceeded ${COMPOSE_TIMEOUT_MS / 1000} seconds, sending SIGTERM`);
			proc.kill('SIGTERM');
			// Give process grace period to terminate cleanly before SIGKILL
			setTimeout(() => {
				try {
					proc.kill('SIGKILL');
					console.log(`${logPrefix} TIMEOUT: Sent SIGKILL after grace period`);
				} catch {
					// Process may already be dead
				}
			}, COMPOSE_KILL_GRACE_MS);
		}, COMPOSE_TIMEOUT_MS);

		try {
			// Do NOT use spawnEnv! It also carries PATH, HOME, DOCKER_CONFIG, DOCKER_API_VERSION.
			// HOME typically falls back to "/root" -- 5 characters, below MIN_REPLACEABLE_LENGTH.
			// Under our own rule, that would withhold EVERY line containing "/root".
			const secrets = [...Object.values(envVars ?? {}), ...Object.values(secretVars ?? {})]
				.filter((v): v is string => typeof v === 'string');
			const { exitCode: code, stdout, stderr } = await collectProcess(
				proc,
				onLine ? makeLineForwarder(onLine, secrets) : undefined
			);

			console.log(`${logPrefix} ----------------------------------------`);
			console.log(`${logPrefix} COMPOSE PROCESS COMPLETE`);
			console.log(`${logPrefix} ----------------------------------------`);
			console.log(`${logPrefix} Exit code:`, code);
			console.log(`${logPrefix} Timed out:`, timedOut);
			if (stdout) {
				console.log(`${logPrefix} STDOUT:`);
				console.log(redactSecretVars(stdout, secretVars));
			}
			if (stderr) {
				console.log(`${logPrefix} STDERR:`);
				console.log(redactSecretVars(stderr, secretVars));
			}

			if (timedOut) {
				return {
					success: false,
					output: redactSecretVars(stdout, secretVars),
					error: `docker compose ${operation} timed out after ${COMPOSE_TIMEOUT_MS / 1000} seconds. If a service has a long stop_grace_period, raise the COMPOSE_TIMEOUT env var (seconds) above it.`,
					command: commandStr
				};
			}

			if (code === 0) {
				return {
					success: true,
					output: redactSecretVars(stdout || stderr, secretVars) || `Stack "${stackName}" ${operation} completed successfully`,
					command: commandStr,
					exitCode: code
				};
			} else {
				// stderr can echo an interpolated secret value (e.g. a failing
				// command containing ${DB_PASSWORD}); redact before it can reach a
				// notification channel, the DB errorMessage, or the client.
				return {
					success: false,
					output: redactSecretVars(stdout, secretVars),
					error: redactSecretVars(stderr, secretVars) || `docker compose ${operation} exited with code ${code}`,
					command: commandStr,
					exitCode: code
				};
			}
		} finally {
			clearTimeout(timeoutId);
		}
	} catch (err: any) {
		console.log(`${logPrefix} EXCEPTION in executeLocalCompose:`, redactSecretVars(err.message, secretVars));
		return {
			success: false,
			output: '',
			error: redactSecretVars(`Failed to run docker compose ${operation}: ${err.message}`, secretVars),
			command: commandStr
		};
	} finally {
		// Cleanup temp override file from host path translation
		if (tempOverridePath) {
			try {
				unlinkSync(tempOverridePath);
			} catch {
				// Ignore cleanup errors
			}
		}

		// Cleanup TLS temp directory (always runs, even on exception)
		if (tlsCertDir) {
			activeTlsDirs.delete(tlsCertDir);
			try {
				rmSync(tlsCertDir, { recursive: true, force: true });
				console.log(`${logPrefix} Cleaned up TLS temp directory: ${tlsCertDir}`);
			} catch {
				// Ignore cleanup errors
			}
		}
	}
}

/**
 * Execute a docker compose command via Hawser agent.
 *
 * @param envVars - Non-secret environment variables (from .env file)
 * @param secretVars - Secret environment variables (injected via shell env on Hawser, NEVER in .env)
 * @param onLine - Called per redacted output line while the command runs. Hawser's
 *   `/_hawser/compose` call is a single request/response, but an agent that understands
 *   `streamOutput` sends its output alongside it as 'stream' messages, which the Edge
 *   connection routes back here by requestId. An older agent sends none; for it the
 *   response's `output` block is surfaced as one line instead. Never both -- see
 *   makeRedactedLineSink.
 */
async function executeComposeViaHawser(
	operation: 'up' | 'down' | 'stop' | 'start' | 'restart' | 'pull' | 'build',
	stackName: string,
	composeContent: string,
	envId: number,
	envVars?: Record<string, string>,
	secretVars?: Record<string, string>,
	forceRecreate?: boolean,
	removeVolumes?: boolean,
	stackFiles?: Record<string, string>,
	stackFileModes?: Record<string, number>,
	serviceName?: string,
	composeFileName?: string,
	build?: boolean,
	noBuildCache?: boolean,
	pullPolicy?: string,
	pullBase?: boolean,
	filesToDelete?: FileToDelete[],
	removeFiles?: boolean,
	onLine?: (line: string) => void,
	stackFilesSkipped?: string[]
): Promise<StackOperationResult> {
	const logPrefix = `[Stack:${stackName}]`;
	// Import dockerFetch dynamically to avoid circular dependency
	const { dockerFetch } = await import('./docker.js');

	const fit = fitStackFilesForHawser(stackFiles, operation, hawserTransferLimit());
	if (fit.error) {
		console.error(`${logPrefix} ${fit.error}`);
		return { success: false, output: '', error: fit.error };
	}
	if (stackFiles && !fit.files) {
		console.log(`${logPrefix} Stack files exceed the transfer limit; running ${operation} without them`);
		stackFileModes = undefined;
	}
	stackFiles = fit.files;

	// Merge envVars and secretVars for passing to Hawser
	// Hawser will inject ALL these as shell environment variables (secrets are NOT written to .env)
	const allEnvVars = { ...stripReservedEnvKeys(envVars), ...stripReservedEnvKeys(secretVars) };
	const secretCount = secretVars ? Object.keys(secretVars).length : 0;
	// Unlike spawnEnv on the local path, allEnvVars is genuinely just the stack's own
	// variables -- no PATH/HOME/DOCKER_CONFIG that would withhold half the output.
	const secrets = Object.values(allEnvVars).filter((v): v is string => typeof v === 'string');
	const lines = makeRedactedLineSink(onLine, secrets);

	// Surface files that were NOT sent to the agent (too large for the transfer, or a
	// symlink) in the deploy output. Without this they are dropped silently and the deploy
	// reads as successful while the built image is missing them.
	reportSkippedStackFiles(stackFilesSkipped, lines.forward);

	console.log(`${logPrefix} ----------------------------------------`);
	console.log(`${logPrefix} EXECUTE COMPOSE VIA HAWSER`);
	console.log(`${logPrefix} ----------------------------------------`);
	console.log(`${logPrefix} Operation:`, operation);
	console.log(`${logPrefix} Environment ID:`, envId);
	console.log(`${logPrefix} Force recreate:`, forceRecreate ?? false);
	console.log(`${logPrefix} Remove volumes:`, removeVolumes ?? false);
	console.log(`${logPrefix} Service name:`, serviceName ?? '(all services)');
	console.log(`${logPrefix} Build flags: build=${!!build}, noBuildCache=${!!noBuildCache}, pullBase=${!!pullBase}, pullPolicy=${pullPolicy || '(none)'}`);
	console.log(`${logPrefix} Compose filename:`, composeFileName ?? '(auto-detect)');
	console.log(`${logPrefix} Non-secret env vars count:`, envVars ? Object.keys(envVars).length : 0);
	console.log(`${logPrefix} Secret env vars count:`, secretCount);
	if (allEnvVars && Object.keys(allEnvVars).length > 0) {
		console.log(`${logPrefix} All env vars being sent (masked):`, JSON.stringify(redactEnvVarsForLog(allEnvVars), null, 2));
	}
	console.log(`${logPrefix} Compose content length:`, composeContent.length, 'chars');
	console.log(`${logPrefix} Stack files count:`, stackFiles ? Object.keys(stackFiles).length : 0);
	if (stackFiles && Object.keys(stackFiles).length > 0) {
		console.log(`${logPrefix} Stack files:`, Object.keys(stackFiles).join(', '));
	}

	try {
		// Build files map - include .env file ONLY for non-secret envVars
		// Secrets are passed separately via allEnvVars and injected via shell env
		const files: Record<string, string> = { ...(stackFiles || {}) };
		if (envVars && Object.keys(envVars).length > 0) {
			if (files['.env']) {
				// stackFiles already has .env (e.g., from git repo with comments)
				// Don't overwrite - the envVars are already passed separately for variable substitution
				console.log(`${logPrefix} Preserving existing .env from stackFiles (${files['.env'].length} chars), envVars passed separately for substitution`);
			} else {
				// No .env in stackFiles - generate one from NON-SECRET envVars only
				// Compose interpolates this file when it reads it. Quoting the whole value
				// carries it through intact - unquoted, a hash after a space becomes a
				// comment, surrounding spaces are trimmed and a dollar is eaten.
				const envContent = Object.entries(envVars)
					.map(([key, value]) => `${key}=${quoteForEnvFile(value)}`)
					.join('\n');
				files['.env'] = envContent;
				console.log(`${logPrefix} Generated .env file with ${Object.keys(envVars).length} non-secret variables`);
			}
		}

		// Fetch registry credentials for Hawser to use for docker login
		const { getRegistries } = await import('./db.js');
		const allRegistries = await getRegistries();
		const registries = allRegistries
			.filter(r => r.username && r.password)
			.map(r => ({
				url: r.url,
				username: r.username!,
				password: r.password!
			}));
		if (registries.length > 0) {
			console.log(`${logPrefix} Sending ${registries.length} registry credentials to Hawser`);
		}

		// When a stack's only non-secret var is marked secret, no .env is generated and so
		// none is sent; the agent must delete the stale plaintext .env it wrote earlier, or
		// compose keeps reading the old value from the host. `files` is final here, so a .env
		// we ARE sending is never listed. Deploy ops only; the agent re-checks its allow-list.
		// (.env.dockhand on the Hawser deploy path is intentionally not cleared here - clearing it safely needs the
		// agent to drive the --env-file list so a header-only file still resolves env_file:
		// without being forced onto the command line, which is deferred to a follow-up.)
		const clearEnvFiles =
			(operation === 'up' || operation === 'build') && !('.env' in files) ? ['.env'] : [];

		const body = JSON.stringify({
			operation,
			projectName: stackName,
			composeFile: composeContent,
			composeFileName, // Explicit compose filename to use (e.g., "docker-compose.prod.yml")
			envVars: allEnvVars, // All vars (including secrets) - Hawser injects via shell env
			files, // Files including .env (secrets NOT in .env file)
			// Sparse exec-bit modes keyed by the same relative paths; an agent older
			// than this feature ignores the field and writes every file 0644 as before.
			fileModes: stackFileModes && Object.keys(stackFileModes).length > 0 ? stackFileModes : undefined,
			forceRecreate: forceRecreate || false,
			removeVolumes: removeVolumes || false,
			build: build || false,
			noBuildCache: (build && noBuildCache) || false,
			pullPolicy: pullPolicy || '',
			// `build --pull`; an agent older than 0.2.51 has no build operation at all.
			pullBase: pullBase || false,
			registries, // Registry credentials for docker login
			serviceName, // Target specific service only (with --no-deps)
			// Git deletion sync (#966): agent re-verifies containment + content
			// hash per file before deleting. Old agents ignore this field.
			filesToDelete: filesToDelete && filesToDelete.length > 0
				? filesToDelete.map(f => ({ path: f.path, sha256: f.hash }))
				: undefined,
			// Stack deletion (#1162): remove the agent-side stack dir on down
			removeFiles: removeFiles || false,
			clearEnvFiles: clearEnvFiles.length > 0 ? clearEnvFiles : undefined,
			// Ask the agent to also send its output line by line while the command runs.
			// Old agents ignore the field and just return the block as before.
			streamOutput: !!onLine
		});

		console.log(`${logPrefix} Sending request to Hawser agent...`);
		const response = await dockerFetch(
			'/_hawser/compose',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body,
				onLine: lines.forward
			},
			envId
		);

		const result = (await response.json()) as {
			success: boolean;
			output?: string;
			error?: string;
			deletedFiles?: string[];
			skippedFiles?: { path: string; reason: string }[];
		};

		console.log(`${logPrefix} ----------------------------------------`);
		console.log(`${logPrefix} HAWSER RESPONSE`);
		console.log(`${logPrefix} ----------------------------------------`);
		console.log(`${logPrefix} Success:`, result.success);
		if (result.output) {
			console.log(`${logPrefix} Output:`, redactSecretVars(result.output, secretVars));
		}
		if (result.error) {
			console.log(`${logPrefix} Error:`, redactSecretVars(result.error, secretVars));
		}

		// Only reaches the operator when the agent streamed nothing -- otherwise they would
		// see the whole run a second time, appended to the lines they already watched.
		lines.surfaceBlock(result.output);

		// Git deletion sync: interpret the agent's report. An agent that supports
		// the feature always returns deletedFiles/skippedFiles (possibly empty
		// arrays) when filesToDelete was sent. An old agent ignores the field and
		// returns neither — every requested deletion is marked agent-no-support.
		// Skips are FINAL (no carry-forward, no retry): the files stay on the
		// remote host as unmanaged residue, identical to pre-feature behavior.
		let deletion: DeletionApplyResult | undefined;
		if (filesToDelete && filesToDelete.length > 0) {
			if (result.deletedFiles !== undefined || result.skippedFiles !== undefined) {
				deletion = {
					deleted: result.deletedFiles ?? [],
					skipped: (result.skippedFiles ?? []).map(s => ({
						path: s.path,
						reason: normalizeSkipReason(s.reason || 'apply-failed')
					}))
				};
				for (const path of deletion.deleted) {
					console.log(`${logPrefix} Agent removed "${path}" — deleted from the repository`);
				}
				for (const skip of deletion.skipped) {
					if (skip.reason === 'already-absent') continue;
					console.warn(`${logPrefix} Agent kept "${skip.path}" — ${skipReasonMessage(skip.reason)}`);
				}
			} else if (operation !== 'build') {
				// 0.2.51/0.2.52 delete only on up, so a build without a report says nothing yet.
				deletion = {
					deleted: [],
					skipped: filesToDelete.map(f => ({ path: f.path, reason: 'agent-no-support' as DeletionSkipReason }))
				};
				console.warn(`${logPrefix} ${skipReasonMessage('agent-no-support')} (${filesToDelete.length} file(s) affected)`);
			}
		}

		if (result.success) {
			return {
				success: true,
				output: redactSecretVars(result.output || '', secretVars) || `Stack "${stackName}" ${operation} completed via Hawser`,
				deletion
			};
		} else {
			// The agent's stderr can echo an interpolated secret value; redact before
			// it reaches a notification channel, the DB errorMessage, or the client.
			return {
				success: false,
				output: redactSecretVars(result.output || '', secretVars),
				error: redactSecretVars(result.error || `Compose ${operation} failed`, secretVars),
				deletion
			};
		}
	} catch (err: any) {
		console.log(`${logPrefix} EXCEPTION in executeComposeViaHawser:`, redactSecretVars(err.message, secretVars));
		const isStringLength = err.message?.includes('Invalid string length');
		return {
			success: false,
			output: '',
			error: isStringLength
				? `Stack files too large to send via Hawser. Give the Dockhand container more memory, or move large files out of the stack directory (the compose folder, or the context directory when one is set).`
				: redactSecretVars(`Failed to ${operation} via Hawser: ${err.message}`, secretVars)
		};
	}
}

/**
 * Refuse an operation that would stop the container Dockhand runs in, or null to allow
 * it. Called at the entry of every stop/restart/down/remove path, before compose or the
 * container fallback, and again for compose `up`. Containers are found by the project
 * label, so stacks without a compose file are covered. Not in a container: nothing to protect.
 */
async function refuseOwnStack(
	operation: string,
	stackName: string,
	envId?: number | null
): Promise<StackOperationResult | null> {
	if (!SELF_STOPPING_COMPOSE_OPS.includes(operation)) return null;
	const ownId = getOwnContainerId();
	if (!ownId) return null;
	let ids: string[] = [];
	try {
		const { dockerJsonRequest } = await import('./docker.js');
		const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${stackName}`] }));
		const containers = await dockerJsonRequest<{ Id: string }[]>(`/containers/json?all=true&filters=${filters}`, {}, envId);
		ids = (containers ?? []).map((c) => c.Id);
	} catch {
		return null;
	}
	if (!wouldStopOwnContainer(operation, ids, ownId)) return null;
	console.warn(`[Stack:${stackName}] Refused '${operation}': the stack contains Dockhand's own container`);
	return { success: false, output: '', error: OWN_STACK_REFUSED };
}

/**
 * Route compose command to appropriate executor based on connection type.
 *
 * @param envVars - Non-secret environment variables (from .env file)
 * @param secretVars - Secret environment variables (from DB, injected via shell env)
 * @param onLine - Optional callback invoked per redacted output line as the command runs.
 *   Forwarded to whichever execution path is chosen (local socket, direct, or Hawser).
 */
async function executeComposeCommand(
	operation: 'up' | 'down' | 'stop' | 'start' | 'restart' | 'pull' | 'build',
	options: ComposeCommandOptions,
	composeContent: string,
	envVars?: Record<string, string>,
	secretVars?: Record<string, string>,
	onLine?: (line: string) => void
): Promise<StackOperationResult> {
	const { stackName, envId, forceRecreate, build, noBuildCache, pullBase, noBuild, pullPolicy, removeVolumes, stackFiles, stackFileModes, stackFilesSkipped, workingDir, composePath, envPath, useOverrideFile, serviceName, composeFileName, filesToDelete, removeFiles, keepOnHost } = options;

	const refused = await refuseOwnStack(operation, stackName, envId);
	if (refused) return refused;

	// Stack deployments (including Git automation) are outside the container-update cooldown.

	// Get environment configuration
	const env = envId ? await getEnvironment(envId) : null;

	if (!env) {
		// Local socket connection (no environment specified)
		return executeLocalCompose(
			operation,
			stackName,
			composeContent,
			undefined,    // dockerHost
			undefined,    // tlsConfig
			envVars,
			secretVars,
			forceRecreate,
			removeVolumes,
			envId,
			workingDir,
			composePath,
			envPath,
			useOverrideFile,
			serviceName,
			build,
			noBuildCache,
			pullPolicy,
			pullBase,
			noBuild,
			undefined,    // remoteStackHostDir
			onLine
		);
	}

	switch (env.connectionType) {
		case 'hawser-standard':
		case 'hawser-edge': {
			console.log(`[Stack:${stackName}] ${operation} via ${env.connectionType}, agent ${env.hawserVersion ?? 'unknown'}`);
			// For Hawser deployments, we need to read the .env file and send variables via envVars
			// because Docker Compose on the remote host may not auto-read the .env file reliably.
			// Local deployments use --env-file flag, but Hawser needs variables injected via shell env.
			// The same env files the local path passes as --env-file, in the same order:
			// the .env beside the compose file < the configured env file < envVars (DB overrides).
			// secretVars are handled separately in executeComposeViaHawser.
			let fileVars: Record<string, string> | undefined;
			for (const file of composeEnvFiles(composePath, envPath)) {
				if (!existsSync(file) || isForbiddenStackPath(file)) continue;
				try {
					const envFileContent = readFileSync(file, 'utf-8');
					const parsedEnvFileVars = parseEnvFileContent(envFileContent, stackName);
					// A SOPS file's metadata and ciphertext are no values to inject; its
					// decrypted values arrive as secretVars.
					const envFileVars = isSopsDotenv(envFileContent)
						? withoutSopsArtifacts(parsedEnvFileVars)
						: parsedEnvFileVars;
					fileVars = { ...fileVars, ...envFileVars };
					console.log(`[Stack:${stackName}] Read ${Object.keys(envFileVars).length} vars from ${basename(file)} for Hawser injection`);
				} catch (err) {
					console.warn(`[Stack:${stackName}] Failed to read env file at ${file}:`, err);
				}
			}
			const hawserEnvVars = fileVars ? { ...fileVars, ...(envVars || {}) } : envVars;

			// Include compose override file if it exists alongside the compose file
			let hawserStackFiles = stackFiles;
			const composeDir = workingDir || (composePath ? dirname(composePath) : null);
			const composeBaseName = composePath ? basename(composePath) : 'compose.yaml';
			if (composeDir) {
				const overridePath = findComposeOverrideFile(composeDir, composeBaseName);
				if (overridePath) {
					try {
						const overrideContent = readFileSync(overridePath, 'utf-8');
						hawserStackFiles = { ...(hawserStackFiles || {}), [basename(overridePath)]: overrideContent };
						console.log(`[Stack:${stackName}] Including override file for Hawser: ${basename(overridePath)}`);
					} catch (err) {
						console.warn(`[Stack:${stackName}] Failed to read override file at ${overridePath}:`, err);
					}
				}
			}

			// For git stacks: generate .env.dockhand with non-secret DB overrides.
			// ONLY when there ARE overrides: the agent adds it as --env-file, which
			// suppresses Compose's adjacent-.env auto-discovery, so an empty file would
			// blank a subdir compose's own .env interpolation (#1136).
			if (useOverrideFile && envVars && Object.keys(envVars).length > 0) {
				hawserStackFiles = { ...(hawserStackFiles || {}), '.env.dockhand': buildDockhandOverrideFile(envVars) };
				console.log(`[Stack:${stackName}] Including .env.dockhand override file for Hawser (${Object.keys(envVars).length} vars)`);
			}

			return executeComposeViaHawser(
				operation,
				stackName,
				composeContent,
				envId!,
				hawserEnvVars,
				secretVars,
				forceRecreate,
				removeVolumes,
				hawserStackFiles,
				stackFileModes,
				serviceName,
				composeFileName,
				build,
				noBuildCache,
				pullPolicy,
				pullBase,
				filesToDelete,
				removeFiles,
				onLine,
				stackFilesSkipped
			);
		}

		case 'direct': {
			const port = env.port || 2375;
			const dockerHost = `tcp://${env.host}:${port}`;

			// Build TLS config if using HTTPS
			const tlsConfig: TlsConfig | undefined = env.protocol === 'https' ? {
				ca: env.tlsCa || undefined,
				cert: env.tlsCert || undefined,
				key: env.tlsKey || undefined,
				skipVerify: env.tlsSkipVerify ?? false
			} : undefined;

			// A `direct` env with a `remote_stacks_dir` set gets its WHOLE stack folder
			// (compose + includes + .env + sibling config) copied onto the target host under
			// <remoteDir>/<stack>, so the backup helper can bind-mount it there. This is
			// When the env has a `remote_stacks_dir`, Dockhand copies the whole stack folder to
			// <remoteDir>/<stack> on the target host so the backup helper can read it AND so the
			// compose's same-dir relative binds (`./data`) can be rewritten to that absolute host
			// path (done inside executeLocalCompose). This resolves relative binds on the remote
			// daemon WITHOUT --project-directory (which would break `include:`). No remote_stacks_dir
			// -> nothing staged, compose unchanged: relative binds resolve against the local cwd
			// (1.0.37 behavior), absolute/named binds work.
			let remoteStackHostDir: string | undefined;
			{
				const { getEnvSetting } = await import('./db');
				const { planRemoteStaging } = await import('./remote-staging-plan');
				const remoteStacksDir = await getEnvSetting('remote_stacks_dir', envId ?? undefined);
				// The tar is STREAMED from disk (O(1) RAM), so a large stack dir doesn't buffer.
				const hasLocalDir = !!(operation === 'up' && workingDir && existsSync(workingDir));
				const plan = planRemoteStaging({
					operation, remoteStacksDir, stackName, composeContent, hasStackFiles: hasLocalDir,
				});
				if (plan.stage && plan.hostDir && workingDir) {
					const { stagingDecision } = await import('./remote-staging-plan');
					const { getOwnDockerHost, getCachedContainerMounts } = await import('./host-path');
					let self = null;
					try {
						self = {
							envDockerHost: dockerHost, ownDockerHost: getOwnDockerHost(), workingDir: realpathSync(workingDir),
							hostDir: plan.hostDir, mounts: getCachedContainerMounts(),
							realpath: (p: string) => { try { return realpathSync(p); } catch { return p; } },
						};
					} catch { self = null; }
					const decision = stagingDecision(plan, self);
					if (decision.copy) {
						const { stageStackDirOnRemote } = await import('./stage-remote-stackfiles');
						if (keepOnHost?.length) console.log(`[Stack:${stackName}] direct env: leaving restored bind source(s) as they are on the host: [${keepOnHost.join(', ')}]`);
						const { staged, deletion } = await stageStackDirOnRemote(envId!, plan.hostDir, workingDir, keepOnHost ?? [], filesToDelete);
						console.log(`[Stack:${stackName}] direct env: staged ${staged} file(s) to ${plan.hostDir} on the remote host (${plan.reason})`);
						for (const path of deletion.deleted) {
							console.log(`[Stack:${stackName}] direct env: removed "${path}" from ${plan.hostDir} (deleted from the repository)`);
						}
						for (const skip of deletion.skipped) {
							if (skip.reason === 'already-absent') continue;
							console.warn(`[Stack:${stackName}] direct env: kept "${skip.path}" in ${plan.hostDir}: ${skipReasonMessage(skip.reason)}`);
						}
					} else {
						console.log(`[Stack:${stackName}] direct env: ${plan.hostDir} is Dockhand's own stack folder on the same daemon, nothing to copy`);
					}
					remoteStackHostDir = decision.rewriteHostDir;
				}
			}

			return executeLocalCompose(
				operation,
				stackName,
				composeContent,
				dockerHost,
				tlsConfig,
				envVars,
				secretVars,
				forceRecreate,
				removeVolumes,
				envId,
				workingDir,
				composePath,
				envPath,
				useOverrideFile,
				serviceName,
				build,
				noBuildCache,
				pullPolicy,
				pullBase,
				noBuild,
				remoteStackHostDir,
				onLine
			);
		}

		case 'socket':
		default: {
			// Honor the environment's configured socket path. Without this,
			// docker compose falls back to /var/run/docker.sock regardless of
			// the env's setting — wrong daemon for rootless/multi-socket hosts
			// (#1172). Default '/var/run/docker.sock' is left as undefined so
			// the CLI's own default applies (preserves existing behavior).
			const sock = env.socketPath && env.socketPath !== '/var/run/docker.sock'
				? `unix://${env.socketPath}`
				: undefined;
			return executeLocalCompose(
				operation,
				stackName,
				composeContent,
				sock,
				undefined,    // tlsConfig
				envVars,
				secretVars,
				forceRecreate,
				removeVolumes,
				envId,
				workingDir,
				composePath,
				envPath,
				useOverrideFile,
				serviceName,
				build,
				noBuildCache,
				pullPolicy,
				pullBase,
				noBuild,
				undefined,    // remoteStackHostDir
				onLine
			);
		}
	}
}

// =============================================================================
// STACK DISCOVERY
// =============================================================================

/**
 * List all compose stacks from Docker containers. `listed`: the environment's containers
 * already listed by the caller, to list once.
 */
export async function listComposeStacks(envId?: number | null, listed?: Promise<ContainerInfo[]>): Promise<ComposeStackInfo[]> {
	// Import dynamically to avoid circular dependency
	const { listContainers } = await import('./docker.js');

	const containers = await (listed ?? listContainers(true, envId));
	const stacks = new Map<string, Set<string>>();

	// Container IDs with a pending DIGEST image update (the classic amber icon).
	// A persisted row can also be a pure newer-version-tag (semver) suggestion with
	// no digest update - those must NOT count as an "update available", so filter
	// on hasImageUpdate. `newerVersionIds` drives the separate semver stack badge.
	const pendingUpdateIds = new Set<string>();
	const newerVersionIds = new Set<string>();
	// A held update: an update exists but the image is too young to apply. Counted
	// separately so it never reaches updateCount, which offers a redeploy.
	const coolingDownHoursById = new Map<string, number>();
	// The tag's digest moved but the image pins the old one. Reported, never applied
	// (the compose file is what has to change), so kept out of updateCount too.
	const pinnedDigestIds = new Set<string>();
	const newerVersionById = new Map<string, unknown>();
	if (typeof envId === 'number') {
		try {
			const pending = await getPendingContainerUpdates(envId);
			const heldIds = coolingDownRows(pending, (await getMinimumReleaseAgeConfig(envId).catch(() => ({ hours: 0 }))).hours);
			pending.forEach((p) => {
				if (p.hasImageUpdate) pendingUpdateIds.add(p.containerId);
				if (p.pinnedToDigest) pinnedDigestIds.add(p.containerId);
				if (heldIds.has(p.containerId)) coolingDownHoursById.set(p.containerId, heldIds.get(p.containerId)!);
				if (p.newerVersion) {
					newerVersionIds.add(p.containerId);
					try {
						newerVersionById.set(p.containerId, JSON.parse(p.newerVersion));
					} catch {
						// malformed row - skip the badge for this one
					}
				}
			});
		} catch {
			// Non-fatal: stacks just won't show update markers
		}
	}

	containers.forEach((container) => {
		const projectLabel = container.labels['com.docker.compose.project'];
		if (projectLabel) {
			if (!stacks.has(projectLabel)) {
				stacks.set(projectLabel, new Set());
			}
			stacks.get(projectLabel)?.add(container.id);
		}
	});

	const result: ComposeStackInfo[] = Array.from(stacks.entries()).map(([name, containerIds]) => {
		const stackContainers = containers.filter((c) => containerIds.has(c.id));
		const runningCount = stackContainers.filter((c) => c.state === 'running').length;
		// A container in a restart loop is 'restarting' - it is NOT stopped (it is actively
		// trying to come up), so the stack must expose Stop, not Start (#1438).
		const restartingCount = stackContainers.filter((c) => c.state === 'restarting').length;
		// Containers that exited with code 0 are "completed" (e.g., init/migration containers)
		// and should not count against stack health
		const completedCount = stackContainers.filter((c) =>
			c.state === 'exited' && c.exitCode === 0
		).length;

		const containerDetails: ContainerDetail[] = stackContainers
			.map((c) => {
				const service = c.labels['com.docker.compose.service'] || c.name;

				// Build ports with structured data for clickable links
				const ports = (c.ports || [])
					.filter((p) => p.PublicPort)
					.map((p) => ({
						publicPort: p.PublicPort!,
						privatePort: p.PrivatePort,
						type: p.Type,
						display: `${p.PublicPort}:${p.PrivatePort}/${p.Type}`
					}));

				// Build networks with IP addresses
				const networks = Object.entries(c.networks || {}).map(([name, data]) => ({
					name,
					ipAddress: data?.ipAddress || ''
				}));

				const volumeCount = c.mounts?.length || 0;

				return {
					id: c.id,
					name: c.name,
					service,
					state: c.state,
					status: c.status,
					health: c.health,
					image: c.image,
					ports,
					networks,
					volumeCount,
					restartCount: c.restartCount || 0,
					exitCode: c.exitCode,
					created: c.created,
					labels: c.labels || {},
					updateAvailable: pendingUpdateIds.has(c.id),
					pinnedToDigest: pinnedDigestIds.has(c.id),
					...containerCooldownFields(coolingDownHoursById, c.id),
					newerVersion: newerVersionById.get(c.id) ?? null,
					ownContainer: c.ownContainer
				};
			})
			.sort(compareContainerOrder);

		return {
			name,
			containers: Array.from(containerIds),
			containerDetails,
			ownStack: stackContainers.some((c) => c.ownContainer),
			// The union of what this stack's containers name: compose keeps a
			// project-level label off the containers, so a service label is the only
			// one that reaches the daemon.
			labelTags: stackLabelTags(stackContainers.map((c) => c.labels)),
			updatesAvailable: stackContainers.some((c) => pendingUpdateIds.has(c.id)),
			updateCount: stackContainers.filter((c) => pendingUpdateIds.has(c.id)).length,
			// Newer-version-tag (semver) suggestions in this stack - drives the Tag badge.
			newerVersionCount: stackContainers.filter((c) => newerVersionIds.has(c.id)).length,
			// Held updates in this stack - shown as waiting, never offered for redeploy.
			coolingDownCount: stackContainers.filter((c) => coolingDownHoursById.has(c.id)).length,
			// Containers whose pinned digest moved - reported, never applied.
			pinnedDigestCount: stackContainers.filter((c) => pinnedDigestIds.has(c.id)).length,
			status: deriveStackStatus({
				total: stackContainers.length,
				running: runningCount,
				restarting: restartingCount,
				completed: completedCount
			}),
			// Reported beside status, not inside it: a running stack with one unhealthy
			// container is still running.
			health: deriveStackHealth(containerDetails)
		};
	});

	return result;
}

/**
 * Get containers for a specific stack by label
 */
async function getStackContainers(stackName: string, envId?: number | null): Promise<any[]> {
	const { listContainers } = await import('./docker.js');
	const containers = await listContainers(true, envId);
	return containers.filter((c) => c.labels['com.docker.compose.project'] === stackName);
}

/**
 * Extract path hints from Docker container labels for a stack.
 * Docker Compose adds labels like:
 * - com.docker.compose.project.working_dir: /path/to/stack
 * - com.docker.compose.project.config_files: /path/to/docker-compose.yml[,...]
 */
export async function getStackPathHints(
	stackName: string,
	envId?: number | null
): Promise<{
	workingDir: string | null;
	configFiles: string[] | null;
}> {
	const containers = await getStackContainers(stackName, envId);
	return getStackPathHintsFromContainers(containers);
}

/**
 * Stop or remove orphan containers that belong to a stack but aren't defined in the compose file.
 * These are dynamically-spawned child containers (e.g., nextcloud-aio master creates worker containers).
 * Best-effort: errors are logged but don't fail the overall operation.
 */
async function cleanupOrphanStackContainers(
	stackName: string,
	envId: number | null | undefined,
	operation: 'stop' | 'remove' | 'restart'
): Promise<void> {
	try {
		const containers = await getStackContainers(stackName, envId);
		// Decision is the pure shouldCleanupStackContainer (unit-tested): 'restart' acts only
		// on orphans so the recreate post-step never bounces a compose service (which kills a
		// network_mode: service:X dependent mid-startup); stop/remove sweep every running
		// container as a teardown safety net.
		const targets = containers.filter((c) => shouldCleanupStackContainer(operation, c.state, c.labels));
		if (targets.length === 0) return;

		const { stopContainer, removeContainer, restartContainer } = await import('./docker.js');
		const results = await Promise.allSettled(
			targets.map((c) => {
				if (operation === 'remove') return removeContainer(c.id, true, envId);
				if (operation === 'restart') return restartContainer(c.id, envId);
				return stopContainer(c.id, envId);
			})
		);

		const failures = results.filter((r) => r.status === 'rejected');
		if (failures.length > 0) {
			console.warn(
				`[stacks] ${failures.length} orphan container(s) failed to ${operation} for stack "${stackName}"`
			);
		}
	} catch (err) {
		console.warn(`[stacks] Failed to cleanup orphan containers for stack "${stackName}":`, err);
	}
}

/**
 * Helper to perform container-based operations for external stacks
 * Used as fallback when no compose file exists.
 * Uses Promise.allSettled for parallel execution.
 */
async function withContainerFallback(
	stackName: string,
	envId: number | null | undefined,
	operation: 'start' | 'stop' | 'restart' | 'remove'
): Promise<StackOperationResult> {
	const { startContainer, stopContainer, restartContainer, removeContainer } = await import('./docker.js');

	const containers = await getStackContainers(stackName, envId);
	if (containers.length === 0) {
		return { success: false, error: `No containers found for stack "${stackName}"` };
	}

	// Execute all container operations in parallel
	// Note: listContainers returns containers with lowercase property names: id, name, labels
	const operationResults = await Promise.allSettled(
		containers.map(async (container) => {
			const containerName = container.name || container.id;
			switch (operation) {
				case 'start':
					await startContainer(container.id, envId);
					break;
				case 'stop':
					await stopContainer(container.id, envId);
					break;
				case 'restart':
					await restartContainer(container.id, envId);
					break;
				case 'remove':
					await removeContainer(container.id, true, envId);
					break;
			}
			return containerName;
		})
	);

	// Collect successes and failures
	const successes: string[] = [];
	const errors: string[] = [];

	operationResults.forEach((result, index) => {
		const containerName = containers[index].name || containers[index].id;
		if (result.status === 'fulfilled') {
			successes.push(result.value);
		} else {
			errors.push(`${containerName}: ${result.reason?.message || 'Unknown error'}`);
		}
	});

	if (errors.length > 0) {
		return {
			success: successes.length > 0,
			error: errors.join('; '),
			output: successes.length > 0 ? `Partial success: ${successes.join(', ')}` : undefined
		};
	}

	return {
		success: true,
		output: `${operation} completed for ${successes.length} container(s): ${successes.join(', ')}`
	};
}

// =============================================================================
// STACK LIFECYCLE OPERATIONS
// =============================================================================

/**
 * Result type for requireComposeFile - can indicate stack needs file location
 */
export interface RequireComposeResult {
	success: boolean;
	content?: string;
	secretVars?: Record<string, string>;
	/** Non-secret variables from database (needed for compose interpolation) */
	nonSecretVars?: Record<string, string>;
	needsFileLocation?: boolean;
	error?: string;
	/** Directory containing the compose file (for working directory) */
	stackDir?: string;
	/** Full path to the compose file (for imported stacks) */
	composePath?: string;
	/** Full path to the env file (for --env-file flag) */
	envPath?: string;
	/** The .env next to the compose file, when envPath is a git stack's configured env file */
	dotEnvPath?: string;
	/** Stack source type (internal/git/external), plumbed through from getStackComposeFile to avoid a redundant getStackSource lookup in callers */
	sourceType?: StackSourceType;
}

/**
 * Get compose file and secret vars for stack operations.
 *
 * Returns:
 * - content: The compose file content
 * - secretVars: Secret variables (from DB only, for shell injection)
 * - envPath: Path to the .env file (Docker Compose reads non-secrets from it)
 * - needsFileLocation: true if stack needs user to specify file paths
 */
export async function requireComposeFile(
	stackName: string,
	envId?: number | null,
	composeConfigPath?: string
): Promise<RequireComposeResult> {
	const composeResult = await getStackComposeFile(stackName, envId, composeConfigPath);

	// If compose file not found, return info about what's needed
	if (!composeResult.success) {
		if (composeResult.needsFileLocation) {
			return {
				success: false,
				needsFileLocation: true,
				error: composeResult.error
			};
		}
		return {
			success: false,
			error: composeResult.error || `Compose file not found for stack "${stackName}"`
		};
	}

	// Get SECRET variables from database (for shell injection at runtime)
	// These are NEVER written to disk
	const secretVars = await getSecretEnvVarsAsRecord(stackName, envId);

	// Get NON-SECRET variables from database (needed for compose interpolation)
	// For git stacks without .env files, these are the only source of env vars
	const nonSecretVars = await getNonSecretEnvVarsAsRecord(stackName, envId);

	// Determine env file path for --env-file flag
	// For stacks with custom composePath (adopted/external), derive envPath from same directory
	// For internal stacks, use the default data directory
	let envFilePath: string | null = null;
	let dotEnvPath: string | undefined;

	if (composeResult.composePath) {
		// Adopted/external stack with custom compose path
		if (composeResult.envPath) {
			// Explicit env path stored in database
			envFilePath = composeResult.envPath;
		} else if (composeResult.envPath === '') {
			// Explicitly no env file (user selected "no .env")
			envFilePath = null;
		} else {
			// envPath is null - a git stack's configured env file as the deploy placed it,
			// else the .env next to the compose file (compose reads that one as well).
			const besideCompose = join(dirname(composeResult.composePath), '.env');
			const gitEnvFile = composeResult.sourceType === 'git' ? await gitStackEnvFileOnDisk(stackName, envId) : null;
			envFilePath = gitEnvFile ?? besideCompose;
			if (gitEnvFile) dotEnvPath = besideCompose;
		}
	} else {
		// Internal stack - use default data directory location
		const stackDir = composeResult.stackDir || await findStackDir(stackName, envId) || await getStackDir(stackName, envId);
		envFilePath = join(stackDir, '.env');
	}

	// The env file reaches compose (--env-file, or read into the Hawser request), so a stored
	// or derived path into a protected location is refused like the compose path itself.
	if (envFilePath && isForbiddenStackPath(envFilePath)) {
		return { success: false, error: 'Env file path is not allowed' };
	}

	// Docker Compose reads non-secrets from the .env file via --env-file.
	// Secrets and non-secrets from DB need to be injected via shell environment
	// for stacks without .env files (e.g., git stacks with manual env vars).
	return {
		success: true,
		content: composeResult.content!,
		secretVars,
		nonSecretVars,
		stackDir: composeResult.stackDir,
		composePath: composeResult.composePath ?? undefined,
		envPath: envFilePath ?? undefined,
		dotEnvPath,
		sourceType: composeResult.sourceType
	};
}

/**
 * Redeploy a stack from a COMPLETE stack directory (the whole tree captured in a
 * backup snapshot, extracted to `stackDir`), using the ORIGINAL compose filename.
 * Reproduces the stack 1:1 — `include:`, override files, and sibling configs
 * referenced by relative paths resolve from the extracted dir, and the compose
 * file keeps its real name (e.g. immich.yaml). For Hawser envs every file in the
 * dir is shipped as stackFiles so the remote host gets the full tree too, except
 * the bind sources in `keepOnHost` (an in-place restore has just written those on
 * the host); a direct env's stager skips the same paths.
 *
 * The caller owns `stackDir`'s lifecycle (extract then remove). Throws if the
 * chosen compose file is missing from the dir.
 */
export async function redeployStackFromDir(
	stackName: string,
	stackDir: string,
	composeFileName: string,
	envId?: number | null,
	keepOnHost: string[] = []
): Promise<StackOperationResult> {
	const composePath = join(stackDir, composeFileName);
	if (!existsSync(composePath)) {
		throw new Error(`compose file "${composeFileName}" not found in restored stack dir`);
	}
	const composeContent = readFileSync(composePath, 'utf-8');
	if (!composeContent || composeContent.trim().length === 0) {
		throw new Error('restored compose file is empty; cannot redeploy');
	}
	const envPath = join(stackDir, '.env');
	// A restored .env can be a link; never read one into a protected location.
	const hasEnv = existsSync(envPath) && !isForbiddenStackPath(envPath) && !isProtectedPath(envPath);
	const envFileContent = hasEnv ? readFileSync(envPath, 'utf-8') : undefined;
	let envVars = envFileContent ? parseEnvFileContent(envFileContent, stackName) : undefined;
	// A SOPS .env's metadata is no value, and its ciphertext is replaced by the
	// decrypted values the resolver below adds as secrets.
	if (envVars && isSopsDotenv(envFileContent)) envVars = withoutSopsArtifacts(envVars);
	// Secret env vars are stored encrypted in the DB and deliberately never written
	// to the snapshot's .env, so the extracted dir has no copy of them. Load them
	// from the DB and inject them like every other compose path does (#1329) —
	// otherwise a restored stack comes up with its secrets interpolating to "".
	let secretVars = await getSecretEnvVarsAsRecord(stackName, envId);
	// Resolve provider references (op://, keepass://, azurekv://, pass://, bulk pull) the
	// same way the start/restart/deploy paths do - this path loaded raw DB secrets, so a
	// secret-marked reference would otherwise reach the container as the literal string.
	const source = await getStackSource(stackName, envId ?? undefined);
	// A git stack layers its Dockhand overrides over the repo env through .env.dockhand,
	// as its deploy does; an internal stack's .env already holds them.
	const isGitStack = source?.sourceType === 'git';
	const resolved = await resolveProviderEnvVars(
		isGitStack ? await getNonSecretEnvVarsAsRecord(stackName, envId) : { ...(envVars ?? {}) },
		{ ...secretVars },
		`[Stack:${stackName}]`,
		source?.secretProviderId,
		envFileContent,
		{ stackName, envId: envId ?? undefined },
		readConfiguredGitEnvFile(source, stackDir, envPath, `[Stack:${stackName}]`)
	);
	envVars = resolved.dbNonSecretVars;
	secretVars = resolved.secretVars;
	// A git stack's configured env file as its deploy placed it; compose then reads the .env
	// beside the compose file and this one, as a git deploy does.
	const gitEnvRel = isGitStack && source?.gitStack ? gitStackEnvFileRelPath(source.gitStack) : null;
	const gitEnvFile = gitEnvRel ? join(stackDir, gitEnvRel) : null;
	const configuredEnvPath = gitEnvFile && existsSync(gitEnvFile) && !isForbiddenStackPath(gitEnvFile) && !isProtectedPath(gitEnvFile)
		? gitEnvFile
		: undefined;
	// For Hawser, ship the entire tree (compose + include:d files + sidecars + .env), except the
	// bind sources an in-place restore has just written on the host (`keepOnHost`).
	const { withoutBindSources } = await import('./remote-staging-plan');
	const payload = envId && isHawserConnection(await getEnvironment(envId)) ? await readDirFilesAsMap(stackDir) : undefined;
	const stackFiles = payload ? withoutBindSources(payload.files, keepOnHost) : undefined;
	// Drop modes for any file withoutBindSources filtered out, so no orphan mode is sent.
	const stackFileModes = payload && stackFiles
		? Object.fromEntries(Object.entries(payload.modes).filter(([rel]) => Object.hasOwn(stackFiles, rel)))
		: undefined;
	return await executeComposeCommand(
		'up',
		{
			stackName, envId,
			workingDir: stackDir,
			composePath,
			envPath: configuredEnvPath ?? (hasEnv ? envPath : undefined),
			composeFileName,
			stackFiles,
			stackFileModes,
			stackFilesSkipped: payload?.skipped,
			// A restore rewrote the stack dir and swapped the volume data underneath the
			// stack. Force-recreate so the container is rebuilt fresh against the restored
			// state; a plain `up` sees the unchanged compose and only restarts the stopped
			// container, which can leave it not-yet-running after an in-place swap.
			forceRecreate: true,
			useOverrideFile: isGitStack,
			keepOnHost
		},
		composeContent,
		envVars,
		secretVars
	);
}

/**
 * Start a stack using docker compose start (resumes stopped containers).
 * Falls back to docker compose up if containers don't exist (stack was removed/down).
 * Falls back to individual container start for stacks without compose files.
 */
/**
 * Fire stack_started / stack_stopped after a successful start/stop. Best-effort;
 * never changes the outcome. Only on success — a failed start/stop is not a
 * "started/stopped" event. Individual container_started/stopped events still fire
 * separately off the Docker event stream (different granularity). (#1295)
 */
async function notifyStackLifecycle(stackName: string, envId: number | null | undefined, event: 'stack_started' | 'stack_stopped', result: StackOperationResult): Promise<void> {
	if (!result.success) return;
	const started = event === 'stack_started';
	try {
		await sendEventNotification(event, {
			title: started ? 'Stack started' : 'Stack stopped',
			message: `Stack "${stackName}" ${started ? 'started' : 'stopped'}`,
			type: 'success'
		}, envId ?? undefined);
	} catch { /* never changes the outcome */ }
}

export async function startStack(
	stackName: string,
	envId?: number | null,
	onLine?: (line: string) => void
): Promise<StackOperationResult> {
	const result = await requireComposeFile(stackName, envId);

	if (!result.success) {
		// No compose file - fall back to container-based operations
		const fallback = await withContainerFallback(stackName, envId, 'start');
		await notifyStackLifecycle(stackName, envId, 'stack_started', fallback);
		return fallback;
	}

	// Git stacks need useOverrideFile to write .env.dockhand with DB overrides.
	// sourceType is plumbed through from requireComposeFile (which already looked it up
	// via getStackComposeFile/getStackSource) to avoid a redundant DB lookup.
	const isGitStack = result.sourceType === 'git';

	const opts: ComposeCommandOptions = { stackName, envId, workingDir: result.stackDir, composePath: result.composePath, envPath: result.envPath, useOverrideFile: isGitStack, ...stackFileOpts(await lifecycleStackFiles(result.stackDir, false, envId)) };

	// Check if containers exist for this stack. If they do, use 'start' to resume
	// them (preserves container IDs, avoids Traefik race conditions from recreation).
	// If no containers exist (stack was removed/down), use 'up' to create them.
	const containers = await getStackContainers(stackName, envId);
	const operation = containers.length > 0 ? 'start' : 'up';

	// Resolve secret-provider values for BOTH operations: `docker compose start`
	// parses and interpolates the compose file too, so a stack with required
	// provider secrets (${VAR:?required}) fails to start without them - e.g. the
	// post-backup restart of a stopped stack (#1579).
	await applyProviderSecretsToComposeResult(result, stackName, envId, `[Stack:${stackName}]`);

	const startResult = await executeComposeCommand(
		operation,
		opts,
		result.content!,
		result.nonSecretVars,
		result.secretVars,
		onLine
	);
	await notifyStackLifecycle(stackName, envId, 'stack_started', startResult);
	return startResult;
}

/**
 * Stop a stack using docker compose stop
 * Falls back to individual container stop for stacks without compose files
 */
export async function stopStack(
	stackName: string,
	envId?: number | null,
	onLine?: (line: string) => void
): Promise<StackOperationResult> {
	const refused = await refuseOwnStack('stop', stackName, envId);
	if (refused) return refused;

	const result = await requireComposeFile(stackName, envId);

	if (!result.success) {
		// No compose file - fall back to container-based operations
		const fallback = await withContainerFallback(stackName, envId, 'stop');
		await notifyStackLifecycle(stackName, envId, 'stack_stopped', fallback);
		return fallback;
	}

	// Git stacks need useOverrideFile so `.env.dockhand` (the panel vars) is passed via
	// --env-file; otherwise `docker compose stop` re-interpolates ${VAR:?} in the compose
	// file with the panel vars missing and errors (#1313). Matches startStack/deployStack.
	// sourceType is plumbed through from requireComposeFile to avoid a redundant DB lookup.
	const isGitStack = result.sourceType === 'git';

	// `docker compose stop` interpolates the compose file too, so a stack with required
	// provider secrets (${VAR:?required}) fails to stop without them - e.g. the
	// stop-during-backup path (#1579). bestEffort: stopping a stack must not be blocked
	// by an unreachable provider, so a resolve failure falls back to on-disk/DB vars.
	await applyProviderSecretsToComposeResult(result, stackName, envId, `[Stack:${stackName}]`, true);

	const composeResult = await executeComposeCommand(
		'stop',
		{ stackName, envId, workingDir: result.stackDir, composePath: result.composePath, envPath: result.envPath, useOverrideFile: isGitStack, ...stackFileOpts(await lifecycleStackFiles(result.stackDir, false, envId)) },
		result.content!,
		result.nonSecretVars,
		result.secretVars,
		onLine
	);

	// Stop any dynamically-spawned child containers not in the compose file
	await cleanupOrphanStackContainers(stackName, envId, 'stop');

	await notifyStackLifecycle(stackName, envId, 'stack_stopped', composeResult);
	return composeResult;
}

/**
 * Restart a stack using docker compose restart, stop+start (ordered), or stop+up (recreate).
 *
 * mode='restart' (default): Uses 'docker compose restart' — fast, in-place restart
 *   that preserves container IDs but does NOT honor depends_on startup ordering.
 * mode='ordered': Uses 'docker compose stop' then 'docker compose start' — an in-place
 *   restart that respects depends_on ordering (start builds the dependency graph) while
 *   keeping the same container IDs and NOT re-pulling images.
 * mode='recreate': Uses 'docker compose stop' then 'docker compose up -d' —
 *   recreates containers (new IDs, re-pulls newer images), fixing network_mode: service:<container>.
 *
 * Falls back to individual container restart for stacks without compose files.
 */
export async function restartStack(
	stackName: string,
	envId?: number | null,
	mode: 'restart' | 'ordered' | 'recreate' = 'restart',
	onLine?: (line: string) => void
): Promise<StackOperationResult> {
	const refused = await refuseOwnStack('restart', stackName, envId);
	if (refused) return refused;

	const result = await requireComposeFile(stackName, envId);

	if (!result.success) {
		// No compose file - fall back to container-based operations
		return withContainerFallback(stackName, envId, 'restart');
	}

	// Git stacks need useOverrideFile to write .env.dockhand with DB overrides.
	// Non-git stacks still pass nonSecretVars for legacy support (stacks without
	// .env files on disk get vars injected via shell env at executeLocalCompose).
	// sourceType is plumbed through from requireComposeFile to avoid a redundant DB lookup.
	const isGitStack = result.sourceType === 'git';

	// requireFiles: a recreate rebuilds from the tree, so an oversize stack must fail here
	// rather than recreate from the compose file alone.
	const opts: ComposeCommandOptions = { stackName, envId, workingDir: result.stackDir, composePath: result.composePath, envPath: result.envPath, useOverrideFile: isGitStack, ...stackFileOpts(await lifecycleStackFiles(result.stackDir, mode === 'recreate', envId)) };

	let composeResult: StackOperationResult;

	// Resolve secret-provider values up front: every restart mode ends in a compose
	// command (up/start/restart) that interpolates the compose file, so a stack with
	// required provider secrets (${VAR:?required}) fails without them (#1579). bestEffort:
	// restarting a running stack must not be blocked by an unreachable provider, so a
	// resolve failure falls back to on-disk/DB vars rather than aborting the restart.
	await applyProviderSecretsToComposeResult(result, stackName, envId, `[Stack:${stackName}]`, true);

	if (mode === 'recreate') {
		// Stop first, then bring up with --force-recreate to ensure new container IDs
		await executeComposeCommand('stop', opts, result.content!, result.nonSecretVars, result.secretVars, onLine);
		composeResult = await executeComposeCommand('up', { ...opts, forceRecreate: true }, result.content!, result.nonSecretVars, result.secretVars, onLine);
	} else if (mode === 'ordered') {
		// Stop everything, then start in depends_on order (compose start honors the
		// dependency graph). Same container IDs, no recreate, no re-pull.
		await executeComposeCommand('stop', opts, result.content!, result.nonSecretVars, result.secretVars, onLine);
		composeResult = await executeComposeCommand('start', opts, result.content!, result.nonSecretVars, result.secretVars, onLine);
	} else {
		composeResult = await executeComposeCommand('restart', opts, result.content!, result.nonSecretVars, result.secretVars, onLine);
	}

	// Restart any dynamically-spawned child containers not in the compose file
	await cleanupOrphanStackContainers(stackName, envId, 'restart');

	return composeResult;
}

/**
 * Down a stack using docker compose down (removes containers, keeps files)
 * For stacks without compose files, this is equivalent to stop
 */
export async function downStack(
	stackName: string,
	envId?: number | null,
	removeVolumes = false,
	onLine?: (line: string) => void
): Promise<StackOperationResult> {
	const refused = await refuseOwnStack('down', stackName, envId);
	if (refused) return refused;

	const result = await requireComposeFile(stackName, envId);

	if (!result.success) {
		// No compose file - down is the same as stop
		return withContainerFallback(stackName, envId, 'stop');
	}

	// useOverrideFile for git stacks — same reason as stopStack (#1313).
	// sourceType is plumbed through from requireComposeFile to avoid a redundant DB lookup.
	const isGitStack = result.sourceType === 'git';

	// `docker compose down` interpolates the compose file too, so a stack with required
	// provider secrets (${VAR:?required}) fails to come down without them (#1579).
	// bestEffort: an unreachable provider must not block tearing a stack down.
	await applyProviderSecretsToComposeResult(result, stackName, envId, `[Stack:${stackName}]`, true);

	const composeResult = await executeComposeCommand(
		'down',
		{ stackName, envId, removeVolumes, workingDir: result.stackDir, composePath: result.composePath, envPath: result.envPath, useOverrideFile: isGitStack, ...stackFileOpts(await lifecycleStackFiles(result.stackDir, false, envId)) },
		result.content!,
		result.nonSecretVars,
		result.secretVars,
		onLine
	);

	// Remove any dynamically-spawned child containers not in the compose file
	await cleanupOrphanStackContainers(stackName, envId, 'remove');

	return composeResult;
}

/**
 * Remove a stack completely (compose down + delete files + cleanup database)
 * Uses stack locking to prevent concurrent operations.
 */
/**
 * Compute exactly which on-disk directories a `removeStack(..., deleteFiles)` would delete,
 * WITHOUT deleting anything. The delete-preview endpoint uses this so the confirm modal
 * shows the user the same paths the backend will actually remove — one source of truth, no
 * frontend/backend drift (the class of bug behind #675). Adopted stacks whose files live
 * outside DATA_DIR are reported as `null` (Dockhand never deletes those).
 */
export async function computeStackDeletionPaths(
	stackName: string,
	envId?: number | null
): Promise<{ stackDir: string | null; gitDir: string | null; sourceType: string | null; namedVolumes: string[] }> {
	const stackSource = await getStackSource(stackName, envId);

	// Named volumes compose created for this stack — exactly what `down --volumes` would
	// remove (compose-managed, labeled with the project). Best-effort: a docker/API hiccup
	// just yields an empty list (the delete still works; the modal just won't preview them).
	let namedVolumes: string[] = [];
	try {
		const { listVolumes } = await import('./docker.js');
		const vols = await listVolumes(envId);
		namedVolumes = vols
			.filter((v) => v.labels?.['com.docker.compose.project'] === stackName)
			.map((v) => v.name)
			.sort();
	} catch { /* best-effort */ }

	let stackDir: string | null = null;
	if (stackSource?.composePath) {
		const customDir = dirname(stackSource.composePath);
		// SAME strict guard as removeStack (#675): strict subdir + basename match.
		const deletableRoots = [getDefaultStacksDir(), ...(isStacksDirEnvSet() ? [getLocalStacksDir()] : [])];
		if (deletableRoots.some((root) => isDeletableStackDir(customDir, root, stackName)) && existsSync(customDir)) {
			stackDir = customDir;
		}
	}
	if (!stackDir && !stackSource?.composePath) {
		const defaultDir = await findStackDir(stackName, envId) || await getStackDir(stackName, envId);
		if (existsSync(defaultDir)) stackDir = defaultDir;
	}

	// Git stacks additionally have a cloned repo dir that removeStack deletes.
	let gitDir: string | null = null;
	const gitStack = await getGitStackByName(stackName, envId);
	if (gitStack) {
		try {
			const { getStackRepoPath } = await import('./git');
			const repoPath = await getStackRepoPath(gitStack.id, gitStack.stackName, gitStack.environmentId);
			if (repoPath && existsSync(repoPath)) gitDir = repoPath;
		} catch { /* best-effort: no git dir shown if we can't resolve it */ }
	}

	return { stackDir, gitDir, sourceType: stackSource?.sourceType ?? null, namedVolumes };
}

export async function removeStack(
	stackName: string,
	envId?: number | null,
	force = false,
	removeVolumes = false,
	deleteFiles = true
): Promise<StackOperationResult> {
	// Reject a name that isn't a plain stack name BEFORE any path construction. A
	// traversal name (e.g. "..") would make getStackDir resolve to DATA_DIR's parent and
	// rmSync it; the create/deploy paths already enforce this same shape.
	if (!isValidStackName(stackName)) {
		return { success: false, error: 'Invalid stack name' };
	}
	// Before the lock and the forced path: force must not override this refusal.
	const refused = await refuseOwnStack('down', stackName, envId);
	if (refused) return refused;
	return withStackLock(stackName, async () => {
		// A forced removal continues past a failed `docker compose down`, but that down is
		// what removes volumes - so a swallowed failure can leave volumes behind silently.
		// Captured here and surfaced on the success result instead of reporting a clean ok.
		let downWarning: string | undefined;

		// Get compose file (may not exist for external stacks)
		const composeResult = await getStackComposeFile(stackName, envId);

		// useOverrideFile for git stacks — same reason as stopStack (#1313).
		// sourceType is plumbed through from getStackComposeFile (which already looked it
		// up via getStackSource) to avoid a redundant DB lookup.
		const isGitStack = composeResult.sourceType === 'git';

		// Get stack containers BEFORE removing them (for cleanup later)
		const stackContainers = await getStackContainers(stackName, envId);

		// If compose file exists, run docker compose down first
		if (composeResult.success) {
			// `docker compose down` interpolates the compose file, so a stack with
			// required provider secrets (${VAR:?required}) needs them resolved to come
			// down (#1579). bestEffort: an unreachable provider must not block removal.
			// suggestedEnvPath covers custom-path stacks whose stored envPath is null but
			// have a real sibling .env (the selector/refs may live only there).
			const resolved = await resolveProviderVarsBestEffort(
				stackName,
				envId,
				await getNonSecretEnvVarsAsRecord(stackName, envId),
				await getSecretEnvVarsAsRecord(stackName, envId),
				composeResult.envPath ?? composeResult.suggestedEnvPath,
				`[Stack:${stackName}]`,
				true
			);
			const envVars = resolved.nonSecretVars;
			const secretVars = resolved.secretVars;

			// Stack removal cleanup (#1162): the agent deletes ONLY what Dockhand
			// explicitly lists. The list is the local staging dir contents — exactly
			// the files Dockhand ever wrote for this stack (compose, .env,
			// .env.dockhand, git files), never user volume data (that exists only on
			// the agent host). Each entry is hash-verified agent-side; the agent's
			// stack dir is removed only if nothing else remains in it.
			// Only built for Dockhand-managed staging dirs (inside DATA_DIR/stacks).
			let removalFiles: FileToDelete[] | undefined;
			if (composeResult.stackDir) {
				const resolvedStaging = resolve(composeResult.stackDir);
				if (isManagedStackDir(resolvedStaging)) {
					removalFiles = Object.entries(hashDirFiles(resolvedStaging)).map(
						([path, hash]) => ({ path, hash })
					);
				}
			}

			const downResult = await executeComposeCommand(
				'down',
				{
					stackName,
					envId,
					removeVolumes,
					workingDir: composeResult.stackDir,
					composePath: composeResult.composePath ?? undefined,
					envPath: composeResult.envPath ?? undefined,
					useOverrideFile: isGitStack,
					// Full stack removal: the Hawser agent cleans its stack dir (#1162)
					removeFiles: true,
					filesToDelete: removalFiles
				},
				composeResult.content!,
				envVars,
				secretVars
			);
			if (!downResult.success && !force) {
				return downResult;
			}
			if (!downResult.success && force) {
				// Forced past a failed down: containers get cleaned up below, but `down`
				// never reached volume removal, so volumes (if the caller asked to remove
				// them) may be left behind. Surface this rather than report a clean success.
				const detail = (downResult.error || downResult.output || '').trim();
				downWarning = removeVolumes
					? `docker compose down failed, so volumes may not have been removed${detail ? `: ${detail}` : ''}`
					: `docker compose down failed during removal${detail ? `: ${detail}` : ''}`;
				console.warn(`[Stack:${stackName}] ${downWarning}`);
			}

			// Remove any dynamically-spawned child containers not handled by compose
			await cleanupOrphanStackContainers(stackName, envId, 'remove');

			// Local stack files ARE deleted below, but only under the DATA_DIR strict guard
			// (#675) - Dockhand owns that dir. A direct env's REMOTE staged dir has no such
			// guard: remote_stacks_dir is a user path that can hold co-located user data, and
			// nothing distinguishes a staged file from the user's own there. So we never delete
			// it - a stale compose is safe residue; an rm -rf could wipe user data.
			if (deleteFiles && envId != null) {
				try {
					const { getEnvironment, getEnvSetting } = await import('./db');
					const { normalizeBaseDir, stackDirIn } = await import('./stack-paths');
					const env = await getEnvironment(envId);
					if (env?.connectionType === 'direct') {
						const remoteStacksDir = await getEnvSetting('remote_stacks_dir', envId);
						const base = typeof remoteStacksDir === 'string' && remoteStacksDir.trim() ? normalizeBaseDir(remoteStacksDir) : '';
						if (base) console.log(`[Stack:${stackName}] leaving staged files at ${stackDirIn(base, stackName)} on the remote host (not deleting - may hold user data)`);
					}
				} catch { /* log-only, never blocks removal */ }
			}
		} else {
			// External stack - remove containers directly in parallel
			const { removeContainer } = await import('./docker.js');

			const removalResults = await Promise.allSettled(
				stackContainers.map((container) =>
					removeContainer(container.id, force, envId).then(() => container.name)
				)
			);

			const errors: string[] = [];
			removalResults.forEach((result, index) => {
				if (result.status === 'rejected') {
					const containerName = stackContainers[index].name || stackContainers[index].id;
					errors.push(`Failed to remove ${containerName}: ${result.reason?.message || 'Unknown error'}`);
				}
			});

			if (errors.length > 0 && !force) {
				return {
					success: false,
					error: errors.join('; ')
				};
			}
		}

		// Clean up auto-update schedules and pending updates for stack containers
		const envIdNum = typeof envId === 'number' ? envId : undefined;
		for (const container of stackContainers) {
			const containerName = container.names?.[0]?.replace(/^\//, '') || container.name;
			const containerId = container.id;

			// Clean up auto-update schedule
			try {
				const setting = await getAutoUpdateSetting(containerName, envIdNum);
				if (setting) {
					unregisterSchedule(setting.id, 'container_update');
					await deleteAutoUpdateSchedule(containerName, envIdNum);
				}
			} catch {
				// Ignore cleanup errors
			}
			await forgetScheduledContainerAction(containerName, envIdNum).catch(() => {});

			// Clean up pending container update
			try {
				if (envIdNum) {
					await removePendingContainerUpdate(envIdNum, containerId);
				}
			} catch {
				// Ignore cleanup errors
			}
		}

		// Clean up database records - collect errors but don't stop
		const cleanupErrors: string[] = [];

		// Delete compose file and directory
		// Only delete files that are within Dockhand's data directory (stacks we created)
		// Adopted/imported stacks have files outside DATA_DIR and should be preserved
		const stackSource = await getStackSource(stackName, envId);

		// Determine what directory to delete (if any)
		let stackDir: string | null = null;

		if (stackSource?.composePath) {
			const customDir = dirname(stackSource.composePath);
			const deletableRoots = [getDefaultStacksDir(), ...(isStacksDirEnvSet() ? [getLocalStacksDir()] : [])];
			if (deletableRoots.some((root) => isDeletableStackDir(customDir, root, stackName)) && existsSync(customDir)) {
				stackDir = customDir;
			}
		}

		// Fall back to default paths ONLY if no custom path was set in DB
		// (Don't delete default-path files when an adopted stack has custom path outside DATA_DIR)
		if (!stackDir && !stackSource?.composePath) {
			const defaultDir = await findStackDir(stackName, envId) || await getStackDir(stackName, envId);
			// Same #675 guard as the composePath branch: only a strict subdir of a managed
			// stacks root whose basename is the stack name is deletable. Never DATA_DIR or a parent.
			const deletableRoots = [getDefaultStacksDir(), ...(isStacksDirEnvSet() ? [getLocalStacksDir()] : [])];
			if (deletableRoots.some((root) => isDeletableStackDir(defaultDir, root, stackName)) && existsSync(defaultDir)) {
				stackDir = defaultDir;
			}
		}

		// Delete the directory if found — but ONLY when the caller asked to remove files.
		// "Remove stack" (deleteFiles=false) leaves the compose/.env/data on disk; "Remove
		// stack + files" (default) deletes them.
		if (stackDir && deleteFiles) {
			// The local `docker compose down` we just ran had this dir as its cwd
			// (executeComposeCommand spawns with cwd: composeFileDir), so on a direct
			// env the dir can be transiently busy the instant the process exits -
			// rmSync then leaves it (EBUSY/ENOTEMPTY) or existsSync is still true.
			// Retry a few times with a short backoff so the just-exited compose child
			// releases its cwd/fds. Hawser envs run compose on the agent, so they
			// never hit this.
			let lastErr = '';
			for (let attempt = 0; attempt < 5; attempt++) {
				try {
					rmSync(stackDir, { recursive: true, force: true });
				} catch (err: any) {
					lastErr = err.message;
				}
				if (!existsSync(stackDir)) { lastErr = ''; break; }
				lastErr = lastErr || 'Directory still exists after deletion attempt';
				await new Promise((r) => setTimeout(r, 200));
			}
			if (lastErr) {
				console.error(`Failed to delete stack directory: ${lastErr}`);
				// A residual dir under Dockhand's own stacks tree blocks nothing when the
				// caller forced removal: the containers are gone and a same-name recreate
				// re-clones over it (syncGitStack rmSyncs the path first). So it is a
				// warning under force, and only a hard failure (blocks recreate) otherwise.
				cleanupErrors.push(`${force ? 'directory-warning' : 'directory'}: ${lastErr}`);
			}
		}

		try {
			await deleteStackSource(stackName, envId);
		} catch (err: any) {
			cleanupErrors.push(`stack source: ${err.message}`);
		}

		try {
			await deleteStackEnvVars(stackName, envId);
		} catch (err: any) {
			cleanupErrors.push(`env vars: ${err.message}`);
		}

		// If git stack, clean up the git stack record and its clone. The clone is Dockhand's
		// own copy of the repository, not the stack's files, so it goes with the record;
		// a new stack with the same name must not inherit its history.
		try {
			const gitStack = await getGitStackByName(stackName, envId);
			if (gitStack) {
				await deleteGitStack(gitStack.id);
				await deleteGitStackFiles(gitStack.id, gitStack.stackName, gitStack.environmentId);
			}
			// Also cleanup any orphaned git stacks with NULL environment_id for this stack name
			if (envId !== undefined && envId !== null) {
				const orphanedGitStack = await getGitStackByName(stackName, null);
				if (orphanedGitStack) {
					await deleteGitStack(orphanedGitStack.id);
					await deleteGitStackFiles(orphanedGitStack.id, orphanedGitStack.stackName, orphanedGitStack.environmentId);
				}
			}
		} catch (err: any) {
			cleanupErrors.push(`git stack: ${err.message}`);
		}

		// Check if directory deletion failed - this blocks stack recreation
		const directoryError = cleanupErrors.find(e => e.startsWith('directory:'));
		if (directoryError) {
			return {
				success: false,
				error: `Stack containers stopped but directory cleanup failed (${directoryError}). Cannot recreate stack with same name until directory is manually removed.`
			};
		}

		// Return success with optional cleanup warnings for non-critical errors
		const output = cleanupErrors.length > 0
			? `Stack "${stackName}" removed with cleanup warnings: ${cleanupErrors.join('; ')}`
			: `Stack "${stackName}" removed successfully`;

		return { success: true, output, warning: downWarning };
	});
}

/**
 * Fire stack_deployed / stack_deploy_failed. deployStack() calls it for every deploy, and
 * git.ts for a git deploy that fails before deployStack runs. For a git deploy it skips the
 * channels that get git_sync_success / git_sync_failed. Best-effort: never changes the outcome.
 */
export async function notifyStackDeploy(
	name: string,
	envId: number | null | undefined,
	result: { success: boolean; error?: string },
	isGitDeploy = false
): Promise<void> {
	const eventType = result.success ? 'stack_deployed' : 'stack_deploy_failed';
	const gitSyncEvent = result.success ? 'git_sync_success' : 'git_sync_failed';
	const coveredBy = isGitDeploy ? gitSyncEvent : undefined;
	try {
		await sendEventNotification(eventType, {
			title: result.success ? 'Stack deployed' : 'Stack deploy failed',
			message: result.success
				? `Stack "${name}" deployed successfully`
				: `Stack "${name}" deploy failed: ${result.error || 'unknown error'}`,
			type: result.success ? 'success' : 'error'
		}, envId ?? undefined, coveredBy);
	} catch (error) {
		// Logged only: a notification never changes the deploy outcome.
		console.error(`[Stack:${name}] ${eventType} notification failed:`, error instanceof Error ? error.message : String(error));
	}
}

/**
 * After a pulled stack redeploy, clear the dashboard "pending update" rows for this
 * stack's containers now on the newest local image (#1311). Fire-and-forget: fully
 * wrapped so nothing here can affect the already-succeeded deploy; only DELETEs rows.
 */
async function reconcileStackPendingUpdates(stackName: string, envId: number): Promise<void> {
	try {
		const pending = await getPendingContainerUpdates(envId);
		if (!pending || pending.length === 0) return;

		const { listContainers, getImageIdByTag } = await import('./docker.js');
		const containers = await listContainers(true, envId);
		const live = containers.map((c) => ({
			name: c.name,
			imageId: c.imageId,
			project: c.labels?.['com.docker.compose.project']
		}));

		// Resolve each distinct pending tag to its newest local image id once.
		const tagCache = new Map<string, string | null>();
		for (const p of pending) {
			if (!tagCache.has(p.currentImage)) {
				try {
					tagCache.set(p.currentImage, await getImageIdByTag(p.currentImage, envId));
				} catch {
					tagCache.set(p.currentImage, null); // unresolvable → keep (fail-safe)
				}
			}
		}

		const toClear = pendingRowsToClear(pending, live, (tag) => tagCache.get(tag) ?? null, stackName);
		for (const id of toClear) {
			await removePendingContainerUpdate(envId, id).catch(() => {});
		}
	} catch {
		// Never let update-badge cleanup affect a deploy that already succeeded.
	}
}

/**
 * Deploy a stack (create or update)
 * Uses stack locking to prevent concurrent deployments.
 */
export async function deployStack(options: DeployStackOptions): Promise<StackOperationResult> {
	const { name, compose, envId, sourceDir, forceRecreate, build, noBuildCache, pullBase, pullPolicy, composePath, envPath, composeFileName, envFileName, filesToDelete, isGitDeploy, onLine } = options;
	const logPrefix = `[Stack:${name}]`;

	console.log(`${logPrefix} ========================================`);
	console.log(`${logPrefix} DEPLOY STACK START`);
	console.log(`${logPrefix} ========================================`);
	console.log(`${logPrefix} Environment ID:`, envId ?? '(none - local)');
	console.log(`${logPrefix} Force recreate:`, forceRecreate ?? false);
	console.log(`${logPrefix} Source directory:`, sourceDir ?? '(none)');
	console.log(`${logPrefix} Custom compose path:`, composePath ?? '(none)');
	console.log(`${logPrefix} Custom env path:`, envPath ?? '(none)');
	console.log(`${logPrefix} Compose filename:`, composeFileName ?? '(none)');
	console.log(`${logPrefix} Env filename:`, envFileName ?? '(none)');

	// Validate stack name - Docker Compose requires lowercase alphanumeric, hyphens, underscores
	// Must also start with a letter or number
	if (!isValidStackName(name)) {
		console.log(`${logPrefix} ERROR: Invalid stack name format`);
		const invalid = {
			success: false,
			output: '',
			error: 'Stack name must be lowercase, start with a letter or number, and contain only letters, numbers, hyphens, and underscores'
		};
		await notifyStackDeploy(name, envId, invalid, isGitDeploy);
		return invalid;
	}

	try {
	return await withStackLock(name, async () => {
		// Determine working directory: use custom composePath directory if provided,
		// otherwise fall back to internal stack directory
		let workingDir: string;
		let actualComposePath: string | undefined;
		let actualEnvPath: string | undefined = envPath; // Start with provided envPath (for adopted stacks)
		let stackFiles: Record<string, string> | undefined;
		let stackFileModes: Record<string, number> | undefined;
		let stackFilesSkipped: string[] | undefined;
		let localDeletionResult: DeletionApplyResult | undefined;

		if (composePath) {
			// Adopted/imported stack: use the original compose file location
			// This ensures relative paths in the compose file resolve correctly
			// Files are NOT copied - we use them in-place at their original location
			workingDir = dirname(composePath);
			actualComposePath = composePath;
			console.log(`${logPrefix} Using custom compose path, workingDir:`, workingDir);
		} else if (sourceDir && existsSync(sourceDir)) {
			// Git stack: copy entire source directory to internal stack directory.
			const existingGitSource = await getStackSource(name, envId);
			if (!existingGitSource && await usesFlatLocalStacksDir(envId)) {
				const collisionError = await checkFlatLocalStackNameCollision(name, envId);
				if (collisionError) {
					console.log(`${logPrefix} ERROR: ${collisionError}`);
					const collision = { success: false, output: '', error: collisionError };
					await notifyStackDeploy(name, envId, collision, isGitDeploy);
					return collision;
				}
			}
			workingDir = await getStackDir(name, envId);

			// Set actualComposePath using the provided compose filename from git stack config
			if (composeFileName) {
				actualComposePath = join(workingDir, composeFileName);
				console.log(`${logPrefix} Using compose filename from git config:`, composeFileName);
			} else {
				// Detect compose file in source directory
				const composeNames = ['docker-compose.yaml', 'docker-compose.yml', 'compose.yaml', 'compose.yml'];
				for (const cn of composeNames) {
					if (existsSync(join(sourceDir, cn))) {
						actualComposePath = join(workingDir, cn);
						console.log(`${logPrefix} Detected compose file:`, cn);
						break;
					}
				}
			}

			// Set actualEnvPath using the provided env filename from git stack config
			// Only if envFileName is provided (env file is optional for git stacks)
			if (envFileName) {
				actualEnvPath = join(workingDir, envFileName);
				console.log(`${logPrefix} Using env filename from git config:`, envFileName);
				console.log(`${logPrefix} Actual env path will be:`, actualEnvPath);
			}

			// Only a Hawser agent needs the tree in memory; a local deploy runs from the copy on
			// disk and needs just the source .env for variable resolution below.
			if (envId && isHawserConnection(await getEnvironment(envId))) {
				({ files: stackFiles, modes: stackFileModes, skipped: stackFilesSkipped } = await readDirFilesAsMap(sourceDir));
				console.log(`${logPrefix} Read ${Object.keys(stackFiles).length} files from source directory`);
				console.log(`${logPrefix} Files:`, Object.keys(stackFiles).join(', '));
			} else {
				const sourceEnv = join(sourceDir, '.env');
				if (existsSync(sourceEnv) && lstatSync(sourceEnv).isFile()) {
					stackFiles = { '.env': readFileSync(sourceEnv, 'utf-8') };
				}
			}

			// Copy git source files to stack directory (overlay, not replace).
			// Do NOT rmSync first — relative volume mounts (e.g., ./data) live here
			// and would be destroyed, causing data loss (#831).
			console.log(`${logPrefix} Copying source directory to stack directory...`);
			mkdirSync(workingDir, { recursive: true });
			// Links are copied verbatim so a relative one stays relative: resolving it
			// writes an absolute path into the clone, and the next deploy then finds the
			// destination link resolving onto its own source and cp refuses the copy.
			// judgeSymlink names the three shapes that cannot be carried; each is dropped
			// and reported, since a file the stack does not get should not be a mystery.
			const refused: string[] = [];
			cpSync(sourceDir, workingDir, {
				recursive: true,
				force: true,
				verbatimSymlinks: true,
				filter: (src) => {
					if (src.includes('/.git/') || src.endsWith('/.git')) return false;
					let target: string;
					try {
						if (!lstatSync(src).isSymbolicLink()) return true;
						target = readlinkSync(src);
					} catch {
						// Unreadable means it is not a link we can judge; let cp decide.
						return true;
					}
					const verdict = judgeSymlink(src, target, sourceDir, existsSync);
					if (verdict.kind === 'refuse') {
						refused.push(`  ${relative(sourceDir, src)} -> ${target} (skipped: ${verdict.reason})`);
						return false;
					}
					return true;
				}
			});
			if (refused.length > 0) {
				console.log(`${logPrefix} Skipped ${refused.length} symlink(s):`);
				for (const line of refused) console.log(`${logPrefix} ${line}`);
				onLine?.(`Skipped ${refused.length} symlink(s):`);
				for (const line of refused) onLine?.(line);
			}
			console.log(`${logPrefix} Copied ${sourceDir} -> ${workingDir}`);

			// Git deletion sync (#966): remove files that were deleted from the
			// repository. The list is manifest entries absent from the new clone;
			// the applier re-verifies containment + content hash per file, so
			// volume data and locally modified files are never touched.
			if (filesToDelete && filesToDelete.length > 0) {
				localDeletionResult = applyFileDeletions(workingDir, filesToDelete);
				for (const path of localDeletionResult.deleted) {
					console.log(`${logPrefix} Removed "${path}" — deleted from the repository`);
				}
				for (const skip of localDeletionResult.skipped) {
					if (skip.reason === 'already-absent') continue;
					console.warn(`${logPrefix} Kept "${skip.path}" — ${skipReasonMessage(skip.reason)}`);
				}
			}
		} else {
			// Internal stack: check if a custom path exists in DB (adopted/imported stacks)
			const source = await getStackSource(name, envId);
			if (source?.composePath) {
				workingDir = dirname(source.composePath);
				actualComposePath = source.composePath;
				// envPath: a real path is used as-is; null/undefined (unset) falls back to
				// the .env beside the compose file so its content (e.g. a bulk secret
				// selector) still reaches resolveProviderEnvVars - same as the default-path
				// branch below. An empty string means the user chose NO env file, so honor
				// that and read none. Without the fallback, an internal stack whose
				// composePath is now stored (#1515) but has an unset envPath would skip the
				// .env entirely.
				if (source.envPath) {
					actualEnvPath = source.envPath;
				} else if (source.envPath == null) {
					actualEnvPath = join(workingDir, '.env');
				}
				// source.envPath === '' -> leave actualEnvPath undefined (no env file)
				console.log(`${logPrefix} Using custom path from DB:`, workingDir);
			} else {
				// Default: compose file should already exist (written by saveStackComposeFile)
				if (await usesFlatLocalStacksDir(envId)) {
					const existing = await getStackSource(name, envId);
					if (!existing) {
						const collisionError = await checkFlatLocalStackNameCollision(name, envId);
						if (collisionError) {
							console.log(`${logPrefix} ERROR: ${collisionError}`);
							const collision = { success: false, output: '', error: collisionError };
							await notifyStackDeploy(name, envId, collision, isGitDeploy);
							return collision;
						}
					}
				}
				workingDir = await getStackDir(name, envId);
				// Point at the default .env in the stack dir so its content (e.g. a
				// bulk secret selector) reaches resolveProviderEnvVars below.
				actualEnvPath = join(workingDir, '.env');
				console.log(`${logPrefix} Using internal stack directory:`, workingDir);
			}

		}

		// For Hawser deployments: include compose and .env in stackFiles
		// Hawser writes files from the files map to disk at STACKS_DIR/{stackName}/
		if (!stackFiles) {
			stackFiles = {};
		}
		const composeFilename = actualComposePath ? basename(actualComposePath) : 'compose.yaml';
		if (!stackFiles[composeFilename]) {
			stackFiles[composeFilename] = compose;
			console.log(`${logPrefix} Added ${composeFilename} to stackFiles for Hawser (${compose.length} chars)`);
		}

		let envFileContent: string | undefined = stackFiles['.env'];
		if (!envFileContent && actualEnvPath && existsSync(actualEnvPath)) {
			try {
				envFileContent = readFileSync(actualEnvPath, 'utf-8');
				stackFiles['.env'] = envFileContent;
				console.log(`${logPrefix} Added .env to stackFiles for Hawser (${envFileContent.length} chars)`);
			} catch (err) {
				console.warn(`${logPrefix} Failed to read .env file at ${actualEnvPath}:`, err);
			}
		}

		console.log(`${logPrefix} Compose content length:`, compose.length, 'chars');
		console.debug(`${logPrefix} Compose content (full):\n${compose}`);

		// Fetch overrides and secrets from DB
		const initialDbNonSecretVars = await getNonSecretEnvVarsAsRecord(name, envId);
		const initialSecretVars = await getSecretEnvVarsAsRecord(name, envId);

		// A Git stack's configured env file is not necessarily the .env read above: a
		// repo can carry both, and only the configured one may be SOPS-encrypted.
		let configuredEnvFileContent: string | undefined;
		if (sourceDir && envFileName && actualEnvPath && existsSync(actualEnvPath)) {
			try {
				configuredEnvFileContent = readFileSync(actualEnvPath, 'utf-8');
			} catch (err) {
				console.warn(`${logPrefix} Failed to read env file at ${actualEnvPath}:`, err);
			}
		}

		// Add environment variables from 1Password
		const source = await getStackSource(name, envId);
		const { dbNonSecretVars, secretVars } = await resolveProviderEnvVars(
			initialDbNonSecretVars,
			initialSecretVars,
			logPrefix,
			source?.secretProviderId,
			envFileContent,
			{ stackName: name, envId },
			configuredEnvFileContent
		);
		console.log(`${logPrefix} DB non-secret override vars:`, Object.keys(dbNonSecretVars).length);
		console.log(`${logPrefix} DB secret vars:`, Object.keys(secretVars).length);

		// For git stacks (sourceDir provided), use the override file (.env.dockhand)
		// to layer editor overrides on top of the repo's .env file.
		// Only DB overrides go into .env.dockhand - repo values are already in the repo's env file.
		// For internal/adopted stacks, the .env file is already the editor's output,
		// so no override file is needed - only pass secrets for shell injection.
		const isGitStack = !!sourceDir;

		const cmdOptions: ComposeCommandOptions = {
			stackName: name,
			envId,
			forceRecreate,
			build,
			noBuildCache,
			pullBase: build && pullBase,
			pullPolicy,
			stackFiles,
			stackFileModes,
			stackFilesSkipped,
			workingDir,
			composePath: actualComposePath,
			envPath: actualEnvPath,
			useOverrideFile: isGitStack,
			// Pass compose filename for Hawser (extracted from path or provided explicitly)
			composeFileName: composeFileName || (actualComposePath ? basename(actualComposePath) : undefined),
			filesToDelete
		};
		const composeEnvVars = isGitStack ? dbNonSecretVars : undefined;

		const warn = (warning: string) => {
			console.warn(`${logPrefix} ${warning}`);
			onLine?.(warning);
		};
		console.log(`${logPrefix} Deploy plan: ${deployPlan(build, build && pullBase, noBuildCache, pullPolicy)}`);
		console.log(`${logPrefix} Calling executeComposeCommand...`);
		// `--no-cache` and `--pull` are `build` flags that `up` lacks, so either one builds in its own step.
		// A step the registry rate-limits (GHCR throttles when many stacks pull at once) is
		// retried with the update check's waits instead of failing the deploy.
		const retryRateLimited = <T extends StackOperationResult>(operation: string, step: () => Promise<T>) =>
			withComposeRateLimitRetry(step, { log: warn, label: `stack ${name} (${operation})` });
		const result = runsSeparateBuild(build, pullBase, noBuildCache)
			? await pullBuildThenUp(
					pullPolicy,
					// The Hawser agent's up has no --no-build and its pull takes no flags.
					(operation, opts) =>
						retryRateLimited(operation, () => executeComposeCommand(operation, stepOptions(cmdOptions, opts), compose, composeEnvVars, secretVars, onLine)),
					warn
				)
			: await pullThenUp(
					pullPolicy,
					(operation, upPullPolicy) =>
						retryRateLimited(operation, () => executeComposeCommand(operation, { ...cmdOptions, pullPolicy: upPullPolicy }, compose, composeEnvVars, secretVars, onLine)),
					warn
				);
		// F4 fix: `secretVars` here is POST-resolveProviderEnvVars (line ~3059 above) --
		// the same set executeComposeCommand just redacted streamed lines against. This
		// is the single call site inside deployStack(), so setting it here covers both
		// the local/direct compose path and the Hawser path uniformly. Callers (routes,
		// deployGitStack) feed this into their stack_deploy run recorder via
		// RunRecorder.addSecrets() before closing it -- see StackOperationResult's doc
		// comment and deploy-run-record.ts.
		attachResolvedSecrets(result, Object.values(secretVars));
		console.log(`${logPrefix} ========================================`);
		console.log(`${logPrefix} DEPLOY STACK RESULT`);
		console.log(`${logPrefix} ========================================`);
		console.log(`${logPrefix} Success:`, result.success);
		if (result.output) {
			console.log(`${logPrefix} Output:`, result.output);
		}
		if (result.error) {
			console.log(`${logPrefix} Error:`, result.error);
		}
		// Deletion result: the remote (Hawser) result is authoritative when present;
		// for local deployments the local applier's result is the truth.
		if (!result.deletion && localDeletionResult) {
			result.deletion = localDeletionResult;
		}
		// Fire stack_deployed / stack_deploy_failed. Every deploy path that gets this far
		// funnels through here; the early returns above notify on their own. A git deploy
		// skips the channels that get its git_sync_* event instead.
		await notifyStackDeploy(name, envId, result, isGitDeploy);

		// Clear stale pending-update badges (#1311). Fire-and-forget with a timeout so a
		// slow Docker API can't delay or affect the already-succeeded deploy.
		if (result.success && pullPolicy && typeof envId === 'number') {
			const envIdNum = envId;
			void Promise.race([
				reconcileStackPendingUpdates(name, envIdNum),
				new Promise<void>((resolve) => setTimeout(resolve, 15000))
			]).catch(() => {});
		}
		return result;
	});
	} catch (error) {
		// A throw (secret provider, env file decryption, database) is a failed deploy too.
		await notifyStackDeploy(name, envId, { success: false, error: error instanceof Error ? error.message : String(error) }, isGitDeploy);
		throw error;
	}
}

/**
 * Pull images for a stack
 */
export async function pullStackImages(
	stackName: string,
	envId?: number | null
): Promise<{ success: boolean; output?: string; error?: string }> {
	const result = await requireComposeFile(stackName, envId);

	if (!result.success) {
		return {
			success: false,
			error: result.error || 'Compose file not found'
		};
	}

	return executeComposeCommand(
		'pull',
		{ stackName, envId, workingDir: result.stackDir, composePath: result.composePath, envPath: result.envPath },
		result.content!,
		result.nonSecretVars,
		result.secretVars
	);
}

/**
 * Pull image for a specific service within a stack using docker compose pull <service>.
 * This is the Compose-native approach to pulling images for auto-updates.
 *
 * @param stackName - The compose project name
 * @param serviceName - The service name to pull
 * @param envId - Optional environment ID
 * @returns Operation result
 */
export async function pullStackService(
	stackName: string,
	serviceName: string,
	envId?: number | null,
	composeConfigPath?: string
): Promise<StackOperationResult> {
	const result = await requireComposeFile(stackName, envId, composeConfigPath);

	if (!result.success) {
		return {
			success: false,
			error: result.error || `Compose file not found for stack "${stackName}"`
		};
	}

	return executeComposeCommand(
		'pull',
		{
			stackName,
			envId,
			workingDir: result.stackDir,
			composePath: result.composePath,
			envPath: result.envPath,
			serviceName
		},
		result.content!,
		result.nonSecretVars,
		result.secretVars
	);
}

/**
 * Update a specific service within a stack using docker compose up -d --no-deps.
 * Docker Compose detects image changes naturally (the image is pulled beforehand),
 * so --force-recreate is not needed and can cause permission issues on bind mounts.
 * This preserves all compose configuration (static IPs, network aliases, etc.) while only
 * recreating the specified service when its image has changed.
 *
 * @param stackName - The compose project name
 * @param serviceName - The service name to update
 * @param envId - Optional environment ID
 * @returns Operation result
 */
export async function updateStackService(
	stackName: string,
	serviceName: string,
	envId?: number | null,
	composeConfigPath?: string
): Promise<StackOperationResult> {
	const result = await requireComposeFile(stackName, envId, composeConfigPath);

	if (!result.success) {
		return {
			success: false,
			error: result.error || `Compose file not found for stack "${stackName}"`
		};
	}

	await applyProviderSecretsToComposeResult(result, stackName, envId, `[Stack:${stackName}]`);

	// Don't use forceRecreate - Docker Compose will detect the image change
	// naturally since the image was already pulled before this function is called.
	// Using forceRecreate can cause permission issues on bind mounts.
	// This matches the behavior of: docker compose pull && docker compose up -d
	return executeComposeCommand(
		'up',
		{
			stackName,
			envId,
			workingDir: result.stackDir,
			composePath: result.composePath,
			envPath: result.envPath,
			serviceName
		},
		result.content!,
		result.nonSecretVars,
		result.secretVars
	);
}

// =============================================================================
// ENVIRONMENT VARIABLE HELPERS
// =============================================================================

/**
 * Save environment variables for a stack to the database (for secret tracking)
 */
export async function saveStackEnvVarsToDb(
	stackName: string,
	variables: { key: string; value: string; isSecret?: boolean }[],
	envId?: number | null
): Promise<void> {
	await setStackEnvVars(stackName, envId ?? null, variables);
}

/**
 * Write environment variables to the .env file on disk (simple key=value format)
 *
 * WARNING: This generates a simple key=value file WITHOUT comments or formatting.
 * ONLY use during initial stack CREATION when no .env file exists.
 *
 * For EDITS, use PUT /api/stacks/[name]/env/raw which preserves the raw content
 * including all comments, formatting, and structure.
 */
export async function writeStackEnvFile(
	stackName: string,
	variables: { key: string; value: string; isSecret?: boolean }[],
	envId?: number | null,
	customEnvPath?: string
): Promise<void> {
	if (customEnvPath) {
		const v = await validateStackPath(customEnvPath);
		if (!v.ok) throw new Error(v.error || 'Invalid env path');
	}
	let envFilePath: string;
	if (customEnvPath) {
		envFilePath = customEnvPath;
	} else {
		// Check if stack has a custom path in DB
		const source = await getStackSource(stackName, envId);
		if (source?.envPath) {
			envFilePath = source.envPath;
		} else if (source?.composePath) {
			// Derive env path from custom compose path location
			envFilePath = join(dirname(source.composePath), '.env');
		} else {
			// Fall back to default location
			envFilePath = join(await findStackDir(stackName, envId) || await getStackDir(stackName, envId), '.env');
		}
	}

	// The derived path (stored, or the .env beside the compose file) can be a link into a
	// protected location; it is checked here, where it is finally known.
	if (isForbiddenStackPath(envFilePath)) throw new Error('Path is not allowed');
	// Ensure parent directory exists
	const dir = dirname(envFilePath);
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}

	// SECURITY: Only write non-secret variables to .env file
	// Secrets are stored in DB and injected via shell environment at runtime
	const rawContent = variables
		.filter(v => v.key?.trim() && !v.isSecret)
		.map(v => `${v.key.trim()}=${v.value}`)
		.join('\n') + '\n';

	writeFileSync(envFilePath, rawContent);
}

/**
 * Write raw environment content directly to the .env file (preserves comments/formatting)
 *
 * NOTE: Raw content should NOT contain secrets. Secrets are managed via the form view,
 * stored in DB, and injected via shell environment at runtime.
 */
export async function writeRawStackEnvFile(
	stackName: string,
	rawContent: string,
	envId?: number | null,
	customEnvPath?: string
): Promise<void> {
	if (customEnvPath) {
		const v = await validateStackPath(customEnvPath);
		if (!v.ok) throw new Error(v.error || 'Invalid env path');
	}
	let envFilePath: string;
	if (customEnvPath) {
		envFilePath = customEnvPath;
	} else {
		// Check if stack has a custom path in DB
		const source = await getStackSource(stackName, envId);
		if (source?.envPath) {
			envFilePath = source.envPath;
		} else if (source?.composePath) {
			// Derive env path from custom compose path location
			envFilePath = join(dirname(source.composePath), '.env');
		} else {
			// Fall back to default location
			envFilePath = join(await findStackDir(stackName, envId) || await getStackDir(stackName, envId), '.env');
		}
	}

	// The derived path (stored, or the .env beside the compose file) can be a link into a
	// protected location; it is checked here, where it is finally known.
	if (isForbiddenStackPath(envFilePath)) throw new Error('Path is not allowed');
	// Ensure parent directory exists
	const dir = dirname(envFilePath);
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}

	writeFileSync(envFilePath, rawContent);
}

/**
 * Save environment variables for a stack (both to database and .env file)
 *
 * WARNING: Only use during initial stack CREATION - this generates a simple
 * key=value file that does NOT preserve comments or formatting.
 *
 * For EDITS, the StackModal saves to:
 * - PUT /api/stacks/[name]/env/raw (preserves raw content with comments)
 * - PUT /api/stacks/[name]/env (updates secret flags in DB only)
 */
export async function saveStackEnvVars(
	stackName: string,
	variables: { key: string; value: string; isSecret?: boolean }[],
	envId?: number | null,
	customEnvPath?: string
): Promise<void> {
	// Save to database for secret tracking
	await saveStackEnvVarsToDb(stackName, variables, envId);
	// Write .env file to disk for Docker Compose
	await writeStackEnvFile(stackName, variables, envId, customEnvPath);
}

// =============================================================================
// SECRET PROVIDER INJECTION (deploy-time)
// =============================================================================
// Resolves secrets from the stack's bound secret provider at deploy time and
// merges them into the vars handed to `docker compose`. Two modes, depending on
// what the provider supports:
//   - bulk pull: a whole environment / path of secrets, triggered by a selector
//     variable (OP_ENVIRONMENT_ID for 1Password back-compat, or the generic
//     DOCKHAND_SECRET_SELECTOR for any bulk-capable provider).
//   - inline references: values the provider recognises as references (e.g.
//     1Password op://...), resolved in place.
// The bound provider decides what a reference is and how to resolve it; nothing
// here is 1Password-specific. Non-secret behaviour is untouched.

interface EnrichedEnvVars {
	dbNonSecretVars: Record<string, string>;
	secretVars: Record<string, string>;
	// Names (no values) of secret keys pulled/resolved from the bound provider this
	// deploy - bulk keys and inline refs promoted to secrets. Container inspect masks
	// these; they are not in stack_env_vars, so getSecretKeysToMask can't see them.
	injectedProviderKeys: string[];
}

// Variable names that trigger a bulk pull. OP_ENVIRONMENT_ID is retained for
// backward compatibility with the original 1Password integration.
const BULK_SELECTOR_VARS = ['DOCKHAND_SECRET_SELECTOR', 'OP_ENVIRONMENT_ID'];

async function resolveProviderEnvVars(
	dbNonSecretVars: Record<string, string>,
	secretVars: Record<string, string>,
	logPrefix: string,
	secretProviderId?: number | null,
	stackEnvFileContent?: string,
	persistTo?: { stackName: string; envId: number | null | undefined },
	// A Git stack's configured env file when it is not the .env read above (e.g.
	// secrets.sops.env). Only consulted for whole-file decryption.
	configuredEnvFileContent?: string
): Promise<EnrichedEnvVars> {
	const envFileVars = stackEnvFileContent ? parseEnvFileContent(stackEnvFileContent) : {};

	// Keys already present as DB secrets on entry; anything in secretVars beyond
	// these at the end is provider-injected (bulk pull or promoted inline ref).
	const dbSecretKeysOnEntry = new Set(Object.keys(secretVars));
	const injectedProviderKeys = (): string[] =>
		Object.keys(secretVars).filter((k) => !dbSecretKeysOnEntry.has(k));

	// Persist the provider-injected key NAMES (no values) so container inspect can
	// mask them. Done HERE, the single resolution choke point, so no caller can
	// forget it (the primary deployStack path used to). Best-effort: a persist
	// failure must never block a deploy.
	const persistInjectedKeys = async () => {
		if (!persistTo) return;
		try {
			await setStackInjectedSecretKeys(persistTo.stackName, persistTo.envId, injectedProviderKeys());
		} catch (err) {
			console.warn(`${logPrefix} Failed to persist injected secret key names:`, err);
		}
	};

	const providerRow = secretProviderId ? await getSecretProviderById(secretProviderId) : undefined;
	const provider = providerRow ? getProvider(providerRow.type) : undefined;

	// --- Encrypted env file (SOPS) -------------------------------------------
	// A provider that decrypts whole env files gets the stack's env file(s) when
	// they are in its format; see mergeDecryptedEnvFile for the precedence. Compose
	// reads `--env-file .env` before the configured file and the later one wins, so
	// the configured file is merged first (the first merged wins), and a key a
	// later-read plain file defines is left to that file rather than overridden
	// from the shell.
	const envFiles = [configuredEnvFileContent, stackEnvFileContent].filter(
		(content, i, all): content is string => !!content && all.indexOf(content) === i
	);
	if (envFiles.some(isSopsDotenv)) {
		if (!providerRow || !provider?.decryptEnvFile) {
			console.warn(`${logPrefix} The env file is SOPS-encrypted but no SOPS secret provider is bound to this stack; its values stay encrypted`);
		} else {
			const definedByPlainFile = new Set<string>();
			for (const content of envFiles) {
				if (!isSopsDotenv(content)) {
					for (const key of envFileKeys(content)) definedByPlainFile.add(key);
					continue;
				}
				let decrypted: Record<string, string>;
				try {
					decrypted = await provider.decryptEnvFile(providerRow.config, content, logPrefix);
				} catch (e: unknown) {
					const msg = e instanceof Error ? e.message : String(e);
					throw new Error(`Failed to decrypt the env file: ${msg}`);
				}
				for (const key of definedByPlainFile) delete decrypted[key];
				const injected = mergeDecryptedEnvFile(decrypted, dbNonSecretVars, secretVars);
				console.log(`${logPrefix} ${provider.label} decrypted ${injected} secret(s) from the env file`);
			}
		}
	}

	// --- Bulk pull (environment / path) --------------------------------------
	// Priority: secrets > DB non-secrets > .env file (each overrides the previous)
	let selector: string | undefined;
	let selectorVar: string | undefined;
	for (const name of BULK_SELECTOR_VARS) {
		const v = secretVars[name] ?? dbNonSecretVars[name] ?? envFileVars[name];
		if (v) {
			selector = v;
			selectorVar = name;
			break;
		}
	}
	if (selector && selectorVar) {
		try {
			if (providerRow && provider?.supportsBulk) {
				// Strip the selector var from the values passed to the stack
				delete secretVars[selectorVar];
				delete dbNonSecretVars[selectorVar];

				console.log(`${logPrefix} Resolving bulk selector via "${providerRow.name}" (${provider.label})`);
				const bulkVars = await provider.resolveBulk(providerRow.config, selector);
				console.log(`${logPrefix} ${provider.label} injected ${Object.keys(bulkVars).length} secret(s)`);

				// Bulk values merged underneath, with explicit DB secrets keeping priority
				secretVars = Object.assign(bulkVars, secretVars);
			} else if (!providerRow) {
				console.warn(`${logPrefix} ${selectorVar} is set but no secret provider is bound to this stack`);
			} else if (!provider) {
				console.warn(`${logPrefix} ${selectorVar} is set but bound provider type "${providerRow.type}" is not registered`);
			} else {
				console.warn(`${logPrefix} ${selectorVar} is set but provider "${providerRow.name}" (${provider.label}) does not support bulk pull`);
			}
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			throw new Error(`Failed to load secrets from provider: ${msg}`);
		}
	}

	// --- Inline references ----------------------------------------------------
	// Only providers that support inline references detect any here.
	const isRef = (value: unknown): value is string =>
		provider?.supportsReferences ? provider.isReference(value) : false;
	// The canonical reference string for lookup: surrounding quotes stripped so a value
	// pasted straight from 1Password's "Copy Secret Reference" (which includes quotes)
	// resolves the same as the bare op://... form (#1521). The STORED value is untouched.
	const normalizeRef = (value: string): string => stripSurroundingQuotes(value);

	const envFileRefs = new Map<string, string>();
	for (const [key, value] of Object.entries(envFileVars)) {
		if (isRef(value)) {
			envFileRefs.set(key, normalizeRef(value));
		}
	}

	const refs = new Set<string>();
	for (const value of Object.values(dbNonSecretVars)) {
		if (isRef(value)) refs.add(normalizeRef(value));
	}
	for (const value of Object.values(secretVars)) {
		if (isRef(value)) refs.add(normalizeRef(value));
	}
	for (const ref of envFileRefs.values()) refs.add(ref);

	if (refs.size === 0) {
		await persistInjectedKeys();
		return { dbNonSecretVars, secretVars, injectedProviderKeys: injectedProviderKeys() };
	}

	if (!providerRow || !provider) {
		console.warn(`${logPrefix} Found ${refs.size} reference(s) but no usable secret provider is bound to this stack; leaving them as literals`);
		await persistInjectedKeys();
		return { dbNonSecretVars, secretVars, injectedProviderKeys: injectedProviderKeys() };
	}

	let refMap: Map<string, string>;
	try {
		refMap = await provider.resolveSecretReferences(providerRow.config, Array.from(refs), logPrefix);
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		throw new Error(`Failed to resolve secret references: ${msg}`);
	}

	let promotedFromDb = 0;
	for (const [key, value] of Object.entries(dbNonSecretVars)) {
		if (isRef(value)) {
			const resolved = refMap.get(normalizeRef(value));
			if (resolved !== undefined) {
				delete dbNonSecretVars[key];
				secretVars[key] = resolved;
				promotedFromDb++;
			}
		}
	}
	for (const [key, value] of Object.entries(secretVars)) {
		if (isRef(value)) {
			const resolved = refMap.get(normalizeRef(value));
			if (resolved !== undefined) {
				secretVars[key] = resolved;
			}
		}
	}

	let promotedFromEnvFile = 0;
	for (const [key, ref] of envFileRefs) {
		if (key in secretVars || key in dbNonSecretVars) continue;
		const resolved = refMap.get(ref);
		if (resolved !== undefined) {
			secretVars[key] = resolved;
			promotedFromEnvFile++;
		}
	}

	console.log(`${logPrefix} ${provider.label} resolved ${refMap.size}/${refs.size} reference(s) (promoted from DB: ${promotedFromDb}, from .env: ${promotedFromEnvFile})`);

	await persistInjectedKeys();
	return { dbNonSecretVars, secretVars, injectedProviderKeys: injectedProviderKeys() };
}

/** A git stack's configured env file inside its stack directory, when it is there. */
async function gitStackEnvFileOnDisk(stackName: string, envId?: number | null): Promise<string | null> {
	const source = await getStackSource(stackName, envId ?? undefined);
	const rel = source?.gitStack ? gitStackEnvFileRelPath(source.gitStack) : null;
	if (!rel) return null;
	const path = join(await getStackDir(stackName, envId), rel);
	return existsSync(path) ? path : null;
}

/**
 * A Git stack's configured env file (possibly SOPS-encrypted) as a deploy copied it
 * into `stackDir`, for the paths that otherwise only read the .env beside the
 * compose file (`alreadyReadPath`). Undefined when no provider is bound - only a
 * provider consumes it - or when there is no such file to read.
 */
function readConfiguredGitEnvFile(
	source: StackSourceWithRepo | null | undefined,
	stackDir: string,
	alreadyReadPath: string | null | undefined,
	logPrefix: string
): string | undefined {
	if (!source?.secretProviderId || !source.gitStack) return undefined;
	const rel = gitStackEnvFileRelPath(source.gitStack);
	if (!rel) return undefined;
	const path = join(stackDir, rel);
	if (path === alreadyReadPath || !existsSync(path)) return undefined;
	try {
		return readFileSync(path, 'utf-8');
	} catch (err) {
		console.warn(`${logPrefix} Failed to read env file at ${path}:`, err);
		return undefined;
	}
}

/**
 * Resolve the bound provider's secrets over a raw (nonSecretVars, secretVars) pair.
 * Returns the merged vars. bestEffort=true (lifecycle paths that must not be blocked by
 * an unreachable provider: stop/restart/down/remove) logs and returns the inputs
 * unchanged if the provider is down, so the op falls back to the on-disk/DB vars. The
 * single source of truth both the compose-result helper and removeStack use, so envPath
 * derivation cannot drift between them.
 */
async function resolveProviderVarsBestEffort(
	stackName: string,
	envId: number | null | undefined,
	nonSecretVars: Record<string, string>,
	secretVars: Record<string, string>,
	envPath: string | null | undefined,
	logPrefix: string,
	bestEffort = false
): Promise<{ nonSecretVars: Record<string, string>; secretVars: Record<string, string> }> {
	let envFileContent: string | undefined;
	if (envPath && existsSync(envPath) && !isForbiddenStackPath(envPath)) {
		try {
			envFileContent = readFileSync(envPath, 'utf-8');
		} catch (err) {
			console.warn(`${logPrefix} Failed to read .env at ${envPath}:`, err);
		}
	}

	try {
		const source = await getStackSource(stackName, envId ?? undefined);
		const configuredEnvFileContent = source?.gitStack
			? readConfiguredGitEnvFile(source, await getStackDir(stackName, envId), envPath, logPrefix)
			: undefined;
		const resolved = await resolveProviderEnvVars(
			{ ...nonSecretVars },
			{ ...secretVars },
			logPrefix,
			source?.secretProviderId,
			envFileContent,
			{ stackName, envId: envId ?? undefined },
			configuredEnvFileContent
		);
		return { nonSecretVars: resolved.dbNonSecretVars, secretVars: resolved.secretVars };
	} catch (err) {
		if (!bestEffort) throw err;
		console.warn(`${logPrefix} Provider secret resolution failed, proceeding without provider secrets:`, err);
		return { nonSecretVars, secretVars };
	}
}

/**
 * Resolve the bound provider's secrets for a compose result produced by
 * requireComposeFile(). Mutates result.secretVars / result.nonSecretVars in
 * place so callers can pass the result through to executeComposeCommand
 * without further plumbing.
 */
async function applyProviderSecretsToComposeResult(
	result: RequireComposeResult,
	stackName: string,
	envId: number | null | undefined,
	logPrefix: string,
	// Lifecycle paths that must not be blocked by an unreachable provider (stop/restart/
	// down/remove) pass bestEffort: a resolve error is logged and the compose command
	// proceeds with whatever vars are on disk/DB. Deploy paths (start/up) keep the throw.
	bestEffort = false
): Promise<void> {
	if (!result.success || !result.secretVars || !result.nonSecretVars) return;

	const resolved = await resolveProviderVarsBestEffort(
		stackName, envId, result.nonSecretVars, result.secretVars, result.dotEnvPath ?? result.envPath, logPrefix, bestEffort
	);
	result.nonSecretVars = resolved.nonSecretVars;
	result.secretVars = resolved.secretVars;
}

// =============================================================================
// RE-EXPORTS FOR BACKWARDS COMPATIBILITY
// =============================================================================

// These exports maintain API compatibility with code that imports from docker.ts
// They can be removed once all imports are updated

export type { StackOperationResult as CreateStackResult };
