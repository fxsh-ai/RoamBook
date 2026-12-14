import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Trip } from '../../domain/trips';

const api = vi.hoisted(() => ({
  createPickerSession: vi.fn(),
  pollPickerSession: vi.fn(),
  importPickerSession: vi.fn(),
  reverseGeocode: vi.fn(),
  updateTrip: vi.fn(),
  uploadLocalPhotosToTrip: vi.fn(),
}));

vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...api,
}));

const { AddPhotosDialog } = await import('../../pages/AddPhotosDialog');
const { TripEditDialog } = await import('../../pages/TripEditDialog');

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    id: 'trip-1',
    title: 'Mill Run',
    place: 'Mill Run, United States',
    country: 'United States',
    lat: 26.2301,
    lng: -81.7778,
    start: '2025-04-09',
    end: '2025-04-16',
    status: 'confirmed',
    photos: [],
    friends: [],
    ...overrides,
  };
}

describe('TripEditDialog', () => {
  afterEach(() => vi.clearAllMocks());

  it('looks up place from trip coordinates and saves updated title, place, and country', async () => {
    const user = userEvent.setup();
    api.reverseGeocode.mockResolvedValue({
      title: 'Naples, Florida',
      placeName: 'Naples, Florida',
      country: 'United States',
      lat: 26.2301,
      lng: -81.7778,
    });
    api.updateTrip.mockResolvedValue({ id: 'trip-1', status: 'confirmed', promotedSiblingIds: [] });
    const onChanged = vi.fn();
    const onOpenChange = vi.fn();

    render(<TripEditDialog trip={makeTrip()} open onOpenChange={onOpenChange} onChanged={onChanged} />);

    await user.click(screen.getByRole('button', { name: 'Look up place' }));
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Naples, Florida'));
    expect(screen.getByLabelText('Place')).toHaveValue('Naples, Florida');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.updateTrip).toHaveBeenCalledWith('trip-1', {
        title: 'Naples, Florida',
        placeName: 'Naples, Florida',
        country: 'United States',
      }),
    );
    expect(onChanged).toHaveBeenCalledWith({ title: 'Trip updated' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('cancels an in-flight lookup when closed and reopened without leaving the dialog busy', async () => {
    const user = userEvent.setup();
    let resolveLookup!: (value: unknown) => void;
    api.reverseGeocode.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const { rerender } = render(
      <TripEditDialog trip={makeTrip()} open onOpenChange={() => {}} onChanged={() => {}} />,
    );

    await user.click(screen.getByRole('button', { name: 'Look up place' }));
    rerender(<TripEditDialog trip={makeTrip()} open={false} onOpenChange={() => {}} onChanged={() => {}} />);
    rerender(<TripEditDialog trip={makeTrip()} open onOpenChange={() => {}} onChanged={() => {}} />);

    resolveLookup({
      title: 'Stale City',
      placeName: 'Stale City',
      country: 'United States',
      lat: 26.2301,
      lng: -81.7778,
    });
    await Promise.resolve();

    expect(screen.getByLabelText('Name')).toHaveValue('Mill Run');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });
});

describe('AddPhotosDialog', () => {
  afterEach(() => vi.clearAllMocks());

  it('completes Google Photos picker import into existingTripId without cancelling on importing=true', async () => {
    const user = userEvent.setup();
    api.createPickerSession.mockResolvedValue({
      sessionId: 'sess-9',
      pickerUri: 'https://photos.google.com/picker/sess-9',
      pollIntervalMs: 1,
    });
    api.pollPickerSession.mockResolvedValueOnce({ sessionId: 'sess-9', mediaItemsSet: false, items: [] });
    api.pollPickerSession.mockResolvedValue({ sessionId: 'sess-9', mediaItemsSet: true, items: [] });
    api.importPickerSession.mockResolvedValue({
      tripIds: ['trip-1'],
      importedCount: 3,
      skippedDuplicateCount: 0,
      unmatchedCount: 0,
      failedCount: 0,
    });
    const onChanged = vi.fn();
    const onOpenChange = vi.fn();

    render(<AddPhotosDialog trip={makeTrip()} open onOpenChange={onOpenChange} onChanged={onChanged} />);

    await user.click(screen.getByRole('button', { name: 'From Google Photos' }));

    await waitFor(() =>
      expect(api.importPickerSession).toHaveBeenCalledWith('sess-9', { existingTripId: 'trip-1' }),
    );
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith({ title: 'Added 3 photos to 1 trip', description: undefined }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('uploads device photos, reports duplicates/failures, and shows an error when nothing is added', async () => {
    const user = userEvent.setup();
    api.uploadLocalPhotosToTrip.mockResolvedValueOnce({
      uploaded: 2,
      skipped: 1,
      failed: 0,
      errors: [],
    });
    const onChanged = vi.fn();
    const onOpenChange = vi.fn();

    render(<AddPhotosDialog trip={makeTrip()} open onOpenChange={onOpenChange} onChanged={onChanged} />);

    await user.upload(screen.getByLabelText('Photos to add'), [
      new File(['a'], '1.jpg', { type: 'image/jpeg' }),
      new File(['b'], '2.jpg', { type: 'image/jpeg' }),
    ]);

    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith({ title: 'Added 2 photos', description: '1 already saved' }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);

    api.uploadLocalPhotosToTrip.mockResolvedValueOnce({
      uploaded: 0,
      skipped: 0,
      failed: 1,
      errors: ['Unsupported image'],
    });
    await user.upload(screen.getByLabelText('Photos to add'), [
      new File(['c'], 'bad.heic', { type: 'image/heic' }),
    ]);
    expect(await screen.findByRole('alert')).toHaveTextContent('No photos were added. Unsupported image');
  });
});
