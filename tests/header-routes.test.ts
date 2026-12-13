// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import {
	isScopeRoute,
	isEnvSingleRoute,
	showsEnvPicker,
	showsHostStrip,
	isEnvIndependentRoute
} from '../src/lib/utils/header-routes';

describe('header-routes', () => {
	const scope = ['/containers', '/stacks', '/volumes', '/networks', '/images', '/terminal', '/containers/abc'];
	const envSingle = ['/logs', '/registry', '/logs/x'];
	// The dashboard ('/') shows every env as tiles, so it depends on no selected env.
	const envIndependent = ['/', '/templates', '/activity', '/backups', '/schedules', '/audit', '/settings', '/profile'];

	test('scope routes', () => {
		for (const p of scope) expect(isScopeRoute(p)).toBe(true);
		for (const p of [...envSingle, ...envIndependent]) expect(isScopeRoute(p)).toBe(false);
	});

	test('env-single routes', () => {
		for (const p of envSingle) expect(isEnvSingleRoute(p)).toBe(true);
		for (const p of [...scope, ...envIndependent]) expect(isEnvSingleRoute(p)).toBe(false);
	});

	test('picker shows on scope and env-single only; not on the dashboard or env-independent views', () => {
		for (const p of [...scope, ...envSingle]) expect(showsEnvPicker(p)).toBe(true);
		for (const p of envIndependent) expect(showsEnvPicker(p)).toBe(false);
	});

	test('host strip shows on scope and env-single only', () => {
		for (const p of [...scope, ...envSingle]) expect(showsHostStrip(p)).toBe(true);
		for (const p of envIndependent) expect(showsHostStrip(p)).toBe(false);
	});

	test('env-independent is the inverse of the picker', () => {
		for (const p of envIndependent) expect(isEnvIndependentRoute(p)).toBe(true);
		for (const p of [...scope, ...envSingle]) expect(isEnvIndependentRoute(p)).toBe(false);
	});

	test('a prefix match does not leak (e.g. /images-foo is not a scope route)', () => {
		expect(isScopeRoute('/imagesfoo')).toBe(false);
		expect(isScopeRoute('/images-archive')).toBe(false);
		expect(isEnvSingleRoute('/registryx')).toBe(false);
	});
});
