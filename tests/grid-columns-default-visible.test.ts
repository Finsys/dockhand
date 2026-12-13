/**
 * A column with defaultVisible:false is hidden by default (user can enable it in
 * grid preferences); every other column stays visible. The stacks 'webhook' column
 * relies on this so it does not clutter the list for users without git webhooks (#845).
 */
import { describe, it, expect } from 'bun:test';
import {
	containerColumns,
	stackColumns,
	networkColumns,
	volumeColumns,
	getDefaultColumnPreferences,
	getConfigurableColumns,
	resolveOrderedColumns
} from '../src/lib/config/grid-columns';

describe('getDefaultColumnPreferences honors defaultVisible', () => {
	it('hides a column marked defaultVisible:false', () => {
		const prefs = getDefaultColumnPreferences('stacks');
		const webhook = prefs.find((p) => p.id === 'webhook');
		expect(webhook).toBeDefined();
		expect(webhook!.visible).toBe(false);
	});

	it('leaves all other configurable columns visible', () => {
		const prefs = getDefaultColumnPreferences('stacks');
		for (const p of prefs) {
			// webhook and environment (shown only in the multi-environment view) are the
			// deliberate defaultVisible:false columns.
			if (p.id === 'webhook' || p.id === 'environment') continue;
			expect(p.visible).toBe(true);
		}
	});

	it('the webhook column is configurable (user can toggle it), not fixed', () => {
		const configurable = getConfigurableColumns('stacks').map((c) => c.id);
		expect(configurable).toContain('webhook');
	});
});

describe('resolveOrderedColumns (multi-env Environment column placement)', () => {
	const has = (id: string) => ['name', 'environment', 'image', 'state'].includes(id);

	it('returns the saved layout unchanged when nothing is forced', () => {
		expect(resolveOrderedColumns(['name', 'image', 'state'], [], [], has)).toEqual(['name', 'image', 'state']);
	});

	it('inserts a force-shown column just after the first column', () => {
		expect(resolveOrderedColumns(['name', 'image', 'state'], ['environment'], [], has))
			.toEqual(['name', 'environment', 'image', 'state']);
	});

	it('places a force-shown column at the front even when the saved layout already has it at the end', () => {
		// The bug: the user had toggled Environment on, so it sat last in prefs; it must not
		// appear twice, and must land at the forced position, not where the prefs put it.
		const out = resolveOrderedColumns(['name', 'image', 'state', 'environment'], ['environment'], [], has);
		expect(out).toEqual(['name', 'environment', 'image', 'state']);
		expect(out.filter((c) => c === 'environment')).toHaveLength(1);
	});

	it('removes a force-hidden column', () => {
		expect(resolveOrderedColumns(['name', 'environment', 'image'], [], ['environment'], has))
			.toEqual(['name', 'image']);
	});

	it('does not insert a force-shown id that the grid config does not have', () => {
		expect(resolveOrderedColumns(['name', 'image'], ['nope'], [], has)).toEqual(['name', 'image']);
	});
});

describe('container grid responsive sizing', () => {
	it('keeps the container name column readable on constrained screens', () => {
		const name = containerColumns.find((column) => column.id === 'name');
		expect(name).toBeDefined();
		expect(name!.minWidth).toBe(name!.width);
	});
});

describe('actions column resizability across data grids (#1777)', () => {
	it('makes actions column resizable on containers, stacks, volumes, and networks', () => {
		const grids = [
			{ name: 'containers', cols: containerColumns },
			{ name: 'stacks', cols: stackColumns },
			{ name: 'volumes', cols: volumeColumns },
			{ name: 'networks', cols: networkColumns }
		];

		for (const { name, cols } of grids) {
			const actions = cols.find((c) => c.id === 'actions');
			expect(actions).toBeDefined();
			expect(actions!.resizable).toBe(true);
			expect(actions!.minWidth).toBeGreaterThan(0);
		}
	});
});
