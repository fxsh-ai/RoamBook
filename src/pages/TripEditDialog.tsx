/** Rename a trip or refresh its place name from its own coordinates. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MapPin } from '../icons';
import { Button } from '../components/common/Button';
import { TextField } from '../components/common/TextField';
import { Field } from '../components/forms/Field';
import { Dialog } from '../components/overlays/Dialog';
import { reverseGeocode, updateTrip } from '../api/client';
import type { Trip } from '../domain/trips';
import { ErrorLine } from './ImportSteps';
import type { ImportSummary } from './importSummary';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface TripEditDialogProps {
  trip: Trip;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the trip changed on the server, with the toast to show. */
  onChanged: (summary: ImportSummary) => void;
}

export function TripEditDialog({ trip, open, onOpenChange, onChanged }: TripEditDialogProps) {
  const [draft, setDraft] = useState({ title: trip.title, place: trip.place, country: trip.country });
  const [busy, setBusy] = useState<'lookup' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft({ title: trip.title, place: trip.place, country: trip.country });
      setBusy(null);
      setError(null);
    }
  }

  useEffect(() => {
    if (!open) {
      generationRef.current += 1;
      lookupAbortRef.current?.abort();
      lookupAbortRef.current = null;
    }
    return () => {
      generationRef.current += 1;
      lookupAbortRef.current?.abort();
      lookupAbortRef.current = null;
    };
  }, [open]);

  const { lat, lng } = trip;
  const { title, place, country } = draft;

  const lookUp = async () => {
    if (lat === null || lng === null) return;
    generationRef.current += 1;
    const generation = generationRef.current;
    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;
    setBusy('lookup');
    setError(null);
    try {
      const found = await reverseGeocode(lat, lng, controller.signal);
      if (generationRef.current !== generation) return;
      setDraft({ title: found.title, place: found.placeName, country: found.country });
    } catch (err: unknown) {
      if (generationRef.current !== generation || controller.signal.aborted) return;
      setError(`Could not look up this place. ${errorText(err)}`);
    } finally {
      if (generationRef.current === generation) setBusy(null);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    generationRef.current += 1;
    const generation = generationRef.current;
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;
    setBusy('save');
    setError(null);
    try {
      await updateTrip(trip.id, { title: title.trim(), placeName: place.trim() || null, country: country.trim() || null });
      if (generationRef.current !== generation) return;
      onChanged({ title: 'Trip updated' });
      onOpenChange(false);
    } catch (err: unknown) {
      if (generationRef.current !== generation) return;
      setError(errorText(err));
    } finally {
      if (generationRef.current === generation) setBusy(null);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content size="lg">
        <form className="touch-up" onSubmit={(event) => void save(event)}>
          <Dialog.Title>Edit trip</Dialog.Title>
          <Field label="Name">
            <TextField value={title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="e.g. Naples, Florida" autoComplete="off" />
          </Field>
          <Field label="Place">
            <TextField value={place} onChange={(event) => setDraft({ ...draft, place: event.target.value })} placeholder="e.g. Naples" autoComplete="off" />
          </Field>
          <Button
            type="button"
            variant="tinted"
            size="sm"
            icon={<MapPin />}
            loading={busy === 'lookup'}
            disabled={busy !== null || lat === null || lng === null}
            onClick={() => void lookUp()}
          >
            Look up place
          </Button>
          <ErrorLine error={error} />
          <Dialog.Actions>
            <Button type="submit" variant="primary" loading={busy === 'save'} disabled={busy !== null || !title.trim()}>
              Save
            </Button>
            <Dialog.Close render={<Button type="button" variant="ghost" />}>Cancel</Dialog.Close>
          </Dialog.Actions>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
