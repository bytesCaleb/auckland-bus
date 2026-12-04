// AT's stop list packed small for the phone, with search, nearby stops and the Chinese place names.

export interface Place {
  zh: string;
  alias?: string[];
  en: string;
  kind: string;
  keywords: string[];
}

export interface Stop {
  i: number;
  id: string;
  code: string;
  name: string;
  lat: number;
  lon: number;
  station: boolean;
  mode: number;
  platform: string;
  parent: number;
  kids: number[];
  /** Normalised name with a space at each end, so whole words can be found with includes(). */
  norm: string;
  words: string[];
  gloss: string;
}

/** id, code, name, lat and lon in 1e-5 degrees, location type, vehicle type, parent station id, platform code */
export type Packed = [string, string, string, number, number, number, number, string, string];

const SHORT: Record<string, string> = {
  street: 'st',
  road: 'rd',
  avenue: 'ave',
  drive: 'dr',
  place: 'pl',
  terrace: 'tce',
  crescent: 'cres',
  highway: 'hwy',
  mount: 'mt',
  parade: 'pde',
  boulevard: 'blvd',
};

/** Lower case, no macrons or punctuation, and the street words AT abbreviates written the short way. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => SHORT[w] ?? w)
    .join(' ');
}

export function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const k = Math.PI / 180;
  const x = (bLon - aLon) * k * Math.cos(((aLat + bLat) / 2) * k);
  const y = (bLat - aLat) * k;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

export function pack(body: unknown): Packed[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error('stops');
  const out: Packed[] = [];
  for (const item of data) {
    const a = (item as { attributes?: Record<string, unknown> } | null)?.attributes;
    if (!a || typeof a.stop_id !== 'string' || typeof a.stop_name !== 'string') continue;
    out.push([
      a.stop_id,
      String(a.stop_code ?? ''),
      a.stop_name,
      Math.round(Number(a.stop_lat) * 1e5),
      Math.round(Number(a.stop_lon) * 1e5),
      Number(a.location_type ?? 0),
      Number(a.vehicle_type ?? 0),
      typeof a.parent_station === 'string' ? a.parent_station : '',
      typeof a.platform_code === 'string' ? a.platform_code : '',
    ]);
  }
  return out;
}

export function build(packed: Packed[], places: Place[]): Stop[] {
  const stops: Stop[] = packed.map((p, i) => {
    const norm = normalize(p[2]);
    return {
      i,
      id: p[0],
      code: p[1],
      name: p[2],
      lat: p[3] / 1e5,
      lon: p[4] / 1e5,
      station: p[5] === 1,
      mode: p[6],
      platform: p[8],
      parent: -1,
      kids: [],
      norm: ' ' + norm + ' ',
      words: norm.split(' '),
      gloss: '',
    };
  });
  const index = new Map(stops.map((s) => [s.id, s.i]));
  packed.forEach((p, i) => {
    const parent = p[7] ? index.get(p[7]) : undefined;
    if (parent !== undefined && parent !== i && stops[parent].station) {
      stops[i].parent = parent;
      stops[parent].kids.push(i);
    }
  });
  for (const s of stops) if (s.station && !s.mode) s.mode = s.kids.map((k) => stops[k].mode).find((m) => m) ?? 3;
  for (const s of stops) if (!s.mode) s.mode = s.parent >= 0 ? stops[s.parent].mode || 3 : 3;
  for (const p of places) {
    const keys = keywords(p);
    for (const s of stops) if (!s.gloss && keys.some((k) => s.norm.includes(k))) s.gloss = p.zh;
  }
  return stops;
}

function keywords(p: Place): string[] {
  return p.keywords.map((k) => ' ' + normalize(k) + ' ').filter((k) => k.trim());
}

/** Platforms give way to their station, once each. */
function collapse(stops: Stop[], hits: Stop[]): Stop[] {
  const seen = new Set<number>();
  const out: Stop[] = [];
  for (const s of hits) {
    const top = s.parent >= 0 ? stops[s.parent] : s;
    if (seen.has(top.i)) continue;
    seen.add(top.i);
    out.push(top);
  }
  return out;
}

export function placeStops(stops: Stop[], place: Place): Stop[] {
  const keys = keywords(place);
  const hits = stops.filter((s) => keys.some((k) => s.norm.includes(k)));
  return collapse(stops, hits).sort((a, b) => Number(b.station) - Number(a.station) || a.name.localeCompare(b.name));
}

/** Where many people go, offered on the home page of a phone that has not said where it is and has no stop to show. */
export const POPULAR = ['怀特玛塔车站', '奥克兰机场', '奥克兰市医院', '北岸医院', '米德尔莫尔医院', '奥克兰大学', '新市场', '马努考']; // zh only: keys of places.json

const CJK = /[\u3400-\u9fff]/;

export interface Results {
  places: Place[];
  stops: Stop[];
}

export function search(stops: Stop[], places: Place[], query: string): Results {
  const raw = query.trim();
  if (!raw) return { places: [], stops: [] };
  if (CJK.test(raw)) {
    const q = raw.replace(/\s+/g, '');
    const ranked = places
      .map((p) => {
        const names = [p.zh, ...(p.alias ?? [])];
        const rank = names.includes(q) ? 0 : names.some((n) => n.startsWith(q)) ? 1 : names.some((n) => n.includes(q) || q.includes(n)) ? 2 : 9;
        return { p, rank };
      })
      .filter((x) => x.rank < 9)
      .sort((a, b) => a.rank - b.rank);
    return { places: ranked.map((x) => x.p), stops: [] };
  }
  const q = normalize(raw);
  if (!q) return { places: [], stops: [] };
  if (/^\d+$/.test(q)) {
    const exact = stops.filter((s) => s.code === q);
    const prefix = stops
      .filter((s) => s.code !== q && s.code.startsWith(q))
      .sort((a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code));
    return { places: [], stops: [...exact, ...prefix].slice(0, 30) };
  }
  const tokens = q.split(' ');
  const hits = stops.filter((s) => tokens.every((t) => s.words.some((w) => w.startsWith(t))));
  const ranked = collapse(stops, hits)
    .map((s) => ({ s, rank: (s.norm.startsWith(' ' + q) ? 0 : 2) + (s.station ? 0 : 1) }))
    .sort((a, b) => a.rank - b.rank || a.s.name.length - b.s.name.length || a.s.name.localeCompare(b.s.name))
    .map((x) => x.s);
  const named = places.filter((p) => {
    const words = normalize(p.en).split(' ');
    return tokens.every((t) => words.some((w) => w.startsWith(t)));
  });
  return { places: named.slice(0, 2), stops: ranked.slice(0, 40) };
}

export interface Near {
  stop: Stop;
  dist: number;
}

export function nearby(stops: Stop[], lat: number, lon: number, limit = 15, within = 1500): Near[] {
  const out: Near[] = [];
  for (const s of stops) {
    if (s.parent >= 0) continue;
    const dist = metres(lat, lon, s.lat, s.lon);
    if (dist <= within) out.push({ stop: s, dist });
  }
  return out.sort((a, b) => a.dist - b.dist).slice(0, limit);
}
