/**
 * Static address on the primary network: which networks take one, and the payload fields the
 * container create/update API reads (networkIpv4Address / networkIpv6Address).
 */

/** A user-defined network listed by the daemon takes a static address; the defaults and shared modes do not. */
export function primaryTakesStaticIp(networkMode: string, listedNetworkNames: string[] | null): boolean {
	if (!networkMode || ['bridge', 'host', 'none'].includes(networkMode) || networkMode.startsWith('container:')) return false;
	return !!listedNetworkNames?.includes(networkMode);
}

export interface PrimaryAddressFields {
	networkIpv4Address?: string | null;
	networkIpv6Address?: string | null;
}

/**
 * Create sends only the addresses that are filled in. Update sends the value or null, which
 * clears it (#1119); when the primary does not take an address the fields are left out, so a
 * network list that failed to load never clears an existing address.
 */
export function primaryAddressFields(
	mode: 'create' | 'edit',
	takesStaticIp: boolean,
	cfg: { ipv4Address?: string; ipv6Address?: string } | undefined
): PrimaryAddressFields {
	if (!takesStaticIp) return {};
	const ipv4 = cfg?.ipv4Address?.trim() || '';
	const ipv6 = cfg?.ipv6Address?.trim() || '';
	if (mode === 'edit') return { networkIpv4Address: ipv4 || null, networkIpv6Address: ipv6 || null };
	const fields: PrimaryAddressFields = {};
	if (ipv4) fields.networkIpv4Address = ipv4;
	if (ipv6) fields.networkIpv6Address = ipv6;
	return fields;
}
