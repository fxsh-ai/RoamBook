/**
 * Import or touch up trips. An Apple Photos or Google Takeout export is scanned on this device, trips
 * are found from each photo's time and place, then the trip photos are saved privately. Running it
 * again later skips what is already saved. Google Photos picks are a touch-up: each picked photo is
 * filed into the existing trip whose dates it falls in.
 */
import { useEffect, useRef, useState } from 'react';
import { Drawer } from '../components/overlays/Drawer';
import {
  createPickerSession,
  importPickerSession,
  importTakeout,
  pollPickerSession,
  saveHomeBases,
  TAKEOUT_IMPORT_PHASE,
  type PickerSession,
  type TakeoutImportPhase,
  type TakeoutImportProgress,
} from '../api/client';
import {
  scanFolderForTrips,
  scanTakeoutZipsForTrips,
  type ScanProgress,
  type TakeoutScanReport,
} from '../core/takeoutScanner';
import type { HomeBase, LatLng } from '../core/geo';
import { PickerStep, ProgressStep, ReviewStep, SCAN_MODE, type ScanMode } from './ImportSteps';
import { PHOTO_SOURCE, StartStep, type PhotoSource } from './ImportSources';
import { pickerSummary, takeoutSummary, type ImportSummary } from './importSummary';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const IMPORT_PHASE_LABEL: Record<TakeoutImportPhase, string> = {
  [TAKEOUT_IMPORT_PHASE.checkingKnown]: 'Checking what is already saved',
  [TAKEOUT_IMPORT_PHASE.namingTrips]: 'Naming your trips',
  [TAKEOUT_IMPORT_PHASE.savingTrips]: 'Saving trips',
  [TAKEOUT_IMPORT_PHASE.uploadingPhotos]: 'Saving photos',
};

export type { ImportSummary };

export interface AddTripSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  homeBases: readonly HomeBase[];
  knownTripPlaces: readonly LatLng[];
  /** True once the account has trips, so picked photos have somewhere to go. */
  hasTrips: boolean;
  onImported: (summary: ImportSummary) => void;
}

export function AddTripSheet({ open, onOpenChange, ...flow }: AddTripSheetProps) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>Import or touch up trips</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body>
          <ImportFlow active={open} {...flow} />
        </Drawer.Body>
      </Drawer.Content>
    </Drawer.Root>
  );
}

type FlowState =
  | { kind: 'start' }
  | { kind: 'scanning'; progress: ScanProgress | null }
  | { kind: 'review'; report: TakeoutScanReport }
  | { kind: 'importing'; progress: TakeoutImportProgress | null }
  | { kind: 'picker'; session: PickerSession | null; importing: boolean };

type ImportFlowProps = Omit<AddTripSheetProps, 'open' | 'onOpenChange'> & { active: boolean };

function ImportFlow({ active, homeBases, knownTripPlaces, hasTrips, onImported }: ImportFlowProps) {
  const [state, setState] = useState<FlowState>({ kind: 'start' });
  const [error, setError] = useState<string | null>(null);
  // Lives here, not in StartStep, so a failed scan returns to the export steps the user was following.
  const [source, setSource] = useState<PhotoSource>(PHOTO_SOURCE.apple);
  const generationRef = useRef(0);
  // The drawer keeps its content mounted through the exit animation, so a reopen starts over here
  // and closing (below) invalidates any work still in flight.
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) {
      setState({ kind: 'start' });
      setError(null);
    }
  }

  // Async work started before unmount or a restart must not write state afterwards.
  useEffect(() => {
    if (!active) generationRef.current += 1;
    return () => {
      generationRef.current += 1;
    };
  }, [active]);
  const begin = () => {
    generationRef.current += 1;
    return generationRef.current;
  };
  const isStale = (generation: number) => generationRef.current !== generation;

  const scan = async (files: File[], mode: ScanMode) => {
    const generation = begin();
    setError(null);
    setState({ kind: 'scanning', progress: null });
    const onProgress = (progress: ScanProgress) => {
      if (!isStale(generation)) setState({ kind: 'scanning', progress });
    };
    try {
      const report =
        mode === SCAN_MODE.zip
          ? await scanTakeoutZipsForTrips(files, homeBases, knownTripPlaces, onProgress)
          : await scanFolderForTrips(files, homeBases, knownTripPlaces, onProgress);
      if (isStale(generation)) return;
      setState({ kind: 'review', report });
    } catch (err: unknown) {
      if (isStale(generation)) return;
      setError(errorText(err));
      setState({ kind: 'start' });
    }
  };

  const runImport = async (report: TakeoutScanReport) => {
    const generation = begin();
    setError(null);
    setState({ kind: 'importing', progress: null });
    try {
      if (report.inferredHome) await saveHomeBases([report.inferredHome]);
      if (isStale(generation)) return;
      const result = await importTakeout(report, (progress) => {
        if (!isStale(generation)) setState({ kind: 'importing', progress });
      });
      const summary = takeoutSummary(result);
      if (!summary) {
        if (isStale(generation)) return;
        setError(`Nothing was saved. ${result.errors[0]?.reason ?? 'Try again.'}`);
        setState({ kind: 'review', report });
        return;
      }
      // Reported even if the sheet was closed mid-import: the trips are saved either way.
      onImported(summary);
    } catch (err: unknown) {
      if (isStale(generation)) return;
      setError(errorText(err));
      setState({ kind: 'review', report });
    }
  };

  const startPicker = async () => {
    const generation = begin();
    setError(null);
    setState({ kind: 'picker', session: null, importing: false });
    try {
      const session = await createPickerSession();
      if (isStale(generation)) return;
      setState({ kind: 'picker', session, importing: false });
    } catch (err: unknown) {
      if (isStale(generation)) return;
      setError(errorText(err));
      setState({ kind: 'start' });
    }
  };

  // Poll until the user taps Done in Google Photos, then file the picks straight away.
  const pickerSession = state.kind === 'picker' && !state.importing ? state.session : null;
  useEffect(() => {
    if (!pickerSession) return;
    const generation = generationRef.current;
    let timer = 0;
    const fileIntoTrips = async () => {
      setState({ kind: 'picker', session: pickerSession, importing: true });
      const result = await importPickerSession(pickerSession.sessionId);
      if (isStale(generation)) return;
      const summary = pickerSummary(result);
      if (typeof summary === 'string') {
        setError(summary);
        setState({ kind: 'start' });
        return;
      }
      onImported(summary);
    };
    const poll = async () => {
      try {
        const result = await pollPickerSession(pickerSession.sessionId);
        if (isStale(generation)) return;
        if (result.mediaItemsSet) {
          await fileIntoTrips();
          return;
        }
        timer = window.setTimeout(() => void poll(), pickerSession.pollIntervalMs);
      } catch (err: unknown) {
        if (isStale(generation)) return;
        setError(errorText(err));
        setState({ kind: 'start' });
      }
    };
    timer = window.setTimeout(() => void poll(), pickerSession.pollIntervalMs);
    return () => window.clearTimeout(timer);
    // onImported is a fresh closure each render; polling restarts only for a new session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerSession]);

  const restart = () => {
    begin();
    setError(null);
    setState({ kind: 'start' });
  };

  switch (state.kind) {
    case 'scanning':
      return <ProgressStep intro="Finding your trips. Photos stay on this device while they are read." label="Reading your photos" progress={state.progress} />;
    case 'importing':
      return (
        <ProgressStep
          intro="Keep this tab open until it finishes."
          label={state.progress ? IMPORT_PHASE_LABEL[state.progress.phase] : 'Getting ready'}
          progress={state.progress}
        />
      );
    case 'review':
      return <ReviewStep report={state.report} error={error} onSave={() => void runImport(state.report)} onRestart={restart} />;
    case 'picker':
      return <PickerStep session={state.session} importing={state.importing} onCancel={restart} />;
    case 'start':
      return (
        <StartStep
          error={error}
          hasTrips={hasTrips}
          source={source}
          onSourceChange={setSource}
          onFiles={(files, mode) => void scan(files, mode)}
          onPicker={() => void startPicker()}
        />
      );
  }
}
