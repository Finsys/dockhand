// A lucide icon per DHI catalog category slug, for the category filter dropdown.
import {
	Network, ShieldCheck, Code2, GitBranch, MessageSquare, Workflow, Cpu, BrainCircuit,
	Wrench, FlaskConical, Server, MonitorCog, FileText, Database, Activity, BarChart3, Tag
} from 'lucide-svelte';
import type { Component } from 'svelte';

const ICONS: Record<string, Component> = {
	networking: Network,
	security: ShieldCheck,
	'languages-and-frameworks': Code2,
	'integration-and-delivery': GitBranch,
	'message-queues': MessageSquare,
	'api-management': Workflow,
	'internet-of-things': Cpu,
	'machine-learning-and-ai': BrainCircuit,
	'developer-tools': Wrench,
	'data-science': FlaskConical,
	'web-servers': Server,
	'operating-systems': MonitorCog,
	'content-management-system': FileText,
	'databases-and-storage': Database,
	'monitoring-and-observability': Activity,
	'web-analytics': BarChart3,
};

/** The icon for a category slug, falling back to a generic tag icon. */
export function categoryIcon(slug: string): Component {
	return ICONS[slug] ?? Tag;
}
