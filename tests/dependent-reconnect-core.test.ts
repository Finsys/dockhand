// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import {
	networkModeTargetsParent,
	describeDependentFailures,
	decideDependentRunOutcome
} from '../src/lib/server/scheduler/dependent-reconnect-core';

const FULL = '0e35f03b0226aa11bb22cc33dd44ee55ff66778899aabbccddeeff0011223344';

describe('networkModeTargetsParent', () => {
	test('matches the full parent id', () => {
		expect(networkModeTargetsParent(`container:${FULL}`, FULL)).toBe(true);
	});

	test('matches the short 12-char parent id', () => {
		expect(networkModeTargetsParent(`container:${FULL.slice(0, 12)}`, FULL)).toBe(true);
	});

	test('matches an id prefix the daemon stored', () => {
		expect(networkModeTargetsParent(`container:${FULL.slice(0, 20)}`, FULL)).toBe(true);
	});

	test('does not match a different container id', () => {
		const other = 'ffffffffffffaaaaaaaaaaaabbbbbbbbbbbbccccccccccccddddddddddddeeee0';
		expect(networkModeTargetsParent(`container:${other}`, FULL)).toBe(false);
	});

	test('a named-network / bridge / host mode is never a dependent', () => {
		expect(networkModeTargetsParent('bridge', FULL)).toBe(false);
		expect(networkModeTargetsParent('host', FULL)).toBe(false);
		expect(networkModeTargetsParent('my-stack_default', FULL)).toBe(false);
	});

	test('a container: mode with no ref, or an empty parent id, never matches', () => {
		expect(networkModeTargetsParent('container:', FULL)).toBe(false);
		expect(networkModeTargetsParent(`container:${FULL}`, '')).toBe(false);
	});
});

describe('describeDependentFailures', () => {
	test('no failures reports nothing', () => {
		expect(describeDependentFailures({ reconnected: 3, failed: [] })).toBeNull();
	});

	test('one failure names the single dependent', () => {
		const msg = describeDependentFailures({ reconnected: 2, failed: ['cinephage'] });
		expect(msg).toContain('1 dependent container');
		expect(msg).toContain('cinephage');
		expect(msg).not.toContain('containers could');
	});

	test('several failures are listed and pluralized', () => {
		const msg = describeDependentFailures({ reconnected: 0, failed: ['cinephage', 'qbittorrent'] });
		expect(msg).toContain('2 dependent containers');
		expect(msg).toContain('cinephage, qbittorrent');
	});
});

// The single-container auto-update's run-reporting decision: a SUCCESSFUL parent update
// that stranded a dependent must be recorded as a FAILED run and raise the failure
// notification. The task module itself pulls in the database and cannot load here, so the
// scheduler calls this pure decision and this test pins the decision behaviourally.
describe('decideDependentRunOutcome', () => {
	test('no stranded dependents: the run stays a success, no failure notification', () => {
		const o = decideDependentRunOutcome([]);
		expect(o.hasStrandedDependent).toBe(false);
		expect(o.status).toBe('success');
		expect(o.notifyFailure).toBe(false);
		expect(o.errorMessage).toBeUndefined();
	});

	test('a stranded dependent flips the run to failed and arms the failure notification', () => {
		const o = decideDependentRunOutcome(['cinephage']);
		expect(o.hasStrandedDependent).toBe(true);
		expect(o.status).toBe('failed');
		expect(o.notifyFailure).toBe(true);
		expect(o.errorMessage).toContain('cinephage');
	});

	test('several stranded dependents are all named in the failure message', () => {
		const o = decideDependentRunOutcome(['cinephage', 'qbittorrent']);
		expect(o.status).toBe('failed');
		expect(o.errorMessage).toContain('cinephage, qbittorrent');
		expect(o.errorMessage).toContain('2 dependent containers');
	});
});
