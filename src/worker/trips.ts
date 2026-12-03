// One trip for the line and ride pages: its stops in order with timetable times, and the latest stop AT's live trip
// update reports for it. Where the vehicle is between two reports is worked out on the phone (src/client/trip.ts).

import { headsign, viaOf, type RouteInfo, type StopTimeUpdate, type TripUpdate } from './departures';
import { local, serviceTime, ymd } from './time';

const MINUTE = 60_000;

type Attributes = Record<string, unknown>;

/** GTFS v3 answers a list for most calls and a single object for /trips/{id}. */
function attributes(body: unknown): Attributes[] {
  const data = (body as { data?: unknown } | null)?.data;
  const list = Array.isArray(data) ? data : data ? [data] : [];
  return list.map((item) => (item as { attributes?: unknown } | null)?.attributes).filter((a): a is Attributes => !!a && typeof a === 'object');
}

export interface TripInfo {
  route: string;
  headsign: string;
}

export function parseTrip(body: unknown): TripInfo | null {
  const a = attributes(body)[0];
  if (!a || typeof a.route_id !== 'string') return null;
  return { route: a.route_id, headsign: String(a.trip_headsign ?? '') };
}

export interface StopTime {
  stop: string;
  seq: number;
  /** Seconds after the start of the service day, which run past 24 hours after midnight. */
  sec: number;
  pickup: number;
  dropoff: number;
  headsign: string;
}

function seconds(value: unknown, text: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const m = typeof text === 'string' ? /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(text) : null;
  return m ? (Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3]) : null;
}

/** The trip's stops in order. GTFS may leave a stop's time out; it is filled in between its neighbours. */
export function parseStopTimes(body: unknown): StopTime[] {
  const rows: Array<Omit<StopTime, 'sec'> & { sec: number | null }> = [];
  for (const a of attributes(body)) {
    if (typeof a.stop_id !== 'string') continue;
    rows.push({
      stop: a.stop_id,
      seq: Number(a.stop_sequence ?? 0),
      sec: seconds(a.arrival_time_seconds, a.arrival_time) ?? seconds(a.departure_time_seconds, a.departure_time),
      pickup: Number(a.pickup_type ?? 0),
      dropoff: Number(a.drop_off_type ?? 0),
      headsign: String(a.stop_headsign ?? ''),
    });
  }
  rows.sort((x, y) => x.seq - y.seq);
  const known = rows.map((r, i) => (r.sec === null ? -1 : i)).filter((i) => i >= 0);
  if (!known.length) return [];
  return rows.map((r, i) => {
    if (r.sec !== null) return { ...r, sec: r.sec };
    const before = known.filter((k) => k < i).pop();
    const after = known.find((k) => k > i);
    let sec: number;
    if (before === undefined) sec = rows[after as number].sec as number;
    else if (after === undefined) sec = rows[before].sec as number;
    else {
      const a = rows[before].sec as number;
      const b = rows[after].sec as number;
      sec = Math.round(a + ((b - a) * (i - before)) / (after - before));
    }
    return { ...r, sec };
  });
}

/** The service date the trip runs on: AT's live update says; otherwise today, or yesterday's for a trip past midnight. */
export function serviceDate(times: StopTime[], tu: TripUpdate | null, now: number): string {
  const sd = tu?.trip?.start_date;
  if (typeof sd === 'string' && /^\d{8}$/.test(sd)) return sd.slice(0, 4) + '-' + sd.slice(4, 6) + '-' + sd.slice(6);
  const yesterday = ymd(local(now - 86_400_000));
  const end = times[times.length - 1];
  if (end && serviceTime(yesterday, '00:00:00') + end.sec * 1000 > now - 60 * MINUTE) return yesterday;
  return ymd(local(now));
}

export interface TripStop {
  id: string;
  seq: number;
  /** Timetable arrival, ms. */
  at: number;
  pickup: number;
  dropoff: number;
}

export interface Live {
  seq: number;
  /** AT reports one event: the vehicle arriving at or leaving the stop with this sequence. */
  kind: 'arr' | 'dep';
  time: number | null;
  /** Against the timetable, ms; positive is late. */
  delay: number | null;
  ts: number | null;
}

export interface TripView {
  now: number;
  trip: string;
  route: string;
  type: number;
  color: string | null;
  dest: string;
  via: string | null;
  date: string;
  stops: TripStop[];
  live: Live | null;
  cancelled: boolean;
  /** False when AT's live feed did not answer: no report then says nothing about the vehicle. */
  feed: boolean;
}

/**
 * The latest stop AT has a report for, however old: a ferry can be twenty minutes between two stops, so the phone
 * judges the age from the report's own time.
 */
export function liveOf(tu: TripUpdate | null, now: number): { live: Live | null; cancelled: boolean } {
  if (!tu) return { live: null, cancelled: false };
  const rel = tu.trip?.schedule_relationship;
  if (rel === 3 || rel === 'CANCELED') return { live: null, cancelled: true };
  const raw = tu.stop_time_update ? (Array.isArray(tu.stop_time_update) ? tu.stop_time_update : [tu.stop_time_update]) : [];
  const latest = raw
    .filter((u): u is StopTimeUpdate & { stop_sequence: number } => typeof u.stop_sequence === 'number')
    .sort((a, b) => b.stop_sequence - a.stop_sequence)[0];
  if (!latest) return { live: null, cancelled: false };
  const ev = latest.departure ?? latest.arrival;
  const delay = typeof ev?.delay === 'number' ? ev.delay : typeof tu.delay === 'number' ? tu.delay : null;
  return {
    live: {
      seq: latest.stop_sequence,
      kind: latest.departure ? 'dep' : 'arr',
      time: typeof ev?.time === 'number' ? ev.time * 1000 : null,
      delay: delay === null ? null : delay * 1000,
      ts: typeof tu.timestamp === 'number' ? tu.timestamp * 1000 : null,
    },
    cancelled: false,
  };
}

export function tripView(id: string, info: TripInfo, times: StopTime[], tu: TripUpdate | null, routes: Map<string, RouteInfo>, now: number, feed = true): TripView {
  const date = serviceDate(times, tu, now);
  const base = serviceTime(date, '00:00:00');
  const route = routes.get(info.route);
  const type = route?.type ?? 3;
  const { live, cancelled } = liveOf(tu, now);
  return {
    now,
    trip: id,
    route: route?.short ?? info.route.split('-')[0],
    type,
    color: route?.color ?? null,
    dest: headsign(times[0]?.headsign ?? '', info.headsign),
    via: type === 2 ? null : viaOf(info.headsign),
    date,
    stops: times.map((t) => ({ id: t.stop, seq: t.seq, at: base + t.sec * 1000, pickup: t.pickup, dropoff: t.dropoff })),
    live,
    cancelled,
    feed,
  };
}
