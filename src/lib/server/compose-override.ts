import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Find a Docker Compose override file alongside the main compose file.
 * Docker Compose auto-discovers these when no -f flag is used, but when -f is required
 * we need to explicitly include the override file.
 */
export function findComposeOverrideFile(stackDir: string, composeFileName: string): string | null {
	const overrideMap: Record<string, string[]> = {
		'compose.yaml': ['compose.override.yaml', 'compose.override.yml'],
		'compose.yml': ['compose.override.yaml', 'compose.override.yml'],
		'docker-compose.yaml': ['docker-compose.override.yaml', 'docker-compose.override.yml'],
		'docker-compose.yml': ['docker-compose.override.yaml', 'docker-compose.override.yml'],
	};
	const candidates = overrideMap[composeFileName] || [];
	for (const name of candidates) {
		const fullPath = join(stackDir, name);
		if (existsSync(fullPath)) return fullPath;
	}
	return null;
}
