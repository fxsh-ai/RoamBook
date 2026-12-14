/** Add photos directly to one open trip, either from this device or from Google Photos. */
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, DeviceMobile, Images } from '../icons';
import { Button } from '../components/common/Button';
import { SwapTransition } from '../components/common/SwapTransition';
import { Progress } from '../components/display/Progress';
import { Dialog } from '../components/overlays/Dialog';
import {
  createPickerSession,
  importPickerSession,
  pollPickerSession,
  uploadLocalPhotosToTrip,
  type PickerSession,
} from '../api/client';
import type { Trip } from '../domain/trips';
import { ErrorLine, plural } from './ImportSteps';
import { pickerSummary, type ImportSummary } from './importSummary';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface AddPhotosDialogProps {
  trip: Trip;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after photos were added on the server, with the toast to show. */
  onChanged: (summary: ImportSummary) => void;
}

type AddState =
  | { kind: 'choose' }
  | { kind: 'uploading'; done: number; total: number }
  | { kind: 'picker'; session: PickerSession | null; importing: boolean };

export function AddPhotosDialog({ trip, open, onOpenChange, onChanged }: AddPhotosDialogProps) {
  const [state, setState] = useState<AddState>({ kind: 'choose' });
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const generationRef = useRef(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setState({ kind: 'choose' });
      setError(null);
    }
  }

  useEffect(() => {
    if (!open) generationRef.current += 1;
    return () => {
      generationRef.current += 1;
    };
  }, [open]);

  const isBusy = state.kind === 'uploading' || (state.kind === 'picker' && state.importing);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isBusy) return;
    onOpenChange(nextOpen);
  };

  const finish = (summary: ImportSummary | string) => {
    if (typeof summary === 'string') {
      setError(summary);
      setState({ kind: 'choose' });
      return;
    }
    onChanged(summary);
    onOpenChange(false);
  };

  const upload = async (files: File[]) => {
    generationRef.current += 1;
    const generation = generationRef.current;
    setError(null);
    setState({ kind: 'uploading', done: 0, total: files.length });
    const result = await uploadLocalPhotosToTrip(trip.id, files, ({ done, total }) => {
      if (generationRef.current === generation) setState({ kind: 'uploading', done, total });
    });
    if (generationRef.current !== generation) return;
    if (result.uploaded === 0) {
      finish(result.failed > 0 ? `No photos were added. ${result.errors[0] ?? ''}`.trim() : 'Those photos are already in this trip.');
      return;
    }
    const notes = [
      result.skipped > 0 ? `${result.skipped.toLocaleString()} already saved` : null,
      result.failed > 0 ? `${plural(result.failed, 'photo', 'photos')} failed` : null,
    ].filter((note) => note !== null);
    finish({ title: `Added ${plural(result.uploaded, 'photo', 'photos')}`, description: notes.join(', ') || undefined });
  };

  const startPicker = async () => {
    generationRef.current += 1;
    const generation = generationRef.current;
    setError(null);
    setState({ kind: 'picker', session: null, importing: false });
    try {
      const nextSession = await createPickerSession();
      if (generationRef.current !== generation) return;
      setState({ kind: 'picker', session: nextSession, importing: false });
    } catch (err: unknown) {
      if (generationRef.current !== generation) return;
      finish(errorText(err));
    }
  };

  // Poll until the user taps Done in Google Photos, then file the picks into this trip.
  // Uses generationRef (bumped on close/unmount/restart) so switching to `importing: true`
  // does not cancel the in-flight importPickerSession completion.
  const session = state.kind === 'picker' && !state.importing && open ? state.session : null;
  useEffect(() => {
    if (!session) return;
    const generation = generationRef.current;
    let timer = 0;
    const poll = async () => {
      try {
        const result = await pollPickerSession(session.sessionId);
        if (generationRef.current !== generation) return;
        if (!result.mediaItemsSet) {
          timer = window.setTimeout(() => void poll(), session.pollIntervalMs);
          return;
        }
        setState({ kind: 'picker', session, importing: true });
        const imported = await importPickerSession(session.sessionId, { existingTripId: trip.id });
        if (generationRef.current === generation) finish(pickerSummary(imported));
      } catch (err: unknown) {
        if (generationRef.current === generation) finish(errorText(err));
      }
    };
    timer = window.setTimeout(() => void poll(), session.pollIntervalMs);
    return () => window.clearTimeout(timer);
    // finish is a fresh closure each render; polling restarts only for a new session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, trip.id]);

  const body = () => {
    if (state.kind === 'uploading') return <Progress label="Saving photos" value={state.total > 0 ? (state.done / state.total) * 100 : null} />;
    if (state.kind === 'picker') {
      const { session: picking, importing } = state;
      return (
        <div className="touch-up-choices">
          <Button
            variant="primary"
            size="lg"
            icon={<ArrowRight weight="bold" />}
            iconPosition="right"
            loading={!picking || importing}
            disabled={!picking || importing}
            // Opened straight from the tap so popup blockers allow it; /autoclose closes the tab on Done.
            onClick={() => picking && window.open(`${picking.pickerUri}/autoclose`, '_blank', 'noopener,noreferrer')}
          >
            Open Google Photos
          </Button>
          <p className="add-trip-wait" aria-live="polite">
            {importing ? 'Adding your photos…' : 'Pick photos, then tap Done.'}
          </p>
        </div>
      );
    }
    return (
      <div className="touch-up-choices">
        <Button variant="primary" size="lg" icon={<DeviceMobile />} onClick={() => inputRef.current?.click()}>
          From this device
        </Button>
        <Button variant="secondary" size="lg" icon={<Images />} onClick={() => void startPicker()}>
          From Google Photos
        </Button>
      </div>
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Content>
        <div className="touch-up">
          <Dialog.Title>Add photos</Dialog.Title>
          <Dialog.Description>Photos you add here join {trip.title}, whatever their date.</Dialog.Description>
          <input
            ref={inputRef}
            type="file"
            accept="image/*,.heic,.heif"
            multiple
            hidden
            aria-label="Photos to add"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              if (files.length > 0) void upload(files);
            }}
          />
          <SwapTransition swapKey={state.kind}>{body()}</SwapTransition>
          <ErrorLine error={error} />
          <Dialog.Actions>
            <Dialog.Close render={<Button type="button" variant="ghost" />} disabled={isBusy}>
              {state.kind === 'choose' ? 'Cancel' : 'Close'}
            </Dialog.Close>
          </Dialog.Actions>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
