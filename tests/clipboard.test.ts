import { describe, it, expect, mock } from 'bun:test';
import { copyToClipboard } from '../src/lib/utils/clipboard';

const openSelector = '[role="dialog"][data-state="open"]';

async function testFallback(
	focusedDialog: boolean,
	hasOpenDialog: boolean
) {
	const hiddenDialog = {
		appendChild: mock(() => {}),
		removeChild: mock(() => {})
	};

	const openDialog = {
		appendChild: mock(() => {}),
		removeChild: mock(() => {})
	};

	const body = {
		appendChild: mock(() => {}),
		removeChild: mock(() => {})
	};

	const active = {
		closest: mock((selector: string) =>
			focusedDialog && selector === openSelector ? openDialog : null
		),
		focus: mock(() => {})
	};

	const textarea = {
		value: '',
		style: {},
		setAttribute: mock(() => {}),
		focus: mock(() => {}),
		select: mock(() => {}),
		setSelectionRange: mock(() => {})
	};

	const documentMock = {
		activeElement: active,
		body,
		querySelector: mock((selector: string) => {
			if (selector === '[role="dialog"]') return hiddenDialog;
			if (selector === openSelector && hasOpenDialog) return openDialog;
			return null;
		}),
		createElement: mock(() => textarea),
		execCommand: mock(() => true)
	};

	const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
	const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

	try {
		Object.defineProperty(globalThis, 'document', {
			configurable: true,
			value: documentMock
		});
		Object.defineProperty(globalThis, 'navigator', {
			configurable: true,
			value: {}
		});

		const text = 'example:latest@sha256:1234567890';
		expect(await copyToClipboard(text)).toBe(true);

		const host = hasOpenDialog ? openDialog : body;

		expect(hiddenDialog.appendChild).not.toHaveBeenCalled();
		expect(host.appendChild).toHaveBeenCalledWith(textarea);
		expect(host.removeChild).toHaveBeenCalledWith(textarea);
		expect(textarea.value).toBe(text);
		expect(textarea.focus).toHaveBeenCalled();
		expect(textarea.select).toHaveBeenCalled();
		expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, text.length);
		expect(documentMock.execCommand).toHaveBeenCalledWith('copy');
		expect(active.focus).toHaveBeenCalled();
	} finally {
		if (originalDocument) {
			Object.defineProperty(globalThis, 'document', originalDocument);
		} else {
			Reflect.deleteProperty(globalThis, 'document');
		}
		if (originalNavigator) {
			Object.defineProperty(globalThis, 'navigator', originalNavigator);
		} else {
			Reflect.deleteProperty(globalThis, 'navigator');
		}
	}
}

describe('clipboard HTTP fallback', () => {
	it('uses the focused open dialog instead of an earlier hidden dialog', async () => {
		await testFallback(true, true);
	});

	it('uses the open dialog when focus is outside it', async () => {
		await testFallback(false, true);
	});

	it('uses document.body when no dialog is open', async () => {
		await testFallback(false, false);
	});
});
