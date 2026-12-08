import { describe, it, expect } from 'bun:test';
import {
	extractFirstUrl,
	resolveProjectUrl,
	resolveLinuxServerProjectUrl
} from '../src/lib/utils/template-project-url-core';

describe('extractFirstUrl', () => {
	it('takes a markdown link', () => {
		expect(extractFirstUrl('see [repo](https://github.com/a/b) here')).toBe(
			'https://github.com/a/b'
		);
	});
	it('takes an http(s) HTML href', () => {
		expect(extractFirstUrl('<a href="https://example.com/x">x</a>')).toBe(
			'https://example.com/x'
		);
	});
	it('ignores a javascript: HTML href (does not return it)', () => {
		expect(extractFirstUrl('<a href="javascript:alert(1)">x</a>')).toBeNull();
	});
	it('ignores a data: HTML href', () => {
		expect(extractFirstUrl('<a href="data:text/html,<script>">x</a>')).toBeNull();
	});
	it('falls through to a bare http url', () => {
		expect(extractFirstUrl('homepage https://foo.bar/p done')).toBe('https://foo.bar/p');
	});
	it('returns null for no url / empty', () => {
		expect(extractFirstUrl('no links here')).toBeNull();
		expect(extractFirstUrl('')).toBeNull();
		expect(extractFirstUrl(null)).toBeNull();
	});
});

describe('resolveProjectUrl', () => {
	it('prefers a safe description link', () => {
		expect(resolveProjectUrl({}, '[r](https://github.com/a/b)', '')).toBe(
			'https://github.com/a/b'
		);
	});
	it('falls back to maintainer when safe', () => {
		expect(resolveProjectUrl({ maintainer: ' https://maint.example ' }, '', '')).toBe(
			'https://maint.example'
		);
	});
	it('falls back to repository.url when safe', () => {
		expect(
			resolveProjectUrl({ repository: { url: 'https://github.com/a/b' } }, '', '')
		).toBe('https://github.com/a/b');
	});
	it('DROPS a javascript: maintainer (undefined, not the payload)', () => {
		expect(
			resolveProjectUrl({ maintainer: 'javascript:alert(document.domain)' }, '', '')
		).toBeUndefined();
	});
	it('DROPS a javascript: repository.url', () => {
		expect(
			resolveProjectUrl({ repository: { url: 'javascript:alert(1)' } }, '', '')
		).toBeUndefined();
	});
	it('DROPS a tab-split javascript scheme in maintainer', () => {
		expect(
			resolveProjectUrl({ maintainer: 'java\tscript:alert(1)' }, '', '')
		).toBeUndefined();
	});
	it('ignores a javascript: href in description and returns undefined', () => {
		expect(
			resolveProjectUrl({}, '<a href="javascript:alert(1)">x</a>', '')
		).toBeUndefined();
	});
	it('returns undefined when nothing resolves', () => {
		expect(resolveProjectUrl({}, '', '')).toBeUndefined();
	});
});

describe('resolveLinuxServerProjectUrl', () => {
	it('uses a safe project_url', () => {
		expect(
			resolveLinuxServerProjectUrl({ name: 'nginx', project_url: 'https://nginx.org' }, '')
		).toBe('https://nginx.org');
	});
	it('falls back to the derived github repo for a javascript: project_url', () => {
		expect(
			resolveLinuxServerProjectUrl(
				{ name: 'nginx', project_url: 'javascript:alert(1)' },
				''
			)
		).toBe('https://github.com/linuxserver/docker-nginx');
	});
	it('falls back to the derived repo when nothing is given', () => {
		expect(resolveLinuxServerProjectUrl({ name: 'plex' }, '')).toBe(
			'https://github.com/linuxserver/docker-plex'
		);
	});
	it('uses a safe description link over the derived repo', () => {
		expect(
			resolveLinuxServerProjectUrl({ name: 'plex' }, 'home [here](https://plex.tv)')
		).toBe('https://plex.tv');
	});
});
