// How the stack editor treats a GET /api/stacks/[name]/compose response. A failure that is
// not "pick the file location" must surface as an error with saving blocked: an empty
// editor would read as an empty compose that Save writes back.
export type ComposeLoad =
	| { kind: 'loaded' }
	| { kind: 'needsLocation'; composePath: string; envPath: string }
	| { kind: 'error'; message: string; composePath: string | null };

export function classifyComposeLoad(ok: boolean, data: unknown): ComposeLoad {
	const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
	if (ok) return { kind: 'loaded' };
	if (d.needsFileLocation === true) {
		return {
			kind: 'needsLocation',
			composePath: typeof d.composePath === 'string' ? d.composePath : '',
			envPath: typeof d.envPath === 'string' ? d.envPath : ''
		};
	}
	const message = typeof d.error === 'string' && d.error ? d.error : typeof d.message === 'string' && d.message ? d.message : '';
	return {
		kind: 'error',
		message,
		composePath: typeof d.composePath === 'string' && d.composePath ? d.composePath : null
	};
}
