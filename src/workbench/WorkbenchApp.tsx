import { useEffect, useRef, useState } from 'react';
import type { HomeBase } from '../core/geo.ts';
import { compressPhotoForUpload } from '../core/imageCompressor.ts';
import type { DetectedTrip } from '../core/tripClusterer.ts';
import {
  scanFolderForTrips,
  scanTakeoutZipForTrips,
  type ScanProgress,
  type TakeoutScanReport,
} from './takeoutScanner.ts';

const BYTES_PER_MIB = 1_048_576;

interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  homeBases: HomeBase[];
  personAliases: string[];
  hasGooglePickerAccess: boolean;
}

interface PickerItemSummary {
  id: string;
  createTime: string | null;
  type: string;
  filename: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  cameraMake: string | null;
  cameraModel: string | null;
}

interface SavedTripRow {
  id: string;
  title: string;
  place_name: string | null;
  lat: number | null;
  lng: number | null;
  start_date: string;
  end_date: string;
  status: string;
  source: string;
  photo_count: number;
}

/**
 * Unstyled developer workbench for testing Google Photos Picker vs Google Takeout ingestion.
 * Visual UI design is intentionally deferred until Opus is available.
 */
export function WorkbenchApp() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [statusLog, setStatusLog] = useState<string[]>([]);

  // Home base settings
  const [homeLabel, setHomeLabel] = useState('Home');
  const [homeLat, setHomeLat] = useState('40.7128');
  const [homeLng, setHomeLng] = useState('-74.0060');
  const [homeRadiusKm, setHomeRadiusKm] = useState('50');

  // Picker state
  const [pickerSessionId, setPickerSessionId] = useState<string | null>(null);
  const [pickerUri, setPickerUri] = useState<string | null>(null);
  const [pickerPolling, setPickerPolling] = useState(false);
  const [pickerItems, setPickerItems] = useState<PickerItemSummary[]>([]);
  const [pickerTitle, setPickerTitle] = useState('Test Picker Trip');
  const [pickerPlace, setPickerPlace] = useState('');
  const pollTimerRef = useRef<number | null>(null);

  // Takeout state
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [takeoutReport, setTakeoutReport] = useState<TakeoutScanReport | null>(null);
  const [uploadingTripId, setUploadingTripId] = useState<string | null>(null);

  // Saved trips in local D1
  const [savedTrips, setSavedTrips] = useState<SavedTripRow[]>([]);

  const log = (msg: string) => {
    setStatusLog((prev) => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev].slice(0, 30));
  };

  const stopPickerPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPickerPolling(false);
  };

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const loadTrips = async () => {
    const res = await fetch('/api/trips');
    if (res.ok) {
      const data = (await res.json()) as { trips: SavedTripRow[] };
      setSavedTrips(data.trips);
    }
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await fetch('/api/auth/me');
        if (!res.ok) return;
        const data = (await res.json()) as { authenticated: boolean; user: AuthUser | null };
        if (!active) return;
        setUser(data.user);
        if (data.user?.homeBases[0]) {
          const h = data.user.homeBases[0];
          setHomeLabel(h.label);
          setHomeLat(String(h.lat));
          setHomeLng(String(h.lng));
          setHomeRadiusKm(String(h.radiusKm));
        }
        if (data.user) {
          await loadTrips();
        }
      } finally {
        if (active) setAuthLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const currentHomeBases = (): HomeBase[] => {
    const lat = Number(homeLat);
    const lng = Number(homeLng);
    const radiusKm = Number(homeRadiusKm);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(radiusKm)) {
      return [];
    }
    return [{ id: 'home-primary', label: homeLabel || 'Home', lat, lng, radiusKm }];
  };

  const handleUseBrowserLocation = () => {
    if (!navigator.geolocation) {
      log('Browser geolocation is unavailable');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setHomeLat(pos.coords.latitude.toFixed(4));
        setHomeLng(pos.coords.longitude.toFixed(4));
        log('Filled home coordinates from browser geolocation');
      },
      (err) => log(`Geolocation error: ${err.message}`),
    );
  };

  const handleSaveHome = async () => {
    const bases = currentHomeBases();
    const res = await fetch('/api/profile/home', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ homeBases: bases }),
    });
    if (res.ok) {
      log(`Saved home base (${bases[0]?.label}, ${bases[0]?.radiusKm} km)`);
    } else {
      const err = (await res.json()) as { error?: string };
      log(`Save home failed: ${err.error ?? res.status}`);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setSavedTrips([]);
    stopPickerPolling();
    log('Signed out');
  };

  const handleStartPicker = async () => {
    stopPickerPolling();
    setPickerItems([]);
    log('Creating Google Photos Picker session...');
    const res = await fetch('/api/picker/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxItemCount: 2000 }),
    });
    const data = (await res.json()) as {
      sessionId?: string;
      pickerUri?: string;
      error?: string;
    };
    if (!res.ok || !data.sessionId || !data.pickerUri) {
      log(`Picker error: ${data.error ?? res.status}`);
      return;
    }

    setPickerSessionId(data.sessionId);
    setPickerUri(data.pickerUri);
    window.open(data.pickerUri, '_blank', 'noopener,noreferrer');
    log('Opened Google Photos Picker. Select photos and tap Done; polling every 3s...');

    setPickerPolling(true);
    const sid = data.sessionId;
    const poll = async () => {
      const pollRes = await fetch(`/api/picker/sessions/${encodeURIComponent(sid)}`);
      if (!pollRes.ok) return;
      const pollData = (await pollRes.json()) as {
        mediaItemsSet: boolean;
        items: PickerItemSummary[];
      };
      if (pollData.mediaItemsSet) {
        stopPickerPolling();
        setPickerItems(pollData.items);
        log(`Picker complete: ${pollData.items.length} items selected`);
      }
    };
    pollTimerRef.current = window.setInterval(() => void poll(), 3000);
  };

  const handleImportPicker = async () => {
    if (!pickerSessionId) return;
    if (!pickerPlace.trim()) {
      log('Enter a place name first (Google Photos Picker does not include GPS)');
      return;
    }
    log(`Importing ${pickerItems.length} picked items into local R2/D1...`);
    const res = await fetch(`/api/picker/sessions/${encodeURIComponent(pickerSessionId)}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: pickerTitle.trim() || pickerPlace.trim(),
        placeName: pickerPlace.trim(),
      }),
    });
    const data = (await res.json()) as {
      importedCount?: number;
      skippedDuplicateCount?: number;
      failedCount?: number;
      error?: string;
    };
    if (!res.ok) {
      log(`Picker import failed: ${data.error ?? res.status}`);
      return;
    }
    log(
      `Imported ${data.importedCount} photos (${data.skippedDuplicateCount} duplicates skipped, ${data.failedCount} failed)`,
    );
    await loadTrips();
  };

  const handleFolderPick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    log(`Scanning folder (${files.length} files) locally in browser...`);
    const report = await scanFolderForTrips(files, currentHomeBases(), [], setScanProgress);
    setScanProgress(null);
    setTakeoutReport(report);
    log(
      `Scan done in ${report.scanDurationMs} ms: ${report.clustering.confirmedTrips.length} confirmed trips, ${report.clustering.maybeTrips.length} maybe trips, ${report.clustering.skippedHomeCount} home photos dropped`,
    );
  };

  const handleZipPick = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    log(`Scanning ZIP (${(file.size / BYTES_PER_MIB).toFixed(1)} MB) central directory locally...`);
    try {
      const report = await scanTakeoutZipForTrips(file, currentHomeBases(), [], setScanProgress);
      setScanProgress(null);
      setTakeoutReport(report);
      log(
        `ZIP scan done in ${report.scanDurationMs} ms: ${report.clustering.confirmedTrips.length} confirmed trips, ${report.clustering.maybeTrips.length} maybe trips, ${report.clustering.skippedHomeCount} home photos dropped`,
      );
    } catch (err) {
      setScanProgress(null);
      log(`ZIP scan failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveDetectedTrip = async (trip: DetectedTrip) => {
    if (!takeoutReport) return;
    if (!user) {
      log('Sign in with Google first to save trips to local D1/R2');
      return;
    }
    setUploadingTripId(trip.tempId);
    try {
      const tripRes = await fetch('/api/trips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Trip ${trip.startDate} (${trip.centroid.lat.toFixed(2)}, ${trip.centroid.lng.toFixed(2)})`,
          placeName: `${trip.centroid.lat.toFixed(3)}, ${trip.centroid.lng.toFixed(3)}`,
          lat: trip.centroid.lat,
          lng: trip.centroid.lng,
          startDate: trip.startDate,
          endDate: trip.endDate,
          status: trip.status,
          promotedFromKnownPlace: trip.promotedFromKnownPlace,
          source: 'takeout',
        }),
      });
      if (!tripRes.ok) {
        log(`Failed to create trip (${tripRes.status})`);
        return;
      }
      const { id: tripId } = (await tripRes.json()) as { id: string };

      let uploaded = 0;
      let rawBytes = 0;
      let compressedBytes = 0;

      for (const p of trip.photos) {
        const source = takeoutReport.sourcesById.get(p.id);
        if (!source) continue;
        const rawBlob = await source.readBlob();
        rawBytes += rawBlob.size;

        const compressed = await compressPhotoForUpload(rawBlob, 1600, 0.82);
        compressedBytes += compressed.blob.size;

        const form = new FormData();
        form.append('file', compressed.blob, `${p.fileName}.webp`);
        form.append(
          'metadata',
          JSON.stringify({
            externalId: p.id,
            fileName: p.fileName,
            source: 'takeout',
            takenAtMs: p.takenAtMs,
            lat: p.lat,
            lng: p.lng,
            people: p.people,
            width: compressed.width,
            height: compressed.height,
          }),
        );

        const upRes = await fetch(`/api/trips/${encodeURIComponent(tripId)}/photos`, {
          method: 'POST',
          body: form,
        });
        if (upRes.ok) uploaded += 1;
      }

      log(
        `Saved ${uploaded}/${trip.photos.length} photos (${(rawBytes / BYTES_PER_MIB).toFixed(1)} MB raw -> ${(compressedBytes / BYTES_PER_MIB).toFixed(2)} MB WebP)`,
      );
      await loadTrips();
    } finally {
      setUploadingTripId(null);
    }
  };

  return (
    <main style={{ fontFamily: 'monospace', maxWidth: 900, margin: '24px auto', padding: '0 16px' }}>
      <h1>roambook ingestion workbench (barebones, no UI design)</h1>

      <section>
        <h2>1. Google Account</h2>
        {!authLoaded ? (
          <p>Checking session...</p>
        ) : user ? (
          <div>
            <p>
              Signed in as <strong>{user.name}</strong> ({user.email}) | Picker token:{' '}
              {user.hasGooglePickerAccess ? 'ready' : 'missing'}
            </p>
            <button type="button" onClick={() => void handleLogout()}>
              Sign out
            </button>
          </div>
        ) : (
          <a href="/api/auth/google">Sign in with Google (includes Photos Picker scope)</a>
        )}
      </section>

      <hr />

      <section>
        <h2>2. Home Location Filter (photos inside radius are ignored)</h2>
        <div>
          <label>
            Label:{' '}
            <input
              placeholder="e.g. Home"
              value={homeLabel}
              onChange={(e) => setHomeLabel(e.target.value)}
            />
          </label>{' '}
          <label>
            Lat:{' '}
            <input
              placeholder="e.g. 40.7128"
              value={homeLat}
              onChange={(e) => setHomeLat(e.target.value)}
              size={10}
            />
          </label>{' '}
          <label>
            Lng:{' '}
            <input
              placeholder="e.g. -74.0060"
              value={homeLng}
              onChange={(e) => setHomeLng(e.target.value)}
              size={10}
            />
          </label>{' '}
          <label>
            Radius km:{' '}
            <input
              placeholder="e.g. 50"
              value={homeRadiusKm}
              onChange={(e) => setHomeRadiusKm(e.target.value)}
              size={5}
            />
          </label>{' '}
          <button type="button" onClick={handleUseBrowserLocation}>
            Use my location
          </button>{' '}
          {user && (
            <button type="button" onClick={() => void handleSaveHome()}>
              Save home
            </button>
          )}
        </div>
      </section>

      <hr />

      <section>
        <h2>3. Test Google Photos Picker</h2>
        <button type="button" onClick={() => void handleStartPicker()} disabled={!user}>
          Open Google Photos Picker
        </button>{' '}
        {pickerPolling && (
          <button type="button" onClick={stopPickerPolling}>
            Stop polling
          </button>
        )}
        {pickerUri && (
          <p>
            Picker URL:{' '}
            <a href={pickerUri} target="_blank" rel="noreferrer">
              {pickerUri}
            </a>
          </p>
        )}
        {pickerItems.length > 0 && (
          <div>
            <p>
              <strong>{pickerItems.length} items returned</strong> (notice: Google Picker returns
              dates & filenames, no GPS).
            </p>
            <div>
              <input
                placeholder="Trip title"
                value={pickerTitle}
                onChange={(e) => setPickerTitle(e.target.value)}
              />{' '}
              <input
                placeholder="Place name (e.g. Tokyo)"
                value={pickerPlace}
                onChange={(e) => setPickerPlace(e.target.value)}
              />{' '}
              <button type="button" onClick={() => void handleImportPicker()}>
                Import into local R2/D1
              </button>
            </div>
            <ul>
              {pickerItems.slice(0, 15).map((item) => (
                <li key={item.id}>
                  {item.filename} | {item.createTime ?? 'no date'} | {item.width ?? '?'}x
                  {item.height ?? '?'} | {item.cameraModel ?? 'unknown camera'}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <hr />

      <section>
        <h2>4. Test Google Takeout (Local Scan: Folder or .zip)</h2>
        <div>
          <label>
            Pick extracted Takeout folder:{' '}
            <input
              type="file"
              webkitdirectory=""
              multiple
              onChange={(e) => void handleFolderPick(e.target.files)}
            />
          </label>
        </div>
        <div style={{ marginTop: 8 }}>
          <label>
            Or pick a Takeout .zip file:{' '}
            <input
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => void handleZipPick(e.target.files)}
            />
          </label>
        </div>

        {scanProgress && (
          <p>
            {scanProgress.phase}: {scanProgress.done}/{scanProgress.total}
          </p>
        )}

        {takeoutReport && (
          <div>
            <p>
              Scanned <strong>{takeoutReport.totalImageFiles}</strong> images in{' '}
              <strong>{takeoutReport.scanDurationMs} ms</strong> ({takeoutReport.sidecarsMatched}{' '}
              Takeout JSONs matched, {takeoutReport.exifFallbackCount} EXIF fallbacks). Dropped{' '}
              <strong>{takeoutReport.clustering.skippedHomeCount}</strong> home photos and{' '}
              <strong>{takeoutReport.clustering.unlocatedPhotos.length}</strong> unlocated photos.
            </p>

            <h3>Confirmed Trips ({takeoutReport.clustering.confirmedTrips.length})</h3>
            <ul>
              {takeoutReport.clustering.confirmedTrips.map((trip) => (
                <li key={trip.tempId}>
                  <strong>
                    {trip.startDate} to {trip.endDate}
                  </strong>{' '}
                  ({trip.distinctDays}d, {trip.photos.length} photos) @{' '}
                  {trip.centroid.lat.toFixed(3)}, {trip.centroid.lng.toFixed(3)}
                  {trip.promotedFromKnownPlace ? ' [auto-promoted repeat place]' : ''}
                  {trip.peopleSummary.length > 0
                    ? ` | People: ${trip.peopleSummary.join(', ')}`
                    : ''}{' '}
                  <button
                    type="button"
                    disabled={!user || uploadingTripId === trip.tempId}
                    onClick={() => void handleSaveDetectedTrip(trip)}
                  >
                    {uploadingTripId === trip.tempId ? 'Compressing & saving...' : 'Save to D1/R2'}
                  </button>
                </li>
              ))}
            </ul>

            <h3>1-Day "Maybe" Trips ({takeoutReport.clustering.maybeTrips.length})</h3>
            <ul>
              {takeoutReport.clustering.maybeTrips.map((trip) => (
                <li key={trip.tempId}>
                  {trip.startDate} ({trip.photos.length} photos) @{' '}
                  {trip.centroid.lat.toFixed(3)}, {trip.centroid.lng.toFixed(3)}
                  {trip.peopleSummary.length > 0
                    ? ` | People: ${trip.peopleSummary.join(', ')}`
                    : ''}{' '}
                  <button
                    type="button"
                    disabled={!user || uploadingTripId === trip.tempId}
                    onClick={() => void handleSaveDetectedTrip({ ...trip, status: 'confirmed' })}
                  >
                    Confirm & save
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <hr />

      <section>
        <h2>5. Saved Trips in Local D1 ({savedTrips.length})</h2>
        <ul>
          {savedTrips.map((t) => (
            <li key={t.id}>
              <strong>{t.title}</strong> ({t.start_date} to {t.end_date}) | {t.status} |{' '}
              {t.source} | {t.photo_count} photos
            </li>
          ))}
        </ul>
      </section>

      <hr />

      <section>
        <h2>Event Log</h2>
        <pre>{statusLog.join('\n') || 'Ready.'}</pre>
      </section>
    </main>
  );
}
