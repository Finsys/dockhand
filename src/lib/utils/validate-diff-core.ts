// Compose Validate findings of the deployed and the new compose, compared without line
// numbers: lines shift when the file changes, the rule, service and message do not.

export interface ComparableFinding {
	ruleId: string;
	service?: string;
	message: string;
}

const keyOf = (f: ComparableFinding) => `${f.ruleId}|${f.service ?? ''}|${f.message}`;

/** Findings the new version adds, and the ones it removes, counting duplicates. */
export function compareFindings<T extends ComparableFinding>(before: T[], after: T[]): { introduced: T[]; resolved: T[] } {
	const remaining = new Map<string, number>();
	for (const f of before) remaining.set(keyOf(f), (remaining.get(keyOf(f)) ?? 0) + 1);
	const introduced: T[] = [];
	for (const f of after) {
		const n = remaining.get(keyOf(f)) ?? 0;
		if (n > 0) remaining.set(keyOf(f), n - 1);
		else introduced.push(f);
	}
	const left = new Map(remaining);
	const resolved: T[] = [];
	for (const f of before) {
		const n = left.get(keyOf(f)) ?? 0;
		if (n > 0) {
			resolved.push(f);
			left.set(keyOf(f), n - 1);
		}
	}
	return { introduced, resolved };
}

interface ReviewedFile {
	path: string;
	status: 'added' | 'modified' | 'deleted' | 'renamed';
	oldContent: string | null;
	newContent: string | null;
}

export interface ValidateInputs {
	/** The compose file changed but the review left its content out (too large, binary). */
	unavailable: boolean;
	oldCompose: string | null;
	newCompose: string | null;
	/** .env beside the compose file, then the additional env file, as the deploy layers them. */
	oldEnvTexts: [string, string];
	newEnvTexts: [string, string];
}

/**
 * The deployed and the reviewed compose file with the env files each one deploys with.
 * Files the change does not touch keep their deployed content.
 */
export function buildValidateInputs(args: {
	composePath: string;
	envFilePath: string | null;
	files: ReviewedFile[];
	deployedCompose: string | null;
	deployedDotEnv: string;
	deployedAdditional: string;
}): ValidateInputs {
	const byPath = new Map(args.files.map((f) => [f.path, f]));
	const dir = args.composePath.includes('/') ? args.composePath.slice(0, args.composePath.lastIndexOf('/') + 1) : '';
	const versions = (path: string | null, deployed: string | null): [string | null, string | null] => {
		const f = path ? byPath.get(path) : undefined;
		if (!f) return [deployed, deployed];
		return [f.status === 'added' ? null : f.oldContent, f.status === 'deleted' ? null : f.newContent];
	};
	const [oldCompose, newCompose] = versions(args.composePath, args.deployedCompose);
	const composeFile = byPath.get(args.composePath);
	const unavailable = !!composeFile && composeFile.status !== 'deleted' && composeFile.newContent === null;
	const [oldDot, newDot] = versions(`${dir}.env`, args.deployedDotEnv);
	const [oldAdd, newAdd] = args.envFilePath && args.envFilePath !== `${dir}.env` ? versions(args.envFilePath, args.deployedAdditional) : [args.deployedAdditional, args.deployedAdditional];
	return {
		unavailable,
		oldCompose,
		newCompose,
		oldEnvTexts: [oldDot ?? '', oldAdd ?? ''],
		newEnvTexts: [newDot ?? '', newAdd ?? '']
	};
}
