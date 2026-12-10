import { clearViewCaches } from '$lib/utils/view-cache';
import { createViewOwner } from '$lib/utils/view-owner-core';
import { licenseStore } from './license';
import { writable, derived } from 'svelte/store';
import { environments } from './environment';
import { environmentScope } from './environment-scope';
import { containerScope, scopeOverlay } from './container-scope';
import { containerStore } from './containers';
import { dashboardData } from './dashboard';
import { m } from '$lib/paraglide/messages.js';

export interface Permissions {
	containers: string[];
	images: string[];
	volumes: string[];
	networks: string[];
	stacks: string[];
	environments: string[];
	registries: string[];
	notifications: string[];
	configsets: string[];
	settings: string[];
	users: string[];
	git: string[];
	license: string[];
	audit_logs: string[];
	activity: string[];
	schedules: string[];
	backups: string[];
	templates: string[];
	secrets: string[];
}

export interface AuthUser {
	id: number;
	username: string;
	email?: string;
	displayName?: string;
	avatar?: string;
	isAdmin: boolean;
	provider: 'local' | 'ldap' | 'oidc' | 'passkey';
	permissions: Permissions;
}

export interface AuthState {
	user: AuthUser | null;
	loading: boolean;
	authEnabled: boolean;
	authenticated: boolean;
}


/**
 * Drop everything the signed-in user was shown, so the next user signed in to this tab
 * neither sees those lists nor starts in the previous user's multi-environment scope.
 */
export function resetUserViewState(): void {
	viewOwner.release();
	environments.clear();
	clearViewCaches();
	environmentScope.clear();
	containerScope.setScope([]);
	scopeOverlay.clear();
	containerStore.clear();
	dashboardData.reset();
	try {
		localStorage.removeItem('dockhand_activity_filters');
		localStorage.removeItem('dockhand_audit_filters');
		localStorage.removeItem('dockhand-dashboard-label-filter');
	} catch {
		// storage blocked: nothing was saved either
	}
}

const viewOwner = createViewOwner(resetUserViewState);

function createAuthStore() {
	const { subscribe, set, update } = writable<AuthState>({
		user: null,
		loading: true,
		authEnabled: false,
		authenticated: false
	});

	return {
		subscribe,

		/**
		 * Check current session status
		 * Should be called on app init
		 */
		async check() {
			update(state => ({ ...state, loading: true }));
			try {
				const response = await fetch('/api/auth/session');
				const data = await response.json();

				if (data.error) {
					set({
						user: null,
						loading: false,
						authEnabled: false,
						authenticated: false
					});
					return;
				}

				viewOwner.claim(data.user?.id);
				set({
					user: data.user || null,
					loading: false,
					authEnabled: data.authEnabled,
					authenticated: data.authenticated
				});
			} catch {
				set({
					user: null,
					loading: false,
					authEnabled: false,
					authenticated: false
				});
			}
		},

		/**
		 * Login with username and password
		 */
		async login(username: string, password: string, mfaToken?: string, provider: string = 'local'): Promise<{
			success: boolean;
			error?: string;
			requiresMfa?: boolean;
		}> {
			try {
				const response = await fetch('/api/auth/login', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ username, password, mfaToken, provider })
				});

				const data = await response.json();

				if (!response.ok) {
					return { success: false, error: data.error || m.login_error_failed() };
				}

				if (data.requiresMfa) {
					return { success: true, requiresMfa: true };
				}

				if (data.success && data.user) {
					// Refresh session to get full user with permissions
					await this.check();
					return { success: true };
				}

				return { success: false, error: m.login_error_failed() };
			} catch (error) {
				return { success: false, error: m.auth_network_error() };
			}
		},

		/**
		 * Logout and clear session
		 */
		async logout() {
			let logoutUrl: string | undefined;
			try {
				const response = await fetch('/api/auth/logout', { method: 'POST' });
				// An OIDC session ends at the provider too, or the next sign-in walks
				// straight back into the same account without being asked.
				const data = await response.json().catch(() => null);
				if (data?.logoutUrl) logoutUrl = data.logoutUrl;
			} finally {
				// Clear auth state
				set({
					user: null,
					loading: false,
					authEnabled: true, // Keep authEnabled as we know it was on
					authenticated: false
				});
				resetUserViewState();
			}

			// After the local state is clear, so a provider that never redirects back
			// still leaves this tab signed out.
			if (logoutUrl) window.location.href = logoutUrl;

			// Where the caller should send somebody who has just signed out. The login
			// form, explicitly: a provider whose session is still open would sign them
			// straight back in if the page went looking for one on its own.
			return { logoutUrl: logoutUrl ?? null, next: '/login?local=1' };
		},

		/**
		 * Check if user has a specific permission
		 * When auth is disabled, returns true (full access)
		 */
		hasPermission(user: AuthUser | null, authEnabled: boolean, resource: keyof Permissions, action: string): boolean {
			// If auth is disabled, everything is allowed
			if (!authEnabled) return true;

			// If no user and auth is enabled, deny
			if (!user) return false;

			// Admins can do anything
			if (user.isAdmin) return true;

			// Check specific permission
			const permissions = user.permissions[resource];
			return permissions?.includes(action) ?? false;
		}
	};
}

export const authStore = createAuthStore();

// Derived store for easy permission checking
export const canAccess = derived(authStore, ($auth) => {
	return (resource: keyof Permissions, action: string): boolean => {
		// If auth is disabled, everything is allowed
		if (!$auth.authEnabled) return true;

		// If not authenticated and auth is enabled, deny
		if (!$auth.authenticated || !$auth.user) return false;

		// Admins can do anything
		if ($auth.user.isAdmin) return true;

		// Check specific permission
		const permissions = $auth.user.permissions?.[resource];
		return permissions?.includes(action) ?? false;
	};
});

// Derived store to check if user has ANY permission for a resource
// Used for menu visibility - show menu if user has any access to that resource
export const hasAnyAccess = derived(authStore, ($auth) => {
	return (resource: keyof Permissions): boolean => {
		// If auth is disabled, everything is allowed
		if (!$auth.authEnabled) return true;

		// If not authenticated and auth is enabled, deny
		if (!$auth.authenticated || !$auth.user) return false;

		// Admins can do anything
		if ($auth.user.isAdmin) return true;

		// Check if user has ANY permission for this resource
		const permissions = $auth.user.permissions?.[resource];
		return permissions && permissions.length > 0;
	};
});

// Derived store for whether auth is required for the current session
export const requiresAuth = derived(authStore, ($auth) => {
	return $auth.authEnabled && !$auth.authenticated;
});

/** Instance-level actions (system jobs, the host Dockhand runs on) are admin-only under Enterprise RBAC. */
export const canManageInstance = derived([authStore, licenseStore], ([$auth, $license]) =>
	!$auth.authEnabled || !$license.isEnterprise || ($auth.user?.isAdmin ?? false)
);

/** Browsing the host Dockhand runs on (stack locations, adopting from disk). */
export const canBrowseDockhandHost = canManageInstance;

// Derived store for admin check - true if auth disabled OR user is admin
export const isAdmin = derived(authStore, ($auth) => {
	if (!$auth.authEnabled) return true;
	return $auth.user?.isAdmin ?? false;
});
