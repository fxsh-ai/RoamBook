/**
 * A signed-in roambook account for the E2E audits: routes /api/* to fixed rows so every view renders
 * real screens without Google sign-in or a D1 database. Photos are flat SVG tiles.
 */
import type { Page } from '@playwright/test';

const ME = { id: 'me', email: 'me@example.com', name: 'Alex Rowe', avatarUrl: null, homeBases: [], personAliases: [], hasGooglePickerAccess: true };
const MAYA = { id: 'maya', name: 'Maya Chen' };
const LEO = { id: 'leo', name: 'Leo Park' };

const DAY_MS = 86_400_000;
const PHOTOS_PER_TRIP = 6;
const PORTRAIT = { width: 1200, height: 1600 };
const LANDSCAPE = { width: 1600, height: 1200 };

const TRIPS = [
  { id: 'kyoto', title: 'Kyoto in bloom', place_name: 'Kyoto', country: 'Japan', lat: 35.0116, lng: 135.7681, start_date: '2024-04-03', end_date: '2024-04-11', status: 'confirmed', friends: [MAYA, LEO] },
  { id: 'lisbon', title: 'Lisbon long weekend', place_name: 'Lisbon', country: 'Portugal', lat: 38.7223, lng: -9.1393, start_date: '2024-06-12', end_date: '2024-06-17', status: 'confirmed', friends: [MAYA] },
  { id: 'banff', title: 'Banff lakes', place_name: 'Banff', country: 'Canada', lat: 51.1784, lng: -115.5708, start_date: '2022-09-09', end_date: '2022-09-14', status: 'confirmed', friends: [] },
  { id: 'capetown', title: 'Cape Town summer', place_name: 'Cape Town', country: 'South Africa', lat: -33.9249, lng: 18.4241, start_date: '2025-12-02', end_date: '2025-12-10', status: 'confirmed', friends: [LEO] },
  { id: 'chicago', title: 'Chicago day trip', place_name: 'Chicago', country: 'United States', lat: 41.8781, lng: -87.6298, start_date: '2024-10-05', end_date: '2024-10-05', status: 'maybe', friends: [] },
];

const TILE_COLORS = ['#7a8f6b', '#c49a6c', '#5d7894', '#a8766d', '#8c8fa3', '#6f9a94'];

const tripRows = TRIPS.map((trip) => ({
  ...trip,
  source: 'picker',
  photos: Array.from({ length: PHOTOS_PER_TRIP }, (_, i) => ({
    id: `${trip.id}-${i}`,
    trip_id: trip.id,
    file_name: `${trip.place_name} photo ${i + 1}`,
    taken_at_ms: Date.parse(trip.start_date) + i * (DAY_MS / 2),
    lat: trip.lat,
    lng: trip.lng,
    ...(i % 2 === 0 ? LANDSCAPE : PORTRAIT),
  })),
}));

const FRIENDS = [
  { friendshipId: 'f-maya', status: 'accepted', direction: 'outgoing', friendUserId: MAYA.id, name: MAYA.name, email: 'maya@example.com', avatarUrl: null, aliasInMyPhotos: null },
  { friendshipId: 'f-leo', status: 'accepted', direction: 'incoming', friendUserId: LEO.id, name: LEO.name, email: 'leo@example.com', avatarUrl: null, aliasInMyPhotos: null },
  { friendshipId: 'f-sam', status: 'pending', direction: 'incoming', friendUserId: 'sam', name: 'Sam Rivera', email: 'sam@example.com', avatarUrl: null, aliasInMyPhotos: null },
];

const MATCHES = [
  {
    matchId: 'match-capetown',
    friendUserId: LEO.id,
    friendName: LEO.name,
    overlapDays: 4,
    distanceKm: 3,
    matchedBy: 'place',
    myTrip: { id: 'capetown', title: 'Cape Town summer', placeName: 'Cape Town', startDate: '2025-12-02', endDate: '2025-12-10' },
    friendTrip: { title: 'South Africa', startDate: '2025-12-05', endDate: '2025-12-12' },
    shareProposal: { totalTripPhotos: PHOTOS_PER_TRIP, withFriendIds: ['capetown-1', 'capetown-4'], soloIds: [], otherPeopleIds: [] },
  },
];

const tile = (id: string) => {
  const color = TILE_COLORS[[...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % TILE_COLORS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/></svg>`;
};

/** Install before navigation; every view loads as a signed-in account with trips, friends and a match. */
export async function serveRoambookApi(page: Page): Promise<void> {
  // Match on the path prefix: a glob like **/api/** would also catch Vite's /src/api/ modules.
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const image = /^\/api\/photos\/([^/]+)\/image$/.exec(pathname);
    if (image) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: tile(image[1] ?? '') });
    if (pathname === '/api/auth/me') return json({ authenticated: true, googleOAuthConfigured: true, user: ME });
    if (pathname === '/api/trips') return json({ trips: tripRows, sharedTrips: [] });
    if (pathname === '/api/friends') return json({ friends: FRIENDS });
    if (pathname === '/api/matches') return json({ matches: MATCHES });
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: `No fixture for ${pathname}` }) });
  });
}
