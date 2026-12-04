// Service alerts: which ones matter at a stop, and how their text goes through DeepL without losing English place names.

export interface Alert {
  id: string;
  effect: string;
  cause: string;
  header: string;
  desc: string;
  /** When the period in effect began, or when the next one begins; null when AT gives no start. */
  from: number | null;
  until: number | null;
  stops: string[];
  routes: string[];
  /** Every route it names, also those named together with a stop ("route 70 at this stop"), as most are. */
  lines: string[];
}

interface Translated {
  translation?: Array<{ language?: string; text?: string }>;
}

function english(t: Translated | undefined): string {
  const list = Array.isArray(t?.translation) ? t.translation : [];
  const hit = list.find((x) => x.language === 'en') ?? list[0];
  return (hit?.text ?? '').trim();
}

function num(v: unknown, fallback: number): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

interface RawAlert {
  active_period?: Array<{ start?: unknown; end?: unknown }>;
  informed_entity?: Array<{ stop_id?: unknown; route_id?: unknown; trip?: unknown }>;
  effect?: unknown;
  cause?: unknown;
  header_text?: Translated;
  description_text?: Translated;
}

/** Alerts in effect now and, given ahead (milliseconds), those whose next period starts within it. */
export function parseAlerts(body: unknown, now: number, ahead = 0): Alert[] {
  const entity = (body as { response?: { entity?: unknown } } | null)?.response?.entity;
  if (!Array.isArray(entity)) return [];
  const sec = now / 1000;
  const out: Alert[] = [];
  for (const e of entity) {
    const item = e as { id?: unknown; alert?: RawAlert } | null;
    const a = item?.alert;
    if (!a || typeof item?.id !== 'string') continue;
    const periods = (Array.isArray(a.active_period) ? a.active_period : []).map((p) => ({ start: num(p.start, 0), end: num(p.end, Infinity) }));
    const current = periods.find((p) => p.start <= sec && sec <= p.end);
    const next = periods.filter((p) => p.start > sec).sort((x, y) => x.start - y.start)[0];
    if (periods.length && !current && !(next && next.start * 1000 <= now + ahead)) continue;
    const begins = current ?? next;
    const last = periods.length ? Math.max(...periods.map((p) => p.end)) : Infinity;
    const stops: string[] = [];
    const routes: string[] = [];
    const lines: string[] = [];
    for (const ie of Array.isArray(a.informed_entity) ? a.informed_entity : []) {
      if (typeof ie?.route_id === 'string' && !ie.trip && !lines.includes(ie.route_id)) lines.push(ie.route_id);
      if (typeof ie?.stop_id === 'string') stops.push(ie.stop_id);
      else if (typeof ie?.route_id === 'string' && !ie.trip) routes.push(ie.route_id);
    }
    out.push({
      id: item.id,
      effect: String(a.effect ?? ''),
      cause: String(a.cause ?? ''),
      header: english(a.header_text),
      desc: english(a.description_text),
      from: begins && begins.start > 0 ? begins.start * 1000 : null,
      until: Number.isFinite(last) ? last * 1000 : null,
      stops,
      routes,
      lines,
    });
  }
  return out;
}

const ORDER = ['NO_SERVICE', 'STOP_MOVED', 'DETOUR', 'SIGNIFICANT_DELAYS', 'REDUCED_SERVICE', 'MODIFIED_SERVICE'];

/** Alerts naming one of these stops, or one of these routes without naming stops. Closures and moved stops first. */
export function relevant(alerts: Alert[], stopIds: Set<string>, routeIds: Set<string>): Alert[] {
  const rank = (a: Alert) => {
    const i = ORDER.indexOf(a.effect);
    return i < 0 ? ORDER.length : i;
  };
  return alerts.filter((a) => a.stops.some((s) => stopIds.has(s)) || a.routes.some((r) => routeIds.has(r))).sort((a, b) => rank(a) - rank(b));
}

export interface Wide {
  alert: Alert;
  /** Notices with the same title for the same lines, as for works on several nights. */
  count: number;
  until: number | null;
}

const WIDE_ORDER = ['NO_SERVICE', 'SIGNIFICANT_DELAYS', 'REDUCED_SERVICE', 'MODIFIED_SERVICE', 'DETOUR', 'STOP_MOVED'];

/**
 * What matters across the region: trains and ferries, and the bus changes AT itself calls "Multiple Routes" (its
 * other bus notices are about one suburb). The same title for the same lines is listed once, through the one in
 * effect or else the first to start. Those in effect come first, the worst first, then the rest by when they start.
 */
export function citywide(alerts: Alert[], typeOf: (route: string) => number | undefined, now: number): Wide[] {
  const groups = new Map<string, Wide>();
  const live = (a: Alert) => a.from === null || a.from <= now;
  for (const a of alerts) {
    const wide = a.routes.some((r) => typeOf(r) === 2 || typeOf(r) === 4) || /multiple routes/i.test(a.header);
    if (!wide) continue;
    const key = a.header + '|' + [...new Set(a.routes)].sort().join(',');
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { alert: a, count: 1, until: a.until });
      continue;
    }
    g.count++;
    g.until = g.until === null || a.until === null ? null : Math.max(g.until, a.until);
    const better = live(a) ? !live(g.alert) : !live(g.alert) && (a.from ?? 0) < (g.alert.from ?? 0);
    if (better) g.alert = a;
  }
  const rank = (w: Wide) => {
    const i = WIDE_ORDER.indexOf(w.alert.effect);
    return i < 0 ? WIDE_ORDER.length : i;
  };
  return [...groups.values()].sort((x, y) => {
    const lx = live(x.alert);
    const ly = live(y.alert);
    if (lx !== ly) return lx ? -1 : 1;
    return lx ? rank(x) - rank(y) : (x.alert.from ?? 0) - (y.alert.from ?? 0);
  });
}

const SUFFIX =
  'Road|Rd|Street|St|Avenue|Ave|Drive|Dr|Place|Pl|Lane|Ln|Terrace|Tce|Crescent|Cres|Way|Highway|Hwy|Parade|Pde|Boulevard|Blvd|Close|Court|Ct|Quay|Square|Sq|Grove|Rise|Esplanade|Motorway|Bridge|Wharf|Station|Interchange|Centre|Hospital|School|College|Mall|Reserve|Beach|Village|Park';
// A capitalised word, taken whole (the lookahead stops the match ending part way through a word).
const WORD = "[A-Z\\u0100-\\u017F][A-Za-z'\\u2019\\u0100-\\u017F-]*(?![A-Za-z'\\u2019\\u0100-\\u017F-])";
// A street or a named place ("Lake Road", "Customs St East", "Sylvia Park"). Suburbs are left to DeepL, which writes
// them as "曼格雷（Mangere）"; wrapping street and suburb together made it repeat the pair.
const STREET = new RegExp('(?:' + WORD + '\\s+){0,3}' + WORD + '\\s+(?:' + SUFFIX + ')\\b(?:\\s+(?:East|West|North|South)\\b)?', 'g');
// "Stop 3473: William Sanders Retirement Village" or "Stop 2321 - Buckland Road/Massey Road": the name as on the sign.
// A colon ends it ("Stop 2468 - Buckland Road/Southern Cross Campus: A temporary stop ...").
const STOP = /(Stop\s+[A-Z]?\d{2,5})(\s*[-\u2013:]\s*)([^\n\u2022.;:]+)/g;

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Mark stop names and streets with <k> so DeepL (ignore_tags k) keeps them as they appear on signs. One line at a time. */
export function protect(text: string): string {
  const spans: Array<[number, number]> = [];
  for (const m of text.matchAll(STOP)) {
    const start = (m.index ?? 0) + m[1].length + m[2].length;
    const name = m[3].trimEnd();
    if (name) spans.push([start, start + name.length]);
  }
  for (const m of text.matchAll(STREET)) {
    const s = m.index ?? 0;
    const e = s + m[0].length;
    if (!spans.some(([a, b]) => s < b && e > a)) spans.push([s, e]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of spans) {
    out += escapeXml(text.slice(pos, s)) + '<k>' + escapeXml(text.slice(s, e)) + '</k>';
    pos = e;
  }
  out += escapeXml(text.slice(pos));
  return out;
}

export function unprotect(text: string): string {
  return text
    .replace(/<\/?k>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export interface Line {
  prefix: string;
  text: string;
}

/** Notices are short lines and bullet lists. DeepL gets each line on its own, so it cannot move bullets or line breaks. */
export function splitLines(text: string): Line[] {
  return text.split(/\r?\n/).map((raw) => {
    const m = /^(\s*(?:[\u2022*-]\s+)?)(.*)$/.exec(raw);
    return { prefix: m ? m[1].trim() : '', text: (m ? m[2] : raw).trim() };
  });
}

export function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
