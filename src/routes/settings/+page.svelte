<svelte:head>
	<title>{m.nav_settings()} - Dockhand</title>
</svelte:head>

<script lang="ts">
	import { base } from '$app/paths';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import * as Tabs from '$lib/components/ui/tabs';
	import {
		Settings,
		Globe,
		Download,
		Layers,
		Bell,
		Crown,
		Users,
		Info,
		GitBranch,
		Tags,
		KeyRound,
		Archive
	} from 'lucide-svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { m } from '$lib/paraglide/messages.js';

	// Import tab components
	import GeneralTab from './general/GeneralTab.svelte';
	import EnvironmentsTab from './environments/EnvironmentsTab.svelte';
	import LabelsTab from './labels/LabelsTab.svelte';
	import RegistriesTab from './registries/RegistriesTab.svelte';
	import GitTab from './git/GitTab.svelte';
	import SecretsTab from './secrets/SecretsTab.svelte';
	import ConfigSetsTab from './config-sets/ConfigSetsTab.svelte';
	import NotificationsTab from './notifications/NotificationsTab.svelte';
	import BackupsTab from './backups/BackupsTab.svelte';
	import AuthTab from './auth/AuthTab.svelte';
	import LicenseTab from './license/LicenseTab.svelte';
	import AboutTab from './about/AboutTab.svelte';

	// Tab state from URL
	let activeTab = $derived($page.url.searchParams.get('tab') || 'general');
	let editEnvId = $derived($page.url.searchParams.get('edit'));
	let newEnv = $derived($page.url.searchParams.get('new') === 'true');

	function handleTabChange(tab: string) {
		goto(`${base}/settings?tab=${tab}`, { replaceState: true, noScroll: true });
	}
</script>

<div class="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
	<div class="shrink-0 flex flex-wrap justify-between items-center gap-3 min-h-8">
		<PageHeader icon={Settings} title={m.nav_settings()} showConnection={false} />
	</div>

	<Tabs.Root value={activeTab} onValueChange={handleTabChange} class="w-full flex-1 min-h-0 flex flex-col">
		<Tabs.List class="w-full flex flex-wrap h-auto gap-1 p-1">
			<Tabs.Trigger value="general" class="flex-1 flex items-center justify-center gap-1.5">
				<Settings class="w-4 h-4" />
				{m.settings_page_tab_general()}
			</Tabs.Trigger>
			<Tabs.Trigger value="environments" class="flex-1 flex items-center justify-center gap-1.5">
				<Globe class="w-4 h-4" />
				{m.settings_page_tab_environments()}
			</Tabs.Trigger>
			<Tabs.Trigger value="labels" class="flex-1 flex items-center justify-center gap-1.5">
				<Tags class="w-4 h-4" />
				{m.settings_page_tab_labels()}
			</Tabs.Trigger>
			<Tabs.Trigger value="registries" class="flex-1 flex items-center justify-center gap-1.5">
				<Download class="w-4 h-4" />
				{m.settings_page_tab_registries()}
			</Tabs.Trigger>
			<Tabs.Trigger value="git" class="flex-1 flex items-center justify-center gap-1.5">
				<GitBranch class="w-4 h-4" />
				Git
			</Tabs.Trigger>
			<Tabs.Trigger value="secrets" class="flex-1 flex items-center justify-center gap-1.5">
				<KeyRound class="w-4 h-4" />
				{m.settings_page_tab_secrets()}
			</Tabs.Trigger>
			<Tabs.Trigger value="config-sets" class="flex-1 flex items-center justify-center gap-1.5">
				<Layers class="w-4 h-4" />
				{m.settings_page_tab_config_sets()}
			</Tabs.Trigger>
			<Tabs.Trigger value="notifications" class="flex-1 flex items-center justify-center gap-1.5">
				<Bell class="w-4 h-4" />
				{m.settings_page_tab_notifications()}
			</Tabs.Trigger>
			<!-- BETA GATE: Backups tab hidden unless FEAT_BACKUPS_ENABLED (see features.ts) -->
			{#if $page.data.backupsEnabled}
				<Tabs.Trigger value="backups" class="flex-1 flex items-center justify-center gap-1.5">
					<Archive class="w-4 h-4" />
					{m.nav_backups()}
				</Tabs.Trigger>
			{/if}
			<Tabs.Trigger value="auth" class="flex-1 flex items-center justify-center gap-1.5">
				<Users class="w-4 h-4" />
				{m.settings_page_tab_auth()}
			</Tabs.Trigger>
			<Tabs.Trigger value="license" class="flex-1 flex items-center justify-center gap-1.5">
				<Crown class="w-4 h-4" />
				{m.settings_page_tab_license()}
			</Tabs.Trigger>
			<Tabs.Trigger value="about" class="flex-1 flex items-center justify-center gap-1.5">
				<Info class="w-4 h-4" />
				{m.settings_page_tab_about()}
			</Tabs.Trigger>
		</Tabs.List>

		<Tabs.Content value="general" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'general'}<GeneralTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="environments" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'environments'}<EnvironmentsTab {editEnvId} {newEnv} />{/if}
		</Tabs.Content>

		<Tabs.Content value="labels" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'labels'}<LabelsTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="registries" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'registries'}<RegistriesTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="git" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'git'}<GitTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="secrets" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'secrets'}<SecretsTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="config-sets" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'config-sets'}<ConfigSetsTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="notifications" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'notifications'}<NotificationsTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="backups" class="flex-1 min-h-0 overflow-y-auto">
			{#if activeTab === 'backups'}<BackupsTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="auth" class="flex-1 min-h-0 flex flex-col">
			{#if activeTab === 'auth'}<AuthTab onTabChange={handleTabChange} />{/if}
		</Tabs.Content>

		<Tabs.Content value="license" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'license'}<LicenseTab />{/if}
		</Tabs.Content>

		<Tabs.Content value="about" class="flex-1 min-h-0 overflow-y-auto pr-5">
			{#if activeTab === 'about'}<AboutTab />{/if}
		</Tabs.Content>
	</Tabs.Root>
</div>
