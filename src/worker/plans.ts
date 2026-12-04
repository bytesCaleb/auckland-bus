// Transitous (MOTIS) answers made small for the phone: routes within Auckland on AT's services, and places found by
// name. Anything outside AT's network is left out, since the live pages and reminders only know AT's trips.

import { inAuckland, type Leg, type Plan, type PlanStop } from '../client/plan';
import { headsign } from './departures';
import { serviceTime } from './time';

/** Transitous names AT's stops and trips with this prefix. */
const FEED = 'nz-auk-AT_';

interface MotisPlace {
  name?: string;
  stopId?: string;
  stopCode?: string;
  track?: string;
  scheduledTrack?: string;
  lat?: number;
  lon?: number;
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
}

interface MotisLeg {
  mode?: string;
  from?: MotisPlace;
  to?: MotisPlace;
  startTime?: string;
  endTime?: string;
  distance?: number;
  legGeometry?: { points?: string; precision?: number };
  headsign?: string;
  tripId?: string;
  routeShortName?: string;
  displayName?: string;
  routeColor?: string;
  routeType?: number;
  intermediateStops?: MotisPlace[];
}

interface MotisItinerary {
  startTime?: string;
  endTime?: string;
  transfers?: number;
  legs?: MotisLeg[];
}

function ms(iso: string | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function atId(id: string | undefined): string {
  return id && id.startsWith(FEED) ? id.slice(FEED.length) : '';
}

function stop(p: MotisPlace | undefined, when: 'arr' | 'dep'): PlanStop | null {
  if (!p || typeof p.lat !== 'number' || typeof p.lon !== 'number') return null;
  const name = p.name === 'START' || p.name === 'END' ? '' : (p.name ?? '');
  const at = when === 'arr' ? ms(p.arrival ?? p.scheduledArrival) : ms(p.departure ?? p.scheduledDeparture);
  return { name, id: atId(p.stopId), code: p.stopCode ?? '', platform: p.track ?? p.scheduledTrack ?? '', lat: p.lat, lon: p.lon, at };
}

function typeOf(l: MotisLeg): number {
  if (typeof l.routeType === 'number') return l.routeType;
  const mode = l.mode ?? '';
  return mode === 'FERRY' ? 4 : /RAIL|SUBURBAN|METRO|SUBWAY/.test(mode) ? 2 : 3;
}

function colorOf(raw: string | undefined): string | null {
  const c = (raw ?? '').toUpperCase();
  return /^[0-9A-F]{6}$/.test(c) && c !== '000000' && c !== 'FFFFFF' ? c : null;
}

/** MOTIS names a trip by its service day and the time it leaves its first stop: 20261203_18:40_nz-auk-AT_... */
function tripStart(tripId: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{1,2}:\d{2})_/.exec(tripId);
  return m ? serviceTime(m[1] + '-' + m[2] + '-' + m[3], m[4] + ':00') : null;
}

function leg(l: MotisLeg): Leg | null | 'skip' {
  const from = stop(l.from, 'dep');
  const to = stop(l.to, 'arr');
  if (!from || !to) return null;
  const dep = ms(l.startTime) || from.at;
  const arr = ms(l.endTime) || to.at;
  const line = l.legGeometry?.points ?? '';
  const prec = l.legGeometry?.precision ?? 6;
  if (l.mode === 'WALK') {
    const metres = Math.round(l.distance ?? 0);
    // Changing at the same stop: nothing to walk.
    if (metres < 5 && arr - dep < 60_000) return 'skip';
    return { kind: 'walk', from: { ...from, at: dep }, to: { ...to, at: arr }, dep, arr, metres, line, prec };
  }
  const tripId = l.tripId ?? '';
  const at = tripId.indexOf(FEED);
  const trip = at >= 0 ? tripId.slice(at + FEED.length) : '';
  // Not one of AT's trips (Te Huia, an intercity coach): the live pages could not follow it.
  if (!/^[\w.-]{1,80}$/.test(trip) || !from.id || !to.id) return null;
  const stops = (l.intermediateStops ?? []).map((s) => stop(s, 'arr')).filter((s): s is PlanStop => s !== null);
  const start = tripStart(tripId);
  return {
    kind: 'ride',
    type: typeOf(l),
    route: l.routeShortName || l.displayName || '',
    color: colorOf(l.routeColor),
    dest: headsign(l.headsign ?? '', ''),
    trip,
    // Leaving the stop at the time the trip starts: this is where the route begins.
    first: start !== null && start === ms(l.from?.scheduledDeparture ?? l.from?.departure),
    from: { ...from, at: from.at || dep },
    to: { ...to, at: to.at || arr },
    dep,
    arr,
    stops,
    line,
    prec,
  };
}

/** Routes on AT's network, at most eight; null when the answer is not what Transitous sends. */
export function parsePlans(body: unknown): Plan[] | null {
  const list = (body as { itineraries?: unknown } | null)?.itineraries;
  if (!Array.isArray(list)) return null;
  const out: Plan[] = [];
  for (const it of list as MotisItinerary[]) {
    if (!Array.isArray(it.legs) || !it.legs.length) continue;
    const legs: Leg[] = [];
    let ok = true;
    for (const raw of it.legs) {
      const l = leg(raw);
      if (l === 'skip') continue;
      if (!l) {
        ok = false;
        break;
      }
      legs.push(l);
    }
    if (!ok || !legs.some((l) => l.kind === 'ride')) continue;
    const walk = legs.reduce((n, l) => n + (l.kind === 'walk' ? l.metres : 0), 0);
    out.push({ dep: ms(it.startTime) || legs[0].dep, arr: ms(it.endTime) || legs[legs.length - 1].arr, transfers: it.transfers ?? 0, walk, legs });
    if (out.length === 8) break;
  }
  return out;
}

/** Walking all the way, when Transitous offers it: how far and how long. */
export function parseWalk(body: unknown): { metres: number; secs: number } | null {
  const direct = (body as { direct?: unknown } | null)?.direct;
  if (!Array.isArray(direct)) return null;
  for (const d of direct as Array<{ duration?: number; legs?: MotisLeg[] }>) {
    const l = d.legs?.length === 1 ? d.legs[0] : null;
    if (l?.mode === 'WALK' && typeof d.duration === 'number') return { metres: Math.round(l.distance ?? 0), secs: d.duration };
  }
  return null;
}

export interface Found {
  name: string;
  sub: string;
  lat: number;
  lon: number;
  kind: 'address' | 'place';
  /** What sort of place it is, as MOTIS names it (shop_other_16, hospital_16 and so on); empty for addresses. */
  what: string;
}

interface MotisMatch {
  type?: string;
  name?: string;
  category?: string;
  lat?: number;
  lon?: number;
  areas?: Array<{ name?: string; adminLevel?: number; default?: boolean }>;
}

/** Addresses and places in the Auckland region, the same one once. Stops are left to the page's own search. */
export function parsePlaces(body: unknown): Found[] {
  if (!Array.isArray(body)) return [];
  const out: Found[] = [];
  const seen = new Set<string>();
  for (const m of body as MotisMatch[]) {
    if ((m.type !== 'ADDRESS' && m.type !== 'PLACE') || !m.name || typeof m.lat !== 'number' || typeof m.lon !== 'number') continue;
    if (!inAuckland(m.lat, m.lon)) continue;
    // One place can come back under several names (simplified and traditional Chinese, English); the first is kept.
    const at = m.lat.toFixed(5) + ',' + m.lon.toFixed(5);
    const key = m.name + '|' + m.lat.toFixed(3) + '|' + m.lon.toFixed(3);
    if (seen.has(key) || seen.has(at)) continue;
    seen.add(key);
    seen.add(at);
    // The most local area named: a suburb or local board rather than "Auckland".
    const area = (m.areas ?? [])
      .filter((a) => a.name && (a.adminLevel ?? 0) >= 7 && a.name !== 'Auckland')
      .sort((a, b) => (b.adminLevel ?? 0) - (a.adminLevel ?? 0))[0];
    out.push({ name: m.name, sub: area?.name ?? '', lat: m.lat, lon: m.lon, kind: m.type === 'ADDRESS' ? 'address' : 'place', what: m.category ?? '' });
    if (out.length === 8) break;
  }
  return out;
}
