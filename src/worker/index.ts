import { candidates, lastOfLines, merge, parseRoutes, parseStopTrips, parseTripUpdates, toEndOfDay, type RouteInfo, type StopTrip, type TripUpdate } from './departures';
import { citywide, fnv, parseAlerts, protect, relevant, splitLines, unprotect, type Alert } from './notices';
import { parsePlaces, parsePlans, parseWalk } from './plans';
import { refusal, type Refusal } from './quota';
import { local, ymd } from './time';
import { parseStopTimes, parseTrip, tripView } from './trips';
import { Usage, type UsageReport } from './usage';
import { AUCKLAND, inAuckland } from '../client/plan';

export { Usage };

export interface Env {
  ASSETS: Fetcher;
  NOTICES: KVNamespace;
  AT_KEY: string;
  DEEPL_KEY?: string;
  /** Counts the calls to AT and tells the maintainer on Telegram (usage.ts). */
  USAGE?: DurableObjectNamespace;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  /** Another address in place of AT's, for trying the worker against a stand-in. */
  AT_BASE?: string;
}

const AT = 'https://api.at.govt.nz';
const TRANSITOUS = 'https://api.transitous.org/api';
/** Transitous asks every app to say what it is and how to reach whoever runs it. */
const AGENT = 'AucklandBus/1.0 (+https://bus.sawdustmath.com; bus@sawdustmath.com)';

class Upstream extends Error {}
/** Transitous turned the request away for coming too often. */
class Busy extends Error {}

/** After Transitous says "too many", this copy of the worker leaves it alone for a minute. */
let busyUntil = 0;

/** The site's own address, which the copies of AT's answers in Cloudflare's cache are kept under. */
let origin = '';
/** Calls that reached AT and have not been handed to the Usage object yet, and a refusal from AT to hand over. */
let unreported = 0;
let refused: Refusal | null = null;
/** Until when AT is left alone after turning calls away; kept here and, for the other copies, in the cache. */
let pausedUntil = 0;

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return json({ error: 'method' }, 405);
    origin = url.origin;
    try {
      if (url.pathname === '/api/stops') return await stops(env);
      if (url.pathname === '/api/departures') return await departures(url, env, ctx);
      if (url.pathname === '/api/notices') return await notices(url, env, ctx);
      if (url.pathname === '/api/trip') return await trip(url, env, ctx);
      if (url.pathname === '/api/plan') return await plan(url, ctx);
      if (url.pathname === '/api/places') return await places(url, ctx);
      return json({ error: 'not found' }, 404);
    } catch (err) {
      if (err instanceof Busy) return json({ error: 'busy' }, 503);
      // AT is being left alone and what was asked for is not in the cache: the phone says live times are paused.
      if (pausedUntil > Date.now()) return json({ error: 'paused' }, 503);
      console.error('api', url.pathname, err instanceof Error ? err.message : String(err));
      return json({ error: 'upstream' }, 502);
    } finally {
      report(env, ctx);
    }
  },
} satisfies ExportedHandler<Env>;

/**
 * A call to Auckland Transport, its answer kept in Cloudflare's cache for ttl seconds so everyone shares it (the quota
 * is 35,000 calls a week); a "not found" is kept five minutes. Only the calls that reach AT are counted. While AT is
 * being left alone, what is in the cache is still served and anything else fails.
 */
async function at(env: Env, path: string, ttl: number): Promise<Response> {
  const key = new Request(origin + '/_at' + path);
  const hit = await caches.default.match(key);
  if (hit) return hit;
  if (await paused()) return new Response('paused', { status: 503 });
  unreported++;
  const res = await fetch((env.AT_BASE ?? AT) + path, {
    headers: { 'Ocp-Apim-Subscription-Key': env.AT_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok || res.status === 404) {
    const headers = { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'public, max-age=' + (res.ok ? ttl : 300) };
    await caches.default.put(key, new Response(res.clone().body, { status: res.status, headers }));
    return res;
  }
  const r = refusal(res.status, await res.clone().text(), Date.now());
  if (r) await pause(r);
  return res;
}

function pauseKey(): Request {
  return new Request(origin + '/_at/paused');
}

async function paused(): Promise<boolean> {
  const now = Date.now();
  if (pausedUntil > now) return true;
  const hit = await caches.default.match(pauseKey());
  const until = hit ? Number(await hit.text()) : 0;
  if (until > now) pausedUntil = until;
  return until > now;
}

/** Leaves AT alone until it said it would take calls again, in this copy of the worker and in the cache for the rest. */
async function pause(r: Refusal): Promise<void> {
  pausedUntil = r.until;
  refused = r;
  const seconds = Math.max(1, Math.ceil((r.until - Date.now()) / 1000));
  await caches.default.put(pauseKey(), new Response(String(r.until), { headers: { 'cache-control': 'public, max-age=' + seconds } }));
}

/** Hands this copy's count, and AT's refusal if there was one, to the Usage object once the answer has gone. */
function report(env: Env, ctx: ExecutionContext): void {
  if (!env.USAGE || (!unreported && !refused)) return;
  const body: UsageReport = { calls: unreported, refusal: refused };
  unreported = 0;
  refused = null;
  const usage = env.USAGE.get(env.USAGE.idFromName('at'));
  ctx.waitUntil(usage.fetch('https://usage/', { method: 'POST', body: JSON.stringify(body) }).then(
    () => undefined,
    () => undefined,
  ));
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

/** A body shared from the edge cache, with now set to this moment: phones set their clock from it. */
function fresh(body: string): string {
  return body.replace(/^\{"now":\d+/, '{"now":' + Date.now());
}

/** AT's stop list passed straight through: parsing 1.6 MB here would overrun the free plan's CPU time, so phones do it. */
async function stops(env: Env): Promise<Response> {
  const res = await at(env, '/gtfs/v3/stops', 43_200);
  if (!res.ok) throw new Upstream('stops ' + res.status);
  return new Response(res.body, {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=21600' },
  });
}

async function departures(url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  const code = url.searchParams.get('code') ?? '';
  let id = url.searchParams.get('id') ?? '';
  if (!/^\d{1,6}$/.test(code) || (id && !/^[\w-]{1,40}$/.test(id))) return json({ error: 'bad request' }, 400);
  const key = new Request(url.origin + '/api/departures?code=' + code + '&id=' + id);
  const hit = await caches.default.match(key);
  // Shared at the edge for 30 seconds; phones are told not to keep it (Cloudflare stretches a cached max-age to hours).
  // AT's vehicles report about every half minute, so asking more often mostly brings back the same answer.
  if (hit) return json(fresh(await hit.text()));

  const now = Date.now();
  if (!id) id = (await resolve(env, code)) ?? '';
  if (!id) return json({ error: 'unknown stop' }, 404);
  let trips = await stopTrips(env, id, now);
  if (!trips) {
    // AT answers 404 both for an id it no longer knows (the phone's stop list can be a day old) and for a stop with
    // no trips in the window. Looking the sign number up again tells the two apart.
    const fresh = await resolve(env, code);
    if (!fresh) return json({ error: 'unknown stop' }, 404);
    if (fresh !== id) {
      id = fresh;
      trips = await stopTrips(env, id, now);
    }
    trips ??= [];
  }
  const cands = candidates(trips, now);
  const [routes, updates, alerts] = await Promise.all([routesOf(env), tripUpdates(env, cands.map((c) => c.trip)), alertsOf(env, now)]);
  const list = merge(cands, updates ?? new Map(), routes, now);
  const lasts = toEndOfDay(now) ? lastOfLines(trips, updates ?? new Map(), routes) : null;
  const served = new Set(trips.map((t) => t.route));
  const notices = relevant(alerts, new Set([id, ...trips.map((t) => t.stop)]), served).slice(0, 6);
  const chinese = await toChinese(env, ctx, notices);
  const body = JSON.stringify({
    now,
    id,
    departures: lasts ? list.map((d) => (lasts.has(d.trip) ? { ...d, last: true } : d)) : list,
    notices: notices.map((n, i) => ({
      id: n.id,
      effect: n.effect,
      cause: n.cause,
      until: n.until,
      // The lines it names that stop here, so the page can mark their departures.
      lines: linesOf(n.lines.filter((r) => served.has(r)), routes),
      en: { title: n.header, text: n.desc },
      zh: chinese[i],
    })),
    ...(pausedUntil > now ? { paused: true } : {}),
  });
  ctx.waitUntil(caches.default.put(key, json(body, 200, { 'cache-control': 'public, max-age=30' })));
  return json(body);
}

async function resolve(env: Env, code: string): Promise<string | null> {
  const res = await at(env, '/gtfs/v3/stops?filter[stop_code]=' + code, 86_400);
  if (!res.ok) throw new Upstream('resolve ' + res.status);
  const body = await res.json<{ data?: Array<{ id?: string; attributes?: { stop_code?: string } }> }>();
  return body.data?.find((s) => s.attributes?.stop_code === code)?.id ?? null;
}

/**
 * The notices for the whole region (trains, ferries, bus changes across many routes), in effect or starting within
 * a week: the notices page shows them to a phone that has not said where it is. Shared at the edge for 5 minutes.
 */
async function notices(url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  const key = new Request(url.origin + '/api/notices');
  const hit = await caches.default.match(key);
  if (hit) return json(fresh(await hit.text()));
  const now = Date.now();
  const [routes, alerts] = await Promise.all([routesOf(env), alertsOf(env, now, 7 * 86_400_000)]);
  const list = citywide(alerts, (r) => routes.get(r)?.type, now).slice(0, 12);
  const chinese = await toChinese(env, ctx, list.map((w) => w.alert));
  const body = JSON.stringify({
    now,
    notices: list.map((w, i) => ({
      id: w.alert.id,
      effect: w.alert.effect,
      cause: w.alert.cause,
      from: w.alert.from,
      until: w.until,
      count: w.count,
      lines: linesOf(w.alert.routes, routes),
      en: { title: w.alert.header, text: w.alert.desc },
      zh: chinese[i],
    })),
  });
  ctx.waitUntil(caches.default.put(key, json(body, 200, { 'cache-control': 'public, max-age=300' })));
  return json(body);
}

/** The lines a notice names, once each as on the signs, trains and ferries first; at most six. */
function linesOf(ids: string[], routes: Map<string, RouteInfo>): Array<{ route: string; type: number; color: string | null }> {
  const seen = new Map<string, { route: string; type: number; color: string | null }>();
  for (const id of ids) {
    const r = routes.get(id);
    if (r && !seen.has(r.short)) seen.set(r.short, { route: r.short, type: r.type, color: r.color });
  }
  const order = (t: number) => (t === 2 ? 0 : t === 4 ? 1 : 2);
  return [...seen.values()].sort((a, b) => order(a.type) - order(b.type)).slice(0, 6);
}

/** "lat,lon" inside the Auckland region, or null. */
function point(raw: string | null): [number, number] | null {
  const m = /^(-?\d{1,3}(?:\.\d{1,7})?),(-?\d{1,3}(?:\.\d{1,7})?)$/.exec(raw ?? '');
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return inAuckland(lat, lon) ? [lat, lon] : null;
}

async function transitous(path: string): Promise<unknown> {
  if (Date.now() < busyUntil) throw new Busy('transitous resting');
  const res = await fetch(TRANSITOUS + path, { headers: { 'User-Agent': AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 429) {
    busyUntil = Date.now() + 60_000;
    throw new Busy('transitous 429');
  }
  if (!res.ok) throw new Upstream('transitous ' + res.status);
  return res.json();
}

/**
 * Routes from one point to another within Auckland, leaving now or at a given time. Transitous is run by volunteers
 * and asks apps to go easy on route searches, so the same search is shared at the edge for a minute.
 */
async function plan(url: URL, ctx: ExecutionContext): Promise<Response> {
  const from = point(url.searchParams.get('from'));
  const to = point(url.searchParams.get('to'));
  if (!from || !to) return json({ error: 'outside' }, 400);
  const now = Date.now();
  const asked = Number(url.searchParams.get('at') ?? '');
  const at = Number.isFinite(asked) && asked > now - 3_600_000 && asked < now + 7 * 86_400_000 ? asked : now;
  const minute = Math.floor(at / 60_000) * 60_000;
  const near = (p: [number, number]) => p[0].toFixed(4) + ',' + p[1].toFixed(4);
  const key = new Request(url.origin + '/api/plan?from=' + near(from) + '&to=' + near(to) + '&at=' + minute);
  const hit = await caches.default.match(key);
  if (hit) return json(fresh(await hit.text()));
  const body = await transitous('/v6/plan?fromPlace=' + from.join(',') + '&toPlace=' + to.join(',') + '&time=' + new Date(minute).toISOString() + '&detailedTransfers=true');
  const plans = parsePlans(body);
  if (!plans) throw new Upstream('plan shape');
  const text = JSON.stringify({ now, plans, walk: parseWalk(body) });
  ctx.waitUntil(caches.default.put(key, json(text, 200, { 'cache-control': 'public, max-age=60' })));
  return json(text);
}

/** Addresses and places in the Auckland region found by name, in the page's language where OpenStreetMap has it; kept a day. */
async function places(url: URL, ctx: ExecutionContext): Promise<Response> {
  const q = (url.searchParams.get('q') ?? '').trim().replace(/\s+/g, ' ');
  if (!q || q.length > 60) return json({ error: 'bad request' }, 400);
  const near = point(url.searchParams.get('near'));
  const bias = near ? near[0].toFixed(2) + ',' + near[1].toFixed(2) : '-36.85,174.76';
  const language = url.searchParams.get('lang') === 'en' ? 'en' : 'zh';
  const key = new Request(url.origin + '/api/places?q=' + encodeURIComponent(q.toLowerCase()) + '&near=' + bias + '&lang=' + language);
  const hit = await caches.default.match(key);
  if (hit) return json(await hit.text());
  const box = '&min=' + AUCKLAND.south + ',' + AUCKLAND.east + '&max=' + AUCKLAND.north + ',' + AUCKLAND.west;
  const found = parsePlaces(await transitous('/v1/geocode?text=' + encodeURIComponent(q) + '&language=' + language + '&type=ADDRESS,PLACE&numResults=10&place=' + bias + box));
  const text = JSON.stringify({ places: found });
  ctx.waitUntil(caches.default.put(key, json(text, 200, { 'cache-control': 'public, max-age=86400' })));
  return json(text);
}

/**
 * One trip for the line and ride pages: its stops and timetable (the same all day, cached for hours) and AT's latest
 * report of where it is. Shared at the edge for 30 seconds, like departures.
 */
async function trip(url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  const id = url.searchParams.get('id') ?? '';
  if (!/^[\w.-]{1,80}$/.test(id)) return json({ error: 'bad request' }, 400);
  const key = new Request(url.origin + '/api/trip?id=' + encodeURIComponent(id));
  const hit = await caches.default.match(key);
  if (hit) return json(fresh(await hit.text()));

  const now = Date.now();
  const path = '/gtfs/v3/trips/' + encodeURIComponent(id);
  const [infoRes, timesRes] = await Promise.all([at(env, path, 86_400), at(env, path + '/stoptimes', 21_600)]);
  if (infoRes.status === 404 || timesRes.status === 404) return json({ error: 'unknown trip' }, 404);
  if (!infoRes.ok) throw new Upstream('trip ' + infoRes.status);
  if (!timesRes.ok) throw new Upstream('stoptimes ' + timesRes.status);
  const info = parseTrip(await infoRes.json());
  const times = parseStopTimes(await timesRes.json());
  if (!info || times.length < 2) return json({ error: 'unknown trip' }, 404);
  const [routes, updates] = await Promise.all([routesOf(env), tripUpdates(env, [id])]);
  const view = tripView(id, info, times, updates?.get(id) ?? null, routes, now, updates !== null);
  const body = JSON.stringify(pausedUntil > now ? { ...view, paused: true } : view);
  // Without the live feed the answer is not worth sharing: the next phone asks AT again.
  if (updates) ctx.waitUntil(caches.default.put(key, json(body, 200, { 'cache-control': 'public, max-age=30' })));
  return json(body);
}

/**
 * The stop's trips from an hour ago to three hours ahead, and in the evening to 28:00, the end of the service day,
 * so the last one of each line is known; after midnight, also yesterday's service, whose times run past 24:00. Null
 * when AT knows none of them (see departures()).
 */
async function stopTrips(env: Env, id: string, now: number): Promise<StopTrip[] | null> {
  const t = local(now);
  const windows: Array<[string, number, number]> = [[ymd(t), Math.max(0, t.h - 1), t.h >= 18 ? 29 - t.h : 4]];
  if (t.h < 4) windows.push([ymd(local(now - 86_400_000)), 23, Math.max(5, t.h + 4)]);
  const responses = await Promise.all(
    windows.map(([date, hour, range]) =>
      at(env, '/gtfs/v3/stops/' + encodeURIComponent(id) + '/stoptrips?filter[date]=' + date + '&filter[start_hour]=' + hour + '&filter[hour_range]=' + range, 600),
    ),
  );
  if (responses.every((r) => r.status === 404)) return null;
  for (const r of responses) if (!r.ok && r.status !== 404) throw new Upstream('stoptrips ' + r.status);
  const bodies = await Promise.all(responses.filter((r) => r.ok).map((r) => r.json()));
  return bodies.flatMap(parseStopTrips);
}

let routeCache: { until: number; map: Map<string, RouteInfo> } | null = null;

async function routesOf(env: Env): Promise<Map<string, RouteInfo>> {
  if (routeCache && routeCache.until > Date.now()) return routeCache.map;
  try {
    const res = await at(env, '/gtfs/v3/routes', 43_200);
    if (!res.ok) throw new Upstream('routes ' + res.status);
    routeCache = { until: Date.now() + 3_600_000, map: parseRoutes(await res.json()) };
    return routeCache.map;
  } catch (err) {
    console.error('routes', err instanceof Error ? err.message : String(err));
    return routeCache?.map ?? new Map();
  }
}

/**
 * Live updates for just these trips; null when AT did not answer. Without them the page still shows the timetable.
 * The answers built from them are shared for 30 seconds; this keeps only a burst of the same question together.
 */
async function tripUpdates(env: Env, trips: string[]): Promise<Map<string, TripUpdate> | null> {
  const ids = [...new Set(trips)].slice(0, 60);
  if (!ids.length) return new Map();
  if (pausedUntil > Date.now()) return null;
  try {
    const res = await at(env, '/realtime/legacy/tripupdates?tripid=' + ids.map(encodeURIComponent).join(','), 5);
    if (!res.ok) throw new Upstream('tripupdates ' + res.status);
    return parseTripUpdates(await res.json());
  } catch (err) {
    console.error('tripupdates', err instanceof Error ? err.message : String(err));
    return null;
  }
}

let alertCache: { until: number; body: unknown } | null = null;

async function alertsOf(env: Env, now: number, ahead = 0): Promise<Alert[]> {
  if (!alertCache || alertCache.until < now) {
    try {
      const res = await at(env, '/realtime/legacy/servicealerts', 120);
      if (!res.ok) throw new Upstream('alerts ' + res.status);
      alertCache = { until: now + 60_000, body: await res.json() };
    } catch (err) {
      console.error('alerts', err instanceof Error ? err.message : String(err));
      if (!alertCache) return [];
    }
  }
  return parseAlerts(alertCache.body, now, ahead);
}

interface Chinese {
  title: string;
  text: string;
}

/** Each notice goes through DeepL once, line by line; the Chinese is kept in KV, keyed by the notice and its English. */
async function toChinese(env: Env, ctx: ExecutionContext, notices: Alert[]): Promise<Array<Chinese | null>> {
  const keys = notices.map((n) => 'zh2:' + n.id + ':' + fnv(n.header + '\n' + n.desc));
  const stored: Array<Chinese | null> = await Promise.all(keys.map((k) => env.NOTICES.get<Chinese>(k, 'json')));
  const missing = notices.map((_, i) => i).filter((i) => !stored[i]);
  if (missing.length && env.DEEPL_KEY) {
    try {
      const pieces: string[] = [];
      const plans = missing.map((i) => ({
        i,
        title: pieces.push(notices[i].header) - 1,
        lines: splitLines(notices[i].desc).map((l) => ({ prefix: l.prefix, at: l.text ? pieces.push(l.text) - 1 : -1 })),
      }));
      const out = await deepl(env.DEEPL_KEY, pieces);
      for (const p of plans) {
        const text = p.lines.map((l) => (l.at < 0 ? '' : (l.prefix ? l.prefix + ' ' : '') + (out[l.at] ?? ''))).join('\n').trim();
        const value = { title: out[p.title] ?? '', text };
        stored[p.i] = value;
        ctx.waitUntil(env.NOTICES.put(keys[p.i], JSON.stringify(value), { expirationTtl: 90 * 86_400 }));
      }
    } catch (err) {
      console.error('translate', err instanceof Error ? err.message : String(err));
    }
  }
  return stored;
}

async function deepl(key: string, texts: string[]): Promise<string[]> {
  const host = key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const chunks: string[][] = [];
  for (let i = 0; i < texts.length; i += 50) chunks.push(texts.slice(i, i + 50));
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const res = await fetch(host + '/v2/translate', {
        method: 'POST',
        headers: { Authorization: 'DeepL-Auth-Key ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunk.map(protect), source_lang: 'EN', target_lang: 'ZH-HANS', tag_handling: 'xml', ignore_tags: ['k'] }),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error('deepl ' + res.status);
      const body = await res.json<{ translations?: Array<{ text?: string }> }>();
      if (body.translations?.length !== chunk.length) throw new Error('deepl count');
      return body.translations.map((t) => unprotect(t.text ?? ''));
    }),
  );
  return results.flat();
}
