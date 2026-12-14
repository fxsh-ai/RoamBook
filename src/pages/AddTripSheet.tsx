/**
 * Add a trip from Google Photos in three steps: choose where it was, pick its photos in the Google
 * Photos picker (opened in a new tab), then import. The picker shares no location data, so the
 * place comes from step one. Only the photos the user picks are copied.
 */
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { ArrowRight, MapPin } from '../icons';
import { Button } from '../components/common/Button';
import { ListGroup, ListRow } from '../components/common/ListGroup';
import { Presence } from '../components/common/Presence';
import { SearchInput } from '../components/common/SearchInput';
import { Drawer } from '../components/overlays/Drawer';
import { createPickerSession, importPickerSession, pollPickerSession, searchPlaces, type PickerSession, type PlaceSuggestion } from '../api/client';

const SEARCH_DEBOUNCE_MS = 250;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const STEP = {
  place: 'place',
  pick: 'pick',
  importing: 'importing',
} as const;
type Step = (typeof STEP)[keyof typeof STEP];

export interface AddTripSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: (tripId: string, importedCount: number) => void;
}

export function AddTripSheet({ open, onOpenChange, onImported }: AddTripSheetProps) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>Add a trip</Drawer.Title>
        </Drawer.Header>
        {/* The drawer unmounts its content when closed, so each open starts a fresh flow. */}
        <Drawer.Body>
          <AddTripFlow onImported={onImported} />
        </Drawer.Body>
      </Drawer.Content>
    </Drawer.Root>
  );
}

function AddTripFlow({ onImported }: { onImported: AddTripSheetProps['onImported'] }) {
  const [step, setStep] = useState<Step>(STEP.place);
  const [place, setPlace] = useState<PlaceSuggestion | null>(null);
  const [session, setSession] = useState<PickerSession | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const isStale = (generation: number) => !mountedRef.current || generationRef.current !== generation;

  const choosePlace = async (next: PlaceSuggestion) => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    setPlace(next);
    setSession(null);
    setPicked(null);
    setError(null);
    setStep(STEP.pick);
    try {
      const nextSession = await createPickerSession();
      if (isStale(generation)) return;
      setSession(nextSession);
    } catch (err: unknown) {
      if (isStale(generation)) return;
      setError(errorText(err));
    }
  };

  const changePlace = () => {
    generationRef.current += 1;
    setSession(null);
    setPicked(null);
    setError(null);
    setStep(STEP.place);
  };

  // Poll until the user taps Done in Google Photos.
  useEffect(() => {
    if (!session || picked !== null) return;
    let timer = 0;
    let stopped = false;
    const poll = async () => {
      try {
        const result = await pollPickerSession(session.sessionId);
        if (stopped) return;
        if (result.mediaItemsSet) {
          setPicked(result.items.length);
          return;
        }
      } catch (err: unknown) {
        if (stopped) return;
        setError(errorText(err));
        return;
      }
      timer = window.setTimeout(() => void poll(), session.pollIntervalMs);
    };
    timer = window.setTimeout(() => void poll(), session.pollIntervalMs);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [session, picked]);

  const runImport = async () => {
    if (!session || !place) return;
    const generation = generationRef.current;
    setStep(STEP.importing);
    setError(null);
    try {
      const result = await importPickerSession(session.sessionId, {
        title: place.placeName,
        placeName: place.placeName,
        country: place.country || null,
        lat: place.lat,
        lng: place.lng,
      });
      if (isStale(generation)) return;
      if (result.importedCount === 0) {
        const duplicateWord = result.skippedDuplicateCount === 1 ? 'duplicate' : 'duplicates';
        setError(
          `No photos were imported (${result.failedCount} failed, ${result.skippedDuplicateCount} ${duplicateWord}).`,
        );
        setStep(STEP.pick);
        return;
      }
      onImported(result.tripId, result.importedCount);
    } catch (err: unknown) {
      if (isStale(generation)) return;
      setError(errorText(err));
      setStep(STEP.pick);
    }
  };

  if (step === STEP.place) return <PlaceStep onChoose={(next) => void choosePlace(next)} />;

  const canRetrySession = Boolean(!session && error && place);

  return (
    <div className="add-trip">
      <p className="add-trip-place">
        <MapPin size={16} weight="fill" />
        {place?.label}
        <Button variant="ghost" size="sm" onClick={changePlace} disabled={step === STEP.importing}>
          Change
        </Button>
      </p>
      <AnimatePresence initial={false}>
        {error ? (
          <Presence key="error" kind="leaf">
            <p className="onboard-error" role="alert">
              {error}
            </p>
          </Presence>
        ) : null}
      </AnimatePresence>
      {picked === null ? (
        <>
          <p className="onboard-body">Google Photos opens in a new tab. Select the photos from this trip, tap Done, then come back here.</p>
          <Button
            variant="primary"
            size="lg"
            icon={canRetrySession ? undefined : <ArrowRight weight="bold" />}
            iconPosition="right"
            loading={!session && !error}
            disabled={!session && !canRetrySession}
            // Opened straight from the tap so popup blockers allow it; /autoclose closes the tab on Done.
            onClick={() => {
              if (canRetrySession && place) {
                void choosePlace(place);
              } else if (session) {
                window.open(`${session.pickerUri}/autoclose`, '_blank', 'noopener,noreferrer');
              }
            }}
          >
            {canRetrySession ? 'Try again' : 'Open Google Photos'}
          </Button>
          {session ? (
            <p className="add-trip-wait" aria-live="polite">
              Waiting for your picks…
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="onboard-body" aria-live="polite">
            {picked === 1 ? '1 photo picked.' : `${picked} photos picked.`} roambook will copy them into this trip.
          </p>
          <Button variant="primary" size="lg" loading={step === STEP.importing} onClick={() => void runImport()} disabled={picked === 0}>
            Import {picked === 1 ? 'photo' : 'photos'}
          </Button>
        </>
      )}
    </div>
  );
}

function PlaceStep({ onChoose }: { onChoose: (place: PlaceSuggestion) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceSuggestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      searchPlaces(query, controller.signal)
        .then((places) => {
          setResults(places);
          setError(null);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setError(errorText(err));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  return (
    <div className="add-trip">
      <p className="onboard-body">Where was this trip?</p>
      <SearchInput value={query} onChange={setQuery} label="City, region or country" />
      <AnimatePresence initial={false}>
        {error ? (
          <Presence key="error" kind="leaf">
            <p className="onboard-error" role="alert">
              {error}
            </p>
          </Presence>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {results.length > 0 ? (
          <Presence key="results" kind="glass" expand collapse>
            <ListGroup>
              {results.map((place) => (
                <ListRow
                  key={`${place.lat},${place.lng}`}
                  title={place.placeName}
                  meta={place.label}
                  lead={<MapPin size={18} />}
                  onClick={() => onChoose(place)}
                />
              ))}
            </ListGroup>
          </Presence>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
