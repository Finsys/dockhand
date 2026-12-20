/**
 * Identifying Dockhand's own container when /proc/self/mountinfo names the wrong one.
 * The case that matters: `network_mode: service:<sidecar>` makes mountinfo resolve to the
 * network owner (a Tailscale / Gluetun container), so the self-inspect lands on the sidecar
 * and must then find the real Dockhand container in the container list.
 */
import { describe, test, expect } from 'bun:test';
import {
	isDockhandContainer,
	pickDockhandContainerId,
	correctOwnContainerId,
	type ContainerListEntry
} from '../src/lib/server/own-container-identity-core';

const DATA_DIR = '/app/data';

const dockhand = (over: Partial<ContainerListEntry> = {}): ContainerListEntry => ({
	Id: 'd666d41089d9466ffc96693b775473844a3af008a1acc61ba82ce5ee5006b695',
	Config: { Image: 'fnsys/dockhand:latest' },
	State: 'running',
	Mounts: [
		{ Source: '/srv/dockhand/data', Destination: '/app/data' },
		{ Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock' }
	],
	...over
});

const tailscale = (over: Partial<ContainerListEntry> = {}): ContainerListEntry => ({
	Id: '47d6470fe5e65c40d325a5dbafe9c275b5a031513efffcfe63e1192889ac48c9',
	Config: { Image: 'tailscale/tailscale:latest' },
	State: 'running',
	Mounts: [{ Source: '/srv/ts/state', Destination: '/var/lib/tailscale' }],
	...over
});

describe('isDockhandContainer', () => {
	test('true for the fnsys/dockhand image', () => {
		expect(isDockhandContainer(dockhand(), DATA_DIR)).toBe(true);
	});

	test('false for the tailscale sidecar (the shared-netns trap)', () => {
		expect(isDockhandContainer(tailscale(), DATA_DIR)).toBe(false);
	});

	test('true by DATA_DIR mount even when the image was renamed on a private registry', () => {
		const renamed = dockhand({ Config: { Image: 'registry.internal/apps/dh:1.0.62' } });
		expect(isDockhandContainer(renamed, DATA_DIR)).toBe(true);
	});

	test('reads Image when Config.Image is absent (list entries use top-level Image)', () => {
		expect(isDockhandContainer({ Image: 'fnsys/dockhand@sha256:abc', Mounts: [] }, DATA_DIR)).toBe(true);
	});

	test('tolerates a trailing slash on the data-dir destination', () => {
		const c = dockhand({ Config: { Image: 'x/y' }, Mounts: [{ Source: '/s', Destination: '/app/data/' }] });
		expect(isDockhandContainer(c, DATA_DIR)).toBe(true);
	});

	test('false when neither image nor a DATA_DIR mount matches', () => {
		const other = { Config: { Image: 'nginx:1.27' }, Mounts: [{ Source: '/s', Destination: '/usr/share/nginx' }] };
		expect(isDockhandContainer(other, DATA_DIR)).toBe(false);
	});

	test('image match is anchored: a dockhand-helper sidecar is NOT Dockhand', () => {
		for (const img of ['myorg/dockhand-helper:1', 'foo/dockhand-backup', 'x/mydockhandish', 'dockhand-companion:latest']) {
			const c = { Config: { Image: img }, Mounts: [{ Source: '/s', Destination: '/data' }] };
			expect(isDockhandContainer(c, DATA_DIR)).toBe(false);
		}
	});

	test('image match accepts the real forms: bare name, registry, tag, digest', () => {
		for (const img of ['dockhand', 'dockhand:v1.0.62', 'fnsys/dockhand', 'fnsys/dockhand:latest', 'registry.io/fnsys/dockhand@sha256:abc']) {
			const c = { Config: { Image: img }, Mounts: [] };
			expect(isDockhandContainer(c, DATA_DIR)).toBe(true);
		}
	});

	test('does not mistake a mount at a different destination for the data dir', () => {
		const c = { Config: { Image: 'nginx' }, Mounts: [{ Source: '/app/data', Destination: '/mnt/backup' }] };
		expect(isDockhandContainer(c, DATA_DIR)).toBe(false);
	});
});

describe('pickDockhandContainerId', () => {
	test('picks Dockhand out of a list that also holds the sidecar', () => {
		expect(pickDockhandContainerId([tailscale(), dockhand()], DATA_DIR)).toBe(dockhand().Id!);
	});

	test('prefers a running Dockhand over a stopped one', () => {
		const stopped = dockhand({ Id: 'a'.repeat(64), State: 'exited' });
		const runningOne = dockhand({ Id: 'b'.repeat(64), State: 'running' });
		expect(pickDockhandContainerId([stopped, runningOne], DATA_DIR)).toBe('b'.repeat(64));
	});

	test('falls back to the first match when none is running', () => {
		const a = dockhand({ Id: 'a'.repeat(64), State: 'exited' });
		const b = dockhand({ Id: 'b'.repeat(64), State: 'created' });
		expect(pickDockhandContainerId([a, b], DATA_DIR)).toBe('a'.repeat(64));
	});

	test('returns null when no container is Dockhand (keep the original guess)', () => {
		expect(pickDockhandContainerId([tailscale(), tailscale({ Id: 'c'.repeat(64) })], DATA_DIR)).toBeNull();
	});

	test('ignores a matching entry with no Id', () => {
		const noId = dockhand({ Id: undefined });
		expect(pickDockhandContainerId([noId], DATA_DIR)).toBeNull();
	});
});

describe('correctOwnContainerId', () => {
	const sidecarId = tailscale().Id!;
	const realId = dockhand().Id!;

	test('keeps the candidate when it already is Dockhand (no list, no re-inspect)', async () => {
		let listed = 0;
		const r = await correctOwnContainerId({
			candidateId: realId,
			candidateInspect: dockhand(),
			dataDir: DATA_DIR,
			inspect: async () => { throw new Error('should not re-inspect'); },
			list: async () => { listed++; return []; }
		});
		expect(r.corrected).toBe(false);
		expect(r.id).toBe(realId);
		expect(listed).toBe(0);
	});

	test('corrects to the real Dockhand when the candidate is the sidecar (shared netns)', async () => {
		const inspects: string[] = [];
		const r = await correctOwnContainerId({
			candidateId: sidecarId,
			candidateInspect: tailscale(),
			dataDir: DATA_DIR,
			inspect: async (id) => { inspects.push(id); return dockhand(); },
			list: async () => [tailscale(), dockhand()]
		});
		expect(r.corrected).toBe(true);
		expect(r.id).toBe(realId);
		expect(inspects).toEqual([realId]); // re-inspected exactly the corrected id
		expect(isDockhandContainer(r.inspect, DATA_DIR)).toBe(true);
	});

	test('keeps the candidate when no real Dockhand is in the list', async () => {
		const r = await correctOwnContainerId({
			candidateId: sidecarId,
			candidateInspect: tailscale(),
			dataDir: DATA_DIR,
			inspect: async () => { throw new Error('should not re-inspect'); },
			list: async () => [tailscale(), tailscale({ Id: 'c'.repeat(64) })]
		});
		expect(r.corrected).toBe(false);
		expect(r.id).toBe(sidecarId);
	});

	test('does not re-inspect when the list points back at the candidate', async () => {
		// pathological: the candidate is not Dockhand by our check yet the list names it as the match
		const selfMatch = dockhand({ Id: sidecarId });
		const r = await correctOwnContainerId({
			candidateId: sidecarId,
			candidateInspect: tailscale(),
			dataDir: DATA_DIR,
			inspect: async () => { throw new Error('should not re-inspect'); },
			list: async () => [selfMatch]
		});
		expect(r.corrected).toBe(false);
		expect(r.id).toBe(sidecarId);
	});
});
