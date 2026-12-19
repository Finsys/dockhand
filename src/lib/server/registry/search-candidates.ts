// Repository names to probe directly before falling back to the catalog: per-repository
// auth works on every v2 registry, while the catalog is often refused (GitLab, Harbor).
import { parseRegistryUrl } from '../../utils/registry-url';

/** The term itself when it names a repo path, and the term under the registry URL's org path. */
export function directSearchCandidates(registryUrl: string, term: string): string[] {
	const candidates: string[] = [];
	if (term.includes('/')) candidates.push(term);
	const orgPrefix = parseRegistryUrl(registryUrl).path.replace(/^\//, '');
	if (orgPrefix && !term.startsWith(orgPrefix + '/')) candidates.push(`${orgPrefix}/${term}`);
	return candidates;
}
