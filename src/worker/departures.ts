// A stop's timetable (GTFS v3 stoptrips) merged with live trip updates into the departures people see.

import { local, serviceTime } from './time';

export interface StopTrip {
  trip: string;
  route: string;
  stop: string;
  seq: number;
  date: string;
  time: string;
  pickup: number;
  headsign: string;
  tripHeadsign: string;
}

export interface RouteInfo {
  short: string;
  type: number;
  color: string | null;
}

interface StopEvent {
  time?: number;
  delay?: number;
}

export interface StopTimeUpdate {
  stop_sequence?: number;
  stop_id?: string;
  arrival?: StopEvent;
  departure?: StopEvent;
}

export interface TripUpdate {
  trip?: { trip_id?: string; schedule_relationship?: number | string; start_date?: string };
  stop_time_update?: StopTimeUpdate | StopTimeUpdate[];
  delay?: number;
  timestamp?: number;
}

export interface Departure {
  route: string;
  type: number;
  color: string | null;
  dest: string;
  via: string | null;
  stop: string;
  trip: string;
  seq: number;
  first: boolean;
  at: number;
  sched: number;
  live: boolean;
  cancelled: boolean;
  /** The last trip of its line from this stop today (末班车); only said in the evening, see toEndOfDay. */
  last?: boolean;
}

export type Candidate = StopTrip & { sched: number };

const MINUTE = 60_000;

type Attributes = Record<string, unknown>;

function rows(body: unknown): Attributes[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.map((item) => (item as { attributes?: Attributes } | null)?.attributes).filter((a): a is Attributes => !!a);
}

export function parseStopTrips(body: unknown): StopTrip[] {
  const out: StopTrip[] = [];
  for (const a of rows(body)) {
    if (typeof a.trip_id !== 'string' || typeof a.departure_time !== 'string' || typeof a.service_date !== 'string') continue;
    out.push({
      trip: a.trip_id,
      route: String(a.route_id ?? ''),
      stop: String(a.stop_id ?? ''),
      seq: Number(a.stop_sequence ?? 0),
      date: a.service_date,
      time: a.departure_time,
      pickup: Number(a.pickup_type ?? 0),
      headsign: String(a.stop_headsign ?? ''),
      tripHeadsign: String(a.trip_headsign ?? ''),
    });
  }
  return out;
}

export function parseRoutes(body: unknown): Map<string, RouteInfo> {
  const map = new Map<string, RouteInfo>();
  for (const a of rows(body)) {
    if (typeof a.route_id !== 'string') continue;
    const raw = typeof a.route_color === 'string' ? a.route_color.toUpperCase() : '';
    const color = /^[0-9A-F]{6}$/.test(raw) && raw !== '000000' && raw !== 'FFFFFF' ? raw : null;
    const short = typeof a.route_short_name === 'string' && a.route_short_name ? a.route_short_name : a.route_id.split('-')[0];
    map.set(a.route_id, { short, type: Number(a.route_type ?? 3), color });
  }
  return map;
}

export function parseTripUpdates(body: unknown): Map<string, TripUpdate> {
  const map = new Map<string, TripUpdate>();
  const entity = (body as { response?: { entity?: unknown } } | null)?.response?.entity;
  if (!Array.isArray(entity)) return map;
  for (const e of entity) {
    const tu = (e as { trip_update?: TripUpdate } | null)?.trip_update;
    const id = tu?.trip?.trip_id;
    if (tu && typeof id === 'string') map.set(id, tu);
  }
  return map;
}

/** Trips that pick people up here, from 40 minutes ago (late ones still coming) to 150 minutes ahead. */
export function candidates(list: StopTrip[], now: number): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const r of list) {
    if (r.pickup === 1) continue;
    const key = r.trip + '|' + r.stop + '|' + r.seq;
    if (seen.has(key)) continue;
    seen.add(key);
    const sched = serviceTime(r.date, r.time);
    if (sched < now - 40 * MINUTE || sched > now + 150 * MINUTE) continue;
    out.push({ ...r, sched });
  }
  return out.sort((a, b) => a.sched - b.sched);
}

const KEEP_CAPS = new Set(['AUT', 'CBD', 'MIT', 'NZ']);

/** Bus headsigns come in capitals ("MISSION HTS"); show them the way signs and maps write them. */
export function tidy(text: string): string {
  const s = text.trim();
  if (s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s;
  return s.toLowerCase().replace(/[a-z][a-z']*/g, (w) => (KEEP_CAPS.has(w.toUpperCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)));
}

/** Where a trip is going as its sign says: the stop's headsign, or the "To ..." part of the trip's. */
export function headsign(stopHeadsign: string, tripHeadsign: string): string {
  if (stopHeadsign.trim()) return tidy(stopHeadsign);
  const m = /\bTo\s+(.+?)(?:\s+Via\b.*)?$/i.exec(tripHeadsign);
  return tidy(m ? m[1] : tripHeadsign);
}

export function viaOf(tripHeadsign: string): string | null {
  const m = /\bVia\s+(.+)$/i.exec(tripHeadsign);
  return m ? m[1].trim() : null;
}

export function merge(cands: Candidate[], updates: Map<string, TripUpdate>, routes: Map<string, RouteInfo>, now: number): Departure[] {
  const out: Departure[] = [];
  for (const c of cands) {
    let at = c.sched;
    let live = false;
    let cancelled = false;
    const tu = updates.get(c.trip);
    if (tu && (!tu.timestamp || now - tu.timestamp * 1000 < 20 * MINUTE)) {
      const rel = tu.trip?.schedule_relationship;
      cancelled = rel === 3 || rel === 'CANCELED';
      const raw = tu.stop_time_update ? (Array.isArray(tu.stop_time_update) ? tu.stop_time_update : [tu.stop_time_update]) : [];
      const list = raw.filter((u): u is StopTimeUpdate & { stop_sequence: number } => typeof u.stop_sequence === 'number');
      const here = list.find((u) => u.stop_sequence === c.seq);
      const before = list.filter((u) => u.stop_sequence < c.seq).sort((a, b) => b.stop_sequence - a.stop_sequence)[0];
      if (cancelled) {
        live = true;
      } else if (here) {
        const ev = here.departure ?? here.arrival;
        if (typeof ev?.time === 'number') at = ev.time * 1000;
        else if (typeof ev?.delay === 'number') at = c.sched + ev.delay * 1000;
        live = true;
        if (at < now - 30_000) continue; // been and gone
      } else if (!before && list.length > 0) {
        continue; // its latest stop is further along than this one
      } else {
        const ev = before?.departure ?? before?.arrival;
        const delay = typeof ev?.delay === 'number' ? ev.delay : typeof tu.delay === 'number' ? tu.delay : null;
        if (delay !== null) {
          at = c.sched + delay * 1000;
          live = true;
          if (at < now - 5 * MINUTE) continue; // a prediction long past: gone, or its updates stopped
          if (at < now) at = now; // still on its way: due now
        }
      }
    }
    if (cancelled ? c.sched < now - MINUTE : !live && c.sched < now - MINUTE) continue;
    if (at > now + 120 * MINUTE) continue;
    const route = routes.get(c.route);
    const type = route?.type ?? 3;
    out.push({
      route: route?.short ?? c.route.split('-')[0],
      type,
      color: route?.color ?? null,
      dest: headsign(c.headsign, c.tripHeadsign),
      via: type === 2 ? null : viaOf(c.tripHeadsign),
      stop: c.stop,
      trip: c.trip,
      seq: c.seq,
      first: c.seq === 1,
      at,
      sched: c.sched,
      live,
      cancelled,
    });
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 30);
}

/**
 * From six in the evening until four in the morning a stop's trips are asked for up to 28:00, the end of the service
 * day, so the last trip of each line is known.
 */
export function toEndOfDay(now: number): boolean {
  const h = local(now).h;
  return h >= 18 || h < 4;
}

/** A line as the page groups departures: the route's number and where it goes, without its "via". */
function lineKey(route: string, dest: string): string {
  const m = /^(.+?)\s+via\s+.+$/i.exec(dest.trim());
  return route + '|' + (m ? m[1] : dest);
}

/**
 * The trips that are the last of their line from this stop (末班车), out of a stop's trips that run to the end of the
 * service day. A trip AT reports cancelled is not the last one; nor is one that only lets people off.
 */
export function lastOfLines(trips: StopTrip[], updates: Map<string, TripUpdate>, routes: Map<string, RouteInfo>): Set<string> {
  const latest = new Map<string, { trip: string; at: number }>();
  for (const r of trips) {
    if (r.pickup === 1) continue;
    const rel = updates.get(r.trip)?.trip?.schedule_relationship;
    if (rel === 3 || rel === 'CANCELED') continue;
    const key = lineKey(routes.get(r.route)?.short ?? r.route.split('-')[0], headsign(r.headsign, r.tripHeadsign));
    const at = serviceTime(r.date, r.time);
    const seen = latest.get(key);
    if (!seen || at > seen.at) latest.set(key, { trip: r.trip, at });
  }
  return new Set([...latest.values()].map((x) => x.trip));
}
