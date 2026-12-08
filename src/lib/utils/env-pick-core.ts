// Which environment a create dialog starts on when several are on screen. No store imports, tested.

/** The requested one (e.g. the row the dialog was opened from), else the current, else the first. */
export function initialEnvPick(
	choices: readonly { id: number }[],
	requested: number | null | undefined,
	current: number | null | undefined
): number | null {
	if (requested != null && choices.some((e) => e.id === requested)) return requested;
	if (current != null && choices.some((e) => e.id === current)) return current;
	return choices[0]?.id ?? null;
}
