// Offline checks: no network, no Cloudflare. Run with npm run check.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { POPULAR, build, nearby, normalize, pack, placeStops, search, type Place } from '../src/client/stops';
import placesData from '../src/client/places.json';
import { candidates, lastOfLines, merge, tidy, toEndOfDay, type RouteInfo, type StopTrip, type TripUpdate } from '../src/worker/departures';
import { favLine, parseFavs, toggleFav, type Fav } from '../src/client/favs';
import { citywide, parseAlerts, protect, relevant, splitLines, unprotect } from '../src/worker/notices';
import { byLine, following, gist, heading, lineTags, noticeKind, sign, tidyTitle } from '../src/client/board';
import { parsePlaces, parsePlans, parseWalk } from '../src/worker/plans';
import { serviceTime } from '../src/worker/time';
import { parseStopTimes, parseTrip, serviceDate, tripView } from '../src/worker/trips';
import { due, eta, finished, progress, span, staleness, stripRows, type Progress, type Row, type TripData } from '../src/client/trip';
import { boardAndDest, choices, cost, decodeLine, inAuckland, oneFirst, ordered, ridden, rides, samePlan, stepsOf, type Plan } from '../src/client/plan';
import { sky } from '../src/client/weather';
import { EN } from '../src/client/en';
import { fill, phoneLang, setLang } from '../src/client/i18n';
import { lastWeek, refusal, refusalText, weekTotal } from '../src/worker/quota';
import { Usage, type UsageStorage } from '../src/worker/usage';

let failed = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log('ok    ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL  ' + name + '\n      ' + (err instanceof Error ? err.message : String(err)));
  }
}

async function checkAsync(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log('ok    ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL  ' + name + '\n      ' + (err instanceof Error ? err.message : String(err)));
  }
}

check('GTFS times past midnight belong to the service day, in Auckland time', () => {
  assert.equal(serviceTime('2026-12-03', '17:05:00'), Date.UTC(2026, 11, 3, 4, 5));
  assert.equal(serviceTime('2026-12-03', '24:49:00'), Date.UTC(2026, 11, 3, 11, 49));
  assert.equal(serviceTime('2026-07-01', '08:00:00'), Date.UTC(2026, 5, 30, 20, 0));
});

const now = serviceTime('2026-12-03', '17:02:00');
const sec = (hms: string) => serviceTime('2026-12-03', hms) / 1000;
const trip = (id: string, seq: number, time: string, pickup = 0): StopTrip => ({
  trip: id,
  route: '70-205',
  stop: '6231-190b2aaa',
  seq,
  date: '2026-12-03',
  time,
  pickup,
  headsign: id,
  tripHeadsign: 'Botany To Britomart Via Panmure',
});
const updates = new Map<string, TripUpdate>([
  ['approaching', { trip: { trip_id: 'approaching' }, stop_time_update: { stop_sequence: 17, departure: { delay: -71, time: sec('17:03:00') } }, timestamp: sec('17:01:30') }],
  ['passed', { trip: { trip_id: 'passed' }, stop_time_update: { stop_sequence: 12, departure: { delay: 30 } }, timestamp: sec('17:01:00') }],
  ['cancelled', { trip: { trip_id: 'cancelled', schedule_relationship: 3 } }],
  ['late', { trip: { trip_id: 'late' }, stop_time_update: { stop_sequence: 3, departure: { delay: 600 } }, timestamp: sec('17:00:00') }],
  ['stale', { trip: { trip_id: 'stale' }, stop_time_update: { stop_sequence: 2, departure: { delay: 0 } }, timestamp: sec('16:45:00') }],
  ['arrived', { trip: { trip_id: 'arrived' }, stop_time_update: { stop_sequence: 9, arrival: { time: sec('17:00:30') } }, timestamp: sec('17:00:30') }],
]);
const routes = new Map<string, RouteInfo>([['70-205', { short: '70', type: 3, color: null }]]);
const rows = [
  trip('origin', 1, '17:05:00'),
  trip('ends-here', 41, '17:04:00', 1),
  trip('approaching', 18, '17:05:00'),
  trip('passed', 10, '17:00:00'),
  trip('cancelled', 10, '17:10:00'),
  trip('late', 5, '16:55:00'),
  trip('left', 7, '16:59:00'),
  trip('stale', 4, '16:50:00'),
  trip('arrived', 9, '17:01:00'),
  trip('too-far', 9, '19:30:00'),
];
const departures = merge(candidates(rows, now), updates, routes, now);

check('departures: only trips that pick up here and have not gone, in time order', () => {
  assert.deepEqual(
    departures.map((d) => d.dest),
    ['approaching', 'late', 'origin', 'cancelled'],
  );
});

check('departures: live delays carry forward from the last stop passed', () => {
  const [approaching, late, origin, cancelled] = departures;
  assert.equal(approaching.at, serviceTime('2026-12-03', '17:05:00') - 71_000);
  assert.ok(approaching.live);
  assert.equal(late.at, serviceTime('2026-12-03', '17:05:00'));
  assert.equal(late.sched, serviceTime('2026-12-03', '16:55:00'));
  assert.ok(origin.first && !origin.live);
  assert.ok(cancelled.cancelled);
  assert.equal(approaching.route, '70');
  assert.equal(approaching.via, 'Panmure');
  assert.equal(approaching.trip, 'approaching');
  assert.equal(approaching.seq, 18);
});

check('headsigns in capitals read like signs', () => {
  assert.equal(tidy('MISSION HTS'), 'Mission Hts');
  assert.equal(tidy('AUT NORTH SHORE'), 'AUT North Shore');
  assert.equal(tidy('Newmarket via Parnell'), 'Newmarket via Parnell');
});

check('stop names and streets stay English for DeepL', () => {
  const a = protect('Stop 3473: William Sanders Retirement Village. A temporary bus stop has been set up at 29 Lake Road.');
  assert.ok(a.includes('Stop 3473: <k>William Sanders Retirement Village</k>'), a);
  assert.ok(a.includes('<k>Lake Road</k>'), a);
  const b = protect('Routes 31 and 36 will detour through Massey Road, Robertson Road and Buckland Road, Mangere & more');
  assert.ok(b.includes('<k>Massey Road</k>, <k>Robertson Road</k> and <k>Buckland Road</k>, Mangere &amp; more'), b);
  const c = protect('Stop 2468 \u2013 Buckland Road/Southern Cross Campus: A temporary stop has been set up at 43 Ashley Avenue.');
  assert.equal(c, 'Stop 2468 \u2013 <k>Buckland Road/Southern Cross Campus</k>: A temporary stop has been set up at 43 <k>Ashley Avenue</k>.');
  const text = 'A & B <c>\nline two';
  assert.equal(unprotect(protect(text)), text);
});

check('notice text goes to DeepL a line at a time, bullets kept aside', () => {
  const lines = splitLines('Buses will not stop at:\n\u2022 Stop 8032 - Gladstone Primary\n\nUse Journey Planner.');
  assert.deepEqual(lines, [
    { prefix: '', text: 'Buses will not stop at:' },
    { prefix: '\u2022', text: 'Stop 8032 - Gladstone Primary' },
    { prefix: '', text: '' },
    { prefix: '', text: 'Use Journey Planner.' },
  ]);
});

check('notices: in effect now, about this stop or its routes, closures first', () => {
  const t = now / 1000;
  const alerts = parseAlerts(
    {
      response: {
        entity: [
          { id: 'detour', alert: { effect: 'DETOUR', informed_entity: [{ route_id: '70-205' }] } },
          { id: 'closed', alert: { effect: 'NO_SERVICE', active_period: [{ start: t - 60, end: t + 3600 }], informed_entity: [{ stop_id: 's1', route_id: 'r1' }] } },
          { id: 'later', alert: { effect: 'NO_SERVICE', active_period: [{ start: t + 3600, end: null }], informed_entity: [{ stop_id: 's1' }] } },
          { id: 'elsewhere', alert: { effect: 'DETOUR', informed_entity: [{ route_id: '99-205' }] } },
        ],
      },
    },
    now,
  );
  assert.deepEqual(relevant(alerts, new Set(['s1']), new Set(['70-205'])).map((a) => a.id), ['closed', 'detour']);
});

check('notices for the whole region: trains, ferries and "Multiple Routes", a week ahead, several nights once', () => {
  const t = now / 1000;
  const H = 3600;
  const en = (text: string) => ({ translation: [{ language: 'en', text }] });
  const alert = (id: string, effect: string, start: number, end: number, header: string, routes: string[]) => ({
    id,
    alert: { effect, active_period: [{ start, end }], header_text: en(header), informed_entity: routes.map((route_id) => ({ route_id })) },
  });
  const body = {
    response: {
      entity: [
        alert('bus', 'DETOUR', t - H, t + H, 'Detour: Route 70 - Lake Road', ['70-205']),
        alert('delays', 'SIGNIFICANT_DELAYS', t - H, t + 2 * H, 'East West line delays', ['E-W-201']),
        alert('works1', 'MODIFIED_SERVICE', t + 24 * H, t + 30 * H, 'Night works: South City line', ['S-C-201']),
        alert('works2', 'MODIFIED_SERVICE', t + 48 * H, t + 54 * H, 'Night works: South City line', ['S-C-201']),
        alert('ferry', 'NO_SERVICE', t + 2 * H, t + 5 * H, 'Cancelled: Birkenhead ferry', ['BIRK-240']),
        alert('city', 'STOP_MOVED', t + 3 * H, t + 9 * H, 'Stops skipped: Multiple Routes - Queen Street, City Centre', ['70-205', '75-205']),
        alert('far', 'NO_SERVICE', t + 240 * H, t + 264 * H, 'Station closed - Henderson Station', ['E-W-201']),
      ],
    },
  };
  const types: Record<string, number> = { 'E-W-201': 2, 'S-C-201': 2, 'BIRK-240': 4, '70-205': 3, '75-205': 3 };
  const alerts = parseAlerts(body, now, 7 * 86_400_000);
  assert.ok(!alerts.some((a) => a.id === 'far'), 'more than a week ahead');
  assert.equal(alerts.find((a) => a.id === 'works1')?.from, (t + 24 * H) * 1000);
  assert.ok(!parseAlerts(body, now).some((a) => a.id === 'ferry'), 'without ahead, only what is in effect');
  const wide = citywide(alerts, (r) => types[r], now);
  assert.deepEqual(wide.map((w) => w.alert.id), ['delays', 'ferry', 'city', 'works1']);
  assert.equal(wide.find((w) => w.alert.id === 'works1')?.count, 2);
  assert.equal(wide.find((w) => w.alert.id === 'works1')?.until, (t + 54 * H) * 1000);
});

check('notices name their lines, also the ones named together with a stop, as most are', () => {
  const alerts = parseAlerts(
    {
      response: {
        entity: [
          {
            id: 'detour',
            alert: {
              effect: 'DETOUR',
              informed_entity: [
                { stop_id: 's1', route_id: '145-203' },
                { stop_id: 's2', route_id: '147-203' },
                { stop_id: 's3', route_id: '145-203' },
                { route_id: '70-205', trip: { trip_id: 't1' } },
              ],
            },
          },
        ],
      },
    },
    now,
  );
  assert.deepEqual(alerts[0].lines, ['145-203', '147-203']);
  assert.deepEqual(alerts[0].routes, [], 'routes stay those named without a stop');
});

check('a stop board: one row per route and destination, the line whose next departure comes first first', () => {
  const d = (route: string, dest: string, at: number, cancelled = false, via: string | null = null) => ({ route, dest, via, at, cancelled });
  const lines = byLine([
    d('70', 'Britomart', 14, true, 'Panmure'),
    d('35', 'Manukau', 3),
    d('70', 'Britomart', 0, false, 'Panmure'),
    d('70', 'Britomart', 75, false, 'Panmure'),
    d('WEST', 'Swanson via City Centre', 6),
    d('35', 'Manukau', 21),
  ]);
  assert.deepEqual(lines.map((l) => l.key), ['70|Britomart', '35|Manukau', 'WEST|Swanson']);
  assert.deepEqual(lines[0].deps.map((x) => x.at), [0, 14, 75]);
  assert.equal(following(lines[0])?.at, 75, 'the one after next that runs, past a cancelled one');
  assert.deepEqual([lines[2].dest, lines[2].via], ['Swanson', 'City Centre']);
  // A cancelled next departure stays first, beside the next one that runs.
  const cancelled = byLine([d('70', 'Britomart', 20), d('70', 'Britomart', 5, true)])[0];
  assert.ok(cancelled.deps[0].cancelled);
  assert.equal(following(cancelled)?.at, 20);
  assert.equal(following(byLine([d('70', 'Britomart', 5, true)])[0]), null);
  assert.deepEqual(sign('Newmarket via Parnell', null), { dest: 'Newmarket', via: 'Parnell' });
  assert.deepEqual(sign('Britomart', 'Panmure'), { dest: 'Britomart', via: 'Panmure' });
});

check('where a stop goes: its most common destination, the sooner of two as common', () => {
  const d = (dest: string, at: number, cancelled = false) => ({ route: '70', dest, via: null, at, cancelled });
  assert.equal(heading([d('Botany', 3), d('Britomart', 5), d('Britomart', 9), d('Botany', 12, true)]), 'Britomart');
  assert.equal(heading([d('Botany', 5), d('Manukau', 3)]), 'Manukau');
  assert.equal(heading([d('Botany', 5, true)]), '');
});

check('notice titles: one label for each kind, a colon after it, no long dashes', () => {
  assert.equal(tidyTitle('车站关闭——Henderson Station', 'Station closed - Henderson Station'), '车站关闭：Henderson Station');
  assert.equal(tidyTitle('跳过的站点：多条线路——Queen Street、City Centre', 'Stops skipped: Multiple Routes - Queen Street, City Centre'), '跳过站点：多条线路 · Queen Street、City Centre');
  assert.equal(tidyTitle('站点迁移：35、351 路 - Te Irirangi Drive, Botany', 'Stops moved: Routes 35, 351 - Te Irirangi Drive, Botany'), '站点迁移：35、351 路 · Te Irirangi Drive, Botany');
  assert.equal(tidyTitle('改道：70 路', ''), '绕行：70 路');
  assert.equal(tidyTitle('夜间施工：南城线', 'Night works: South City line'), '夜间施工：南城线');
  assert.equal(tidyTitle('东西线列车延误', 'East West line delays'), '东西线列车延误');
  // A place before the dash is kept, whatever kind the English names further on.
  assert.equal(tidyTitle('怀特玛塔车站——列车延误', 'Waitematā Station - delays to trains'), '怀特玛塔车站：列车延误');
  assert.equal(tidyTitle('22:00 起 Queen Street 封路', ''), '22:00 起 Queen Street 封路');
  const wide = JSON.parse(readFileSync('test/fixtures/wide.json', 'utf8')) as { notices: Array<{ en: { title: string }; zh: { title: string } | null }> };
  for (const n of wide.notices) if (n.zh) assert.ok(!/—| - /.test(tidyTitle(n.zh.title, n.en.title)), n.zh.title);
});

check('notice kinds for the tags on departures, and a single notice in a few words', () => {
  const n = (title: string, effect: string, lines?: Array<{ route: string; type: number }>) => ({ effect, en: { title }, zh: null, lines });
  assert.equal(noticeKind(n('Detour: Routes 145 and 147 - Metcalfe Road, Swanson', 'DETOUR')), '绕行');
  assert.equal(noticeKind(n('Stop skipped: Te Onewa Northcote Point', 'MODIFIED_SERVICE')), '跳过站点');
  assert.equal(noticeKind(n('Bus Stop Closure 7320', 'NO_SERVICE')), '站点关闭');
  assert.equal(noticeKind(n('East West line delays', 'SIGNIFICANT_DELAYS')), '延误');
  assert.equal(noticeKind(n('Reduced access', 'ACCESSIBILITY_ISSUE')), '无障碍设施');
  const moved = n('Stops moved: Routes 35, 351 - Te Irirangi Drive, Botany', 'STOP_MOVED', [{ route: '35', type: 3 }, { route: '351', type: 3 }]);
  const detour = n('Detour: Route 70 - Pakuranga Road', 'DETOUR', [{ route: '70', type: 3 }, { route: '35', type: 3 }]);
  assert.equal(gist(moved), '35、351 路站点迁移');
  assert.equal(gist(n('Station closed - Henderson Station', 'MODIFIED_SERVICE', [{ route: 'E-W', type: 2 }])), 'E-W 线车站关闭');
  assert.equal(gist(n('Stop closed', 'NO_SERVICE')), '站点关闭');
  assert.deepEqual([...lineTags([moved, detour])], [['35', '站点迁移、绕行'], ['351', '站点迁移'], ['70', '绕行']]);
});

const places = placesData as Place[];
const stops = build(pack(JSON.parse(readFileSync('test/fixtures/stops.json', 'utf8'))), places);
const named = (name: string) => stops.find((s) => s.name === name);

check('platforms belong to their station', () => {
  const stopA = named('Stop A Botany Town Centre');
  const station = named('Botany Town Centre');
  assert.ok(stopA && station && station.station);
  assert.equal(stops[stopA.parent], station);
  assert.equal(stopA.platform, 'A');
  assert.equal(named('Waitemata Train Station')?.kids.length, 4);
});

check('search: English words, sign numbers, Chinese place names', () => {
  assert.equal(search(stops, places, 'botany town').stops[0]?.name, 'Botany Town Centre');
  assert.equal(search(stops, places, '6231').stops[0]?.name, 'Stop A Botany Town Centre');
  assert.equal(search(stops, places, 'mt eden rd').stops[0]?.name, 'Mount Eden Road');
  assert.equal(normalize('Waitematā Mount Eden Road'), 'waitemata mt eden rd');
  assert.equal(search(stops, places, '激流岛').places[0]?.zh, '怀希基岛');
  assert.equal(search(stops, places, '布里托玛特').places[0]?.zh, '怀特玛塔车站');
});

check('places match whole words only', () => {
  const aut = places.find((p) => p.zh === '奥克兰理工大学');
  assert.ok(aut);
  const names = placeStops(stops, aut).map((s) => s.name);
  assert.ok(names.includes('AUT') && names.includes('AUT Manukau'), names.join(', '));
  assert.ok(!names.includes('Autumn Avenue') && !names.includes('Leigh Auton Reserve'), names.join(', '));
  assert.equal(named('AUT City Campus')?.gloss, '奥克兰理工大学');
});

check('皇后街 is Queen Street in the city, not the one in Northcote', () => {
  assert.equal(search(stops, places, '皇后街').places[0]?.zh, '皇后街');
  assert.equal(search(stops, places, '皇后大街').places[0]?.zh, '皇后街');
  const queen = places.find((p) => p.zh === '皇后街');
  assert.ok(queen);
  assert.deepEqual(placeStops(stops, queen).map((s) => s.code).sort(), ['7047', '7131']);
  assert.equal(named('Queen Street/Stafford Road Shops')?.gloss, '');
});

check('nearby shows a station once, not each platform', () => {
  const near = nearby(stops, -36.9323, 174.912, 5);
  assert.equal(near[0]?.stop.name, 'Botany Town Centre');
  assert.ok(!near.some((n) => n.stop.parent >= 0));
});

check('every place has names, keywords, and no name used twice', () => {
  const seen = new Set<string>();
  for (const p of places) {
    assert.ok(p.zh && p.en && p.keywords.length, JSON.stringify(p));
    for (const n of [p.zh, ...(p.alias ?? [])]) {
      assert.ok(!seen.has(n), 'twice: ' + n);
      seen.add(n);
    }
  }
});

check('the popular places offered without a position are all in the place list', () => {
  for (const zh of POPULAR) assert.ok(places.some((p) => p.zh === zh), zh);
  assert.equal(new Set(POPULAR).size, POPULAR.length);
});

const MIN = 60_000;
const T = '1153-07005-70200-2-0dd2f041';
const times = parseStopTimes(JSON.parse(readFileSync('test/fixtures/stoptimes.json', 'utf8')));
const info = parseTrip({ data: { type: 'trip', id: T, attributes: { route_id: '70-205', trip_headsign: 'Botany To Britomart Via Panmure' } } });

check('a trip: its stops in timetable order, where it goes, and the latest live report', () => {
  assert.equal(times.length, 43);
  assert.deepEqual([times[0].seq, times[42].seq], [1, 43]);
  assert.ok(info);
  const at = serviceTime('2026-12-03', '19:45:00');
  const update: TripUpdate = {
    trip: { trip_id: T, start_date: '20261203' },
    stop_time_update: { stop_sequence: 9, departure: { delay: -60, time: sec('19:41:00') } },
    timestamp: sec('19:41:00'),
  };
  const view = tripView(T, info, times, update, routes, at);
  assert.equal(view.route, '70');
  assert.equal(view.dest, 'Britomart');
  assert.equal(view.via, 'Panmure');
  assert.equal(view.stops[0].at, serviceTime('2026-12-03', '19:30:00'));
  assert.equal(view.stops[12].id, '1760-317dbc99');
  assert.deepEqual(view.live, { seq: 9, kind: 'dep', time: serviceTime('2026-12-03', '19:41:00'), delay: -60_000, ts: serviceTime('2026-12-03', '19:41:00') });
  // An old report is still where the vehicle was last seen; the phone judges its age.
  const old = tripView(T, info, times, { ...update, timestamp: sec('19:00:00') }, routes, at);
  assert.equal(old.live?.seq, 9);
  assert.ok(view.feed && !tripView(T, info, times, null, routes, at, false).feed);
  assert.ok(tripView(T, info, times, { trip: { trip_id: T, schedule_relationship: 3 } }, routes, at).cancelled);
});

check('service date: from the live report, else last night for a trip still running after midnight', () => {
  const late = parseStopTimes({
    data: [
      { attributes: { stop_id: 'a', stop_sequence: 1, arrival_time: '23:50:00' } },
      { attributes: { stop_id: 'b', stop_sequence: 2 } },
      { attributes: { stop_id: 'c', stop_sequence: 3, arrival_time: '24:20:00' } },
    ],
  });
  assert.deepEqual(late.map((s) => s.sec), [85_800, 86_700, 87_600]);
  assert.equal(serviceDate(late, null, serviceTime('2026-12-03', '24:10:00')), '2026-12-03');
  assert.equal(serviceDate(late, null, serviceTime('2026-12-04', '09:00:00')), '2026-12-04');
  assert.equal(serviceDate(times, { trip: { start_date: '20261202' } }, now), '2026-12-02');
});

const base = serviceTime('2026-12-03', '17:00:00');
const fake = (live: TripData['live'], cancelled = false): TripData => ({
  now: base,
  trip: 't',
  route: '70',
  type: 3,
  color: null,
  dest: 'Britomart',
  via: null,
  date: '2026-12-03',
  stops: [0, 1, 2, 3, 4].map((i) => ({ id: 's' + i, seq: i + 1, at: base + i * 2 * MIN, pickup: 0, dropoff: 0 })),
  live,
  cancelled,
});

check('where the bus is: between the stop it left and the next, held short of the next until AT reports it', () => {
  const left = fake({ seq: 2, kind: 'dep', time: base + 3 * MIN, delay: MIN, ts: base + 3 * MIN });
  const p = progress(left, base + 4 * MIN);
  assert.equal(p.reached, 1);
  assert.equal(p.at, 1.5);
  assert.ok(p.live && p.started && !p.done);
  assert.equal(progress(left, base + 9 * MIN).at, 1.85);
  assert.equal(eta(left, p, 3, base + 4 * MIN), base + 7 * MIN);
  const coming = progress(fake({ seq: 3, kind: 'arr', time: base + 5 * MIN, delay: MIN, ts: base + 4 * MIN }), base + 4 * MIN);
  assert.deepEqual([coming.reached, coming.at], [1, 1.5]);
  const waiting = progress(fake({ seq: 1, kind: 'dep', time: base + MIN, delay: MIN, ts: base }), base);
  assert.deepEqual([waiting.reached, waiting.at, waiting.started], [0, 0, false]);
  // A predicted departure whose time has passed is still only a prediction until AT sees the bus move.
  const late = progress(fake({ seq: 1, kind: 'dep', time: base + MIN, delay: MIN, ts: base - 4 * MIN }), base + 3 * MIN);
  assert.deepEqual([late.reached, late.at, late.started], [0, 0, false]);
  const timetable = progress(fake(null), base + 5 * MIN);
  assert.deepEqual([timetable.reached, timetable.at, timetable.live], [2, 2.5, false]);
  const shifted = progress({ ...fake(null), hint: 2 * MIN }, base + 5 * MIN);
  assert.deepEqual([shifted.reached, shifted.at, shifted.delay], [1, 1.5, 2 * MIN]);
  assert.ok(!progress(fake(null), base - MIN).started);
  assert.ok(progress(fake(null), base + 9 * MIN).done);
});

check('a bus overdue at its next stop moves every later stop on, instead of all reading "now"', () => {
  const t = fake({ seq: 2, kind: 'dep', time: base + 2 * MIN, delay: 0, ts: base + 2 * MIN });
  const now = base + 14 * MIN;
  const p = progress(t, now);
  assert.equal(eta(t, p, 2, now), now);
  assert.equal(eta(t, p, 3, now), base + 16 * MIN);
  assert.equal(eta(t, p, 4, now), base + 18 * MIN);
});

check('the line shows a few stops around the bus and the stop that matters', () => {
  assert.deepEqual(span(43, 9.5, 12, 7, 3), { from: 8, to: 15 });
  assert.deepEqual(span(43, 1, 30, 7, 3), { from: 23, to: 33 });
  assert.deepEqual(span(43, 33.5, 37, 6, 2, 12), { from: 32, to: 39 });
});

check('trip pages: the stops around the bus and the rider\'s stops, the rest folded into a row each', () => {
  const at = (reached: number, started = true): Progress => ({ reached, at: started ? reached + 0.5 : reached, delay: 0, live: true, started, done: false });
  const rows = (r: Row[]) => r.map((x) => ('i' in x ? String(x.i) : x.a + '-' + x.b)).join(' ');
  const line = stripRows(43, at(2), 12, -1);
  assert.equal(rows(line.rows), '0-4 5 6 7 8 9 10 11 12 13 14 15 16-42');
  assert.equal(line.focus, 12);
  assert.equal(rows(stripRows(43, at(0, false), 30, -1).rows), '0-22 23 24 25 26 27 28 29 30 31 32 33 34-42');
  // A ride before the bus gets to the stop: the bus coming, then the stops on to the one to get off folded.
  const wait = stripRows(43, at(9), 12, 37);
  assert.equal(rows(wait.rows), '0-8 9 10 11 12 13 14 15-35 36 37 38-42');
  assert.deepEqual([wait.key, wait.focus], ['wait', 37]);
  assert.equal(rows(stripRows(43, at(9), 12, 14).rows), '0-8 9 10 11 12 13 14 15-42');
  // On board and far from the stop to get off: the stop just passed and the next three, then the last two.
  const ride = stripRows(43, at(20), 12, 37);
  assert.equal(rows(ride.rows), '0-19 20 21 22 23 24-35 36 37 38-42');
  assert.notEqual(stripRows(43, at(21), 12, 37).key, ride.key, 'drawn again at each stop');
  // Six stops or fewer: the stops around the one to get off. No row after the last stop of the line.
  assert.equal(rows(stripRows(43, at(33), 12, 37).rows), '0-31 32 33 34 35 36 37 38 39 40-42');
  assert.equal(rows(stripRows(43, at(31), 12, 42).rows), '0-30 31 32 33 34 35-40 41 42');
  assert.equal(rows(stripRows(43, at(37), 12, 42).rows), '0-35 36 37 38 39 40 41 42');
});

check('a vehicle on its way that AT has not seen for over 3 minutes: how many minutes', () => {
  const seen = fake({ seq: 2, kind: 'dep', time: base + 3 * MIN, delay: MIN, ts: base + 3 * MIN });
  assert.equal(staleness(seen, progress(seen, base + 5 * MIN), base + 5 * MIN), 0);
  assert.equal(staleness(seen, progress(seen, base + 12 * MIN), base + 12 * MIN), 9);
  // Not on its way yet, or the timetable alone: there is no position to be old.
  const waiting = fake({ seq: 1, kind: 'dep', time: base + MIN, delay: MIN, ts: base - 10 * MIN });
  assert.equal(staleness(waiting, progress(waiting, base), base), 0);
  assert.equal(staleness(fake(null), progress(fake(null), base + 5 * MIN), base + 5 * MIN), 0);
});

check('reminders: a few stops before, the next stop, and where to get off', () => {
  const t = fake(null);
  const at = (m: number) => progress(t, base + m * MIN);
  const seen = (seq: number, kind: 'arr' | 'dep', m: number) => fake({ seq, kind, time: base + m * MIN, delay: 0, ts: base + m * MIN });
  const leads = { arrive: 2, getoff: 1 };
  const wait = { board: 3, dest: null, arrive: true, getoff: false, fired: [] as string[] };
  assert.deepEqual(due(wait, t, at(2.5), base + 2.5 * MIN, leads), ['arrive-lead']);
  assert.deepEqual(due(wait, t, at(4.5), base + 4.5 * MIN, leads), ['arrive-next']);
  wait.fired.push('arrive-lead', 'arrive-next');
  assert.deepEqual(due(wait, t, at(6), base + 6 * MIN, leads), []);
  const gone = seen(4, 'dep', 6);
  assert.ok(finished(wait, gone, progress(gone, base + 6.5 * MIN), base + 6.5 * MIN));
  // The timetable alone never ends a reminder early: only well after the trip should have finished.
  assert.ok(!finished(wait, t, at(6.5), base + 6.5 * MIN));
  assert.ok(finished(wait, t, at(40), base + 40 * MIN));
  const ride = { board: 1, dest: 4, arrive: false, getoff: true, fired: [] as string[] };
  assert.deepEqual(due(ride, t, at(4.5), base + 4.5 * MIN, { arrive: 2, getoff: 2 }), ['getoff-lead']);
  assert.deepEqual(due(ride, t, at(6.5), base + 6.5 * MIN, leads), ['getoff-next']);
  const riding = seen(4, 'dep', 6);
  assert.ok(!finished(ride, riding, progress(riding, base + 6.5 * MIN), base + 6.5 * MIN));
  // "Get off now" needs AT to see the bus at the stop; the timetable saying so is not enough.
  assert.deepEqual(due(ride, t, at(8.5), base + 8.5 * MIN, leads), []);
  const there = seen(5, 'arr', 8);
  assert.deepEqual(due(ride, there, progress(there, base + 8.5 * MIN), base + 8.5 * MIN, leads), ['getoff-here']);
  const origin = { board: 0, dest: null, arrive: true, getoff: false, fired: [] as string[] };
  assert.deepEqual(due(origin, t, at(-3), base - 3 * MIN, leads), []);
  assert.deepEqual(due(origin, t, at(-1), base - MIN, leads), ['depart-soon']);
  // Only an old prediction of when it leaves, and that time a minute and a half gone: not "leaving soon" any more.
  const predicted = fake({ seq: 1, kind: 'dep', time: base, delay: 0, ts: base - 5 * MIN });
  const later = base + 1.5 * MIN;
  assert.equal(progress(predicted, later).started, false);
  assert.deepEqual(due(origin, predicted, progress(predicted, later), later, leads), []);
  assert.deepEqual(due(origin, predicted, progress(predicted, base - MIN), base - MIN, leads), ['depart-soon']);
  assert.deepEqual(due(wait, fake(null, true), at(4.5), base + 4.5 * MIN, leads), []);
});

check('weather codes in Chinese, with a day and a night icon', () => {
  assert.deepEqual(sky(2, true), { text: '多云', icon: 'cloud-sun' });
  assert.deepEqual(sky(0, false), { text: '晴', icon: 'moon' });
  assert.equal(sky(63, true).text, '中雨');
  assert.equal(sky(4, true).text, '');
});

const planBody = JSON.parse(readFileSync('test/fixtures/plan.json', 'utf8'));

check('routes: AT trips and stops from Transitous, signs in sign case, walks measured', () => {
  const plans = parsePlans(planBody);
  assert.ok(plans);
  assert.equal(plans.length, 2);
  const direct = plans[0];
  assert.deepEqual(direct.legs.map((l) => l.kind), ['walk', 'ride', 'walk']);
  assert.equal(direct.transfers, 0);
  assert.equal(direct.walk, 94 + 133);
  const r = rides(direct)[0];
  assert.equal(r.trip, '1153-07005-67200-2-95b49052');
  assert.equal(r.route, '70');
  assert.equal(r.dest, 'Britomart');
  assert.equal(r.color, null);
  assert.deepEqual([r.from.id, r.from.code, r.from.platform, r.from.name], ['6231-190b2aaa', '6231', 'A', 'Botany Town Centre']);
  assert.equal(r.to.name, 'Commerce Street');
  assert.equal(ridden(direct), r.stops.length + 1);
  assert.equal(direct.legs[0].from.name, '', 'START is no name');
  assert.ok(direct.dep < r.dep && r.arr < direct.arr);
  const change = plans[1];
  assert.equal(change.transfers, 1);
  assert.deepEqual(change.legs.map((l) => (l.kind === 'ride' ? l.route : 'walk')), ['walk', '70', 'walk', 'INN', 'walk']);
  assert.equal(rides(change)[1].color, '56AF31');
  assert.equal(rides(change)[1].from.platform, 'A');
  // The 70 starts at Botany Town Centre (its trip starts at the time it leaves there); the INN is mid-route at Newmarket.
  assert.deepEqual([r.first, ...rides(change).map((x) => x.first)], [true, true, false]);
});

check('routes: a ride on anything but AT drops the route, a zero walk between rides is left out', () => {
  const copy = JSON.parse(JSON.stringify(planBody));
  copy.itineraries[0].legs[1].tripId = '20261203_18:40_nz-wko_BUSIT_12345';
  const change = copy.itineraries[1];
  const walk = change.legs[2];
  walk.distance = 0;
  walk.endTime = walk.startTime;
  const plans = parsePlans(copy);
  assert.ok(plans);
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].legs.map((l) => l.kind), ['walk', 'ride', 'ride', 'walk']);
  assert.equal(parsePlans({ error: 'x' }), null);
  assert.equal(parseWalk({ direct: [{ duration: 600, legs: [{ mode: 'WALK', distance: 712.4 }] }] })?.metres, 712);
  assert.equal(parseWalk(planBody), null);
});

check('places by name: addresses and places in Auckland once each, with the local area', () => {
  const places = JSON.parse(readFileSync('test/fixtures/places.json', 'utf8'));
  const zh = parsePlaces(places.zh);
  assert.deepEqual(zh.map((p) => p.name), ['奥克兰大学', '奥克兰大学国际学院'], 'the traditional spelling of the same point is dropped');
  assert.equal(zh[0].sub, 'Albert-Eden');
  const en = parsePlaces(places.en);
  assert.ok(en.every((p) => p.kind === 'place' || p.kind === 'address'), 'no stops');
  assert.ok(en.some((p) => p.name === 'Sylvia Park' && p.what.startsWith('shop')));
  assert.equal(parsePlaces([{ type: 'PLACE', name: 'Te Papa', lat: -41.29, lon: 174.78 }]).length, 0);
  assert.ok(inAuckland(-36.85, 174.76) && !inAuckland(-41.29, 174.78));
});

check('route tabs: 推荐 adds six minutes a change and a little walking; the others put their own measure first', () => {
  const p = (dep: number, arr: number, transfers: number, walk: number): Plan => ({ dep: base + dep * MIN, arr: base + arr * MIN, transfers, walk, legs: [] });
  // Botany to the Sky Tower: two changes to be there two minutes sooner, one change for one minute, or the 70 all the
  // way; the same 70 ten minutes later; and two changes that save a quarter of an hour.
  const list = [p(0, 75, 2, 570), p(0, 76, 1, 480), p(0, 77, 0, 980), p(10, 77, 0, 980), p(0, 60, 2, 400)];
  assert.equal(cost(list[2]) - cost(list[0]), -8);
  assert.deepEqual(ordered(list, 'best').map((x) => list.indexOf(x)), [4, 3, 2, 1, 0]);
  assert.deepEqual(ordered(list, 'transfers').map((x) => list.indexOf(x)), [3, 2, 1, 4, 0]);
  assert.deepEqual(ordered(list, 'walk').map((x) => list.indexOf(x)), [4, 1, 0, 3, 2]);
});

check('routes with the same rides are one choice; the tabs only matter when they put different choices first', () => {
  const plans = parsePlans(planBody);
  assert.ok(plans);
  const [direct, change] = plans;
  const shift = (p: Plan, d: number): Plan => ({ ...p, dep: p.dep + d, arr: p.arr + d });
  const later = shift(direct, 10 * MIN);
  const list = choices(ordered([later, change, direct], 'best'));
  assert.deepEqual(list.map((c) => c.map((x) => x.dep)), [[direct.dep, later.dep], [change.dep]]);
  assert.ok(oneFirst([direct, later, change]), 'the direct bus is first on every tab');
  assert.ok(!oneFirst([direct, shift(change, -60 * MIN)]), 'a much sooner change is 推荐, the direct bus 少换乘');
  assert.ok(samePlan(direct, later), 'the same trips, looked up again with other times');
  assert.ok(!samePlan(direct, change));
});

check('route paths, steps to follow, and where a ride gets on and off', () => {
  assert.deepEqual(decodeLine('_p~iF~ps|U_ulLnnqC_mqNvxq\x60@', 5), [
    [-120.2, 38.5],
    [-120.95, 40.7],
    [-126.453, 43.252],
  ]);
  const plans = parsePlans(planBody);
  assert.ok(plans);
  const path = decodeLine(plans[0].legs[1].line, plans[0].legs[1].prec);
  assert.ok(path.length > 100 && path.every((c) => inAuckland(c[1], c[0])));
  assert.deepEqual(stepsOf(plans[1]).map((s) => s.kind + s.leg), ['walk0', 'wait1', 'ride1', 'walk2', 'wait3', 'ride3', 'walk4', 'done5']);
  const loop = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'a' }, { id: 'd' }];
  assert.deepEqual(boardAndDest(loop, 'a', 'd'), [0, 4]);
  assert.deepEqual(boardAndDest(loop, 'c', 'a'), [2, 3]);
  assert.equal(boardAndDest(loop, 'd', 'a'), null);
});


// ---- the page in English

/** Every Chinese text of the page as the code writes it: in quotes, or "context|text" for tx; a line saying "zh only" is left out. */
function pageTexts(): Set<string> {
  const keys = new Set<string>();
  for (const f of readdirSync('src/client').filter((f) => f.endsWith('.ts') && f !== 'i18n.ts' && f !== 'en.ts')) {
    const src = readFileSync('src/client/' + f, 'utf8')
      .split('\n')
      .filter((l) => !l.includes('zh only') && !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n')
      .replace(/ \/\/ .*$/gm, '')
      .replace(/\btx\('([^']+)', '((?:[^'\\]|\\.)*)'/g, (all: string, ctx: string, zh: string) => {
        keys.add(ctx + '|' + zh);
        return '';
      });
    for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) if (/[\u3400-\u9fff]/.test(m[1])) keys.add(m[1]);
  }
  return keys;
}

const holes = (s: string) => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort().join(',');

check('every Chinese text of the page has its English, with the same placeholders, and no English is left over', () => {
  const texts = pageTexts();
  assert.ok(texts.size > 300, 'texts found: ' + texts.size);
  assert.deepEqual([...texts].filter((k) => !(k in EN)), []);
  assert.deepEqual(Object.keys(EN).filter((k) => !texts.has(k)), []);
  assert.deepEqual(Object.entries(EN).filter(([k, v]) => holes(k.split('|').pop() ?? '') !== holes(v)).map((e) => e[0]), []);
  assert.deepEqual(Object.entries(EN).filter(([, v]) => /[\u3400-\u9fff]/.test(v)).map((e) => e[0]), []);
});

check('placeholders, English plurals, and the phone language (WeChat first)', () => {
  assert.equal(fill('{n} {n:stop|stops} away', { n: 1 }), '1 stop away');
  assert.equal(fill('{n} {n:stop|stops} away', { n: 3 }), '3 stops away');
  assert.equal(fill('还有 {n} 站', { n: 2 }), '还有 2 站');
  assert.equal(phoneLang('Mozilla/5.0 MicroMessenger/8.0.50 NetType/WIFI Language/zh_CN', ['en-NZ']), 'zh');
  assert.equal(phoneLang('Mozilla/5.0 MicroMessenger/8.0.50 Language/en', ['zh-CN']), 'en');
  assert.equal(phoneLang('Mozilla/5.0 Safari', ['zh-Hant-TW', 'en']), 'zh');
  assert.equal(phoneLang('Mozilla/5.0 Safari', ['ko-KR', 'zh-CN']), 'en');
  assert.equal(phoneLang('Mozilla/5.0 Safari', []), 'en');
});

check('notice kinds and gists in English', () => {
  const n = (title: string, effect: string, lines: Array<{ route: string; type: number }> = []) => ({
    effect,
    en: { title, text: '' },
    zh: null,
    lines: lines.map((l) => ({ ...l, color: null })),
  });
  setLang('en');
  try {
    assert.equal(noticeKind(n('Detour: Route 70 - Pakuranga Road', 'DETOUR')), 'Detour');
    assert.equal(gist(n('Stops moved: Routes 35, 351', 'STOP_MOVED', [{ route: '35', type: 3 }, { route: '351', type: 3 }])), '35, 351: Stop moved');
    assert.equal(gist(n('Station closed - Henderson Station', 'MODIFIED_SERVICE', [{ route: 'E-W', type: 2 }])), 'E-W line: Station closed');
    assert.equal(sky(2, true).text, 'Partly cloudy');
  } finally {
    setLang('zh');
  }
});

check('外观 set to 深色 uses the same colours as a phone set to dark', () => {
  const css = readFileSync('src/client/style.css', 'utf8');
  const block = (head: string) => {
    const at = css.indexOf(head);
    assert.ok(at >= 0, head);
    const body = css.slice(at + head.length, css.indexOf('}', at));
    return body.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('--')).join('\n');
  };
  const phone = block(':root:not([data-theme="light"]) {');
  assert.ok(phone.length > 200);
  assert.equal(block(':root[data-theme="dark"] {'), phone);
});

check('末班车: the last trip of each line from a stop, a cancelled one passed over, one that only lets people off left out', () => {
  const r = (trip: string, route: string, time: string, sign = 'BOTANY', pickup = 0): StopTrip => ({
    trip,
    route,
    stop: '6779-150cf64f',
    seq: 25,
    date: '2026-12-07',
    time,
    pickup,
    headsign: sign,
    tripHeadsign: '',
  });
  const routes = new Map<string, RouteInfo>([
    ['35-202', { short: '35', type: 3, color: null }],
    ['31-202', { short: '31', type: 3, color: null }],
  ]);
  const list = [
    r('a', '35-202', '22:52:00'),
    r('b', '35-202', '24:22:00'),
    r('c', '35-202', '24:40:00', 'BOTANY', 1),
    r('d', '31-202', '23:36:00', 'Botany via Otara'),
    r('e', '31-202', '24:06:00', 'BOTANY VIA OTARA'),
    r('f', '35-202', '23:30:00', 'MANUKAU'),
  ];
  assert.deepEqual([...lastOfLines(list, new Map(), routes)].sort(), ['b', 'e', 'f']);
  const cancelled = new Map<string, TripUpdate>([['b', { trip: { trip_id: 'b', schedule_relationship: 3 } }]]);
  assert.deepEqual([...lastOfLines(list, cancelled, routes)].sort(), ['a', 'e', 'f']);
  assert.equal(toEndOfDay(serviceTime('2026-12-07', '17:59:00')), false);
  assert.equal(toEndOfDay(serviceTime('2026-12-07', '18:00:00')), true);
  assert.equal(toEndOfDay(serviceTime('2026-12-07', '27:59:00')), true);
  assert.equal(toEndOfDay(serviceTime('2026-12-07', '28:00:00')), false);
});

check('收藏: kept once, at most eight, and a kept line found again when its sign reads differently', () => {
  const stop: Fav = { code: '6779', name: 'Botany Secondary College' };
  const line: Fav = { code: '6779', name: 'Botany Secondary College', route: '35', dest: 'Botany', color: null };
  const one = toggleFav([], stop);
  assert.equal(one.did, 'added');
  const two = toggleFav(one.list, line);
  assert.deepEqual(two.list.map((f) => f.route ?? ''), ['', '35']);
  assert.deepEqual(toggleFav(two.list, { ...line }), { list: [stop], did: 'removed' });
  const full = Array.from({ length: 8 }, (_, i): Fav => ({ code: String(1000 + i), name: 'Stop' }));
  assert.equal(toggleFav(full, stop).did, 'full');
  assert.deepEqual(parseFavs([stop, stop, { code: 'x', name: 'bad' }, null, line, { code: '1', name: 'n', route: '70' }]), [stop, line, { code: '1', name: 'n' }]);
  const lines = [
    { route: '35', dest: 'Botany' },
    { route: '35', dest: 'Manukau' },
    { route: '31', dest: 'Botany' },
  ];
  assert.equal(favLine(line, lines), lines[0]);
  assert.equal(favLine({ ...line, route: '31', dest: 'Botany Town Centre' }, lines), lines[2]);
  assert.equal(favLine({ ...line, dest: 'Ellerslie' }, lines), undefined);
});

check('AT turning calls away: a used-up week, too many at once, a key it does not take', () => {
  const t = Date.UTC(2026, 11, 7, 1, 0);
  const min = 60_000;
  assert.deepEqual(
    refusal(403, '{ "statusCode": 403, "message": "Out of call volume quota. Quota will be replenished in 2.10:31:59." }', t),
    { kind: 'quota', until: t + (((2 * 24 + 10) * 60 + 31) * 60 + 59) * 1000 },
  );
  assert.deepEqual(refusal(403, 'Out of call volume quota. Quota will be replenished in 00:05:00.', t), { kind: 'quota', until: t + 5 * min });
  assert.deepEqual(refusal(403, 'Out of call volume quota.', t), { kind: 'quota', until: t + 15 * min });
  assert.deepEqual(refusal(429, '{ "statusCode": 429, "message": "Rate limit is exceeded. Try again in 12 seconds." }', t), { kind: 'rate', until: t + 12_000 });
  assert.deepEqual(refusal(401, 'Access denied due to invalid subscription key.', t), { kind: 'key', until: t + 30 * min });
  assert.equal(refusal(200, '', t), null);
  assert.equal(refusal(404, 'not found', t), null);
  assert.equal(refusal(500, 'Out of call volume quota', t), null);
  assert.match(refusalText({ kind: 'quota', until: Date.UTC(2026, 11, 9, 1, 30) }), /12 月 9 日 14:30 恢复/);
});

check('the week the calls count in: seven Auckland dates, also on the day daylight saving starts', () => {
  assert.deepEqual(lastWeek(Date.UTC(2026, 8, 27, 11, 30)), ['2026-09-28', '2026-09-27', '2026-09-26', '2026-09-25', '2026-09-24', '2026-09-23', '2026-09-22']);
  const week = lastWeek(Date.UTC(2026, 11, 6, 21));
  assert.deepEqual([week[0], week[6]], ['2026-12-07', '2026-12-01']);
  assert.equal(weekTotal({ '2026-12-07': 3, '2026-12-01': 4, '2026-11-30': 100 }, week), 7);
});

class FakeStorage implements UsageStorage {
  m = new Map<string, unknown>();
  async get(k: string | string[]): Promise<any> {
    return Array.isArray(k) ? new Map(k.filter((x) => this.m.has(x)).map((x) => [x, this.m.get(x)])) : this.m.get(k);
  }
  async put(k: string, v: unknown): Promise<void> {
    this.m.set(k, v);
  }
  async delete(keys: string[]): Promise<number> {
    return keys.filter((k) => this.m.delete(k)).length;
  }
  async list(o: { prefix: string }): Promise<Map<string, unknown>> {
    return new Map([...this.m].filter(([k]) => k.startsWith(o.prefix)));
  }
}

await checkAsync('usage: counted by day, a warning once past half the week, a refused week said once in six hours', async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)).text);
    return new Response('{}');
  }) as typeof fetch;
  try {
    const storage = new FakeStorage();
    storage.m.set('d:2026-12-01', 10_000);
    storage.m.set('d:2026-11-30', 9_000);
    const usage = new Usage({ storage }, { TELEGRAM_BOT_TOKEN: 'token', TELEGRAM_CHAT_ID: '1' });
    const t = Date.UTC(2026, 11, 6, 21);
    assert.equal(await usage.add({ calls: 7_000 }, t), 17_000);
    assert.equal(sent.length, 0);
    assert.equal(await usage.add({ calls: 500 }, t), 17_500);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /17,500 次/);
    await usage.add({ calls: 2_000 }, t);
    assert.equal(sent.length, 1);
    assert.equal(storage.m.get('d:2026-12-07'), 9_500);
    // A week on, the old days are gone and the warning is armed again.
    const later = t + 7 * 86_400_000;
    assert.equal(await usage.add({ calls: 1 }, later), 1);
    assert.equal(storage.m.get('warned'), false);
    assert.deepEqual([...storage.m.keys()].filter((k) => k.startsWith('d:')), ['d:2026-12-14']);
    // Too many at once is not said; a used-up week is, once.
    await usage.add({ calls: 1, refusal: { kind: 'rate', until: later + 12_000 } }, later);
    assert.equal(sent.length, 1);
    await usage.add({ calls: 1, refusal: { kind: 'quota', until: later + 86_400_000 } }, later);
    await usage.add({ calls: 0, refusal: { kind: 'quota', until: later + 86_400_000 } }, later + 3_600_000);
    assert.equal(sent.length, 2);
    assert.match(sent[1], /额度用完/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

if (failed) {
  console.log(failed + ' failed');
  process.exit(1);
}
console.log('all checks passed');
