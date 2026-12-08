// Parse the terminal WebSocket's ?envId query into an environment id.
//
// An environment id is a positive integer. Anything else - missing, non-numeric,
// zero or negative - resolves to undefined, the one canonical "no environment"
// value shared by the auth gate and the connection router.
//
// server.js mirrors this inline (it parses the query before any auth and cannot
// import the TS at runtime); keep the two in sync.
export function parseTerminalEnvId(envIdParam: string | null | undefined): number | undefined {
	const parsed = envIdParam ? parseInt(envIdParam, 10) : undefined;
	return Number.isInteger(parsed) && (parsed as number) > 0 ? parsed : undefined;
}
