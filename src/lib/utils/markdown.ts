/**
 * Render untrusted markdown (GitHub release bodies) to sanitized HTML. The
 * source is arbitrary internet content, so the output is always run through
 * DOMPurify before it reaches an {@html} block.
 */
import { marked } from 'marked';
import DOMPurify from 'isomorphic-dompurify';

marked.setOptions({ gfm: true, breaks: false });

// Links open beside the app. Set on the element during sanitizing, never by editing the
// sanitized string, which could reopen an attribute DOMPurify had made inert.
const openInNewTab = (node: Element) => {
	if (node.tagName === 'A') {
		node.setAttribute('target', '_blank');
		node.setAttribute('rel', 'noopener noreferrer');
	}
};

export function renderMarkdown(md: string, options: { newTab?: boolean } = {}): string {
	if (!md) return '';
	const raw = marked.parse(md, { async: false }) as string;
	if (!options.newTab) return DOMPurify.sanitize(raw, { ADD_ATTR: ['target', 'rel'] });
	DOMPurify.addHook('afterSanitizeAttributes', openInNewTab);
	try {
		return DOMPurify.sanitize(raw, { ADD_ATTR: ['target', 'rel'] });
	} finally {
		DOMPurify.removeHook('afterSanitizeAttributes', openInNewTab);
	}
}
