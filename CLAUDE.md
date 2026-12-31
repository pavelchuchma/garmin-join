# garmin-join: guidance for AI assistants

See `README.md` for the purpose, status and design. Keep its status table current.

## Rules

- Code, comments, docs and commit messages are in English; texts shown on the web page are in Czech.
- Web page: plain HTML, CSS and JavaScript in `site/`, no build step, no third-party code, no inline
  scripts or styles (the CSP blocks them).
- Python tools: standard library only; `fitdecode` is for `tools/` only.
- Never print, log or commit the Garmin API key or access tokens. Never commit activity files:
  they contain GPS positions and heart rate.
- Deploying, pushing to a remote, and uploading or deleting activities on Garmin or
  Strava each need an explicit go-ahead from the owner.
- `site/fit.js` and `merge_fit.py` are the same algorithm; change both together and run `node --test`.
  Then join a real pair and run `tools/verify_merge.py`.
- A push to `master` deploys the site.

## Garmin Personal API (verified 2026-12-31)

Docs: <https://developer.garmin.com/gc-developer-program/personal/swagger-docs>

- Base URL `https://personal.connectapi.garmin.com`, read-only: no upload, no delete.
- Token: `POST /personalapitoken-service/personal-api/personal-api-key/token` with header
  `Authorization: ApiKey <key>`. The response body is the token as plain text, valid 24 h, no refresh.
- Do not trust `endLatitude`/`endLongitude` in the list: they come from the FIT session, where some
  watches (Vivoactive 4S) store the end of the first lap. The app reads the last GPS record instead.
  `endTimeGMT` and the start position are right.
- List: `GET /activitylist-service/activities/search/activities?startDate=&endDate=&start=&limit=`
  with `Authorization: Bearer <token>`.
- File: `GET /download-service/files/activity/{activityId}` returns a ZIP with one
  `<id>_ACTIVITY.fit`.
- Browser calls are blocked (CORS preflight returns 403), hence the Netlify proxy. A foreign `Origin`
  header on the request itself is accepted.
- Without an `Authorization` header the list returns 400, with an invalid one 401. This shows whether
  a proxy forwards the header.
- Rate limits exist but are not published; handle 429.
- Key on the Mac: Keychain item `garmin-personal-api`.

## FIT facts

- Files from Garmin are little-endian and hold undocumented messages; the same activity exported
  from Strava is big-endian and without them. Prefer the Garmin file. `merge_fit.py` handles both.
- The merge works on raw messages, so unknown fields survive. Messages that exist once per activity
  (e.g. 79, 140) are therefore present twice in the joined file.
- Garmin Connect refused the joined file as already uploaded. The likely cause is that `file_id`
  (serial number, `time_created`) equals the first part; not confirmed. Strava accepted a joined file
  (2026-12-31).

## Netlify

- Only `site/` is published. Keep keys, activity files and private notes out of the repository.
- Verified 2026-12-31: the proxy forwards `Authorization`, Garmin accepts requests from Netlify, and
  responses with personal data are `no-store` and not cached by the CDN (`cache-status` header).
  Check the caching again after changing the proxy rules.

## Open points

- Real files tested: Forerunner 35 and Vivoactive 4S. Developer fields and chains of three or more are
  covered only by synthetic tests; multisport is not supported.
- Chrome blocks automatic downloads after several in a row, so the page keeps a link for a manual click.
