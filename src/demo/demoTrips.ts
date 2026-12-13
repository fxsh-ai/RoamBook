/** Sample trips for the UI while real ingestion is wired up. Photos are real place photos from Unsplash. */
import rawPhotos from './demoPhotos.json';
import { TRIP_STATUS, tripDays, type Friend, type Photo, type Trip } from '../domain/trips';

interface RawPhoto { id: string; src: string; w: number; h: number; color: string; alt: string }
const photoSets = rawPhotos as Record<string, RawPhoto[]>;

export const DEMO_FRIENDS = {
  maya: { id: 'maya', name: 'Maya Chen' },
  leo: { id: 'leo', name: 'Leo Park' },
  sam: { id: 'sam', name: 'Sam Rivera' },
  mom: { id: 'mom', name: 'Mom' },
  dad: { id: 'dad', name: 'Dad' },
} as const satisfies Record<string, Friend>;

const F = DEMO_FRIENDS;

type Seed = Omit<Trip, 'photos' | 'status'> & { status?: Trip['status'] };

const seeds: Seed[] = [
  { id: 'kyoto', title: 'Kyoto in bloom', place: 'Kyoto', country: 'Japan', lat: 35.0116, lng: 135.7681, start: '2024-04-03', end: '2024-04-11', friends: [F.maya, F.leo] },
  { id: 'lisbon', title: 'Lisbon long weekend', place: 'Lisbon', country: 'Portugal', lat: 38.7223, lng: -9.1393, start: '2024-06-12', end: '2024-06-17', friends: [F.maya] },
  { id: 'reykjavik', title: 'Chasing the lights', place: 'Reykjavík', country: 'Iceland', lat: 64.1466, lng: -21.9426, start: '2023-02-18', end: '2023-02-24', friends: [] },
  { id: 'amalfi', title: 'Amalfi with the folks', place: 'Positano', country: 'Italy', lat: 40.6281, lng: 14.485, start: '2023-08-04', end: '2023-08-11', friends: [F.mom, F.dad] },
  { id: 'cdmx', title: 'Día de Muertos', place: 'Mexico City', country: 'Mexico', lat: 19.4326, lng: -99.1332, start: '2024-11-01', end: '2024-11-05', friends: [F.sam] },
  { id: 'banff', title: 'Banff lakes', place: 'Banff', country: 'Canada', lat: 51.1784, lng: -115.5708, start: '2022-09-09', end: '2022-09-14', friends: [F.leo] },
  { id: 'marrakech', title: 'Marrakech medina', place: 'Marrakech', country: 'Morocco', lat: 31.6295, lng: -7.9811, start: '2025-03-20', end: '2025-03-25', friends: [] },
  { id: 'capetown', title: 'Cape Town summer', place: 'Cape Town', country: 'South Africa', lat: -33.9249, lng: 18.4241, start: '2025-12-02', end: '2025-12-10', friends: [F.maya] },
  { id: 'maui', title: 'Maui new year', place: 'Maui', country: 'United States', lat: 20.7984, lng: -156.3319, start: '2026-01-04', end: '2026-01-11', friends: [F.mom, F.dad] },
  { id: 'patagonia', title: 'Torres del Paine', place: 'Patagonia', country: 'Chile', lat: -50.9423, lng: -73.4068, start: '2025-11-12', end: '2025-11-20', friends: [F.leo, F.sam] },
  { id: 'santorini', title: 'Santorini', place: 'Oia', country: 'Greece', lat: 36.4618, lng: 25.3753, start: '2025-07-01', end: '2025-07-05', friends: [F.maya] },
  { id: 'barcelona', title: 'Barcelona after', place: 'Barcelona', country: 'Spain', lat: 41.3874, lng: 2.1686, start: '2025-07-06', end: '2025-07-09', friends: [F.maya] },
  { id: 'london', title: 'Day in London', place: 'London', country: 'United Kingdom', lat: 51.5072, lng: -0.1276, start: '2025-05-17', end: '2025-05-17', friends: [], status: TRIP_STATUS.maybe },
  { id: 'chicago', title: 'Chicago day trip', place: 'Chicago', country: 'United States', lat: 41.8781, lng: -87.6298, start: '2024-10-05', end: '2024-10-05', friends: [], status: TRIP_STATUS.maybe },
];

/** Spreads a trip's photos across its days in order, so day groups look like a real camera roll. */
function toPhotos(seed: Seed): Photo[] {
  const raw = photoSets[seed.id] ?? [];
  const days = tripDays(seed);
  return raw.map((p, i) => ({
    id: p.id,
    src: p.src,
    width: p.w,
    height: p.h,
    color: p.color,
    alt: p.alt,
    day: Math.min(days - 1, Math.floor((i * days) / raw.length)),
  }));
}

export const DEMO_TRIPS: Trip[] = seeds.map((seed) => ({ ...seed, status: seed.status ?? TRIP_STATUS.confirmed, photos: toPhotos(seed) }));

/** A friend's trip that overlaps one of yours, waiting for both sides to agree before any photo moves. */
export const DEMO_MATCH = { friend: F.leo, tripId: 'patagonia', theirPhotos: 42, photosWithYou: 9 } as const;
