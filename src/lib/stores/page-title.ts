import { writable } from 'svelte/store';
import type { Snippet } from 'svelte';
import type { IconComponent } from '$lib/types';

// What the active page's PageHeader is showing. On env-independent views the top header
// bar is otherwise empty (no env picker), so it renders this instead; the page then drops
// its own title row to avoid showing it twice. Set by PageHeader, read by host-info.
// `actions` is PageHeader's slot content (e.g. a refresh button), forwarded so it stays
// next to the title rather than stranded in an otherwise-empty body row.
export interface PageTitle {
	icon: IconComponent | null;
	title: string;
	count?: number | string;
	total?: number;
	iconClass?: string;
	actions?: Snippet;
}

export const pageTitle = writable<PageTitle | null>(null);
