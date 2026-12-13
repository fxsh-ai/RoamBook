/** The trip and photo shapes the roambook screens read. Ingestion (core/) produces these; demo data fills them for now. */
import { DETECTED_TRIP_STATUS, type DetectedTripStatus } from '../core/tripClusterer';

export const TRIP_STATUS = DETECTED_TRIP_STATUS;

export interface Photo {
  id: string;
  /** Image base URL without size params; `photoUrl` adds them. */
  src: string;
  width: number;
  height: number;
  /** Average color, shown while the image loads. */
  color: string;
  alt: string;
  /** 0-based day of the trip the photo was taken on. */
  day: number;
}

export interface Friend {
  id: string;
  name: string;
}

export interface Trip {
  id: string;
  title: string;
  place: string;
  country: string;
  lat: number;
  lng: number;
  /** ISO dates, inclusive. */
  start: string;
  end: string;
  status: DetectedTripStatus;
  photos: Photo[];
  friends: Friend[];
}

const MS_PER_DAY = 86_400_000;

export function tripDays(trip: Pick<Trip, 'start' | 'end'>): number {
  return Math.round((Date.parse(trip.end) - Date.parse(trip.start)) / MS_PER_DAY) + 1;
}

const monthDayYear = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const weekdayMonthDay = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Apr 3 – 11, 2024" style range, collapsing the shared month and year. */
export function formatTripDates(trip: Pick<Trip, 'start' | 'end'>): string {
  const start = new Date(trip.start);
  const end = new Date(trip.end);
  if (trip.start === trip.end) return monthDayYear.format(start);
  return monthDayYear.formatRange(start, end).replace(/\u2009/g, '\u00a0');
}

/** "Wednesday, Apr 3" for a day index within the trip. */
export function formatTripDay(trip: Pick<Trip, 'start'>, day: number): string {
  return weekdayMonthDay.format(new Date(Date.parse(trip.start) + day * MS_PER_DAY));
}

export function tripYear(trip: Pick<Trip, 'start'>): number {
  return new Date(trip.start).getUTCFullYear();
}

/** Photos grouped by trip day, in day order, skipping empty days. */
export function photosByDay(trip: Trip): { day: number; photos: Photo[] }[] {
  const groups = new Map<number, Photo[]>();
  for (const photo of trip.photos) {
    const list = groups.get(photo.day) ?? [];
    list.push(photo);
    groups.set(photo.day, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([day, photos]) => ({ day, photos }));
}

/** Sized image URL. The demo set is on Unsplash's image CDN, which resizes on the fly. */
export function photoUrl(photo: Pick<Photo, 'src'>, width: number): string {
  const dpr = typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  return `${photo.src}?w=${Math.round(width * dpr)}&q=70&auto=format&fit=crop`;
}

/** Newest first. */
export function sortTrips(trips: readonly Trip[]): Trip[] {
  return [...trips].sort((a, b) => b.start.localeCompare(a.start));
}

export function tripStats(trips: readonly Trip[]) {
  const confirmed = trips.filter((t) => t.status === TRIP_STATUS.confirmed);
  return {
    trips: confirmed.length,
    countries: new Set(confirmed.map((t) => t.country)).size,
    photos: confirmed.reduce((sum, t) => sum + t.photos.length, 0),
    days: confirmed.reduce((sum, t) => sum + tripDays(t), 0),
  };
}
