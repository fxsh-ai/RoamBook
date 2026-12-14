/** First step of the import sheet: pick where the photos live, then follow that export's steps. */
import { useRef, type ChangeEvent } from 'react';
import { Archive, FolderOpen, Images } from '../icons';
import { Button } from '../components/common/Button';
import { SegmentedToggle } from '../components/common/SegmentedToggle';
import { BlurCrossfade } from '../components/motion/BlurCrossfade';
import { ErrorLine, SCAN_MODE, type ScanMode } from './ImportSteps';

const TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/photos';

export const PHOTO_SOURCE = { apple: 'apple', google: 'google' } as const;
export type PhotoSource = (typeof PHOTO_SOURCE)[keyof typeof PHOTO_SOURCE];

const SOURCE_OPTIONS = [
  { value: PHOTO_SOURCE.apple, label: 'Apple Photos' },
  { value: PHOTO_SOURCE.google, label: 'Google Photos' },
];

function AppleSteps({ onChooseFolder }: { onChooseFolder: () => void }) {
  return (
    <div className="add-trip">
      <ol className="add-trip-steps">
        <li>On your Mac, open Photos and press Command-A to select everything.</li>
        <li>Choose File, Export, Export Photos. Pick JPEG and turn on Location information.</li>
        <li>Save them into a new folder, then choose that folder here.</li>
      </ol>
      <p className="add-trip-wait">Takes minutes. Photos kept only in iCloud download first, so a big library takes longer.</p>
      <Button variant="primary" size="lg" icon={<FolderOpen />} onClick={onChooseFolder}>
        Choose exported folder
      </Button>
    </div>
  );
}

function GoogleSteps({ onChooseZips, onChooseFolder }: { onChooseZips: () => void; onChooseFolder: () => void }) {
  return (
    <div className="add-trip">
      <ol className="add-trip-steps">
        <li>On a computer, open Google Takeout. Only Google Photos is selected.</li>
        <li>Choose .zip and the largest file size (50 GB), so you get the fewest files. Any size works.</li>
        <li>Google emails you when it is ready. That can take a few hours or a few days.</li>
        <li>Download every zip and choose them all here at once.</li>
      </ol>
      <Button variant="primary" size="lg" icon={<Archive />} onClick={onChooseZips}>
        Choose Takeout files
      </Button>
      <div className="add-trip-links">
        <Button variant="ghost" size="sm" onClick={() => window.open(TAKEOUT_URL, '_blank', 'noopener,noreferrer')}>
          Open Google Takeout
        </Button>
        <Button variant="ghost" size="sm" onClick={onChooseFolder}>
          Choose an unzipped folder
        </Button>
      </div>
    </div>
  );
}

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
      <p className="onboard-body">
        roambook reads your whole library on this device and finds every trip by itself. Exporting is easiest on a computer, and you can
        import again any time to add new trips.
      </p>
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
          <AppleSteps onChooseFolder={() => folderInputRef.current?.click()} />
        ) : (
          <GoogleSteps onChooseZips={() => zipInputRef.current?.click()} onChooseFolder={() => folderInputRef.current?.click()} />
        )}
      </BlurCrossfade>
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
