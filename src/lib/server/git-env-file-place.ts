import { copyFileSync, existsSync, lstatSync, realpathSync, rmSync, constants } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { stackEnvFileTarget } from './git-stack-env-path';

function isSymlink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * The env file's name inside the copied directory. A file outside it is copied in first,
 * so the deploy, the Hawser file map and start/stop all find it in the stack directory.
 * The clone's content comes from the repository, so the copy never writes through a link.
 */
export function placeEnvFileInSourceDir(repoPath: string, composeDir: string, envFilePath: string, logPrefix: string): string {
	const target = stackEnvFileTarget(relative(composeDir, envFilePath));
	if (!target.copyIn) return target.name;

	const realDir = realpathSync(composeDir);
	const realRepo = realpathSync(repoPath);
	if (realDir !== realRepo && !realDir.startsWith(realRepo + sep)) {
		throw new Error('The copied directory resolves outside the repository');
	}
	const dest = join(composeDir, target.name);
	if (existsSync(dest) || isSymlink(dest)) {
		console.warn(`${logPrefix} The repository has its own ${target.name}; it is replaced by the configured env file`);
		rmSync(dest, { force: true });
	}
	copyFileSync(envFilePath, dest, constants.COPYFILE_EXCL);
	console.log(`${logPrefix} Env file is outside the copied directory, copied in as ${target.name}`);
	return target.name;
}
