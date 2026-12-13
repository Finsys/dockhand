// The cached dashboard tiles may be reused only while they cover exactly the environments
// the server lists for this user; any other cache belongs to another user or an old role.
export function sameTileIds(tiles: readonly { id: number }[], envs: readonly { id: number }[]): boolean {
	if (tiles.length === 0 || tiles.length !== envs.length) return false;
	const ids = new Set(envs.map((e) => e.id));
	return tiles.every((t) => ids.has(t.id));
}
