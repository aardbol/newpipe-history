/* Headless tests for core.js against a copy of a real NewPipe export.
 * Data-independent: expected values are derived from the db itself.
 * Run: node test/core.test.js /path/to/newpipe.db
 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const initSqlJs = require('../vendor/sql-wasm.js');
const fflate = require('../vendor/fflate.js');
const core = require('../src/core.js');

const DB_PATH = process.argv[2];
if (!DB_PATH) { console.error('usage: node test/core.test.js /path/to/newpipe.db'); process.exit(2); }
let passed = 0;
function ok(name, fn) {
  fn();
  passed++;
  console.log('  ✓ ' + name);
}

function dump(db, table, order) {
  const res = db.exec(`SELECT * FROM ${table} ORDER BY ${order}`);
  return res.length ? JSON.stringify(res[0].values) : '[]';
}
const one = (db, sql) => db.exec(sql)[0].values[0][0];

(async () => {
  const SQL = await initSqlJs({
    wasmBinary: fs.readFileSync(path.join(__dirname, '../vendor/sql-wasm.wasm')),
  });
  const bytes = new Uint8Array(fs.readFileSync(DB_PATH));
  const db = core.openHistory(SQL, bytes);
  console.log('loaded', DB_PATH);

  // independent baseline via plain SQL
  const expected = {
    videos: one(db, 'SELECT COUNT(DISTINCT stream_id) FROM stream_history'),
    plays: one(db, 'SELECT SUM(repeat_count) FROM stream_history'),
  };
  // pick a search term that occurs in recent titles
  const term = (() => {
    const res = db.exec('SELECT s.title FROM stream_history h JOIN streams s ON s.uid=h.stream_id ORDER BY h.access_date DESC LIMIT 50');
    for (const [title] of res[0].values) {
      const w = String(title).split(/\s+/).find(w => /^[A-Za-z]{5,}$/.test(w));
      if (w) return w.toLowerCase();
    }
    return 'the';
  })();
  console.log('baseline:', JSON.stringify(expected), '| search term:', term);

  const s0 = core.stats(db);
  const dumps0 = {
    history: dump(db, 'stream_history', 'stream_id, access_date'),
    state: dump(db, 'stream_state', 'stream_id'),
    streams: dump(db, 'streams', 'uid'),
    playlists: dump(db, 'playlist_stream_join', 'playlist_id, join_index'),
    feed: dump(db, 'feed', 'stream_id, subscription_id'),
  };

  console.log('stats + listing');
  ok('stats match direct SQL counts', () => {
    assert.strictEqual(s0.videos, expected.videos);
    assert.strictEqual(s0.plays, expected.plays);
    assert.ok(s0.watchSeconds > 0);
  });
  ok('default listing: page of 100, full total, sorted by last_seen desc', () => {
    const r = core.listEntries(db, { sort: 'recent' }, 100, 0);
    assert.strictEqual(r.total, expected.videos);
    assert.strictEqual(r.rows.length, Math.min(100, expected.videos));
    for (let i = 1; i < r.rows.length; i++) assert.ok(r.rows[i - 1].last_seen >= r.rows[i].last_seen);
  });
  ok('search filter matches title/uploader/url only', () => {
    const r = core.listEntries(db, { search: term, sort: 'recent' }, 1000, 0);
    assert.ok(r.total > 0 && r.total < expected.videos);
    const re = new RegExp(term, 'i');
    r.rows.forEach(x => assert.ok(re.test(x.title + ' ' + x.uploader + ' ' + x.url)));
  });
  ok('search treats %, _ and \\ as literal characters', () => {
    for (const ch of ['%', '_', '\\']) {
      // independent baseline: rows literally containing the character
      const where = `instr(s.title,'${ch}')>0 OR instr(s.uploader,'${ch}')>0 OR instr(s.url,'${ch}')>0`;
      const lit = one(db, `SELECT COUNT(DISTINCT h.stream_id) FROM stream_history h
        JOIN streams s ON s.uid = h.stream_id WHERE ${where}`);
      assert.ok(lit < expected.videos, 'nothing to distinguish for ' + ch);
      const r = core.listEntries(db, { search: ch, sort: 'recent' }, 1000, 0);
      assert.strictEqual(r.total, lit, 'wildcard leaked for ' + JSON.stringify(ch));
      assert.strictEqual(core.allMatchingIds(db, { search: ch }).length, lit);
      r.rows.forEach(x => {
        assert.ok((x.title + ' ' + x.uploader + ' ' + x.url).includes(ch));
        // a title containing metacharacters must still find itself (and only rows
        // that contain it; other titles may be longer, so no equality)
        const again = core.listEntries(db, { search: x.title, sort: 'recent' }, 1000, 0);
        const needle = String(x.title).toLowerCase();
        assert.ok(again.rows.some(y => y.uid === x.uid), 'row lost when searching its own title');
        again.rows.forEach(y =>
          assert.ok((y.title + ' ' + y.uploader + ' ' + y.url).toLowerCase().includes(needle)));
      });
    }
  });
  ok('date range filter on last watch', () => {
    const to = s0.lastDate;
    const from = to - 180 * 86400 * 1000; // last ~6 months
    const r = core.listEntries(db, { from, to, sort: 'recent' }, 1000, 0);
    assert.ok(r.total > 0 && r.total < expected.videos);
    r.rows.forEach(x => { assert.ok(x.last_seen >= from && x.last_seen <= to); });
  });
  ok('allMatchingIds agrees with list total', () => {
    const f = { search: term };
    assert.strictEqual(core.allMatchingIds(db, f).length, core.listEntries(db, f, 1, 0).total);
  });
  ok('charts monthly buckets equal total plays', () => {
    const c = core.charts(db);
    const sum = a => a.reduce((x, y) => x + y, 0);
    assert.strictEqual(sum(c.monthly.map(m => m.plays)), s0.plays);
    assert.strictEqual(c.hourly, undefined, 'the hour-of-day chart is gone from the page');
    assert.strictEqual(c.weekday, undefined, 'the weekday chart is gone from the page');
  });
  ok('charts buckets plays by year and month', () => {
    const c = core.charts(db);
    const sum = a => a.reduce((x, y) => x + y, 0);
    assert.ok(Array.isArray(c.years), 'charts() returned no years array');
    assert.ok(c.byYear && typeof c.byYear === 'object', 'charts() returned no byYear map');
    assert.ok(c.years.length > 0, 'no year has any plays');
    assert.deepStrictEqual(c.years, [...c.years].sort((x, y) => x - y));
    c.years.forEach(y => assert.strictEqual(c.byYear[y].length, 12));
    assert.strictEqual(c.years.reduce((t, y) => t + sum(c.byYear[y]), 0), s0.plays);
    // bucket 0 is January, so a 'YYYY-MM' key has to land at MM-1
    c.monthly.forEach(m => {
      const parts = m.key.split('-').map(Number);
      assert.strictEqual(c.byYear[parts[0]][parts[1] - 1], m.plays);
    });
  });
  ok('rejects non-newpipe sqlite', () => {
    const other = new SQL.Database();
    other.run('CREATE TABLE foo(x)');
    assert.throws(() => core.openHistory(SQL, other.export()), /NewPipe/);
    other.close();
  });
  ok('rejects non-sqlite bytes', () => {
    assert.throws(() => core.openHistory(SQL, new Uint8Array([1, 2, 3])), /SQLite/);
  });

  console.log('deletion safety');
  // pick one plain orphan, one playlist-referenced, one feed-referenced, one thumbnail-referenced
  const orphanId = one(db, `SELECT h.stream_id FROM stream_history h
    WHERE h.stream_id NOT IN (SELECT stream_id FROM playlist_stream_join)
      AND h.stream_id NOT IN (SELECT stream_id FROM feed)
      AND h.stream_id NOT IN (SELECT thumbnail_stream_id FROM playlists) LIMIT 1`);
  const playlistId = one(db, `SELECT h.stream_id FROM stream_history h
    JOIN playlist_stream_join p ON p.stream_id = h.stream_id LIMIT 1`);
  const feedId = one(db, `SELECT h.stream_id FROM stream_history h
    JOIN feed f ON f.stream_id = h.stream_id LIMIT 1`);
  const thumbId = one(db, `SELECT h.stream_id FROM stream_history h
    JOIN playlists p ON p.thumbnail_stream_id = h.stream_id LIMIT 1`);
  const ids = [orphanId, playlistId, feedId, thumbId];
  const has = (table, id) =>
    one(db, `SELECT COUNT(*) FROM ${table} WHERE ${table === 'streams' ? 'uid' : 'stream_id'} = ${id}`);

  let journal;
  ok('delete removes history + state for all four', () => {
    journal = core.deleteStreams(db, ids);
    ids.forEach(id => {
      assert.strictEqual(has('stream_history', id), 0);
      assert.strictEqual(has('stream_state', id), 0);
    });
  });
  ok('orphan stream row pruned', () => assert.strictEqual(has('streams', orphanId), 0));
  ok('playlist/feed/thumbnail-referenced streams kept', () => {
    assert.strictEqual(has('streams', playlistId), 1);
    assert.strictEqual(has('streams', feedId), 1);
    assert.strictEqual(has('streams', thumbId), 1);
  });
  ok('playlists, feed, subscriptions untouched', () => {
    assert.strictEqual(dump(db, 'playlist_stream_join', 'playlist_id, join_index'), dumps0.playlists);
    assert.strictEqual(dump(db, 'feed', 'stream_id, subscription_id'), dumps0.feed);
  });
  ok('stats reflect deletion', () => {
    assert.strictEqual(core.stats(db).videos, expected.videos - 4);
  });
  ok('undo restores every table byte-for-byte', () => {
    core.undoDelete(db, journal);
    assert.strictEqual(dump(db, 'stream_history', 'stream_id, access_date'), dumps0.history);
    assert.strictEqual(dump(db, 'stream_state', 'stream_id'), dumps0.state);
    assert.strictEqual(dump(db, 'streams', 'uid'), dumps0.streams);
    assert.strictEqual(core.stats(db).plays, s0.plays);
  });

  console.log('bulk delete + export roundtrip');
  const f = { search: term };
  const matchIds = core.allMatchingIds(db, f);
  const j2 = core.deleteStreams(db, matchIds);
  const afterVideos = core.stats(db).videos;
  ok('bulk delete removes all matching', () => {
    assert.strictEqual(afterVideos, expected.videos - matchIds.length);
    assert.strictEqual(core.listEntries(db, f, 1, 0).total, 0);
  });

  let exported;
  ok('exportDb produces valid sqlite with post-delete state', () => {
    exported = core.exportDb(db);
    const re = new SQL.Database(exported);
    assert.strictEqual(one(re, 'PRAGMA integrity_check'), 'ok');
    assert.strictEqual(one(re, 'SELECT COUNT(DISTINCT stream_id) FROM stream_history'), afterVideos);
    // Room identity hash must survive untouched
    assert.strictEqual(
      one(re, 'SELECT identity_hash FROM room_master_table'),
      one(db, 'SELECT identity_hash FROM room_master_table'));
    re.close();
  });
  ok('zip roundtrip like the UI does it (carried settings)', () => {
    const dir = path.dirname(DB_PATH);
    const entries = { 'newpipe.db': exported };
    for (const name of ['newpipe.settings', 'preferences.json']) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) entries[name] = new Uint8Array(fs.readFileSync(p));
    }
    const zipped = fflate.zipSync(entries, { level: 6 });
    const back = fflate.unzipSync(zipped);
    assert.deepStrictEqual(Object.keys(back).sort(), Object.keys(entries).sort());
    const re = new SQL.Database(back['newpipe.db']);
    assert.strictEqual(one(re, 'SELECT COUNT(DISTINCT stream_id) FROM stream_history'), afterVideos);
    re.close();
    fs.writeFileSync('/tmp/newpipe-test-export.zip', zipped);
  });
  ok('undo bulk delete restores original state', () => {
    core.undoDelete(db, j2);
    assert.strictEqual(dump(db, 'stream_history', 'stream_id, access_date'), dumps0.history);
    assert.strictEqual(dump(db, 'streams', 'uid'), dumps0.streams);
  });
  ok('delete-all (every id) then undo', () => {
    const all = core.allMatchingIds(db, {});
    assert.strictEqual(all.length, expected.videos);
    const j = core.deleteStreams(db, all);
    assert.strictEqual(core.stats(db).videos, 0);
    // feed/playlist streams must survive even a full history wipe
    assert.ok(one(db, 'SELECT COUNT(*) FROM streams') > 0);
    core.undoDelete(db, j);
    assert.strictEqual(dump(db, 'stream_history', 'stream_id, access_date'), dumps0.history);
    assert.strictEqual(dump(db, 'streams', 'uid'), dumps0.streams);
  });

  db.close();
  console.log(`\nALL ${passed} TESTS PASSED`);
})().catch(e => { console.error('FAILED:', e); process.exit(1); });