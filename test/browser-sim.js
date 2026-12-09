/* Browser-simulation smoke test: executes the built index.html's inline
 * scripts in a VM with browser-like globals (no module/exports/define),
 * then loads the real db through the same code path app.js uses.
 * Run: node test/browser-sim.js /path/to/newpipe.db
 */
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const DB_PATH = process.argv[2];
if (!DB_PATH) { console.error('usage: node test/browser-sim.js /path/to/newpipe.db-or-export.zip'); process.exit(2); }
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
if (scripts.length !== 5) throw new Error('expected 5 inline scripts, got ' + scripts.length);

const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [, ''])[1].replace(/\/\*[\s\S]*?\*\//g, ' ');
const hiddenIds = new Set([
  ...[...html.matchAll(/id="([\w-]+)"[^>]*\bhidden\b/g)].map(m => m[1]),
  ...[...html.matchAll(/\$\(['"]([\w-]+)['"]\)\.hidden\s*=/g)].map(m => m[1]),
]);
const overridden = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sel, body]) => /(^|[;{\s])display\s*:/.test(body))
  .flatMap(([, sel]) => [...hiddenIds].filter(id => new RegExp('#' + id + '(?![\\w-])').test(sel)))
  .filter((id, i, all) => all.indexOf(id) === i);
const guarded = /\[\s*hidden\s*\]\s*\{[^}]*display\s*:\s*none\s*!important/i.test(css);
if (overridden.length && !guarded) {
  throw new Error('[hidden] is overridden by author display rules for: ' + overridden.join(', ') +
    '. Add [hidden] { display: none !important; } to src/style.css');
}
console.log(`visibility check: ${hiddenIds.size} ids toggled by [hidden], ` +
  `${overridden.length} with an author display rule, guard ${guarded ? 'present' : 'not needed'}`);

const ctx = vm.createContext({
  console, TextDecoder, TextEncoder, setTimeout, clearTimeout,
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  INPUT_BYTES: new Uint8Array(fs.readFileSync(DB_PATH)),
  INPUT_IS_ZIP: /\.zip$/i.test(DB_PATH),
});
ctx.window = ctx;
ctx.globalThis = ctx;

for (const s of scripts.slice(0, 4)) vm.runInContext(s, ctx); // sql.js, fflate, WASM_BASE64, core
// NOTE: no `process` in the VM — sql.js detects Node via it, browsers have none.

vm.runInContext(`
(async () => {
  if (typeof initSqlJs !== 'function') throw new Error('initSqlJs not global');
  if (typeof fflate === 'undefined') throw new Error('fflate not global');
  const bin = atob(WASM_BASE64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const SQL = await initSqlJs({ wasmBinary: bytes });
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
