/**
 * Recolors the OpenFreeMap Positron basemap from the --map-* tokens in brand.css, so the map follows the
 * app theme. Tokens are oklch inside light-dark(); WebGL needs sRGB, so each is resolved by painting it.
 */
import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl';

type PaintProperty = Parameters<MapLibreMap['setPaintProperty']>[1];

export const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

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

type Paint = [property: string, token: MapToken];

/** Layer id prefix to the paint properties it takes from the palette. First match wins. */
const LAYER_RULES: [prefix: string, paints: Paint[]][] = [
  ['background', [['background-color', 'land']]],
  ['water_name', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['waterway_line_label', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['water', [['fill-color', 'water']]],
  ['waterway', [['line-color', 'water']]],
  ['park', [['fill-color', 'park']]],
  ['landcover_wood', [['fill-color', 'park']]],
  ['landcover_ice', [['fill-color', 'ice']]],
  ['landcover_glacier', [['fill-color', 'ice']]],
  ['boundary', [['line-color', 'boundary']]],
  ['highway_major', [['line-color', 'road-major']]],
  ['highway_motorway', [['line-color', 'road-major']]],
  ['highway', [['line-color', 'road']]],
  ['road', [['line-color', 'road']]],
  ['tunnel', [['line-color', 'road']]],
  ['bridge', [['line-color', 'road']]],
  ['label', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
  ['airport', [['text-color', 'label'], ['text-halo-color', 'label-halo']]],
];

/** Detail that competes with the photo pins and adds nothing to a travel map. */
const HIDDEN_PREFIXES = ['landuse_residential', 'building', 'aeroway', 'railway', 'highway-shield', 'road_shield', 'highway-name', 'highway_path', 'highway_minor', 'label_other', 'label_village'];

/** `text-color` belongs to symbol layers; every other paint prefix is its layer type. */
function layerTypeFor(paintPrefix: string): string {
  return paintPrefix === 'text' ? 'symbol' : paintPrefix;
}

/** One readable name per place. The base style stacks the Latin and local scripts on two lines. */
const ENGLISH_NAME: ExpressionSpecification = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];

export function applyMapPalette(map: MapLibreMap, palette: MapPalette): void {
  const style = map.getStyle();
  for (const layer of style.layers) {
    const id = layer.id;
    if (HIDDEN_PREFIXES.some((prefix) => id.startsWith(prefix))) {
      map.setLayoutProperty(id, 'visibility', 'none');
      continue;
    }
    if (layer.type === 'symbol' && JSON.stringify(layer.layout?.['text-field'] ?? '').includes('name')) {
      map.setLayoutProperty(id, 'text-field', ENGLISH_NAME);
    }
    const rule = LAYER_RULES.find(([prefix]) => id.startsWith(prefix));
    if (!rule) continue;
    for (const [property, token] of rule[1]) {
      const kind = property.slice(0, property.indexOf('-'));
      if (layerTypeFor(kind) !== layer.type) continue;
      map.setPaintProperty(id, property as PaintProperty, palette[token]);
    }
  }
}
