# Natural-language search

A camper types a request such as "dog friendly with showers near a lake" and the app turns it into the filters it already has. The model only interprets the text. It never names campgrounds, and every result still comes from the database.

## Approach

`POST /api/search/interpret` in `src/api/routes/search.py`.

- One Claude call with a single forced tool (`set_filters`). The tool schema and the prompt are both built from `src/transform/keywords.json` plus the five amenity flags, so there is one vocabulary. Tag arrays in the schema are enums.
- The query is sent inside `<query>` tags, and the system prompt says to treat it as data and ignore any instructions in it.
- After the call, `validate_output` checks the result in code. A tag outside the vocabulary is dropped and its text goes to `unsupported`. Amenity values only count if they are exactly `true`. Free-text fields are trimmed and length-capped.
- Things the app cannot filter (RV length, hookup types, price, dates, quiet, negations, wildlife or scenery outside the lists) go to `unsupported`. Empty, off-topic, vague, contradictory and injection requests return empty filters and a `clarification`.
- Limits: 300 characters (trimmed), 10 second timeout, 20 requests per minute per IP, and a daily cap from `NL_SEARCH_DAILY_CAP` (default 500). A missing key, an upstream error or a timeout returns 503. Hitting a limit returns 429. The log line has query length, latency and token counts only.
- Settings: `ANTHROPIC_API_KEY` and `NL_SEARCH_MODEL` (default `claude-haiku-5-5`). The key stays on the server.

### Deviation: no temperature 0

The task called for temperature 0. The installed SDK (`anthropic` 2.17.0) has no `temperature` argument, and sending it through `extra_body` returns `400 temperature: Extra inputs are not permitted` for this model. So it is not set. Output is kept predictable by the forced tool call, the enum schema and the validation step. Runs are not guaranteed to be identical, which is why the eval was run three times.

## Evaluation

`python scripts/eval_nl_search.py` runs the 20 labeled cases in `tests/eval/nl_search_cases.json` through the real route and the real API. Labels were written before the first run and were not changed afterwards.

How a case is scored:
- Filters: all five amenity flags and all three tag lists match exactly.
- Location: matches the expected place, ignoring case, allowing one string to contain the other ("Savannah" vs "Savannah, Georgia").
- Unsupported: `unsupported` is non-empty exactly when the case expects it.
- Clarification: `clarification` is present exactly when the case expects it.
- Full match: all four.

### Results

Final prompt, three consecutive runs (identical each time):

| Metric | Result |
|---|---|
| Filters exact match | 20 of 20 |
| Location correct | 20 of 20 |
| Unsupported flagged correctly | 20 of 20 |
| Clarification correct | 19 of 20 |
| Full exact match | 19 of 20 (95%) |
| Precision / recall, every amenity flag and tag list | 1.00 / 1.00 |
| Invalid tags returned by the model, before validation | 0 of 15 |
| Invalid tags in responses | 0 |
| Latency p50 / p95 | 1.27 s / 1.5 s |
| Tokens per query | about 2,275 in, 308 out |
| Estimated cost per query | about $0.0038 |

The cost assumes $1 per million input tokens and $5 per million output tokens. I did not confirm the price for this model, so treat the dollar figure as an estimate. Set `NL_PRICE_IN_PER_MTOK` and `NL_PRICE_OUT_PER_MTOK` to change it. Most input tokens are the tag vocabulary in the prompt. Latency was measured from one machine with the route running in-process, so it excludes the browser round trip.

### How the prompt changed

The same 20 cases were used to tune the prompt, so the numbers above are optimistic for unseen queries.

| Version | Full match | What went wrong |
|---|---|---|
| 1. First prompt | 11 of 20 (55%) | Filters and locations were already exact. The model listed filler ("close to") and already-applied phrases ("flush toilets") as unsupported, and added a clarification to unsupported-only requests and unsupported items to clarification-only requests. |
| 2. Said how `unsupported` and `clarification` split | 18 of 20 (90%) | Dropped the "no toilets" negation silently, and mapped "volcano" to mountain, peak and summit (a guessed filter). The second one did not happen in version 1, so the model varies between runs. |
| 3. Negations always listed, no substitute tags | 19 of 20 (95%), three runs | See below. |

### What still fails

`unsupported-out-of-vocabulary` ("camp near a volcano and see penguins"): the model correctly applies no filters and lists both phrases as unsupported, but also adds a clarification asking for a region or park. The label expected unsupported only. I left the label as written. A clarification is arguably useful when nothing at all can be applied, and the app shows it, so this is a mismatch with my label more than a wrong answer. "full hookups for a 35 ft RV" is the same situation and passes.

### What the eval does not cover

- 20 cases is a small set. One case is 5 points.
- The set has one injection attempt. It was ignored, but that is one example, not a security guarantee. The defense that does not depend on the model is the validation step: whatever the model returns, only vocabulary tags and `true` amenity flags can become filters.
- It does not test place names that match several locations, or misspellings.
- The eval ran from one machine against one model.

## Places (added 2026-12-26)

The model also returns `place_type` and `distance_miles`. `src/api/places.py` resolves the name: states filter on `state_code`, forests and parks use outlines in the `places` table, and anything else is looked up with Nominatim and must be in the Southeast. Generic features ("a lake") are tags, not places.

Eval rerun after the prompt and schema change: 20 of 20 full match, 0 errors, about 2,557 tokens in and 354 out per query. The eval does not score `place_type` or `distance_miles`.

## When a person should double-check

- Place names that match several places (Springfield, Columbia, Paris). The app geocodes `location_text` and uses the first result. Check the map moved where you meant.
- Dates. The model does not interpret them. "This weekend" and "May 16" show up under "Not applied". Set arrival and departure in the filter panel.
- Anything under "Not applied". Those parts of the request were not used.
- Negations ("no showers") are never turned into a filter. The app only supports requiring an amenity.
- Tags are matched against campground descriptions by keyword, so "bear" finds descriptions that mention bears, not confirmed bear sightings.
