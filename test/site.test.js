/* Static checks on the staged site/ directory: what the deployed bundle has to
 * look like for GitHub Pages to serve it under a subpath. No browser and no
 * database involved. build.py decides what gets staged; this checks whether
 * what got staged is correct.
 * Run: node test/site.test.js [siteDir]
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', 'site'));
let passed = 0;

function ok(name, fn) {
  const detail = fn();
  passed++;
  console.log('  ✓ ' + name + (detail ? '  (' + detail + ')' : ''));
}
function fail(reason) { throw new Error('FAIL: ' + reason); }
const read = rel => fs.readFileSync(path.join(SITE, rel), 'utf8');
const exists = rel => fs.existsSync(path.join(SITE, rel));
function walk(dir, acc) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.posix.join(path.relative(SITE, dir), ent.name).replace(/^\.\//, '');
    if (ent.isDirectory()) walk(path.join(SITE, rel), acc); else acc.push(rel);
  }
  return acc;
}
/* These are asset references, so anchors are out of scope: a root-absolute <a href> is only a broken link,
 * while a root-absolute <link href> or <script src> takes the page down under a subpath.
 * That is the failure this suite exists to prevent. */
function assetRefs(html) {
  return [...html.matchAll(/<(?:link|script|img)\b[^>]*?>/gi)]
    .flatMap(m => [...m[0].matchAll(/(?:href|src)="([^"]+)"/g)].map(x => x[1]));
}
const hiddenGuard = css => /\[\s*hidden\s*\]\s*\{[^}]*display\s*:\s*none\s*!important/i.test(css);

try {
  ok('the staged site exists', () => {
    if (!fs.existsSync(SITE)) fail(SITE + ' does not exist — run python3 build.py');
    if (!fs.statSync(SITE).isDirectory()) fail(SITE + ' is not a directory');
    if (!exists('index.html')) fail('index.html is missing from ' + SITE);
    return path.relative(process.cwd(), SITE) || '.';
  });

  /* These two come before the page-shape check on purpose: a malformed path is
   * the more specific diagnosis, and letting the ordering assertion swallow it
   * leaves both checks unreachable. */
  ok('every asset reference is relative', () => {
    const refs = assetRefs(read('index.html'));
    if (!refs.length) fail('no asset references found at all');
    for (const r of refs) {
      if (r.startsWith('/')) fail('root-absolute reference "' + r + '" breaks under a subpath base');
      if (/^[a-z]+:/i.test(r)) fail('external reference "' + r + '" — the page must load only from its own origin');
      if (r.includes('..')) fail('parent-relative reference "' + r + '"');
    }
    return refs.length + ' references';
  });

  ok('every asset reference resolves inside the staged tree', () => {
    const missing = assetRefs(read('index.html')).filter(r => !exists(r));
    if (missing.length) fail('referenced but not staged: ' + missing.join(', '));
    return 'all present';
  });

  ok('index.html is a page, not a template with markers', () => {
    const html = read('index.html');
    const markers = [...html.matchAll(/\/\*__[A-Z_]+__\*\/|"__WASM_B64__"/g)].map(m => m[0]);
    if (markers.length) fail('unreplaced inlining markers left in the page: ' + markers.join(', '));
    const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
    if (srcs.length !== 4) fail('expected 4 <script src> tags, got ' + srcs.length);
    const want = ['vendor/sql-wasm.js', 'vendor/fflate.js', 'src/core.js', 'src/app.js'];
    if (srcs.join(' ') !== want.join(' ')) {
      fail('scripts must load in the order ' + want.join(', ') + ' — got ' + srcs.join(', '));
    }
    if (!/<link rel="stylesheet" href="src\/style.css">/.test(html)) {
      fail('the stylesheet is not linked from src/style.css');
    }
    return '4 scripts, 1 stylesheet';
  });

  ok('the SQLite engine binary is staged', () => {
    if (!exists('vendor/sql-wasm.wasm')) fail('vendor/sql-wasm.wasm is not staged');
    if (!read('vendor/sql-wasm.js').includes('sql-wasm.wasm')) fail('the glue never names sql-wasm.wasm');
    return fs.statSync(path.join(SITE, 'vendor/sql-wasm.wasm')).size + ' bytes';
  });

  ok('the wasm URL is decided in app.js, and points at vendor/', () => {
    // The quote is part of the match on purpose: '/vendor/' also contains the
    // substring "vendor/", but a root-absolute path 404s under /newpipe-history/.
    if (!/locateFile[\s\S]{0,120}['"](?:\.\/)?vendor\//.test(read('src/app.js'))) {
      fail('src/app.js has no locateFile returning a vendor/ path — nothing else in the page references the .wasm');
    }
    return 'locateFile -> vendor/';
  });

  const files = walk(SITE, []);

  ok('no base64-embedded engine survives anywhere', () => {
    const hits = files.filter(f => fs.readFileSync(path.join(SITE, f)).includes('WASM_BASE64'));
    if (hits.length) fail('WASM_BASE64 still present in ' + hits.join(', '));
    return files.length + ' files scanned';
  });

  ok('the [hidden] rule still beats author display rules', () => {
    if (!hiddenGuard(read('src/style.css'))) {
      fail('src/style.css lost [hidden] { display: none !important; } — the loading overlay can never hide');
    }
    return 'guard present';
  });

  /* A missing element throws on the first addEventListener in init(), and the page
   * never leaves the drop zone. Nothing else in the suite would notice. */
  ok('every element app.js looks up exists in the page', () => {
    const present = new Set([...read('index.html').matchAll(/id="([\w-]+)"/g)].map(m => m[1]));
    const used = new Set([...read('src/app.js').matchAll(/\$\(['"]([\w-]+)['"]\)/g)].map(m => m[1]));
    const missing = [...used].filter(id => !present.has(id));
    if (missing.length) fail('app.js looks up #' + missing.join(', #') + ' but index.html defines no such element');
    return used.size + ' ids resolved';
  });

  ok('no element toggled by [hidden] is unguarded', () => {
    // #loading carries an author `display: flex`, so the [hidden] rule is what keeps it off the screen.
    const hiddenIds = new Set([
      ...[...read('index.html').matchAll(/id="([\w-]+)"[^>]*\bhidden\b/g)].map(m => m[1]),
      ...[...read('src/app.js').matchAll(/\$\(['"]([\w-]+)['"]\)\.hidden\s*=/g)].map(m => m[1]),
    ]);
    if (!hiddenIds.size) fail('nothing is toggled through the hidden attribute — did the markup change?');
    const css = read('src/style.css').replace(/\/\*[\s\S]*?\*\//g, ' ');
    const overridden = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, sel, body]) => /(^|[;{\s])display\s*:/.test(body))
      .flatMap(([, sel]) => [...hiddenIds].filter(id => new RegExp('#' + id + '(?![\\w-])').test(sel)))
      .filter((id, i, all) => all.indexOf(id) === i);
    if (overridden.length && !hiddenGuard(css)) {
      fail('[hidden] is overridden by author display rules for: ' + overridden.join(', ') +
        '. Add [hidden] { display: none !important; } to src/style.css');
    }
    return hiddenIds.size + ' ids toggled, ' + overridden.length + ' with an author display rule';
  });

  ok('opening the page from file:// says so instead of hanging', () => {
    if (!read('src/app.js').includes("location.protocol === 'file:'")) {
      fail('src/app.js has no file:// guard; without it a double-clicked page spins on "Parsing database…" forever');
    }
    return 'guard present';
  });

  ok('no watch history was staged into the deploy', () => {
    const banned = files.filter(f => /\.(db|sqlite|zip)$/i.test(f) ||
      ['newpipe.settings', 'preferences.json'].includes(path.basename(f)));
    if (banned.length) fail('personal data would be published: ' + banned.join(', '));
    return 'clean';
  });

  /* A class the code adds but the stylesheet never mentions renders as nothing. The
   * interaction still works, so no other check notices a state change going invisible. */
  ok('every class the page uses is styled', () => {
    const css = read('src/style.css');
    const used = new Set();
    for (const rel of ['src/app.js', 'index.html']) {
      const text = read(rel);
      const pats = rel.endsWith('.js')
        ? [/className\s*=\s*'([^']*)'/g, /classList\.(?:add|remove|toggle|contains)\('([^']*)'/g]
        : [/class="([^"]*)"/g];
      for (const p of pats) {
        for (const m of text.matchAll(p)) m[1].split(/\s+/).forEach(c => { if (c) used.add(c); });
      }
    }
    const missing = [...used].filter(c => !new RegExp('\\.' + c + '(?![\\w-])').test(css));
    if (missing.length) fail('no rule for .' + missing.join(', .') + ' in src/style.css');
    return used.size + ' classes styled';
  });
  console.log(`\nSITE-TEST PASSED (${passed} checks, ${walk(SITE, []).length} staged files)`);
} catch (e) {
  console.error(e instanceof Error && e.message.startsWith('FAIL:') ? e.message : e);
  process.exit(1);
}
