import { createHash } from 'node:crypto';

/** Hash of a stack file's text as read from disk; a missing file hashes as ''. */
export function stackFileHash(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

/**
 * Compare a caller's `expectedHash` with the file on disk before a write. Absent means
 * no check (older clients and scripts keep working); anything but a string is invalid.
 */
export function checkExpectedHash(expected: unknown, currentContent: string): 'ok' | 'conflict' | 'invalid' {
	if (expected === undefined || expected === null) return 'ok';
	if (typeof expected !== 'string') return 'invalid';
	return expected === stackFileHash(currentContent) ? 'ok' : 'conflict';
}
