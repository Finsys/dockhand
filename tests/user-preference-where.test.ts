import { describe, test, expect } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { Database } from 'bun:sqlite';
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { userPreferenceWhere } from '../src/lib/server/user-preference-where';

const prefs = sqliteTable('user_preferences', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	userId: integer('user_id'),
	environmentId: integer('environment_id'),
	key: text('key').notNull(),
	value: text('value').notNull()
});

function seed() {
	const sqlite = new Database(':memory:');
	sqlite.run('CREATE TABLE user_preferences (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, environment_id INTEGER, key TEXT NOT NULL, value TEXT NOT NULL)');
	const db = drizzle(sqlite);
	const rows = [
		{ userId: null, environmentId: null, key: 'dashboard_prefs', value: 'shared' },
		{ userId: 1, environmentId: null, key: 'dashboard_prefs', value: 'user1-dash' },
		{ userId: 2, environmentId: null, key: 'dashboard_prefs', value: 'user2-dash' },
		{ userId: 1, environmentId: null, key: 'sidebar', value: 'user1-sidebar' },
		{ userId: 1, environmentId: 5, key: 'favorites', value: 'user1-fav-env5' },
		{ userId: 1, environmentId: 5, key: 'favorite_groups', value: 'user1-groups-env5' },
		{ userId: 2, environmentId: 5, key: 'favorites', value: 'user2-fav-env5' },
		{ userId: 1, environmentId: 6, key: 'favorites', value: 'user1-fav-env6' }
	];
	for (const r of rows) db.insert(prefs).values(r).run();
	return db;
}
const read = (db: ReturnType<typeof seed>, id: Parameters<typeof userPreferenceWhere>[1]) =>
	db.select().from(prefs).where(userPreferenceWhere(prefs, id)).all().map((r) => r.value);

describe('userPreferenceWhere', () => {
	test('reads exactly one row: the key, the user and the environment all match', () => {
		const db = seed();
		expect(read(db, { userId: 1, key: 'dashboard_prefs' })).toEqual(['user1-dash']);
		expect(read(db, { userId: 2, key: 'dashboard_prefs' })).toEqual(['user2-dash']);
		expect(read(db, { userId: null, key: 'dashboard_prefs' })).toEqual(['shared']);
		expect(read(db, { userId: 1, key: 'sidebar' })).toEqual(['user1-sidebar']);
		expect(read(db, { userId: 1, environmentId: 5, key: 'favorites' })).toEqual(['user1-fav-env5']);
		expect(read(db, { userId: 1, environmentId: 5, key: 'favorite_groups' })).toEqual(['user1-groups-env5']);
		expect(read(db, { userId: 2, environmentId: 5, key: 'favorites' })).toEqual(['user2-fav-env5']);
		expect(read(db, { userId: 1, environmentId: 6, key: 'favorites' })).toEqual(['user1-fav-env6']);
		expect(read(db, { userId: 3, key: 'dashboard_prefs' })).toEqual([]);
	});

	test("an update changes only that row, not another user's or another key's", () => {
		const db = seed();
		db.update(prefs).set({ value: 'user1-new' }).where(userPreferenceWhere(prefs, { userId: 1, key: 'dashboard_prefs' })).run();
		db.update(prefs).set({ value: 'fav-new' }).where(userPreferenceWhere(prefs, { userId: 1, environmentId: 5, key: 'favorites' })).run();
		const all = db.select().from(prefs).all().map((r) => r.value);
		expect(all).toEqual(['shared', 'user1-new', 'user2-dash', 'user1-sidebar', 'fav-new', 'user1-groups-env5', 'user2-fav-env5', 'user1-fav-env6']);
	});

	test('a delete removes only that row', () => {
		const db = seed();
		db.delete(prefs).where(userPreferenceWhere(prefs, { userId: 2, environmentId: 5, key: 'favorites' })).run();
		expect(db.select().from(prefs).all().length).toBe(7);
		expect(read(db, { userId: 2, environmentId: 5, key: 'favorites' })).toEqual([]);
		expect(read(db, { userId: 1, environmentId: 5, key: 'favorites' })).toEqual(['user1-fav-env5']);
	});
});
