import { describe, expect, spyOn, test } from 'bun:test';
import { sendNtfy } from '../src/lib/server/notifications/ntfy';
import * as shared from '../src/lib/server/notifications/shared';

describe('ntfy title header', () => {
	for (const [title, environmentName, override, expected] of [
		['Prune completed', 'prod', '', 'Prune completed [prod]'],
		['Image prune completed — api', 'prod', '', 'Image prune completed — api [prod]'],
		['Update', 'Zürich', '', 'Update [Zürich]'],
		['Update', 'prod', '更新完了 ✅', '更新完了 ✅']
	]) {
		test(expected, async () => {
			const send = spyOn(shared, 'notificationFetch').mockResolvedValue(new Response());
			try {
				const url = 'ntfys://example.com/topic?title=' + encodeURIComponent(override);
				const result = await sendNtfy(url, { title, environmentName, message: 'Done' });
				expect(result.success).toBe(true);
				expect(send).toHaveBeenCalledTimes(1);
				const init = send.mock.calls[0][1]!;
				const header = new Headers(init.headers).get('Title')!;
				if (Buffer.byteLength(expected) === expected.length) {
					expect(header).toBe(expected);
				} else {
					expect(header).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
					expect(Buffer.from(header.slice(10, -2), 'base64').toString()).toBe(expected);
				}
				expect(init.body).toBe('Done');
			} finally {
				send.mockRestore();
			}
		});
	}
});
