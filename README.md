# NewPipe History Explorer

Explore, filter and clean up the watch history in a [NewPipe](https://newpipe.net/)
export without leaving your browser, then write it back as a `.zip` NewPipe can import.

The app runs at **https://aardbol.github.io/newpipe-history/**. Everything happens in your browser:
the page loads its own scripts and the SQLite engine from the same origin and makes no other request,
so your database never leaves the page. SQLite runs as embedded WASM
([sql.js](https://github.com/sql-js/sql.js)) and zip handling is [fflate](https://github.com/101arrowz/fflate).

From a checkout, build with `python3 build.py` and serve the result with
`python3 -m http.server -d site`; see [Development](#development).

## Features

- **Input**: drop `newpipe.db`, the NewPipe export `.zip`, or select
  `newpipe.db` + `newpipe.settings` + `preferences.json` together.
  Any settings files in the input go into the export untouched.
  If the input had none, the export ships just the database and NewPipe keeps its
  own settings, since a placeholder would break the import.
- **Overview**: watched videos, total plays, approximate watch time
  (plays × duration), date range; a chart of plays per month in a year you pick.
- **History table**: search (title / channel / URL) as a plain substring, so
  `%` and `_` are literal; date-range filter
  (on the *last* watch of each video), six sort modes, and pagination with
  first, previous, next and last.
- **Chart drill-down**: clicking a bar in *Plays per month* fills that month into the
  date-range filter, and clicking it again clears it. The bar counts plays in the month
  while the filter looks at the last watch, so a video rewatched in a later month shows
  up there instead. Changing the year in the chart drops a month that no longer fits.
- **Multi-select actions**: select a page, select everything matching the
  current filters, delete selected or delete all matching. Each of those asks for
  confirmation first, with the number of videos it will delete.
- **Per-row delete**: every row also has a button that removes that one video on a
  single click, since Undo is right there in the toast.
- **Multi-level undo** for every delete, until the page is reloaded.
- **Export**: a `NewPipeData-modified-<timestamp>.zip` you can import via
  NewPipe → Settings → Backup and restore → Import database. The input file is never modified;
  all changes happen on an in-memory copy until you export.
- Thumbnails are off by default because loading them fetches images from
  YouTube & co. A toggle turns them on.

## Delete semantics

This mirrors NewPipe's own history deletion:

- removes all `stream_history` rows and `stream_state` (resume positions)
  for the chosen videos;
- prunes the `streams` row only when nothing else references it; remaining
  history, the feed, playlist entries and playlist thumbnails keep it in place;
- playlists, subscriptions, feed and search history are never touched;
- the Room schema and identity hash are untouched, so NewPipe accepts the database.

## Import replaces, it does not merge

NewPipe's import **replaces its entire database**. Always start from a
fresh export (NewPipe → Settings → Backup and restore → Export database), clean that up, and
import it right away. Otherwise you roll your history back to the export's date.

## Privacy

No server, no telemetry. The only requests the page makes are for its own files
on the same origin; thumbnails are the one opt-in external fetch. The only data
leaving the page is the `.zip` you explicitly download.

## Development

```sh
index.html                   # the page: markup + relative <link>/<script src> refs
src/core.js                  # pure logic — all SQL lives here (browser + node compatible)
src/app.js                   # UI
src/style.css                # dark theme
build.py                     # stages index.html + src/ + vendor/ into site/
Makefile                     # every command below as a target; CI runs make ci
fetch-vendor.sh              # downloads pinned vendor libs, verifies sha256
test/make-fixture.js         # generates a synthetic NewPipe-schema db (no personal data)
test/core.test.js            # 21 data-independent tests against any export db (node)
test/site.test.js            # static checks on the staged site
test/browser-sim.js          # runs every staged script except app.js in a VM against a db (node)
.github/workflows/build.yml  # CI: make ci on push/PR; push to main deploys site/
```

Shortest path to a local copy:

```sh
make serve          # stages site/ and serves it; PORT= overrides the port
make serve-subpath  # same page under /newpipe-history/, the base Pages uses
```

`make help` lists the rest: `make ci` replays the build job, and `make test DB=…`
runs the suites against a `newpipe.db` or a NewPipe export `.zip`. If you would
rather run them yourself (needs Python 3, curl and Node.js):

```sh
./fetch-vendor.sh                         # once; vendor/ is gitignored
python3 build.py                          # → site/
python3 -m http.server 8000 -d site       # then open http://127.0.0.1:8000/
node test/make-fixture.js /tmp/fixture.db
node test/core.test.js /tmp/fixture.db    # or a real newpipe.db
node test/site.test.js
node test/browser-sim.js /tmp/fixture.db  # or an export .zip
```

CI runs `make ci` on every push and pull request, against the synthetic fixture,
and a push to `main` deploys `site/` to GitHub Pages; no release artifact is
published.

The tests derive all expected values from the database itself, so they run
against any NewPipe export. They cover listing/filtering/sorting, chart
consistency, delete safety (orphan pruning vs. playlist/feed/thumbnail
references), byte-for-byte undo, bulk delete, and the export zip roundtrip,
which preserves the Room identity hash and passes SQLite `integrity_check`.

## License

MIT, see [LICENSE](LICENSE). Bundled libraries (sql.js, fflate) are MIT too.
