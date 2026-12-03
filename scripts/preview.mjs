// Screenshots and short videos of the built page, with AT's real stop list, a real route 70 timetable
// (test/fixtures/stoptimes.json), and made-up departures, live positions, notices and weather. The page's clock is
// driven, so the bus moves along and reminders fire on cue. STOPS points at a saved copy of AT's /gtfs/v3/stops.
//   node scripts/preview.mjs          screenshots into OUT
//   node scripts/preview.mjs video    two videos: waiting with an arrival reminder, and riding to a stop
//   node scripts/preview.mjs route    the route pages, with Transitous answers from test/fixtures (the map needs a connection)
//   node scripts/preview.mjs route-video  following a route step by step
//   node scripts/preview.mjs nogps    a phone that does not share where it is, as often in WeChat

import { chromium } from 'playwright';
import { build as bundle } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const STOPS = process.env.STOPS ?? '/tmp/akl-bus-dev/stops.json';
try {
  await readFile(STOPS);
} catch {
  console.error('No stop list at ' + STOPS + '. Save AT\'s /gtfs/v3/stops once (see README) and set STOPS to it.');
  process.exit(1);
}
const OUT = process.env.OUT ?? '/tmp/akl-bus-shots';
const MODE = process.argv[2] ?? 'shots';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  const file = join('public', path === '/' ? 'index.html' : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(200, { 'content-type': TYPES['.html'] });
    res.end(await readFile('public/index.html'));
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;

const MIN = 60_000;
// The page's clock starts here; T0 in the environment (ms) sets another time of day.
const T0 = Number(process.env.T0) || Date.now();
const TRIP = '1153-07005-70200-2-0dd2f041';
const TIMES = JSON.parse(await readFile('test/fixtures/stoptimes.json', 'utf8')).data.map((d) => d.attributes);
const LATE = MIN;
const offset = (i) => (TIMES[i].arrival_time_seconds - TIMES[0].arrival_time_seconds) * 1000;
const WEATHER = { current: { temperature_2m: 19.2, weather_code: 2, is_day: 1 } };

/** Lays the timetable out so the bus left stop index i 20 seconds before t, a minute late. */
const anchorFor = (i, t) => t - 20_000 - LATE - offset(i);

// The worker's own reading of Transitous, so the route pages get what the live site would send.
await bundle({ entryPoints: ['src/worker/plans.ts'], bundle: true, format: 'esm', platform: 'node', outfile: '.wrangler/plans.mjs', logLevel: 'warning' });
const { parsePlaces, parsePlans } = await import(pathToFileURL(resolve('.wrangler/plans.mjs')).href);
const PLAN = JSON.parse(await readFile('test/fixtures/plan.json', 'utf8'));
const PLACES = JSON.parse(await readFile('test/fixtures/places.json', 'utf8'));
// Real notices for the whole region with their Chinese, as /api/notices sent them; moved by whole days to the page's
// clock, so their times of day stay as they were.
const WIDE = JSON.parse(await readFile('test/fixtures/wide.json', 'utf8'));

/** The two saved routes from Botany Town Centre into the city, moved in time so the first one's bus leaves at anchor. */
function plansAt(anchor) {
  const plans = parsePlans(PLAN);
  const d = anchor - plans[0].legs.find((l) => l.kind === 'ride').dep;
  const move = (s) => ({ ...s, at: s.at + d });
  return plans.map((p) => ({
    ...p,
    dep: p.dep + d,
    arr: p.arr + d,
    legs: p.legs.map((l) => ({ ...l, dep: l.dep + d, arr: l.arr + d, from: move(l.from), to: move(l.to), ...(l.stops ? { stops: l.stops.map(move) } : {}) })),
  }));
}

/** The trip as /api/trip sends it: AT reports the last stop the bus left. */
function tripAt(anchor, now) {
  const stops = TIMES.map((a, i) => ({ id: a.stop_id, seq: a.stop_sequence, at: anchor + offset(i), pickup: a.pickup_type, dropoff: a.drop_off_type }));
  let k = -1;
  stops.forEach((s, i) => {
    if (s.at + LATE <= now) k = i;
  });
  // Before it sets off AT already predicts when it will leave the first stop.
  const live = k < 0 ? { seq: stops[0].seq, kind: 'dep', time: stops[0].at + LATE, delay: LATE, ts: now } : { seq: stops[k].seq, kind: 'dep', time: stops[k].at + LATE, delay: LATE, ts: stops[k].at + LATE };
  return { now, trip: TRIP, route: '70', type: 3, color: null, dest: 'Britomart', via: 'Panmure', date: '2026-12-03', stops, live, cancelled: false };
}

function payload(code, now) {
  const at = (min) => now + min * 60_000;
  let n = 0;
  const dep = (route, dest, via, min, o = {}) => ({
    route, type: o.type ?? 3, color: o.color ?? null, dest, via, stop: o.stop ?? '', trip: o.trip ?? 'mock-' + code + '-' + n++, seq: o.seq ?? 5,
    first: !!o.first, at: at(min), sched: at(min - (o.late ?? 0)), live: o.live ?? true, cancelled: !!o.cancelled,
  });
  if (code === '133') {
    const train = { type: 2 };
    return {
      now, id: '133-08da14b5', notices: [],
      departures: [
        dep('STH', 'Pukekohe', null, 1, { ...train, color: 'D52923', stop: '9001-c9315521' }),
        dep('EAST', 'Manukau', null, 4, { ...train, color: '97C93D', stop: '9001-c9315521', late: 2 }),
        dep('WEST', 'Swanson', null, 6, { ...train, color: '006553', stop: '9004-91807f00' }),
        dep('ONE', 'Onehunga', null, 11, { ...train, color: '00AEEF', stop: '9002-ffdd37b7', live: false }),
        dep('STH', 'Pukekohe', null, 13, { ...train, color: 'D52923', stop: '9004-91807f00' }),
        dep('EAST', 'Manukau', null, 16, { ...train, color: '97C93D', stop: '9001-c9315521', cancelled: true }),
      ],
    };
  }
  if (code === '1760') {
    return {
      now, id: '1760-317dbc99', notices: [],
      departures: [
        dep('70', 'Britomart', 'Panmure', 6, { trip: TRIP, seq: 13 }),
        dep('711', 'Panmure', null, 9),
        dep('70', 'Britomart', 'Panmure', 22, { seq: 13, live: false }),
      ],
    };
  }
  const a = '6231-190b2aaa';
  const b = '6233-47eb8987';
  return {
    now, id: code === '6231' ? a : '31713-ed9ef80f',
    departures: [
      dep('70', 'Britomart', 'Panmure', 0.3, { stop: b, late: 2 }),
      dep('35', 'Manukau', 'Chapel Rd And Ormiston', 3, { stop: a, first: true, live: false }),
      dep('351', 'Otahuhu', 'Highbrook', 6, { stop: a }),
      dep('355', 'Mission Hts', 'Mission Heights & Ormiston', 9, { stop: a, late: 4 }),
      dep('70', 'Britomart', 'Panmure', 14, { stop: b, cancelled: true }),
      dep('353', 'Manukau', 'Preston Rd', 21, { stop: a, live: false }),
      dep('711', 'Panmure', null, 34, { stop: b }),
      dep('72C', 'Panmure', 'Cascades Rd And Pakuranga Plaza', 48, { stop: b, live: false, late: -3 }),
      dep('70', 'Britomart', 'Panmure', 75, { stop: b, live: false }),
    ],
    notices: [
      {
        id: 'n1', effect: 'STOP_MOVED', cause: 'CONSTRUCTION', until: at(60 * 24 * 20),
        en: { title: 'Stops moved: Routes 35, 351 - Te Irirangi Drive, Botany', text: 'There are roadworks on Te Irirangi Drive from Wednesday 11 November to Wednesday 23 December, between 7am and 7pm. Buses will not stop at:\n\u2022 Stop 6402: Te Irirangi Drive/Ti Rakau Drive. A temporary bus stop has been set up at 29 Lake Road.' },
        zh: { title: '站点迁移：35、351 路 - Te Irirangi Drive, Botany', text: '11 月 11 日至 12 月 23 日，每天 7:00 至 19:00，Te Irirangi Drive 道路施工。公交车不停靠：\n\u2022 站 6402：Te Irirangi Drive/Ti Rakau Drive。临时车站设在 29 Lake Road。' },
      },
      {
        id: 'n2', effect: 'DETOUR', cause: 'OTHER_CAUSE', until: at(300),
        en: { title: 'Detour: Route 70 - Pakuranga Road, Pakuranga', text: 'Due to an event, Route 70 will detour via Ti Rakau Drive and Pakuranga Highway, which may cause delays.' },
        zh: { title: '绕行：70 路 - Pakuranga Road, Pakuranga', text: '因活动封路，70 路改走 Ti Rakau Drive 和 Pakuranga Highway，可能会有延误。' },
      },
    ],
  };
}

// WebGL in a headless browser, for the route maps.
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
await mkdir(OUT, { recursive: true });
const made = [];

async function open(name, size, o = {}) {
  const video = !!o.video;
  const context = await browser.newContext({
    viewport: video ? { width: size.width * 2, height: size.height * 2 } : size,
    deviceScaleFactor: video ? 1 : 2,
    isMobile: !video && size.width < 600,
    hasTouch: size.width < 600,
    locale: 'zh-CN',
    timezoneId: 'Pacific/Auckland',
    colorScheme: o.scheme ?? 'light',
    ...(o.ua ? { userAgent: o.ua } : {}),
    ...(o.noGeo ? {} : { geolocation: { latitude: -36.9326, longitude: 174.9118 }, permissions: ['geolocation'] }),
    ...(video ? { recordVideo: { dir: join(OUT, 'raw'), size: { width: size.width * 2, height: size.height * 2 } } } : {}),
  });
  // A video is recorded at twice the size so the text stays sharp; the page is zoomed to match.
  if (video) await context.addInitScript(() => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.zoom = '2')));
  if (o.big) await context.addInitScript(() => localStorage.setItem('akl-bus-settings', JSON.stringify({ big: true })));
  // A phone that never says where it is, as WeChat on some Android phones does.
  if (o.hang) await context.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = () => {};
    navigator.geolocation.watchPosition = () => 0;
  });
  if (o.seed) await context.addInitScript((seed) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, JSON.stringify(v));
  }, o.seed);
  const p = await context.newPage();
  p.on('pageerror', (err) => console.log(name, 'page error', err.message));
  await p.clock.install({ time: T0 });
  let anchor = o.anchor ?? anchorFor(9, T0);
  const pageNow = () => p.evaluate(() => Date.now());
  await context.route('**/api/stops', (route) => route.fulfill({ path: STOPS, contentType: 'application/json' }));
  await context.route('**/api/departures*', async (route) => {
    const code = new URL(route.request().url()).searchParams.get('code');
    return route.fulfill({ json: payload(code, await pageNow()) });
  });
  // Only the trip the line pages use and the first route's bus are running; any other trip is unknown.
  const known = new Set([TRIP, parsePlans(PLAN)[0].legs.find((l) => l.kind === 'ride').trip]);
  await context.route('**/api/trip*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('id');
    if (!known.has(id)) return route.fulfill({ status: 404, json: { error: 'unknown trip' } });
    return route.fulfill({ json: { ...tripAt(anchor, await pageNow()), trip: id } });
  });
  await context.route('**/api/plan*', async (route) => route.fulfill({ json: { now: await pageNow(), plans: plansAt(anchor), walk: null } }));
  await context.route('**/api/places*', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? '';
    return route.fulfill({ json: { places: parsePlaces(/[\u3400-\u9fff]/.test(q) ? PLACES.zh : PLACES.en) } });
  });
  await context.route('**/api/notices', async (route) => {
    const now = await pageNow();
    const days = Math.round((now - WIDE.now) / 86_400_000) * 86_400_000;
    const move = (t) => (t === null ? null : t + days);
    return route.fulfill({ json: { now, notices: WIDE.notices.map((n) => ({ ...n, from: move(n.from), until: move(n.until) })) } });
  });
  await context.route('https://api.open-meteo.com/**', (route) => route.fulfill({ json: WEATHER, headers: { 'access-control-allow-origin': '*' } }));
  const shot = async (label) => {
    const file = join(OUT, name + '-' + label + '.png');
    await p.screenshot({ path: file });
    made.push(file);
    // Nothing may make the page wider than the screen: phones would let it scroll sideways.
    const wide = await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth <= w) return [];
      // The innermost things reaching past the edge of the screen, which is what pushes the page wider.
      const past = (el) => el.getBoundingClientRect().right > w + 1;
      return Array.from(document.querySelectorAll('body *'))
        .filter((el) => past(el) && !Array.from(el.children).some(past))
        .slice(0, 5)
        .map((el) => el.tagName.toLowerCase() + '.' + String(el.className.baseVal ?? el.className) + ' ' + Math.round(el.getBoundingClientRect().left) + '-' + Math.round(el.getBoundingClientRect().right) + ' "' + (el.textContent ?? '').slice(0, 30) + '"');
    });
    if (wide.length) console.log('WIDER THAN THE SCREEN', name, label, wide.join(' | '));
  };
  /** Moves the page's clock on until AT would report the bus leaving stop index i, then lets the page catch up. */
  const advanceTo = async (i, settle = 1600) => {
    const target = anchor + offset(i) + LATE + 5_000;
    const now = await pageNow();
    if (target > now) await p.clock.fastForward(Math.round(target - now));
    await p.waitForTimeout(settle);
  };
  /** In-app navigation, so the page keeps its state (location, reminders). */
  const go = async (url) => {
    await p.evaluate((u) => {
      history.pushState({ inApp: true }, '', u);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, url);
  };
  return { p, context, shot, advanceTo, go, setAnchor: (a) => (anchor = a) };
}

const IPHONE = { width: 390, height: 844 };
const ANDROID = { width: 360, height: 780 };
const DESKTOP = { width: 1280, height: 860 };
const LINE = '/t/' + TRIP + '/13';
const RIDE = '/t/' + TRIP + '/13/38';
// One of the longest stop names AT has, to see names wrap instead of being cut short.
const LONG = '/s/1552';

async function home(p) {
  await p.goto(base + '/');
  await p.waitForSelector('[data-locate], .sc');
  if (await p.$('[data-locate]')) await p.click('[data-locate]');
  await p.waitForSelector('.sc .dep .to');
  await p.waitForTimeout(700);
}

if (MODE === 'shots') {
  {
    const { p, context, shot, advanceTo, go } = await open('iphone', IPHONE);
    await home(p);
    await shot('home');
    await p.click('#q');
    await p.fill('#q', '激流岛');
    await p.waitForTimeout(300);
    await shot('search');
    await p.click('#cancel');
    await go('/s/31713');
    await p.waitForSelector('#deps .dep .to');
    await p.waitForTimeout(300);
    await shot('stop');
    await p.click('.notice summary');
    await p.waitForTimeout(250);
    await shot('notice');
    await go('/s/133');
    await p.waitForSelector('#deps .dep .to');
    await p.waitForTimeout(300);
    await shot('train');
    await go(LONG);
    await p.waitForTimeout(600);
    await shot('long');
    await go('/n');
    await p.waitForSelector('#n-body .notice');
    await shot('notices');
    await go(LINE);
    await p.waitForSelector('.sr');
    await p.waitForTimeout(1200);
    await shot('line');
    await p.click('#arrive');
    await p.waitForTimeout(500);
    await shot('line-on');
    await advanceTo(10, 1800);
    await shot('line-alert');
    await p.click('#b-x');
    await p.click('#pick');
    await p.waitForTimeout(600);
    await shot('pick');
    await p.click('[data-pick="38"]');
    await p.waitForTimeout(900);
    await shot('ride-wait');
    await advanceTo(33, 2000);
    await shot('ride');
    await advanceTo(36, 1800);
    await shot('ride-alert');
    // The banner was shown above; close it so the next two pages are seen whole.
    await p.click('#b-x');
    await p.waitForTimeout(500);
    await go('/');
    await p.waitForTimeout(800);
    await shot('home-watch');
    await go('/me');
    await p.waitForTimeout(300);
    await shot('me');
    await context.close();
  }
  for (const [name, size, o] of [['dark', IPHONE, { scheme: 'dark' }], ['android', ANDROID, {}], ['big', IPHONE, { big: true }]]) {
    const { p, context, shot, go } = await open(name, size, o);
    await home(p);
    await shot('home');
    await go(LINE);
    await p.waitForSelector('.sr');
    await p.waitForTimeout(1200);
    await shot('line');
    await go(RIDE);
    await p.waitForTimeout(1200);
    await shot('ride');
    await go(LONG);
    await p.waitForTimeout(600);
    await shot('long');
    await context.close();
  }
  {
    const { p, context, shot, go } = await open('desktop', DESKTOP);
    await home(p);
    await shot('home');
    await go(LINE);
    await p.waitForSelector('.sr');
    await p.waitForTimeout(1200);
    await shot('line');
    await context.close();
  }
}

// A phone at Botany Town Centre going into the city, with a home and a hospital kept, and the bus four minutes away.
const BOTANY = { latitude: -36.9326, longitude: 174.9118 };
const AT_STOP = { latitude: -36.93229, longitude: 174.91193 };
const CITY_STATION = { name: '怀特玛塔车站', sub: 'Waitematā Station (Britomart)', lat: -36.8443, lon: 174.7687 };
const SEED = {
  'akl-bus-geo': 1,
  'akl-bus-saved': [
    { label: '家', name: 'Botany Downs', sub: 'Howick', lat: -36.9318, lon: 174.9108 },
    { label: '看病', name: '奥克兰市医院', sub: 'Auckland City Hospital', lat: -36.8606, lon: 174.7697 },
  ],
  'akl-bus-dests': [CITY_STATION, { name: 'Sylvia Park', sub: 'Maungakiekie-Tāmaki', lat: -36.9132, lon: 174.8395 }, { name: '奥克兰大学', sub: 'Albert-Eden', lat: -36.8755, lon: 174.7524 }],
};
const PLANS = '/r/here/' + CITY_STATION.lat.toFixed(5) + ',' + CITY_STATION.lon.toFixed(5) + ',' + encodeURIComponent(CITY_STATION.name);

if (MODE === 'route') {
  for (const [name, size, o] of [['iphone', IPHONE, {}], ['dark', IPHONE, { scheme: 'dark' }], ['big', IPHONE, { big: true }], ['android', ANDROID, {}]]) {
    const { p, context, shot, go, setAnchor } = await open(name, size, { ...o, seed: SEED, anchor: T0 + 4 * MIN });
    setAnchor(T0 + 4 * MIN);
    await p.goto(base + '/r');
    await p.waitForSelector('.field');
    await p.waitForTimeout(400);
    await shot('route');
    if (name === 'iphone') {
      await go('/r/to');
      await p.fill('#pq', '奥克兰');
      await p.waitForTimeout(1200);
      await shot('pick');
    }
    await go(PLANS);
    await p.waitForSelector('.plan .p-live');
    await p.waitForTimeout(1500);
    await shot('plans');
    if (name === 'iphone') {
      await p.click('[data-order="transfers"]');
      await p.waitForTimeout(300);
      await shot('plans-fewer');
      await p.click('[data-order="best"]');
    }
    await go(PLANS + '/0');
    await p.waitForSelector('.legs');
    await p.waitForSelector('.mapbox canvas, .mapbox.off', { timeout: 20_000 }).catch(() => console.log(name, 'no map'));
    await p.waitForTimeout(4000);
    await shot('detail');
    if (name === 'iphone') {
      await p.evaluate(() => window.scrollTo(0, 400));
      await p.waitForTimeout(300);
      await p.click('[data-stops="1"]');
      await p.waitForTimeout(300);
      await shot('detail-stops');
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.click('#navigate');
      await p.waitForSelector('.jc');
      await p.waitForTimeout(4000);
      await shot('walk');
      await context.setGeolocation(AT_STOP);
      await p.waitForTimeout(2500);
      await shot('wait');
      await p.clock.fastForward(5.5 * MIN);
      await p.waitForTimeout(5000);
      await shot('ride');
      await go('/');
      await p.waitForTimeout(800);
      await shot('home-journey');
      await go('/me');
      await p.waitForTimeout(400);
      await shot('me');
      await p.click('#about');
      await p.waitForTimeout(500);
      await shot('about');
    }
    await context.close();
  }
}

// Phones that do not share where they are, as often in WeChat: a first visit, one with stops looked at before, one
// with the position from yesterday (refused today, or still being waited for), and the notices and routes pages.
if (MODE === 'nogps') {
  const LAST = { lat: BOTANY.latitude, lon: BOTANY.longitude, at: T0 - 23 * 60 * MIN - 35 * MIN };
  const WECHAT_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x1800323c) NetType/WIFI Language/zh_CN';
  const WECHAT_ANDROID = 'Mozilla/5.0 (Linux; Android 13; V2227A Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 XWEB/1160065 MMWEBSDK/20231202 MicroMessenger/8.0.47.2560(0x28002F30) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64';
  const RECENT = { 'akl-bus-recent': ['1760', '133', '31713'] };
  const REFUSED = { 'akl-bus-geo': 0, 'akl-bus-last': LAST };
  const cases = [
    ['iphone', IPHONE, {}, 'first', {}],
    ['iphone', IPHONE, {}, 'recent', RECENT],
    ['iphone', IPHONE, {}, 'last', REFUSED],
    ['iphone', IPHONE, { hang: true }, 'locating', { 'akl-bus-geo': 1, 'akl-bus-last': LAST }],
    ['dark', IPHONE, { scheme: 'dark' }, 'last', REFUSED],
    ['dark', IPHONE, { scheme: 'dark' }, 'first', {}],
    ['big', IPHONE, { big: true }, 'first', {}],
    ['big', IPHONE, { big: true }, 'last', REFUSED],
    ['android', ANDROID, {}, 'recent', RECENT],
  ];
  for (const [name, size, o, label, seed] of cases) {
    const ua = name === 'android' ? WECHAT_ANDROID : WECHAT_IPHONE;
    const { p, context, shot, go } = await open(name, size, { ...o, noGeo: true, seed, ua });
    await p.goto(base + '/');
    await p.waitForSelector('#near-body > *');
    await p.waitForTimeout(1500);
    await shot('home-' + label);
    if (name === 'iphone' && label === 'first') {
      // Refused: WeChat needs the phone to let it use the position, and the page to be allowed in WeChat.
      await p.click('[data-locate]');
      await p.waitForSelector('#toast.show');
      await p.waitForTimeout(300);
      await shot('home-refused');
      await p.waitForTimeout(2800);
    }
    if (name === 'iphone' && (label === 'first' || label === 'last')) {
      await go('/n');
      await p.waitForTimeout(1500);
      await shot('notices-' + label);
      await go(PLANS);
      await p.waitForSelector('#plans > *');
      await p.waitForTimeout(1500);
      await shot('plans-' + label);
      if (label === 'last') {
        await p.click('[data-from-last]');
        await p.waitForSelector('.plan .p-sum');
        await p.waitForTimeout(1200);
        await shot('plans-from-last');
      }
      await go('/r/from');
      await p.waitForTimeout(800);
      await shot('from-' + label);
      if (label === 'last') {
        // Allowed after all: the home page moves from yesterday's position to where the phone is now.
        await context.grantPermissions(['geolocation']);
        await context.setGeolocation({ latitude: -36.8443, longitude: 174.7687 });
        await go('/');
        await p.waitForSelector('.gt-act');
        await p.click('.gt-act');
        await p.waitForFunction(() => document.querySelector('#near-head .gt-row span')?.textContent === '我的位置');
        await p.waitForTimeout(1500);
        await shot('home-located');
        console.log('kept position', await p.evaluate(() => localStorage.getItem('akl-bus-last')));
      }
    }
    await context.close();
  }
}

if (MODE === 'route-video') {
  await rm(join(OUT, 'raw'), { recursive: true, force: true });
  const { p, context, go } = await open('video-route', IPHONE, { video: true, seed: SEED, anchor: T0 + 3 * MIN });
  await p.goto(base + PLANS + '/0');
  await p.waitForSelector('.mapbox canvas, .mapbox.off', { timeout: 20_000 }).catch(() => console.log('no map'));
  await p.waitForTimeout(3500);
  await p.click('#navigate');
  await p.waitForSelector('.jc');
  await p.waitForTimeout(3000);
  // Walking to the stop.
  for (const f of [0.35, 0.7, 1]) {
    await context.setGeolocation({ latitude: BOTANY.latitude + (AT_STOP.latitude - BOTANY.latitude) * f, longitude: BOTANY.longitude + (AT_STOP.longitude - BOTANY.longitude) * f });
    await p.waitForTimeout(1600);
  }
  await p.waitForTimeout(1500);
  // The bus comes and goes; then a few stops at a time towards the stop to get off.
  await p.clock.fastForward(4.5 * MIN);
  await p.waitForTimeout(4000);
  const plan = plansAt(T0 + 3 * MIN)[0];
  const ride = plan.legs.find((l) => l.kind === 'ride');
  const dest = TIMES.findIndex((t) => t.stop_id === ride.to.id);
  // The phone rides along: it is where the bus is.
  const where = new Map(JSON.parse(await readFile(STOPS, 'utf8')).data.map((d) => [d.attributes.stop_id, { latitude: Number(d.attributes.stop_lat), longitude: Number(d.attributes.stop_lon) }]));
  for (const i of [10, 25, dest - 2, dest - 1, dest]) {
    const target = T0 + 3 * MIN + offset(i) + LATE + 5_000;
    const now = await p.evaluate(() => Date.now());
    if (target > now) await p.clock.fastForward(Math.round(target - now));
    const spot = where.get(TIMES[i].stop_id);
    if (spot) await context.setGeolocation(spot);
    await p.waitForTimeout(3800);
  }
  await context.setGeolocation({ latitude: plan.legs[plan.legs.length - 1].to.lat, longitude: plan.legs[plan.legs.length - 1].to.lon });
  await p.waitForTimeout(3500);
  const v = p.video();
  await context.close();
  await rename(await v.path(), join(OUT, 'route.webm'));
  made.push(join(OUT, 'route.webm'));
}

if (MODE === 'video') {
  await rm(join(OUT, 'raw'), { recursive: true, force: true });
  {
    const { p, context, advanceTo } = await open('video-line', IPHONE, { video: true });
    await p.goto(base + LINE);
    await p.waitForSelector('.sr');
    await p.waitForTimeout(2200);
    await p.click('#arrive');
    await p.waitForTimeout(2400);
    await advanceTo(10, 3600);
    await advanceTo(11, 4200);
    const v = p.video();
    await context.close();
    await rename(await v.path(), join(OUT, 'line.webm'));
    made.push(join(OUT, 'line.webm'));
  }
  {
    const anchor = anchorFor(33, T0);
    const { p, context, advanceTo } = await open('video-ride', IPHONE, { video: true, anchor });
    await p.goto(base + RIDE);
    await p.waitForSelector('.sr');
    await p.waitForTimeout(2000);
    await p.click('#getoff-on');
    await p.waitForTimeout(2200);
    await advanceTo(34, 2600);
    await advanceTo(35, 2600);
    await advanceTo(36, 4200);
    await advanceTo(37, 3000);
    const v = p.video();
    await context.close();
    await rename(await v.path(), join(OUT, 'ride.webm'));
    made.push(join(OUT, 'ride.webm'));
  }
}

await browser.close();
server.close();
console.log(made.join('\n'));
