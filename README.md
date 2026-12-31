# garmin-join

Joins consecutive Garmin activities into one FIT file, so that a day split into several recordings
(lunch break, watch stopped by mistake) can be uploaded to Strava as a single activity.

Made for multi-day trips with only a phone and a Garmin device: the device uploads to Garmin Connect
on its own, the phone opens a small static web page that does the joining in the browser.

## Status

| Part | State |
|---|---|
| Joining two FIT files (`merge_fit.py`) | works, verified on one pair of walks from a Forerunner 35 |
| Garmin Personal API access (token, list, FIT download) | verified by hand, not in this repo yet |
| Web page with the activity list and download | planned |
| Netlify proxy to the Garmin API (`netlify.toml`) | prepared, **not deployed or tested yet** |
| Strava accepting the joined file from a phone browser | **not tested yet** |

## Intended use

1. The device uploads the activities to Garmin Connect, which passes them on to Strava.
2. Open the garmin-join page on the phone (the Garmin API key is entered once).
3. The page lists the last 7 days and suggests activities that can be joined.
4. Tick the parts and download the joined FIT file.
5. Delete the original parts in Strava (their kudos and comments are lost).
6. Upload the joined file at <https://www.strava.com/upload/select>.

Activities are offered for joining when they are the same sport, the next one starts where the
previous one ended (within 200 m) and the pause between them is at most 3 hours.

## Joining from the command line

Python 3.11+, no dependencies:

```bash
python3 merge_fit.py first.fit second.fit joined.fit
```

The sources are never changed and an existing output file is never overwritten. The pause between
the parts is kept as a stopped timer, so it does not count into the activity time.

To check the result against the sources with an independent decoder:

```bash
python3 -m venv .venv && .venv/bin/pip install fitdecode
.venv/bin/python tools/verify_merge.py first.fit second.fit joined.fit
```

### Limits

- Exactly two files, each with a single session, from the same device model.
- No developer fields (Connect IQ data) and no compressed timestamps; such files are refused.
- Values Garmin computes per activity (e.g. training effect) are not recalculated.

## Planned design

- Static page in `site/`, no build step, hosted on Netlify.
- Netlify proxies three Garmin API endpoints (`netlify.toml`), because Garmin blocks browser calls
  from other origins. There is no server code of our own.
- The browser downloads the parts, joins them in JavaScript and saves the result. The JavaScript
  version must give byte-identical output to `merge_fit.py`.
- The Garmin API key is kept in the browser's local storage and passes through the Netlify proxy.
  A strict Content Security Policy allows no third-party code and no requests to other hosts.
- Fallback if the proxy does not work: a small Python server on a home machine behind a VPN.

## Garmin API key

Created at <https://connect.garmin.com/app/settings/personalApiToken>. It is shown once, expires
after 30 days to 1 year depending on the choice made there, and is read-only.

On macOS, copy the key and store it in Keychain:

```bash
security add-generic-password -U -a "$USER" -s garmin-personal-api -w "$(pbpaste)" && pbcopy </dev/null
```

Do not use the interactive `-w` prompt: it silently cuts the key to 128 characters.
