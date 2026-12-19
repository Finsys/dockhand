import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { getGitStack, getGitRepository, getGitCredential, getEnvironment } from './db';
import { getStackDir, isHawserConnection } from './stacks';
import { execGit, buildGitEnv, buildRepoUrl, cleanGitError, getStackRepoPath, type GitEnv } from './git';
import { cleanupSshKey } from './git-ssh-key';
import { assertSafeGitRef } from './git-url-safety';
import { resolveStackBranch } from '../git-stack-branch';
import { parseManifest } from './git-deletions';
import { ADDITIONAL_ENV_FILE_NAME } from './git-stack-env-path';
import { reviewPathspecs, reviewBaseDir, reviewEnvFileOutside, parseNameStatus, parseLog, parseHostFiles, looksBinary, LOG_FORMAT, type ReviewFileEntry, type ReviewCommit, type HostFile } from './git-review-core';

// Git stack review: pending changes between the deployed commit and the branch tip.

const REVIEW_MAX_FILES = 200;
const REVIEW_MAX_FILE_BYTES = 1024 * 1024;
const REVIEW_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const REVIEW_MAX_COMMITS = 100;
const REVIEW_FETCH_TIMEOUT_MS = 120_000;

export interface GitStackReviewFile extends ReviewFileEntry {
	binary: boolean;
	tooLarge: boolean;
	oldContent: string | null;
	newContent: string | null;
}

export type GitStackReview =
	| { state: 'not-synced' | 'busy' }
	| { state: 'error'; error: string }
	| {
			state: 'up-to-date' | 'changes';
			branch: string;
			deployedCommit: string;
			availableCommit: string;
			paths: string[];
			/** Repo directory copied to the host, '' for the repo root. */
			baseDir: string;
			/** Stack directory on the Dockhand host: where compose runs for a local environment. */
			hostDir: string;
			/** Hawser environment name when an agent receives the files, else null (local). */
			agentEnvironment: string | null;
			/** Repo-relative compose file and additional env file (null when none). */
			composePath: string;
			envFilePath: string | null;
			/** Every file the branch tip puts in the stack directory. */
			hostFiles: HostFile[];
			/** Env file outside baseDir: copied into the stack directory as ADDITIONAL_ENV_FILE_NAME. */
			envFileOutside: string | null;
			commits: ReviewCommit[];
			files: GitStackReviewFile[];
			truncatedFiles: number;
	  };

async function readBlobAt(repoPath: string, commit: string, path: string, env: GitEnv): Promise<{ content: string | null; binary: boolean; tooLarge: boolean }> {
	const size = await execGit(['cat-file', '-s', `${commit}:${path}`], repoPath, env);
	if (size.code === 0 && Number(size.stdout.trim()) > REVIEW_MAX_FILE_BYTES) {
		return { content: null, binary: false, tooLarge: true };
	}
	const buf = await new Promise<Buffer | null>((resolvePromise) => {
		const proc = nodeSpawn('git', ['show', `${commit}:${path}`], { cwd: repoPath, env, stdio: ['ignore', 'pipe', 'ignore'] });
		const chunks: Buffer[] = [];
		proc.stdout?.on('data', (c: Buffer) => chunks.push(c));
		proc.on('error', () => resolvePromise(null));
		proc.on('close', (code) => resolvePromise(code === 0 ? Buffer.concat(chunks) : null));
	});
	if (!buf) return { content: null, binary: false, tooLarge: false };
	if (looksBinary(buf)) return { content: null, binary: true, tooLarge: false };
	return { content: buf.toString('utf-8'), binary: false, tooLarge: false };
}

/** The path as git names it: no leading '/' or './', no '..' segments. */
function repoRelative(p: string): string {
	return posix.normalize(`/${p.trim()}`).replace(/^\/+/, '');
}

/** Name of a Hawser environment (its agent writes the stack files on its own host), else null. */
async function agentEnvironmentName(environmentId: number | null): Promise<string | null> {
	if (!environmentId) return null;
	const env = await getEnvironment(environmentId);
	return env && isHawserConnection(env) ? env.name : null;
}

/**
 * Compares the deployed commit with the tip of the stack's branch, limited to the paths the
 * stack uses. Fetches into the existing clone without moving HEAD, so the next sync still
 * diffs from the deployed commit.
 */
export async function reviewGitStackChanges(stackId: number): Promise<GitStackReview> {
	const gitStack = await getGitStack(stackId);
	if (!gitStack) return { state: 'error', error: 'Git stack not found' };
	if (gitStack.syncStatus === 'syncing') return { state: 'busy' };
	const repo = await getGitRepository(gitStack.repositoryId);
	if (!repo) return { state: 'error', error: 'Repository not found' };

	const repoPath = await getStackRepoPath(stackId, gitStack.stackName, gitStack.environmentId);
	// A stack that never synced has no clone of its own; one left at its path is another repository.
	if (!gitStack.lastCommit || !existsSync(join(repoPath, '.git'))) return { state: 'not-synced' };

	const branch = resolveStackBranch(gitStack, repo);
	assertSafeGitRef(branch);
	const credential = repo.credentialId ? await getGitCredential(repo.credentialId) : null;
	const env = await buildGitEnv(credential);

	try {
		const head = (await execGit(['rev-parse', 'HEAD'], repoPath, env)).stdout.trim();
		// The last successful deploy's commit, when it is still in the clone; else the synced HEAD.
		const manifestCommit = parseManifest(gitStack.syncedFiles).commit;
		let deployedCommit = head;
		if (manifestCommit && /^[0-9a-f]{40}$/.test(manifestCommit)) {
			const exists = await execGit(['cat-file', '-e', `${manifestCommit}^{commit}`], repoPath, env);
			if (exists.code === 0) deployedCommit = manifestCommit;
		}

		// The repository's current URL, not the clone's origin, which can predate a URL or credential change.
		const fetch = await execGit(['fetch', '--filter=blob:none', buildRepoUrl(repo.url, credential), branch], repoPath, env, REVIEW_FETCH_TIMEOUT_MS);
		if (fetch.code !== 0) {
			return { state: 'error', error: fetch.timedOut ? 'Fetching the repository timed out' : cleanGitError(fetch.stderr, { authType: credential?.authType, url: repo.url }) };
		}
		const availableCommit = (await execGit(['rev-parse', 'FETCH_HEAD'], repoPath, env)).stdout.trim();
		if (!/^[0-9a-f]{40}$/.test(availableCommit)) return { state: 'error', error: 'Could not resolve the branch tip' };

		const paths = reviewPathspecs(gitStack);
		const baseDir = reviewBaseDir(gitStack);
		// A blobless clone fetches missing blobs lazily, one round trip each; a diff fetches them in one batch.
		for (const from of new Set([deployedCommit, head])) {
			if (from !== availableCommit) await execGit(['diff', '--numstat', from, availableCommit, '--', baseDir || '.', ...paths], repoPath, env, REVIEW_FETCH_TIMEOUT_MS);
		}
		const tree = await execGit(['-c', 'core.quotePath=false', 'ls-tree', '-r', '-l', '--full-tree', availableCommit, '--', baseDir || '.'], repoPath, env);
		if (tree.code !== 0) return { state: 'error', error: cleanGitError(tree.stderr) };
		// A deploy copies an env file outside the copied directory in under a fixed name.
		const envFileOutside = reviewEnvFileOutside(gitStack);
		const hostFiles = parseHostFiles(tree.stdout, baseDir);
		if (envFileOutside) {
			const envTree = await execGit(['-c', 'core.quotePath=false', 'ls-tree', '-l', '--full-tree', availableCommit, '--', envFileOutside], repoPath, env);
			hostFiles.push(...parseHostFiles(envTree.stdout, '').map((f) => ({ ...f, hostPath: ADDITIONAL_ENV_FILE_NAME })));
		}
		const base = {
			branch,
			deployedCommit,
			availableCommit,
			paths,
			baseDir,
			hostDir: await getStackDir(gitStack.stackName, gitStack.environmentId),
			agentEnvironment: await agentEnvironmentName(gitStack.environmentId),
			composePath: repoRelative(gitStack.composePath),
			envFilePath: gitStack.envFilePath?.trim() ? repoRelative(gitStack.envFilePath) : null,
			hostFiles,
			envFileOutside
		};
		if (availableCommit === deployedCommit) {
			return { state: 'up-to-date', ...base, commits: [], files: [], truncatedFiles: 0 };
		}

		const nameStatus = await execGit(['-c', 'core.quotePath=false', 'diff', '--name-status', '-M', deployedCommit, availableCommit, '--', ...paths], repoPath, env);
		if (nameStatus.code !== 0) return { state: 'error', error: cleanGitError(nameStatus.stderr) };
		const entries = parseNameStatus(nameStatus.stdout);

		const log = await execGit(['log', `--max-count=${REVIEW_MAX_COMMITS}`, `--format=${LOG_FORMAT}`, `${deployedCommit}..${availableCommit}`, '--', ...paths], repoPath, env);
		const commits = log.code === 0 ? parseLog(log.stdout) : [];

		const files: GitStackReviewFile[] = [];
		let budget = REVIEW_MAX_TOTAL_BYTES;
		for (const entry of entries.slice(0, REVIEW_MAX_FILES)) {
			if (budget <= 0) {
				files.push({ ...entry, binary: false, tooLarge: true, oldContent: null, newContent: null });
				continue;
			}
			const oldBlob = entry.status === 'added' ? null : await readBlobAt(repoPath, deployedCommit, entry.oldPath ?? entry.path, env);
			const newBlob = entry.status === 'deleted' ? null : await readBlobAt(repoPath, availableCommit, entry.path, env);
			budget -= (oldBlob?.content?.length ?? 0) + (newBlob?.content?.length ?? 0);
			files.push({
				...entry,
				binary: !!(oldBlob?.binary || newBlob?.binary),
				tooLarge: !!(oldBlob?.tooLarge || newBlob?.tooLarge),
				oldContent: oldBlob?.content ?? null,
				newContent: newBlob?.content ?? null
			});
		}

		return { state: files.length > 0 ? 'changes' : 'up-to-date', ...base, commits, files, truncatedFiles: Math.max(0, entries.length - REVIEW_MAX_FILES) };
	} catch (error) {
		return { state: 'error', error: error instanceof Error ? error.message : String(error) };
	} finally {
		cleanupSshKey(credential, env);
	}
}
