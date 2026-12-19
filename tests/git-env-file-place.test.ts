import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeEnvFileInSourceDir } from '../src/lib/server/git-env-file-place';
import { ADDITIONAL_ENV_FILE_NAME } from '../src/lib/server/git-stack-env-path';

let root: string;
let repo: string;
let outsideHost: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'env-place-'));
	repo = join(root, 'repo');
	outsideHost = join(root, 'host');
	mkdirSync(join(repo, 'shared'), { recursive: true });
	mkdirSync(join(repo, 'staging'), { recursive: true });
	mkdirSync(outsideHost);
	writeFileSync(join(repo, 'staging/staging.env'), 'STAGE=one\n');
	writeFileSync(join(repo, 'shared/inside.env'), 'IN=1\n');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('placeEnvFileInSourceDir', () => {
	test('an env file outside the copied directory is copied in under the fixed name', () => {
		const name = placeEnvFileInSourceDir(repo, join(repo, 'shared'), join(repo, 'staging/staging.env'), '[t]');
		expect(name).toBe(ADDITIONAL_ENV_FILE_NAME);
		expect(readFileSync(join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME), 'utf-8')).toBe('STAGE=one\n');
	});

	test('an env file inside the copied directory is used in place, nothing is written', () => {
		const name = placeEnvFileInSourceDir(repo, join(repo, 'shared'), join(repo, 'shared/inside.env'), '[t]');
		expect(name).toBe('inside.env');
		expect(existsSync(join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME))).toBe(false);
	});

	test('a committed link at the destination is replaced, its target is never written', () => {
		const canary = join(outsideHost, 'canary');
		writeFileSync(canary, 'untouched\n');
		symlinkSync(canary, join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME));
		placeEnvFileInSourceDir(repo, join(repo, 'shared'), join(repo, 'staging/staging.env'), '[t]');
		expect(readFileSync(canary, 'utf-8')).toBe('untouched\n');
		expect(lstatSync(join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME)).isSymbolicLink()).toBe(false);
		expect(readFileSync(join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME), 'utf-8')).toBe('STAGE=one\n');
	});

	test('a dangling committed link at the destination is replaced too', () => {
		const target = join(outsideHost, 'not-there-yet');
		symlinkSync(target, join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME));
		placeEnvFileInSourceDir(repo, join(repo, 'shared'), join(repo, 'staging/staging.env'), '[t]');
		expect(existsSync(target)).toBe(false);
	});

	test('a repository file with the same name is replaced by the configured env file', () => {
		writeFileSync(join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME), 'FROM_REPO=1\n');
		placeEnvFileInSourceDir(repo, join(repo, 'shared'), join(repo, 'staging/staging.env'), '[t]');
		expect(readFileSync(join(repo, 'shared', ADDITIONAL_ENV_FILE_NAME), 'utf-8')).toBe('STAGE=one\n');
	});

	test('a copied directory that is a link out of the repository is refused', () => {
		symlinkSync(outsideHost, join(repo, 'linked'));
		expect(() => placeEnvFileInSourceDir(repo, join(repo, 'linked'), join(repo, 'staging/staging.env'), '[t]')).toThrow();
		expect(existsSync(join(outsideHost, ADDITIONAL_ENV_FILE_NAME))).toBe(false);
	});

	test('a link inside the repository to another repository directory is allowed', () => {
		symlinkSync(join(repo, 'shared'), join(repo, 'alias'));
		expect(placeEnvFileInSourceDir(repo, join(repo, 'alias'), join(repo, 'staging/staging.env'), '[t]')).toBe(ADDITIONAL_ENV_FILE_NAME);
	});
});
