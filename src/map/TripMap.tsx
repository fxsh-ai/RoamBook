/**
 * The home screen map: a globe of trips, each pinned by its own cover photo. Nearby pins merge into a
 * stack; selecting a pin fans out three of its photos above it. Markers are MapLibre DOM markers whose
 * content React renders through portals, so pins are real buttons with focus and keyboard support.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { LngLatBounds, Map as MapLibreMap, Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { AnimatePresence, motion } from 'motion/react';
import { springs } from '../animations/motion';
import { formatTripDates, photoUrl, type Trip } from '../domain/trips';
import { applyMapPalette, BASEMAP_STYLE_URL, readMapPalette } from './mapTheme';
import { groupingKey, groupPins, isFarSide, type PinGroup } from './clusterPins';

/** Pins closer than this (px) merge; a little over one pin width so stacks never touch. */
const MERGE_RADIUS_PX = 60;
const PIN_PHOTO_PX = 56;
const FAN_PHOTO_PX = 92;
/** Hold this long on a pin to peek at its photos without selecting it. */
const LONG_PRESS_MS = 420;
/** A finger that moves this far is panning the map, not pressing the pin. */
const PRESS_SLOP_PX = 8;
/** Opens over the Atlantic, where the Americas, Europe and Africa share one face of the globe. */
const WORLD_VIEW = { center: [-38, 24] as [number, number], zoom: 1.15 };
const WORLD_VIEW_WIDE_ZOOM = 1.75;
const WIDE_QUERY = '(min-width: 900px)';
const SELECTED_ZOOM = 4.2;
const GROUP_FIT_MAX_ZOOM = 6;
const FLY_SPEED = 1.4;
const MAX_FIT_PADDING_RATIO = 0.35;
const ZERO_PADDING: CameraPadding = { top: 0, bottom: 0, left: 0, right: 0 };

export interface CameraPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface TripMapProps {
  trips: readonly Trip[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Press-and-hold peek; null when the finger lifts. */
  onPeek: (id: string | null) => void;
  /** Space other UI covers, so the camera centers selections in what stays visible. */
  padding: CameraPadding;
  /** Bumped to send the camera back to the whole world. */
  resetToken: number;
}

function worldZoom() {
  return window.matchMedia(WIDE_QUERY).matches ? WORLD_VIEW_WIDE_ZOOM : WORLD_VIEW.zoom;
}

export function TripMap({ trips, selectedId, onSelect, onPeek, padding, resetToken }: TripMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; host: HTMLElement }>());
  const [hosts, setHosts] = useState<{ key: string; group: PinGroup; host: HTMLElement }[]>([]);
  const tripsById = new Map(trips.map((t) => [t.id, t]));

  // Latest values for the long-lived map callbacks, without rebuilding the map.
  const tripsRef = useRef(trips);
  const onSelectRef = useRef(onSelect);
  const regroupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    onSelectRef.current = onSelect;
  });

  useEffect(() => {
    tripsRef.current = trips;
    regroupRef.current?.();
  }, [trips]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const map = new MapLibreMap({
      container,
      style: BASEMAP_STYLE_URL,
      center: WORLD_VIEW.center,
      zoom: worldZoom(),
      attributionControl: { compact: true },
      renderWorldCopies: false,
      maxPitch: 0,
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    mapRef.current = map;
    const markers = markersRef.current;

    const recolor = () => {
      if (map.isStyleLoaded()) applyMapPalette(map, readMapPalette(container));
    };
    map.on('style.load', () => {
      map.setProjection({ type: 'globe' });
      applyMapPalette(map, readMapPalette(container));
    });

    let lastKey = '';
    const regroup = () => {
      const center = map.getCenter();
      const points = tripsRef.current.map((trip) => ({
        id: trip.id,
        ...map.project([trip.lng, trip.lat]),
        farSide: isFarSide(center, trip),
      }));
      const groups = groupPins(points, MERGE_RADIUS_PX);
      const key = groupingKey(groups);
      if (key === lastKey) return;
      lastKey = key;
      const live = new Set<string>();
      const byId = new Map(tripsRef.current.map((t) => [t.id, t]));
      const next = groups.map((group) => {
        const groupKey = group.ids.join('+');
        live.add(groupKey);
        let entry = markers.get(groupKey);
        const [leadId] = group.ids;
        const lead = leadId === undefined ? undefined : byId.get(leadId);
        if (!entry && lead) {
          const host = document.createElement('div');
          host.className = 'pin-host';
          const marker = new Marker({
            element: host,
            anchor: 'bottom',
            opacityWhenCovered: '0',
          })
            .setLngLat([lead.lng, lead.lat])
            .addTo(map);
          entry = { marker, host };
          markers.set(groupKey, entry);
        }
        return entry ? { key: groupKey, group, host: entry.host } : null;
      });
      for (const [groupKey, entry] of markers) {
        if (live.has(groupKey)) continue;
        entry.marker.remove();
        markers.delete(groupKey);
      }
      setHosts(next.filter((n) => n !== null));
    };

    let frame = 0;
    const scheduleRegroup = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(regroup);
    };
    map.on('load', () => {
      regroupRef.current = regroup;
      regroup();
    });
    map.on('zoom', scheduleRegroup);
    map.on('moveend', regroup);
    map.on('click', (event) => {
      if (event.originalEvent.target instanceof Element && event.originalEvent.target.closest('.pin-host')) return;
      onSelectRef.current(null);
    });

    // The theme can flip from the OS or the app; both land on <html data-theme>.
    const themeObserver = new MutationObserver(recolor);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    return () => {
      regroupRef.current = null;
      cancelAnimationFrame(frame);
      themeObserver.disconnect();
      for (const entry of markers.values()) entry.marker.remove();
      markers.clear();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Fly to the selection, keeping it clear of whatever panel covers the map.
  const selected = selectedId ? tripsById.get(selectedId) : undefined;
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!selected) {
      const current = map.getPadding();
      if (current.top || current.bottom || current.left || current.right) {
        map.easeTo({ padding: ZERO_PADDING });
      }
      return;
    }
    map.flyTo({
      center: [selected.lng, selected.lat],
      zoom: Math.max(map.getZoom(), SELECTED_ZOOM),
      padding,
      speed: FLY_SPEED,
      essential: false,
    });
    // padding is read on purpose only when the selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || resetToken === 0) return;
    map.flyTo({
      center: WORLD_VIEW.center,
      zoom: worldZoom(),
      padding: ZERO_PADDING,
      speed: FLY_SPEED,
    });
  }, [resetToken]);

  const openGroup = (group: PinGroup) => {
    const map = mapRef.current;
    const members = group.ids.map((id) => tripsById.get(id)).filter((t) => t !== undefined);
    const [lead] = members;
    if (!map || !lead) return;
    if (members.length === 1 || map.getZoom() >= GROUP_FIT_MAX_ZOOM) {
      onSelect(lead.id);
      return;
    }
    const bounds = new LngLatBounds();
    for (const trip of members) bounds.extend([trip.lng, trip.lat]);
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const maxVertical = Math.floor(height * MAX_FIT_PADDING_RATIO);
    const maxHorizontal = Math.floor(width * MAX_FIT_PADDING_RATIO);
    const current = map.getPadding();
    const currentVertical = (current.top ?? 0) + (current.bottom ?? 0);
    const currentHorizontal = (current.left ?? 0) + (current.right ?? 0);
    if (!selected || currentVertical >= maxVertical * 2 || currentHorizontal >= maxHorizontal * 2) {
      map.setPadding(ZERO_PADDING);
    }
    const active = map.getPadding();
    map.fitBounds(bounds, {
      padding: {
        top: Math.max(0, Math.min(padding.top + PIN_PHOTO_PX * 2, maxVertical) - (active.top ?? 0)),
        bottom: Math.max(0, Math.min(padding.bottom + PIN_PHOTO_PX, maxVertical) - (active.bottom ?? 0)),
        left: Math.max(0, Math.min(padding.left + PIN_PHOTO_PX, maxHorizontal) - (active.left ?? 0)),
        right: Math.max(0, Math.min(padding.right + PIN_PHOTO_PX, maxHorizontal) - (active.right ?? 0)),
      },
      maxZoom: GROUP_FIT_MAX_ZOOM,
      speed: FLY_SPEED,
    });
  };

  const groupKeyByTrip = new Map(hosts.flatMap(({ key, group }) => group.ids.map((id) => [id, key] as const)));
  const selectedGroupKey = selectedId ? groupKeyByTrip.get(selectedId) : undefined;

  return (
    <>
      <div ref={containerRef} className="trip-map" role="region" aria-label="Map of your trips" />
      {hosts.map(({ key, group, host }) => {
        const members = group.ids.map((id) => tripsById.get(id)).filter((t) => t !== undefined);
        const [lead] = members;
        if (!lead) return null;
        const isSelected = selected !== undefined && selectedGroupKey === key;
        return createPortal(
          <TripPin trips={members} selected={isSelected} selectedTrip={isSelected ? selected : lead} onActivate={() => openGroup(group)} onPeek={onPeek} />,
          host,
          key,
        );
      })}
    </>
  );
}

interface TripPinProps {
  trips: Trip[];
  selected: boolean;
  /** Which member's photos to show when the stack holds several trips. */
  selectedTrip: Trip;
  onActivate: () => void;
  onPeek: (id: string | null) => void;
}

const FAN_ANGLES = [-13, 0, 13];
const FAN_X = [-50, 0, 50];
const FAN_Y = [-22, -40, -22];
const FAN_STAGGER_S = 0.04;

function TripPin({ trips, selected, selectedTrip, onActivate, onPeek }: TripPinProps) {
  const [lead] = trips;
  const onPeekRef = useRef(onPeek);
  useEffect(() => {
    onPeekRef.current = onPeek;
  });
  const press = useRef<{
    timer: number;
    x: number;
    y: number;
    peeking: boolean;
    suppressClick: boolean;
  } | null>(null);
  const endPress = useCallback((clearSuppress = false) => {
    const current = press.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    if (current.peeking) {
      current.peeking = false;
      onPeekRef.current(null);
    }
    if (clearSuppress) press.current = null;
  }, []);
  useEffect(() => () => endPress(true), [endPress]);
  if (!lead) return null;
  const isStack = trips.length > 1;
  const cover = (selected ? selectedTrip : lead).photos[0];
  const fan = selectedTrip.photos.slice(1, FAN_ANGLES.length + 1);
  const label = isStack
    ? `${trips.length} trips: ${trips.map((t) => t.place).join(', ')}`
    : `${lead.title}, ${lead.place}, ${formatTripDates(lead)}, ${lead.photos.length} photos`;

  return (
    <div className="pin" data-selected={selected || undefined} data-stack={isStack || undefined}>
      <AnimatePresence>
        {selected
          ? fan.map((photo, i) => (
              <motion.img
                key={`${selectedTrip.id}-${photo.id}`}
                className="pin-fan-photo shape-squircle--tile"
                src={photoUrl(photo, FAN_PHOTO_PX)}
                alt=""
                draggable={false}
                style={{ backgroundColor: photo.color } as CSSProperties}
                initial={{ opacity: 0, scale: 0.4, x: 0, y: 30, rotate: 0 }}
                animate={{
                  opacity: 1,
                  scale: 1,
                  x: FAN_X[i],
                  y: FAN_Y[i],
                  rotate: FAN_ANGLES[i],
                }}
                exit={{
                  opacity: 0,
                  scale: 0.4,
                  x: 0,
                  y: 30,
                  rotate: 0,
                  transition: springs.snappy,
                }}
                transition={{ ...springs.bouncy, delay: i * FAN_STAGGER_S }}
              />
            ))
          : null}
      </AnimatePresence>
      <button
        type="button"
        className="pin-button"
        aria-label={label}
        aria-pressed={selected}
        onClick={() => {
          if (press.current?.suppressClick) {
            press.current = null;
            return;
          }
          onActivate();
        }}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          endPress(true);
          if (event.pointerType === 'mouse') return;
          const start = {
            x: event.clientX,
            y: event.clientY,
            peeking: false,
            suppressClick: false,
            timer: 0,
          };
          start.timer = window.setTimeout(() => {
            start.peeking = true;
            start.suppressClick = true;
            onPeekRef.current((selected ? selectedTrip : lead).id);
          }, LONG_PRESS_MS);
          press.current = start;
        }}
        onPointerMove={(event) => {
          const current = press.current;
          if (!current || current.peeking) return;
          if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > PRESS_SLOP_PX) window.clearTimeout(current.timer);
        }}
        onPointerUp={() => endPress()}
        onPointerCancel={() => endPress(true)}
        onPointerLeave={() => endPress()}
      >
        {isStack ? <span className="pin-stack-card shape-squircle--tile" aria-hidden="true" /> : null}
        {cover ? (
          <img
            className="pin-photo shape-squircle--tile"
            src={photoUrl(cover, PIN_PHOTO_PX)}
            alt=""
            draggable={false}
            style={{ backgroundColor: cover.color }}
          />
        ) : null}
        <span className="pin-count" aria-hidden="true">
          {isStack ? trips.length : lead.photos.length}
        </span>
      </button>
      <span className="pin-stem" aria-hidden="true" />
    </div>
  );
}
