/** Turns import results into the confirmation toast, or into an error when nothing was saved. */
import type { ImportPickerResult, TakeoutImportResult } from '../api/client';
import { plural } from './ImportSteps';

export interface ImportSummary {
  /** Short line for the confirmation toast. */
  title: string;
  description?: string;
}

const joinParts = (parts: (string | null)[]) => parts.filter(Boolean).join(', ') || undefined;

/** Null when nothing was saved and something failed. */
export function takeoutSummary(result: TakeoutImportResult): ImportSummary | null {
  const saved = result.tripsCreated + result.photosUploaded;
  const failed = [
    result.failedTrips > 0 ? `${plural(result.failedTrips, 'trip', 'trips')} failed` : null,
    result.failedPhotos > 0 ? `${plural(result.failedPhotos, 'photo', 'photos')} failed` : null,
  ];
  if (saved === 0 && (result.failedTrips > 0 || result.failedPhotos > 0)) return null;
  return {
    title: saved === 0 ? 'Already up to date' : `Imported ${plural(result.tripsCreated + result.tripsMerged, 'trip', 'trips')}`,
    description: joinParts([
      saved === 0 ? null : `${plural(result.photosUploaded, 'photo', 'photos')} saved`,
      result.photosSkipped > 0 ? `${result.photosSkipped.toLocaleString()} already saved` : null,
      ...failed,
    ]),
  };
}

/** A string is the error to show when no photo was added. */
export function pickerSummary(result: ImportPickerResult): ImportSummary | string {
  if (result.importedCount === 0) {
    if (result.failedCount > 0) return `${plural(result.failedCount, 'photo', 'photos')} could not be downloaded. Try again.`;
    if (result.unmatchedCount > 0) return `None of those photos fall within your trips' dates, so nothing was added.`;
    if (result.skippedDuplicateCount > 0) return 'Those photos are already in your trips.';
    return 'No photos could be added. Try again.';
  }
  return {
    title: `Added ${plural(result.importedCount, 'photo', 'photos')} to ${plural(result.tripIds.length, 'trip', 'trips')}`,
    description: joinParts([
      result.unmatchedCount > 0 ? `${plural(result.unmatchedCount, 'photo was', 'photos were')} outside your trips' dates` : null,
      result.failedCount > 0 ? `${plural(result.failedCount, 'photo', 'photos')} could not be downloaded` : null,
    ]),
  };
}
