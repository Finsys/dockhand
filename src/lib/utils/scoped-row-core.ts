/**
 * Pure helpers the multi-environment resource pages use to key rows and route actions.
 * The grid's keyField and the page's selection/confirm/marker predicates MUST agree on
 * the same key, or a row's checkbox, confirm popover or spinner binds to the wrong row
 * (or to nothing). Keeping that key in one tested place is what stops the two drifting.
 */

import { scopedRowKey } from './scoped-fetch-core';

/** A row carrying its environment in the multi view (absent in the single view). */
export interface ScopedRowLike {
	envId?: number;
}

/**
 * The key for a row: its own identity in the single view, env-qualified in the multi
 * view so the same name/id on two hosts stays distinct. Must match the grid's keyField
 * AND every selection/confirm/marker comparison on the page.
 */
export function rowKeyOf(multi: boolean, envId: number | null | undefined, identity: string): string {
	return multi ? scopedRowKey(Number(envId), identity) : identity;
}

/** The grid keyField name: 'rowKey' in the multi view, the resource's own field otherwise. */
export function rowKeyField(multi: boolean, singleField: string): 'rowKey' | string {
	return multi ? 'rowKey' : singleField;
}

/** The environment a row acts in: its own in the multi view, the page's current one otherwise. */
export function envOfRow(row: ScopedRowLike | null | undefined, pageEnvId: number | null): number | null {
	return row?.envId ?? pageEnvId;
}

/**
 * A row's environment NAME, resolved live against the environment list so it is never a
 * bare id mid-load; falls back to the name the row carried, then empty.
 */
export function rowEnvLabel(
	row: (ScopedRowLike & { envName?: string }) | null | undefined,
	environments: { id: number; name: string }[]
): string {
	const id = row?.envId;
	return (id != null ? environments.find((e) => e.id === id)?.name : undefined) ?? row?.envName ?? '';
}
