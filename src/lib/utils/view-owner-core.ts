// Tracks which signed-in user the client-side stores belong to. A session that expires
// on a navigation never reaches logout, so a different user signing in must drop them too.
export interface ViewOwner {
	claim(userId: number | null | undefined): void;
	release(): void;
}

export function createViewOwner(reset: () => void): ViewOwner {
	let owner: number | null = null;
	return {
		claim(userId) {
			if (userId == null) return;
			if (owner !== null && owner !== userId) reset();
			owner = userId;
		},
		release() {
			owner = null;
		}
	};
}
