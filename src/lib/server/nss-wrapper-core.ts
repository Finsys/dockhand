// Pure decision logic for the libnss_wrapper passwd shim, unit-testable with no real
// filesystem or process UID. See nss-wrapper.ts for the runtime wiring.

export interface NssWrapperInputs {
	uid: number | undefined;
	gid: number | undefined;
	/** /etc/passwd contents, or null if unreadable. */
	passwd: string | null;
	/** /etc/group contents, or null if unreadable. */
	group: string | null;
	/** Whether libnss_wrapper.so exists. */
	wrapperAvailable: boolean;
}

export type NssWrapperPlan =
	| { kind: 'none' } // UID already resolvable, root, or passwd/group unreadable: do nothing
	| { kind: 'unavailable'; uid: number } // UID missing but no wrapper: warn, do nothing
	| { kind: 'wrap'; uid: number; passwdContent: string; groupContent: string };

function uidPresent(passwd: string, uid: number): boolean {
	return passwd.split('\n').some((line) => line.split(':')[2] === String(uid));
}

/**
 * Decide whether the current UID needs a synthetic passwd entry and, if so, the passwd
 * and group file contents to write. Pure - all environment is passed in.
 */
export function planNssWrapper(input: NssWrapperInputs): NssWrapperPlan {
	const { uid } = input;
	if (uid === undefined || uid === 0) return { kind: 'none' }; // root or unavailable
	if (input.passwd === null || input.group === null) return { kind: 'none' }; // cannot read passwd/group
	if (uidPresent(input.passwd, uid)) return { kind: 'none' };
	if (!input.wrapperAvailable) return { kind: 'unavailable', uid };

	const gid = input.gid ?? uid;
	const passwdEntry = `dockhand:x:${uid}:${gid}:Dockhand:/home/dockhand:/bin/sh`;
	const passwdContent = input.passwd.trimEnd() + '\n' + passwdEntry + '\n';

	const gidExists = input.group.split('\n').some((line) => line.split(':')[2] === String(gid));
	const groupContent = gidExists ? input.group : input.group.trimEnd() + '\n' + `dockhand:x:${gid}:\n`;

	return { kind: 'wrap', uid, passwdContent, groupContent };
}
