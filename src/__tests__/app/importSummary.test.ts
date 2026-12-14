import { describe, expect, it } from 'vitest';
import type { ImportPickerResult, TakeoutImportResult } from '../../api/client';
import { pickerSummary, takeoutSummary } from '../../pages/importSummary';

const takeout = (over: Partial<TakeoutImportResult>): TakeoutImportResult => ({
  tripsCreated: 0,
  tripsMerged: 0,
  photosUploaded: 0,
  photosSkipped: 0,
  failedTrips: 0,
  failedPhotos: 0,
  errors: [],
  ...over,
});

const picker = (over: Partial<ImportPickerResult>): ImportPickerResult => ({
  tripIds: [],
  importedCount: 0,
  skippedDuplicateCount: 0,
  unmatchedCount: 0,
  failedCount: 0,
  ...over,
});

describe('takeoutSummary', () => {
  it('is an error when merged trips hide that every new photo failed', () => {
    expect(takeoutSummary(takeout({ tripsMerged: 3, failedPhotos: 4 }))).toBeNull();
  });

  it('says already up to date when a re-import only finds saved photos', () => {
    expect(takeoutSummary(takeout({ tripsMerged: 3, photosSkipped: 120 }))).toEqual({
      title: 'Already up to date',
      description: '120 already saved',
    });
  });

  it('names trip and photo failures separately', () => {
    expect(takeoutSummary(takeout({ tripsCreated: 2, photosUploaded: 10, failedTrips: 1, failedPhotos: 3 }))).toEqual({
      title: 'Imported 2 trips',
      description: '10 photos saved, 1 trip failed, 3 photos failed',
    });
  });
});

describe('pickerSummary', () => {
  it('reports download failures before date misses when nothing was added', () => {
    expect(pickerSummary(picker({ unmatchedCount: 1, failedCount: 5 }))).toBe('5 photos could not be downloaded. Try again.');
  });

  it('mentions failures on a partial import', () => {
    expect(pickerSummary(picker({ importedCount: 2, tripIds: ['a'], failedCount: 3 }))).toEqual({
      title: 'Added 2 photos to 1 trip',
      description: '3 photos could not be downloaded',
    });
  });
});
