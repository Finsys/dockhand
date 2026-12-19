/**
 * allVolumes=true backs up every volume even when the stored selection is an empty array
 * (possible via the API): the edit form must read it as all volumes and save it as such.
 */
import { describe, test, expect } from 'bun:test';
import { configBacksUpAllVolumes, buildBackupConfigBody } from '../src/lib/utils/backup';
import { selectedVolumesToStore } from '../src/lib/server/backups/helpers';

describe('selectedVolumesToStore', () => {
	test('allVolumes=true stores no selection, whatever was sent', () => {
		expect(selectedVolumesToStore(true, [])).toBeNull();
		expect(selectedVolumesToStore(true, ['data'])).toBeNull();
		expect(selectedVolumesToStore(true, undefined)).toBeNull();
	});

	test('allVolumes=false keeps the selection, including an empty one (stack dir only)', () => {
		expect(selectedVolumesToStore(false, [])).toBe('[]');
		expect(selectedVolumesToStore(false, ['data'])).toBe('["data"]');
	});

	test('a partial update without allVolumes leaves the fields as sent', () => {
		expect(selectedVolumesToStore(undefined, undefined)).toBeUndefined();
		expect(selectedVolumesToStore(undefined, null)).toBeNull();
		expect(selectedVolumesToStore(undefined, ['data'])).toBe('["data"]');
	});

	test('a selection that is not an array stores no selection', () => {
		expect(selectedVolumesToStore(false, '' as any)).toBeNull();
		expect(selectedVolumesToStore(false, 'data' as any)).toBeNull();
		expect(selectedVolumesToStore(false, 0 as any)).toBeNull();
	});
});

describe('configBacksUpAllVolumes', () => {
	test('allVolumes=true with an empty stored selection is all volumes', () => {
		expect(configBacksUpAllVolumes({ allVolumes: true, selectedVolumes: '[]' })).toBe(true);
		expect(configBacksUpAllVolumes({ allVolumes: true, selectedVolumes: [] })).toBe(true);
	});

	test('no stored selection is all volumes (rows without allVolumes too)', () => {
		expect(configBacksUpAllVolumes({ selectedVolumes: null })).toBe(true);
		expect(configBacksUpAllVolumes({ allVolumes: false, selectedVolumes: null })).toBe(true);
	});

	test('allVolumes=false with a selection is not all volumes', () => {
		expect(configBacksUpAllVolumes({ allVolumes: false, selectedVolumes: '[]' })).toBe(false);
		expect(configBacksUpAllVolumes({ allVolumes: false, selectedVolumes: '["data"]' })).toBe(false);
	});

	test('saving such a config unchanged keeps allVolumes=true', () => {
		const cfg = { allVolumes: true, selectedVolumes: '[]' };
		const body = buildBackupConfigBody(
			{
				targetName: 'app', type: 'container', environmentId: 1, destinationId: 1,
				stopBeforeBackup: false, allVolumes: configBacksUpAllVolumes(cfg), selectedVolumes: []
			},
			{ enabled: true, schedule: '0 3 * * *' }
		);
		expect(body.allVolumes).toBe(true);
		expect(body.selectedVolumes).toBeNull();
	});
});
