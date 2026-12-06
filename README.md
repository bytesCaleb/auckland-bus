# Auckland bus

A page in Chinese and English for Auckland Transport's buses, trains and ferries, at https://bus.sawdustmath.com: the
weather and stops nearby with their next departures, stop search in English, by sign number or by Chinese place name,
the notices about a stop (closures, moved stops, detours), translated into Chinese for the Chinese page, and for any
departure a line page that shows the vehicle moving stop by stop, with reminders when it is a few stops from your stop
and before the stop where you get off. Route search finds the way between two places in the Auckland region on AT's
services, shows it on a map, and can follow it step by step: walk to the stop, wait, ride, and the reminders for each
bus along the way. It runs on Cloudflare's free plan.

The page takes its language from WeChat's own setting, else the phone's: Chinese for any Chinese, English for
anything else. 我的 → 语言 (Me → Language) sets it by hand, and 我的 → 外观 (Me → Appearance) chooses light or dark
instead of following the phone. The English page leaves out the Chinese place names and shows AT's notices as AT
wrote them.

- `src/worker/`: the API. `/api/stops` passes AT's stop list straight through (cached 12 hours at the edge; parsing
  it there would overrun the free plan's CPU time, so the phone does). `/api/departures?code=&id=` merges the stop's
  timetable with live trip updates and the notices that affect it, shared for 30 seconds between everyone looking
  at the same stop; from six in the evening the stop's trips are asked for up to 28:00, the end of the service day,
  so the last one of each line is marked (`last`, 末班车). `/api/trip?id=` gives one trip's stops with timetable
  times (cached for hours) and the latest stop AT reports for it, also shared for 30 seconds. `/api/notices` lists
  what is happening across the region: trains and ferries, and the bus changes AT itself calls Multiple Routes, in
  effect or starting within a week, the same title for the same lines once, shared for five minutes. Each notice goes
  through DeepL once, a line at a time with street and stop names kept in English, and the Chinese is kept in KV.
  `/api/plan?from=&to=` asks Transitous for routes
  between two points in the region and keeps only those on AT's services, shared at the edge for a minute;
  `/api/places?q=&lang=` finds addresses and places by name through Transitous, in Chinese (or with `lang=en`, in
  English) where OpenStreetMap has it, kept a day. Requests to Transitous name the app and a contact address, as its
  usage policy asks.
- AT's quota, 35,000 calls a week: every call to AT goes through Cloudflare's cache (`at()` in
  `src/worker/index.ts`), and the ones that reach AT are counted by one Durable Object (`src/worker/usage.ts`), which
  keeps a total for each of the last seven days in Auckland time and nothing else. When the seven days pass half the
  quota it sends one Telegram message, and sends another only after the total has fallen under 40%. When AT turns
  calls away (the week used up, or the key refused) the worker leaves AT alone until the time AT gives, still serves
  what is in the cache, and the pages show the timetable and say live times are paused; Telegram hears of it once in
  six hours. Too many calls at once (a 429) only pauses for the seconds AT asks.
- `src/client/`: the page, plain TypeScript, built by `scripts/build.mjs` into `public/` (not in git) with the
  Lucide icons inlined. The page's words are written in Chinese in the code; `i18n.ts` picks the language and the
  look, and looks each text up in `en.ts` for the English page (`npm run check` fails if a text has no English).
  `trip.ts` works out where a vehicle is between AT's reports and which reminders are due; `plan.ts` orders routes,
  decodes their paths and breaks one into steps; `map.ts` draws a route with MapLibre on OpenFreeMap's tiles, loaded
  only on the route pages (a phone without WebGL 2 goes without the map); `weather.ts` names Open-Meteo's weather
  codes. The phone fetches the weather from Open-Meteo itself, for a spot rounded to about a kilometre. Reminders only
  work while the page is open; it asks the phone to keep the screen on while one is set.
- 收藏 (favourites, `src/client/favs.ts`): the star on a stop page keeps the stop, and on a line page the line at the
  stop where it is boarded, its number and where it goes. Up to eight sit at the top of the home page, the lines in
  one card a row each, the stops as cards; like everything else they stay in the phone's browser. The last one of a
  line says 末班车 under its time, the one before it 末班 and when, and its line page 这是末班车.
- Without a position (refused, slow, or not asked for yet, as often in WeChat) the home page and the notices show the
  stops near the phone's last known position, kept on the phone for 30 days, else the stops looked at last, else a
  few popular places (the notices page: the notices for the whole region); route search offers the last position as
  a start.
- `src/client/places.json`: Chinese place names, each one taken from a source (mostly Chinese Wikipedia) and
  approved by the maintainer, with the AT stop-name words that find its stops.

    npm run check                  # types and offline checks
    npm run preview                # screenshots on phone and desktop sizes, light, dark and large text
    npm run preview video          # two short videos: waiting with an arrival reminder, and riding to a stop
    npm run preview route          # the route pages; the map needs a connection
    npm run preview route-video    # following a route step by step
    npm run preview nogps          # a phone that does not share where it is
    npm run deploy

The previews use AT's real stop list, a real route 70 timetable (`test/fixtures/stoptimes.json`), a real Transitous
answer (`test/fixtures/plan.json`) and made-up departures, positions, notices and weather; the page's clock is
driven so reminders fire on cue, and each screenshot is checked for anything that makes the page wider than the
screen. Save the stop list once and point `STOPS` at it:

    curl -H "Ocp-Apim-Subscription-Key: $AT_KEY" https://api.at.govt.nz/gtfs/v3/stops > stops.json
    STOPS=stops.json npm run preview

## Your own copy

Secrets (`wrangler secret put`): `AT_KEY` (Auckland Transport's developer portal, product Public Transport Dev,
35,000 calls a week) and `DEEPL_KEY`; `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` if the quota warnings should go to
a Telegram chat (without them nothing is sent). `AT_BASE`, a plain variable, points the worker at a stand-in for AT
when trying it with `wrangler dev`. `wrangler.toml` names this site's KV namespace and custom domain: create your
own namespace with `npx wrangler kv namespace create NOTICES` and put its id there, and change the route to your
domain or set `workers_dev = true`. Change the contact address that requests to Transitous carry
(`src/worker/index.ts`) and the one shown on the page (`src/client/app.ts`), and the site's address in the tags for
shared links in `src/client/index.html` (their pictures are `src/client/share.png` and `share-square.png`).

Workers Logs are off in `wrangler.toml`: they would keep every request for seven days, with its URL (where a route
search starts and ends) and the visitor's IP. The site keeps nothing about the people using it; what a phone
remembers (recent stops, saved places, settings, its last position) stays in that phone's browser. The only count it
keeps is of its own calls to AT, a number a day.

## Data and credits

- Auckland Transport: stops, timetables, live positions and notices (CC BY 4.0). This is not an official AT service.
- [Transitous](https://transitous.org/sources/): route search and place search. It is run by volunteers for
  non-commercial open-source projects, so this project stays both.
- OpenStreetMap contributors (ODbL), through Transitous and on the map; map tiles from OpenFreeMap.
- Open-Meteo: weather (CC BY 4.0, free for non-commercial use).
- DeepL: the Chinese of the notices.
- MapLibre GL JS (BSD-3-Clause) and Lucide icons (ISC).
- Test fixtures: Auckland Transport data (CC BY 4.0) and one Transitous answer.

All of them are credited in the app as well, under 我的 → 数据来源 (Me → Data sources), and the map carries its own
attribution.

## Licence

MIT, see `LICENSE`. Contact: bus@sawdustmath.com
