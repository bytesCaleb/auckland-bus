// One trip on the phone: where the vehicle is between AT's reports, when it reaches each stop, which stops the line
// shows, and which reminders are due. No DOM here, so the offline checks run it.

export interface TripStop {
  id: string;
  seq: number;
  at: number;
  pickup: number;
  dropoff: number;
}

export interface Live {
  seq: number;
  kind: 'arr' | 'dep';
  time: number | null;
  delay: number | null;
  ts: number | null;
}

export interface TripData {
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
  /** False when AT's live feed did not answer, so a missing report says nothing about the vehicle. */
  feed?: boolean;
  /** True while the site leaves AT alone after AT turned its calls away: the times are the timetable's. */
  paused?: boolean;
  /** Kept on the phone: the delay last reported, which shifts the timetable while no report comes in. */
  hint?: number;
}

export interface Progress {
  /** Index of the last stop the vehicle has reached (0 while it waits at the first). */
  reached: number;
  /** Where it is as a fractional index: reached plus the share of the way to the next stop. */
  at: number;
  /** Against the timetable, ms; carried forward to the stops ahead. */
  delay: number;
  /** From AT's live report rather than the timetable. */
  live: boolean;
  /** Has left the first stop. */
  started: boolean;
  /** Has reached the last stop. */
  done: boolean;
}

const MINUTE = 60_000;
/** A vehicle is drawn no further than this share of the way to the next stop until AT reports it there. */
const HOLD = 0.85;
/** Reports this close to now count as having happened. */
const SOON = 15_000;

function share(from: number, to: number, now: number): number {
  if (to <= from) return 0;
  return Math.min(HOLD, Math.max(0, (now - from) / (to - from)));
}

export function progress(t: TripData, now: number): Progress {
  const last = t.stops.length - 1;
  const live = t.live;
  const i = live && !t.cancelled ? t.stops.findIndex((s) => s.seq === live.seq) : -1;
  if (live && i >= 0) {
    const sched = t.stops[i].at;
    const delay = live.delay ?? (live.time !== null ? live.time - sched : 0);
    const time = live.time ?? sched + delay;
    // Still to come, or a prediction (a report made well before its own time): the vehicle has not been seen there.
    const ahead = time > now + SOON || (live.ts !== null && live.ts < time - SOON);
    if (live.kind === 'arr' && ahead) {
      if (i === 0) return { reached: 0, at: 0, delay, live: true, started: false, done: false };
      const from = Math.min(t.stops[i - 1].at + delay, time);
      return { reached: i - 1, at: i - 1 + share(from, time, now), delay, live: true, started: true, done: false };
    }
    if (live.kind === 'dep' && ahead) return { reached: i, at: i, delay, live: true, started: i > 0, done: i === last };
    if (i === last) return { reached: i, at: i, delay, live: true, started: true, done: true };
    if (live.kind === 'arr' && now - time < MINUTE) return { reached: i, at: i, delay, live: true, started: true, done: false };
    // Left stop i (an arrival a minute old has surely left since).
    const left = live.kind === 'arr' ? time + 30_000 : time;
    const next = Math.max(t.stops[i + 1].at + delay, left + 30_000);
    return { reached: i, at: i + share(left, next, now), delay, live: true, started: true, done: false };
  }
  // No live position: the timetable, shifted by the delay last reported.
  const delay = t.hint ?? 0;
  const at = (k: number) => t.stops[k].at + delay;
  if (t.cancelled || !t.stops.length || now < at(0)) return { reached: 0, at: 0, delay, live: false, started: false, done: false };
  let r = 0;
  while (r < last && at(r + 1) <= now) r++;
  if (r === last) return { reached: last, at: last, delay, live: false, started: true, done: true };
  return { reached: r, at: r + share(at(r), at(r + 1), now), delay, live: false, started: true, done: false };
}

/**
 * When the vehicle reaches stop i: the timetable plus the delay. A vehicle that has not reached the next stop by
 * its time is at least that late, so the stops after it move on with the clock instead of all reading "now".
 */
export function eta(t: TripData, p: Progress, i: number, now: number): number {
  if (i <= p.reached) return t.stops[i].at + p.delay;
  const next = Math.min(p.reached + 1, t.stops.length - 1);
  return t.stops[i].at + Math.max(p.delay, now - t.stops[next].at);
}

/** Which stops the line shows: a few before the vehicle or the stop that matters, and a few after it. */
export function span(count: number, bus: number, focus: number, before: number, after: number, floor = 0): { from: number; to: number } {
  const b = Math.floor(bus);
  const from = Math.max(Math.min(b - 1, focus - 2), focus - before, floor, 0);
  let to = Math.min(count - 1, Math.max(focus, b + 1) + after);
  if (to - from > before + after + 4) to = from + before + after + 4;
  return { from, to };
}

/** A row of the line on a trip page: one stop, or the stops from a to b folded into one row. */
export type Row = { i: number } | { a: number; b: number };

/**
 * The rows of the line on a trip page. The line page lists a few stops before the one to get on and a few after. A
 * ride lists the same until the vehicle gets there, with the stops on to the one to get off folded; then, while more
 * than six stops are left, the stop just passed, the next three and the last two; closer, the stops around the one to
 * get off. The stops left out at either end fold into a row each. A new key means the rows should be drawn again.
 */
export function stripRows(count: number, p: Progress, board: number, dest: number): { key: string; focus: number; rows: Row[] } {
  const rows: Row[] = [];
  let lo = count;
  let hi = -1;
  const stops = (from: number, to: number) => {
    for (let i = from; i <= to; i++) rows.push({ i });
    lo = Math.min(lo, from);
    hi = Math.max(hi, to);
  };
  let key: string;
  if (dest < 0) {
    const r = span(count, p.at, board, 7, 3);
    stops(r.from, r.to);
    key = 'line';
  } else if (!p.started || p.reached < board) {
    const r = span(count, p.at, board, 3, 2);
    const to = Math.min(r.to, dest);
    stops(r.from, to);
    if (dest - to > 3) {
      rows.push({ a: to + 1, b: dest - 2 });
      stops(dest - 1, dest);
    } else if (to < dest) stops(to + 1, dest);
    key = 'wait';
  } else if (dest - p.reached > 6) {
    stops(p.reached, p.reached + 3);
    rows.push({ a: p.reached + 4, b: dest - 2 });
    stops(dest - 1, dest);
    key = 'ride ' + p.reached;
  } else {
    const r = span(count, p.at, dest, 6, 2, board);
    stops(r.from, r.to);
    key = 'dest';
  }
  if (lo > 0) rows.unshift({ a: 0, b: lo - 1 });
  if (hi < count - 1) rows.push({ a: hi + 1, b: count - 1 });
  return { key, focus: dest < 0 ? board : dest, rows };
}

/** Minutes since AT last reported the vehicle, once it is on its way and that was over 3 minutes ago; else 0. */
export function staleness(t: TripData, p: Progress, now: number): number {
  const ts = t.live?.ts ?? null;
  if (!p.live || !p.started || p.done || ts === null || now - ts <= 3 * MINUTE) return 0;
  return Math.round((now - ts) / MINUTE);
}

export type AlertKey = 'depart-soon' | 'arrive-lead' | 'arrive-next' | 'arrive-here' | 'getoff-lead' | 'getoff-next' | 'getoff-here';

/** A later reminder makes the earlier ones of its kind pointless. */
export const IMPLIED: Record<AlertKey, AlertKey[]> = {
  'depart-soon': [],
  'arrive-lead': [],
  'arrive-next': ['arrive-lead'],
  'arrive-here': ['arrive-lead', 'arrive-next'],
  'getoff-lead': [],
  'getoff-next': ['getoff-lead'],
  'getoff-here': ['getoff-lead', 'getoff-next'],
};

export interface WatchState {
  /** Index of the stop where the person gets on. */
  board: number;
  /** Index of the stop where they get off, when they asked to be told. */
  dest: number | null;
  arrive: boolean;
  getoff: boolean;
  fired: string[];
}

export interface Leads {
  arrive: number;
  getoff: number;
}

/** Reminders due now, earliest first, leaving out the ones already given. */
export function due(w: WatchState, t: TripData, p: Progress, now: number, leads: Leads): AlertKey[] {
  const out: AlertKey[] = [];
  const add = (k: AlertKey) => {
    if (!w.fired.includes(k)) out.push(k);
  };
  if (t.cancelled) return out;
  if (w.arrive) {
    if (w.board === 0) {
      // Not "leaving soon" once the time it was due to leave is a minute gone: by then it has most likely left.
      const left = eta(t, p, 0, now) - now;
      if (!p.started && left <= 2 * MINUTE && left > -MINUTE) add('depart-soon');
    } else if (p.started) {
      const away = w.board - p.reached;
      if (away > 1 && away <= leads.arrive) add('arrive-lead');
      else if (away === 1) add('arrive-next');
      // Only a live report can say the vehicle is at the stop; the timetable only guesses.
      else if (away === 0 && p.live && p.at === p.reached && !w.fired.includes('arrive-next')) add('arrive-here');
    }
  }
  if (w.getoff && w.dest !== null && p.started && p.reached >= w.board) {
    const left = w.dest - p.reached;
    if (left > 1 && left <= leads.getoff) add('getoff-lead');
    else if (left === 1) add('getoff-next');
    else if (left <= 0 && p.live && !w.fired.includes('getoff-next')) add('getoff-here');
  }
  return out;
}

/**
 * Nothing left to remind about: the vehicle has gone past the stop to get on and reached the one to get off at.
 * Without a live position that is only a guess, so a reminder then stays on until well after the trip should end.
 */
export function finished(w: WatchState, t: TripData, p: Progress, now: number): boolean {
  if (t.cancelled) return true;
  if (!p.live) return now > t.stops[t.stops.length - 1].at + p.delay + 30 * MINUTE;
  const waiting = w.arrive && !(p.started && p.at > w.board);
  const riding = w.getoff && w.dest !== null && p.reached < w.dest;
  return !waiting && !riding;
}
