/**
 * Styles the OpenFreeMap Bright 2D basemap in a crisp Google Maps-like cartographic style.
 * Light mode preserves Bright's native road, highway shield, park, water, and building hierarchy
 * while normalizing labels to English; dark mode recolors layers from --map-* tokens in brand.css.
 */
import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl';

type PaintProperty = Parameters<MapLibreMap['setPaintProperty']>[1];

export const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/bright';

const MAP_TOKENS = ['land', 'water', 'park', 'ice', 'road', 'road-major', 'boundary', 'label', 'label-halo'] as const;
type MapToken = (typeof MAP_TOKENS)[number];
export type MapPalette = Record<MapToken, string>;

/** Paints a CSS color into one canvas pixel and reads it back as rgb(), whatever color space it was written in. */
function toRgb(cssColor: string, ctx: CanvasRenderingContext2D): string {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = cssColor;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/** Reads the --map-* tokens as the active theme resolves them. */
export function readMapPalette(host: HTMLElement): MapPalette {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable; cannot resolve map colors');
  const probe = document.createElement('span');
  probe.style.display = 'none';
  host.append(probe);
  const palette = {} as MapPalette;
  for (const token of MAP_TOKENS) {
    probe.style.color = `var(--map-${token})`;
    palette[token] = toRgb(getComputedStyle(probe).color, ctx);
  }
  probe.remove();
  return palette;
}

/** True when the document is currently rendering in dark color scheme. */
export function isDarkColorScheme(): boolean {
  const attr = document.documentElement.dataset.theme;
  if (attr === 'dark') return true;
  if (attr === 'light') return false;
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

type Paint = [property: string, token: MapToken];

/** Dark-mode layer recoloring rules. First match wins. */
const DARK_LAYER_RULES: [prefix: string, paints: Paint[]][] = [
  ['background', [['background-color', 'land']]],
  ['landuse', [['fill-color', 'land']]],
  ['landcover-sand', [['fill-color', 'land']]],
  ['water_name', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['waterway_line_label', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['water', [['fill-color', 'water']]],
  ['waterway', [['line-color', 'water']]],
  ['park', [['fill-color', 'park']]],
  ['landcover-wood', [['fill-color', 'park']]],
  ['landcover-grass', [['fill-color', 'park']]],
  ['landcover-glacier', [['fill-color', 'ice']]],
  ['landcover-ice', [['fill-color', 'ice']]],
  ['building', [['fill-color', 'boundary']]],
  ['boundary', [['line-color', 'boundary']]],
  ['aeroway-area', [['fill-color', 'land']]],
  ['aeroway', [['line-color', 'road']]],
  ['highway-motorway', [['line-color', 'road-major']]],
  ['highway-trunk', [['line-color', 'road-major']]],
  ['highway-primary', [['line-color', 'road-major']]],
  ['bridge-motorway', [['line-color', 'road-major']]],
  ['bridge-trunk', [['line-color', 'road-major']]],
  ['tunnel-motorway', [['line-color', 'road-major']]],
  ['tunnel-trunk', [['line-color', 'road-major']]],
  ['highway-area', [['fill-color', 'road']]],
  ['highway', [['line-color', 'road'], ['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['road', [['line-color', 'road'], ['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['tunnel', [['line-color', 'road']]],
  ['bridge', [['line-color', 'road']]],
  ['railway', [['line-color', 'boundary']]],
  ['ferry', [['line-color', 'boundary']]],
  ['label', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['airport', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['poi', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
];

/** `text-color` belongs to symbol layers; every other paint prefix is its layer type. */
function layerTypeFor(paintPrefix: string): string {
  return paintPrefix === 'text' ? 'symbol' : paintPrefix;
}

/** One readable name per place. The base style stacks the Latin and local scripts on two lines. */
const ENGLISH_NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];

export function applyMapPalette(map: MapLibreMap, palette: MapPalette, dark: boolean): void {
  const style = map.getStyle();
  for (const layer of style.layers) {
    const id = layer.id;
    // Keep the map strictly flat 2D.
    if (layer.type === 'fill-extrusion') {
      map.setLayoutProperty(id, 'visibility', 'none');
      continue;
    }
    if (layer.type === 'symbol' && JSON.stringify(layer.layout?.['text-field'] ?? '').includes('name')) {
      map.setLayoutProperty(id, 'text-field', ENGLISH_NAME);
    }
    if (!dark) continue;
    const rule = DARK_LAYER_RULES.find(([prefix]) => id.startsWith(prefix));
    if (!rule) continue;
    for (const [property, token] of rule[1]) {
      const kind = property.slice(0, property.indexOf('-'));
      if (layerTypeFor(kind) !== layer.type) continue;
      map.setPaintProperty(id, property as PaintProperty, palette[token]);
    }
  }
}
