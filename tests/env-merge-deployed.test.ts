import { describe, test, expect } from 'bun:test';
import { gitStackDeployedEnvVars } from '../src/lib/env-merge';

const value = (vars: { key: string; value: string }[], key: string) => vars.find((v) => v.key === key)?.value;

describe('gitStackDeployedEnvVars', () => {
	test('the additional env file overrides the .env, the stack overrides both', () => {
		const vars = gitStackDeployedEnvVars(
			'SHARED=a\nSTAGE=from-dotenv\n# comment\n',
			'STAGE=from-additional\nEXTRA=1\n',
			[{ key: 'EXTRA', value: '2', isSecret: false }, { key: 'TOKEN', value: '***', isSecret: true }]
		);
		expect(value(vars, 'SHARED')).toBe('a');
		expect(value(vars, 'STAGE')).toBe('from-additional');
		expect(value(vars, 'EXTRA')).toBe('2');
		expect(vars.find((v) => v.key === 'TOKEN')?.isSecret).toBe(true);
		expect(vars.map((v) => v.key)).toEqual(['SHARED', 'STAGE', 'EXTRA', 'TOKEN']);
	});

	test('only an additional env file, no .env', () => {
		expect(gitStackDeployedEnvVars('', 'STAGE_VAR=x\n', []).map((v) => [v.key, v.value])).toEqual([['STAGE_VAR', 'x']]);
	});
});
