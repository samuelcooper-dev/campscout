# CampScout security review

Branch: `security-review`. No secret values appear in this file. Where a value
has to be referred to, only the variable name is given.

## Summary

- No secret was found in the working tree, in any git object, or in the built
  frontend bundle. Every value in the local `.env` was searched for and none
  was found anywhere else. **No key needs rotating because of anything found
  here.**
- The fixes on this branch (CORS, security headers, input bounds, NL search
  hardening, URL scheme filtering, CSP, lockfile update) are **not live yet**.
  The deployed Render API still sends `access-control-allow-origin: *`, and
  the deployed Vercel site has no CSP. Both need a merge and redeploy by you.
- `npm audit` found 2 high issues (dev tooling only), now fixed. `pip-audit`
  found none.

## What was checked

| Area | Checked |
|---|---|
| Ignore rules | `git check-ignore -v` on `.env`, `.env.*`, `frontend/.env*`, `.claude/settings.local.json`, `*.tar.gz`, `*.pem`, `*.key`, `*.db`, `playwright-report/`, `test-results/`. All ignored. `.env.example` is intentionally not ignored. |
| Tracked files | `git ls-files` filtered for env, key, archive, database and dump names. Only `.env.example`, `frontend/.env.example`, `.mcp.json` (contains only a `playwright` command, no values) and the SQL migrations. |
| History of sensitive file names | `git log --all --name-only` filtered the same way. Only the two `.env.example` files were ever committed. No stash entries. |
| `.env` values vs. repo | A script loaded every value from `.env` (RECREATION_GOV_API_KEY, NPS_API_KEY, DATABASE_URL and its password part, NOAA_USER_AGENT and its email part, ANTHROPIC_API_KEY) and searched all 857 git objects (all branches, blobs, commits, tags), then the 179 working-tree files. Result for every value: not found. |
| Pattern scan of history | Added lines of all 76 commits scanned for `sk-ant-`, `AKIA`, `gh*_`, `github_pat_`, DB URLs with passwords, `api_key=`, private key headers, bearer tokens, `secret/token/password` assignments and email addresses. Hits were reviewed by hand: all placeholders (`user:password@localhost`, `user:pass@ep-xxx.neon.tech`, `your@email.com`, `contact@example.com`) or Python decorators matching the email pattern. |
| High-entropy scan of tracked files | One candidate: a comment line in `.env.example`. False positive. |
| Leak-prone files | `README.md`, `DEPLOY.md`, `docs/`, `render.yaml`, `frontend/vercel.json`, both workflows, `.mcp.json`, test fixtures. Only public URLs and placeholders. All 9 screenshots in `docs/screenshots/` were viewed: app UI only, no browser chrome, emails or credentials. |
| Built frontend | `npm run build`, then searched `frontend/dist` (6 files) for each `.env` value and for `sk-ant-`, `ANTHROPIC_API_KEY`, `DATABASE_URL`, `postgres://`, key prefixes: no hits. The only `VITE_` variable is `VITE_API_BASE_URL`, a public URL. |
| Repo directory | No `.env`, key, archive or database file outside the ignore rules. Only `.env` itself (ignored) and the two `.env.example` files exist. |
| Raw SQL | `text(...)` is used in `routes/regions.py`, `flows/noaa.py`, `flows/pipeline.py` and `transform/run.py`. All statements are static strings or use bound `:id`; none interpolate user input. |
| Frontend sinks | `dangerouslySetInnerHTML` is used only with SVG strings from static emblem tables (`wildlifeEmblems.js`, `terrainColors.js`, `activityEmblems.js`), not with API data. Map icon HTML contains no API strings; campground names go in the `title` attribute through React. The one `target="_blank"` link has `rel="noopener noreferrer"`. |
| External requests | Nominatim receives only the search text. Tiles come from OSM and OpenTopoMap. Photos come from `cdn.recreation.gov` (checked on 40 campgrounds via the live API). |
| CI | Both workflows read. Secrets are only referenced as `${{ secrets.NAME }}`; none is echoed. No `pull_request_target`. |
| `render.yaml` | `DATABASE_URL`, `RECREATION_GOV_API_KEY`, `NPS_API_KEY`, `NOAA_USER_AGENT` use `sync: false`. No inline values. |

Backend items from Section 2 (CORS, security headers, 8 KB body cap, input
bounds, rate limiter pruning, NL search hardening, 500 bodies) were done in
earlier commits on this branch and are covered by `tests/test_api_security.py`
and `tests/test_nl_search.py`. They were not re-audited in this pass.

## Findings

### Critical / High

None in code or history.

### Medium

1. **Production does not have the fixes yet.** Checked against the live
   services on 2026-12-05: `https://campscout-api.onrender.com` returns
   `access-control-allow-origin: *` for any origin, has no
   `X-Content-Type-Options`, and answers `OPTIONS` on `/api/search/interpret`
   with 400 and `POST` with 404. The Vercel site returns no CSP. This means the
   live API is running an older build than this branch. Fix: merge, then
   redeploy both.
2. **Dev tooling vulnerabilities (fixed).** `npm audit` reported 2 high
   issues: `vite` 8.2.0 to 8.2.2 (dev server file exposure and
   cross-origin script execution, plus `launch-editor` advisories) and
   `source-map-js` (DoS). `npm audit --omit=dev` reported 0, so production
   bundles were not affected. Fixed in `a0eabad`.

### Low

3. **`/docs`, `/openapi.json` and `/redoc` are public** on the live API (all
   200). The API is read-only and public by design, so this is probably fine,
   but it is your call. To hide them, construct `FastAPI(docs_url=None,
   redoc_url=None, openapi_url=None)`. Not changed.
4. **GitHub Actions hardening not applied.** Neither workflow sets
   `permissions:`, so the token gets the repository default. Actions are
   pinned to major tags (`actions/checkout@v6`, `actions/setup-python@v6`), not
   commit SHAs. `keep-alive.yml` places `${{ secrets.RENDER_API_URL }}` inside
   the shell script; it is not echoed (`curl -sf`, output discarded), but the
   value is expanded into the script text. Suggested: add
   `permissions: contents: read` to both workflows and pass the URL through
   `env:`. Not changed.
5. **`requirements.txt` uses open lower bounds (`>=`).** Builds are not
   reproducible and a new release is picked up automatically. `pip-audit`
   found nothing today.
6. **CSP is not as tight as it could be.** `style-src` needs `'unsafe-inline'`
   (Leaflet and React inline styles) and `img-src` allows any `https:` so
   photos and tiles load. It could be narrowed to `cdn.recreation.gov`, the
   tile hosts and `data:`/`blob:`.
7. **Intermittent e2e failure, not caused by this work.**
   `map-lock.spec.js` "dragging far in every direction stays inside maxBounds"
   failed in some full runs (1 to 5 viewports) and passed when that spec ran
   alone. It also failed once on the original lockfile, before the dependency
   update. The final run after the update passed 54 of 54. The cause was not
   investigated.

## Fixed (commits on `security-review`)

| Commit | Change |
|---|---|
| `48cb296` | `.gitignore`: env variants, `*.pem`, `*.key`, `*.tar.gz`, test artifacts |
| `bc7b3f9` | Bounded campground list params, rejected non-finite bbox values, capped availability ranges |
| `65bcb58` | NL search: strip angle brackets from the query wrapper, prune idle IPs from the rate limiter |
| `0fc8849` | CORS restricted to the Vercel app and localhost via `CORS_ALLOW_ORIGINS`, GET/POST only; `nosniff`, `Referrer-Policy`, `X-Frame-Options`; 8 KB body cap |
| `658763d` | Tests for CORS, headers, body cap, 500 bodies, input bounds, NL search hardening |
| `909480d` | Security e2e spec and `frontend/src/utils/safeUrl.js` |
| `e405588` | Detail panel renders only http(s) reservation and photo URLs (the e2e spec from `909480d` was failing on two cases until this) |
| `0cedb9d` | `frontend/vercel.json`: CSP, `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` |
| `a0eabad` | `frontend/package-lock.json` updated by `npm audit fix` (vite 8.2.1 to 8.4.1, source-map-js, rolldown) |

The CSP was tested against a local build served with the exact headers from
`vercel.json`, with `/api` proxied to a local API. Map tiles (30 of 30
loaded), Nominatim, a `cdn.recreation.gov` photo and the NL search call
all worked with no violations, and injected inline scripts, external scripts
and cross-origin fetches were blocked. It was not tested on the real Vercel
deployment.

## What you must do yourself

**Keys to rotate: none**, based on this scan. The scan covered this local
clone (all branches, tags, stash; `origin/master` equals local `master`).
It cannot see copies outside the repo, such as chat logs, screenshots you
shared, or the Render/Vercel/GitHub dashboards. Rotate a key if you know it
was exposed somewhere else.

Settings and actions:

1. **Merge and redeploy** the API (Render) and frontend (Vercel). Until then
   production still has the wildcard CORS and no CSP.
2. **Render:** confirm `ANTHROPIC_API_KEY` is set in the dashboard. It is not
   in `render.yaml`. Optionally add `CORS_ALLOW_ORIGINS` if you use a custom
   domain or preview URLs; the default allows
   `https://campscout-delta.vercel.app`, `http://localhost:5173` and
   `http://127.0.0.1:5173`.
3. **Vercel:** the CSP `connect-src` hard-codes
   `https://campscout-api.onrender.com`, taken from `DEPLOY.md` (it answered
   `/health` with 200). Confirm `VITE_API_BASE_URL` is that same URL. If your
   API URL is different, edit `frontend/vercel.json` before deploying or the
   app will fail to load data.
4. **After deploy, check the live site once:** open the map, run a smart
   search, open a campground with photos, and look at the browser console for
   CSP errors.
5. **Anthropic Console:** set a monthly spend limit on the key as a backstop
   to the in-app daily cap (`NL_SEARCH_DAILY_CAP`).
6. **GitHub:** in repository settings, turn on secret scanning and push
   protection if available, and decide on the workflow hardening in finding 4.
7. Decide whether `/docs` should stay public (finding 3).

## Commands run and results

| Command | Result |
|---|---|
| `git check-ignore -v` on 14 sensitive paths | 12 ignored; `.env.example` and `.mcp.json` not ignored (both intended and reviewed) |
| `git ls-files \| grep` sensitive names | `.env.example`, `frontend/.env.example`, `.mcp.json`, 7 SQL migrations |
| `which gitleaks trufflehog` | not found. Docker present but daemon not running. **gitleaks and trufflehog: NOT RUN.** Manual pattern scan used instead |
| Scan of all git objects for `.env` values | `objects scanned: 857`; all 6 values (plus the DB password): not found in any git object |
| Scan of working-tree files for `.env` values | `files scanned: 179`; all not found |
| Pattern scan of added lines in history | `total commits: 76`; only placeholder and decorator hits |
| Entropy scan of tracked files | 1 candidate, false positive |
| `npm run build` then scan of `frontend/dist` | `dist files scanned: 6`, `hits: none` |
| `npx playwright test e2e/security.spec.js` (before fix) | 2 failed, 2 passed |
| `npx playwright test e2e/security.spec.js` (after `e405588`) | 4 passed |
| `npm audit` | 2 high (vite, source-map-js) |
| `npm audit --omit=dev` | found 0 vulnerabilities |
| `npm audit fix`, then `npm audit` | found 0 vulnerabilities |
| `python -m pip_audit -r requirements.txt` | No known vulnerabilities found |
| `npm run lint` | 0 errors, 1 existing warning (`AppContext.jsx:92`, react-refresh) |
| `npm run build` | built successfully |
| `python -m pytest -q` | 49 passed |
| `npm run test:e2e` (final run) | 54 passed |
| Live checks with `curl` against Render and Vercel | see finding 1 |
