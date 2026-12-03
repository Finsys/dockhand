import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';

export const PLACEHOLDER = '/__dockhand_base__';
const MARKER = '.base_path';

export function normalizeBase(raw) {
	const base = (raw ?? '').trim().replace(/\/+$/, '');
	if (base && !/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) {
		throw new Error(`Invalid BASE_PATH "${raw}": use a path like /dockhand (letters, digits, . _ ~ -)`);
	}
	return base;
}

export function rebase(src, dst, rawBase) {
	const base = normalizeBase(rawBase);
	const marker = join(dst, MARKER);
	if (existsSync(marker) && readFileSync(marker, 'utf8') === base) return false;

	rmSync(dst, { recursive: true, force: true });
	cpSync(src, dst, { recursive: true });
	for (const dir of readdirSync(dst)) {
		const from = join(dst, dir, PLACEHOLDER);
		if (!existsSync(from)) continue;
		cpSync(from, join(dst, dir, base), { recursive: true });
		rmSync(from, { recursive: true });
	}
	for (const entry of readdirSync(dst, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || /\.(gz|br)$/.test(entry.name)) continue;
		const file = join(entry.parentPath, entry.name);
		const text = readFileSync(file, 'utf8');
		if (!text.includes(PLACEHOLDER)) continue;
		const out = text.replaceAll(PLACEHOLDER, base);
		writeFileSync(file, out);
		if (existsSync(`${file}.gz`)) writeFileSync(`${file}.gz`, gzipSync(out));
		if (existsSync(`${file}.br`)) writeFileSync(`${file}.br`, brotliCompressSync(out));
	}
	writeFileSync(marker, base);
	return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [src, dst, base] = process.argv.slice(2);
	try {
		if (rebase(src, dst, base)) console.log(`Build served under base path "${normalizeBase(base) || '/'}"`);
	} catch (err) {
		console.error(`ERROR: ${err.message}`);
		process.exit(1);
	}
}
