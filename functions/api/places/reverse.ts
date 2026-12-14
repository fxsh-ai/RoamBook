import { z } from 'zod';
import { isValidCoordinate } from '../../../src/core/geo.ts';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import { errorResponse, jsonResponse } from '../_lib/http.ts';

export interface PhotonReverseFeature {
  geometry?: { coordinates?: unknown };
  properties?: {
    name?: string;
    city?: string;
    locality?: string;
    county?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    osm_value?: string;
  };
}

export interface ReversePlace {
  title: string;
  placeName: string;
  country: string;
  lat: number;
  lng: number;
}

const MAX_FEATURES = 5;
const REVERSE_RADIUS_KM = 50;
const UPSTREAM_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = 500;
const CACHE_COORD_PRECISION = 2;

const STATE_REGION_COUNTRY_CODES = new Set(['US', 'CA', 'AU']);
const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  'united states': 'US',
  'united states of america': 'US',
  canada: 'CA',
  australia: 'AU',
};
const ADMIN_COUNTY_SUFFIX = /\b(county|parish|township)\s*$/i;

const regionDisplayNames =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

const reversePlaceCache = new Map<string, ReversePlace>();

export function clearReversePlaceCache(): void {
  reversePlaceCache.clear();
}

const CoordParamSchema = z
  .string()
  .trim()
  .min(1)
  .transform(Number)
  .pipe(z.number().finite());

const ReverseQuerySchema = z
  .object({
    lat: CoordParamSchema.pipe(z.number().min(-90).max(90)),
    lng: CoordParamSchema.pipe(z.number().min(-180).max(180)),
  })
  .refine(({ lat, lng }) => isValidCoordinate(lat, lng), {
    message: 'Invalid coordinates',
  });

function cleanLabel(raw: string | undefined): string {
  if (!raw) return '';
  return raw.replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const val of values) {
    const cleaned = cleanLabel(val);
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

function normalizeCountry(
  rawCountry: string | undefined,
  rawCode: string | undefined,
): { country: string; countryCode: string } {
  const cleaned = cleanLabel(rawCountry);
  const code =
    (rawCode ?? '').trim().toUpperCase() || COUNTRY_NAME_TO_CODE[cleaned.toLowerCase()] || '';
  if (/^[A-Z]{2}$/.test(code) && regionDisplayNames) {
    try {
      const display = regionDisplayNames.of(code);
      if (display && display.toUpperCase() !== code) {
        return { country: display, countryCode: code };
      }
    } catch (err: unknown) {
      if (!(err instanceof RangeError)) throw err;
      return { country: cleaned, countryCode: code };
    }
  }
  return { country: cleaned, countryCode: code };
}

export function formatReversePlace(input: {
  primary: string;
  state?: string;
  country?: string;
  countryCode?: string;
  lat: number;
  lng: number;
}): ReversePlace | null {
  const primary = cleanLabel(input.primary);
  const state = cleanLabel(input.state);
  const { country, countryCode } = normalizeCountry(input.country, input.countryCode);

  const base = primary || state || country;
  if (!base) return null;

  if (STATE_REGION_COUNTRY_CODES.has(countryCode) && state) {
    const sameAsState = base.toLowerCase() === state.toLowerCase();
    const isNewYorkCity =
      base.toLowerCase() === 'new york city' && state.toLowerCase() === 'new york';
    const title = sameAsState || isNewYorkCity ? base : `${base}, ${state}`;
    return { title, placeName: title, country, lat: input.lat, lng: input.lng };
  }

  const placeName =
    country && country.toLowerCase() !== base.toLowerCase() ? `${base}, ${country}` : base;

  return { title: base, placeName, country, lat: input.lat, lng: input.lng };
}

export function extractReversePlace(
  features: readonly PhotonReverseFeature[],
  lat: number,
  lng: number,
): ReversePlace | null {
  let city = '';
  let fallbackCity = '';
  let locality = '';
  let state = '';
  let county = '';
  let name = '';
  let country = '';
  let countryCode = '';

  // Scan all returned features so a residential street without `city` or a township name
  // never hides the real city on an adjacent feature.
  for (const feature of features) {
    const props = feature.properties;
    if (!props) continue;

    const candidateCity = cleanLabel(props.city);
    if (candidateCity) {
      if (!city && !ADMIN_COUNTY_SUFFIX.test(candidateCity)) city = candidateCity;
      if (!fallbackCity) fallbackCity = candidateCity;
    }
    if (!locality) locality = cleanLabel(props.locality);
    if (!state) state = cleanLabel(props.state);
    if (!county) county = cleanLabel(props.county);
    if (!name) name = cleanLabel(props.name);
    if (!country) country = cleanLabel(props.country);
    if (!countryCode) countryCode = (props.countrycode ?? '').trim().toUpperCase();
  }

  const primary = firstNonEmpty([city, fallbackCity, locality, state, county, name, country]);
  if (!primary) return null;

  return formatReversePlace({ primary, state, country, countryCode, lat, lng });
}

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(CACHE_COORD_PRECISION)},${lng.toFixed(CACHE_COORD_PRECISION)}`;
}

function storeInCache(key: string, place: ReversePlace): void {
  if (reversePlaceCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = reversePlaceCache.keys().next().value;
    if (oldest !== undefined) reversePlaceCache.delete(oldest);
  }
  reversePlaceCache.set(key, place);
}

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const url = new URL(request.url);
  const parsedQuery = ReverseQuerySchema.safeParse({
    lat: url.searchParams.get('lat') ?? '',
    lng: url.searchParams.get('lng') ?? '',
  });
  if (!parsedQuery.success) {
    return errorResponse('Valid lat and lng query parameters are required', 422);
  }
  const { lat, lng } = parsedQuery.data;

  const key = cacheKey(lat, lng);
  const cached = reversePlaceCache.get(key);
  if (cached) {
    return jsonResponse({ ...cached, lat, lng });
  }

  const upstream = new URL('https://photon.komoot.io/reverse');
  upstream.searchParams.set('lat', String(lat));
  upstream.searchParams.set('lon', String(lng));
  upstream.searchParams.set('limit', String(MAX_FEATURES));
  upstream.searchParams.set('radius', String(REVERSE_RADIUS_KM));
  upstream.searchParams.set('lang', 'en');

  let res: Response;
  try {
    res = await fetch(upstream.toString(), {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'roambook/1.0',
      },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return errorResponse('Reverse geocoding timed out', 504);
  }

  if (!res.ok) {
    return errorResponse(`Reverse geocoding unavailable (${res.status})`, 502);
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return errorResponse('Reverse geocoding returned invalid JSON', 502);
  }

  const features =
    payload !== null &&
    typeof payload === 'object' &&
    'features' in payload &&
    Array.isArray((payload as { features?: unknown }).features)
      ? (payload as { features: PhotonReverseFeature[] }).features
      : null;

  if (!features) {
    return errorResponse('Reverse geocoding returned an unexpected response', 502);
  }

  const place = extractReversePlace(features, lat, lng);
  if (!place) {
    return errorResponse('No place found for coordinates', 404);
  }

  storeInCache(key, place);
  return jsonResponse(place);
};
