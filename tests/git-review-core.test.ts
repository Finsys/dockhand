import { describe, test, expect } from 'bun:test';
import { reviewPathspecs, parseNameStatus, parseLog, looksBinary, reviewBaseDir, parseHostFiles, reviewEnvFileOutside, isReviewedCommitRef, parseRemoteHead } from '../src/lib/server/git-review-core';

describe('reviewPathspecs', () => {
	test('context dir plus an env file outside it', () => {
		expect(reviewPathspecs({ contextDir: 'shared', composePath: 'shared/compose.yml', envFilePath: 'staging/staging.env' }))
			.toEqual(['shared', 'staging/staging.env']);
	});

	test('no context dir falls back to the compose file directory', () => {
		expect(reviewPathspecs({ contextDir: null, composePath: 'apps/web/compose.yml', envFilePath: 'apps/web/.env' }))
			.toEqual(['apps/web']);
	});

	test('a root context covers the whole repo', () => {
		expect(reviewPathspecs({ contextDir: '.', composePath: 'shared/compose.yml', envFilePath: 'staging/staging.env' })).toEqual(['.']);
		expect(reviewPathspecs({ contextDir: '', composePath: 'compose.yml' })).toEqual(['.']);
	});

	test('a compose file outside the context dir is added', () => {
		expect(reviewPathspecs({ contextDir: 'build', composePath: 'deploy/compose.yml' })).toEqual(['build', 'deploy/compose.yml']);
	});

	test('a sibling dir whose name starts like the context dir is not treated as inside it', () => {
		expect(reviewPathspecs({ contextDir: 'shared', composePath: 'shared/compose.yml', envFilePath: 'shared-prod/.env' }))
			.toEqual(['shared', 'shared-prod/.env']);
	});

	test('leading ./ and trailing slashes are normalized', () => {
		expect(reviewPathspecs({ contextDir: './shared/', composePath: './shared/compose.yml', envFilePath: './prod/prod.env' }))
			.toEqual(['shared', 'prod/prod.env']);
	});
});

describe('parseNameStatus', () => {
	test('a type change (file to symlink) and a copy count as modified', () => {
		expect(parseNameStatus('T\tshared/current\nC075\tshared/a.conf\tshared/b.conf\n')).toEqual([
			{ status: 'modified', path: 'shared/current' },
			{ status: 'modified', path: 'shared/b.conf' }
		]);
	});

	test('maps git codes to statuses', () => {
		const out = 'M\tshared/compose.yml\nA\tshared/new.conf\nD\tshared/old.conf\nR087\tshared/a.env\tshared/b.env\n';
		expect(parseNameStatus(out)).toEqual([
			{ status: 'modified', path: 'shared/compose.yml' },
			{ status: 'added', path: 'shared/new.conf' },
			{ status: 'deleted', path: 'shared/old.conf' },
			{ status: 'renamed', oldPath: 'shared/a.env', path: 'shared/b.env' }
		]);
	});

	test('empty output means no changes', () => {
		expect(parseNameStatus('')).toEqual([]);
		expect(parseNameStatus('\n')).toEqual([]);
	});
});

describe('parseLog', () => {
	test('parses records and keeps subjects with separators-like text', () => {
		const sha = 'a'.repeat(40);
		const out = `${sha}\x1faaaaaaa\x1fJan\x1f2026-12-09T10:00:00+01:00\x1fbump: image | tag\x1e\n`;
		expect(parseLog(out)).toEqual([{ sha, shortSha: 'aaaaaaa', author: 'Jan', date: '2026-12-09T10:00:00+01:00', subject: 'bump: image | tag' }]);
	});

	test('drops garbage records', () => {
		expect(parseLog('not-a-sha\x1fx\x1fy\x1fz\x1fs\x1e')).toEqual([]);
		expect(parseLog(`${'a'.repeat(39)}\x1fx\x1fy\x1fz\x1fs\x1e`)).toEqual([]);
	});

	test('several records as git log prints them, each followed by a newline', () => {
		const a = 'a'.repeat(40);
		const b = 'b'.repeat(40);
		const out = `${a}\x1faaaaaaa\x1fJan\x1f2026-12-09T10:00:00+01:00\x1fsecond\x1e\n${b}\x1fbbbbbbb\x1fEwa\x1f2026-12-08T09:00:00+01:00\x1ffirst\x1e\n`;
		expect(parseLog(out).map((c) => c.subject)).toEqual(['second', 'first']);
	});

});

describe('looksBinary', () => {
	test('NUL byte means binary', () => {
		expect(looksBinary(Buffer.from([0x89, 0x50, 0x00, 0x47]))).toBe(true);
		expect(looksBinary(Buffer.from('KEY=value\n'))).toBe(false);
	});
});

describe('reviewBaseDir', () => {
	test('context dir wins, else the compose directory, root is empty', () => {
		expect(reviewBaseDir({ contextDir: './shared/', composePath: 'shared/compose.yml' })).toBe('shared');
		expect(reviewBaseDir({ contextDir: null, composePath: 'apps/web/compose.yml' })).toBe('apps/web');
		expect(reviewBaseDir({ contextDir: '.', composePath: 'apps/web/compose.yml' })).toBe('');
		expect(reviewBaseDir({ contextDir: '', composePath: 'compose.yml' })).toBe('');
	});

	test('a leading slash is repo-relative, never an absolute path', () => {
		expect(reviewBaseDir({ contextDir: null, composePath: '/app/compose.yml' })).toBe('app');
		expect(reviewBaseDir({ contextDir: null, composePath: '/compose.yml' })).toBe('');
		expect(reviewBaseDir({ contextDir: null, composePath: '//app/compose.yml' })).toBe('app');
		expect(reviewBaseDir({ contextDir: null, composePath: '././app/compose.yml' })).toBe('app');
		expect(reviewPathspecs({ contextDir: null, composePath: '/app/compose.yml', envFilePath: '/app/.env' })).toEqual(['app']);
		expect(reviewPathspecs({ contextDir: null, composePath: '/app/compose.yml', envFilePath: '/other.env' })).toEqual(['app', 'other.env']);
	});
});

describe('parseHostFiles', () => {
	const out = [
		'100644 blob 1111111111111111111111111111111111111111     226\tshared/compose.yml',
		'100755 blob 2222222222222222222222222222222222222222      40\tshared/bin/entry.sh',
		'120000 blob 3333333333333333333333333333333333333333       9\tshared/current',
		'100644 blob 4444444444444444444444444444444444444444      20\tshared-prod/compose.yml',
		'160000 commit 5555555555555555555555555555555555555555       -\tshared/vendor',
		''
	].join('\n');

	test('maps repo paths to paths inside the stack directory', () => {
		const files = parseHostFiles(out, 'shared');
		expect(files.map((f) => f.hostPath)).toEqual(['compose.yml', 'bin/entry.sh', 'current']);
		expect(files[0]).toEqual({ path: 'shared/compose.yml', hostPath: 'compose.yml', size: 226, executable: false, symlink: false });
		expect(files[1].executable).toBe(true);
		expect(files[2].symlink).toBe(true);
		expect(files[2].executable).toBe(false);
		expect(files[0].executable).toBe(false);
	});

	test('a sibling directory with the same prefix and submodules are not copied', () => {
		expect(parseHostFiles(out, 'shared').some((f) => f.path.startsWith('shared-prod/'))).toBe(false);
		expect(parseHostFiles(out, 'shared').some((f) => f.path === 'shared/vendor')).toBe(false);
	});

	test('root base dir keeps every blob with its full path', () => {
		expect(parseHostFiles(out, '').map((f) => f.hostPath)).toContain('shared-prod/compose.yml');
	});
});

describe('reviewEnvFileOutside', () => {
	test('names the env file only when it lies outside the copied directory', () => {
		expect(reviewEnvFileOutside({ contextDir: 'shared', composePath: 'shared/compose.yml', envFilePath: ' ./staging/staging.env ' })).toBe('staging/staging.env');
		expect(reviewEnvFileOutside({ contextDir: 'shared', composePath: 'shared/compose.yml', envFilePath: 'shared/stage.env' })).toBeNull();
		expect(reviewEnvFileOutside({ contextDir: 'shared', composePath: 'shared/compose.yml', envFilePath: 'shared-prod/stage.env' })).toBe('shared-prod/stage.env');
		expect(reviewEnvFileOutside({ contextDir: '.', composePath: 'shared/compose.yml', envFilePath: 'staging/staging.env' })).toBeNull();
		expect(reviewEnvFileOutside({ contextDir: null, composePath: 'app/compose.yml', envFilePath: '.env' })).toBe('.env');
		expect(reviewEnvFileOutside({ contextDir: 'shared', composePath: 'shared/compose.yml', envFilePath: null })).toBeNull();
	});

	test('a leading slash or dot segments do not reach git as an absolute or wrong pathspec', () => {
		expect(reviewEnvFileOutside({ contextDir: 'app', composePath: 'app/c.yml', envFilePath: '/o.env' })).toBe('o.env');
		expect(reviewEnvFileOutside({ contextDir: 'app', composePath: 'app/c.yml', envFilePath: '/app/i.env' })).toBeNull();
		expect(reviewEnvFileOutside({ contextDir: 'app', composePath: 'app/c.yml', envFilePath: 'app/../o.env' })).toBe('o.env');
		expect(reviewEnvFileOutside({ contextDir: 'app/', composePath: 'app/c.yml', envFilePath: 'app/./i.env' })).toBeNull();
	});
});

describe('isReviewedCommitRef', () => {
	test('a short or full lowercase sha is accepted', () => {
		expect(isReviewedCommitRef('4f1fe9c')).toBe(true);
		expect(isReviewedCommitRef('a'.repeat(40))).toBe(true);
	});

	test('anything else is refused', () => {
		for (const bad of ['4f1fe9', 'a'.repeat(41), '4F1FE9C4E', 'HEAD', 'main', '4f1fe9c;rm', '', 123, null, undefined]) {
			expect(isReviewedCommitRef(bad)).toBe(false);
		}
	});
});

describe('parseRemoteHead', () => {
	const sha = 'b'.repeat(40);

	test('the line for the branch gives its tip', () => {
		expect(parseRemoteHead(`${sha}\trefs/heads/main\n`, 'main')).toBe(sha);
	});

	test('a branch whose name is a prefix of another is matched exactly', () => {
		const other = 'c'.repeat(40);
		expect(parseRemoteHead(`${other}\trefs/heads/main-old\n${sha}\trefs/heads/main\n`, 'main')).toBe(sha);
		expect(parseRemoteHead(`${other}\trefs/heads/main-old\n`, 'main')).toBeNull();
		expect(parseRemoteHead(`${other}\trefs/heads/old-main\n`, 'main')).toBeNull();
	});

	test('a missing branch or garbage output gives null', () => {
		expect(parseRemoteHead('', 'main')).toBeNull();
		expect(parseRemoteHead('fatal: repository not found', 'main')).toBeNull();
		expect(parseRemoteHead(`nothex\trefs/heads/main`, 'main')).toBeNull();
	});
});
