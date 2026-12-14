import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddTripSheet } from '../../pages/AddTripSheet';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const KYOTO = {
  label: 'Kyoto, Japan',
  placeName: 'Kyoto',
  country: 'Japan',
  lat: 35.0116,
  lng: 135.7681,
};

const LISBON = {
  label: 'Lisbon, Portugal',
  placeName: 'Lisbon',
  country: 'Portugal',
  lat: 38.7223,
  lng: -9.1393,
};

describe('AddTripSheet picker flow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clears session and picked state on Change and ignores stale session creations', async () => {
    const user = userEvent.setup();
    const firstSession = deferred<Response>();
    let sessionCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/places/search')) {
          const places = url.includes('Kyoto') ? [KYOTO] : [LISBON];
          return Promise.resolve(jsonResponse({ places }));
        }
        if (url === '/api/picker/sessions') {
          sessionCount += 1;
          if (sessionCount === 1) return firstSession.promise;
          return Promise.resolve(
            jsonResponse({
              sessionId: 'sess-lisbon',
              pickerUri: 'https://photos.google.com/picker/lisbon',
              pollingConfig: { pollInterval: '15s' },
            }),
          );
        }
        return Promise.resolve(jsonResponse({ error: 'Unexpected' }, 404));
      }),
    );

    render(<AddTripSheet open onOpenChange={() => {}} onImported={() => {}} />);

    const search = screen.getByRole('textbox', { name: 'City, region or country' });
    await user.type(search, 'Kyoto');
    await user.click(await screen.findByText('Kyoto, Japan'));

    // First picker session is still pending; click Change and pick Lisbon instead.
    await user.click(screen.getByRole('button', { name: 'Change' }));
    const searchAgain = screen.getByRole('textbox', { name: 'City, region or country' });
    await user.type(searchAgain, 'Lisbon');
    await user.click(await screen.findByText('Lisbon, Portugal'));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open Google Photos' })).toBeEnabled(),
    );

    // Resolve the stale Kyoto session; it must not overwrite the Lisbon session or error.
    firstSession.reject(new Error('Stale Kyoto error'));
    await Promise.resolve();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Google Photos' })).toBeEnabled();
  });

  it('offers a retry button when createPickerSession fails and recovers on click', async () => {
    const user = userEvent.setup();
    let attempts = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/places/search')) {
          return Promise.resolve(jsonResponse({ places: [KYOTO] }));
        }
        if (url === '/api/picker/sessions') {
          attempts += 1;
          if (attempts === 1) {
            return Promise.resolve(jsonResponse({ error: 'Picker temporarily down' }, 503));
          }
          return Promise.resolve(
            jsonResponse({
              sessionId: 'sess-2',
              pickerUri: 'https://photos.google.com/picker/2',
              pollingConfig: { pollInterval: '15s' },
            }),
          );
        }
        return Promise.resolve(jsonResponse({ error: 'Unexpected' }, 404));
      }),
    );

    render(<AddTripSheet open onOpenChange={() => {}} onImported={() => {}} />);
    await user.type(screen.getByRole('textbox', { name: 'City, region or country' }), 'Kyoto');
    await user.click(await screen.findByText('Kyoto, Japan'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Picker temporarily down');
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open Google Photos' })).toBeEnabled(),
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('shows an error with failed and duplicate counts when importedCount is 0 and skips onImported on unmount', async () => {
    const user = userEvent.setup();
    const onImported = vi.fn();
    let importCalls = 0;
    const secondImport = deferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/places/search')) {
          return Promise.resolve(jsonResponse({ places: [KYOTO] }));
        }
        if (url === '/api/picker/sessions') {
          return Promise.resolve(
            jsonResponse({
              sessionId: 'sess-1',
              pickerUri: 'https://photos.google.com/picker/1',
              pollingConfig: { pollInterval: '2s' },
            }),
          );
        }
        if (url === '/api/picker/sessions/sess-1') {
          return Promise.resolve(
            jsonResponse({
              sessionId: 'sess-1',
              mediaItemsSet: true,
              items: [
                {
                  id: 'm1',
                  createTime: null,
                  type: 'PHOTO',
                  filename: 'a.jpg',
                  mimeType: 'image/jpeg',
                  width: 1000,
                  height: 800,
                },
              ],
            }),
          );
        }
        if (url === '/api/picker/sessions/sess-1/import') {
          importCalls += 1;
          if (importCalls === 1) {
            return Promise.resolve(
              jsonResponse({
                tripId: 'trip-1',
                importedCount: 0,
                skippedDuplicateCount: 2,
                failedCount: 1,
              }),
            );
          }
          return secondImport.promise;
        }
        return Promise.resolve(jsonResponse({ error: 'Unexpected' }, 404));
      }),
    );

    const { unmount } = render(
      <AddTripSheet open onOpenChange={() => {}} onImported={onImported} />,
    );
    await user.type(screen.getByRole('textbox', { name: 'City, region or country' }), 'Kyoto');
    await user.click(await screen.findByText('Kyoto, Japan'));

    const importButton = await screen.findByRole(
      'button',
      { name: 'Import photo' },
      { timeout: 5000 },
    );
    await user.click(importButton);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('1 failed');
    expect(alert).toHaveTextContent('2 duplicates');
    expect(onImported).not.toHaveBeenCalled();

    // Start a second import and unmount before it resolves: onImported must never fire.
    await user.click(screen.getByRole('button', { name: 'Import photo' }));
    unmount();
    secondImport.resolve(
      jsonResponse({
        tripId: 'trip-1',
        importedCount: 1,
        skippedDuplicateCount: 0,
        failedCount: 0,
      }),
    );
    await Promise.resolve();
    expect(onImported).not.toHaveBeenCalled();
  });
});
