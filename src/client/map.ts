// The route map: MapLibre with OpenFreeMap's tiles, loaded only when a route page needs it. Nothing else on the site
// waits for it, and a phone without WebGL 2 goes without the map.

import type * as maplibre from 'maplibre-gl';
import { pathOf, type Plan } from './plan';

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

function bounds(ml: Lib, coords: Array<[number, number]>): maplibre.LngLatBounds | null {
  if (!coords.length) return null;
  const b = new ml.LngLatBounds(coords[0], coords[0]);
  for (const c of coords) b.extend(c);
  return b;
}

/** Draws a route into box. Resolves to null when there is no map to be had (old phone, no connection, box gone). */
export async function drawPlan(box: HTMLElement, plan: Plan, dark: boolean, pad: maplibre.PaddingOptions): Promise<PlanMap | null> {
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
  });
  const first = plan.legs[0];
  const last = plan.legs[plan.legs.length - 1];
  new ml.Marker({ element: mark('mk-start') }).setLngLat([first.from.lon, first.from.lat]).addTo(map);
  for (const l of plan.legs) {
    if (l.kind !== 'ride') continue;
    new ml.Marker({ element: mark('mk-stop', l.from.platform) }).setLngLat([l.from.lon, l.from.lat]).addTo(map);
    new ml.Marker({ element: mark('mk-stop mk-off') }).setLngLat([l.to.lon, l.to.lat]).addTo(map);
  }
  new ml.Marker({ element: mark('mk-end') }).setLngLat([last.to.lon, last.to.lat]).addTo(map);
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
