// Pure helpers for reviewing a git stack's pending changes (deployed commit vs branch tip).

import { posix } from 'node:path';
import { gitStackEnvFileRelPath, ADDITIONAL_ENV_FILE_NAME } from './git-stack-env-path';

export type ReviewFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface ReviewFileEntry {
	path: string;
	/** Previous path, for a rename. */
	oldPath?: string;
	status: ReviewFileStatus;
}

export interface ReviewCommit {
	sha: string;
	shortSha: string;
	author: string;
	date: string;
	subject: string;
}

type StackPaths = { contextDir?: string | null; composePath: string; envFilePath?: string | null };

// Repo-relative: no leading './' or '/', no trailing '/'.
const normPath = (p: string) => p.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');

/** The repo directory a deploy copies to the host: the context dir, else the compose file's directory; '' is the repo root. */
export function reviewBaseDir(stack: StackPaths): string {
	const composeDir = stack.composePath.includes('/') ? stack.composePath.slice(0, stack.composePath.lastIndexOf('/')) : '';
	const base = normPath((stack.contextDir ?? '').trim() || composeDir);
	return base === '.' ? '' : base;
}

/**
 * Repo-relative paths a git stack uses: its copied directory, the compose file and the
 * additional env file. A root directory means the whole repo, which makes the other entries redundant.
 */
export function reviewPathspecs(stack: StackPaths): string[] {
	const baseDir = reviewBaseDir(stack);
	if (baseDir === '') return ['.'];
	const paths = [baseDir];
	for (const raw of [stack.composePath, stack.envFilePath ?? '']) {
		const p = normPath(raw.trim());
		if (p && !p.startsWith(baseDir + '/') && !paths.includes(p)) paths.push(p);
	}
	return paths;
}

/**
 * The additional env file, repo-relative, when it lies outside the copied directory (the
 * deploy copies it in), else null. Same decision as the deploy's gitStackEnvFileRelPath.
 */
export function reviewEnvFileOutside(stack: StackPaths): string | null {
	if (gitStackEnvFileRelPath(stack) !== ADDITIONAL_ENV_FILE_NAME) return null;
	return posix.normalize(`/${(stack.envFilePath ?? '').trim()}`).replace(/^\/+/, '');
}

export interface HostFile {
	/** Path in the repository. */
	path: string;
	/** Path inside the stack directory on the host. */
	hostPath: string;
	size: number;
	executable: boolean;
	symlink: boolean;
}

/** Parses `git ls-tree -r -l --full-tree <commit> -- <baseDir>` into the files a deploy copies to the host. */
export function parseHostFiles(output: string, baseDir: string): HostFile[] {
	const prefix = baseDir ? baseDir + '/' : '';
	const files: HostFile[] = [];
	for (const line of output.split('\n')) {
		const tab = line.indexOf('\t');
		if (tab < 0) continue;
		const [mode, type, , size] = line.slice(0, tab).split(/\s+/);
		const path = line.slice(tab + 1);
		if (type !== 'blob' || (prefix && !path.startsWith(prefix))) continue;
		files.push({ path, hostPath: path.slice(prefix.length), size: Number(size) || 0, executable: mode === '100755', symlink: mode === '120000' });
	}
	return files;
}

/** Parses `git diff --name-status -M` output. */
export function parseNameStatus(output: string): ReviewFileEntry[] {
	const entries: ReviewFileEntry[] = [];
	for (const line of output.split('\n')) {
		if (!line.trim()) continue;
		const parts = line.split('\t');
		const code = parts[0]?.charAt(0);
		if (code === 'R' && parts.length >= 3) {
			entries.push({ status: 'renamed', oldPath: parts[1], path: parts[2] });
		} else if (code === 'A' && parts[1]) {
			entries.push({ status: 'added', path: parts[1] });
		} else if (code === 'D' && parts[1]) {
			entries.push({ status: 'deleted', path: parts[1] });
		} else if ((code === 'M' || code === 'T' || code === 'C') && parts[1]) {
			entries.push({ status: 'modified', path: parts[parts.length - 1] });
		}
	}
	return entries;
}

export const LOG_FORMAT = '%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e';

/** Parses `git log --format=LOG_FORMAT` output. */
export function parseLog(output: string): ReviewCommit[] {
	return output
		.split('\x1e')
		.map((r) => r.trim())
		.filter(Boolean)
		.map((r) => {
			const [sha, shortSha, author, date, subject] = r.split('\x1f');
			return { sha, shortSha, author, date, subject: subject ?? '' };
		})
		.filter((c) => /^[0-9a-f]{40}$/.test(c.sha));
}

/** Git's own heuristic: a NUL byte in the first 8000 bytes means binary. */
export function looksBinary(buf: Buffer): boolean {
	return buf.subarray(0, 8000).includes(0);
}

/** A commit reference a reviewed deploy may carry: 7 to 40 lowercase hex characters. */
export function isReviewedCommitRef(ref: unknown): ref is string {
	return typeof ref === 'string' && /^[0-9a-f]{7,40}$/.test(ref);
}

/**
 * Parses `git ls-remote <url> refs/heads/<branch>` output into the branch tip, or null
 * when the branch is missing or the output is not a ref line.
 */
export function parseRemoteHead(output: string, branch: string): string | null {
	for (const line of output.split('\n')) {
		const [sha, ref] = line.trim().split(/\s+/);
		if (ref === `refs/heads/${branch}` && /^[0-9a-f]{40}$/.test(sha ?? '')) return sha;
	}
	return null;
}
