// The route map: MapLibre with OpenFreeMap's tiles, loaded only when a route page needs it. Nothing else on the site
// waits for it, and a phone without WebGL 2 goes without the map.

import type * as maplibre from 'maplibre-gl';
import { pathOf, rides, type Plan, type RideLeg } from './plan';

type Lib = typeof maplibre;

export interface PlanMap {
  /** Frames the whole route, or one leg of it. */
  fit(leg?: number): void;
  /** Where the phone is; centred on it when follow is set. */
  me(lat: number, lon: number, follow: boolean): void;
  /** The vehicle on the leg being ridden, or hidden with null. */
  bus(at: [number, number] | null): void;
  /** Called when the person drags the map, so it stops following them. */
  onDrag(fn: () => void): void;
  remove(): void;
}

const STYLE = 'https://tiles.openfreemap.org/styles/';
const RIDE = { light: '#14A085', dark: '#2FB594' };
const WALK = { light: '#6E6E6E', dark: '#A0A0A6' };
const START = { light: '#14A085', dark: '#2FB594' };
const END = { light: '#EC6115', dark: '#F2803D' };

let lib: Promise<Lib | null> | null = null;

/** WebGL 2 and a browser new enough for MapLibre 6 (Object.hasOwn: Safari 15.4, Chrome 93). */
export function canMap(): boolean {
  if (typeof (Object as { hasOwn?: unknown }).hasOwn !== 'function') return false;
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
}

/** MapLibre, once, from the folder the build put it in (named by its version, so phones keep it). */
function load(): Promise<Lib | null> {
  if (lib) return lib;
  const dir = document.querySelector<HTMLMetaElement>('meta[name="maplibre"]')?.content;
  if (!dir || !canMap()) {
    lib = Promise.resolve(null);
    return lib;
  }
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = dir + 'maplibre-gl.css';
  document.head.appendChild(css);
  // A dynamic import kept out of the bundle's syntax, which is built for older browsers.
  const importer = new Function('u', 'return import(u)') as (u: string) => Promise<Lib>;
  lib = importer(dir + 'maplibre-gl.mjs').catch(() => {
    // A dropped connection: the next route page tries again.
    lib = null;
    return null;
  });
  return lib;
}

function mark(cls: string, text = '', icon = ''): HTMLElement {
  const el = document.createElement('span');
  el.className = 'mk ' + cls;
  if (icon) el.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-' + icon + '"></use></svg>';
  else if (text) el.textContent = text;
  return el;
}

/**
 * A mark as an image the map draws itself, so its own labels give way to it instead of showing through under it
 * ("Auckland" at Britomart): a ring of radius ring around a white middle of radius middle, in CSS px, at twice the
 * pixels for sharp screens; with shadow, a soft one below.
 */
function disc(color: string, ring: number, middle: number, shadow: boolean): ImageData | null {
  const size = 2 * (ring + 3) * 2;
  const c = size / 2;
  const cy = shadow ? c - 1 : c;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  if (!g) return null;
  if (shadow) {
    g.shadowColor = 'rgba(0, 0, 0, 0.3)';
    g.shadowBlur = 8;
    g.shadowOffsetY = 2;
  }
  g.fillStyle = color;
  g.beginPath();
  g.arc(c, cy, ring * 2, 0, 2 * Math.PI);
  g.fill();
  g.shadowColor = 'transparent';
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(c, cy, middle * 2, 0, 2 * Math.PI);
  g.fill();
  return g.getImageData(0, 0, size, size);
}

function bounds(ml: Lib, coords: Array<[number, number]>): maplibre.LngLatBounds | null {
  if (!coords.length) return null;
  const b = new ml.LngLatBounds(coords[0], coords[0]);
  for (const c of coords) b.extend(c);
  return b;
}

/**
 * Draws a route into box, each ride marked where it is boarded with badge (its route number). Resolves to null when there
 * is no map to be had (old phone, no connection, box gone).
 */
export async function drawPlan(box: HTMLElement, plan: Plan, dark: boolean, pad: maplibre.PaddingOptions, badge: (l: RideLeg) => string): Promise<PlanMap | null> {
  const ml = await load();
  if (!ml || !box.isConnected) return null;
  let map: maplibre.Map;
  try {
    map = new ml.Map({
      container: box,
      style: STYLE + (dark ? 'dark' : 'positron'),
      center: [plan.legs[0].from.lon, plan.legs[0].from.lat],
      zoom: 13,
      attributionControl: { compact: false },
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      fadeDuration: 0,
    });
  } catch {
    return null;
  }
  map.touchZoomRotate.disableRotation();
  const paths = plan.legs.map(pathOf);
  const all = paths.flat();
  const scheme = dark ? 'dark' : 'light';
  const first = plan.legs[0];
  const last = plan.legs[plan.legs.length - 1];
  // Start and end as 18 px pins, the stops to get off at as 12 px dots under them.
  const images: Array<[string, ImageData | null]> = [
    ['pin-start', disc(START[scheme], 9, 4, true)],
    ['pin-end', disc(END[scheme], 9, 4, true)],
    ['stop-off', disc('#171717', 6, 4, false)],
  ];
  const drawn = images.every((x) => x[1]);
  map.on('load', () => {
    plan.legs.forEach((l, i) => {
      const id = 'leg' + i;
      map.addSource(id, { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: paths[i] } } });
      const layout: maplibre.LineLayerSpecification['layout'] = { 'line-cap': 'round', 'line-join': 'round' };
      if (l.kind === 'ride') {
        map.addLayer({ id: id + 'c', type: 'line', source: id, layout, paint: { 'line-color': dark ? '#1C1D20' : '#FFFFFF', 'line-width': 9 } });
        map.addLayer({ id, type: 'line', source: id, layout, paint: { 'line-color': l.color ? '#' + l.color : RIDE[scheme], 'line-width': 5 } });
      } else {
        map.addLayer({ id, type: 'line', source: id, layout, paint: { 'line-color': WALK[scheme], 'line-width': 3, 'line-dasharray': [0.6, 2] } });
      }
    });
    if (!drawn) return;
    for (const image of images) if (image[1]) map.addImage(image[0], image[1], { pixelRatio: 2 });
    const at = (s: { lat: number; lon: number }, name: string, order: number) => ({
      type: 'Feature' as const,
      properties: { mark: name, order },
      geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
    });
    const features = [...rides(plan).map((l) => at(l.to, 'stop-off', 0)), at(first.from, 'pin-start', 1), at(last.to, 'pin-end', 1)];
    map.addSource('marks', { type: 'geojson', data: { type: 'FeatureCollection', features } });
    // The top layer is placed first: a map label that would sit under a mark is left out.
    map.addLayer({ id: 'marks', type: 'symbol', source: 'marks', layout: { 'icon-image': ['get', 'mark'], 'icon-allow-overlap': true, 'symbol-sort-key': ['get', 'order'] } });
  });
  if (!drawn) {
    for (const l of rides(plan)) new ml.Marker({ element: mark('mk-stop mk-off') }).setLngLat([l.to.lon, l.to.lat]).addTo(map);
    new ml.Marker({ element: mark('mk-start') }).setLngLat([first.from.lon, first.from.lat]).addTo(map);
    new ml.Marker({ element: mark('mk-end') }).setLngLat([last.to.lon, last.to.lat]).addTo(map);
  }
  // Where each ride is boarded, its route number, above the map's own marks.
  for (const l of rides(plan)) {
    const el = mark('mk-board');
    el.innerHTML = badge(l);
    new ml.Marker({ element: el }).setLngLat([l.from.lon, l.from.lat]).addTo(map);
  }
  let me: maplibre.Marker | null = null;
  let bus: maplibre.Marker | null = null;
  const fit = (leg?: number) => {
    const b = bounds(ml, leg === undefined ? all : paths[leg] ?? all);
    if (b) map.fitBounds(b, { padding: pad, maxZoom: 17, duration: map.loaded() ? 600 : 0 });
  };
  fit();
  return {
    fit,
    me(lat, lon, follow) {
      if (!me) me = new ml.Marker({ element: mark('mk-me') }).setLngLat([lon, lat]).addTo(map);
      else me.setLngLat([lon, lat]);
      if (follow) map.easeTo({ center: [lon, lat], duration: 600 });
    },
    bus(at) {
      if (!at) {
        bus?.remove();
        bus = null;
        return;
      }
      if (!bus) bus = new ml.Marker({ element: mark('mk-bus', '', 'bus-front') }).setLngLat(at).addTo(map);
      else bus.setLngLat(at);
    },
    onDrag(fn) {
      map.on('dragstart', fn);
    },
    remove() {
      map.remove();
    },
  };
}
