# surf-mcp — a Claude connector for the surf API

[![M8ven Verified](https://m8ven.ai/badge/mcp/tomglasseye-surf-sw-mcp-1vmy7b?variant=verified&v=f4b73e4159b56d1196c1b3c201c626cc)](https://m8ven.ai/mcp/tomglasseye-surf-sw-mcp-1vmy7b?s=readme)

Lets Claude answer questions like:

> where's the best surf near Newquay tomorrow morning?
> which beach is nicest to sit on this afternoon?
> how's Croyde looking on Saturday?

It is a thin MCP server over the deployed surf API. It fetches the same
payload the app does and does the ranking in code, so a spot cannot score one
way in the app and another way here.

## Why a connector rather than pasting the API URL into a chat

Because the arithmetic has to happen in code. Asking a model to read a 4–15MB
JSON payload and rank 125 spots is exactly the operation that produced the
fabricated region counts retracted in `docs/FORECAST_ACCURACY_AUDIT.md` — the
same question asked twice gave two different answers, one summing to 146 spots
instead of 126. Distance, filtering and ranking here are ordinary functions
with tests.

## Tools

| Tool | Answers |
|---|---|
| `find_surf_spots` | "where should I surf near me" — ranked by surf score, each row saying what limits it |
| `find_beach_spots` | "where's a nice beach today" — ranked by beach-day score |
| `get_spot_forecast` | hour-by-hour detail, a verdict per skill level, and the score breakdown for one break |
| `list_spots` | what's in the dataset, by region |

All of them take a location (`near` as a place name, or `latitude`/`longitude`)
and a time (`date` plus `part_of_day`).

Results are **ordered with travel taken into account**, and the score shown is
still the conditions themselves. Ranking on score alone produced answers nobody
would act on: asked for a beach near Falmouth, it returned Newquay Town Beach —
93, and 29km away — above Gyllyngvase, which scores 79 and is 1km from the
centre of town. Both numbers were right; the ordering had the distance and did
not use it. The discount is gentler for surf than for beaches, because people
drive an hour for a good wave and will not drive an hour to sit on slightly
nicer sand. It is a tie-breaker, not a preference for whatever is closest — a
distant spot that is genuinely far better still wins. Place names are geocoded through
Open-Meteo, preferring UK matches — without that, "Perth" and "Boston" quietly
resolve to the wrong continent.

## The beach-day score

The surf API already scores hours for surfing, swimming, SUP, a family splash
and kiting. None of those answer "is it a nice day to sit on the beach", and
every one of them is built from waves and wind alone — the two things that
actually decide a beach day, **temperature and rain**, appear in none of them.

So `src/beach-day.js` adds one. It is not an average:

```
score = base(wind, temperature, waves)
        × coldGate(temp) × rainGate(rain) × galeGate(wind) × waveGate(waves)
```

Cold, rain and a gale each end a beach day on their own, whatever the other two
are doing, so each multiplies rather than contributing a share. Both ends of
that were found by testing rather than assumed: weighted, a 9°C dead-calm flat
day scored 63/100, and a 24°C day in a 35km/h gale scored 64.

### It is spot-specific, which `good-for.js` is not

This is the part that matters most, and it is a real gap in the app as well.

`good-for.js` reads `hour.marine.waveHeight` straight from the payload, and
that number is the marine model's **grid cell** — which 21 Newquay breaks share
byte for byte. Measured on live data, six Newquay spots on the same afternoon:

| spot | waveHeight | exposure | swim | splash |
|---|---|---|---|---|
| Towan | 0.56 | 0.08 | 79 | 57 |
| Watergate Bay | 0.56 | 1.00 | 77 | 56 |
| Crantock | 0.56 | 0.42 | 79 | 58 |
| The Cribber | 0.56 | 1.00 | 79 | 57 |

Identical swim and splash scores across a twelvefold difference in exposure.
Only `surf` varies, because it reads `surf_score`, which already applies the
swell window. On a flat day that hardly matters; on a 2.5m day Towan stays
knee-high while Watergate is well overhead.

So this score works from an **effective wave height** — the grid-cell height
scaled by `sqrt(exposure)`, because height goes as the root of energy — and an
**effective wind**, reduced when the wind is blowing off the land behind the
beach rather than in off the sea.

### Who it is for changes the answer

"A nice beach" is not one question, and one weighting collapses it. A warm,
light-wind, 2.5m day at an exposed beach scored 79/100 — correct for a
deckchair, dangerous advice for a family. So `audience` picks the wave curve
and, for the water audiences, adds a gate:

| | Towan-like (exposure 0.08) | Watergate-like (exposure 1.0) |
|---|---|---|
| `sitting` | 98 great | 87 great |
| `swimming` | 99 great | 34 poor |
| `kids` | 80 great | 5 no |

The wave curves follow the ones already in `good-for.js`, so "too big for kids"
means the same thing in the app and here.

### Where it lives

In the connector, not the API, because the app has no beach-day feature — so
there is no second engine to drift away from the first, which is what went
wrong with `calculateComprehensiveSurfScore`. **If the app ever grows one, move
this module into the API and have the connector read the result.**

Worth noting separately: the shelter gap above is a defect in the app's own
`good-for.js`, independent of this connector. Applying `swellWindow` to the
wave height inside `scoreHour()` there would fix swim, paddle and splash for
every client at once.

## Running it locally

```bash
npm install
npm test              # 46 tests, no network needed
npx netlify dev       # serves http://localhost:8888/mcp
```

Point a client at `http://localhost:8888/mcp`, or drive it by hand:

```bash
curl -s localhost:8888/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

**Both `accept` types are required.** The transport rejects anything else with
`406 Not Acceptable` before it reads the body, which looks like a broken deploy
if you are not expecting it. There is a test pinning that, for exactly this
reason.

### A note on the transport

Netlify's guide, and most examples still online, wrap the Node transport with
`fetch-to-node`. Every POST came back `400` with an empty body that way. Since
SDK 1.30 the Web-standard transport is the real implementation and the Node one
is a thin adapter over it, so this talks to
`WebStandardStreamableHTTPServerTransport` directly — it takes a `Request` and
returns a `Response`, which is exactly what a Netlify Function already has. One
fewer dependency and one fewer layer to be wrong.

It runs with `enableJsonResponse: true`, so requests answer as plain JSON
rather than opening an SSE stream: a serverless function is killed by
wall-clock time, so holding a stream open is the one thing it must not do.

## Deploying

This is a separate Netlify site from the surf API — the API is a long-running
Node process with an in-process cron, which does not fit a function; this is
stateless and does.

1. Push the repo.
2. In Netlify: **Add new site → Import an existing project**, pick the repo.
3. Set **Base directory** to `mcp`. Leave the build command empty; publish
   directory `public`.
4. Deploy. The endpoint is `https://<your-site>.netlify.app/mcp`.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `SURF_API_URL` | `https://surferdood.inpn.io` | Base URL of the surf API |

Set it in **Site configuration → Environment variables** if the API moves.

## Adding it to Claude

**Settings → Connectors → Add custom connector**, paste the full `/mcp` URL,
click Add. No OAuth needed — it reads the same public API the app serves.

Worth knowing: that makes the endpoint public. The data behind it is already
public, but the connector will pass traffic to your API, so if that ever
matters, put a shared secret in front of it.

## What the surf rows say (scoring model v2)

Since the 26 Oct 2026 scoring review the API serves, for every forecast hour,
the wave **face height at the break** (not the open-sea figure every spot in a
model cell shares), the **wind relative to the beach** (offshore, cross-shore,
cross-onshore… measured from the way the beach faces) and what **limited**
the score for each skill level. Rows are built from those, in the app's
words — `src/conditions.js` mirrors the app's `shared/conditions-text.js`:

    1. Perranporth   20  3km N  at 07:00  Too big: Above your level — 4–5ft faces. · 12s WNW swell

- **Daylight only.** Hours outside the daylight window, an hour before sunrise
  to an hour after sunset, are left out of the ranking, and an answer says so.
  A late-October "evening" is all dark, and the answer says that instead of
  recommending 19:00. A best hour in the hour before sunrise or after sunset
  is named as such: `at 07:00 (first light, before sunrise)`.
- **Sea temperature.** When the API publishes `summary.seaTemperature`, answers
  carry a line like `Sea: 12°C — wetsuit: 5/4, boots, gloves optional.` The
  wetsuit words come from the API, so every client says the same thing.
- **Confidence.** Days three or more out carry a note; five or more say the
  models often disagree.
- **Older payloads still work.** Without the v2 fields the rows fall back to
  the open-sea height and the connector filters nothing.

## Limits worth knowing

- **Cloud cover arrives with the data.** The beach score reads
  `weather.cloudCover` when the API serves it and is a strict no-op when it
  does not — sun's weight is taken off the other three proportionally, so an
  older payload scores identically rather than approximately. Sun is weighted,
  never gated: a warm, calm, overcast afternoon is still a good beach day.
  It counts most for `sitting` and least for `kids`.
- **Future days can be coarser.** `/surf/summary` only carries hourly records
  for today. The connector retries against `/surf` for later days and falls
  back to day-level averages if that fails — answers built that way say
  "day-level" rather than passing themselves off as hourly.
- **Payloads are cached for 10 minutes** in the function instance. The API
  refreshes every 2 hours, so that is always fresh; it stops a conversation
  re-downloading megabytes per question.

## License

MIT — see [LICENSE](LICENSE).
