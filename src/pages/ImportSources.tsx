/**
 * First step of the import sheet. All three ways in sit side by side at the top: an Apple Photos
 * export, a Google Takeout export, or a Google Photos pick that touches up trips already saved.
 */
import { useRef, type ChangeEvent, type ReactNode } from 'react';
import { Archive, FolderOpen, Images, Info } from '../icons';
import { Button } from '../components/common/Button';
import { SegmentedToggle } from '../components/common/SegmentedToggle';
import { BlurCrossfade } from '../components/motion/BlurCrossfade';
import { ErrorLine, SCAN_MODE, type ScanMode } from './ImportSteps';

const TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/photos';

export const PHOTO_SOURCE = { apple: 'apple', takeout: 'takeout', google: 'google' } as const;
export type PhotoSource = (typeof PHOTO_SOURCE)[keyof typeof PHOTO_SOURCE];

const SOURCE_OPTIONS = [
  { value: PHOTO_SOURCE.apple, label: 'Apple Photos' },
  { value: PHOTO_SOURCE.takeout, label: 'Takeout' },
  { value: PHOTO_SOURCE.google, label: 'Google' },
];

function SourcePanel({ lede, steps, children }: { lede: string; steps: string[]; children: ReactNode }) {
  return (
    <div className="add-trip">
      <p className="add-trip-lede">{lede}</p>
      <ol className="add-trip-steps">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {children}
    </div>
  );
}

const APPLE_STEPS = [
  'On your Mac, open Photos and press Command-A to select everything.',
  'Choose File, Export, Export Photos. JPEG or HEIC both work, as long as Location information is turned on.',
  'Save them into a new folder, then choose that folder here.',
];

const TAKEOUT_STEPS = [
  'On a computer, open Google Takeout with only Google Photos selected.',
  'Choose .zip and the largest file size (50 GB), so you get the fewest files.',
  'Google emails you when it is ready, after a few hours or a few days.',
  'Download every zip and choose them all here at once.',
];

const GOOGLE_STEPS = [
  'Google Photos opens in a new tab.',
  'Pick the photos you want, then tap Done.',
  'Each photo is filed into the trip whose dates it falls in.',
];

export interface StartStepProps {
  error: string | null;
  hasTrips: boolean;
  source: PhotoSource;
  onSourceChange: (source: PhotoSource) => void;
  onFiles: (files: File[], mode: ScanMode) => void;
  onPicker: () => void;
}

export function StartStep({ error, hasTrips, source, onSourceChange, onFiles, onPicker }: StartStepProps) {
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const pick = (mode: ScanMode) => (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) onFiles(files, mode);
  };

  return (
    <div className="add-trip">
      <SegmentedToggle ariaLabel="Where your photos are" options={SOURCE_OPTIONS} value={source} onChange={onSourceChange} />
      <ErrorLine error={error} />
      <input ref={zipInputRef} type="file" accept=".zip,application/zip" multiple hidden aria-label="Takeout zip files" onChange={pick(SCAN_MODE.zip)} />
      {/* React has no typed prop for folder picking. */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        aria-label="Exported photos folder"
        onChange={pick(SCAN_MODE.folder)}
        {...{ webkitdirectory: '' }}
      />
      <BlurCrossfade swapKey={source}>
        {source === PHOTO_SOURCE.apple ? (
          <SourcePanel lede="Export your library once and roambook finds every trip on this device." steps={APPLE_STEPS}>
            <Button variant="primary" size="lg" icon={<FolderOpen />} onClick={() => folderInputRef.current?.click()}>
              Choose exported folder
            </Button>
          </SourcePanel>
        ) : null}
        {source === PHOTO_SOURCE.takeout ? (
          <SourcePanel
            lede="Run Takeout again any time to add new trips. Photos already saved are skipped automatically."
            steps={TAKEOUT_STEPS}
          >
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
          </SourcePanel>
        ) : null}
        {source === PHOTO_SOURCE.google ? (
          <SourcePanel lede="Missing a few shots? Pick them in Google Photos to touch up the trips you already have." steps={GOOGLE_STEPS}>
            {hasTrips ? null : (
              <p className="add-trip-note">
                <Info size={16} />
                Picked photos are filed into existing trips, so import once with Apple Photos or Takeout first.
              </p>
            )}
            <Button variant="primary" size="lg" icon={<Images />} disabled={!hasTrips} onClick={onPicker}>
              Choose from Google Photos
            </Button>
          </SourcePanel>
        ) : null}
      </BlurCrossfade>
    </div>
  );
}
