// How a page-header badge shows its count. Pure so it can be unit-tested; the i18n
// formatting (the "shown / total" message) stays in the component because the message
// function is not available here. The badge shows a ratio only when a total is present
// AND differs from the count - an unfiltered list shows just its total.

export type HeaderCount =
	| { kind: 'plain'; text: string }
	| { kind: 'ratio'; count: string; total: string };

/**
 * Decide the header count badge. `count` is the shown rows (a number, or a range string
 * like "1-50"); `total` is the full count. A range string always differs from the total,
 * so a paginated view always shows the ratio. Numbers are localized by the caller before
 * being passed in (both come in already-formatted).
 */
export function headerCount(count: string | undefined, total: string | undefined): HeaderCount | null {
	if (count === undefined) return null;
	if (total !== undefined && count !== total) {
		return { kind: 'ratio', count, total };
	}
	return { kind: 'plain', text: count };
}
