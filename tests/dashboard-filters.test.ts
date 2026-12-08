// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { tileMatchesSearchConnection, type FilterableTile } from '../src/lib/utils/dashboard-filters';

// Human labels for the connection types, as the UI resolves them.
const label = (t: string | undefined) =>
	t === 'hawser-standard' ? 'Standard agent'
	: t === 'hawser-edge' ? 'Edge agent'
	: t === 'direct' ? 'Direct'
	: 'Socket';

const tile = (stats: FilterableTile['stats']): FilterableTile => ({ stats });

const prod = tile({ name: 'production', host: '10.0.0.5', connectionType: 'direct', labels: ['eu', 'critical'] });
const edge = tile({ name: 'edge-box', host: 'vps.example.com', connectionType: 'hawser-edge', labels: [] });
const statless = tile(null);

describe('tileMatchesSearchConnection', () => {
	test('no filters keep every tile', () => {
		for (const t of [prod, edge, statless]) {
			expect(tileMatchesSearchConnection(t, '', [], label)).toBe(true);
		}
	});

	test('connection filter keeps matching types, drops the rest', () => {
		expect(tileMatchesSearchConnection(prod, '', ['direct'], label)).toBe(true);
		expect(tileMatchesSearchConnection(edge, '', ['direct'], label)).toBe(false);
		expect(tileMatchesSearchConnection(prod, '', ['hawser-edge', 'direct'], label)).toBe(true);
	});

	test('a statless tile counts as socket for the connection filter', () => {
		expect(tileMatchesSearchConnection(statless, '', ['socket'], label)).toBe(true);
		expect(tileMatchesSearchConnection(statless, '', ['direct'], label)).toBe(false);
	});

	test('text search matches name, host, connection label and labels, case-insensitively', () => {
		expect(tileMatchesSearchConnection(prod, 'PROD', [], label)).toBe(true); // name
		expect(tileMatchesSearchConnection(prod, '10.0.0', [], label)).toBe(true); // host
		expect(tileMatchesSearchConnection(prod, 'direct', [], label)).toBe(true); // connection label
		expect(tileMatchesSearchConnection(prod, 'critical', [], label)).toBe(true); // a label
		expect(tileMatchesSearchConnection(prod, 'nonsense', [], label)).toBe(false);
	});

	test('the connection-label search is what grid and list now share (edge by its label)', () => {
		expect(tileMatchesSearchConnection(edge, 'edge agent', [], label)).toBe(true);
	});

	test('a statless tile is dropped by any text search (nothing to match)', () => {
		expect(tileMatchesSearchConnection(statless, 'anything', [], label)).toBe(false);
	});

	test('search and connection filter both apply (AND)', () => {
		expect(tileMatchesSearchConnection(prod, 'production', ['direct'], label)).toBe(true);
		expect(tileMatchesSearchConnection(prod, 'production', ['hawser-edge'], label)).toBe(false); // wrong type
		expect(tileMatchesSearchConnection(prod, 'nope', ['direct'], label)).toBe(false); // wrong text
	});

	test('whitespace-only search is treated as empty', () => {
		expect(tileMatchesSearchConnection(edge, '   ', [], label)).toBe(true);
	});
});
