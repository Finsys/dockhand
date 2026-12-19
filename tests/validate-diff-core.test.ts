import { describe, test, expect } from 'bun:test';
import { compareFindings } from '../src/lib/utils/validate-diff-core';

const f = (ruleId: string, message: string, service?: string, line?: number) => ({ ruleId, message, service, line });

describe('compareFindings', () => {
	test('a finding that only moved to another line is neither new nor resolved', () => {
		const r = compareFindings([f('LATEST_TAG', 'web uses :latest', 'web', 3)], [f('LATEST_TAG', 'web uses :latest', 'web', 7)]);
		expect(r).toEqual({ introduced: [], resolved: [] });
	});

	test('new and removed findings are reported', () => {
		const before = [f('LATEST_TAG', 'web uses :latest', 'web'), f('PORT', 'port 80 clash', 'web')];
		const after = [f('LATEST_TAG', 'web uses :latest', 'web'), f('MISSING_VAR', 'STAGE_VAR is not set', 'web')];
		const r = compareFindings(before, after);
		expect(r.introduced.map((x) => x.ruleId)).toEqual(['MISSING_VAR']);
		expect(r.resolved.map((x) => x.ruleId)).toEqual(['PORT']);
	});

	test('the same finding on another service is a new one', () => {
		const r = compareFindings([f('LATEST_TAG', 'uses :latest', 'web')], [f('LATEST_TAG', 'uses :latest', 'web'), f('LATEST_TAG', 'uses :latest', 'db')]);
		expect(r.introduced.map((x) => x.service)).toEqual(['db']);
	});

	test('the service and the message are part of what makes a finding the same', () => {
		expect(compareFindings([f('LATEST_TAG', 'uses :latest', 'web')], [f('LATEST_TAG', 'uses :latest', 'db')]).introduced.map((x) => x.service)).toEqual(['db']);
		expect(compareFindings([f('MISSING_VAR', 'A is not set', 'web')], [f('MISSING_VAR', 'B is not set', 'web')]).introduced.map((x) => x.message)).toEqual(['B is not set']);
	});

	test('duplicates are counted', () => {
		const one = f('X', 'same', 'web');
		expect(compareFindings([one], [one, one]).introduced).toHaveLength(1);
		expect(compareFindings([one, one], [one]).resolved).toHaveLength(1);
	});

	test('everything is new for an added compose file, everything resolved for a deleted one', () => {
		const a = [f('A', 'a'), f('B', 'b')];
		expect(compareFindings([], a).introduced).toHaveLength(2);
		expect(compareFindings(a, []).resolved).toHaveLength(2);
	});
});

import { buildValidateInputs } from '../src/lib/utils/validate-diff-core';

describe('buildValidateInputs', () => {
	const base = { composePath: 'shared/compose.yml', envFilePath: 'staging/staging.env', deployedCompose: 'DEPLOYED', deployedDotEnv: 'A=1\n', deployedAdditional: 'S=1\n' };
	const file = (path: string, status: 'added' | 'modified' | 'deleted' | 'renamed', oldContent: string | null, newContent: string | null) => ({ path, status, oldContent, newContent });

	test('a changed compose file is validated before and after', () => {
		const r = buildValidateInputs({ ...base, files: [file('shared/compose.yml', 'modified', 'OLD', 'NEW')] });
		expect([r.oldCompose, r.newCompose]).toEqual(['OLD', 'NEW']);
		expect(r.newEnvTexts).toEqual(['A=1\n', 'S=1\n']);
	});

	test('an unchanged compose file is the deployed one; changed env files take their new content', () => {
		const r = buildValidateInputs({ ...base, files: [file('shared/.env', 'modified', 'A=1\n', 'A=2\n'), file('staging/staging.env', 'modified', 'S=1\n', 'S=2\n')] });
		expect([r.oldCompose, r.newCompose]).toEqual(['DEPLOYED', 'DEPLOYED']);
		expect(r.oldEnvTexts).toEqual(['A=1\n', 'S=1\n']);
		expect(r.newEnvTexts).toEqual(['A=2\n', 'S=2\n']);
	});

	test('a deleted env file deploys without it; an added compose has no old version', () => {
		const r = buildValidateInputs({ ...base, files: [file('staging/staging.env', 'deleted', 'S=1\n', null), file('shared/compose.yml', 'added', null, 'NEW')] });
		expect(r.newEnvTexts).toEqual(['A=1\n', '']);
		expect([r.oldCompose, r.newCompose]).toEqual([null, 'NEW']);
	});

	test('a compose file at the repository root reads the root .env', () => {
		const r = buildValidateInputs({ ...base, composePath: 'compose.yml', envFilePath: null, files: [file('.env', 'modified', 'A=1\n', 'A=9\n')] });
		expect(r.newEnvTexts).toEqual(['A=9\n', 'S=1\n']);
	});

	test('a changed compose file whose content the review left out cannot be validated', () => {
		expect(buildValidateInputs({ ...base, files: [file('shared/compose.yml', 'modified', null, null)] }).unavailable).toBe(true);
		expect(buildValidateInputs({ ...base, files: [file('shared/compose.yml', 'modified', 'OLD', 'NEW')] }).unavailable).toBe(false);
		expect(buildValidateInputs({ ...base, files: [file('shared/compose.yml', 'deleted', 'OLD', null)] }).unavailable).toBe(false);
		expect(buildValidateInputs({ ...base, files: [] }).unavailable).toBe(false);
	});

	test('an additional env file that is the .env beside compose is not counted twice', () => {
		const r = buildValidateInputs({ ...base, envFilePath: 'shared/.env', files: [file('shared/.env', 'modified', 'A=1\n', 'A=2\n')] });
		expect(r.newEnvTexts).toEqual(['A=2\n', 'S=1\n']);
	});
});
