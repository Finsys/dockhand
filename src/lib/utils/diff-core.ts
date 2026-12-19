import { Text } from '@codemirror/state';
import { Chunk } from '@codemirror/merge';

export type DiffLanguage = 'yaml' | 'json' | 'dotenv' | 'shell' | 'dockerfile' | 'toml' | 'ini' | 'plain';

/** Syntax mode for a file in a diff, from its name. */
export function diffLanguageForPath(path: string): DiffLanguage {
	const name = path.split('/').pop()?.toLowerCase() ?? '';
	if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return 'dotenv';
	if (name === 'dockerfile' || name.startsWith('dockerfile.') || name.endsWith('.dockerfile')) return 'dockerfile';
	const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
	switch (ext) {
		case 'yml':
		case 'yaml':
			return 'yaml';
		case 'json':
			return 'json';
		case 'sh':
		case 'bash':
			return 'shell';
		case 'toml':
			return 'toml';
		case 'ini':
		case 'conf':
		case 'cfg':
		case 'properties':
			return 'ini';
		default:
			return 'plain';
	}
}

/** Lines added and removed between two texts, counted the way the diff view shows them. */
export function diffLineStats(oldText: string, newText: string): { added: number; removed: number } {
	const a = Text.of(oldText.split('\n'));
	const b = Text.of(newText.split('\n'));
	let added = 0;
	let removed = 0;
	// Same scan limit as the merge view, so a large rewrite cannot stall the page.
	for (const chunk of Chunk.build(a, b, { scanLimit: 500 })) {
		if (chunk.endA > chunk.fromA) removed += a.lineAt(chunk.endA - 1).number - a.lineAt(chunk.fromA).number + 1;
		if (chunk.endB > chunk.fromB) added += b.lineAt(chunk.endB - 1).number - b.lineAt(chunk.fromB).number + 1;
	}
	return { added, removed };
}
