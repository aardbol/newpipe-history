/* Browser-simulation smoke test: executes the staged site's own script files in
 * a VM with browser-like globals (no module/exports/define), then loads a real
 * database through the same code path app.js uses.
 * Run: node test/browser-sim.js /path/to/newpipe.db [siteDir]
 */
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const DB_PATH = process.argv[2];
if (!DB_PATH) { console.error('usage: node test/browser-sim.js /path/to/newpipe.db-or-export.zip'); process.exit(2); }
// The static [hidden] visibility check lives in test/site.test.js now: it inspects
// the staged files, not a running page, so it has no business being here.
const SITE = path.resolve(process.argv[3] || path.join(__dirname, '..', 'site'));
const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
if (srcs.length !== 4) throw new Error('expected 4 script tags in ' + SITE + ', got ' + srcs.length);

const ctx = vm.createContext({
  console, TextDecoder, TextEncoder, setTimeout, clearTimeout,
  INPUT_BYTES: new Uint8Array(fs.readFileSync(DB_PATH)),
  INPUT_IS_ZIP: /\.zip$/i.test(DB_PATH),
  // The harness hands over raw bytes because a Node VM has no fetch; a browser
  // streams the same file through the locateFile hook in app.js.
  WASM_BYTES: new Uint8Array(fs.readFileSync(path.join(SITE, 'vendor/sql-wasm.wasm'))),
});
ctx.window = ctx;
ctx.globalThis = ctx;

// Everything but app.js, which touches document and location at load and has no
// DOM here. Selecting by name rather than by position keeps this honest if a
// script is ever reordered.
const runnable = srcs.filter(s => s !== 'src/app.js');
if (runnable.length !== 3) throw new Error('expected 3 runnable scripts besides app.js, got ' + runnable.join(', '));
for (const s of runnable) vm.runInContext(fs.readFileSync(path.join(SITE, s), 'utf8'), ctx); // sql.js, fflate, core
// NOTE: no `process` in the VM — sql.js detects Node via it, browsers have none.

vm.runInContext(`
(async () => {
  if (typeof initSqlJs !== 'function') throw new Error('initSqlJs not global');
  if (typeof fflate === 'undefined') throw new Error('fflate not global');
  const SQL = await initSqlJs({ wasmBinary: WASM_BYTES });
  // mirror app.js handleFiles(): zip input → unzipSync + findEntry + carried settings
  let dbBytes = INPUT_BYTES, carried = {};
  if (INPUT_IS_ZIP) {
    const entries = fflate.unzipSync(INPUT_BYTES);
    const findEntry = suffix => Object.keys(entries).find(k => k === suffix || k.endsWith('/' + suffix));
    const dbKey = findEntry('newpipe.db');
    if (!dbKey) throw new Error('no newpipe.db in zip');
    dbBytes = entries[dbKey];
    for (const name of ['newpipe.settings', 'preferences.json']) {
      const k = findEntry(name);
      if (k) carried[name] = entries[k];
    }
    console.log('zip input: carried', Object.keys(carried).join(', ') || '(none)');
  }
  const db = NPCore.openHistory(SQL, dbBytes);
  const s = NPCore.stats(db);
  console.log('browser-sim smoke: videos=' + s.videos + ' plays=' + s.plays);
  const r = NPCore.listEntries(db, { sort: 'plays' }, 3, 0);
  r.rows.forEach(x => console.log('  top:', x.plays, String(x.title).slice(0, 60)));
  const out = { 'newpipe.db': NPCore.exportDb(db), ...carried };
  const z = fflate.zipSync(out, { level: 6 });
  const back = fflate.unzipSync(z);
  if (Object.keys(back).sort().join(',') !== Object.keys(out).sort().join(',')) throw new Error('zip entries lost');
  console.log('zip ok, entries:', Object.keys(back).join(','));
  console.log('BROWSER-SIM PASSED');
  __done = true;
})().catch(e => { console.error('FAILED', e); __done = true; __failed = true; });
`, ctx);

const t0 = Date.now();
(function poll() {
  if (ctx.__done) process.exit(ctx.__failed ? 1 : 0);
  if (Date.now() - t0 > 60000) { console.error('TIMEOUT'); process.exit(1); }
  setTimeout(poll, 100);
})();
