import jsyaml from 'js-yaml';

/**
 * Parse compose YAML to extract environment variable interpolation mappings.
 * Returns pairs of [containerEnvKey, interpolationVariable].
 *
 * Handles both `environment:` forms Compose accepts:
 *   - list: `- VAR=${ref}` (quoted or not)
 *   - map:  `VAR: ${ref}` (quoted or not, block or inline, anchors and `<<` merges)
 * and the references `${ref}`, `${ref:-default}`, `${ref-default}`, `${ref:+alt}`,
 * `${ref+alt}`, `${ref:?error}`, `${ref?error}`.
 *
 * The YAML parse reads the real `services.*.environment` structure. The line scan is
 * the original list-only parser, kept so a file the YAML parse cannot read (or a list
 * entry outside `environment:`) maps exactly as before: the result is the union of
 * both, so nothing masked before this parser change goes unmasked now.
 */
export function parseEnvInterpolation(composeContent: string): Array<[string, string]> {
	const results: Array<[string, string]> = [];
	const seen = new Set<string>();
	const add = (containerKey: string, value: string) => {
		for (const varName of interpolationRefs(value)) {
			// Same-name case is handled by direct key matching
			if (containerKey === varName) continue;
			const id = `${containerKey}\0${varName}`;
			if (seen.has(id)) continue;
			seen.add(id);
			results.push([containerKey, varName]);
		}
	};

	for (const [key, value] of environmentEntries(composeContent)) add(key, value);

	const linePattern = /^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)/gm;
	let lineMatch;
	while ((lineMatch = linePattern.exec(composeContent)) !== null) {
		add(lineMatch[1], lineMatch[2]);
	}

	return results;
}

/**
 * The container keys whose values must be masked: the secret names themselves, plus every
 * container key that interpolates one of them in any of the given compose files (the main
 * file and its override, both of which a deploy merges).
 */
export function secretKeysToMask(
	secretKeyNames: Iterable<string>,
	composeContents: Array<string | null | undefined>
): Set<string> {
	const keys = new Set(secretKeyNames);
	if (keys.size === 0) return keys;

	const secretNames = new Set(keys);
	for (const content of composeContents) {
		if (!content) continue;
		for (const [containerKey, varName] of parseEnvInterpolation(content)) {
			if (secretNames.has(varName)) keys.add(containerKey);
		}
	}
	return keys;
}

function interpolationRefs(value: string): string[] {
	const varPattern = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:[:\-\+\?][^}]*)?\}/g;
	return Array.from(value.matchAll(varPattern), (m) => m[1]);
}

// Core scalars plus merge keys, as compose-validate/env-file-paths.ts loads a compose.
const { merge } = (jsyaml as unknown as { types: { merge: jsyaml.Type } }).types;
const COMPOSE_SCHEMA = jsyaml.CORE_SCHEMA.extend({ implicit: [merge] });

/** [key, value] of every string-valued `environment` entry of every service. */
function environmentEntries(composeContent: string): Array<[string, string]> {
	let doc: unknown;
	try {
		doc = jsyaml.load(composeContent, { schema: COMPOSE_SCHEMA });
	} catch {
		return [];
	}
	const services = (doc as { services?: unknown } | null)?.services;
	if (!services || typeof services !== 'object') return [];

	const entries: Array<[string, string]> = [];
	for (const service of Object.values(services)) {
		const env = (service as { environment?: unknown } | null)?.environment;
		if (Array.isArray(env)) {
			for (const item of env) {
				if (typeof item !== 'string') continue;
				const eq = item.indexOf('=');
				if (eq > 0) entries.push([item.slice(0, eq), item.slice(eq + 1)]);
			}
		} else if (env && typeof env === 'object') {
			for (const [key, value] of Object.entries(env)) {
				if (typeof value === 'string') entries.push([key, value]);
			}
		}
	}
	return entries;
}
