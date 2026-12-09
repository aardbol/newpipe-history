# NewPipe History Explorer

Explore, filter and clean up the watch history in a [NewPipe](https://newpipe.net/)
export without leaving your browser, then write it back as a `.zip` NewPipe can import.

The whole app is one file, `index.html` (about 1 MB). Download it from the
[latest release](../../releases/latest) or [build it yourself](#development);
every CI run also attaches it as an artifact. Open it in any modern browser.
It works from `file://`, fully offline, with no network calls: SQLite runs as
embedded WASM ([sql.js](https://github.com/sql-js/sql.js)) and zip handling is
[fflate](https://github.com/101arrowz/fflate). Your database never leaves the page.

## Features

- **Input**: drop `newpipe.db`, the NewPipe export `.zip`, or select
  `newpipe.db` + `newpipe.settings` + `preferences.json` together.
  Settings files found in the input are carried through to the export untouched.
  If the input had none, the export ships just the database and NewPipe keeps its
  own settings, since a placeholder would break the import.
- **Overview**: watched videos, total plays, approximate watch time
  (plays × duration), date range; charts for plays per month, hour of day and weekday.
- **History table**: search (title / channel / URL) as a plain substring, so
  `%` and `_` are literal; date-range filter
  (on the *last* watch of each video), six sort modes, pagination.
- **Multi-select actions**: select a page, select everything matching the
  current filters, delete selected or delete all matching. Each action asks for
  confirmation of what will happen.
- **Multi-level undo** for every delete, until the page is reloaded.
- **Export**: a `NewPipeData-modified-<timestamp>.zip` you can import via
  NewPipe → Settings → Content → Import. The input file is never modified;
  all changes happen on an in-memory copy until you export.
- Thumbnails are off by default because loading them fetches images from
  YouTube & co.; a toggle turns them on.

## Delete semantics

Mirrors NewPipe's own history deletion, so the result stays consistent:

- removes all `stream_history` rows and `stream_state` (resume positions)
  for the chosen videos;
- prunes the `streams` row only when nothing else references it; remaining
  history, the feed, playlist entries and playlist thumbnails keep it in place;
- playlists, subscriptions, feed and search history are never touched;
- the Room schema and identity hash are untouched, so NewPipe accepts the database.

## Import replaces, it does not merge

NewPipe's import **replaces its entire database**. Always start from a
fresh export (NewPipe → Settings → Content → Export), clean that up, and
import it right away. Otherwise you roll your history back to the export's date.

## Privacy

No server, no telemetry, no external requests (unless you enable thumbnails).
The only data leaving the page is the `.zip` you explicitly download.

## Development

```sh
src/core.js                  # pure logic — all SQL lives here (browser + node compatible)
src/app.js                   # UI
src/style.css                # dark theme
src/template.html            # page skeleton with inlining markers
build.py                     # inlines src/ + vendor/ (wasm as base64) → index.html
fetch-vendor.sh              # downloads pinned vendor libs, verifies sha256
test/make-fixture.js         # generates a synthetic NewPipe-schema db (no personal data)
test/core.test.js            # 20 data-independent tests against any export db (node)
test/browser-sim.js          # built page: [hidden] vs author CSS, then inline scripts in a VM
.github/workflows/build.yml  # CI: build + test + artifact; tags v* → release
```

Rebuild and test (needs Python 3, curl and Node.js):

```sh
./fetch-vendor.sh                         # once; vendor/ is gitignored
python3 build.py                          # → index.html
node test/make-fixture.js /tmp/fixture.db
node test/core.test.js /tmp/fixture.db    # or a real newpipe.db
node test/browser-sim.js /tmp/fixture.db  # or an export .zip
```

CI runs these steps on every push and pull request with the synthetic fixture,
uploads `index.html` as an artifact, and on `v*` tags attaches it to a GitHub release.

The tests derive all expected values from the database itself, so they run
against any NewPipe export. They cover listing/filtering/sorting, chart
consistency, delete safety (orphan pruning vs. playlist/feed/thumbnail
references), byte-for-byte undo, bulk delete, and the export zip roundtrip,
which preserves the Room identity hash and passes SQLite `integrity_check`.

## License

MIT, see [LICENSE](LICENSE). Bundled libraries (sql.js, fflate) are MIT too.
