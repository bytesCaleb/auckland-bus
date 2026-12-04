// Routes from one place to another, as the worker hands them over from Transitous, and what the route pages work out
// from them. No DOM here, so the offline checks run it, and the worker shares the types.

/** Where a route starts or ends, or a stop along it. id, code and platform are AT's, empty when it is not a stop. */
export interface PlanStop {
  name: string;
  id: string;
  code: string;
  platform: string;
  lat: number;
  lon: number;
  /** When the route is there, ms. */
  at: number;
}

export interface WalkLeg {
  kind: 'walk';
  from: PlanStop;
  to: PlanStop;
  dep: number;
  arr: number;
  metres: number;
  /** The path as an encoded polyline at prec decimal places; empty when there is none. */
  line: string;
  prec: number;
}

export interface RideLeg {
  kind: 'ride';
  /** GTFS route type: 2 train, 4 ferry, anything else a bus. */
  type: number;
  route: string;
  color: string | null;
  dest: string;
  /** AT's trip id, for the live line page and the reminders. */
  trip: string;
  /** Gets on where the trip starts, so the vehicle leaves there (发车) rather than arrives; unknown for routes kept from before. */
  first?: boolean;
  from: PlanStop;
  to: PlanStop;
  dep: number;
  arr: number;
  /** The stops in between. */
  stops: PlanStop[];
  line: string;
  prec: number;
}

export type Leg = WalkLeg | RideLeg;

export interface Plan {
  dep: number;
  arr: number;
  transfers: number;
  /** Metres walked in all. */
  walk: number;
  legs: Leg[];
}

/** The Auckland region, as far as AT's buses, trains and ferries go. */
export const AUCKLAND = { south: -37.45, north: -35.9, west: 174.15, east: 175.65 };

export function inAuckland(lat: number, lon: number): boolean {
  return lat >= AUCKLAND.south && lat <= AUCKLAND.north && lon >= AUCKLAND.west && lon <= AUCKLAND.east;
}

export function rides(p: Plan): RideLeg[] {
  return p.legs.filter((l): l is RideLeg => l.kind === 'ride');
}

/** Stops ridden past, counting the one you get off at. */
export function ridden(p: Plan): number {
  return rides(p).reduce((n, r) => n + r.stops.length + 1, 0);
}

export type Order = 'best' | 'transfers' | 'walk';

const MINUTE = 60_000;

/** 推荐's measure, in minutes: when the route arrives, six minutes more for each change, and one for every 250 metres walked. */
export function cost(p: Plan): number {
  return Math.round((p.arr + p.transfers * 6 * MINUTE + (p.walk / 250) * MINUTE) / MINUTE);
}

/**
 * The three tabs. 推荐: the lowest cost, so one bus beats two that arrive a few minutes sooner; then leaving last (less
 * waiting), fewer changes, less walking. The other two put their own measure first and fall back to the same order.
 */
export function ordered(plans: Plan[], order: Order): Plan[] {
  const best = (a: Plan, b: Plan) => cost(a) - cost(b) || b.dep - a.dep || a.transfers - b.transfers || a.walk - b.walk;
  const by =
    order === 'transfers'
      ? (a: Plan, b: Plan) => a.transfers - b.transfers || best(a, b)
      : order === 'walk'
        ? (a: Plan, b: Plan) => Math.round(a.walk / 50) - Math.round(b.walk / 50) || best(a, b)
        : best;
  return plans.slice().sort(by);
}

/** The rides of a route as a key: routes with the same key take the same lines between the same stops. */
function pattern(p: Plan): string {
  return rides(p)
    .map((r) => r.route + '@' + r.from.id + '>' + r.to.id)
    .join('|');
}

/**
 * Routes taking the same rides in the same order, as one choice each, in the order the routes came in; within a choice
 * the routes go by when they leave, so the first is the next one to catch.
 */
export function choices(plans: Plan[]): Plan[][] {
  const out: Plan[][] = [];
  const byKey = new Map<string, Plan[]>();
  for (const p of plans) {
    const key = pattern(p);
    const same = byKey.get(key);
    if (same) same.push(p);
    else {
      const list = [p];
      byKey.set(key, list);
      out.push(list);
    }
  }
  for (const list of out) list.sort((a, b) => a.dep - b.dep);
  return out;
}

/** Every tab would put the same choice first, so there is nothing to choose between. */
export function oneFirst(plans: Plan[]): boolean {
  const firsts = (['best', 'transfers', 'walk'] as Order[]).map((o) => ordered(plans, o)[0]);
  return firsts.every((p) => !p || !firsts[0] || pattern(p) === pattern(firsts[0]));
}

/** The same route: the same trips, got on and off at the same stops (its times may have been looked up again since). */
export function samePlan(a: Plan, b: Plan): boolean {
  const ra = rides(a);
  const rb = rides(b);
  return ra.length === rb.length && ra.every((r, i) => r.trip === rb[i].trip && r.from.id === rb[i].from.id && r.to.id === rb[i].to.id);
}

/** Decodes an encoded polyline into [lon, lat] pairs, the order maps take. */
export function decodeLine(text: string, prec: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const f = Math.pow(10, prec);
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number | null => {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      if (i >= text.length) return null;
      b = text.charCodeAt(i++) - 63;
      result |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && shift < 35);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < text.length) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) break;
    lat += dLat;
    lon += dLon;
    out.push([lon / f, lat / f]);
  }
  return out;
}

/** A leg's path for the map: its polyline, or straight lines through its stops when there is none. */
export function pathOf(l: Leg): Array<[number, number]> {
  const line = l.line ? decodeLine(l.line, l.prec) : [];
  if (line.length > 1) return line;
  const through = l.kind === 'ride' ? l.stops : [];
  return [l.from, ...through, l.to].map((s): [number, number] => [s.lon, s.lat]);
}

export interface Step {
  kind: 'walk' | 'wait' | 'ride' | 'done';
  /** Index into the plan's legs; for done, the number of legs. */
  leg: number;
}

/** A trip broken into what the person does: walk, wait at a stop, ride, and finally arrive. */
export function stepsOf(p: Plan): Step[] {
  const out: Step[] = [];
  p.legs.forEach((l, i) => {
    if (l.kind === 'walk') out.push({ kind: 'walk', leg: i });
    else out.push({ kind: 'wait', leg: i }, { kind: 'ride', leg: i });
  });
  out.push({ kind: 'done', leg: p.legs.length });
  return out;
}

/** Where a ride gets on and off within the trip's own stop list: the first match, and the first match after it. */
export function boardAndDest(stops: Array<{ id: string }>, from: string, to: string): [number, number] | null {
  const board = stops.findIndex((s) => s.id === from);
  if (board < 0) return null;
  const rel = stops.slice(board + 1).findIndex((s) => s.id === to);
  return rel < 0 ? null : [board, board + 1 + rel];
}

export function minutes(from: number, to: number): number {
  return Math.max(1, Math.round((to - from) / 60_000));
}
