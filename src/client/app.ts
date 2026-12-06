import placesData from './places.json';
import { canMap, drawPlan, type PlanMap } from './map';
import { boardAndDest, choices, inAuckland, minutes, oneFirst, ordered, ridden, rides, samePlan, stepsOf, type Order, type Plan, type PlanStop, type RideLeg, type Step } from './plan';
import { POPULAR, build, metres, nearby, pack, placeStops, search, type Packed, type Place, type Stop } from './stops';
import { IMPLIED, due, eta, finished, progress, staleness, stripRows, type AlertKey, type Progress, type Row, type TripData, type WatchState } from './trip';
import { sky } from './weather';
import { byLine, following, gist, heading, lineTags, noticeKind, sign, tidyTitle, type Line } from './board';
import { MAX_FAVS, favLine, parseFavs, toggleFav, type Fav } from './favs';
import { langChoice, list, locale, lookChoice, saveLang, saveLook, showChinese, t as tr, tx, type LangChoice, type Look } from './i18n';

interface Departure {
  route: string;
  type: number;
  color: string | null;
  dest: string;
  via: string | null;
  stop: string;
  trip?: string;
  seq?: number;
  first: boolean;
  at: number;
  sched: number;
  live: boolean;
  cancelled: boolean;
  /** The last one of its line from this stop today (末班车). */
  last?: boolean;
}

interface Notice {
  id: string;
  effect: string;
  cause: string;
  until: number | null;
  en: { title: string; text: string };
  zh: { title: string; text: string } | null;
  /** For the notices of the whole region: when it starts, how many with the same title, and the lines it names. */
  from?: number | null;
  count?: number;
  lines?: Array<{ route: string; type: number; color: string | null }>;
}

interface Payload {
  now: number;
  id: string;
  departures: Departure[];
  notices: Notice[];
  paused?: boolean;
}

type View =
  | { v: 'home' }
  | { v: 'stop'; code: string }
  | { v: 'place'; zh: string }
  | { v: 'trip'; trip: string; seq: number; dest: number | null }
  | { v: 'notices' }
  | { v: 'me' }
  | { v: 'route' }
  | { v: 'pick'; field: 'from' | 'to' | 'save'; label: string }
  | { v: 'plans'; from: string; to: string }
  | { v: 'plan'; from: string; to: string; k: number }
  | { v: 'journey' };

type TripView = Extract<View, { v: 'trip' }>;
type PickView = Extract<View, { v: 'pick' }>;
type PlansView = Extract<View, { v: 'plans' | 'plan' }>;
type PlanState = '' | 'loading' | 'busy' | 'fail' | 'offline' | 'outside' | 'nogps';

interface Settings {
  arrive: number;
  getoff: number;
  sound: boolean;
  vibrate: boolean;
  big: boolean;
}

/** A reminder the person turned on, kept across reloads. board and dest are stop sequences of the trip. */
interface Watch {
  trip: string;
  board: number;
  dest: number | null;
  arrive: boolean;
  getoff: boolean;
  fired: string[];
  since: number;
  route: string;
  type: number;
  color: string | null;
}

/** Departures at one stop, shared by the home cards, the stop page and the line page. */
interface Board {
  code: string;
  data: Payload | null;
  skew: number;
  fetched: number;
  tried: number;
  loading: boolean;
  failed: boolean;
  missing: boolean;
}

interface TripEntry {
  data: TripData;
  skew: number;
  fetched: number;
}

interface Strip {
  /** What the rows were chosen for (see stripRows); another key draws them again. */
  key: string;
  focus: number;
  last: number;
  rows: Row[];
  items: HTMLElement[];
  bus: HTMLElement;
  rail: HTMLElement;
  run: HTMLElement;
}

interface Track {
  key: string;
  board: number;
  dest: number;
  box: HTMLElement;
  mover: HTMLElement;
  done: HTMLElement;
  ticks: HTMLElement[];
}

interface TripPage {
  trip: string;
  seq: number;
  dest: number | null;
  strip: Strip | null;
  track: Track | null;
  board: Board | null;
  message: string;
}

interface Weather {
  key: string;
  at: number;
  temp: number;
  code: number;
  day: boolean;
}

interface Sentinel {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

/** A place picked for a route: a stop, a named place, an address. */
interface Spot {
  name: string;
  sub: string;
  lat: number;
  lon: number;
}

/** One end of a route: where the phone is, or a place. */
type End = 'here' | Spot;

/** A place kept under a name of the person's own: 家, 公司 and so on. */
interface Saved extends Spot {
  label: string;
}

interface PlanSet {
  /** The two ends as in the address, which is how a details page finds its route again. */
  ends: string;
  from: [number, number];
  to: [number, number];
  at: number;
  plans: Plan[];
  walk: { metres: number; secs: number } | null;
}

/** A route being followed step by step, kept across reloads. */
interface Journey {
  plan: Plan;
  from: string;
  to: string;
  step: number;
  since: number;
  /** The ride whose reminders the journey last turned on (trip, stop to get on, stop to get off). */
  armed?: string;
  /** When the last step was reached. */
  doneAt?: number;
}

const places = placesData as Place[];
const APP = tr('奥克兰公交到站');
const STOPS_KEY = 'akl-bus-stops-v1';
const GEO_KEY = 'akl-bus-geo';
const LAST_KEY = 'akl-bus-last';
const RECENT_KEY = 'akl-bus-recent';
const SETTINGS_KEY = 'akl-bus-settings';
const WATCH_KEY = 'akl-bus-watch';
const WEATHER_KEY = 'akl-bus-weather';
const SAVED_KEY = 'akl-bus-saved';
const DESTS_KEY = 'akl-bus-dests';
const FORM_KEY = 'akl-bus-form';
const PLANS_KEY = 'akl-bus-plans';
const JOURNEY_KEY = 'akl-bus-journey';
const FAVS_KEY = 'akl-bus-favs';
const SOURCE = 'https://github.com/bytesCaleb/auckland-bus';
const CONTACT = 'bus@sawdustmath.com';
/** The names a place can be kept under, with their icons; any other place keeps its own name. */
const LABELS: Array<[string, string]> = [
  ['家', 'house'],
  ['公司', 'briefcase'],
  ['学校', 'school'],
  ['看病', 'hospital'],
  ['买菜', 'shopping-basket'],
];
const MINUTE = 60_000;
const DAY = 86_400_000;
const CITY = { lat: -36.8485, lon: 174.7633 };
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const THEMES: Record<'band' | 'plain', [string, string]> = { band: ['#0e826b', '#0d4b40'], plain: ['#ffffff', '#1c1d20'] };
const LIMITS = { arrive: 5, getoff: 3 };

const CAUSE: Record<string, string> = {
  TECHNICAL_PROBLEM: '技术故障',
  STRIKE: '罢工',
  DEMONSTRATION: '游行',
  ACCIDENT: '事故',
  HOLIDAY: '节假日',
  WEATHER: '天气',
  MAINTENANCE: '维护',
  CONSTRUCTION: '施工',
  POLICE_ACTIVITY: '警方行动',
  MEDICAL_EMERGENCY: '急救',
};

const root = document.getElementById('view') as HTMLElement;
const tabbar = document.getElementById('tabbar') as HTMLElement;
const watchbar = document.getElementById('watchbar') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;
const bannerEl = document.getElementById('banner') as HTMLElement;
const sheetEl = document.getElementById('sheet') as HTMLElement;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const WECHAT = /MicroMessenger/i.test(navigator.userAgent);

let stops: Stop[] = [];
let byCode = new Map<string, Stop>();
let byId = new Map<string, Stop>();
let ready = false;
let view: View = { v: 'home' };
let query = '';
let seg: 'near' | 'recent' = 'near';
let here: { lat: number; lon: number } | null = null;
let locating = false;
let homeCodes: string[] = [];
let stopCode = '';
let tripPage: TripPage | null = null;
const settings: Settings = loadSettings();
let watch: Watch | null = loadWatch();
let weather: Weather | null = null;
const boards = new Map<string, Board>();
const trips = new Map<string, TripEntry>();
const tripBusy = new Set<string>();
/** A trip being fetched, so a second caller waits for the same answer. */
const tripPending = new Map<string, Promise<void>>();
const tripFailed = new Map<string, number>();
const tripGone = new Set<string>();
const tripMisses = new Map<string, number>();
let viewTimers: number[] = [];
let ticker = 0;
let toastTimer = 0;
let searchTimer = 0;
let bannerTimer = 0;
let sheetTimer = 0;
let bannerTarget: View | null = null;
let lastInput = Date.now();
let instant = false;
let audio: AudioContext | null = null;
let wakeLock: Sentinel | null = null;
let wakeAsked = false;
let titleBefore = '';
let form: { from: End; to: End | null } = loadForm();
let planSet: PlanSet | null = loadPlanSet();
let planState: PlanState = '';
let order: Order = 'best';
let journey: Journey | null = loadJourney();
let pmap: PlanMap | null = null;
/** The route the details page drew: what its buttons act on, whatever the stored routes become meanwhile. */
let shownPlan: Plan | null = null;
let planTried = 0;
let planSeq = 0;
let follow = true;
let geoWatch = -1;
/** When the phone's position was last known, so an old one is not taken for where it is now. */
let hereAt = 0;
/** When the position was last kept on the phone. */
let lastKept = 0;
/** The stops whose card has faded in once already: a card drawn again does not fade in again. */
const shownCards = new Set<string>();
let pickQuery = '';
let pickRows: Spot[] = [];
let pickRemote: { q: string; list: Array<Spot & { what: string }> | null } = { q: '', list: null };
let pickTimer = 0;
let pickSeq = 0;
/** 用我现在的位置 on a kept place's picker is waiting for the phone's position. */
let pickLocating = false;
/** The journey asking the phone for its position outright, and when it last did. */
let fixing = false;
let fixAt = 0;

// ---- small helpers

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage full or blocked: the page still works, it just forgets.
  }
}

function readJson<T>(key: string): T | null {
  const raw = read(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

function icon(name: string, cls = ''): string {
  return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
}

function makeFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale(), { timeZone: 'Pacific/Auckland', ...options });
  } catch {
    return new Intl.DateTimeFormat(locale(), options);
  }
}

const clockFormat = makeFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFormat = makeFormat(showChinese() ? { month: 'numeric', day: 'numeric' } : { month: 'short', day: 'numeric' });
const weekFormat = makeFormat({ weekday: 'short' });
const clock = (ms: number) => clockFormat.format(ms);

function day(ms: number): string {
  const parts = dayFormat.formatToParts(ms);
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  if (!showChinese()) return dayFormat.format(ms);
  return m && d ? m + '月' + d + '日' : dayFormat.format(ms); // zh only
}

function distance(m: number): string {
  return m < 1000 ? tr('{n} 米', { n: Math.max(10, Math.round(m / 10) * 10) }) : tr('{n} 公里', { n: (m / 1000).toFixed(1) });
}

/** Stops and routes share GTFS's numbers: 2 rail, 4 ferry, everything else a bus. */
function modeIcon(mode: number): string {
  return mode === 2 ? 'train-front' : mode === 4 ? 'ship' : 'bus-front';
}

function lineName(route: string, type: number): string {
  return tr(type === 2 ? '{r} 线' : type === 4 ? '{r} 渡轮' : '{r} 路', { r: route });
}

function inkFor(hex: string): string {
  const n = parseInt(hex, 16);
  const light = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return light > 0.45 ? '#121417' : '#ffffff';
}

/** A route number styled like the LED sign on the front of the bus; trains keep their line colour. */
function chip(route: string, color: string | null, id = ''): string {
  const style = color ? ' style="--route:#' + color + ';--route-ink:' + inkFor(color) + '"' : '';
  return '<span class="chip"' + (id ? ' id="' + id + '"' : '') + style + '>' + esc(route) + '</span>';
}

function setText(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el && el.textContent !== text) el.textContent = text;
}

/** Changes the text of a .roll element; the old words slide up and out while the new ones come in. */
function roll(id: string, text: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const old = el.lastElementChild as HTMLElement | null;
  if (old && old.textContent === text) return;
  const next = document.createElement('span');
  next.textContent = text;
  if (!old || instant || reduceMotion || typeof next.animate !== 'function') {
    el.textContent = '';
    el.appendChild(next);
    return;
  }
  el.appendChild(next);
  old.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-60%)', opacity: 0 }], { duration: 300, easing: EASE, fill: 'forwards' }).onfinish = () => old.remove();
  next.animate([{ transform: 'translateY(60%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], { duration: 300, delay: 40, easing: EASE, fill: 'backwards' });
}

function withoutTransition(els: HTMLElement[], skip: boolean, fn: () => void): void {
  if (!skip) {
    fn();
    return;
  }
  for (const el of els) el.style.transition = 'none';
  fn();
  void els[0]?.offsetWidth;
  for (const el of els) el.style.transition = '';
}

function toast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600);
}

let pausedSaid = false;

/** AT turned the site's calls away for now: said once while the page is open; the times shown are the timetable's. */
function notePaused(): void {
  if (pausedSaid) return;
  pausedSaid = true;
  toast(tr('实时数据暂时停用，先按时刻表显示'));
}

/** A 503 from the site that means AT is being left alone, not that the connection failed. */
async function pausedAnswer(res: Response): Promise<boolean> {
  if (res.status !== 503) return false;
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (body?.error !== 'paused') return false;
  notePaused();
  return true;
}

function skeletonDeps(n: number): string {
  return '<div class="dep sk-row"><span class="chip sk-chip"></span><span class="dest"><span class="sk w60"></span><span class="sk w40"></span></span><span class="sk w48"></span></div>'.repeat(n);
}

/** The 全部 N 条线路 row of a stop card while its departures load, so the card does not grow when they come. */
const SK_MORE = '<div class="more"><span class="sk w40"></span></div>';

function skeletonRows(n: number): string {
  return '<div class="row sk-row"><span class="lead"><span class="sk dot"></span></span><span class="t"><span class="sk w60"></span><span class="sk w40"></span></span></div>'.repeat(n);
}

/** The line of a trip while it loads: rows as tall as its stops, about as many as it usually has. */
function skeletonStrip(n: number): string {
  return '<span class="rail sk-rail"></span><ol>' + '<li class="sr"><span class="node"></span><span class="t"><span class="sk w60"></span></span></li>'.repeat(n) + '</ol>';
}

function skeletonCard(code = ''): string {
  return (
    '<section class="card sc"><div class="sc-head"><span class="sk dot"></span><span class="t"><span class="sk w60"></span><span class="sk w40"></span></span></div>' +
    '<div class="sc-deps">' + skeletonFor(code).map((row) => row[1]).join('') + '</div></section>'
  );
}

/** How many lines each stop showed last time, kept on the phone, so its card keeps that size while it loads. */
const LINES_KEY = 'akl-bus-lines';
let lineCounts: Map<string, number> | null = null;

function counts(): Map<string, number> {
  if (!lineCounts) {
    const kept = readJson<unknown>(LINES_KEY);
    const pairs = Array.isArray(kept) ? kept.filter((x): x is [string, number] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'number') : [];
    lineCounts = new Map(pairs);
  }
  return lineCounts;
}

function rememberLines(code: string, n: number): void {
  const map = counts();
  if (map.get(code) === n) return;
  // The newest last; the oldest go once there are more than a hundred.
  map.delete(code);
  map.set(code, n);
  for (const k of map.keys()) {
    if (map.size <= 100) break;
    map.delete(k);
  }
  write(LINES_KEY, JSON.stringify([...map]));
}

/**
 * A stop card's rows while its departures load: as many lines as it showed last time, else a guess: four lines and
 * 全部 N 条线路 for a station, three lines for a stop.
 */
function skeletonFor(code: string): Array<[string, string]> {
  const n = counts().get(code) ?? (byCode.get(code)?.station ? 5 : 3);
  const rows: Array<[string, string]> = [];
  for (let i = 0; i < Math.max(1, Math.min(n, 4)); i++) rows.push(['s' + i, skeletonDeps(1)]);
  if (n > 4) rows.push(['sm', SK_MORE]);
  return rows;
}

/**
 * Brings a list up to date in place: rows whose HTML has not changed stay as they are, so nothing flickers and their
 * animations go on; the others are replaced, added, moved or removed. Each row is a single element with a key.
 */
function patchRows(box: HTMLElement, rows: Array<[string, string]>): void {
  const old = new Map<string, HTMLElement>();
  for (const el of Array.from(box.children) as HTMLElement[]) if (el.dataset.k !== undefined) old.set(el.dataset.k, el);
  const tpl = document.createElement('template');
  const kept = new Set<Element>();
  let at: Element | null = box.firstElementChild;
  for (const row of rows) {
    const key = row[0];
    const html = row[1];
    let el = old.get(key);
    if (!el || el.dataset.h !== html) {
      tpl.innerHTML = html;
      const made = tpl.content.firstElementChild as HTMLElement | null;
      if (!made) continue;
      made.dataset.k = key;
      made.dataset.h = html;
      el = made;
    }
    if (el === at) at = at.nextElementSibling;
    else box.insertBefore(el, at);
    kept.add(el);
  }
  for (const el of Array.from(box.children)) if (!kept.has(el)) el.remove();
}

// ---- settings and the reminder kept across reloads

function loadSettings(): Settings {
  const s = readJson<Partial<Settings>>(SETTINGS_KEY) ?? {};
  const num = (v: unknown, hi: number, d: number) => (typeof v === 'number' && v >= 1 && v <= hi ? Math.round(v) : d);
  return {
    arrive: num(s.arrive, LIMITS.arrive, 2),
    getoff: num(s.getoff, LIMITS.getoff, 1),
    sound: typeof s.sound === 'boolean' ? s.sound : true,
    vibrate: typeof s.vibrate === 'boolean' ? s.vibrate : true,
    big: typeof s.big === 'boolean' ? s.big : false,
  };
}

function saveSettings(): void {
  write(SETTINGS_KEY, JSON.stringify(settings));
  document.documentElement.classList.toggle('big', settings.big);
}

function loadWatch(): Watch | null {
  const w = readJson<Watch>(WATCH_KEY);
  if (!w || typeof w.trip !== 'string' || typeof w.board !== 'number' || !Array.isArray(w.fired) || typeof w.since !== 'number') return null;
  return Date.now() - w.since > 4 * 3_600_000 ? null : w;
}

function saveWatch(): void {
  write(WATCH_KEY, watch ? JSON.stringify(watch) : null);
}

function recentCodes(): string[] {
  const v = readJson<unknown>(RECENT_KEY);
  return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string').slice(0, 8) : [];
}

function remember(code: string): void {
  write(RECENT_KEY, JSON.stringify([code, ...recentCodes().filter((c) => c !== code)].slice(0, 8)));
}

// ---- stop list

function use(packed: Packed[]): void {
  // The Chinese names of stops come from the places; a page in English goes without them.
  stops = build(packed, showChinese() ? places : []);
  byCode = new Map(stops.map((s) => [s.code, s]));
  byId = new Map(stops.map((s) => [s.id, s]));
}

function saved(): { at: number; packed: Packed[] } | null {
  const value = readJson<{ at?: unknown; packed?: unknown }>(STOPS_KEY);
  return value && typeof value.at === 'number' && Array.isArray(value.packed) ? { at: value.at, packed: value.packed as Packed[] } : null;
}

async function fetchStops(): Promise<Packed[] | null> {
  try {
    const res = await fetch('/api/stops');
    if (!res.ok) return null;
    const packed = pack(await res.json());
    write(STOPS_KEY, JSON.stringify({ at: Date.now(), packed }));
    return packed;
  } catch {
    return null;
  }
}

async function loadStops(): Promise<boolean> {
  const kept = saved();
  if (kept) {
    use(kept.packed);
    if (Date.now() - kept.at > 12 * 3_600_000) {
      void fetchStops().then((packed) => {
        if (packed) {
          use(packed);
          afterStops();
        }
      });
    }
    return true;
  }
  const packed = await fetchStops();
  if (!packed) return false;
  use(packed);
  return true;
}

function afterStops(): void {
  ready = true;
  if (view.v === 'home') {
    paintResults();
    paintFavs();
    paintNear();
    paintRecent();
  } else if (view.v === 'place') {
    paintPlace(view.zh);
  } else if (view.v === 'stop') {
    paintStopHead();
    paintStop();
  } else if (view.v === 'trip') {
    if (tripPage) tripPage.strip = null;
    paintTrip(true);
    maybeDeps();
  } else if (view.v === 'notices') {
    void ensureHome().then(paintNoticeList);
  } else if (view.v === 'pick') paintPick();
  else if (view.v === 'plan') paintPlanLive();
  if (journey) advanceJourney();
  paintWatchbar();
}

/** A stop of a trip as people know it: the station's name for a platform, and the Chinese place name if there is one. */
function stopInfo(id: string): { name: string; gloss: string; code: string; platform: string } {
  const s = byId.get(id);
  const fallback = id.split('-')[0];
  if (!s) return { name: tr('站号 {code}', { code: fallback }), gloss: '', code: fallback, platform: '' };
  const top = s.parent >= 0 ? stops[s.parent] : s;
  return { name: top.name, gloss: s.gloss || top.gloss, code: s.code, platform: s.parent >= 0 ? s.platform : '' };
}

// ---- departures at a stop

function boardOf(code: string): Board {
  let b = boards.get(code);
  if (!b) {
    b = { code, data: null, skew: 0, fetched: 0, tried: 0, loading: false, failed: false, missing: false };
    boards.set(code, b);
  }
  return b;
}

async function loadBoard(b: Board, manual: boolean): Promise<void> {
  if (b.loading) return;
  b.loading = true;
  b.tried = Date.now();
  const s = byCode.get(b.code);
  const params = new URLSearchParams({ code: b.code });
  if (s) params.set('id', s.id);
  try {
    const res = await fetch('/api/departures?' + params.toString(), { cache: 'no-store' });
    if (res.status === 404 || res.status === 400) {
      b.missing = true;
      b.failed = true;
      return;
    }
    if (await pausedAnswer(res)) {
      b.failed = true;
      return;
    }
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as Payload;
    if (data.paused) notePaused();
    b.data = data;
    b.skew = data.now - Date.now();
    b.fetched = Date.now();
    b.failed = false;
    b.missing = false;
  } catch {
    b.failed = true;
    if (manual) toast(tr('网络不稳定，请稍后再试'));
  } finally {
    b.loading = false;
  }
}

function upcoming(b: Board, now: number): Departure[] {
  return b.data ? b.data.departures.filter((d) => (d.cancelled ? d.sched >= now - MINUTE : d.at >= now - 30_000)) : [];
}

function statusOf(d: Departure): string {
  if (d.cancelled) return '';
  if (!d.live) return tr(d.first ? '在这里发车' : '按时刻表');
  const diff = Math.round((d.at - d.sched) / MINUTE);
  if (diff >= 2) return '<span class="st-late">' + tr('晚 {n} 分钟', { n: diff }) + '</span>';
  if (diff <= -2) return '<span class="st-late">' + tr('早 {n} 分钟', { n: -diff }) + '</span>';
  return '<span class="st-ok">' + tr('准点') + '</span>';
}

function platformOf(stopId: string, viewed: string): string {
  if (stopId === viewed) return '';
  const s = byId.get(stopId);
  return s && s.parent >= 0 && s.platform ? tr('{p} 站台', { p: esc(s.platform) }) : '';
}

/** How soon a departure comes: 即将到站, minutes within the hour, else its time. */
function etaHtml(d: Departure, now: number, pulse: boolean): string {
  const mins = Math.round((d.at - now) / MINUTE);
  if (mins <= 0) return '<span class="eta soon">' + tr(d.first ? '即将发车' : '即将到站') + '</span>';
  if (mins < 60) return '<span class="eta">' + (d.live ? '<i class="live' + (pulse ? ' ping' : '') + '"></i>' : '') + '<b>' + mins + '</b>' + tr('分钟') + '</span>';
  return '<span class="eta"><b>' + clock(d.at) + '</b></span>';
}

/**
 * One line at a stop: where it goes and how its next departure is doing, that departure large and the one after it
 * small, said to be cancelled when it is. A cancelled first one stays, in orange, beside when the next one that runs
 * comes; the row opens the next one that runs. Under the large time, where the one after it goes, the last one of
 * the day says so (末班车), or the one after it when that is the last (末班 …). A kept line (收藏) names its stop, at.
 */
function lineRow(line: Line<Departure>, now: number, viewed: string, tag: string, pulse: boolean, at = ''): string {
  const first = line.deps[0];
  const next = following(line);
  const open = first.cancelled ? next : first;
  const bits: string[] = [];
  if (at) bits.push(esc(at));
  if (tag) bits.push('<span class="dtag">' + icon('triangle-alert') + esc(tag) + '</span>');
  bits.push(first.cancelled ? clock(first.sched) : statusOf(first));
  const pf = platformOf(first.stop, viewed);
  if (pf) bits.push(pf);
  if (line.via) bits.push(tr('经 {via}', { via: esc(line.via) }));
  const after = first.cancelled ? next : line.deps[1];
  let then = '';
  if (first.last && !first.cancelled) then = '<span class="eta-next last">' + tr('末班车') + '</span>';
  else if (after?.cancelled) then = '<span class="eta-next off">' + tr('下一班已取消') + '</span>';
  else if (after) {
    const mins = Math.round((after.at - now) / MINUTE);
    const x = mins <= 0 ? tr(after.first ? '即将发车' : '即将到站') : mins < 60 ? tr('{n} 分钟', { n: mins }) : clock(after.at);
    then = after.last ? '<span class="eta-next last">' + tr('末班 {x}', { x }) + '</span>' : '<span class="eta-next">' + tr('下一班 {x}', { x }) + '</span>';
  }
  const inner =
    chip(first.route, first.color) +
    '<span class="dest"><span class="to">' + tr('往 {dest}', { dest: esc(line.dest) }) + '</span><span class="note">' + bits.map((b) => '<span class="bit">' + b + '</span>').join('') + '</span></span>' +
    '<span class="etas">' + (first.cancelled ? '<span class="eta off">' + tr('已取消') + '</span>' : etaHtml(first, now, pulse)) + then + '</span>';
  const cls = 'dep' + (open ? '' : ' cancelled');
  if (!open || !open.trip || typeof open.seq !== 'number') return '<div class="' + cls + '">' + inner + '</div>';
  return '<a class="' + cls + '" href="/t/' + esc(open.trip) + '/' + open.seq + '">' + inner + '</a>';
}

/** A stop's lines as rows, keyed by line; on each card or page only the first live one pulses. */
function lineRows(lines: Array<Line<Departure>>, data: Payload, now: number): Array<[string, string]> {
  const tags = lineTags(data.notices);
  const pulse = lines.findIndex((l) => {
    const mins = Math.round((l.deps[0].at - now) / MINUTE);
    return l.deps[0].live && !l.deps[0].cancelled && mins > 0 && mins < 60;
  });
  return lines.map((l, i): [string, string] => ['L' + l.key, lineRow(l, now, data.id, tags.get(l.route) ?? '', i === pulse)]);
}

// ---- navigation

function parse(path: string): View {
  const stop = /^\/s\/(\d{1,6})\/?$/.exec(path);
  if (stop) return { v: 'stop', code: stop[1] };
  const place = /^\/p\/([^/]+)\/?$/.exec(path);
  if (place) {
    try {
      return { v: 'place', zh: decodeURIComponent(place[1]) };
    } catch {
      return { v: 'home' };
    }
  }
  const trip = /^\/t\/([\w.-]{1,80})\/(\d{1,3})(?:\/(\d{1,3}))?\/?$/.exec(path);
  if (trip) return { v: 'trip', trip: trip[1], seq: Number(trip[2]), dest: trip[3] ? Number(trip[3]) : null };
  if (/^\/n\/?$/.test(path)) return { v: 'notices' };
  if (/^\/me\/?$/.test(path)) return { v: 'me' };
  if (/^\/j\/?$/.test(path)) return { v: 'journey' };
  if (/^\/r\/?$/.test(path)) return { v: 'route' };
  const pick = /^\/r\/(from|to)\/?$/.exec(path);
  if (pick) return { v: 'pick', field: pick[1] === 'from' ? 'from' : 'to', label: '' };
  const save = /^\/r\/save\/([^/]*)\/?$/.exec(path);
  if (save) {
    try {
      return { v: 'pick', field: 'save', label: decodeURIComponent(save[1]).slice(0, 12) };
    } catch {
      return { v: 'route' };
    }
  }
  const plans = /^\/r\/([^/]+)\/([^/]+)(?:\/(\d{1,2}))?\/?$/.exec(path);
  if (plans) {
    const from = canonKey(plans[1]);
    const to = canonKey(plans[2]);
    if (!endOf(from) || !endOf(to)) return { v: 'route' };
    if (plans[3] === undefined) return { v: 'plans', from, to };
    return { v: 'plan', from, to, k: Number(plans[3]) };
  }
  return { v: 'home' };
}

function urlOf(v: View): string {
  if (v.v === 'stop') return '/s/' + v.code;
  if (v.v === 'place') return '/p/' + encodeURIComponent(v.zh);
  if (v.v === 'trip') return '/t/' + v.trip + '/' + v.seq + (v.dest === null ? '' : '/' + v.dest);
  if (v.v === 'notices') return '/n';
  if (v.v === 'me') return '/me';
  if (v.v === 'journey') return '/j';
  if (v.v === 'route') return '/r';
  if (v.v === 'pick') return v.field === 'save' ? '/r/save/' + encodeURIComponent(v.label) : '/r/' + v.field;
  if (v.v === 'plans') return '/r/' + v.from + '/' + v.to;
  if (v.v === 'plan') return '/r/' + v.from + '/' + v.to + '/' + v.k;
  return '/';
}

function go(next: View, replace = false): void {
  // A replaced entry keeps its in-app mark, so the back button still steps back within the site.
  if (replace) history.replaceState(history.state, '', urlOf(next));
  else history.pushState({ inApp: true }, '', urlOf(next));
  render(next);
  window.scrollTo(0, 0);
}

function back(): void {
  if ((history.state as { inApp?: boolean } | null)?.inApp) {
    history.back();
    return;
  }
  let next: View = { v: 'home' };
  if (view.v === 'trip') {
    const seq = view.seq;
    const s = trips.get(view.trip)?.data.stops.find((x) => x.seq === seq);
    const st = s ? byId.get(s.id) : undefined;
    if (st) next = { v: 'stop', code: st.code };
  } else if (view.v === 'plan') next = { v: 'plans', from: view.from, to: view.to };
  else if (view.v === 'pick' && view.field === 'save') next = { v: 'me' };
  else if (view.v === 'pick' || view.v === 'plans' || view.v === 'journey') next = { v: 'route' };
  go(next, true);
}

function every(ms: number, fn: () => void): void {
  viewTimers.push(window.setInterval(fn, ms));
}

function theme(kind: 'band' | 'plain'): void {
  const pair = THEMES[kind];
  // A look chosen in 我的 holds whatever the phone's own is.
  const look = lookChoice();
  document.getElementById('tc-light')?.setAttribute('content', look === 'dark' ? pair[1] : pair[0]);
  document.getElementById('tc-dark')?.setAttribute('content', look === 'light' ? pair[0] : pair[1]);
}

function render(next: View): void {
  if (view.v === 'journey' && next.v !== 'journey') stopGeo();
  view = next;
  for (const t of viewTimers) window.clearInterval(t);
  viewTimers = [];
  tripPage = null;
  stopCode = '';
  shownPlan = null;
  pmap?.remove();
  pmap = null;
  closeSheet(true);
  const top = next.v === 'home' || next.v === 'route' || next.v === 'me';
  tabbar.hidden = !top;
  for (const tab of Array.from(tabbar.querySelectorAll<HTMLElement>('.tab'))) tab.classList.toggle('on', tab.dataset.tab === next.v);
  document.body.classList.toggle('has-tabs', top);
  document.body.classList.toggle('has-actions', next.v === 'trip' || next.v === 'plan' || next.v === 'journey');
  theme(next.v === 'home' ? 'band' : 'plain');
  if (next.v === 'stop') renderStop(next.code);
  else if (next.v === 'place') renderPlace(next.zh);
  else if (next.v === 'trip') renderTrip(next);
  else if (next.v === 'notices') renderNotices();
  else if (next.v === 'me') renderMe();
  else if (next.v === 'route') renderRoute();
  else if (next.v === 'pick') renderPick(next);
  else if (next.v === 'plans') renderPlans(next);
  else if (next.v === 'plan') renderPlan(next);
  else if (next.v === 'journey') renderJourney();
  else renderHome();
  paintWatchbar();
  syncTicker();
}

function header(title: string, right = ''): string {
  return (
    '<header class="nav"><div class="nav-in"><button type="button" class="nav-btn" data-back aria-label="' + tr('返回') + '">' + icon('chevron-left', 'n') + '</button>' +
    '<h1 class="ttl">' + title + '</h1>' + right + '</div></header>'
  );
}

const REFRESH = '<button type="button" class="nav-btn act" id="refresh" aria-label="' + tr('刷新') + '">' + icon('rotate-cw') + '</button>';

// ---- rows

function kindOf(s: Stop): string {
  return tr(s.mode === 2 ? '火车站' : s.mode === 4 ? '码头' : '公交站');
}

/** A station's platforms ("A、B 站台"), or how many it has when they have no letters. */
function platformsOf(s: Stop): string {
  const codes = s.kids.map((k) => stops[k].platform).filter(Boolean).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (codes.length > 1) return tr('{list} 站台', { list: list(codes) });
  return s.kids.length > 1 ? tr('{n} 个站台', { n: s.kids.length }) : '';
}

/** The grey line under a stop's name: its Chinese place name if known, then its number or its platforms. */
function stopMeta(s: Stop, place = ''): string {
  const bits: string[] = [];
  if (s.gloss && s.gloss !== place) bits.push(s.gloss);
  if (s.station && s.kids.length === 1) bits.push(tr('站号 {code}', { code: stops[s.kids[0]].code }));
  else if (s.station) bits.push(platformsOf(s) || kindOf(s));
  else bits.push(tr('站号 {code}', { code: s.code }));
  if (s.parent >= 0 && s.platform) bits.push(tr('{p} 站台', { p: s.platform }));
  return bits.join(' · ');
}

/**
 * A stop in a list. A twin (a stop whose name is in the list twice, usually the other side of the road) keeps its
 * meta on one line, so where its buses go can be added at the end without moving anything.
 */
function stopRow(s: Stop, dist?: number, place = '', twin = false): string {
  const meta = stopMeta(s, place);
  return (
    '<a class="row" href="/s/' + esc(s.code) + '"><span class="lead">' + icon(modeIcon(s.mode)) + '</span>' +
    '<span class="t"><span class="nm">' + esc(s.name) + '</span>' +
    (twin ? '<span class="meta one" data-dir="' + esc(s.code) + '" data-base="' + esc(meta) + '">' : '<span class="meta">') + esc(meta) + '</span></span>' +
    (dist === undefined ? '' : '<span class="dist">' + distance(dist) + '</span>') + icon('chevron-right', 'chev') + '</a>'
  );
}

/** The stops in a list that share their name with another one in it. */
function twins(list: Stop[]): Set<string> {
  const seen = new Map<string, number>();
  for (const s of list) seen.set(s.name, (seen.get(s.name) ?? 0) + 1);
  return new Set(list.filter((s) => (seen.get(s.name) ?? 0) > 1).map((s) => s.code));
}

/** Where a stop's buses mostly go, from departures fetched in the last few minutes; empty when not known. */
function headingOf(code: string): string {
  const b = boards.get(code);
  return b?.data && Date.now() - b.fetched < 5 * MINUTE ? heading(upcoming(b, Date.now() + b.skew)) : '';
}

function fillDirection(code: string): void {
  const to = headingOf(code);
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-dir]'))) {
    if (el.dataset.dir !== code) continue;
    const text = (el.dataset.base ?? '') + (to ? ' · ' + tr('往 {to} 方向', { to }) : '');
    if (el.textContent !== text) el.textContent = text;
  }
}

/** Fills in where the twins in a list go, as far as it is known; returns the ones worth looking up. */
function knownDirections(box: HTMLElement): string[] {
  const missing: string[] = [];
  for (const el of Array.from(box.querySelectorAll<HTMLElement>('[data-dir]'))) {
    const code = el.dataset.dir ?? '';
    fillDirection(code);
    const b = boards.get(code);
    // A stop looked up in the last few minutes is not asked again, whatever the answer was.
    if (!headingOf(code) && !missing.includes(code) && !(b && (b.loading || Date.now() - b.tried < 5 * MINUTE))) missing.push(code);
  }
  return missing;
}

/** Looks up where the buses of up to 8 stops go, from their next departures, and fills each in as it comes. */
function lookDirections(codes: string[]): void {
  for (const code of codes.slice(0, 8)) void loadBoard(boardOf(code), false).then(() => fillDirection(code));
}

let lookTimer = 0;

function placeRow(p: Place): string {
  const count = ready ? placeStops(stops, p).length : 0;
  return (
    '<a class="row" href="' + urlOf({ v: 'place', zh: p.zh }) + '"><span class="lead">' + icon(KIND_ICON[p.kind] ?? 'map-pin') + '</span>' +
    '<span class="t"><span class="nm">' + esc(placeName(p)) + '</span><span class="meta">' + esc([placeSub(p), count ? tr('{n} 站', { n: count }) : ''].filter(Boolean).join(' · ')) + '</span></span>' +
    icon('chevron-right', 'chev') + '</a>'
  );
}

function untilText(ms: number): string {
  return ms - Date.now() < 18 * 3_600_000 ? clock(ms) : day(ms);
}

/** When something starts: 今天 22:20, 明天 22:20, or 12月6日 周日 22:20 (in English Sun 6 Dec). */
function startText(ms: number): string {
  const d = day(ms);
  const week = weekFormat.format(ms);
  const label = d === day(Date.now()) ? tr('今天') : d === day(Date.now() + DAY) ? tr('明天') : showChinese() ? d + ' ' + week : week + ' ' + d;
  return tr('{when} 起', { when: label + ' ' + clock(ms) });
}

/** A place by the name the page's language uses, and the other name under it (none in English). */
function placeName(p: Place): string {
  return showChinese() ? p.zh : p.en;
}

function placeSub(p: Place): string {
  return showChinese() ? p.en : '';
}

function noticeRow(n: Notice, where: string[] = []): string {
  // In English the notice is AT's own; in Chinese its translation, with the English a tap away.
  const zh = showChinese() ? n.zh : undefined;
  const title = zh?.title ? tidyTitle(zh.title, n.en.title) : n.en.title;
  const text = zh?.text || n.en.text;
  // Something not started yet says when it starts; something in effect, until when.
  const when = n.from && n.from > Date.now() ? startText(n.from) : n.until ? tr('至 {x}', { x: untilText(n.until) }) : '';
  // The translated title already says what happened; the kind is for notices still in English.
  const tags = [list(where), zh || !showChinese() ? '' : noticeKind(n), CAUSE[n.cause] ? tr(CAUSE[n.cause]) : '', when, n.count && n.count > 1 ? tr('共 {n} 次', { n: n.count }) : ''].filter(Boolean).join(' · ');
  const lines = (n.lines ?? []).map((l) => chip(l.route, l.color)).join('');
  const original = zh
    ? '<button type="button" class="link" data-original>' + tr('英文原文') + '</button><div class="original" hidden><p>' + esc(n.en.title) + '</p>' +
      (n.en.text ? '<p>' + esc(n.en.text) + '</p>' : '') + '</div>'
    : '';
  return (
    '<details class="notice"><summary><span class="lead">' + icon('triangle-alert') + '</span>' +
    '<span class="t"><span class="nm">' + esc(title) + '</span>' + (lines ? '<span class="n-lines">' + lines + '</span>' : '') +
    (tags ? '<span class="meta">' + esc(tags) + '</span>' : '') + '</span>' +
    icon('chevron-down', 'chev') + '</summary><div class="body">' + (text ? '<p>' + esc(text) + '</p>' : '') + original + '</div></details>'
  );
}

// ---- home: weather, search, nearby stops with their next departures, recent stops

function renderHome(): void {
  document.title = APP;
  const segButton = (key: 'near' | 'recent', label: string) =>
    '<button type="button" role="tab" data-seg="' + key + '" aria-selected="' + (seg === key) + '"' + (seg === key ? ' class="on"' : '') + '>' + label + '</button>';
  root.innerHTML =
    '<header class="band" id="band"><div class="band-in"><div class="wx" id="wx"></div>' +
    '<label class="search">' + icon('search') +
    '<input id="q" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' + tr('搜站名、地名或站号') + '" aria-label="' + tr('搜站名、地名或站号') + '">' +
    '<button type="button" class="clear" id="clear" aria-label="' + tr('清除') + '" hidden>' + icon('x') + '</button></label>' +
    '<a class="band-btn" href="/n">' + icon('megaphone', 'n') + '<span>' + tr('公告') + '</span><i class="dot" id="ndot" hidden></i></a>' +
    '<button type="button" class="cancel" id="cancel">' + tr('取消') + '</button></div></header>' +
    '<div class="page"><div id="lists"><section id="favs"></section><nav class="seg" role="tablist">' + segButton('near', tr('附近站点')) + segButton('recent', tr('最近看过')) + '</nav>' +
    '<section id="near"' + (seg === 'near' ? '' : ' hidden') + '><div id="near-head"></div><div id="near-body"></div></section><section id="recent"' +
    (seg === 'recent' ? '' : ' hidden') + '></section></div>' +
    '<section id="results" hidden></section></div>';
  const input = document.getElementById('q') as HTMLInputElement;
  const clear = document.getElementById('clear') as HTMLButtonElement;
  input.value = query;
  clear.hidden = !query;
  input.addEventListener('focus', () => setSearching(true));
  input.addEventListener('blur', () => {
    window.setTimeout(() => {
      if (!query.trim() && document.activeElement !== input) setSearching(false);
    }, 150);
  });
  input.addEventListener('input', () => {
    query = input.value;
    clear.hidden = !query;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(paintResults, 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  clear.addEventListener('click', () => {
    query = '';
    input.value = '';
    clear.hidden = true;
    paintResults();
    input.focus();
  });
  (document.getElementById('cancel') as HTMLButtonElement).addEventListener('click', () => {
    query = '';
    input.value = '';
    clear.hidden = true;
    input.blur();
    setSearching(false);
  });
  setSearching(!!query);
  paintWeather();
  paintFavs();
  paintNear();
  paintRecent();
  paintNoticeDot();
  if (!here && !locating && read(GEO_KEY) === '1') locate(true);
  void loadWeather();
  every(30_000, () => {
    if (!document.hidden && Date.now() - lastInput < 10 * MINUTE) void refreshHome(false);
  });
  every(15_000, () => {
    if (!document.hidden) paintCards();
  });
}

function setSearching(on: boolean): void {
  document.getElementById('band')?.classList.toggle('searching', on);
  paintResults();
}

function setSeg(next: 'near' | 'recent'): void {
  seg = next;
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-seg]'))) {
    const on = b.dataset.seg === next;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  const near = document.getElementById('near');
  const recent = document.getElementById('recent');
  if (near) near.hidden = next !== 'near';
  if (recent) recent.hidden = next !== 'recent';
  // The recent stops' departures are fetched while their tab is open.
  if (next === 'recent') paintRecent();
}

function paintResults(): void {
  const box = document.getElementById('results');
  const lists = document.getElementById('lists');
  if (!box || !lists) return;
  const q = query.trim();
  box.hidden = !q;
  lists.hidden = !!q;
  window.clearTimeout(lookTimer);
  if (!q) {
    box.innerHTML = '';
    return;
  }
  if (!ready) {
    box.innerHTML = '<div class="card">' + skeletonRows(4) + '</div>';
    return;
  }
  const found = search(stops, places, q);
  const spot = here;
  const twin = twins(found.stops);
  const rows = [...found.places.map(placeRow), ...found.stops.map((s) => stopRow(s, spot ? metres(spot.lat, spot.lon, s.lat, s.lon) : undefined, '', twin.has(s.code)))];
  box.innerHTML = '<div class="card">' + (rows.join('') || '<p class="empty">' + tr('没有找到“{q}”', { q: esc(q) }) + '</p>') + '</div>';
  // Looked up once typing pauses, so a word half typed does not fetch the departures of stops nobody wants.
  const missing = knownDirections(box);
  if (missing.length) lookTimer = window.setTimeout(() => lookDirections(missing), 600);
}

function locateRow(text: string): string {
  return (
    '<div class="card"><button type="button" class="row action" data-locate' + (locating ? ' disabled' : '') + '><span class="lead">' + icon('locate-fixed') + '</span>' +
    '<span class="t"><span class="nm">' + (locating ? tr('正在定位…') : text) + '</span></span></button></div>'
  );
}

/**
 * What the home page lists: the stops near the phone, else near where it was last time, else the stops looked at
 * last. Phones often do not say where they are: refused, slow, or WeChat on a phone without Google's services.
 */
type Basis = { kind: 'here' | 'last'; lat: number; lon: number; at: number } | { kind: 'recent'; codes: string[] } | null;

function basis(): Basis {
  if (here) return { kind: 'here', lat: here.lat, lon: here.lon, at: hereAt };
  const last = lastSpot();
  if (last) return { kind: 'last', ...last };
  const codes = recentCodes()
    .filter((c) => !ready || byCode.has(c))
    .slice(0, 3);
  return codes.length ? { kind: 'recent', codes } : null;
}

/** The first stops the home page shows, whose departures and notices are fetched. */
function baseCodes(b: Basis): string[] {
  if (!b || !ready) return [];
  if (b.kind === 'recent') return b.codes;
  return nearby(stops, b.lat, b.lon, 3).map((x) => x.stop.code);
}

/**
 * The line above the stops: where they are from, and a button to find the phone again. It stays when the position
 * comes, only its words change, so the stops below do not move.
 */
function nearHead(b: Basis): string {
  if (!b) return '';
  const label = b.kind === 'here' ? tr('我的位置') : b.kind === 'last' ? tr('上次的位置') + ' · ' + ago(b.at) : tr('最近看过');
  return (
    '<div class="gt gt-row"><span>' + label + '</span>' +
    '<button type="button" class="gt-act" data-locate' + (locating ? ' disabled' : '') + '>' + icon('locate-fixed') + '<span>' + (locating ? tr('正在定位…') : tr('定位')) + '</span></button></div>'
  );
}

/** Sets a part of the page only when its HTML has changed. */
function setHtml(el: HTMLElement | null, html: string): boolean {
  if (!el || el.dataset.html === html) return false;
  el.innerHTML = html;
  el.dataset.html = html;
  return true;
}

/**
 * When a stop the phone has not shown before is among the cards, how many lines it has is not known, and a card drawn
 * with a guess would grow or shrink when its departures come, pushing the cards under it. Until the departures of all
 * of them are in (3 s at most) the cards stay placeholders without names, and then they are drawn together.
 */
let nearWait = 0;

function unknownCards(codes: string[]): boolean {
  return codes.some((code) => {
    const b = boards.get(code);
    return !b?.data && !b?.failed && !counts().has(code);
  });
}

function paintNear(): void {
  const body = document.getElementById('near-body');
  if (!body) return;
  const b = basis();
  setHtml(document.getElementById('near-head'), nearHead(b));
  let top: Array<{ s: Stop; dist?: number }> = [];
  let html: string;
  let rest: Array<{ stop: Stop; dist: number }> = [];
  let twin = new Set<string>();
  if (!b) {
    const popular = POPULAR.map((zh) => places.find((p) => p.zh === zh)).filter((p): p is Place => !!p);
    html = locateRow(tr('显示附近的站')) + '<div class="gt">' + tr('热门地点') + '</div><div class="card">' + popular.map(placeRow).join('') + '</div>';
  } else if (!ready) {
    html = (b.kind === 'recent' ? b.codes : ['', '', '']).map((code) => skeletonCard(code)).join('');
  } else {
    let empty = false;
    if (b.kind === 'recent') {
      top = b.codes.map((c) => ({ s: byCode.get(c) as Stop }));
    } else {
      const list = nearby(stops, b.lat, b.lon, 15);
      top = list.slice(0, 3).map((x) => ({ s: x.stop, dist: x.dist }));
      rest = list.slice(3);
      twin = twins(list.map((x) => x.stop));
      empty = !list.length;
    }
    const codes = top.map((x) => x.s.code);
    if (!unknownCards(codes)) nearWait = 0;
    else if (!nearWait) nearWait = Date.now();
    const waiting = nearWait > 0 && Date.now() - nearWait < 3000;
    if (waiting) {
      html = codes.map((code) => skeletonCard(code)).join('');
      window.setTimeout(() => {
        if (view.v === 'home' && nearWait) paintNear();
      }, 3050 - (Date.now() - nearWait));
    } else if (empty) {
      html = '<div class="card"><p class="empty">' + tr('1.5 公里内没有站') + '</p></div>';
    } else {
      html =
        top.map((x) => stopCard(x.s, x.dist)).join('') +
        (rest.length ? '<div class="gt">' + tr('更多附近站点') + '</div><div class="card">' + rest.map((x) => stopRow(x.stop, x.dist, '', twin.has(x.stop.code))).join('') + '</div>' : '');
    }
  }
  homeCodes = top.map((x) => x.s.code);
  // Drawn again only when the stops listed change; their departures are brought up to date row by row.
  if (setHtml(body, html)) fadeIn(body, '');
  paintCards();
  lookDirections(knownDirections(body));
  if (homeCodes.length) void refreshHome(false);
}

/** Cards drawn for the first time fade in one after another; a card drawn again does not. */
function fadeIn(box: HTMLElement, prefix: string): void {
  let i = 0;
  for (const el of Array.from(box.querySelectorAll<HTMLElement>('.sc[data-code]'))) {
    const key = prefix + (el.dataset.code ?? '');
    if (shownCards.has(key)) continue;
    shownCards.add(key);
    el.style.setProperty('--i', String(i++));
    el.classList.add('appear');
  }
}

function stopCard(s: Stop, dist: number | undefined): string {
  return (
    '<section class="card sc" data-code="' + esc(s.code) + '"><a class="sc-head" href="/s/' + esc(s.code) + '">' + icon(modeIcon(s.mode)) +
    '<span class="t"><span class="nm">' + esc(s.name) + '</span><span class="meta">' + esc(stopMeta(s) + (dist === undefined ? '' : ' · ' + distance(dist))) + '</span></span>' +
    icon('chevron-right', 'chev') + '</a><div class="sc-deps" data-deps="' + esc(s.code) + '"></div></section>'
  );
}

/** A stop card's rows: its first four lines and 全部 N 条线路, or the same shapes while they load. */
function cardRows(code: string): Array<[string, string]> {
  const b = boards.get(code);
  if (!b || (!b.data && !b.failed)) return skeletonFor(code);
  const data = b.data;
  if (!data) return [['err', '<p class="empty small">' + tr(b.missing ? '找不到这个站' : '暂时取不到数据') + '</p>']];
  const now = Date.now() + b.skew;
  const lines = byLine(upcoming(b, now));
  rememberLines(code, lines.length);
  if (!lines.length) return [['none', '<p class="empty small">' + tr('接下来两小时没有车') + '</p>']];
  const rows = lineRows(lines.slice(0, 4), data, now);
  if (lines.length > 4) rows.push(['more', '<a class="more" href="/s/' + esc(code) + '"><span>' + tr('全部 {n} 条线路', { n: lines.length }) + '</span>' + icon('chevron-right', 'chev') + '</a>']);
  return rows;
}

function paintCard(code: string): void {
  for (const box of Array.from(document.querySelectorAll<HTMLElement>('.sc-deps'))) if (box.dataset.deps === code) patchRows(box, cardRows(code));
}

/**
 * The stops whose departures the home page shows: the kept ones (收藏), the nearby ones, and the recent ones while
 * their tab is open.
 */
let recentCards: string[] = [];

function cardCodes(): string[] {
  const home = view.v === 'home';
  return [...new Set([...(home ? favs().map((f) => f.code) : []), ...homeCodes, ...(home && seg === 'recent' ? recentCards : [])])];
}

function paintCards(): void {
  for (const code of cardCodes()) paintCard(code);
  if (view.v === 'home') paintFavLines();
}

async function refreshHome(manual: boolean): Promise<void> {
  await Promise.all(
    cardCodes().map(async (code) => {
      const b = boardOf(code);
      if (manual || !b.data || Date.now() - b.fetched > 20_000) await loadBoard(b, manual);
      paintCard(code);
      fillDirection(code);
    }),
  );
  paintFavLines();
  // The nearby cards waited as placeholders for these departures (see nearWait).
  if (nearWait && view.v === 'home' && !unknownCards(homeCodes)) paintNear();
  if (recentWait && view.v === 'home' && !unknownCards(recentCards)) paintRecent();
  paintNoticeDot();
}

// ---- 收藏: stops and lines kept at the top of the home page, with a star on the stop and line pages

function favs(): Fav[] {
  return parseFavs(readJson<unknown>(FAVS_KEY));
}

function saveFavs(list: Fav[]): void {
  write(FAVS_KEY, list.length ? JSON.stringify(list) : null);
}

/** Above the nearby stops: the kept lines together in one card, a row each, then each kept stop as a card. */
function paintFavs(): void {
  const box = document.getElementById('favs');
  if (!box) return;
  const list = favs();
  const kept = list.filter((f) => !f.route);
  const html = list.length
    ? '<div class="gt">' + tr('收藏') + '</div>' +
      (list.some((f) => f.route) ? '<section class="card"><div id="fav-lines"></div></section>' : '') +
      kept
        .map((f) => {
          const s = ready ? byCode.get(f.code) : undefined;
          return s ? stopCard(s, undefined) : skeletonCard(f.code);
        })
        .join('')
    : '';
  if (setHtml(box, html)) fadeIn(box, 'f');
  paintFavLines();
}

function paintFavLines(): void {
  const box = document.getElementById('fav-lines');
  if (box) patchRows(box, favLineRows());
}

/** A kept line as a row like a stop card's, with its stop's name; it opens the next one, or the stop when none comes. */
function favLineRows(): Array<[string, string]> {
  return favs()
    .filter((f) => f.route)
    .map((f): [string, string] => {
      const key = f.code + '|' + f.route + '|' + f.dest;
      const b = boards.get(f.code);
      if (!b || (!b.data && !b.failed)) return [key, skeletonDeps(1)];
      const name = byCode.get(f.code)?.name ?? f.name;
      if (b.data) {
        const now = Date.now() + b.skew;
        const line = favLine(f, byLine(upcoming(b, now)));
        if (line) return [key, lineRow(line, now, b.data.id, '', false, name)];
      }
      const why = tr(b.data ? '接下来两小时没有车' : '暂时取不到数据');
      return [
        key,
        '<a class="dep" href="/s/' + esc(f.code) + '">' + chip(f.route ?? '', f.color ?? null) +
          '<span class="dest"><span class="to">' + tr('往 {dest}', { dest: esc(f.dest ?? '') }) + '</span><span class="note"><span class="bit">' + esc(name) +
          '</span><span class="bit">' + why + '</span></span></span></a>',
      ];
    });
}

/** What the star on this page keeps: the stop, or on a line page the line at the stop where it is boarded. */
function favHere(): Fav | null {
  if (view.v === 'stop') return { code: stopCode, name: byCode.get(stopCode)?.name ?? tr('站号 {code}', { code: stopCode }) };
  const tp = tripPage;
  const e = tp ? trips.get(tp.trip) : undefined;
  if (view.v !== 'trip' || !tp || !e) return null;
  const at = e.data.stops.find((s) => s.seq === tp.seq);
  if (!at) return null;
  const info = stopInfo(at.id);
  // Where it goes as the stop's own sign says, which is what the stop's rows are grouped by.
  const d = tp.board?.data?.departures.find((x) => x.trip === tp.trip);
  const dest = d ? sign(d.dest, d.via).dest : sign(e.data.dest, e.data.via).dest;
  return { code: info.code, name: info.name, route: e.data.route, dest, color: e.data.color };
}

/** The kept one this page's star stands for. A line is the same line by its stop and number, whatever its sign says. */
function keptHere(f: Fav): Fav | undefined {
  return favs().find((x) => x.code === f.code && (x.route ?? '') === (f.route ?? ''));
}

function starButton(): string {
  return '<button type="button" class="nav-btn act star" id="fav" aria-pressed="false" aria-label="' + tr('收藏') + '" disabled>' + icon('star') + '</button>';
}

function paintStar(): void {
  const b = document.getElementById('fav') as HTMLButtonElement | null;
  if (!b) return;
  const f = favHere();
  const on = !!f && !!keptHere(f);
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  b.disabled = !f;
}

function toggleStar(): void {
  const f = favHere();
  if (!f) return;
  const before = favs();
  const r = toggleFav(before, keptHere(f) ?? f);
  if (r.did === 'full') {
    toast(tr('最多收藏 {n} 个', { n: MAX_FAVS }));
    return;
  }
  saveFavs(r.list);
  paintStar();
  if (r.did === 'added') toast(tr('已收藏，在首页最上面'));
  else {
    toastUndo(tr('已取消收藏'), () => {
      saveFavs(before);
      paintStar();
    });
  }
}

/** The stops looked at last: the first three as cards with their next departures, the rest as rows. */
let recentWait = 0;

function paintRecent(): void {
  const box = document.getElementById('recent');
  if (!box) return;
  const codes = recentCodes();
  let html: string;
  if (!ready && codes.length) {
    recentCards = [];
    html = codes.slice(0, 3).map((code) => skeletonCard(code)).join('') + (codes.length > 3 ? '<div class="card">' + skeletonRows(codes.length - 3) + '</div>' : '');
  } else {
    const spot = here;
    const dist = (s: Stop) => (spot ? metres(spot.lat, spot.lon, s.lat, s.lon) : undefined);
    const list = codes.map((c) => byCode.get(c)).filter((s): s is Stop => !!s);
    const rest = list.slice(3);
    recentCards = list.slice(0, 3).map((s) => s.code);
    // As with the nearby cards (see nearWait): stops without a known number of lines wait together, 3 s at most from
    // when the tab is opened, since their departures are fetched only while it is open.
    const unknown = unknownCards(recentCards);
    const showing = seg === 'recent';
    if (!unknown || !showing) recentWait = 0;
    else if (!recentWait) recentWait = Date.now();
    if (unknown && (!showing || Date.now() - recentWait < 3000)) {
      html = recentCards.map((code) => skeletonCard(code)).join('') + (rest.length ? '<div class="card">' + skeletonRows(rest.length) + '</div>' : '');
      if (showing) {
        window.setTimeout(() => {
          if (view.v === 'home' && recentWait) paintRecent();
        }, 3050 - (Date.now() - recentWait));
      }
    } else {
      html = list.length
        ? list.slice(0, 3).map((s) => stopCard(s, dist(s))).join('') + (rest.length ? '<div class="card">' + rest.map((s) => stopRow(s, dist(s))).join('') + '</div>' : '')
        : '<div class="card"><p class="empty">' + tr('还没有看过的站') + '</p></div>';
    }
  }
  if (setHtml(box, html)) fadeIn(box, 'r');
  paintCards();
  if (seg === 'recent' && recentCards.length) void refreshHome(false);
}

function nearbyNotices(): Array<{ n: Notice; where: string[] }> {
  const map = new Map<string, { n: Notice; where: string[] }>();
  for (const code of homeCodes) {
    const data = boards.get(code)?.data;
    const s = byCode.get(code);
    if (!data) continue;
    for (const n of data.notices) {
      const e = map.get(n.id) ?? { n, where: [] };
      if (s && !e.where.includes(s.name)) e.where.push(s.name);
      map.set(n.id, e);
    }
  }
  return [...map.values()];
}

function paintNoticeDot(): void {
  const dot = document.getElementById('ndot');
  if (dot) dot.hidden = nearbyNotices().length === 0;
}

function paintWeather(): void {
  const box = document.getElementById('wx');
  if (!box) return;
  if (!weather) {
    box.innerHTML = '<span class="wx-t">' + icon('cloud') + '--°</span><small>' + tr('天气') + '</small>';
    return;
  }
  const s = sky(weather.code, weather.day);
  const temp = Math.round(weather.temp);
  box.innerHTML = '<span class="wx-t">' + icon(s.icon) + temp + '°</span><small>' + (s.text || tr('天气')) + '</small>';
  box.setAttribute('aria-label', s.text ? tr('现在 {temp} 度，{sky}', { temp, sky: s.text }) : tr('现在 {temp} 度', { temp }));
}

/** Open-Meteo straight from the phone, for a spot rounded to about a kilometre; kept for 15 minutes. */
async function loadWeather(retry = true): Promise<void> {
  const spot = here ?? lastSpot() ?? CITY;
  const lat = spot.lat.toFixed(2);
  const lon = spot.lon.toFixed(2);
  const key = lat + ',' + lon;
  const kept = weather?.key === key ? weather : readJson<Weather>(WEATHER_KEY);
  if (kept && kept.key === key) {
    weather = kept;
    paintWeather();
    if (Date.now() - kept.at < 15 * MINUTE) return;
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 10_000);
  let ok = false;
  try {
    const res = await fetch(
      'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&current=temperature_2m,weather_code,is_day&timezone=Pacific%2FAuckland',
      { signal: ctrl.signal },
    );
    if (!res.ok) return;
    const c = ((await res.json()) as { current?: { temperature_2m?: unknown; weather_code?: unknown; is_day?: unknown } }).current;
    if (!c || typeof c.temperature_2m !== 'number' || typeof c.weather_code !== 'number') return;
    weather = { key, at: Date.now(), temp: c.temperature_2m, code: c.weather_code, day: c.is_day !== 0 };
    write(WEATHER_KEY, JSON.stringify(weather));
    paintWeather();
    ok = true;
  } catch {
    // No weather: the pill keeps what it had.
  } finally {
    window.clearTimeout(timer);
    // One more try a little later, as long as the home page is still showing.
    if (!ok && retry) {
      window.setTimeout(() => {
        if (view.v === 'home' && !(weather && weather.key === key && Date.now() - weather.at < 15 * MINUTE)) void loadWeather(false);
      }, 20_000);
    }
  }
}

/** Where the phone last said it was, kept on the phone for 30 days. */
function lastSpot(): { lat: number; lon: number; at: number } | null {
  const v = readJson<{ lat?: unknown; lon?: unknown; at?: unknown }>(LAST_KEY);
  if (!v || typeof v.lat !== 'number' || typeof v.lon !== 'number' || typeof v.at !== 'number') return null;
  return Date.now() - v.at > 30 * DAY ? null : { lat: v.lat, lon: v.lon, at: v.at };
}

function setHere(lat: number, lon: number): void {
  here = { lat, lon };
  hereAt = Date.now();
  // Kept to about ten metres, and not more than twice a minute while a journey follows the phone.
  if (hereAt - lastKept < 30_000) return;
  lastKept = hereAt;
  write(LAST_KEY, JSON.stringify({ lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4, at: hereAt }));
}

/** 今天 18:05, 昨天 18:05, or the date for anything older. */
function ago(ms: number): string {
  const now = Date.now();
  if (day(ms) === day(now)) return tr('今天 {time}', { time: clock(ms) });
  if (day(ms) === day(now - DAY)) return tr('昨天 {time}', { time: clock(ms) });
  return day(ms);
}

/** The last position as somewhere to start a route, named after the stop beside it if there is one. */
function lastStart(): { spot: Spot; meta: string } | null {
  const last = lastSpot();
  if (!last) return null;
  const near = ready ? nearby(stops, last.lat, last.lon, 1, 400)[0]?.stop.name : undefined;
  const when = ago(last.at);
  return {
    spot: { name: near ? tr('{near} 附近', { near }) : tr('上次的位置'), sub: near ? tr('上次的位置') + ' · ' + when : when, lat: last.lat, lon: last.lon },
    meta: near ? tr('{near} 附近', { near }) + ' · ' + when : when,
  };
}

function locate(auto: boolean): void {
  if (!('geolocation' in navigator)) {
    if (!auto) toast(tr('这个浏览器不能定位，可以直接搜索'));
    return;
  }
  locating = true;
  if (view.v === 'home') paintNear();
  if (view.v === 'notices') paintNoticeList();
  if (view.v === 'plans') paintPlans();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      locating = false;
      setHere(pos.coords.latitude, pos.coords.longitude);
      write(GEO_KEY, '1');
      if (view.v === 'home') {
        paintNear();
        paintResults();
        paintRecent();
        void loadWeather();
      }
      if (view.v === 'notices') void ensureHome().then(paintNoticeList);
      if (view.v === 'place') paintPlace(view.zh);
      if (view.v === 'plans' || view.v === 'plan') void loadPlans(false);
    },
    (err) => {
      locating = false;
      if (err.code === 1) write(GEO_KEY, '0');
      if (view.v === 'home') paintNear();
      if (view.v === 'notices') paintNoticeList();
      if (view.v === 'place') paintPlace(view.zh);
      if (view.v === 'plans') paintPlans();
      else if (view.v === 'plan') afterPlans(view);
      if (!auto) toast(tr(err.code === 1 ? (WECHAT ? '请允许微信使用位置' : '没有定位权限，可以直接搜索') : '定位没有成功，可以直接搜索'));
    },
    { enableHighAccuracy: true, timeout: 12_000, maximumAge: MINUTE },
  );
}

// ---- notices near here

function renderNotices(): void {
  document.title = tr('公告') + ' · ' + APP;
  root.innerHTML = header(tr('公告')) + '<div class="page"><div id="n-head"></div><div id="n-body"></div><div id="n-wide"></div></div>';
  homeCodes = baseCodes(basis());
  paintNoticeList();
  if (!here && !locating && read(GEO_KEY) === '1') locate(true);
  void ensureHome().then(paintNoticeList);
}

async function ensureHome(): Promise<void> {
  if (!ready) return;
  homeCodes = baseCodes(basis());
  if (homeCodes.length) await refreshHome(false);
}

function paintNoticeList(): void {
  const body = document.getElementById('n-body');
  const region = document.getElementById('n-wide');
  if (!body || !region) return;
  const base = basis();
  // Each part is drawn again only when it changed, so a notice opened to read stays open.
  setHtml(document.getElementById('n-head'), nearHead(base));
  let settled = true;
  let near: string[] = [];
  if (!base) setHtml(body, locateRow(tr('显示附近站点的通知')));
  else {
    const list = nearbyNotices();
    settled = ready && !homeCodes.some((c) => {
      const b = boards.get(c);
      return !b || (!b.data && !b.failed);
    });
    near = list.map((x) => x.n.id);
    const none = tr(base.kind === 'recent' ? '这几个站现在没有通知' : '附近站点现在没有通知');
    setHtml(body, '<div class="card">' + (list.length ? list.map((x) => noticeRow(x.n, x.where)).join('') : settled ? '<p class="empty">' + none + '</p>' : skeletonRows(3)) + '</div>');
  }
  // What is happening across the region comes under the notices near here once those are all in, so it never
  // pushes them down.
  if (!settled) return;
  void loadWide();
  const list = wide.list?.filter((n) => !near.includes(n.id));
  const first = !region.dataset.html;
  const html =
    '<div class="gt">' + tr('全奥克兰') + '</div><div class="card">' +
    (list ? list.map((n) => noticeRow(n)).join('') || '<p class="empty">' + tr('近期没有火车和渡轮的停运或调整') + '</p>' : wide.failed ? '<p class="empty">' + tr('通知暂时取不到') + '</p>' : skeletonRows(3)) +
    '</div>';
  if (setHtml(region, html) && first && base) region.classList.add('appear');
}

/** The notices of the whole region: trains, ferries and the bus changes across many routes. */
let wide: { list: Notice[] | null; tried: number; failed: boolean } = { list: null, tried: 0, failed: false };
let wideBusy = false;

async function loadWide(): Promise<void> {
  // Every 5 minutes at most (the site shares them that long), and 30 seconds after a failure.
  if (wideBusy || Date.now() - wide.tried < (wide.failed ? 30_000 : 5 * MINUTE)) return;
  wideBusy = true;
  wide.tried = Date.now();
  try {
    const res = await fetch('/api/notices');
    if (!res.ok) throw new Error('notices ' + res.status);
    const body = (await res.json()) as { notices?: Notice[] };
    wide = { list: Array.isArray(body.notices) ? body.notices : [], tried: wide.tried, failed: false };
  } catch {
    wide.failed = true;
  } finally {
    wideBusy = false;
  }
  if (view.v === 'notices') paintNoticeList();
}

// ---- a place

function renderPlace(zh: string): void {
  const p = places.find((x) => x.zh === zh);
  const name = p ? placeName(p) : zh;
  document.title = name + ' · ' + APP;
  root.innerHTML = header(esc(name)) + '<section class="top"><div class="top-in"><p class="sub" id="sub"></p></div></section><div class="page"><section class="card" id="list"></section></div>';
  // A phone that shares where it is gets the stops by distance however it came here. The list waits a moment for
  // the position, so it is drawn once in that order instead of reordering under the finger.
  placeWait = 0;
  if (!here && (locating || read(GEO_KEY) === '1')) {
    placeWait = Date.now() + 2500;
    if (!locating) locate(true);
    window.setTimeout(() => {
      if (view.v === 'place' && view.zh === zh) paintPlace(zh);
    }, 2600);
  }
  paintPlace(zh);
}

let placeWait = 0;

function paintPlace(zh: string): void {
  const p = places.find((x) => x.zh === zh);
  const box = document.getElementById('list');
  const sub = document.getElementById('sub');
  if (!box || !sub) return;
  if (!p) {
    box.innerHTML = '<p class="empty">' + tr('没有找到这个地名') + '</p>';
    return;
  }
  if (!ready || (locating && Date.now() < placeWait)) {
    sub.textContent = placeSub(p);
    if (!box.querySelector('[data-k]')) box.innerHTML = skeletonRows(6);
    return;
  }
  const spot = here;
  const list = placeStops(stops, p).map((s) => ({ s, d: spot ? metres(spot.lat, spot.lon, s.lat, s.lon) : undefined }));
  if (spot) list.sort((a, b) => (a.d ?? 0) - (b.d ?? 0));
  const twin = twins(list.map((x) => x.s));
  sub.textContent = [placeSub(p), tr('{n} 站', { n: list.length })].filter(Boolean).join(' · ');
  patchRows(box, list.length ? list.map((x): [string, string] => [x.s.code, stopRow(x.s, x.d, p.zh, twin.has(x.s.code))]) : [['none', '<p class="empty">' + tr('没有找到站') + '</p>']]);
  lookDirections(knownDirections(box));
}

// ---- a stop

function renderStop(code: string): void {
  stopCode = code;
  remember(code);
  // As many rows as the stop had last time; the departures' notices come below them.
  const rows = Math.min(Math.max(counts().get(code) ?? 6, 1), 8);
  root.innerHTML =
    header('<span id="ttl-text"></span>', starButton() + REFRESH) +
    '<section class="top"><div class="top-in subrow"><p class="sub one" id="sub"></p><button type="button" class="nlink" id="nlink" data-jump="notices" hidden></button></div></section>' +
    '<div class="page"><section class="card"><div class="dep-head"><span id="dep-n"><span class="sk"></span></span><span id="dep-upd"></span></div>' +
    '<div id="deps">' + skeletonDeps(rows) + '</div></section><section class="card" id="notices" hidden></section></div>';
  paintStopHead();
  paintStop();
  paintStar();
  void loadStop(false);
  every(30_000, () => {
    if (!document.hidden && Date.now() - lastInput < 10 * MINUTE) void loadStop(false);
  });
  every(15_000, () => {
    if (!document.hidden) paintStop();
  });
}

async function loadStop(manual: boolean): Promise<void> {
  const code = stopCode;
  const b = boardOf(code);
  const button = document.getElementById('refresh');
  button?.classList.add('busy');
  await loadBoard(b, manual);
  window.setTimeout(() => button?.classList.remove('busy'), 300);
  if (stopCode !== code) return;
  paintStop();
  paintStopHead();
}

function paintStopHead(): void {
  const code = stopCode;
  if (!code) return;
  const s = byCode.get(code);
  const title = s ? s.name : tr('站号 {code}', { code });
  document.title = title + ' · ' + APP;
  setText('ttl-text', title);
  paintStar();
  const sub = document.getElementById('sub');
  if (!sub) return;
  const bits: string[] = [];
  if (s) bits.push(esc(stopMeta(s)));
  if (s && s.parent >= 0) {
    const p = stops[s.parent];
    bits.push('<a href="/s/' + esc(p.code) + '">' + esc(p.name) + '</a>');
  }
  setHtml(sub, bits.map((b) => '<span class="nb">' + b + '</span>').join(' · '));
}

/** Sets a text that starts out as a placeholder bar. */
function setLabel(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el && (el.childElementCount || el.textContent !== text)) el.textContent = text;
}

function paintStop(): void {
  const b = boards.get(stopCode);
  const box = document.getElementById('deps');
  if (!b || !box) return;
  const data = b.data;
  if (!data) {
    if (!b.failed) return;
    setLabel('dep-n', '');
    patchRows(box, [[b.missing ? 'missing' : 'err', '<p class="empty">' + (b.missing ? tr('找不到这个站') : tr('暂时取不到数据') + '<br><button type="button" class="link" data-retry>' + tr('重试') + '</button>') + '</p>']]);
    return;
  }
  // A station's departures name their platforms, which come with the stop list. On a first visit the list can come
  // after the departures, so the placeholder stays a few seconds for it instead of the platforms pushing in later.
  const wait = 4000 - (Date.now() - b.fetched);
  if (!ready && wait > 0 && data.departures.some((d) => d.stop !== data.id)) {
    window.setTimeout(paintStop, wait);
    return;
  }
  // The departures come where their placeholder was; the notices go below them, and the line under the name leads
  // to them (one notice in a few words), so nothing already on the screen moves when they come. The lines a notice
  // names say so on their rows.
  const link = document.getElementById('nlink');
  if (link) {
    link.hidden = !data.notices.length;
    setHtml(link, icon('triangle-alert') + '<span>' + esc(data.notices.length === 1 ? gist(data.notices[0]) : tr('{n} 条通知', { n: data.notices.length })) + '</span>');
  }
  const notices = document.getElementById('notices') as HTMLElement;
  const key = data.notices.map((n) => n.id + (n.zh ? '+' : '-')).join(',');
  // Notices opened to read stay open across refreshes.
  if (notices.dataset.key !== key) {
    notices.dataset.key = key;
    notices.hidden = data.notices.length === 0;
    notices.innerHTML = data.notices.map((n) => noticeRow(n)).join('');
  }
  const now = Date.now() + b.skew;
  const lines = byLine(upcoming(b, now));
  rememberLines(stopCode, lines.length);
  setLabel('dep-n', lines.length ? tr('{n} 条线路', { n: lines.length }) : '');
  setText('dep-upd', tr('{time} 更新', { time: clock(data.now) }));
  patchRows(box, lines.length ? lineRows(lines, data, now) : [['none', '<p class="empty">' + tr('接下来两小时没有车') + '</p>']]);
}

// ---- a trip: waiting for it at a stop, or riding it to a stop

function renderTrip(v: TripView): void {
  tripPage = { trip: v.trip, seq: v.seq, dest: v.dest, strip: null, track: null, board: null, message: '' };
  document.title = APP;
  // This page says what a reminder's banner about the trip says.
  if (bannerTarget?.v === 'trip' && bannerTarget.trip === v.trip) hideBanner();
  root.innerHTML =
    header('<span class="chip sk-chip" id="t-chip"></span><span class="roll" id="t-dest"></span>', starButton() + REFRESH) +
    '<section class="top"><div class="top-in" id="t-top">' + (v.dest === null ? waitTop() : rideTop()) + '</div></section>' +
    '<div class="page"><section class="card" id="t-card"><div class="strip-head"><span id="s-left"></span><span id="s-upd"></span></div>' +
    '<div class="strip" id="strip">' + skeletonStrip(10) + '</div></section></div>' +
    '<div class="actions"><div class="actions-in" id="actions">' + actionsShape(v) + '</div></div>';
  if (tripGone.has(v.trip)) {
    tripMessage(tr('找不到这班车，可能已经开完了'));
    return;
  }
  if (trips.has(v.trip)) {
    paintTrip(true);
    maybeDeps();
  }
  void refreshTrip(v.trip, false);
}

function waitTop(): string {
  return (
    '<div class="at" id="w-at"><span class="sk w60"></span></div>' +
    '<div class="when" id="w-big"><span class="pre" id="w-pre" hidden>' + tr('约') + '</span><span class="num roll" id="w-num"></span><span class="unit roll" id="w-unit"></span>' +
    '<span class="left roll" id="w-left"></span></div>' +
    '<div class="sub2 roll" id="w-next"></div>'
  );
}

/**
 * A ride: until the vehicle gets to the stop, the same as the line page; on board, the next stop. The two lie in the
 * same place and the taller sets the height, so getting on moves nothing. Below them the ride, with where it ends.
 */
function rideTop(): string {
  return (
    '<div class="rhead"><div id="r-wait">' + waitTop() + '</div>' +
    '<div class="off" id="r-ride"><div class="prev"><span class="pi" id="r-pi"></span><span class="roll" id="r-prev"></span></div><div class="nlabel" id="r-label"></div>' +
    '<div class="nname roll" id="r-next"></div><div class="nsub roll" id="r-sub"></div></div></div>' +
    '<div class="track" id="track"></div><div class="rdest" id="r-dest"><span class="sk w60"></span></div>' +
    '<div class="remain"><span class="roll" id="r-left"></span><span class="roll" id="r-min"></span></div>'
  );
}

function tripMessage(text: string): void {
  if (!tripPage) return;
  tripPage.message = text;
  const top = document.getElementById('t-top');
  const card = document.getElementById('t-card');
  const actions = document.getElementById('actions');
  if (top) top.innerHTML = '<p class="empty">' + esc(text) + '</p>';
  if (card) card.hidden = true;
  if (actions) actions.innerHTML = '<button type="button" class="btn secondary" data-back>' + icon('chevron-left') + '<span>' + tr('返回') + '</span></button>';
}

function refreshTrip(id: string, manual: boolean): Promise<void> {
  const pending = tripPending.get(id);
  if (pending) return pending;
  const run = loadTrip(id, manual).finally(() => tripPending.delete(id));
  tripPending.set(id, run);
  return run;
}

async function loadTrip(id: string, manual: boolean): Promise<void> {
  if (tripBusy.has(id) || tripGone.has(id)) return;
  tripBusy.add(id);
  const button = manual ? document.getElementById('refresh') : null;
  button?.classList.add('busy');
  // A stalled connection gives up after 10 seconds, so a reminder waiting for fresh data is not held up for long.
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), 10_000);
  try {
    const res = await fetch('/api/trip?id=' + encodeURIComponent(id), { cache: 'no-store', signal: stop.signal });
    if (res.status === 404 || res.status === 400) {
      // A trip that was there a moment ago gets a few more tries before it counts as gone.
      const misses = (tripMisses.get(id) ?? 0) + 1;
      tripMisses.set(id, misses);
      if (res.status === 400 || misses >= 3 || !trips.has(id)) tripLost(id);
      else tripFailed.set(id, Date.now());
      return;
    }
    if (await pausedAnswer(res)) {
      tripFailed.set(id, Date.now());
      if (tripPage?.trip === id && !trips.has(id)) tripMessage(tr('暂时取不到这班车的数据'));
      return;
    }
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as TripData;
    if (data.paused) notePaused();
    tripMisses.delete(id);
    const held = trips.get(id)?.data;
    // No report this time, because AT's feed did not answer or had nothing new: keep the last real one for a while
    // rather than fall back to the timetable and lose where the vehicle was.
    if (!data.live && !data.cancelled && held?.live && (data.feed === false || data.now - (held.live.ts ?? 0) < 15 * MINUTE)) data.live = held.live;
    data.hint = data.live?.delay ?? held?.live?.delay ?? held?.hint ?? 0;
    trips.set(id, { data, skew: data.now - Date.now(), fetched: Date.now() });
    tripFailed.delete(id);
    if (tripPage?.trip === id) {
      if (tripPage.message) render(view);
      else {
        paintTrip(false);
        maybeDeps();
      }
    }
    if (watch?.trip === id) checkWatch();
    if (view.v === 'plans') paintPlans();
    else if (view.v === 'plan') paintPlanLive();
    if (journey) advanceJourney();
  } catch {
    tripFailed.set(id, Date.now());
    if (manual) toast(tr('网络不稳定，请稍后再试'));
    else if (tripPage?.trip === id && !trips.has(id)) tripMessage(tr('暂时取不到这班车的数据'));
  } finally {
    window.clearTimeout(timer);
    tripBusy.delete(id);
    if (button) window.setTimeout(() => button.classList.remove('busy'), 300);
  }
}

function tripLost(id: string): void {
  tripGone.add(id);
  if (tripPage?.trip === id) tripMessage(tr('找不到这班车，可能已经开完了'));
  if (watch?.trip === id) {
    const e = trips.get(id);
    if (e) alertEnd(e.data, tr('找不到这班车了'), lineName(e.data.route, e.data.type) + ' · ' + tr('提醒已关闭'));
    endWatch();
  }
}

function paintTrip(first = false): void {
  const tp = tripPage;
  if (!tp || tp.message) return;
  const e = trips.get(tp.trip);
  if (!e) return;
  const t = e.data;
  const now = Date.now() + e.skew;
  const board = t.stops.findIndex((s) => s.seq === tp.seq);
  const dest = tp.dest === null ? -1 : t.stops.findIndex((s) => s.seq === tp.dest);
  if (board < 0 || (tp.dest !== null && dest <= board)) {
    tripMessage(tr('这班车不经过这个站'));
    return;
  }
  const p = progress(t, now);
  const was = instant;
  instant = first;
  const c = document.getElementById('t-chip');
  if (c?.classList.contains('sk-chip')) c.outerHTML = chip(t.route, t.color, 't-chip');
  roll('t-dest', tr('往 {dest}', { dest: t.dest }));
  document.title = lineName(t.route, t.type) + ' ' + tr('往 {dest}', { dest: t.dest }) + ' · ' + APP;
  paintStar();
  if (dest < 0) paintWait(t, p, board, now);
  else paintRide(t, p, board, dest, now);
  paintStrip(t, p, board, dest, e.fetched, now);
  paintActions(t, p, board, dest);
  instant = was;
}

/** How soon the vehicle gets somewhere; with arrive, said as an arrival ("约 3 分钟后到"). */
function soon(at: number, now: number, arrive: boolean): string {
  const m = Math.round((at - now) / MINUTE);
  if (m <= 0) return tr('即将到站');
  if (m >= 60) return arrive ? tr('{time} 到', { time: clock(at) }) : clock(at);
  return arrive ? tr('约 {n} 分钟后到', { n: m }) : tr('约 {n} 分钟', { n: m });
}

function paintWait(t: TripData, p: Progress, board: number, now: number): void {
  const at = stopInfo(t.stops[board].id);
  const where = at.platform ? tr('在 {stop} {p} 站台上车', { stop: at.name, p: at.platform }) : tr('在 {stop} 上车', { stop: at.name });
  setText('w-at', where + (p.live || t.cancelled ? '' : ' · ' + tr('按时刻表')));
  const origin = board === 0;
  // A position AT reported a while ago: the time is only a guess, and how old the position is says why.
  const old = staleness(t, p, now);
  let num = '';
  let unit = '';
  let left = '';
  let word = true;
  if (t.cancelled) num = tr('已取消');
  else if (p.started && p.at > board + 0.02) num = tr('已开走');
  else if (p.started && p.reached === board) num = tr('已到站');
  else {
    const when = eta(t, p, board, now);
    const mins = Math.round((when - now) / MINUTE);
    if (mins <= 0) num = tr(origin ? '即将发车' : '即将到站');
    else {
      word = false;
      num = mins >= 60 ? clock(when) : String(mins);
      unit = mins >= 60 ? (origin ? tx('unit', '发车') : tx('unit', '到站')) : tr(origin ? '分钟后发车' : '分钟');
      if (!origin) left = old ? tr('位置 {n} 分钟前', { n: old }) : tr('还有 {n} 站', { n: board - p.reached });
    }
  }
  document.getElementById('w-big')?.classList.toggle('word', word);
  const pre = document.getElementById('w-pre');
  if (pre) pre.hidden = word || !old;
  document.getElementById('w-left')?.classList.toggle('hot', old > 0);
  roll('w-num', num);
  roll('w-unit', unit);
  roll('w-left', left);
  const next = nextOne(t, p, board, now);
  roll('w-next', next.text);
  document.getElementById('w-next')?.classList.toggle('hot', next.last);
}

/** The next vehicle on the same route after this one, from the stop's departures; or that this is the last one. */
function nextOne(t: TripData, p: Progress, board: number, now: number): { text: string; last: boolean } {
  const b = tripPage?.board;
  if (!b?.data) return { text: '', last: false };
  if (b.data.departures.some((d) => d.trip === t.trip && d.last)) return { text: tr('这是末班车'), last: true };
  const mine = eta(t, p, board, now);
  const later = b.data.departures.filter((d) => d.trip !== t.trip && !d.cancelled && d.route === t.route && d.at > mine + 30_000);
  const n = later.find((d) => d.dest === t.dest) ?? later[0];
  if (!n) return { text: '', last: false };
  const mins = Math.round((n.at - (Date.now() + b.skew)) / MINUTE);
  return { text: mins >= 60 ? tr('下一辆 {time}', { time: clock(n.at) }) : tr('下一辆约 {n} 分钟', { n: Math.max(1, mins) }), last: false };
}

function maybeDeps(): void {
  const tp = tripPage;
  const e = tp ? trips.get(tp.trip) : undefined;
  if (!tp || !e || tp.message) return;
  const board = e.data.stops.findIndex((s) => s.seq === tp.seq);
  const s = board >= 0 ? byId.get(e.data.stops[board].id) : undefined;
  if (!s) return;
  // The next vehicle matters while waiting; on board, a ride page has no use for it.
  const p = progress(e.data, Date.now() + e.skew);
  if (tp.dest !== null && p.started && p.reached >= board) return;
  const b = boardOf(s.code);
  const fresh = tp.board !== b;
  tp.board = b;
  // A stop already in hand (its page was open a moment ago) gives the next bus now rather than at the next tick.
  if (fresh && b.data) paintTrip();
  if (b.loading || Date.now() - b.tried < 120_000) return;
  // Like the trip itself: only while someone is looking, unless a reminder is on.
  if (watch?.trip !== tp.trip && Date.now() - lastInput > 10 * MINUTE) return;
  void loadBoard(b, false).then(() => {
    if (tripPage === tp) paintTrip();
  });
}

function paintRide(t: TripData, p: Progress, board: number, dest: number, now: number): void {
  const waiting = t.cancelled || !p.started || p.reached < board;
  const wait = document.getElementById('r-wait');
  const ride = document.getElementById('r-ride');
  if (wait && ride) {
    // Getting on: the on-board view fades in once where the waiting one was.
    if (!waiting && !instant && ride.classList.contains('off')) ride.classList.add('appear');
    wait.classList.toggle('off', !waiting);
    ride.classList.toggle('off', waiting);
  }
  const to = stopInfo(t.stops[dest].id);
  setText('r-dest', tr('下车 {stop}', { stop: to.name + (to.gloss ? ' · ' + to.gloss : '') }));
  let left = '';
  let mins = '';
  if (waiting) {
    paintWait(t, p, board, now);
    if (!t.cancelled) {
      left = tr('上车后坐 {n} 站', { n: dest - board });
      mins = tr('约 {n} 分钟', { n: Math.max(1, Math.round((t.stops[dest].at - t.stops[board].at) / MINUTE)) });
    }
  } else {
    paintOnBoard(t, p, board, dest, now);
    if (p.reached < dest) {
      left = tr('还有 {n} 站下车', { n: dest - p.reached });
      mins = soon(eta(t, p, dest, now), now, false);
    }
  }
  roll('r-left', left);
  roll('r-min', mins);
  paintTrack(t, p, board, dest, waiting);
}

/** On board: the stop just passed, the next one and when the vehicle gets there; at the end, the stop to get off. */
function paintOnBoard(t: TripData, p: Progress, board: number, dest: number, now: number): void {
  const old = staleness(t, p, now);
  let mark = 'check';
  let prev = '';
  let label = '';
  let stop = dest;
  let when = '';
  if (p.reached >= dest) {
    mark = 'circle-check';
    prev = tr('已到站');
    label = tr('请下车');
  } else {
    stop = p.reached + 1;
    label = tr(stop === dest ? '下一站下车' : '下一站');
    when = soon(eta(t, p, stop, now), now, true);
    if (old) {
      mark = 'clock';
      prev = tr('位置 {n} 分钟前', { n: old });
    } else if (p.reached === board && p.at === board) prev = tx('boarded', '在 {stop} 上车', { stop: stopInfo(t.stops[board].id).name });
    else prev = tr('刚过 {stop}', { stop: stopInfo(t.stops[p.reached].id).name });
  }
  const info = stopInfo(t.stops[stop].id);
  const pi = document.getElementById('r-pi');
  if (pi && pi.dataset.icon !== mark) {
    pi.innerHTML = icon(mark);
    pi.dataset.icon = mark;
  }
  pi?.parentElement?.classList.toggle('hot', old > 0);
  roll('r-prev', prev);
  const lab = document.getElementById('r-label');
  if (lab) {
    lab.textContent = label;
    lab.classList.toggle('hot', stop === dest);
  }
  roll('r-next', info.name);
  fitName('r-next', info.name);
  roll('r-sub', info.gloss && when ? info.gloss + ' · ' + when : info.gloss || when);
}

const ruler = document.createElement('canvas').getContext('2d');

/** A long stop name gets a smaller size instead of a second line, so nothing below it moves as the stops go by. */
function fitName(id: string, name: string): void {
  const el = document.getElementById(id);
  if (!el || !ruler || el.dataset.fit === name) return;
  el.dataset.fit = name;
  const room = el.clientWidth - 2;
  const fits = () => {
    const cs = getComputedStyle(el);
    ruler.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    return ruler.measureText(name).width <= room;
  };
  el.classList.remove('long', 'longer');
  if (fits()) return;
  el.classList.add('long');
  if (fits()) return;
  el.classList.replace('long', 'longer');
}

function paintTrack(t: TripData, p: Progress, board: number, dest: number, waiting: boolean): void {
  const tp = tripPage;
  const box = document.getElementById('track');
  if (!tp || !box) return;
  // Until the vehicle gets to the stop to get on, all of the ride is still ahead and the vehicle is not on it.
  box.classList.toggle('before', waiting);
  box.classList.toggle('off', t.cancelled);
  const key = t.trip + ':' + board + ':' + dest;
  if (!tp.track || tp.track.key !== key) {
    const n = dest - board;
    let html = '<span class="base"></span><span class="fill"></span>';
    for (let k = 1; k < n; k++) html += '<i class="tk" style="left:' + ((k / n) * 100).toFixed(3) + '%"></i>';
    box.innerHTML = html + '<span class="end"></span><span class="mover"><span class="bus">' + icon(modeIcon(t.type)) + '</span></span>';
    tp.track = {
      key,
      board,
      dest,
      box,
      mover: box.querySelector('.mover') as HTMLElement,
      done: box.querySelector('.fill') as HTMLElement,
      ticks: Array.from(box.querySelectorAll<HTMLElement>('.tk')),
    };
    placeTrack(tp.track, p, true);
  } else {
    placeTrack(tp.track, p, instant);
  }
}

function placeTrack(tr: Track, p: Progress, skip: boolean): void {
  const f = Math.max(0, Math.min(1, (p.at - tr.board) / (tr.dest - tr.board)));
  withoutTransition([tr.mover, tr.done], skip, () => {
    // The mover has no width, so a moved bus never makes the page wider than the screen.
    tr.mover.style.transform = 'translateX(' + (f * tr.box.clientWidth).toFixed(1) + 'px)';
    tr.done.style.transform = 'scaleX(' + f.toFixed(4) + ')';
    tr.ticks.forEach((el, k) => el.classList.toggle('past', tr.board + k + 1 <= p.at));
  });
}

function paintStrip(t: TripData, p: Progress, board: number, dest: number, fetched: number, now: number): void {
  const tp = tripPage;
  const box = document.getElementById('strip');
  if (!tp || !box) return;
  const want = stripRows(t.stops.length, p, board, dest);
  // The names come with the stop list, so the rows are drawn again once it is there.
  const key = want.key + (ready ? '' : ' unnamed');
  let strip = tp.strip;
  if (strip && strip.key === key) {
    // A folded row can say where the vehicle is, so its words follow it.
    const s = strip;
    s.rows.forEach((row, k) => {
      if ('i' in row) return;
      const text = foldText(t, p, row, board, dest);
      if (s.items[k].textContent !== text) s.items[k].textContent = text;
    });
    placeStrip(s, p, instant);
  } else {
    strip = buildStrip(box, t, p, want.rows, want.focus, board, dest, key);
    tp.strip = strip;
    placeStrip(strip, p, true);
  }
  strip.bus.hidden = t.cancelled;
  setText('s-left', tr('全程 {n} 站', { n: t.stops.length }));
  const reported = t.live?.ts ?? null;
  setText(
    's-upd',
    t.cancelled
      ? tr('已取消')
      : t.paused
        ? tr('实时数据暂停')
        : !p.live
          ? tr('按时刻表')
        : reported && now - reported > 3 * MINUTE
          ? tr('{time} 的位置', { time: clock(reported) })
          : tr('{time} 更新', { time: clock(fetched) }),
  );
}

/** The words of a folded row: what its stops are to the rider, or for the first ones, where the vehicle is. */
function foldText(t: TripData, p: Progress, row: { a: number; b: number }, board: number, dest: number): string {
  const last = t.stops.length - 1;
  const name = (i: number) => stopInfo(t.stops[i].id).name;
  const n = row.b - row.a + 1;
  if (row.a > 0) return row.b === last ? tr('再往后 {n} 站到终点 {stop}', { n, stop: name(last) }) : tr('中间还有 {n} 站', { n });
  if (dest >= 0 && row.b >= board) return row.b > board ? tr('上车后已过 {n} 站', { n: row.b - board }) : tr('在 {stop} 上车', { stop: name(board) });
  if (!p.started) return tr('车还没从 {stop} 发车', { stop: name(0) });
  if (p.at < row.b + 1) return tr('车还有 {n} 站到 {stop}', { n: board - p.reached, stop: name(board) });
  return tr('已过 {n} 站 · {stop} 发车', { n, stop: name(0) });
}

function buildStrip(box: HTMLElement, t: TripData, p: Progress, rows: Row[], focus: number, board: number, dest: number, key: string): Strip {
  const waiting = !p.started || p.reached < board;
  const parts = ['<span class="rail"></span><span class="run"></span><ol>'];
  for (const row of rows) {
    if (!('i' in row)) {
      parts.push('<li class="edge">' + esc(foldText(t, p, row, board, dest)) + '</li>');
      continue;
    }
    const i = row.i;
    const info = stopInfo(t.stops[i].id);
    // The rider's own stops: where they get on while waiting for it, and the one the page is about.
    const own = i === focus || (i === board && waiting);
    const side = i === focus ? tr(dest < 0 ? '在这上车' : '在这下车') : i === board ? tr(waiting ? '在这上车' : '上车') : '';
    parts.push(
      '<li class="sr' + (own ? ' focus' : '') + '"><span class="node"></span><span class="t"><span class="nm">' + esc(info.name) + '</span>' +
        (info.gloss ? '<small>' + esc(info.gloss) + '</small>' : '') + '</span>' + (side ? '<span class="side">' + side + '</span>' : '') + '</li>',
    );
  }
  parts.push('</ol><span class="bus">' + icon(modeIcon(t.type)) + '</span>');
  box.innerHTML = parts.join('');
  return {
    key,
    focus,
    last: t.stops.length - 1,
    rows,
    items: Array.from(box.querySelectorAll<HTMLElement>('li')),
    bus: box.querySelector('.bus') as HTMLElement,
    rail: box.querySelector('.rail') as HTMLElement,
    run: box.querySelector('.run') as HTMLElement,
  };
}

function placeStrip(s: Strip, p: Progress, skip: boolean): void {
  const mid = (el: HTMLElement) => el.offsetTop + el.offsetHeight / 2;
  // Measured every time: rows grow with large text.
  const centers = s.items.map(mid);
  // Where stop i is drawn: on its own row, or on the folded row it is in.
  const yOf = (i: number): number => centers[s.rows.findIndex((r) => ('i' in r ? r.i === i : r.a <= i && i <= r.b))];
  s.rail.style.top = centers[0] + 'px';
  s.rail.style.height = centers[centers.length - 1] - centers[0] + 'px';
  const fy = yOf(s.focus);
  s.run.style.height = fy + 'px';
  const i = Math.floor(p.at);
  const by = yOf(i) + (yOf(Math.min(i + 1, s.last)) - yOf(i)) * (p.at - i);
  withoutTransition([s.bus, s.run], skip, () => {
    s.bus.style.transform = 'translateY(' + (by - s.bus.offsetHeight / 2).toFixed(1) + 'px)';
    s.run.style.transform = 'scaleY(' + (by < fy ? (fy - by) / fy : 0).toFixed(4) + ')';
    s.rows.forEach((row, k) => {
      if (!('i' in row)) return;
      s.items[k].classList.toggle('passed', row.i < p.at - 0.01);
      s.items[k].classList.toggle('ahead', row.i > p.at && row.i < s.focus);
    });
  });
}

function paintActions(t: TripData, p: Progress, board: number, dest: number): void {
  const box = document.getElementById('actions');
  if (!box) return;
  const w = watch && watch.trip === t.trip && watch.board === t.stops[board].seq ? watch : null;
  let html: string;
  if (dest < 0) {
    const gone = t.cancelled || (p.started && p.at > board + 0.02);
    const origin = board === 0;
    html =
      '<button type="button" class="btn secondary" id="pick"' + (gone ? ' disabled' : '') + '>' + icon('bell-ring') + '<span>' + tr('下车提醒') + '</span></button>' +
      (w?.arrive
        ? '<button type="button" class="btn on" id="arrive">' + icon('check') + '<span>' + (origin ? tx('button', '发车提醒已开') : tx('button', '到站提醒已开')) + '</span></button>'
        : '<button type="button" class="btn primary" id="arrive"' + (gone ? ' disabled' : '') + '>' + icon('bell') + '<span>' + tr(origin ? '发车提醒' : '到站提醒') + '</span></button>');
  } else if (t.cancelled) {
    html = '<div class="status hot">' + icon('triangle-alert') + '<span>' + tr('这班车已取消') + '</span></div><button type="button" class="btn secondary small" data-back>' + tr('返回') + '</button>';
  } else if (p.reached >= dest) {
    html =
      '<div class="status on">' + icon('circle-check') + '<span>' + tr('已到 {stop}', { stop: esc(stopInfo(t.stops[dest].id).name) }) + '</span></div>' +
      '<button type="button" class="btn primary small" id="done">' + tr('完成') + '</button>';
  } else html = getoffBar(!!w && w.getoff && w.dest === t.stops[dest].seq, true);
  if (box.dataset.html !== html) {
    box.innerHTML = html;
    box.dataset.html = html;
  }
}

/** A ride's bar: whether the get-off reminder is on, and the button that changes it, greyed out until the trip loads. */
function getoffBar(on: boolean, live: boolean): string {
  const button = (cls: string, id: string, label: string) =>
    '<button type="button" class="btn ' + cls + ' small"' + (live ? ' id="' + id + '"' : ' disabled') + '>' + label + '</button>';
  return on
    ? '<div class="status on">' + icon('bell-ring') + '<span>' + tr('下车提醒已开 · 提前 {n} 站', { n: settings.getoff }) + '</span></div>' + button('secondary', 'edit', tr('修改'))
    : '<div class="status">' + icon('bell-off') + '<span>' + tr('下车提醒已关') + '</span></div>' + button('primary', 'getoff-on', tr('打开'));
}

/** The action bar while the trip loads: greyed out, in the shape it will have and with the reminders as they are. */
function actionsShape(v: TripView): string {
  const w = watch && watch.trip === v.trip && watch.board === v.seq ? watch : null;
  if (v.dest !== null) return getoffBar(!!w && w.getoff && w.dest === v.dest, false);
  return (
    '<button type="button" class="btn secondary" disabled>' + icon('bell-ring') + '<span>' + tr('下车提醒') + '</span></button>' +
    (w?.arrive
      ? '<button type="button" class="btn on" disabled>' + icon('check') + '<span>' + tx('button', '到站提醒已开') + '</span></button>'
      : '<button type="button" class="btn primary" disabled>' + icon('bell') + '<span>' + tr('到站提醒') + '</span></button>')
  );
}

// ---- reminders

function stateOf(w: Watch, t: TripData): WatchState | null {
  const board = t.stops.findIndex((s) => s.seq === w.board);
  const dest = w.dest === null ? null : t.stops.findIndex((s) => s.seq === w.dest);
  if (board < 0 || dest === -1) return null;
  return { board, dest, arrive: w.arrive, getoff: w.getoff, fired: w.fired };
}

function mark(w: Watch, keys: AlertKey[]): void {
  for (const k of keys) for (const x of [k, ...IMPLIED[k]]) if (!w.fired.includes(x)) w.fired.push(x);
}

/** Turning a reminder on when it is already due: say so once instead of ringing. */
/** Turning a reminder on when one of its kind is already due: say so once instead of ringing. */
function settle(w: Watch, e: TripEntry, kind: 'arrive' | 'getoff'): string {
  const t = e.data;
  const now = Date.now() + e.skew;
  const st = stateOf(w, t);
  if (!st) return '';
  const p = progress(t, now);
  const keys = due(st, t, p, now, settings).filter((k) => k.startsWith('getoff') === (kind === 'getoff'));
  mark(w, keys);
  const last = keys[keys.length - 1];
  if (last === 'depart-soon') return tr('快发车了');
  if (last === 'arrive-lead') return tr('车还有 {n} 站就到', { n: st.board - p.reached });
  if (last === 'arrive-next') return tr('车下一站就到');
  if (last === 'arrive-here') return tr('车已到站');
  if (last === 'getoff-lead' && st.dest !== null) return tr('还有 {n} 站下车', { n: st.dest - p.reached });
  if (last === 'getoff-next') return tr('下一站下车');
  return '';
}

function adopt(t: TripData, board: number): { w: Watch; replaced: boolean } {
  if (watch && watch.trip === t.trip && watch.board === board) return { w: watch, replaced: false };
  const replaced = !!watch;
  watch = { trip: t.trip, board, dest: null, arrive: false, getoff: false, fired: [], since: Date.now(), route: t.route, type: t.type, color: t.color };
  return { w: watch, replaced };
}

function toggleArrive(): void {
  const tp = tripPage;
  const e = tp ? trips.get(tp.trip) : undefined;
  if (!tp || !e) return;
  const t = e.data;
  const origin = t.stops[0].seq === tp.seq;
  if (watch && watch.trip === tp.trip && watch.board === tp.seq && watch.arrive) {
    watch.arrive = false;
    if (watch.getoff) saveWatch();
    else endWatch();
    toast(tr(origin ? '已关闭发车提醒' : '已关闭到站提醒'));
    paintTrip();
    return;
  }
  unlockAudio();
  const got = adopt(t, tp.seq);
  const w = got.w;
  w.arrive = true;
  w.fired = w.fired.filter((k) => !k.startsWith('arrive') && k !== 'depart-soon');
  const already = settle(w, e, 'arrive');
  saveWatch();
  syncTicker();
  const said = already || (got.replaced ? tr('已改为提醒这一班') : origin ? tr('发车前 2 分钟提醒你') : tr('到站前 {n} 站提醒你', { n: settings.arrive }));
  toast(tr('{x}，请保持本页打开', { x: said }));
  paintTrip();
  paintWatchbar();
}

function openPick(): void {
  const tp = tripPage;
  const e = tp ? trips.get(tp.trip) : undefined;
  if (!tp || !e) return;
  const t = e.data;
  const now = Date.now() + e.skew;
  const p = progress(t, now);
  const board = t.stops.findIndex((s) => s.seq === tp.seq);
  const rows: string[] = [];
  for (let i = board + 1; i < t.stops.length; i++) {
    const s = t.stops[i];
    if (s.dropoff === 1) continue;
    const info = stopInfo(s.id);
    rows.push(
      '<button type="button" class="pick" data-pick="' + s.seq + '"><span class="node"></span><span class="t"><span class="nm">' + esc(info.name) + '</span>' +
        (info.gloss ? '<small>' + esc(info.gloss) + '</small>' : '') + '</span><span class="time">' + clock(eta(t, p, i, now)) + '</span></button>',
    );
  }
  openSheet(tr('在哪站下车'), rows.length ? '<div class="picks">' + rows.join('') + '</div>' : '<p class="empty">' + tr('这一站之后没有能下车的站') + '</p>');
}

function pickDest(seq: number): void {
  const tp = tripPage;
  const e = tp ? trips.get(tp.trip) : undefined;
  if (!tp || !e) return;
  unlockAudio();
  const w = adopt(e.data, tp.seq).w;
  w.dest = seq;
  w.getoff = true;
  w.fired = w.fired.filter((k) => !k.startsWith('getoff'));
  const already = settle(w, e, 'getoff');
  saveWatch();
  closeSheet(true);
  if (tp.dest === seq) {
    syncTicker();
    paintTrip();
  } else go({ v: 'trip', trip: tp.trip, seq: tp.seq, dest: seq });
  toast(tr('{x}，请保持本页打开', { x: already || tr('下车前 {n} 站提醒你', { n: settings.getoff }) }));
}

let undo: (() => void) | null = null;

/** A toast with 撤销 for what was just turned off. Only the button takes taps, and only while it shows. */
function toastUndo(text: string, fn: () => void): void {
  undo = fn;
  toastEl.innerHTML = esc(text) + '<button type="button" class="undo" id="undo">' + tr('撤销') + '</button>';
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 5000);
}

/** From the 修改 sheet: the rider stays on the ride, and can take it back. */
function getoffOff(): void {
  const tp = tripPage;
  const w = watch;
  closeSheet();
  if (!tp || !w || w.trip !== tp.trip || !w.getoff) return;
  const kept: Watch = { ...w, fired: w.fired.slice() };
  w.getoff = false;
  if (w.arrive) saveWatch();
  else endWatch();
  paintTrip();
  toastUndo(tr('已关闭下车提醒'), () => {
    // Unless another reminder was turned on since.
    if (watch && watch !== w) return;
    watch = kept;
    saveWatch();
    syncTicker();
    unlockAudio();
    paintTrip();
    paintWatchbar();
  });
}

function endRide(): void {
  const tp = tripPage;
  if (tp && watch && watch.trip === tp.trip) endWatch();
  go({ v: 'home' });
}

function endWatch(): void {
  watch = null;
  saveWatch();
  syncTicker();
  paintWatchbar();
}

function checkWatch(): void {
  const w = watch;
  if (!w) return;
  if (Date.now() - w.since > 4 * 3_600_000) {
    endWatch();
    return;
  }
  const e = trips.get(w.trip);
  if (!e) return;
  // Back after a while (a locked phone, a dropped connection) with fresh data on its way: wait for it rather than
  // ring on what was known a while ago.
  if (tripBusy.has(w.trip) && Date.now() - e.fetched > 60_000) return;
  const t = e.data;
  const now = Date.now() + e.skew;
  const st = stateOf(w, t);
  if (!st) {
    endWatch();
    return;
  }
  if (t.cancelled) {
    alertEnd(t, tr('{line}已取消', { line: lineName(t.route, t.type) }), tr('这一班不开了，请改坐下一班'));
    endWatch();
    if (tripPage?.trip === w.trip) paintTrip();
    return;
  }
  const p = progress(t, now);
  const keys = due(st, t, p, now, settings);
  if (keys.length) {
    mark(w, keys);
    saveWatch();
    alertFor(keys[keys.length - 1], t, p, st, now);
  }
  if (finished(st, t, p, now)) {
    endWatch();
    if (tripPage?.trip === w.trip) paintTrip();
    return;
  }
  // Only a live report says the vehicle has really gone past.
  if (w.arrive && p.live && p.started && p.at > st.board + 0.02) {
    w.arrive = false;
    saveWatch();
    if (tripPage?.trip === w.trip) paintTrip();
  }
  paintWatchbar();
}

function alertFor(key: AlertKey, t: TripData, p: Progress, st: WatchState, now: number): void {
  const line = lineName(t.route, t.type);
  const at = stopInfo(t.stops[st.board].id).name;
  const toName = st.dest === null ? '' : stopInfo(t.stops[st.dest].id).name;
  const mins = (i: number) => Math.max(1, Math.round((eta(t, p, i, now) - now) / MINUTE));
  const bus = t.type !== 2 && t.type !== 4;
  let title = '';
  let sub = '';
  let strong = true;
  if (key === 'depart-soon') {
    title = tr('{line}快发车了', { line });
    sub = tr('约 {n} 分钟后从 {stop} 发车', { n: mins(0), stop: at });
    strong = false;
  } else if (key === 'arrive-lead') {
    title = tr('{line}还有 {n} 站到站', { line, n: st.board - p.reached });
    sub = tr('约 {n} 分钟到 {stop}', { n: mins(st.board), stop: at });
    strong = false;
  } else if (key === 'arrive-next') {
    title = tr('{line}下一站就到', { line });
    sub = tr(bus ? '车快到了，记得招手' : '车快到了');
  } else if (key === 'arrive-here') {
    title = tr('{line}已到站', { line });
    sub = at;
  } else if (key === 'getoff-lead' && st.dest !== null) {
    title = tr('还有 {n} 站下车', { n: st.dest - p.reached });
    sub = toName + ' · ' + tr('约 {n} 分钟', { n: mins(st.dest) });
    strong = false;
  } else if (key === 'getoff-next' && st.dest !== null) {
    title = tr('下一站下车');
    sub = toName + ' · ' + (bus ? tr('记得按下车铃') : tr('约 {n} 分钟', { n: mins(st.dest) }));
  } else {
    title = tr('已到站，请下车');
    sub = toName;
  }
  if (!p.live) sub += ' · ' + tr('按时刻表');
  ring(t, title, sub, { v: 'trip', trip: t.trip, seq: t.stops[st.board].seq, dest: st.getoff && st.dest !== null ? t.stops[st.dest].seq : null }, strong);
}

/** The last word before a reminder ends without its stop: the trip was cancelled or AT no longer has it. */
function alertEnd(t: TripData, title: string, sub: string): void {
  const w = watch;
  ring(t, title, sub, w ? { v: 'trip', trip: w.trip, seq: w.board, dest: w.getoff ? w.dest : null } : { v: 'home' }, true);
}

function ring(t: TripData, title: string, sub: string, target: View, strong: boolean): void {
  // The trip's own page already says it, and the banner would cover its header: there the sound and buzz are enough.
  const v = view;
  if (!(v.v === 'trip' && v.trip === t.trip && (v.dest !== null || urlOf(v) === urlOf(target)))) showBanner(t, title, sub, target);
  chime(strong ? 2 : 1);
  buzz(strong ? [240, 120, 240, 120, 240] : [200, 100, 200]);
  if (document.hidden) {
    if (!titleBefore) titleBefore = document.title;
    document.title = title + ' · ' + APP;
  }
}

function showBanner(t: TripData, title: string, sub: string, target: View): void {
  bannerTarget = target;
  const c = document.getElementById('b-chip');
  if (c) c.outerHTML = chip(t.route, t.color, 'b-chip');
  roll('b-t', title);
  roll('b-s', sub);
  bannerEl.setAttribute('aria-hidden', 'false');
  bannerEl.classList.add('on');
  window.clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(hideBanner, 20_000);
}

function hideBanner(): void {
  bannerEl.classList.remove('on');
  bannerEl.setAttribute('aria-hidden', 'true');
}

/** Sounds need a tap first on phones, so the tap that turns a reminder on also wakes the audio. */
function unlockAudio(): void {
  if (!settings.sound) return;
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!audio) audio = new Ctx();
    if (audio.state === 'suspended') void audio.resume();
    const gain = audio.createGain();
    gain.gain.value = 0;
    const osc = audio.createOscillator();
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.02);
  } catch {
    audio = null;
  }
}

function chime(times: number): void {
  const ctx = audio;
  if (!settings.sound || !ctx) return;
  if (ctx.state === 'suspended') void ctx.resume();
  const tone = (freq: number, start: number, length: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.3, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + length + 0.05);
  };
  const t0 = ctx.currentTime + 0.05;
  for (let k = 0; k < times; k++) {
    tone(880, t0 + k * 0.6, 0.18);
    tone(1318.5, t0 + k * 0.6 + 0.2, 0.3);
  }
}

function buzz(pattern: number[]): void {
  if (!settings.vibrate) return;
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
  } catch {
    // Not allowed here.
  }
}

/** While a reminder is on, ask the phone to keep the screen on so the page keeps running. */
function keepAwake(on: boolean): void {
  const api = (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } }).wakeLock;
  if (!on) {
    wakeAsked = false;
    const held = wakeLock;
    wakeLock = null;
    if (held) void held.release().catch(() => undefined);
    return;
  }
  if (!api || wakeLock || wakeAsked || document.hidden) return;
  wakeAsked = true;
  api
    .request('screen')
    .then((held) => {
      wakeAsked = false;
      if (!awake()) {
        void held.release().catch(() => undefined);
        return;
      }
      wakeLock = held;
      held.addEventListener('release', () => {
        if (wakeLock === held) wakeLock = null;
      });
    })
    .catch(() => {
      wakeAsked = false;
    });
}

function paintWatchbar(): void {
  if (journey) {
    paintJourneybar(journey);
    return;
  }
  const w = watch;
  if (!w || (view.v === 'trip' && view.trip === w.trip)) {
    watchbar.hidden = true;
    document.body.classList.remove('has-watch');
    return;
  }
  const text = watchText(w);
  const href = urlOf({ v: 'trip', trip: w.trip, seq: w.board, dest: w.getoff ? w.dest : null });
  const link = watchbar.querySelector<HTMLAnchorElement>('.wb');
  if (link && link.dataset.trip === w.trip) {
    // Only the words change, so the bar does not slide in again on every update.
    link.setAttribute('href', href);
    setText('wb-text', text);
  } else {
    watchbar.innerHTML =
      '<a class="wb appear" data-trip="' + esc(w.trip) + '" href="' + esc(href) + '">' + chip(w.route, w.color) + '<span class="t" id="wb-text">' + esc(text) + '</span>' +
      icon('bell-ring', 'wb-bell') + icon('chevron-right', 'chev') + '</a>';
  }
  watchbar.hidden = false;
  document.body.classList.add('has-watch');
}

/** What the bar says while a reminder is on: how soon the vehicle gets to the stop, and on board, how far to get off. */
function watchText(w: Watch): string {
  const e = trips.get(w.trip);
  const st = e ? stateOf(w, e.data) : null;
  if (!e || !st) return tr(w.getoff && w.dest !== null ? '下车提醒已开' : '到站提醒已开');
  const t = e.data;
  if (t.cancelled) return tr('这班车已取消');
  const now = Date.now() + e.skew;
  const p = progress(t, now);
  const onBoard = p.started && p.reached >= st.board;
  if (onBoard && st.getoff && st.dest !== null) {
    const left = st.dest - p.reached;
    return left > 0 ? tr('还有 {n} 站下车', { n: left }) + ' · ' + soon(eta(t, p, st.dest, now), now, false) : tr('已到站，请下车');
  }
  const at = stopInfo(t.stops[st.board].id).name;
  if (onBoard) return tr(p.at > st.board + 0.02 ? '已开走' : '已到站') + ' · ' + at;
  const when = eta(t, p, st.board, now);
  const m = Math.round((when - now) / MINUTE);
  if (st.board === 0) {
    if (m <= 0) return tr('即将发车') + ' · ' + at;
    return m >= 60 ? tr('{time} 从 {stop} 发车', { time: clock(when), stop: at }) : tr('约 {n} 分钟后从 {stop} 发车', { n: m, stop: at });
  }
  if (m <= 0) return tr('即将到站') + ' · ' + at;
  return m >= 60 ? tr('{time} 到 {stop}', { time: clock(when), stop: at }) : tr('约 {n} 分钟到 {stop}', { n: m, stop: at });
}

/** While a route is being followed, the bar on other pages says where it is up to and leads back to it. */
function paintJourneybar(j: Journey): void {
  if (view.v === 'journey') {
    watchbar.hidden = true;
    document.body.classList.remove('has-watch');
    return;
  }
  const r = rideAhead(j);
  const key = 'journey:' + (r ? r.trip : '');
  const text = journeyLine(j);
  const link = watchbar.querySelector<HTMLAnchorElement>('.wb');
  if (link && link.dataset.trip === key) setText('wb-text', text);
  else {
    watchbar.innerHTML =
      '<a class="wb appear" data-trip="' + esc(key) + '" href="/j">' + (r ? chip(r.route, r.color) : '<span class="wb-ic">' + icon('navigation') + '</span>') +
      '<span class="t" id="wb-text">' + esc(text) + '</span>' + icon('chevron-right', 'chev') + '</a>';
  }
  watchbar.hidden = false;
  document.body.classList.add('has-watch');
}

// ---- the trip clock: every 4 seconds, move the vehicle along and fetch what is due

function syncTicker(): void {
  const need = !!tripPage || !!watch || !!journey;
  if (need && !ticker) ticker = window.setInterval(tick, 4000);
  if (!need && ticker) {
    window.clearInterval(ticker);
    ticker = 0;
  }
  keepAwake(awake());
}

/** The screen stays on while a reminder is set or a route is being followed. */
function awake(): boolean {
  return !!watch || (!!journey && stepNow(journey).kind !== 'done');
}

function tick(): void {
  if (document.hidden) return;
  const ids = new Set<string>();
  if (tripPage && !tripPage.message) ids.add(tripPage.trip);
  if (watch) ids.add(watch.trip);
  const ahead = journey ? rideAhead(journey) : null;
  if (ahead) ids.add(ahead.trip);
  for (const id of ids) if (stale(id)) void refreshTrip(id, false);
  if (tripPage) {
    paintTrip();
    maybeDeps();
  }
  if (watch) checkWatch();
  if (journey) {
    advanceJourney();
    // Arrived a few minutes ago and looking at another page, or long past the time it should have ended: done.
    const j = journey;
    if (j && view.v !== 'journey' && ((j.doneAt && Date.now() - j.doneAt > 3 * MINUTE) || Date.now() > j.plan.arr + 3 * 3_600_000)) endJourney();
  }
}

function idxOf(t: TripData, seq: number | null): number {
  return seq === null ? -1 : t.stops.findIndex((s) => s.seq === seq);
}

/** Every 20 seconds when the stop that matters is about 12 minutes away or less, otherwise less often. */
function pollEvery(id: string, e: TripEntry): number {
  const t = e.data;
  const now = Date.now() + e.skew;
  const p = progress(t, now);
  if (t.cancelled || p.done) return 120_000;
  let seq: number | null = null;
  if (watch?.trip === id) seq = watch.getoff && watch.dest !== null && p.reached >= idxOf(t, watch.board) ? watch.dest : watch.board;
  else if (tripPage?.trip === id) seq = tripPage.dest !== null && p.reached >= idxOf(t, tripPage.seq) ? tripPage.dest : tripPage.seq;
  const target = idxOf(t, seq);
  if (target < 0 || p.at > target) return 60_000;
  return eta(t, p, target, now) - now <= 12 * MINUTE ? 20_000 : 45_000;
}

function stale(id: string): boolean {
  if (tripBusy.has(id) || tripGone.has(id)) return false;
  const failed = tripFailed.get(id);
  if (failed && Date.now() - failed < 20_000) return false;
  const e = trips.get(id);
  if (!e) return true;
  // Left alone for a while: stop asking, except for a reminder or a route being followed (nobody taps a phone on a bus).
  if (watch?.trip !== id && !(journey && rideAhead(journey)?.trip === id) && Date.now() - lastInput > 10 * MINUTE) return false;
  return Date.now() - e.fetched >= pollEvery(id, e);
}

// ---- routes from one place to another (Transitous), and following one step by step

function spotOf(x: unknown): Spot | null {
  const s = x as Partial<Spot> | null;
  if (!s || typeof s.name !== 'string' || !s.name || typeof s.lat !== 'number' || typeof s.lon !== 'number' || !inAuckland(s.lat, s.lon)) return null;
  return { name: s.name.slice(0, 80), sub: typeof s.sub === 'string' ? s.sub.slice(0, 80) : '', lat: s.lat, lon: s.lon };
}

function loadForm(): { from: End; to: End | null } {
  const v = readJson<{ from?: unknown; to?: unknown }>(FORM_KEY);
  const end = (x: unknown): End | null => (x === 'here' ? 'here' : spotOf(x));
  return { from: end(v?.from) ?? 'here', to: end(v?.to) };
}

function saveForm(): void {
  write(FORM_KEY, JSON.stringify(form));
}

function loadPlanSet(): PlanSet | null {
  const v = readJson<PlanSet>(PLANS_KEY);
  return v && typeof v.ends === 'string' && Array.isArray(v.plans) && Array.isArray(v.from) && Array.isArray(v.to) ? v : null;
}

function loadJourney(): Journey | null {
  const j = readJson<Journey>(JOURNEY_KEY);
  if (!j || !j.plan || !Array.isArray(j.plan.legs) || !j.plan.legs.length || typeof j.step !== 'number') return null;
  // Left over from a trip that should long be over.
  return Date.now() > j.plan.arr + 3 * 3_600_000 ? null : j;
}

function saveJourney(): void {
  write(JOURNEY_KEY, journey ? JSON.stringify(journey) : null);
}

/** How an end goes into the address: "here", or lat,lon,name. */
// Cloudflare answers a path with a comma by redirecting to the same path with the comma as %2C, and the page then
// read neither form after a reload or from a shared link. Keys use %2C themselves, and links with plain commas (shared
// before) are read the same way.
function canonKey(key: string): string {
  return key.replace(/,|%2c/g, '%2C');
}

function endKey(e: End): string {
  // The name is cut to 40 characters, which keeps even a Chinese one within what endOf reads back.
  return e === 'here' ? 'here' : e.lat.toFixed(5) + '%2C' + e.lon.toFixed(5) + '%2C' + encodeURIComponent(e.name.slice(0, 40));
}

function endOf(key: string): End | null {
  if (key === 'here') return 'here';
  const m = /^(-?\d{1,3}\.\d{1,7})%2C(-?\d{1,3}\.\d{1,7})%2C(.{1,400})$/.exec(canonKey(key));
  if (!m) return null;
  try {
    return spotOf({ name: decodeURIComponent(m[3]), sub: '', lat: Number(m[1]), lon: Number(m[2]) });
  } catch {
    return null;
  }
}

function endName(e: End): string {
  return e === 'here' ? tr('我的位置') : e.name;
}

function endPoint(e: End): { lat: number; lon: number } | null {
  // Where the phone was a while ago is not where it is: older than two minutes, it is looked up again.
  if (e !== 'here') return e;
  return here && Date.now() - hereAt < 2 * MINUTE ? here : null;
}

function loadSaved(): Saved[] {
  const v = readJson<unknown[]>(SAVED_KEY);
  if (!Array.isArray(v)) return [];
  const out: Saved[] = [];
  for (const x of v) {
    const s = spotOf(x);
    const label = (x as { label?: unknown } | null)?.label;
    if (s && typeof label === 'string' && label) out.push({ name: s.name, sub: s.sub, lat: s.lat, lon: s.lon, label: label.slice(0, 12) });
  }
  return out;
}

/** Kept in the order of the names offered, then the rest as they were added. */
function storeSaved(list: Saved[]): void {
  const rank = (s: Saved) => {
    const i = LABELS.findIndex((x) => x[0] === s.label);
    return i < 0 ? LABELS.length : i;
  };
  write(SAVED_KEY, JSON.stringify(list.slice().sort((a, b) => rank(a) - rank(b))));
}

/** A kept place's name as shown: the names offered (家, 公司) in the page's language, any other as it was given. */
function labelText(label: string): string {
  return LABELS.some((x) => x[0] === label) ? tr(label) : label;
}

function iconOf(label: string): string {
  const hit = LABELS.find((x) => x[0] === label);
  return hit ? hit[1] : 'map-pin';
}

/** A kept place as an end: its own name stands for it ("家"), with the address beneath. */
function savedSpot(s: Saved): Spot {
  return s.label === s.name ? { name: s.name, sub: s.sub, lat: s.lat, lon: s.lon } : { name: labelText(s.label), sub: s.name, lat: s.lat, lon: s.lon };
}

function recentDests(): Spot[] {
  const v = readJson<unknown[]>(DESTS_KEY);
  return Array.isArray(v) ? v.map(spotOf).filter((s): s is Spot => s !== null).slice(0, 6) : [];
}

function rememberDest(s: Spot): void {
  const same = (a: Spot) => a.name === s.name && Math.abs(a.lat - s.lat) < 1e-4 && Math.abs(a.lon - s.lon) < 1e-4;
  write(DESTS_KEY, JSON.stringify([s, ...recentDests().filter((a) => !same(a))].slice(0, 6)));
}

/** A place from the Chinese list, at its station or else the middle of its stops. */
function placeSpot(p: Place): Spot | null {
  const hits = placeStops(stops, p);
  if (!hits.length) return null;
  const st = hits.find((s) => s.station);
  if (st) return { name: placeName(p), sub: placeSub(p), lat: st.lat, lon: st.lon };
  const n = Math.min(hits.length, 30);
  let lat = 0;
  let lon = 0;
  for (let i = 0; i < n; i++) {
    lat += hits[i].lat;
    lon += hits[i].lon;
  }
  return { name: placeName(p), sub: placeSub(p), lat: lat / n, lon: lon / n };
}

function stopSpot(s: Stop): Spot {
  return { name: s.name, sub: stopMeta(s), lat: s.lat, lon: s.lon };
}

/** Stops found by name, as places to go: poles of one name close together (the two sides of a road) are one row. */
function stopGroups(found: Stop[], merge: boolean): Array<{ spot: Spot; mode: number }> {
  const groups: Stop[][] = [];
  for (const s of found) {
    const same = merge ? groups.find((g) => g[0].name === s.name && metres(g[0].lat, g[0].lon, s.lat, s.lon) < 300) : undefined;
    if (same) same.push(s);
    else groups.push([s]);
  }
  return groups.map((g) => {
    if (g.length === 1) return { spot: stopSpot(g[0]), mode: g[0].mode };
    const gloss = g.find((s) => s.gloss)?.gloss ?? '';
    const codes = g.map((s) => s.code).sort((a, b) => Number(a) - Number(b));
    const spot = {
      name: g[0].name,
      sub: tr('站号 {code}', { code: list(codes) }) + (gloss ? ' · ' + gloss : ''),
      lat: g.reduce((n, s) => n + s.lat, 0) / g.length,
      lon: g.reduce((n, s) => n + s.lon, 0) / g.length,
    };
    return { spot, mode: g[0].mode };
  });
}

const KIND_ICON: Record<string, string> = { station: 'train-front', hospital: 'hospital', campus: 'graduation-cap', airport: 'plane', island: 'ship', interchange: 'bus-front', landmark: 'landmark' };

/** An icon for what OpenStreetMap says a place is. */
function whatIcon(what: string): string {
  if (/hospital|clinic|doctor|medical|pharmacy/.test(what)) return 'hospital';
  if (/school|college|university|kindergarten/.test(what)) return 'graduation-cap';
  if (/shop|supermarket|mall|market|grocery|store/.test(what)) return 'shopping-bag';
  if (/restaurant|cafe|food/.test(what)) return 'utensils';
  if (/church|place_of_worship/.test(what)) return 'church';
  return 'map-pin';
}

function spotRow(s: Spot, act: string, key: number | string, mark: string): string {
  return (
    '<button type="button" class="row" data-' + act + '="' + key + '"><span class="lead">' + icon(mark) + '</span><span class="t"><span class="nm">' + esc(s.name) + '</span>' +
    (s.sub ? '<span class="meta">' + esc(s.sub) + '</span>' : '') + '</span>' + icon('chevron-right', 'chev') + '</button>'
  );
}

/** "Botany Town Centre A 站台". The platform and its word are joined, so a line never breaks inside "A 站台". */
function stopLabel(s: PlanStop): string {
  // A name that already says its platform ("Stop G Te Waihorotiu Station") is not told it again.
  if (!s.platform || s.name.split(' ').includes(s.platform)) return s.name;
  if (!showChinese()) return s.name + ', ' + tr('{p} 站台', { p: s.platform }).replace(' ', '\u00a0');
  return s.name + ' ' + s.platform + '\u00a0站\u2060台'; // zh only: the platform's word kept whole
}

function dark(): boolean {
  const c = lookChoice();
  return c === 'auto' ? window.matchMedia('(prefers-color-scheme: dark)').matches : c === 'dark';
}

/** Sets the look on the page: the style sheet follows the phone unless data-theme says otherwise (index.html does it too, before the first paint). */
function applyLook(): void {
  const c = lookChoice();
  if (c === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = c;
}

/**
 * The route pages' top: a title row like on every page, with the back button where it always is, and the two places
 * below it, in the same place on 查路线 and on the routes found. On 查路线 with both set (come back to, or reloaded), a
 * button below them finds the routes; it is drawn with the page, so nothing moves for it.
 */
function endsHtml(back: boolean): string {
  const to = form.to;
  return (
    (back ? header(tr('路线方案')) : '<header class="nav plain"><div class="nav-in"><h1 class="ttl">' + tr('查路线') + '</h1></div></header>') +
    '<section class="ends-wrap"><div class="ends">' +
    '<div class="fields"><button type="button" class="field" data-field="from"><i class="pin a"></i><span>' + esc(endName(form.from)) + '</span></button>' +
    '<button type="button" class="field" data-field="to"><i class="pin b"></i>' + (to ? '<span>' + esc(endName(to)) + '</span>' : '<span class="ph">' + tr('输入终点') + '</span>') + '</button></div>' +
    '<button type="button" class="nav-btn swap" id="swap" aria-label="' + tr('交换起点和终点') + '"' + (to ? '' : ' disabled') + '>' + icon('arrow-down-up') + '</button></div>' +
    (!back && to ? '<div class="ends-go"><button type="button" class="btn primary" id="go-plans">' + icon('route') + '<span>' + tx('button', '查路线') + '</span></button></div>' : '') +
    '</section>'
  );
}

function renderRoute(): void {
  document.title = tr('查路线') + ' · ' + APP;
  root.innerHTML = endsHtml(false) + '<div class="page" id="rlists"></div>';
  paintRouteLists();
  if (form.from === 'here' && !here && !locating && read(GEO_KEY) === '1') locate(true);
}

function paintRouteLists(): void {
  const box = document.getElementById('rlists');
  if (!box) return;
  const saved = loadSaved();
  const rows = saved.map((s, i) => spotRow(savedSpot(s), 'saved', i, iconOf(s.label)));
  for (const pair of LABELS.slice(0, 2)) {
    if (saved.some((s) => s.label === pair[0])) continue;
    rows.push(
      '<button type="button" class="row" data-label="' + pair[0] + '"><span class="lead">' + icon(pair[1]) + '</span><span class="t"><span class="nm">' + labelText(pair[0]) + '</span>' +
        '<span class="meta">' + tx('unset', '添加地址') + '</span></span>' + icon('chevron-right', 'chev') + '</button>',
    );
  }
  let html = '<div class="card"><div class="card-head"><span>' + tr('常用地址') + '</span><button type="button" class="card-act" id="manage-saved">' + tr('管理') + '</button></div>' + rows.join('') + '</div>';
  const recent = recentDests();
  if (recent.length) html += '<div class="card"><div class="card-head"><span>' + tr('最近去过') + '</span></div>' + recent.map((s, i) => spotRow(s, 'dest', i, 'history')).join('') + '</div>';
  box.innerHTML = html;
}

function routeTo(to: Spot): void {
  form.to = to;
  saveForm();
  rememberDest(to);
  go({ v: 'plans', from: endKey(form.from), to: endKey(to) });
}

function swapEnds(): void {
  const to = form.to;
  if (!to) return;
  form.to = form.from;
  form.from = to;
  saveForm();
  if (view.v === 'plans' || view.v === 'plan') go({ v: 'plans', from: endKey(form.from), to: endKey(form.to) }, true);
  else render(view);
}

// ---- picking a place

function renderPick(v: PickView): void {
  const hint = v.field === 'from' ? tr('从哪里出发') : v.field === 'to' ? tr('去哪里') : v.label ? tr('{label}在哪里', { label: labelText(v.label) }) : tr('搜地点或地址');
  document.title = (v.field === 'from' ? tr('起点') : v.field === 'to' ? tr('终点') : v.label ? labelText(v.label) : tr('常用地址')) + ' · ' + APP;
  pickQuery = '';
  pickRemote = { q: '', list: null };
  pickLocating = false;
  root.innerHTML =
    '<header class="nav"><div class="nav-in"><button type="button" class="nav-btn" data-back aria-label="' + tr('返回') + '">' + icon('chevron-left', 'n') + '</button>' +
    '<label class="search pick-q">' + icon('search') +
    '<input id="pq" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' + hint + '" aria-label="' + hint + '">' +
    '<button type="button" class="clear" id="pclear" aria-label="' + tr('清除') + '" hidden>' + icon('x') + '</button></label></div></header><div class="page pick-page"><div id="plist"></div></div>';
  const input = document.getElementById('pq') as HTMLInputElement;
  const clear = document.getElementById('pclear') as HTMLButtonElement;
  input.addEventListener('input', () => {
    pickQuery = input.value;
    clear.hidden = !pickQuery;
    window.clearTimeout(pickTimer);
    pickTimer = window.setTimeout(() => {
      paintPick();
      searchPlaces();
    }, 150);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  clear.addEventListener('click', () => {
    pickQuery = '';
    input.value = '';
    clear.hidden = true;
    paintPick();
    input.focus();
  });
  paintPick();
  input.focus();
}

/** Addresses and places by name from Transitous, a moment after typing stops. */
function searchPlaces(): void {
  const q = pickQuery.trim();
  if (q.length < 2 || pickRemote.q === q) return;
  const seq = ++pickSeq;
  pickRemote = { q, list: null };
  window.setTimeout(() => {
    if (seq !== pickSeq) return;
    const near = here ? '&near=' + here.lat.toFixed(4) + ',' + here.lon.toFixed(4) : '';
    // The stops found wait for this answer, so a slow one is given up after a few seconds.
    const stop = new AbortController();
    const timer = window.setTimeout(() => stop.abort(), 5_000);
    fetch('/api/places?q=' + encodeURIComponent(q) + near + (showChinese() ? '' : '&lang=en'), { signal: stop.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ places?: Array<Spot & { what?: string }> }>) : null))
      .then((body) => {
        if (seq !== pickSeq) return;
        pickRemote = { q, list: (body?.places ?? []).map((p) => ({ name: p.name, sub: p.sub, lat: p.lat, lon: p.lon, what: p.what ?? '' })) };
        paintPick();
      })
      .catch(() => {
        if (seq !== pickSeq) return;
        pickRemote = { q, list: [] };
        paintPick();
      })
      .finally(() => window.clearTimeout(timer));
  }, 350);
}

function paintPick(): void {
  const box = document.getElementById('plist');
  const v = view;
  if (!box || v.v !== 'pick') return;
  const q = pickQuery.trim();
  pickRows = [];
  const row = (s: Spot, mark: string) => {
    const html = spotRow(s, 'spot', pickRows.length, mark);
    pickRows.push(s);
    return html;
  };
  const card = (rows: string[], head = '') =>
    rows.length ? '<div class="card">' + (head ? '<div class="card-head"><span>' + head + '</span></div>' : '') + rows.join('') + '</div>' : '';
  const hereRow = (text: string) =>
    '<button type="button" class="row action" data-spot="here"' + (pickLocating ? ' disabled' : '') + '><span class="lead">' + icon('locate-fixed') + '</span>' +
    '<span class="t"><span class="nm">' + (pickLocating ? tr('正在定位…') : text) + '</span></span></button>';
  if (!q) {
    let html = '';
    if (v.field === 'from') {
      // Without a position now, the last one is offered as well.
      const last = here ? null : lastStart();
      html += '<div class="card">' + hereRow(tr('我的位置')) + (last ? row(last.spot, 'history') : '') + '</div>';
    } else if (v.field === 'save') html += '<div class="card">' + hereRow(tr('用我现在的位置')) + '</div>';
    if (v.field !== 'save') html += card(loadSaved().map((s) => row(savedSpot(s), iconOf(s.label))));
    const recent = recentDests();
    html += card(recent.map((s) => row(s, 'history')), tr('最近去过'));
    // The places the home page offers, once the stops that place them are known; this card comes last, so it does not
    // push anything down when it does.
    const popular: string[] = [];
    for (const zh of POPULAR) {
      const p = places.find((x) => x.zh === zh);
      const s = p ? placeSpot(p) : null;
      if (p && s && !recent.some((x) => x.name === s.name)) popular.push(row(s, KIND_ICON[p.kind] ?? 'map-pin'));
    }
    html += card(popular, tr('热门地点'));
    box.innerHTML = html;
    return;
  }
  const found = ready ? search(stops, places, q) : null;
  const rows: string[] = [];
  for (const p of found?.places ?? []) {
    const s = placeSpot(p);
    if (s) rows.push(row(s, KIND_ICON[p.kind] ?? 'map-pin'));
  }
  const remote = pickRemote.q === q ? pickRemote.list : null;
  // The same place found by name here and again by Transitous (or under another spelling) is listed once.
  if (remote) for (const s of remote) if (!pickRows.some((x) => x.name === s.name || metres(x.lat, x.lon, s.lat, s.lon) < 150)) rows.push(row(s, whatIcon(s.what)));
  // Places and addresses come first. Stops wait for Transitous's answer rather than be pushed down when it comes.
  const waiting = q.length >= 2 && remote === null;
  if (found && !waiting) {
    let n = 0;
    for (const g of stopGroups(found.stops, !/^\d+$/.test(q))) {
      if (n === 8) break;
      // A stop named like a place above it, and beside it, is that place again.
      if (pickRows.some((x) => (x.name === g.spot.name || x.sub === g.spot.name) && metres(x.lat, x.lon, g.spot.lat, g.spot.lon) < 300)) continue;
      rows.push(row(g.spot, modeIcon(g.mode)));
      n++;
    }
  }
  const none = !rows.length && !waiting;
  box.innerHTML =
    '<div class="card">' + rows.join('') + (waiting ? skeletonRows(2) : '') +
    (none ? '<p class="empty">' + tr(/[\u3400-\u9fff]/.test(q) ? '没有找到“{q}”，试试英文名' : '没有找到“{q}”', { q: esc(q) }) + '</p>' : '') + '</div>';
}

function chooseSpot(key: string): void {
  const v = view;
  if (v.v !== 'pick') return;
  if (key === 'here' && v.field === 'save') {
    saveHere(v);
    return;
  }
  const picked: End | null = key === 'here' ? 'here' : (pickRows[Number(key)] ?? null);
  if (!picked) return;
  if (v.field === 'save') {
    if (picked !== 'here') keepSpot(v, picked);
    return;
  }
  if (v.field === 'from') form.from = picked;
  else form.to = picked;
  if (picked !== 'here' && v.field === 'to') rememberDest(picked);
  saveForm();
  const to = form.to;
  if (to) go({ v: 'plans', from: endKey(form.from), to: endKey(to) }, true);
  else back();
}

/** Keeps a place under the name being set ("家"), or under its own name. */
function keepSpot(v: PickView, s: Spot): void {
  const label = v.label || s.name;
  const list = loadSaved().filter((x) => x.label !== label);
  list.push({ name: s.name, sub: s.sub, lat: s.lat, lon: s.lon, label });
  storeSaved(list);
  toast(v.label ? tr('已保存“{label}”', { label: labelText(label) }) : tr('已保存'));
  back();
}

/** 用我现在的位置: where the phone is, named after the stop beside it. */
function saveHere(v: PickView): void {
  const put = (lat: number, lon: number) => {
    if (!inAuckland(lat, lon)) {
      toast(tr('只能保存奥克兰范围内的地址'));
      return;
    }
    const near = ready ? nearby(stops, lat, lon, 1)[0]?.stop.name : undefined;
    keepSpot(v, { name: near ? tr('{near} 附近', { near }) : tr('保存时的位置'), sub: '', lat, lon });
  };
  if (here && Date.now() - hereAt < 2 * MINUTE) {
    put(here.lat, here.lon);
    return;
  }
  if (!('geolocation' in navigator)) {
    toast(tr('这个浏览器不能定位，可以直接搜索'));
    return;
  }
  pickLocating = true;
  paintPick();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      pickLocating = false;
      setHere(pos.coords.latitude, pos.coords.longitude);
      write(GEO_KEY, '1');
      if (view !== v) return;
      paintPick();
      put(pos.coords.latitude, pos.coords.longitude);
    },
    (err) => {
      pickLocating = false;
      if (err.code === 1) write(GEO_KEY, '0');
      if (view === v) paintPick();
      toast(tr(err.code === 1 ? (WECHAT ? '请允许微信使用位置' : '没有定位权限，可以直接搜索') : '定位没有成功，可以直接搜索'));
    },
    { enableHighAccuracy: true, timeout: 12_000, maximumAge: MINUTE },
  );
}

// ---- the routes found

function syncForm(v: PlansView): void {
  const a = endOf(v.from);
  const b = endOf(v.to);
  if (!a || !b) return;
  // Keep the name a kept place was picked under ("家") rather than the one read back from the address.
  const keep = (old: End | null, next: End): End => (old && old !== 'here' && next !== 'here' && endKey(old) === endKey(next) ? old : next);
  form = { from: keep(form.from, a), to: keep(form.to, b) };
  saveForm();
}

function renderPlans(v: PlansView): void {
  syncForm(v);
  document.title = tr('路线方案') + ' · ' + APP;
  const tab = (o: Order, label: string) =>
    '<button type="button" role="tab" data-order="' + o + '" aria-selected="' + (order === o) + '"' + (order === o ? ' class="on"' : '') + '>' + label + '</button>';
  root.innerHTML =
    endsHtml(true) + '<div class="page"><nav class="seg p-tabs' + (order === 'best' ? ' one' : '') + '" role="tablist">' + tab('best', tr('推荐')) + tab('transfers', tr('少换乘')) + tab('walk', tr('少走路')) + '</nav>' +
    '<div id="plans"></div></div>';
  paintPlans();
  void loadPlans(false);
  every(20_000, () => {
    if (document.hidden) return;
    // Asks again only when the routes are old or gone, never more often than loadPlans allows, and not for a phone
    // left alone.
    if (Date.now() - lastInput < 10 * MINUTE) void loadPlans(false);
    paintPlans();
    livePlans();
  });
}

function setOrder(next: Order): void {
  order = next;
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-order]'))) {
    const on = b.dataset.order === next;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  paintPlans();
  livePlans();
}

function plansFor(v: PlansView): PlanSet | null {
  return planSet && planSet.ends === v.from + '>' + v.to ? planSet : null;
}

async function loadPlans(manual: boolean): Promise<void> {
  const v = view;
  if (v.v !== 'plans' && v.v !== 'plan') return;
  const a = endOf(v.from);
  const b = endOf(v.to);
  if (!a || !b) return;
  const set = plansFor(v);
  // The route on the details page stays as it was picked, and needs no position.
  if (v.v === 'plan' && set?.plans[v.k] && !manual) return;
  const pa = endPoint(a);
  const pb = endPoint(b);
  if (!pa || !pb) {
    planState = 'nogps';
    if (!locating && read(GEO_KEY) !== '0') locate(true);
    afterPlans(v);
    return;
  }
  const now = Date.now();
  const moved = !set || metres(set.from[0], set.from[1], pa.lat, pa.lon) > 150 || metres(set.to[0], set.to[1], pb.lat, pb.lon) > 150;
  const current = !!set && !moved && now - set.at < 5 * MINUTE && set.plans.some((p) => p.dep > now - MINUTE);
  // Not more than every 30 seconds unless asked (a minute while Transitous is busy): it is run by volunteers, and a
  // phone without a connection should not keep trying.
  if (!manual && (current || now - planTried < (planState === 'busy' ? 60_000 : 30_000))) {
    if (current) planState = '';
    afterPlans(v);
    return;
  }
  const seq = ++planSeq;
  planTried = now;
  planState = 'loading';
  afterPlans(v);
  const at = (p: { lat: number; lon: number }) => p.lat.toFixed(5) + ',' + p.lon.toFixed(5);
  let state: PlanState = '';
  let next: PlanSet | null = null;
  try {
    const res = await fetch('/api/plan?from=' + at(pa) + '&to=' + at(pb), { cache: 'no-store' });
    if (res.status === 503) state = 'busy';
    else if (res.status === 400) state = 'outside';
    else if (!res.ok) state = 'fail';
    else {
      const body = (await res.json()) as { plans?: Plan[]; walk?: PlanSet['walk'] };
      next = { ends: v.from + '>' + v.to, from: [pa.lat, pa.lon], to: [pb.lat, pb.lon], at: Date.now(), plans: body.plans ?? [], walk: body.walk ?? null };
    }
  } catch {
    state = 'offline';
  }
  // An answer for a page that has moved on (or overtaken by a newer one) is dropped: a details page keeps the routes
  // it was picked from.
  if (seq !== planSeq) return;
  planState = view === v ? state : '';
  if (view !== v) return;
  if (next) {
    planSet = next;
    write(PLANS_KEY, JSON.stringify(next));
  }
  afterPlans(v);
  livePlans();
}

function afterPlans(v: PlansView): void {
  if (view !== v) return;
  if (v.v === 'plans') paintPlans();
  else if (plansFor(v)?.plans[v.k]) render(v);
  // A details page opened afresh waits for the phone's position; without one the routes page asks for it.
  else if (planState !== 'loading' && !(planState === 'nogps' && locating)) go({ v: 'plans', from: v.from, to: v.to }, true);
}

/** The live position of the first bus of the routes in view, for "70 路 3 分钟后到". */
function livePlans(): void {
  const v = view;
  if (v.v !== 'plans') return;
  const set = plansFor(v);
  if (!set) return;
  for (const g of planRows(set, Date.now()).rows.slice(0, 4)) {
    const r = rides(g[0])[0];
    if (r && stale(r.trip)) void refreshTrip(r.trip, false);
  }
}

/** The routes page's rows: routes still to catch, one row for each set of the same rides, in the tab's order. */
function planRows(set: PlanSet, now: number): { rows: Plan[][]; one: boolean } {
  const live = set.plans.filter((p) => p.dep > now - MINUTE);
  return { rows: choices(ordered(live, order)), one: oneFirst(live) };
}

function paintPlans(): void {
  const box = document.getElementById('plans');
  const v = view;
  if (!box || v.v !== 'plans') return;
  const set = plansFor(v);
  const now = Date.now();
  // The tabs keep their room, so the list below never moves for them. 推荐 alone shows while the routes load and when
  // every tab would put the same route first; the other two show when they would order the list differently.
  const tabs = document.querySelector<HTMLElement>('#view .p-tabs');
  const tabsAs = (mode: 'off' | 'one' | 'all') => {
    tabs?.classList.toggle('off', mode === 'off');
    tabs?.classList.toggle('one', mode === 'one' && order === 'best');
  };
  // A state other than the list is drawn whole, and only when it changed.
  const state = (html: string, mode: 'off' | 'one' = 'off') => {
    tabsAs(mode);
    setHtml(box, html);
  };
  const otherStart =
    '<button type="button" class="row" data-field="from"><span class="lead">' + icon('map-pin') + '</span><span class="t"><span class="nm">' + tr('改选起点') + '</span></span>' + icon('chevron-right', 'chev') + '</button>';
  // No position for 我的位置, and nothing still to catch from the routes found before: ask for it.
  if (planState === 'nogps' && (!set || !set.plans.some((p) => p.dep > now - MINUTE))) {
    const last = lastStart();
    state(
      '<div class="card">' + (locating ? '<div class="row"><span class="lead">' + icon('locate-fixed') + '</span><span class="t"><span class="nm">' + tr('正在定位…') + '</span></span></div>' :
        '<button type="button" class="row action" data-locate><span class="lead">' + icon('locate-fixed') + '</span><span class="t"><span class="nm">' + tr('使用我的位置') + '</span></span></button>') +
        (last
          ? '<button type="button" class="row" data-from-last><span class="lead">' + icon('history') + '</span><span class="t"><span class="nm">' + tr('从上次的位置出发') + '</span>' +
            '<span class="meta">' + esc(last.meta) + '</span></span>' + icon('chevron-right', 'chev') + '</button>'
          : '') +
        otherStart + '</div>',
    );
    return;
  }
  if (planState === 'outside') {
    state('<div class="card"><p class="empty">' + tr('只能查奥克兰范围内的路线') + '</p>' + otherStart + '</div>');
    return;
  }
  if (!set) {
    if (planState === 'busy' || planState === 'fail' || planState === 'offline') {
      const why = tr(planState === 'busy' ? '查路线的人有点多，请稍后再试' : planState === 'offline' ? '网络连接不上' : '路线暂时查不到');
      state(
        '<div class="card"><p class="empty">' + why + '</p><button type="button" class="row action center" data-retry><span class="t"><span class="nm">' + tr('重试') + '</span></span></button></div>',
      );
    } else state('<div class="card">' + skeletonPlans(guessRows()) + '</div>', 'one');
    return;
  }
  const list = planRows(set, now);
  if (!list.rows.length) {
    const walk = set.walk;
    state(
      '<div class="card"><p class="empty">' +
        (set.plans.length ? tr('正在找下一班…') : walk ? tr('离得很近，走路约 {n} 分钟，{d}', { n: Math.max(1, Math.round(walk.secs / 60)), d: distance(walk.metres) }) : tr('附近没有合适的公交')) +
        '</p></div>',
    );
    return;
  }
  tabsAs(list.one ? 'one' : 'all');
  // The routes are brought up to date row by row: a row whose bus moved changes, the others stay as they are.
  let card = box.querySelector<HTMLElement>(':scope > .card.plist');
  if (!card) {
    box.innerHTML = '<div class="card plist"></div>';
    box.dataset.html = '';
    card = box.firstElementChild as HTMLElement;
  }
  patchRows(
    card,
    list.rows.map((g): [string, string] => {
      const k = set.plans.indexOf(g[0]);
      return ['p' + k + ':' + g[0].dep, planRow(v, g, k, now)];
    }),
  );
}

/** The rows the last search found, for the skeleton while this one loads. */
function guessRows(): number {
  return planSet ? Math.min(6, Math.max(1, choices(planSet.plans).length)) : 2;
}

function skeletonPlans(n: number): string {
  return '<div class="plan"><span class="sk p1"></span><span class="sk p2"></span><span class="sk p3"></span><span class="sk p4"></span></div>'.repeat(n);
}

function summary(p: Plan): string {
  return (p.transfers ? tr('换乘 {n} 次', { n: p.transfers }) : tr('不用换车')) + ' · ' + tr('坐 {n} 站', { n: ridden(p) }) + (p.walk >= 10 ? ' · ' + tr('走 {d}', { d: distance(p.walk) }) : '');
}

/** One choice of route: the next of its departures in full, and when the others with the same rides leave. */
function planRow(v: PlansView, group: Plan[], k: number, now: number): string {
  const p = group[0];
  const legs: string[] = [];
  for (const l of p.legs) {
    const leg = l.kind === 'walk' ? '<span class="lw">' + icon('footprints') + tr('{n} 分', { n: minutes(l.dep, l.arr) }) + '</span>' : chip(l.route, l.color);
    // A chevron goes with the leg after it, so a wrapped line never ends in one.
    legs.push(legs.length ? '<span class="p-leg">' + icon('chevron-right', 'sep') + leg + '</span>' : leg);
  }
  return (
    '<a class="plan" href="/r/' + v.from + '/' + v.to + '/' + k + '"><div class="p-top"><span class="p-min"><b>' + minutes(p.dep, p.arr) + '</b>' + tr('分钟') + '</span>' +
    '<span class="p-time">' + clock(p.dep) + ' – ' + clock(p.arr) + '</span></div><div class="p-legs">' + legs.join('') + '</div>' +
    '<div class="p-sum">' + summary(p) + '</div>' + liveHint(p, now) +
    (group.length > 1 ? '<div class="p-also">' + tr('{time} 出发', { time: group.map((x) => clock(x.dep)).join(' · ') }) + '</div>' : '') + '</a>'
  );
}

/** Where a ride stands in AT's live data: the trip, the vehicle, and the stops to get on and off at. */
function rideNow(l: RideLeg): { t: TripData; p: Progress; board: number; dest: number; now: number } | null {
  const e = trips.get(l.trip);
  if (!e) return null;
  const idx = boardAndDest(e.data.stops, l.from.id, l.to.id);
  if (!idx) return null;
  const now = Date.now() + e.skew;
  return { t: e.data, p: progress(e.data, now), board: idx[0], dest: idx[1], now };
}

/** Whether the ride gets on where its route starts, so the vehicle leaves there (发车) rather than arrives (到站). */
function originAt(l: RideLeg, x: { board: number } | null): boolean {
  return !!l.first || x?.board === 0;
}

/** A trip asked of AT and not answered yet, so its figures wait as skeletons rather than show the timetable first. */
function tripLoading(id: string): boolean {
  return !trips.has(id) && !tripGone.has(id) && !tripFailed.has(id);
}

/** The first bus of a route at its stop, on one line: live where AT has it, else by the timetable. */
function liveHint(p: Plan, now: number): string {
  const r = rides(p)[0];
  if (!r) return '';
  const where = r.from.platform ? tr('{p} 站台', { p: r.from.platform }) : r.from.name;
  const line = lineName(r.route, r.type);
  const x = rideNow(r);
  const origin = originAt(r, x);
  if (x && x.t.cancelled) return '<div class="p-live off"><span>' + esc(tr('{line}这一班已取消', { line })) + '</span></div>';
  if (x && x.p.live) {
    if (x.p.started && x.p.at > x.board + 0.02) return '<div class="p-live off"><span>' + esc(tr('{line}已开走', { line })) + '</span></div>';
    if (x.board > 0 && x.p.reached >= x.board) return '<div class="p-live"><i class="live"></i><span>' + esc(tr('{line}已到 {where}', { line, where })) + '</span></div>';
    const m = Math.round((eta(x.t, x.p, x.board, x.now) - x.now) / MINUTE);
    const said =
      m <= 0
        ? tr(origin ? '{line}即将发车 · {where}' : '{line}即将到 {where}', { line, where })
        : tr(origin ? '{line} {n} 分钟后发车 · {where}' : '{line} {n} 分钟后到 {where}', { line, n: m, where });
    return '<div class="p-live"><i class="live"></i><span>' + esc(said) + '</span></div>';
  }
  const when = x ? eta(x.t, x.p, x.board, x.now) : r.dep;
  const time = (day(when) === day(now) ? '' : day(when) + ' ') + clock(when);
  return '<div class="p-live sched">' + icon('clock') + '<span>' + esc(tr(origin ? '{line} {time} 发车 · {where}' : '{line} {time} 到 {where}', { line, time, where })) + '</span></div>';
}

// ---- one route in detail

function currentPlan(v: PlansView): Plan | null {
  return v.v === 'plan' ? (plansFor(v)?.plans[v.k] ?? null) : null;
}

function renderPlan(v: Extract<View, { v: 'plan' }>): void {
  document.title = tr('路线详情') + ' · ' + APP;
  const p = currentPlan(v);
  if (!p) {
    // Drawn in the layout the route will have, the map above, so nothing moves when it comes.
    root.innerHTML = mapBox('') + '<div class="dsheet">' + skeletonRows(4) + '</div>';
    void loadPlans(false);
    return;
  }
  // An old route brought back from storage (a reload, an old link): its bus is long gone, so the routes page looks
  // again. Not the route being followed, whose page leads back to it.
  const first = rides(p)[0];
  const set = plansFor(v);
  if (set && Date.now() - set.at > 10 * MINUTE && first && first.dep < Date.now() - 5 * MINUTE && !(journey && samePlan(journey.plan, p))) {
    go({ v: 'plans', from: v.from, to: v.to }, true);
    return;
  }
  shownPlan = p;
  syncForm(v);
  const b = endOf(v.to);
  root.innerHTML =
    mapBox('') +
    '<div class="dsheet"><div class="d-head"><div class="p-top"><span class="p-min"><b>' + minutes(p.dep, p.arr) + '</b>' + tr('分钟') + '</span>' +
    '<span class="p-time">' + tr('{time} 出发', { time: clock(p.dep) }) + ' · ' + tr('{time} 到', { time: clock(p.arr) }) + '</span></div><div class="p-sum">' + summary(p) + '</div></div>' +
    '<ol class="legs">' + legsHtml(p, b ? endName(b) : '') + '</ol></div>' +
    '<div class="actions"><div class="actions-in" id="actions"></div></div>';
  paintPlanLive();
  for (const r of rides(p)) if (stale(r.trip)) void refreshTrip(r.trip, false);
  showMap(p, { top: 72, bottom: 40, left: 40, right: 40 });
  every(15_000, () => {
    if (document.hidden) return;
    paintPlanLive();
    for (const r of rides(p)) if (stale(r.trip)) void refreshTrip(r.trip, false);
  });
}

/**
 * The map's box with the back button over it. A phone that cannot draw maps gets the short box from the start, so it
 * does not shrink once the page is up.
 */
function mapBox(cls: string, more = ''): string {
  return (
    '<div class="mapbox' + (cls ? ' ' + cls : '') + (canMap() ? '' : ' off') + '" id="map"><button type="button" class="nav-btn float" data-back aria-label="' + tr('返回') + '">' +
    icon('chevron-left', 'n') + '</button>' + more + '</div>'
  );
}

/** Puts a route's map into #map, unless the page has moved on by the time MapLibre is ready. */
function showMap(p: Plan, pad: { top: number; bottom: number; left: number; right: number }): void {
  const box = document.getElementById('map');
  if (!box) return;
  const shown = view;
  void drawPlan(box, p, dark(), pad, (l) => chip(l.route, l.color)).then((m) => {
    if (view !== shown) {
      m?.remove();
      return;
    }
    if (!m) {
      // MapLibre did not load after all (a dropped connection): the box keeps its size and says so.
      if (!box.classList.contains('off') && !box.querySelector('.map-miss')) {
        box.classList.add('miss');
        box.insertAdjacentHTML('beforeend', '<p class="map-miss">' + tr('地图暂时显示不了') + '</p>');
      }
      return;
    }
    pmap = m;
    m.onDrag(() => {
      follow = false;
    });
    if (view.v === 'journey') {
      fitStep();
      paintJourney();
    }
  });
}

function legsHtml(p: Plan, toName: string): string {
  const out: string[] = [];
  p.legs.forEach((l, i) => {
    const next = p.legs[i + 1];
    if (l.kind === 'walk') {
      const lastLeg = !next;
      const title = lastLeg
        ? tr('下车后步行 {d}', { d: distance(l.metres) })
        : next.kind === 'ride'
          ? tr(i > 0 ? '走到 {stop} 换乘' : '走到 {stop}', { stop: stopLabel(next.from) })
          : tr('步行 {d}', { d: distance(l.metres) });
      const sub = lastLeg ? tr('到 {place}', { place: toName }) : tr('步行 {d}，约 {n} 分钟', { d: distance(l.metres), n: minutes(l.dep, l.arr) });
      out.push(
        '<li class="lg walk' + (lastLeg ? ' last' : '') + '"><span class="lg-ic">' + icon(lastLeg ? 'map-pin' : 'footprints') + '</span><div class="lg-b"><div class="lg-t">' + esc(title) + '</div>' +
          '<div class="lg-s">' + esc(sub) + '</div></div></li>',
      );
      return;
    }
    const n = l.stops.length + 1;
    const color = l.color ? ' style="--c:#' + l.color + '"' : '';
    // The LED sign below says where the bus goes, as the bus itself does.
    out.push(
      '<li class="lg ride"' + color + '><span class="lg-ic">' + icon(modeIcon(l.type)) + '</span><div class="lg-b"><div class="lg-t">' + esc(tr('坐 {line}', { line: lineName(l.route, l.type) })) + '</div>' +
        '<div class="led"><b>' + esc(l.route) + '</b><span>' + esc(l.dest.toUpperCase()) + '</span></div><div class="lg-live" id="ll' + i + '"></div>' +
        '<div class="lg-s">' + esc(tr('坐 {n} 站，在 {stop} 下车', { n, stop: stopLabel(l.to) })) + '</div>' +
        (l.stops.length
          ? '<button type="button" class="lg-more" data-stops="' + i + '" aria-expanded="false">' + tr('途经 {n} 站', { n: l.stops.length }) + icon('chevron-down') + '</button>' +
            '<ol class="lg-stops" id="ls' + i + '" hidden>' + l.stops.map((s) => '<li>' + esc(s.name) + glossOf(s.id) + '</li>').join('') + '</ol>'
          : '') +
        '</div></li>',
    );
  });
  if (p.legs[p.legs.length - 1].kind === 'ride') out.push('<li class="lg walk last"><span class="lg-ic">' + icon('map-pin') + '</span><div class="lg-b"><div class="lg-t">' + esc(toName) + '</div></div></li>');
  return out.join('');
}

function glossOf(id: string): string {
  const g = id ? stopInfo(id).gloss : '';
  return g ? '<small>' + esc(g) + '</small>' : '';
}

function paintPlanLive(): void {
  const v = view;
  if (v.v !== 'plan') return;
  const p = shownPlan;
  if (!p) return;
  p.legs.forEach((l, i) => {
    if (l.kind !== 'ride') return;
    const el = document.getElementById('ll' + i);
    if (!el) return;
    const html = rideLive(l);
    if (el.dataset.html !== html) {
      el.innerHTML = html;
      el.dataset.html = html;
    }
  });
  const box = document.getElementById('actions');
  const r = rides(p)[0];
  const on = !!(r && watch && watch.trip === r.trip && watch.arrive);
  // While this route is being followed, the way back to it, at the step it is up to.
  const going = !!journey && samePlan(journey.plan, p);
  const html =
    '<button type="button" class="btn ' + (on ? 'on' : 'secondary') + '" id="remind">' + icon(on ? 'check' : 'bell') + '<span>' + (on ? tx('button', '到站提醒已开') : tr('到站提醒')) + '</span></button>' +
    '<button type="button" class="btn primary" id="' + (going ? 'resume' : 'navigate') + '">' + icon('navigation') + '<span>' + tr(going ? '继续导航' : '开始导航') + '</span></button>';
  if (box && box.dataset.html !== html) {
    box.innerHTML = html;
    box.dataset.html = html;
  }
}

/** A ride on the details page: when it comes (live where AT has it) and a link to follow it on the line page. */
function rideLive(l: RideLeg): string {
  const x = rideNow(l);
  const origin = originAt(l, x);
  const st = (cls: string, lead: string, text: string) => '<span class="lg-st' + cls + '">' + lead + '<span>' + text + '</span></span>';
  const timed = (ms: number) => tr(origin ? '{time} 发车' : '{time} 到站', { time: clock(ms) }) + ' · ' + tr('按时刻表');
  if (!x) return st('', icon('clock'), timed(l.dep));
  const link = '<a class="lg-open" href="' + urlOf({ v: 'trip', trip: x.t.trip, seq: x.t.stops[x.board].seq, dest: x.t.stops[x.dest].seq }) + '">' + tr('看车在哪') + icon('chevron-right') + '</a>';
  if (x.t.cancelled) return st(' off', '', tr('这一班已取消'));
  if (x.p.live && x.p.started && x.p.at > x.board + 0.02) return st(' off', '', tr('已开走')) + link;
  const when = eta(x.t, x.p, x.board, x.now);
  if (x.p.live) {
    if (x.board > 0 && x.p.reached >= x.board) return st(' on', '<i class="live"></i>', tr('已到站')) + link;
    const m = Math.round((when - x.now) / MINUTE);
    return st(' on', '<i class="live"></i>', m <= 0 ? tr(origin ? '即将发车' : '即将到站') : tr(origin ? '{n} 分钟后发车' : '{n} 分钟后到站', { n: m })) + link;
  }
  return st('', icon('clock'), timed(when)) + link;
}

async function remindFirstRide(): Promise<void> {
  const v = view;
  if (v.v !== 'plan') return;
  const p = shownPlan;
  const r = p ? rides(p)[0] : undefined;
  if (!r) return;
  unlockAudio();
  if (watch && watch.trip === r.trip && watch.arrive) {
    watch.arrive = false;
    if (watch.getoff) saveWatch();
    else endWatch();
    toast(tr('已关闭到站提醒'));
    paintPlanLive();
    return;
  }
  if (!trips.has(r.trip)) await refreshTrip(r.trip, true);
  const e = trips.get(r.trip);
  const idx = e ? boardAndDest(e.data.stops, r.from.id, r.to.id) : null;
  if (!e || !idx) {
    toast(tr('暂时取不到这班车的数据'));
    return;
  }
  const w = adopt(e.data, e.data.stops[idx[0]].seq).w;
  w.arrive = true;
  w.fired = w.fired.filter((k) => !k.startsWith('arrive') && k !== 'depart-soon');
  const already = settle(w, e, 'arrive');
  saveWatch();
  syncTicker();
  // Reminders only come while the page is open, which is easy to forget in WeChat.
  toast(tr('{x}，请保持本页打开', { x: already || (idx[0] === 0 ? tr('发车前 2 分钟提醒你') : tr('到站前 {n} 站提醒你', { n: settings.arrive })) }));
  paintPlanLive();
  paintWatchbar();
}

// ---- following a route

function startJourney(): void {
  const v = view;
  if (v.v !== 'plan') return;
  const p = shownPlan;
  if (!p) return;
  const a = endOf(v.from);
  const b = endOf(v.to);
  unlockAudio();
  journey = { plan: p, from: a ? endName(a) : '', to: b ? endName(b) : '', step: 0, since: Date.now() };
  saveJourney();
  toast(tr('已开始导航，请保持本页打开'));
  go({ v: 'journey' });
}

function endJourney(): void {
  const j = journey;
  if (j && watch && rides(j.plan).some((r) => r.trip === watch?.trip)) endWatch();
  journey = null;
  saveJourney();
  stopGeo();
  syncTicker();
  paintWatchbar();
  if (view.v === 'plan') paintPlanLive();
  if (view.v === 'journey') go({ v: 'route' }, true);
}

function journeySteps(j: Journey): Step[] {
  return stepsOf(j.plan);
}

function stepNow(j: Journey): Step {
  const steps = journeySteps(j);
  return steps[Math.max(0, Math.min(j.step, steps.length - 1))];
}

/** The ride the person is on or heading for. */
function rideAhead(j: Journey): RideLeg | null {
  const s = stepNow(j);
  for (let i = s.leg; i < j.plan.legs.length; i++) {
    const l = j.plan.legs[i];
    if (l.kind === 'ride') return l;
  }
  return null;
}

function renderJourney(): void {
  const j = journey;
  if (!j) {
    go({ v: 'route' }, true);
    return;
  }
  document.title = tr('导航') + ' · ' + APP;
  root.innerHTML =
    mapBox('tall', '<button type="button" class="nav-btn float right" id="recenter" aria-label="' + tr('回到我的位置') + '">' + icon('locate-fixed') + '</button>') +
    '<div class="dsheet jsheet"><div id="jcard"></div><ol class="jsteps" id="jsteps"></ol></div><div class="actions"><div class="actions-in" id="actions"></div></div>';
  follow = true;
  startGeo();
  showMap(j.plan, { top: 72, bottom: 32, left: 40, right: 40 });
  advanceJourney();
  paintJourney();
}

/**
 * Moves the route on by what has happened: near the end of a walk (by the phone's position), the vehicle gone from
 * the stop where it was waited for, or arrived at the stop to get off. Without a position the person moves on by hand.
 */
function advanceJourney(): void {
  const j = journey;
  if (!j) return;
  const steps = journeySteps(j);
  const before = j.step;
  while (j.step < steps.length - 1) {
    const s = steps[j.step];
    const l = j.plan.legs[s.leg];
    const last = steps[j.step + 1].kind === 'done';
    if (s.kind === 'walk') {
      // Near the end of the walk by the phone's position; the last walk also ends once it should long be over.
      if (nearBy(l.to, last ? 30 : 40) || (last && Date.now() > j.plan.arr + 15 * MINUTE)) {
        j.step++;
        continue;
      }
      break;
    }
    if (l.kind !== 'ride') break;
    const x = rideNow(l);
    // Only AT's live reports move a ride on, as they do the reminders; without them the phone's position does, or the
    // person by hand. The timetable alone would move on while a late bus is still on its way.
    if (s.kind === 'wait') {
      // Gone from the stop: on board, unless the phone is still by the stop, when the bus went without the person (the
      // step stays, and its card says so). An old position by the stop is checked with a new one first.
      const gone = x && x.p.live ? x.p.started && x.p.at > x.board + 0.02 : aboard(l);
      if (!gone || nearBy(l.from, 120) || (nearBy(l.from, 120, Infinity) && fixNow())) break;
      j.step++;
      continue;
    }
    // Moved on to the ride without a position to go by, then found still by the stop well after the bus left: missed.
    if (x && x.p.live && x.p.at >= x.board + 1 && nearBy(l.from, 60)) {
      j.step--;
      break;
    }
    if (x && x.p.live ? x.p.reached >= x.dest : nearBy(l.to, 80)) {
      j.step++;
      continue;
    }
    break;
  }
  if (j.step !== before) {
    if (stepNow(j).kind === 'done' && !j.doneAt) j.doneAt = Date.now();
    saveJourney();
    fitStep();
    syncTicker();
  }
  journeyWatch();
  if (view.v === 'journey') paintJourney();
  else paintWatchbar();
}

/** The phone is within r metres of a place, by a position from the last minute (or from within, when given). */
function nearBy(s: { lat: number; lon: number }, r: number, within = MINUTE): boolean {
  const h = here;
  return !!h && Date.now() - hereAt < within && metres(h.lat, h.lon, s.lat, s.lon) <= r;
}

/**
 * Asks the phone where it is now: one lying still may send no position for minutes. True while the answer is awaited,
 * so the journey waits for it; asked at most every 30 seconds, and without an answer it goes on as before.
 */
function fixNow(): boolean {
  if (fixing) return true;
  if (Date.now() - fixAt < 30_000 || !('geolocation' in navigator)) return false;
  fixing = true;
  fixAt = Date.now();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      fixing = false;
      setHere(pos.coords.latitude, pos.coords.longitude);
      advanceJourney();
    },
    () => {
      fixing = false;
      advanceJourney();
    },
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 5_000 },
  );
  return true;
}

/** Without live reports: the phone has moved on along the ride, so it got on. */
function aboard(l: RideLeg): boolean {
  return l.stops.slice(1).concat([l.to]).some((s) => nearBy(s, 120));
}

/** Reminders for the ride ahead: on the way to the stop, how far the vehicle is; on board, where to get off. */
function journeyWatch(): void {
  const j = journey;
  if (!j || stepNow(j).kind === 'done') return;
  const r = rideAhead(j);
  if (!r) return;
  const e = trips.get(r.trip);
  if (!e) {
    if (stale(r.trip)) void refreshTrip(r.trip, false);
    return;
  }
  const x = rideNow(r);
  if (!x || (x.p.live && x.p.reached >= x.dest)) return;
  const board = x.t.stops[x.board].seq;
  const dest = x.t.stops[x.dest].seq;
  // Each ride's reminders are turned on once: changed or turned off on the line page, they stay as the person left them.
  const key = r.trip + '|' + board + '|' + dest;
  if (j.armed === key) return;
  j.armed = key;
  saveJourney();
  if (watch && watch.trip === r.trip && watch.board === board && watch.dest === dest) return;
  const w = adopt(x.t, board).w;
  w.arrive = stepNow(j).kind !== 'ride';
  w.getoff = true;
  w.dest = dest;
  w.fired = [];
  // What is already due is said once rather than rung.
  const said = settle(w, e, 'arrive') || settle(w, e, 'getoff');
  saveWatch();
  syncTicker();
  if (said) toast(tr('{x}，请保持本页打开', { x: said }));
}

function fitStep(): void {
  const j = journey;
  if (!j || !pmap) return;
  const s = stepNow(j);
  pmap.fit(Math.min(s.leg, j.plan.legs.length - 1));
}

/** Where the vehicle is on the map, between the stops AT last placed it. */
function busAt(l: RideLeg): [number, number] | null {
  const x = rideNow(l);
  if (!x || (!x.p.live && !x.p.started)) return null;
  const i = Math.max(0, Math.min(Math.floor(x.p.at), x.t.stops.length - 1));
  const a = byId.get(x.t.stops[i].id);
  const b = byId.get(x.t.stops[Math.min(i + 1, x.t.stops.length - 1)].id);
  if (!a) return null;
  if (!b) return [a.lon, a.lat];
  const f = x.p.at - i;
  return [a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f];
}

function paintJourney(): void {
  const j = journey;
  if (!j || view.v !== 'journey') return;
  const steps = journeySteps(j);
  const s = stepNow(j);
  const set = (id: string, html: string) => {
    const el = document.getElementById(id);
    if (el && el.dataset.html !== html) {
      el.innerHTML = html;
      el.dataset.html = html;
    }
  };
  set('jcard', journeyCard(j, s));
  set('jsteps', steps.map((x, i) => stepRow(j, x, i)).join(''));
  set('actions', journeyActions(j, s));
  if (pmap) {
    if (here) pmap.me(here.lat, here.lon, false);
    const r = rideAhead(j);
    pmap.bus(r && s.kind !== 'walk' && s.kind !== 'done' ? busAt(r) : null);
  }
}

/**
 * The bottom bar: 结束导航, and the one thing to do now, named for the step (我到站了, 我已上车, 我已下车); 重新查路线 once
 * the bus has gone or been cancelled; at the end, only 完成.
 */
function journeyActions(j: Journey, s: Step): string {
  const primary = (id: string, mark: string, label: string) => '<button type="button" class="btn primary" id="' + id + '">' + icon(mark) + '<span>' + label + '</span></button>';
  if (s.kind === 'done') return primary('jdone', 'check', tr('完成'));
  const end = '<button type="button" class="btn secondary" id="jend">' + icon('x') + '<span>' + tr('结束导航') + '</span></button>';
  const l = j.plan.legs[s.leg];
  const ahead = rideAhead(j);
  if (missedNow(j, s) || (s.kind !== 'ride' && ahead && rideNow(ahead)?.t.cancelled)) return end + primary('replan', 'route', tr('重新查路线'));
  if (s.kind === 'wait') return end + primary('jnext', modeIcon(l.kind === 'ride' ? l.type : 3), tr('我已上车'));
  if (s.kind === 'ride') return end + primary('jnext', 'circle-check', tr('我已下车'));
  const next = j.plan.legs[s.leg + 1];
  return end + (next && next.kind === 'ride' ? primary('jnext', 'map-pin', tr('我到站了')) : primary('jnext', 'flag', tr('我到了')));
}

/** The vehicle waited for has gone without the person: AT saw it leave while the phone stayed by the stop. */
function missedNow(j: Journey, s: Step): boolean {
  const l = j.plan.legs[s.leg];
  const x = s.kind === 'wait' && l.kind === 'ride' ? rideNow(l) : null;
  return !!x && x.p.live && x.p.started && x.p.at > x.board + 0.02;
}

/** After a missed bus, the next one of the same line at that stop, from the stop's departures. */
function nextBus(l: RideLeg): string {
  if (!l.from.code) return '';
  const b = boardOf(l.from.code);
  if (!b.loading && Date.now() - b.tried > 20_000 && (!b.data || Date.now() - b.fetched > 30_000)) {
    void loadBoard(b, false).then(() => {
      if (view.v === 'journey') paintJourney();
    });
  }
  if (!b.data) return b.failed ? '' : SK_LINE;
  const now = Date.now() + b.skew;
  const same = upcoming(b, now).filter((d) => d.route === l.route && !d.cancelled && d.trip !== l.trip && d.at > now);
  const d = same.find((x) => x.dest === l.dest) ?? same[0];
  if (!d) return tr('两小时内没有下一班');
  const m = Math.round((d.at - now) / MINUTE);
  const x =
    d.live && m < 60
      ? m <= 0
        ? tr(d.first ? '即将发车' : '即将到站')
        : tr(d.first ? '{n} 分钟后发车' : '{n} 分钟后到站', { n: m })
      : tr(d.first ? '{time} 发车' : '{time} 到站', { time: clock(d.at) }) + (d.live ? '' : ' · ' + tr('按时刻表'));
  return tr('下一班 {x}', { x });
}

/** A skeleton for the big figure and for a line of the journey card, while AT has not answered yet. */
const SK_BIG = '<span class="sk jc-sk big"></span>';
const SK_LINE = '<span class="sk jc-sk"></span>';

/** "70 路 5 分钟后到站", for the walk to the stop. */
function busLine(l: RideLeg): string {
  const line = lineName(l.route, l.type);
  const x = rideNow(l);
  if (!x && tripLoading(l.trip)) return SK_LINE;
  const origin = originAt(l, x);
  if (x && x.t.cancelled) return '<span class="off">' + esc(tr('{line}这一班已取消', { line })) + '</span>';
  if (x && x.p.live) {
    if (x.p.started && x.p.at > x.board + 0.02) return '<span class="off">' + esc(tr('{line}已开走', { line })) + '</span>';
    if (x.board > 0 && x.p.reached >= x.board) return '<span class="on"><i class="live"></i>' + esc(tr('{line}已到站', { line })) + '</span>';
    const m = Math.round((eta(x.t, x.p, x.board, x.now) - x.now) / MINUTE);
    const said = m <= 0 ? tr(origin ? '{line}即将发车' : '{line}即将到站', { line }) : tr(origin ? '{line} {n} 分钟后发车' : '{line} {n} 分钟后到站', { line, n: m });
    return '<span class="on"><i class="live"></i>' + esc(said) + '</span>';
  }
  const time = clock(x ? eta(x.t, x.p, x.board, x.now) : l.dep);
  return esc(tr(origin ? '{line} {time} 发车' : '{line} {time} 到站', { line, time }) + ' · ' + tr('按时刻表'));
}

/**
 * What to do now, in the same six lines for walking, waiting and riding: the kind of step, where, the bus, one big
 * figure and two lines under it. They are there from the first paint and wait as skeletons until AT answers, so a
 * reload or the next step changes words without moving the steps below.
 */
function journeyCard(j: Journey, s: Step): string {
  const legs = j.plan.legs;
  if (s.kind === 'done') return '<div class="jc"><div class="jc-k">' + icon('flag') + tr('到了') + '</div><div class="jc-big">' + esc(j.to) + '</div></div>';
  const l = legs[s.leg];
  const card = (mark: string, kind: string, title: string, ride: RideLeg | null, big: string, sub: string, sub2: string, off: boolean) =>
    '<div class="jc' + (off ? ' off' : '') + '"><div class="jc-k">' + icon(mark) + kind + '</div><div class="jc-t">' + esc(title) + '</div>' +
    '<div class="jc-line">' + (ride ? chip(ride.route, ride.color) + '<span>' + tr('往 {dest}', { dest: esc(ride.dest) }) + '</span>' : '') + '</div>' +
    '<div class="jc-big">' + big + '</div><div class="jc-s">' + sub + '</div><div class="jc-s">' + sub2 + '</div></div>';
  if (l.kind === 'walk') {
    const next = legs[s.leg + 1];
    const ride = next && next.kind === 'ride' ? next : null;
    const left = here && Date.now() - hereAt < MINUTE ? metres(here.lat, here.lon, l.to.lat, l.to.lon) : null;
    const big = left !== null ? tr('还有 {d}', { d: distance(left) }) : tr('约 {n} 分钟', { n: minutes(l.dep, l.arr) });
    const sub = ride ? busLine(ride) : tr('步行 {d}', { d: distance(l.metres) }) + ' · ' + tr('{time} 到', { time: clock(l.arr) });
    return card('footprints', tx('step', '步行'), tr('走到 {stop}', { stop: ride ? stopLabel(ride.from) : j.to }), ride, esc(big), sub, '', false);
  }
  const x = rideNow(l);
  const loading = !x && tripLoading(l.trip);
  if (s.kind === 'wait') {
    const origin = originAt(l, x);
    let big = SK_BIG;
    let sub = SK_LINE;
    let off = false;
    if (x && x.t.cancelled) {
      big = tr('这一班已取消');
      sub = '';
      off = true;
    } else if (missedNow(j, s)) {
      big = esc(tr('{line}已经开走了', { line: lineName(l.route, l.type) }));
      sub = nextBus(l);
      off = true;
    } else if (x) {
      const m = Math.round((eta(x.t, x.p, x.board, x.now) - x.now) / MINUTE);
      big = x.p.live && x.board > 0 && x.p.reached >= x.board ? tr('已到站') : m <= 0 ? tr(origin ? '即将发车' : '即将到站') : tr('{n} 分钟', { n: m });
      const when = tr(origin ? '{time} 发车' : '{time} 到站', { time: clock(eta(x.t, x.p, x.board, x.now)) });
      sub = x.p.live ? (x.p.started && x.board > x.p.reached ? tr('还有 {n} 站', { n: x.board - x.p.reached }) + ' · ' : '') + when : when + ' · ' + tr('按时刻表');
    } else if (!loading) {
      big = tr(origin ? '{time} 发车' : '{time} 到站', { time: clock(l.dep) });
      sub = tr('按时刻表');
    }
    return card('clock', tx('step', '等车'), tr('在 {stop} 等车', { stop: stopLabel(l.from) }), l, big, sub, '', off);
  }
  // Without AT's data for this bus there is no counting stops: just when it gets there, by the timetable.
  let big = SK_BIG;
  let sub = SK_LINE;
  let next = '';
  if (x) {
    const left = Math.max(0, x.dest - x.p.reached);
    const at = eta(x.t, x.p, x.dest, x.now);
    big = left === 0 ? tr('已到站') : left === 1 ? tr('下一站下车') : tr('还有 {n} 站下车', { n: left });
    sub = tr('约 {n} 分钟', { n: minutes(x.now, at) }) + ' · ' + tr('{time} 到', { time: clock(at) }) + (x.p.live ? '' : ' · ' + tr('按时刻表'));
    const n = left > 1 && x.p.reached + 1 < x.t.stops.length ? stopInfo(x.t.stops[x.p.reached + 1].id) : null;
    next = n ? esc(tr('下一站 {stop}', { stop: n.name + (n.gloss ? ' · ' + n.gloss : '') })) : '';
  } else if (!loading) {
    big = tr('{time} 到', { time: clock(l.arr) });
    sub = tr('按时刻表');
  }
  return card(modeIcon(l.type), tx('step', '乘车'), tr('在 {stop} 下车', { stop: stopLabel(l.to) }), l, big, sub, next, false);
}

/** The steps of the route as a list to read; the bar below moves them on. */
function stepRow(j: Journey, s: Step, i: number): string {
  const cls = i < j.step ? ' past' : i === j.step ? ' on' : '';
  let mark = 'flag';
  let label = tr('到达 {place}', { place: j.to });
  if (s.kind !== 'done') {
    const l = j.plan.legs[s.leg];
    if (l.kind === 'walk') {
      mark = 'footprints';
      label = tr('步行 {d}', { d: distance(l.metres) });
    } else if (s.kind === 'wait') {
      mark = 'clock';
      label = tr('在 {stop} 等 {line}', { stop: stopLabel(l.from), line: lineName(l.route, l.type) });
    } else {
      mark = modeIcon(l.type);
      label = tr('坐 {n} 站，在 {stop} 下车', { n: l.stops.length + 1, stop: l.to.name });
    }
  }
  return '<li class="js' + cls + '">' + icon(i < j.step ? 'check' : mark) + '<span>' + esc(label) + '</span></li>';
}

function journeyLine(j: Journey): string {
  const s = stepNow(j);
  if (s.kind === 'done') return tr('已到 {stop}', { stop: j.to });
  const l = j.plan.legs[s.leg];
  const going = tr('导航中') + ' · ';
  if (l.kind === 'walk') {
    const next = j.plan.legs[s.leg + 1];
    return going + tr('走到 {stop}', { stop: next && next.kind === 'ride' ? stopLabel(next.from) : j.to });
  }
  const x = rideNow(l);
  if (s.kind === 'wait') {
    const line = lineName(l.route, l.type);
    if (missedNow(j, s)) return going + tr('{line}已经开走了', { line });
    const m = x ? Math.round((eta(x.t, x.p, x.board, x.now) - x.now) / MINUTE) : null;
    const when = m !== null && x?.p.live ? ' · ' + (m <= 0 ? tr(originAt(l, x) ? '即将发车' : '即将到站') : tr('{n} 分钟', { n: m })) : '';
    return going + tr('等 {line}', { line }) + when;
  }
  return going + tr('还有 {n} 站下车', { n: x ? Math.max(0, x.dest - x.p.reached) : l.stops.length + 1 });
}

function jumpStep(i: number): void {
  const j = journey;
  if (!j) return;
  j.step = Math.max(0, Math.min(i, journeySteps(j).length - 1));
  if (stepNow(j).kind === 'done') j.doneAt = j.doneAt ?? Date.now();
  else j.doneAt = undefined;
  saveJourney();
  fitStep();
  journeyWatch();
  syncTicker();
  paintJourney();
}

function startGeo(): void {
  if (geoWatch >= 0 || !('geolocation' in navigator)) return;
  geoWatch = navigator.geolocation.watchPosition(
    (pos) => {
      setHere(pos.coords.latitude, pos.coords.longitude);
      write(GEO_KEY, '1');
      if (pmap && journey) pmap.me(pos.coords.latitude, pos.coords.longitude, follow && stepNow(journey).kind === 'walk');
      advanceJourney();
    },
    (err) => {
      if (err.code === 1) {
        write(GEO_KEY, '0');
        stopGeo();
      }
    },
    { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
  );
}

function stopGeo(): void {
  if (geoWatch >= 0) navigator.geolocation.clearWatch(geoWatch);
  geoWatch = -1;
}

function replan(): void {
  const j = journey;
  if (!j) return;
  const last = j.plan.legs[j.plan.legs.length - 1];
  const to: Spot = { name: j.to || tr('终点'), sub: '', lat: last.to.lat, lon: last.to.lon };
  endJourney();
  form = { from: 'here', to };
  saveForm();
  go({ v: 'plans', from: 'here', to: endKey(to) }, true);
}

// ---- my settings

function stepper(key: 'arrive' | 'getoff'): string {
  const v = settings[key];
  return (
    '<span class="stepper"><button type="button" data-step="' + key + '" data-d="-1" aria-label="' + tr('少一站') + '"' + (v <= 1 ? ' disabled' : '') + '>' + icon('minus') + '</button>' +
    '<button type="button" data-step="' + key + '" data-d="1" aria-label="' + tr('多一站') + '"' + (v >= LIMITS[key] ? ' disabled' : '') + '>' + icon('plus') + '</button></span>'
  );
}

/** How early a reminder comes: 到站提醒 or 下车提醒, "提前 N 站" under it, and the stepper at the end of the row. */
function leadItem(key: 'arrive' | 'getoff'): string {
  return (
    '<div class="item" data-lead="' + key + '">' + icon(key === 'arrive' ? 'bell' : 'bell-ring') + '<span class="t">' + tr(key === 'arrive' ? '到站提醒' : '下车提醒') +
    '<small>' + tr('提前 {n} 站', { n: settings[key] }) + '</small></span>' + stepper(key) + '</div>'
  );
}

/** A setting that is on or off; the whole row is the switch. */
function toggle(key: 'sound' | 'vibrate' | 'big', label: string, mark: string): string {
  return (
    '<button type="button" class="item" role="switch" aria-checked="' + settings[key] + '" data-set="' + key + '">' + icon(mark) + '<span class="t">' + label + '</span>' +
    '<span class="switch"></span></button>'
  );
}

function source(href: string, name: string, what: string, mark: string): string {
  return (
    '<a class="item" href="' + href + '" target="_blank" rel="noopener">' + icon(mark) + '<span class="t">' + name + '<small>' + what + '</small></span>' +
    icon('external-link', 'chev') + '</a>'
  );
}

/** The languages offered, each named in itself, so anyone can find their own. */
const LANGS: Array<[LangChoice, string]> = [
  ['auto', ''],
  ['zh', '简体中文'], // zh only: each language named in itself
  ['en', 'English'],
];
const LOOKS: Array<[Look, string]> = [
  ['auto', '跟随系统'],
  ['light', '浅色'],
  ['dark', '深色'],
];

function langName(c: LangChoice): string {
  return c === 'auto' ? tr('跟随系统') : (LANGS.find((x) => x[0] === c)?.[1] ?? '');
}

function lookName(c: Look): string {
  return tr(LOOKS.find((x) => x[0] === c)?.[1] ?? '跟随系统');
}

/** A row of 我的 that opens a choice, with the one chosen at the end. */
function choiceItem(id: string, mark: string, label: string, value: string): string {
  return (
    '<button type="button" class="item" id="' + id + '">' + icon(mark) + '<span class="t">' + label + '</span><span class="v">' + esc(value) + '</span>' +
    icon('chevron-right', 'chev') + '</button>'
  );
}

function openChoices(title: string, attr: string, list: Array<[string, string]>, current: string): void {
  openSheet(
    title,
    '<div class="sheet-list">' +
      list
        .map(
          (x) =>
            '<button type="button" class="item pickone" ' + attr + '="' + x[0] + '" aria-pressed="' + (x[0] === current) + '"><span class="t">' + esc(x[1]) + '</span>' +
            (x[0] === current ? icon('check', 'chev') : '') + '</button>',
        )
        .join('') +
      '</div>',
  );
}

function renderMe(): void {
  document.title = tr('我的') + ' · ' + APP;
  root.innerHTML =
    '<header class="nav plain"><div class="nav-in"><h1 class="ttl">' + tr('我的') + '</h1></div></header><div class="page">' +
    '<div class="gt">' + tr('常用地址') + '</div><div class="card" id="saved">' + savedItems() + '</div>' +
    '<div class="gt">' + tr('提醒') + '</div><div class="card">' + leadItem('arrive') + leadItem('getoff') + toggle('sound', tr('提示音'), 'volume-2') +
    // A phone that cannot vibrate (an iPhone) has no switch for it.
    (typeof navigator.vibrate === 'function' ? toggle('vibrate', tr('震动'), 'vibrate') : '') +
    '</div><p class="gnote">' + tr('提醒时请保持本页打开，锁屏后不会提醒') + '</p>' +
    '<div class="gt">' + tr('显示') + '</div><div class="card">' +
    choiceItem('lang', 'languages', tr('语言'), langName(langChoice())) +
    choiceItem('look', 'sun-moon', tr('外观'), lookName(lookChoice())) +
    toggle('big', tr('大字模式'), 'type') + '</div>' +
    '<div class="gt">' + tr('关于') + '</div><div class="card">' +
    '<button type="button" class="item" id="about">' + icon('info') + '<span class="t">' + tr('数据来源') + '</span><span class="v">' + list(['AT', 'Transitous', 'OSM']) + '</span>' + icon('chevron-right', 'chev') + '</button>' +
    '<a class="item" href="' + SOURCE + '" target="_blank" rel="noopener">' + icon('code') + '<span class="t">' + tr('源代码') + '</span><span class="v">GitHub</span>' + icon('external-link', 'chev') + '</a>' +
    '<a class="item" href="mailto:' + CONTACT + '">' + icon('mail') + '<span class="t">' + tr('联系') + '</span><span class="v">' + CONTACT + '</span></a>' +
    '</div><p class="gnote">' + tr('非官方网站') + '</p></div>';
}

function savedItems(): string {
  const rows = loadSaved().map(
    (s, i) =>
      '<button type="button" class="item" data-edit="' + i + '">' + icon(iconOf(s.label)) + '<span class="t">' + esc(labelText(s.label)) + '<small>' + esc(s.label === s.name ? s.sub || s.name : s.name) + '</small></span>' +
      icon('chevron-right', 'chev') + '</button>',
  );
  rows.push('<button type="button" class="item action" id="add-saved">' + icon('plus') + '<span class="t">' + tr('添加地址') + '</span></button>');
  return rows.join('');
}

function openAddSaved(): void {
  const saved = loadSaved();
  const rows = LABELS.map(
    (pair) =>
      '<button type="button" class="item" data-label="' + pair[0] + '">' + icon(pair[1]) + '<span class="t">' + labelText(pair[0]) + '</span>' +
      (saved.some((s) => s.label === pair[0]) ? '<span class="v">' + tr('已设置') + '</span>' : '') + icon('chevron-right', 'chev') + '</button>',
  );
  rows.push('<button type="button" class="item" data-label="">' + icon('map-pin') + '<span class="t">' + tr('其他地点') + '</span>' + icon('chevron-right', 'chev') + '</button>');
  openSheet(tr('添加常用地址'), '<div class="sheet-list">' + rows.join('') + '</div>');
}

/** 管理 on 查路线: the kept places to change or add to, in a sheet over the page. */
function openManage(): void {
  openSheet(tr('常用地址'), '<div class="sheet-list">' + savedItems() + '</div>');
}

function openSaved(i: number): void {
  const s = loadSaved()[i];
  if (!s) return;
  openSheet(
    labelText(s.label),
    '<div class="sheet-list"><div class="item">' + icon(iconOf(s.label)) + '<span class="t">' + esc(s.name) + (s.sub ? '<small>' + esc(s.sub) + '</small>' : '') + '</span></div>' +
      '<button type="button" class="item" data-label="' + esc(s.label) + '">' + icon('pencil') + '<span class="t">' + tr('更换地址') + '</span>' + icon('chevron-right', 'chev') + '</button>' +
      '<button type="button" class="item danger" data-unsave="' + i + '">' + icon('trash-2') + '<span class="t">' + tr('删除') + '</span></button></div>',
  );
}

function removeSaved(i: number): void {
  const list = loadSaved();
  if (!list[i]) return;
  list.splice(i, 1);
  storeSaved(list);
  closeSheet();
  toast(tr('已删除'));
  const box = document.getElementById('saved');
  if (box) box.innerHTML = savedItems();
  if (view.v === 'route') paintRouteLists();
}

function openAbout(): void {
  // The only place the sources are named now that the pages carry no credit line, so their licences are here too.
  openSheet(
    tr('数据来源'),
    '<div class="sheet-list">' +
      source('https://at.govt.nz', 'Auckland Transport', tr('公交、火车和渡轮') + ' · CC BY 4.0', 'bus-front') +
      source('https://transitous.org/sources/', 'Transitous', tr('查路线'), 'route') +
      source('https://www.openstreetmap.org/copyright', 'OpenStreetMap', tr('地图和步行路线') + ' · ODbL', 'map') +
      source('https://openfreemap.org', 'OpenFreeMap', tr('地图图层'), 'map-pinned') +
      source('https://open-meteo.com', 'Open-Meteo', tr('天气') + ' · CC BY 4.0', 'cloud-sun') +
      source('https://www.deepl.com', 'DeepL', tr('通知翻译'), 'megaphone') +
      '</div>',
  );
}

function step(key: 'arrive' | 'getoff', d: number): void {
  settings[key] = Math.max(1, Math.min(LIMITS[key], settings[key] + d));
  saveSettings();
  const v = settings[key];
  // Changed in place, so the button tapped keeps its focus.
  for (const row of Array.from(document.querySelectorAll<HTMLElement>('[data-lead="' + key + '"]'))) {
    const small = row.querySelector('small');
    if (small) small.textContent = tr('提前 {n} 站', { n: v });
    const buttons = row.querySelectorAll<HTMLButtonElement>('.stepper button');
    if (buttons.length === 2) {
      buttons[0].disabled = v <= 1;
      buttons[1].disabled = v >= LIMITS[key];
    }
  }
  if (tripPage) paintTrip();
}

function flip(key: 'sound' | 'vibrate' | 'big', el: HTMLElement): void {
  settings[key] = !settings[key];
  saveSettings();
  el.setAttribute('aria-checked', String(settings[key]));
  if (key === 'sound' && settings.sound) {
    unlockAudio();
    chime(1);
  }
  if (key === 'vibrate' && settings.vibrate) buzz([150]);
}

// ---- the sheet that slides up from the bottom

function openSheet(title: string, body: string): void {
  window.clearTimeout(sheetTimer);
  setText('sheet-title', title);
  const box = document.getElementById('sheet-body');
  if (box) {
    box.innerHTML = body;
    box.scrollTop = 0;
  }
  sheetEl.hidden = false;
  void sheetEl.offsetWidth;
  sheetEl.classList.add('on');
}

function closeSheet(now = false): void {
  if (sheetEl.hidden) return;
  sheetEl.classList.remove('on');
  window.clearTimeout(sheetTimer);
  if (now || reduceMotion) sheetEl.hidden = true;
  else sheetTimer = window.setTimeout(() => (sheetEl.hidden = true), 300);
}

function editBody(): string {
  return (
    leadItem('getoff') +
    '<div class="sheet-foot"><button type="button" class="btn secondary" id="getoff-off">' + icon('bell-off') + '<span>' + tr('关闭下车提醒') + '</span></button></div>'
  );
}

// ---- wiring

function refreshView(manual: boolean): void {
  lastInput = Date.now();
  if (view.v === 'stop') void loadStop(manual);
  else if (view.v === 'trip') void refreshTrip(view.trip, manual);
  else if (view.v === 'home') void refreshHome(manual);
  else if (view.v === 'plans') void loadPlans(manual);
}

/** Taps on the route pages, the kept places and the step-by-step page; true when one was handled. */
function routeClick(target: Element): boolean {
  const field = target.closest<HTMLElement>('[data-field]');
  if (field) {
    go({ v: 'pick', field: field.dataset.field === 'from' ? 'from' : 'to', label: '' });
    return true;
  }
  const spot = target.closest<HTMLElement>('[data-spot]');
  if (spot) {
    chooseSpot(spot.dataset.spot ?? '');
    return true;
  }
  if (target.closest('[data-from-last]')) {
    const v = view;
    const s = lastStart()?.spot;
    if (s && (v.v === 'plans' || v.v === 'plan')) {
      form.from = s;
      saveForm();
      go({ v: 'plans', from: endKey(s), to: v.to }, true);
    }
    return true;
  }
  const saved = target.closest<HTMLElement>('[data-saved]');
  if (saved) {
    const s = loadSaved()[Number(saved.dataset.saved)];
    if (s) routeTo(savedSpot(s));
    return true;
  }
  const dest = target.closest<HTMLElement>('[data-dest]');
  if (dest) {
    const s = recentDests()[Number(dest.dataset.dest)];
    if (s) routeTo(s);
    return true;
  }
  const label = target.closest<HTMLElement>('[data-label]');
  if (label) {
    closeSheet(true);
    go({ v: 'pick', field: 'save', label: label.dataset.label ?? '' });
    return true;
  }
  const ord = target.closest<HTMLElement>('[data-order]');
  if (ord) {
    const o = ord.dataset.order;
    setOrder(o === 'transfers' || o === 'walk' ? o : 'best');
    return true;
  }
  const more = target.closest<HTMLElement>('[data-stops]');
  if (more) {
    const list = document.getElementById('ls' + (more.dataset.stops ?? ''));
    if (list) {
      list.hidden = !list.hidden;
      more.setAttribute('aria-expanded', String(!list.hidden));
    }
    return true;
  }
  const edit = target.closest<HTMLElement>('[data-edit]');
  if (edit) {
    openSaved(Number(edit.dataset.edit));
    return true;
  }
  const unsave = target.closest<HTMLElement>('[data-unsave]');
  if (unsave) {
    removeSaved(Number(unsave.dataset.unsave));
    return true;
  }
  const langPick = target.closest<HTMLElement>('[data-lang]');
  if (langPick) {
    const c = (langPick.dataset.lang ?? 'auto') as LangChoice;
    closeSheet();
    // Reloaded in the new language; the same choice again changes nothing.
    if (c !== langChoice()) {
      saveLang(c);
      location.reload();
    }
    return true;
  }
  const lookPick = target.closest<HTMLElement>('[data-look]');
  if (lookPick) {
    saveLook((lookPick.dataset.look ?? 'auto') as Look);
    applyLook();
    closeSheet();
    // The page takes the new colours by itself; the bar colours and a map are drawn again.
    render(view);
    return true;
  }
  const id = target.closest<HTMLElement>('[id]')?.id ?? '';
  if (id === 'swap') swapEnds();
  else if (id === 'go-plans') {
    const to = form.to;
    if (to) go({ v: 'plans', from: endKey(form.from), to: endKey(to) });
  } else if (id === 'manage-saved') openManage();
  else if (id === 'fav') toggleStar();
  else if (id === 'lang') openChoices(tr('语言'), 'data-lang', LANGS.map((x) => [x[0], langName(x[0])]), langChoice());
  else if (id === 'look') openChoices(tr('外观'), 'data-look', LOOKS.map((x) => [x[0], tr(x[1])]), lookChoice());
  else if (id === 'remind') void remindFirstRide();
  else if (id === 'navigate') startJourney();
  else if (id === 'resume') go({ v: 'journey' });
  else if (id === 'recenter') {
    follow = true;
    if (here && pmap) pmap.me(here.lat, here.lon, true);
    else fitStep();
  } else if (id === 'jnext') {
    if (journey) jumpStep(journey.step + 1);
  } else if (id === 'jend' || id === 'jdone') endJourney();
  else if (id === 'replan') replan();
  else if (id === 'add-saved') openAddSaved();
  else if (id === 'about') openAbout();
  else return false;
  return true;
}

document.addEventListener('click', (e) => {
  const target = e.target as Element;
  if (target.closest('[data-close]')) {
    closeSheet();
    return;
  }
  if (target.closest('[data-back]')) {
    back();
    return;
  }
  const jump = target.closest<HTMLElement>('[data-jump]');
  if (jump) {
    document.getElementById(jump.dataset.jump ?? '')?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    return;
  }
  if (routeClick(target)) return;
  const pick = target.closest<HTMLElement>('[data-pick]');
  if (pick) {
    pickDest(Number(pick.dataset.pick));
    return;
  }
  if (target.closest('#b-main')) {
    const next = bannerTarget;
    hideBanner();
    if (next && urlOf(next) !== location.pathname) go(next);
    return;
  }
  if (target.closest('#b-x')) {
    hideBanner();
    return;
  }
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (link) {
    const href = link.getAttribute('href') ?? '';
    if (!href.startsWith('/') || link.target === '_blank' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const next = parse(href);
    if (urlOf(next) === location.pathname) window.scrollTo(0, 0);
    else go(next);
    return;
  }
  const segButton = target.closest<HTMLElement>('[data-seg]');
  if (segButton) {
    setSeg(segButton.dataset.seg === 'recent' ? 'recent' : 'near');
    return;
  }
  const stepButton = target.closest<HTMLElement>('[data-step]');
  if (stepButton) {
    step(stepButton.dataset.step === 'getoff' ? 'getoff' : 'arrive', Number(stepButton.dataset.d));
    return;
  }
  const sw = target.closest<HTMLElement>('[data-set]');
  if (sw) {
    const key = sw.dataset.set;
    if (key === 'sound' || key === 'vibrate' || key === 'big') flip(key, sw);
    return;
  }
  const original = target.closest<HTMLButtonElement>('[data-original]');
  if (original) {
    const box = original.nextElementSibling as HTMLElement | null;
    if (box) {
      box.hidden = !box.hidden;
      original.textContent = tr(box.hidden ? '英文原文' : '收起原文');
    }
    return;
  }
  if (target.closest('[data-retry]') || target.closest('#refresh')) refreshView(true);
  else if (target.closest('[data-locate]')) locate(false);
  else if (target.closest('#arrive')) toggleArrive();
  else if (target.closest('#pick')) openPick();
  else if (target.closest('#edit')) openSheet(tr('下车提醒'), editBody());
  else if (target.closest('#getoff-on')) {
    if (tripPage && tripPage.dest !== null) pickDest(tripPage.dest);
  } else if (target.closest('#getoff-off')) getoffOff();
  else if (target.closest('#done')) endRide();
  else if (target.closest('#undo')) {
    const fn = undo;
    undo = null;
    toastEl.classList.remove('show');
    fn?.();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!sheetEl.hidden) closeSheet();
    else hideBanner();
  }
});

window.addEventListener('popstate', () => render(parse(location.pathname)));
// Something new fades in once: shown again (a cancelled search, a page come back to, a bar hidden for a while), it
// does not fade in again.
document.addEventListener('animationend', (e) => {
  if (e.animationName === 'appear') (e.target as Element).classList.remove('appear');
});
for (const type of ['pointerdown', 'keydown', 'touchstart', 'scroll']) {
  window.addEventListener(
    type,
    () => {
      lastInput = Date.now();
      // After a reload with a reminder still on, the first touch lets it make a sound again.
      // After a reload, or a lock and unlock on an iPhone, the first touch lets a reminder make a sound again.
      if (watch && type !== 'scroll' && (!audio || audio.state !== 'running')) unlockAudio();
    },
    { passive: true },
  );
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  lastInput = Date.now();
  if (titleBefore) {
    document.title = titleBefore;
    titleBefore = '';
  }
  if (awake()) keepAwake(true);
  if (view.v === 'stop') {
    const b = boards.get(stopCode);
    if (!b || Date.now() - b.fetched > 25_000) void loadStop(false);
  } else if (view.v === 'home') {
    void refreshHome(false);
  } else if (view.v === 'plans') void loadPlans(false);
  tick();
});

/** The parts of the page written in index.html, in the page's language. */
function wordShell(): void {
  document.documentElement.lang = locale();
  const tabs: Record<string, string> = { home: tr('实时公交'), route: tr('查路线'), me: tr('我的') };
  for (const tab of Array.from(tabbar.querySelectorAll<HTMLElement>('.tab'))) {
    const label = tab.querySelector('span');
    if (label) label.textContent = tabs[tab.dataset.tab ?? ''] ?? label.textContent;
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-close-label]'))) el.setAttribute('aria-label', tr('关闭'));
}

async function boot(): Promise<void> {
  applyLook();
  wordShell();
  document.documentElement.classList.toggle('big', settings.big);
  render(parse(location.pathname));
  if (await loadStops()) afterStops();
  else toast(tr('站点数据没有加载成功，请稍后刷新'));
  if (watch && !trips.has(watch.trip)) void refreshTrip(watch.trip, false);
}

void boot();
