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

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const val of values) {
    const trimmed = (val ?? '').trim();
    if (trimmed.length > 0) return trimmed;
  }
  return '';
}

export function extractReversePlace(
  features: readonly PhotonReverseFeature[],
  lat: number,
  lng: number,
): ReversePlace | null {
  for (const feature of features) {
    const props = feature.properties;
    if (!props) continue;

    // Prefer city/region over POI/street names so trips are named for their destination.
    const title = firstNonEmpty([
      props.city,
      props.locality,
      props.state,
      props.county,
      props.name,
      props.country,
    ]);
    if (!title) continue;

    const country = (props.country ?? '').trim();
    const placeName =
      country && country.toLowerCase() !== title.toLowerCase()
        ? `${title}, ${country}`
        : title;

    return { title, placeName, country, lat, lng };
  }

  return null;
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

  return jsonResponse(place);
};
