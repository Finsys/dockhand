import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import changelog from '$lib/data/changelog.json';
import upgradeNotesMd from '$lib/data/upgrade-notes.md?raw';
import { parseUpgradeNotes, notesFor } from '$lib/utils/upgrade-notes-core';

const upgradeNotes = parseUpgradeNotes(upgradeNotesMd);
const withNotes = changelog.map((entry) => {
	const notes = notesFor(upgradeNotes, entry.version);
	return notes ? { ...entry, upgradeNotes: notes } : entry;
});

/**
 * GET /api/changelog - Dockhand changelog
 *
 * @openapi
 * summary: Return the bundled Dockhand changelog data
 * description: A release with behaviour changes to check before updating carries `upgradeNotes`, the markdown of its section in the bundled upgrade notes.
 * resp-200: array<{version:string!, date:string, comingSoon:boolean, imageTag:string, upgradeNotes:string, changes:array<{type:string!, text:string!, docs:string}>}>
 * resp-200-example: [{"version":"1.0.39","date":"2026-06-01","imageTag":"fnsys/dockhand:v1.0.39","changes":[{"type":"fix","text":"image export streams large images (#123)","docs":"images"}]}]
 */
export const GET: RequestHandler = async () => {
	return json(withNotes);
};
