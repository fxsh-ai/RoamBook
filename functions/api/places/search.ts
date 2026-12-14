import { isValidCoordinate } from '../../../src/core/geo.ts';
import { getSession } from '../_lib/auth.ts';
import type { AppContext } from '../_lib/env.ts';
import { errorResponse, jsonResponse } from '../_lib/http.ts';

interface PhotonFeature {
  geometry?: { coordinates?: unknown };
  properties?: {
    name?: string;
    city?: string;
    state?: string;
    country?: string;
    osm_value?: string;
  };
}

export interface PlaceSuggestion {
  label: string;
  placeName: string;
  country: string;
  lat: number;
  lng: number;
}

const MIN_QUERY_LEN = 2;
const MAX_QUERY_LEN = 100;
const MAX_RESULTS = 6;
const UPSTREAM_TIMEOUT_MS = 6000;

export function normalizePhotonFeatures(features: PhotonFeature[]): PlaceSuggestion[] {
  const seen = new Set<string>();
  const results: PlaceSuggestion[] = [];

  for (const feature of features) {
    const coords = feature.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!isValidCoordinate(lat, lng)) continue;

    const props = feature.properties ?? {};
    const placeName = (props.name ?? props.city ?? props.state ?? props.country ?? '').trim();
    if (!placeName) continue;

    const country = (props.country ?? '').trim();
    const parts = [placeName];
    if (props.city && props.city !== placeName) parts.push(props.city);
    if (props.state && props.state !== placeName && props.state !== props.city) parts.push(props.state);
    if (country && country !== placeName) parts.push(country);
    const label = parts.join(', ');

    const dedupeKey = label.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    results.push({ label, placeName, country, lat, lng });
    if (results.length >= MAX_RESULTS) break;
  }

  return results;
}

export const onRequestGet: PagesFunction<AppContext['env']> = async ({
  request,
  env,
}) => {
  const session = await getSession(request, env);
  if (!session) return errorResponse('Authentication required', 401);

  const url = new URL(request.url);
  const query = (url.searchParams.get('q') ?? '').trim();
  if (query.length < MIN_QUERY_LEN || query.length > MAX_QUERY_LEN) {
    return jsonResponse({ places: [] });
  }

  const upstream = new URL('https://photon.komoot.io/api/');
  upstream.searchParams.set('q', query);
  upstream.searchParams.set('limit', String(MAX_RESULTS * 2));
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
    return errorResponse('Place search timed out', 504);
  }

  if (!res.ok) {
    return errorResponse(`Place search unavailable (${res.status})`, 502);
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return errorResponse('Place search returned invalid JSON', 502);
  }

  const features =
    payload !== null &&
    typeof payload === 'object' &&
    'features' in payload &&
    Array.isArray((payload as { features?: unknown }).features)
      ? (payload as { features: PhotonFeature[] }).features
      : null;

  if (!features) {
    return errorResponse('Place search returned an unexpected response', 502);
  }

  const places = normalizePhotonFeatures(features);
  return jsonResponse({ places });
};
