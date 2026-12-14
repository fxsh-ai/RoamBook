/** The screens of the import sheet. AddTripSheet owns the flow; these only render a step. */
import { AnimatePresence } from 'motion/react';
import { ArrowRight } from '../icons';
import { Button } from '../components/common/Button';
import { Presence } from '../components/common/Presence';
import { Badge } from '../components/display/Badge';
import { Progress } from '../components/display/Progress';
import type { PickerSession } from '../api/client';
import type { TakeoutScanReport } from '../core/takeoutScanner';
import type { DetectedTrip } from '../core/tripClusterer';
import { formatTripDates, TRIP_STATUS } from '../domain/trips';

export const SCAN_MODE = { zip: 'zip', folder: 'folder' } as const;
export type ScanMode = (typeof SCAN_MODE)[keyof typeof SCAN_MODE];

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function ErrorLine({ error }: { error: string | null }) {
  return (
    <AnimatePresence initial={false}>
      {error ? (
        <Presence key="error" kind="leaf">
          <p className="onboard-error" role="alert">
            {error}
          </p>
        </Presence>
      ) : null}
    </AnimatePresence>
  );
}

interface Count {
  done: number;
  total: number;
}

export function ProgressStep({ intro, label, progress }: { intro: string; label: string; progress: Count | null }) {
  const value = progress && progress.total > 0 ? (progress.done / progress.total) * 100 : null;
  return (
    <div className="add-trip">
      <p className="onboard-body">{intro}</p>
      <Progress label={label} value={value} />
      {progress && progress.total > 1 ? (
        <p className="add-trip-wait">{`${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`}</p>
      ) : null}
    </div>
  );
}

export interface ReviewStepProps {
  report: TakeoutScanReport;
  error: string | null;
  onSave: () => void;
  onRestart: () => void;
}

const byStart = (a: DetectedTrip, b: DetectedTrip) => b.startDate.localeCompare(a.startDate);

/** Photos left out of trips, each with the reason, so a short result never looks like a silent failure. */
function skippedNotes(report: TakeoutScanReport): string[] {
  const { skippedHomeCount, unlocatedPhotos } = report.clustering;
  return [
    skippedHomeCount > 0 ? `${plural(skippedHomeCount, 'photo', 'photos')} taken near home left out.` : null,
    unlocatedPhotos.length > 0 ? `${plural(unlocatedPhotos.length, 'photo has', 'photos have')} no location, so they could not be placed.` : null,
    report.missingTimestampCount > 0 ? `${plural(report.missingTimestampCount, 'photo has', 'photos have')} no date, so they were skipped.` : null,
  ].filter((note) => note !== null);
}

export function ReviewStep({ report, error, onSave, onRestart }: ReviewStepProps) {
  const { confirmedTrips, maybeTrips } = report.clustering;
  const trips = [...confirmedTrips, ...maybeTrips].sort(byStart);
  const photos = trips.reduce((sum, trip) => sum + trip.photos.length, 0);
  const found = trips.length > 0;
  return (
    <div className="add-trip">
      <div className="add-trip-head">
        <p className="add-trip-found">{found ? `Found ${plural(trips.length, 'trip', 'trips')}` : 'No trips found'}</p>
        <p className="onboard-body">
          {found
            ? `${plural(photos, 'photo', 'photos')} from your travels. Check the list, then save.`
            : `Read ${plural(report.totalImageFiles, 'photo', 'photos')}, but none had a place and time away from home.`}
        </p>
      </div>
      <AnimatePresence initial={false}>
        {found ? (
          <Presence key="trips" kind="leaf">
            <ul className="review-trips" aria-label="Trips found">
              {trips.map((trip) => (
                <li key={trip.tempId} className="review-trip">
                  <span className="review-trip-dates">{formatTripDates({ start: trip.startDate, end: trip.endDate })}</span>
                  <span className="review-trip-count">{plural(trip.photos.length, 'photo', 'photos')}</span>
                  {trip.status === TRIP_STATUS.maybe ? <Badge tone="warning">Short visit</Badge> : null}
                </li>
              ))}
            </ul>
          </Presence>
        ) : null}
      </AnimatePresence>
      {skippedNotes(report).map((note) => (
        <p key={note} className="add-trip-wait">
          {note}
        </p>
      ))}
      {maybeTrips.length > 0 ? <p className="add-trip-wait">Short visits wait in Trips for you to keep or remove.</p> : null}
      <ErrorLine error={error} />
      <Button variant="primary" size="lg" icon={<ArrowRight weight="bold" />} iconPosition="right" disabled={!found} onClick={onSave}>
        Save trips
      </Button>
      <Button variant="ghost" size="sm" onClick={onRestart}>
        Choose other files
      </Button>
      <p className="add-trip-wait">Saved privately to your account. Friends see nothing unless you agree.</p>
    </div>
  );
}

export interface PickerStepProps {
  session: PickerSession | null;
  importing: boolean;
  onCancel: () => void;
}

export function PickerStep({ session, importing, onCancel }: PickerStepProps) {
  return (
    <div className="add-trip">
      <p className="onboard-body">Google Photos opens in a new tab. Pick any photos, tap Done, and each one goes into the trip it was taken on.</p>
      <Button
        variant="primary"
        size="lg"
        icon={<ArrowRight weight="bold" />}
        iconPosition="right"
        loading={!session || importing}
        disabled={!session || importing}
        // Opened straight from the tap so popup blockers allow it; /autoclose closes the tab on Done.
        onClick={() => session && window.open(`${session.pickerUri}/autoclose`, '_blank', 'noopener,noreferrer')}
      >
        Open Google Photos
      </Button>
      <p className="add-trip-wait" aria-live="polite">{importing ? 'Adding your photos…' : session ? 'Waiting for your picks…' : null}</p>
      <Button variant="ghost" size="sm" disabled={importing} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
