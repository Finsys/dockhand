// Which top-bar chrome a route shows. The scope routes manage several environments at
// once; logs/terminal/registry follow the one selected env; everything else (the
// dashboard included - it shows every env as tiles) depends on no selected env, so it
// shows neither the env picker nor the host strip, and the page title moves into the top
// bar instead. host-info.svelte and PageHeader.svelte both read these so they agree.

// Terminal offers a container list merged across the scope (the session itself still runs
// on the one container's env), so it takes the multi-select scope picker like the resource
// routes. Logs and registry stay single-env.
const SCOPE_ROUTE = /^\/(containers|stacks|volumes|networks|images|terminal)(\/|$)/;
const ENV_SINGLE_ROUTE = /^\/(logs|registry)(\/|$)/;

export function isScopeRoute(pathname: string): boolean {
	return SCOPE_ROUTE.test(pathname);
}

export function isEnvSingleRoute(pathname: string): boolean {
	return ENV_SINGLE_ROUTE.test(pathname);
}

/** Whether the environment picker (dropdown) shows on this route. */
export function showsEnvPicker(pathname: string): boolean {
	return isScopeRoute(pathname) || isEnvSingleRoute(pathname);
}

/** Whether the single-host detail strip shows on this route. */
export function showsHostStrip(pathname: string): boolean {
	return isScopeRoute(pathname) || isEnvSingleRoute(pathname);
}

/** An env-independent view: no picker, no host strip - the page title fills the top bar. */
export function isEnvIndependentRoute(pathname: string): boolean {
	return !showsEnvPicker(pathname);
}
