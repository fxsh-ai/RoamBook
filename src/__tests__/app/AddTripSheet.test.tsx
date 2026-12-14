import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TakeoutScanReport } from '../../core/takeoutScanner';
import type { DetectedTrip } from '../../core/tripClusterer';

const api = vi.hoisted(() => ({
  createPickerSession: vi.fn(),
  pollPickerSession: vi.fn(),
  importPickerSession: vi.fn(),
  importTakeout: vi.fn(),
  saveHomeBases: vi.fn(),
}));
const scanner = vi.hoisted(() => ({ scanTakeoutZipsForTrips: vi.fn(), scanFolderForTrips: vi.fn() }));

vi.mock('../../api/client', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));
vi.mock('../../core/takeoutScanner', async (importOriginal) => ({ ...(await importOriginal<object>()), ...scanner }));

const { AddTripSheet } = await import('../../pages/AddTripSheet');

function trip(id: string, photoCount: number): DetectedTrip {
  return {
    tempId: id,
    status: 'confirmed',
    promotedFromKnownPlace: false,
    startDate: '2024-04-01',
    endDate: '2024-04-05',
    distinctDays: 5,
    centroid: { lat: 35, lng: 135 },
    photos: Array.from({ length: photoCount }, (_, i) => ({ id: `${id}-${i}`, fileName: `${i}.jpg`, takenAtMs: 0, lat: 35, lng: 135, people: [] })),
    peopleSummary: [],
  };
}

function report(overrides: Partial<TakeoutScanReport> = {}): TakeoutScanReport {
  return {
    mode: 'zip',
    totalImageFiles: 40,
    sidecarsMatched: 40,
    exifFallbackCount: 0,
    duplicatePhotosSkipped: 0,
    missingTimestampCount: 0,
    inferredHome: { id: 'home', label: 'Home', lat: 40, lng: -74, radiusKm: 50 },
    scanDurationMs: 5,
    clustering: { confirmedTrips: [trip('a', 3), trip('b', 2)], maybeTrips: [], skippedHomeCount: 30, unlocatedPhotos: [] },
    sourcesById: new Map(),
    ...overrides,
  };
}

const IMPORT_OK = { tripsCreated: 2, tripsMerged: 0, photosUploaded: 5, photosSkipped: 0, failedTrips: 0, failedPhotos: 0, errors: [] };

function renderSheet(props: { hasTrips?: boolean; onImported?: () => void } = {}) {
  const onImported = props.onImported ?? vi.fn();
  const { container } = render(
    <AddTripSheet open onOpenChange={() => {}} homeBases={[]} knownTripPlaces={[]} hasTrips={props.hasTrips ?? false} onImported={onImported} />,
  );
  return { onImported, container };
}

const zipInput = () => screen.getByLabelText('Takeout zip files');

describe('AddTripSheet', () => {
  afterEach(() => vi.clearAllMocks());

  it('never asks where a trip was; Takeout files are scanned and saved with the inferred home', async () => {
    const user = userEvent.setup();
    const scanned = report();
    scanner.scanTakeoutZipsForTrips.mockResolvedValue(scanned);
    api.saveHomeBases.mockResolvedValue(undefined);
    api.importTakeout.mockResolvedValue(IMPORT_OK);
    const { onImported } = renderSheet();

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    const parts = [new File(['a'], 'takeout-001.zip'), new File(['b'], 'takeout-002.zip')];
    await user.upload(zipInput(), parts);

    expect(scanner.scanTakeoutZipsForTrips).toHaveBeenCalledWith(parts, [], [], expect.any(Function));
    expect(await screen.findByText('Found 2 trips')).toBeInTheDocument();
    expect(screen.getByText('30 photos taken near home left out.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save trips' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ title: 'Imported 2 trips', description: '5 photos saved' }));
    expect(api.saveHomeBases).toHaveBeenCalledWith([scanned.inferredHome]);
    expect(api.importTakeout).toHaveBeenCalledWith(scanned, expect.any(Function));
  });

  it('starts on Apple Photos and scans the exported folder', async () => {
    const user = userEvent.setup();
    scanner.scanFolderForTrips.mockResolvedValue(report());
    renderSheet();

    const photos = [new File(['a'], 'IMG_0001.jpeg'), new File(['b'], 'IMG_0002.jpeg')];
    await user.upload(screen.getByLabelText('Exported photos folder'), photos);

    expect(screen.queryByRole('button', { name: 'Choose Takeout files' })).not.toBeInTheDocument();
    expect(scanner.scanFolderForTrips).toHaveBeenCalledWith(photos, [], [], expect.any(Function));
    expect(await screen.findByText('Found 2 trips')).toBeInTheDocument();
  });

  it('shows the scanner error, such as a .tgz export, and stays on the start step', async () => {
    const user = userEvent.setup({ applyAccept: false });
    scanner.scanTakeoutZipsForTrips.mockRejectedValue(new Error('Choose .zip when exporting from Takeout'));
    renderSheet();

    await user.click(screen.getByRole('button', { name: 'Takeout' }));
    await user.upload(zipInput(), new File(['a'], 'takeout.tgz'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose .zip when exporting from Takeout');
    expect(await screen.findByRole('button', { name: 'Choose Takeout files' })).toBeInTheDocument();
  });

  it('keeps the review open with the reason when nothing could be saved', async () => {
    const user = userEvent.setup();
    scanner.scanTakeoutZipsForTrips.mockResolvedValue(report({ inferredHome: null }));
    api.importTakeout.mockResolvedValue({
      ...IMPORT_OK,
      tripsCreated: 0,
      photosUploaded: 0,
      failedTrips: 2,
      errors: [{ scope: 'trip', id: 'a', reason: 'Could not name this place' }],
    });
    const { onImported } = renderSheet();

    await user.upload(zipInput(), new File(['a'], 'takeout.zip'));
    await user.click(await screen.findByRole('button', { name: 'Save trips' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was saved. Could not name this place');
    expect(api.saveHomeBases).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
  });

  it('only offers the Google Photos touch-up once there are trips to file photos into', async () => {
    const user = userEvent.setup();
    renderSheet({ hasTrips: false });

    await user.click(screen.getByRole('button', { name: 'Google' }));

    expect(screen.getByRole('button', { name: 'Choose from Google Photos' })).toBeDisabled();
    expect(screen.getByText(/import once with Apple Photos or Takeout first/)).toBeInTheDocument();
    expect(api.createPickerSession).not.toHaveBeenCalled();
  });

  it('lists each found trip with its dates, flags short visits, and says why photos were left out', async () => {
    const maybe = { ...trip('m', 1), status: 'maybe' as const, startDate: '2024-06-02', endDate: '2024-06-02' };
    scanner.scanTakeoutZipsForTrips.mockResolvedValue(
      report({
        missingTimestampCount: 3,
        clustering: { confirmedTrips: [trip('a', 3)], maybeTrips: [maybe], skippedHomeCount: 0, unlocatedPhotos: [] },
      }),
    );
    renderSheet();

    await userEvent.setup().upload(zipInput(), new File(['a'], 'takeout.zip'));

    const found = await screen.findByRole('list', { name: 'Trips found' });
    const rows = within(found).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Short visit');
    expect(rows[1]).not.toHaveTextContent('Short visit');
    expect(rows[1]).toHaveTextContent('3 photos');
    expect(screen.getByText('3 photos have no date, so they were skipped.')).toBeInTheDocument();
  });

  it('files picked photos into trips by date as soon as the user is done picking', async () => {
    const user = userEvent.setup();
    api.createPickerSession.mockResolvedValue({ sessionId: 's1', pickerUri: 'https://photos.google.com/picker/s1', pollIntervalMs: 1 });
    api.pollPickerSession.mockResolvedValueOnce({ sessionId: 's1', mediaItemsSet: false, items: [] });
    api.pollPickerSession.mockResolvedValue({ sessionId: 's1', mediaItemsSet: true, items: [] });
    api.importPickerSession.mockResolvedValue({ tripIds: ['t1', 't2'], importedCount: 6, skippedDuplicateCount: 0, unmatchedCount: 2, failedCount: 0 });
    const { onImported } = renderSheet({ hasTrips: true });

    await user.click(screen.getByRole('button', { name: 'Google' }));
    await user.click(screen.getByRole('button', { name: 'Choose from Google Photos' }));

    await waitFor(() =>
      expect(onImported).toHaveBeenCalledWith({ title: 'Added 6 photos to 2 trips', description: '2 photos were outside your trips\' dates' }),
    );
    expect(api.importPickerSession).toHaveBeenCalledWith('s1');
  });

  it('explains when no picked photo falls inside any trip', async () => {
    const user = userEvent.setup();
    api.createPickerSession.mockResolvedValue({ sessionId: 's2', pickerUri: 'https://photos.google.com/picker/s2', pollIntervalMs: 1 });
    api.pollPickerSession.mockResolvedValue({ sessionId: 's2', mediaItemsSet: true, items: [] });
    api.importPickerSession.mockResolvedValue({ tripIds: [], importedCount: 0, skippedDuplicateCount: 0, unmatchedCount: 4, failedCount: 0 });
    const { onImported } = renderSheet({ hasTrips: true });

    await user.click(screen.getByRole('button', { name: 'Google' }));
    await user.click(screen.getByRole('button', { name: 'Choose from Google Photos' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("None of those photos fall within your trips' dates");
    expect(onImported).not.toHaveBeenCalled();
  });
});
