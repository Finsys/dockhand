import { and, eq, isNull, type Column, type SQL } from 'drizzle-orm';

export interface UserPreferenceIdentifier {
	userId?: number | null; // NULL = shared (free edition)
	environmentId?: number | null; // NULL = global preference
	key: string;
}

/**
 * The row of one preference: key AND user AND environment in a single condition. Drizzle's
 * `.where()` replaces the previous one, so the parts cannot be added one call at a time.
 */
export function userPreferenceWhere(
	table: { userId: Column; environmentId: Column; key: Column },
	{ userId, environmentId, key }: UserPreferenceIdentifier
): SQL {
	return and(
		eq(table.key, key),
		userId ? eq(table.userId, userId) : isNull(table.userId),
		environmentId ? eq(table.environmentId, environmentId) : isNull(table.environmentId)
	)!;
}
