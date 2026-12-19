import { describe, test, expect } from 'bun:test';
import { Text } from '@codemirror/state';
import { worstBySeverityPerLine, messagesForLine, buildLintDecorations, buildLintGutter, type LintMarker } from '../src/lib/utils/lint-markers';

const mk = (line: number, severity: LintMarker['severity'], message = `m${line}`): LintMarker => ({ line, severity, ruleId: 'R', message });
const doc = Text.of(['a', 'b', 'c']);

describe('lint markers', () => {
	test('the worst severity on a line wins', () => {
		const worst = worstBySeverityPerLine([mk(1, 'info'), mk(1, 'error'), mk(1, 'warn'), mk(2, 'warn'), mk(2, 'info')]);
		expect([...worst.entries()]).toEqual([[1, 'error'], [2, 'warn']]);
	});

	test('the tooltip lists every message on the line', () => {
		expect(messagesForLine([mk(1, 'warn', 'first'), mk(2, 'warn', 'other'), mk(1, 'info', 'second')], 1)).toBe('first\nsecond');
	});

	test('one decoration and one gutter icon per line, lines outside the document dropped', () => {
		const markers = [mk(1, 'warn'), mk(1, 'error'), mk(3, 'info'), mk(0, 'error'), mk(4, 'error')];
		expect(buildLintDecorations(doc, markers).size).toBe(2);
		expect(buildLintGutter(doc, markers).size).toBe(2);
	});
});
