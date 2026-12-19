import { describe, test, expect } from 'bun:test';
import { classifyComposeLoad } from '../src/lib/utils/stack-compose-load-core';

describe('classifyComposeLoad', () => {
	test('a 200 response is loaded', () => {
		expect(classifyComposeLoad(true, { content: 'services: {}', composePath: '/x/compose.yaml' })).toEqual({ kind: 'loaded' });
	});

	test('an untracked stack asks for the file location', () => {
		expect(classifyComposeLoad(false, { needsFileLocation: true, error: 'Select the compose file location for stack "a"' })).toEqual({
			kind: 'needsLocation',
			composePath: '',
			envPath: ''
		});
	});

	// The server answer for a stored compose path whose file is gone (stacks.ts getStackComposeFile).
	test('a stored path whose file is missing is an error that keeps the path', () => {
		const data = {
			error: 'Compose file no longer accessible at /app/data/stacks/CogWheel/ollama/compose.yaml. The file may have been moved or deleted.',
			needsFileLocation: false,
			composePath: '/app/data/stacks/CogWheel/ollama/compose.yaml',
			envPath: null
		};
		expect(classifyComposeLoad(false, data)).toEqual({
			kind: 'error',
			message: data.error,
			composePath: '/app/data/stacks/CogWheel/ollama/compose.yaml'
		});
	});

	test('needsFileLocation must be exactly true to ask for a location', () => {
		expect(classifyComposeLoad(false, { needsFileLocation: 'true', error: 'x' }).kind).toBe('error');
		expect(classifyComposeLoad(false, { needsFileLocation: 1, error: 'x' }).kind).toBe('error');
	});

	test('an error without a body or path still blocks as an error', () => {
		expect(classifyComposeLoad(false, null)).toEqual({ kind: 'error', message: '', composePath: null });
		expect(classifyComposeLoad(false, { message: 'Permission denied' })).toEqual({ kind: 'error', message: 'Permission denied', composePath: null });
		expect(classifyComposeLoad(false, { error: 'x', composePath: '' })).toEqual({ kind: 'error', message: 'x', composePath: null });
		expect(classifyComposeLoad(false, { error: '', message: 'Not found' })).toEqual({ kind: 'error', message: 'Not found', composePath: null });
	});
});
