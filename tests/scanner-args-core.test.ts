import { describe, it, expect } from 'bun:test';
import { parseCliArgs, assertScannerImageRef } from '../src/lib/server/scanner-args-core';

describe('parseCliArgs', () => {
	it('substitutes {image} and tokenizes a plain reference', () => {
		expect(parseCliArgs('image --scanners vuln --format json {image}', 'alpine:3')).toEqual([
			'image', '--scanners', 'vuln', '--format', 'json', 'alpine:3'
		]);
	});

	it('keeps a registry:port/repo:tag reference as one token', () => {
		expect(parseCliArgs('-o json {image}', 'registry.example.com:5000/repo:tag')).toEqual([
			'-o', 'json', 'registry.example.com:5000/repo:tag'
		]);
	});

	it('keeps a digest reference as one token', () => {
		expect(parseCliArgs('-o json {image}', 'ghcr.io/u/i@sha256:' + 'a'.repeat(64))).toEqual([
			'-o', 'json', 'ghcr.io/u/i@sha256:' + 'a'.repeat(64)
		]);
	});

	it('respects quoted strings in the template', () => {
		expect(parseCliArgs('--format "json pretty" {image}', 'alpine:3')).toEqual([
			'--format', 'json pretty', 'alpine:3'
		]);
	});

	it('rejects a reference that carries extra whitespace-separated tokens', () => {
		expect(() =>
			parseCliArgs('image --format json {image}', 'alpine:3 --db-repository attacker.invalid/db --output /cache/mark.txt')
		).toThrow();
	});

	it('rejects a reference beginning with a dash', () => {
		expect(() => parseCliArgs('-o json {image}', '-c/cache/cfg.yaml')).toThrow();
	});

	it('rejects a reference carrying a quote (would merge following template tokens)', () => {
		expect(() => parseCliArgs('image {image} --format json', 'alpine:3"')).toThrow();
		expect(() => parseCliArgs('image {image}', "alpine:3'")).toThrow();
	});
});

describe('assertScannerImageRef', () => {
	it('accepts ordinary docker references', () => {
		for (const ref of ['alpine:3', 'nginx', 'ghcr.io/u/i:v1', 'registry:5000/r:t', 'sha256:' + 'a'.repeat(64)]) {
			expect(() => assertScannerImageRef(ref)).not.toThrow();
		}
	});

	it('rejects whitespace, a leading dash, empty and non-strings', () => {
		expect(() => assertScannerImageRef('a b')).toThrow();
		expect(() => assertScannerImageRef('a\tb')).toThrow();
		expect(() => assertScannerImageRef('alpine:3"')).toThrow();
		expect(() => assertScannerImageRef("alpine:3'")).toThrow();
		expect(() => assertScannerImageRef('-rf')).toThrow();
		expect(() => assertScannerImageRef('')).toThrow();
		// @ts-expect-error exercising the runtime type guard
		expect(() => assertScannerImageRef(null)).toThrow();
	});
});
