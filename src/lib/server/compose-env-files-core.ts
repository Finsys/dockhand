import { dirname, join, resolve } from 'node:path';

/**
 * The env files compose reads for a stack, lowest precedence first: the .env beside the
 * compose file, then a configured env file when it is another file. The local path passes
 * them as --env-file; a Hawser deploy reads them in the same order and injects the values.
 */
export function composeEnvFiles(composePath: string | undefined, envPath: string | undefined): string[] {
	const files: string[] = [];
	const dotEnv = composePath ? join(dirname(composePath), '.env') : undefined;
	if (dotEnv) files.push(dotEnv);
	if (envPath && (!dotEnv || resolve(envPath) !== resolve(dotEnv))) files.push(envPath);
	return files;
}
