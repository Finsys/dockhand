/**
 * The website changelog: the homepage shows the latest releases and links to the full
 * history page, icons are shared through one sprite, and the sitemap is dated by the
 * latest release.
 */
import { describe, test, expect } from 'bun:test';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import {
	generateChangelogSection,
	generateChangelogPage,
	generateSitemap,
	generateRssFeed,
	iconSprite,
	generateUpgradeNotesPage
} from '../scripts/generate-changelog-page';

/** Every <use> must name a symbol the sprite defines, or the icon renders empty. */
function expectIconsResolve(html: string) {
	const defined = new Set([...iconSprite().matchAll(/<symbol id="i-([a-z]+)"/g)].map((m) => m[1]));
	const used = [...html.matchAll(/<use href="#i-([a-z]+)"\/>/g)].map((m) => m[1]);
	expect(used.length).toBeGreaterThan(0);
	for (const id of used) expect(defined.has(id)).toBe(true);
	return new Set(used);
}

const entry = (version: string, date: string, comingSoon = false) => ({
	version,
	date,
	comingSoon,
	imageTag: `fnsys/dockhand:v${version}`,
	changes: [
		{ type: 'feature' as const, text: `feature in ${version} (#1, PR#2, @someone)` },
		{ type: 'fix' as const, text: `fix in ${version}` }
	]
});

const entries = [
	entry('1.0.9', '2026-12-01', true),
	...Array.from({ length: 8 }, (_, i) => entry(`1.0.${8 - i}`, `2026-0${9 - i}-01`))
];

const INDEX = `<html><head>
    <style>
        body { color: red; }
    </style>
</head><body>
    <nav>
        <a href="#" class="logo">Dockhand</a>
        <ul>
                    <li><a href="#features">Features</a></li>
                    <li><a href="#" class="open-roadmap-modal">Roadmap</a></li>
                    <li><a href="manual/" target="_blank">Docs</a></li>
        </ul>
    </nav>
    <footer>
        <a href="#pricing">Pricing</a>
    </footer>
</body></html>`;

describe('homepage changelog section', () => {
	const html = generateChangelogSection(entries, false);

	test('shows what is coming and the latest three releases, and links to the full page', () => {
		for (const v of ['v1.0.9', 'v1.0.8', 'v1.0.7', 'v1.0.6']) expect(html).toContain(`id="${v}"`);
		for (const v of ['v1.0.5', 'v1.0.1']) expect(html).not.toContain(`id="${v}"`);
		expect(html).toContain('href="/changelog.html"');
		expect(html).toContain('Full release history (8 releases)');
	});

	test('icons are referenced from the sprite, never inlined per entry', () => {
		expect(html.split(iconSprite()).length).toBe(2);
		expect(html).toContain('<use href="#i-github"/>');
		// The github path data appears once (in the sprite) however many refs there are.
		expect(html.split('M12 0c-6.626').length).toBe(2);
		const used = expectIconsResolve(html);
		for (const id of ['feature', 'fix', 'github', 'pr', 'copy', 'rss', 'archive']) expect(used.has(id)).toBe(true);
	});
});

describe('full changelog page', () => {
	const page = generateChangelogPage(INDEX, entries);

	test('lists every release with a linkable id', () => {
		for (let i = 1; i <= 8; i++) expect(page).toContain(`id="v1.0.${i}"`);
		expect(page).not.toContain('href="/changelog.html"');
		expect(expectIconsResolve(page).has('toggle')).toBe(true);
	});

	test('reuses the homepage styles and chrome, pointing anchors back at the homepage', () => {
		expect(page).toContain('body { color: red; }');
		expect(page).toContain('href="/#features"');
		expect(page).toContain('href="/#pricing"');
		expect(page).toContain('href="/" class="logo"');
		expect(page).toContain('href="/manual/"');
		expect(page).not.toContain('open-roadmap-modal');
		expect(page).toContain('<link rel="canonical" href="https://dockhand.pro/changelog.html">');
	});

	test('names the latest released version, not the coming one', () => {
		expect(page).toContain('up to v1.0.8.');
	});

	test('an index without its chrome is refused', () => {
		expect(() => generateChangelogPage('<html></html>', entries)).toThrow();
	});
});

describe('sitemap', () => {
	test('dates the homepage and changelog by the latest release, not a planned one', () => {
		const xml = generateSitemap(entries);
		expect(xml.match(/<lastmod>2026-09-01<\/lastmod>/g)?.length).toBe(2);
		expect(xml).not.toContain('<lastmod></lastmod>');
		for (const path of ['/', '/changelog.html', '/manual/', '/license.html', '/privacy.html']) {
			expect(xml).toContain(`<loc>https://dockhand.pro${path}</loc>`);
		}
	});
});

describe('RSS feed', () => {
	test('each released version links to its anchor on the full page', () => {
		const xml = generateRssFeed(entries);
		const page = generateChangelogPage(INDEX, entries);
		const links = [...xml.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g)].map((m) => m[1]);
		expect(links.length).toBe(8);
		for (const link of links) {
			const anchor = link.match(/^https:\/\/dockhand\.pro\/changelog\.html#(v[\d.]+)$/)?.[1];
			expect(anchor).toBeDefined();
			expect(page).toContain(`id="${anchor}"`);
		}
		expect(xml).not.toContain('v1.0.9');
	});
});

describe('docs field', () => {
	const withDocs = {
		version: '9.9.9', date: '2026-12-01', comingSoon: false, imageTag: 'fnsys/dockhand:v9.9.9',
		changes: [{ type: 'fix' as const, text: 'env files apply (#1018)', docs: 'how-env-files-work' }]
	};
	test('the page links the manual section from the docs field', () => {
		const html = generateChangelogSection([withDocs]);
		expect(html).toContain('href="https://dockhand.pro/manual/#how-env-files-work"');
		expect(html).toContain('changelog-docs-pill');
	});
	test('the text itself carries no docs# token, so a plain-text reader shows it clean', () => {
		expect(withDocs.changes[0].text).not.toContain('docs#');
		const rss = generateRssFeed([withDocs]);
		expect(rss).not.toContain('docs#');
	});
});

test('no changelog entry puts a docs# link in its text (older update dialogs show the text as is)', async () => {
	const entries = (await import('../src/lib/data/changelog.json')).default as Array<{ version: string; changes: Array<{ text: string }> }>;
	const offending = entries.flatMap((e) => e.changes.filter((c) => c.text.includes('docs#')).map((c) => `${e.version}: ${c.text}`));
	expect(offending).toEqual([]);
});

// The manual is not in the public mirror; there only the id format is checked.
test('every docs field is a section id, and the section exists in the manual when it is here', async () => {
	const entries = (await import('../src/lib/data/changelog.json')).default as Array<{ version: string; changes: Array<{ docs?: string }> }>;
	const manualPath = join(import.meta.dir, '../webpage/manual/index.html');
	const manual = existsSync(manualPath) ? readFileSync(manualPath, 'utf-8') : null;
	const bad = entries.flatMap((e) =>
		e.changes
			.filter((c) => c.docs !== undefined && (!/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(c.docs) || (manual !== null && !manual.includes(`id="${c.docs}"`))))
			.map((c) => `${e.version}: ${c.docs}`)
	);
	expect(bad).toEqual([]);
});

describe('upgrade notes', () => {
	// Use the INDEX fixture (same as the changelog-page tests), not the real
	// webpage/index.html: webpage/ is not in the public GitHub mirror, so reading it
	// there is an ENOENT. sitePage only needs the <style>/<nav>/<footer> blocks, which
	// the fixture carries, and the generator is what these tests exercise.
	const indexHtml = INDEX;
	// Coming soon, latest, recent and an older (collapsible) release each carry notes.
	const withNotes = [
		{ ...entry('1.0.9', '2026-12-01', true), upgradeNotes: '### Check this\n\nBody.' },
		{ ...entry('1.0.8', '2026-11-01'), upgradeNotes: 'Latest note.' },
		{ ...entry('1.0.7', '2026-10-01'), upgradeNotes: 'Older note.' },
		entry('1.0.6', '2026-09-01'),
		entry('1.0.5', '2026-08-01'),
		{ ...entry('1.0.4', '2026-07-01'), upgradeNotes: 'Oldest note.' },
		entry('1.0.3', '2026-06-01')
	];

	test('every kind of release card with notes links to its section, the others do not', () => {
		const html = generateChangelogSection(withNotes, true);
		const callouts = [...html.matchAll(/href="upgrade-notes\.html#(v[\d.]+)" class="changelog-upgrade-callout-cta"/g)].map((m) => m[1]);
		expect(callouts).toEqual(['v1.0.9', 'v1.0.8', 'v1.0.7', 'v1.0.4']);
		// A release without notes has neither.
		expect(html).not.toMatch(/id="v1\.0\.6"[\s\S]*?changelog-upgrade-[\s\S]*?id="v1\.0\.5"/);
		expect(html).toMatch(/class="changelog-entry collapsible" id="v1\.0\.4"[\s\S]*?upgrade-notes\.html#v1\.0\.4/);
		expectIconsResolve(html);
	});

	test('the callout previews the notes with their formatting, links as plain text', () => {
		const html = generateChangelogSection([{ ...entry('1.0.9', '2026-12-01'), upgradeNotes: '### Heading\n\nAffects **git stacks** with an [env file](https://x.example/).\n\nSecond paragraph.' }], true);
		const preview = html.match(/<div class="changelog-upgrade-callout-preview">([\s\S]*?)<\/div>/)?.[1] ?? '';
		expect(preview).toContain('<h4>Heading</h4>');
		expect(preview).not.toContain('<h3');
		expect(preview).toContain('Affects <strong>git stacks</strong> with an env file.');
		expect(preview).toContain('Second paragraph.');
		expect(preview).not.toContain('<a');
		expect(html).not.toContain('x.example');
	});

	test('the page has the intro and one anchored section per release, newest first as in the file', () => {
		const md = '# Upgrade notes\n\nIntro line.\n\n## 1.0.9\n\n### Check this\n\nBody with `code`.\n\n## 1.0.7\n\nOlder note.\n';
		const page = generateUpgradeNotesPage(indexHtml, md);
		expect(page).toContain('Intro line.');
		expect(page.indexOf('id="v1.0.9"')).toBeGreaterThan(-1);
		expect(page.indexOf('id="v1.0.9"')).toBeLessThan(page.indexOf('id="v1.0.7"'));
		expect(page).toContain('<h3>Check this</h3>');
		expect(page).toContain('<code>code</code>');
		expect(page).toContain('<link rel="canonical" href="https://dockhand.pro/upgrade-notes.html">');
		// The file's own title is not repeated under the page's.
		expect(page.match(/<h1>/g)?.length).toBe(1);
		// The intro appears once, before the first release.
		expect(page.match(/Intro line\./g)?.length).toBe(1);
		expect(page.indexOf('Intro line.')).toBeLessThan(page.indexOf('id="v1.0.9"'));
		// The page carries its icons, and each back arrow leads to the release history.
		expect(page).toContain('<symbol id="i-back"');
		expect(page).toContain('<symbol id="i-github"');
		expect([...page.matchAll(/<a href="([^"]+)" class="upgrade-notes-back"/g)].map((m) => m[1])).toEqual([
			'changelog.html',
			'changelog.html#v1.0.9',
			'changelog.html#v1.0.7'
		]);
		expect(page).toContain('<h2>v1.0.9</h2>');
		expect(page).toContain('<a href="changelog.html">Full release history</a>');
	});

	test('a link to a GitHub issue renders as an issue ref with the GitHub icon, other links open a new tab with an external-link icon', () => {
		const md = '## 1.0.9\n\nMore: [docs](https://dockhand.pro/manual/#x), issue [#1018](https://github.com/Finsys/dockhand/issues/1018), [#5](https://example.com/issues/5)\n';
		const page = generateUpgradeNotesPage(indexHtml, md);
		expect(page).toContain('<a href="https://github.com/Finsys/dockhand/issues/1018" target="_blank" rel="noopener noreferrer" class="upgrade-notes-ref" title="Issue #1018"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-github"/></svg>#1018</a>');
		// Not this repository's issue: an ordinary external link.
		expect(page).toMatch(/<a href="https:\/\/example\.com\/issues\/5" target="_blank" rel="noopener noreferrer" class="upgrade-notes-link">#5<svg[^>]*><use href="#i-external"\/><\/svg><\/a>/);
		expect(page).toMatch(/<a href="https:\/\/dockhand\.pro\/manual\/#x" target="_blank" rel="noopener noreferrer" class="upgrade-notes-link"><span class="upgrade-notes-docs"><svg[^>]*><use href="#i-book"\/><\/svg><\/span>docs<svg[^>]*><use href="#i-external"\/><\/svg><\/a>/);
		// Only a manual link has the docs icon.
		expect(page).not.toMatch(/example\.com\/issues\/5"[^>]*><span class="upgrade-notes-docs">/);
		expectIconsResolve(page);
	});

	test('the sitemap lists the page', () => {
		expect(generateSitemap(withNotes)).toContain('<loc>https://dockhand.pro/upgrade-notes.html</loc>');
	});

	test('every release section in upgrade-notes.md is a release in changelog.json', async () => {
		const { parseUpgradeNotes } = await import('../src/lib/utils/upgrade-notes-core');
		const md = readFileSync(join(import.meta.dir, '../src/lib/data/upgrade-notes.md'), 'utf-8');
		const released = new Set((await import('../src/lib/data/changelog.json')).default.map((e: { version: string }) => e.version));
		const unknown = parseUpgradeNotes(md).map((n) => n.version).filter((v) => !released.has(v));
		expect(unknown).toEqual([]);
	});
});
