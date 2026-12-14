/** The screens of the import sheet. AddTripSheet owns the flow; these only render a step. */
import { useRef, type ChangeEvent } from 'react';
import { AnimatePresence } from 'motion/react';
import { Archive, ArrowRight, Images } from '../icons';
import { Button } from '../components/common/Button';
import { Presence } from '../components/common/Presence';
import { Progress } from '../components/display/Progress';
import type { PickerSession } from '../api/client';
import type { TakeoutScanReport } from '../core/takeoutScanner';

const TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/photos';

export const SCAN_MODE = { zip: 'zip', folder: 'folder' } as const;
export type ScanMode = (typeof SCAN_MODE)[keyof typeof SCAN_MODE];

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function ErrorLine({ error }: { error: string | null }) {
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

export function ReviewStep({ report, error, onSave, onRestart }: ReviewStepProps) {
  const { confirmedTrips, maybeTrips, skippedHomeCount } = report.clustering;
  const trips = confirmedTrips.length + maybeTrips.length;
  const photos = [...confirmedTrips, ...maybeTrips].reduce((sum, trip) => sum + trip.photos.length, 0);
  const maybeNote =
    maybeTrips.length > 0 ? ` ${plural(maybeTrips.length, 'short visit is', 'short visits are')} marked for you to keep or remove.` : '';
  const found = trips > 0;
  return (
    <div className="add-trip">
      <p className="add-trip-found">{found ? `Found ${plural(trips, 'trip', 'trips')}` : 'No trips found'}</p>
      <p className="onboard-body">
        {found
          ? `${plural(photos, 'photo', 'photos')} from your travels.${maybeNote}`
          : `Read ${plural(report.totalImageFiles, 'photo', 'photos')}, but none had a place and time away from home. Check that the export includes Google Photos.`}
      </p>
      {skippedHomeCount > 0 ? <p className="add-trip-wait">{`${plural(skippedHomeCount, 'photo', 'photos')} taken near home left out.`}</p> : null}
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

export interface StartStepProps {
  error: string | null;
  hasTrips: boolean;
  onFiles: (files: File[], mode: ScanMode) => void;
  onPicker: () => void;
}

export function StartStep({ error, hasTrips, onFiles, onPicker }: StartStepProps) {
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const pick = (mode: ScanMode) => (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) onFiles(files, mode);
  };
  return (
    <div className="add-trip">
      <p className="onboard-body">
        Export your Google Photos from Google Takeout as .zip files, then choose all of them here. roambook finds every trip by itself, and you
        can run it again any time to add new ones.
      </p>
      <ErrorLine error={error} />
      <input ref={zipInputRef} type="file" accept=".zip,application/zip" multiple hidden aria-label="Takeout zip files" onChange={pick(SCAN_MODE.zip)} />
      {/* React has no typed prop for folder picking. */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        aria-label="Unzipped Takeout folder"
        onChange={pick(SCAN_MODE.folder)}
        {...{ webkitdirectory: '' }}
      />
      <Button variant="primary" size="lg" icon={<Archive />} onClick={() => zipInputRef.current?.click()}>
        Choose Takeout files
      </Button>
      <div className="add-trip-links">
        <Button variant="ghost" size="sm" onClick={() => window.open(TAKEOUT_URL, '_blank', 'noopener,noreferrer')}>
          Open Google Takeout
        </Button>
        <Button variant="ghost" size="sm" onClick={() => folderInputRef.current?.click()}>
          Choose an unzipped folder
        </Button>
      </div>
      {hasTrips ? (
        <>
          <p className="add-trip-section">Touch up</p>
          <p className="onboard-body">Missing a few photos? Pick them in Google Photos and they are filed into the right trips by date.</p>
          <Button variant="secondary" size="lg" icon={<Images />} onClick={onPicker}>
            Add from Google Photos
          </Button>
        </>
      ) : null}
    </div>
  );
}
