import { describe, test, expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { renderMarkdown } from '../src/lib/utils/markdown';

describe('renderMarkdown newTab', () => {
	test('links open in a new tab without the opener', () => {
		const html = renderMarkdown('[docs](https://dockhand.pro/manual/#x)', { newTab: true });
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
	});

	test('without the option links keep their default target', () => {
		expect(renderMarkdown('[docs](https://dockhand.pro/)')).not.toContain('target=');
	});

	test('an "<a " inside an attribute value cannot become an event handler', () => {
		for (const md of [
			'<img alt="<a  onerror=alert(1) x=" src=x>',
			'[x](https://e.com "<a  onfocus=alert(1) autofocus x=")'
		]) {
			const html = renderMarkdown(md, { newTab: true });
			const el = new JSDOM(html).window.document.body;
			const handlers = [...el.querySelectorAll('*')].flatMap((n) => [...n.attributes].map((a) => a.name)).filter((n) => n.startsWith('on'));
			expect(handlers).toEqual([]);
		}
	});

	test('the hook does not leak into later calls', () => {
		renderMarkdown('[a](https://a.example)', { newTab: true });
		expect(renderMarkdown('[b](https://b.example)')).not.toContain('target=');
	});
});
