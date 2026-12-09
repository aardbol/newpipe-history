/* Creates a synthetic NewPipe-schema database for tests/CI.
 * No personal data: everything is generated deterministically.
 * Run: node test/make-fixture.js /path/to/fixture.db
 */
'use strict';
const fs = require('fs');
const path = require('path');
const initSqlJs = require('../vendor/sql-wasm.js');

const OUT = process.argv[2];
if (!OUT) { console.error('usage: node test/make-fixture.js /path/to/fixture.db'); process.exit(2); }

// deterministic LCG so fixtures are reproducible
let seed = 42;
const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;

const SCHEMA = `
CREATE TABLE android_metadata (locale TEXT);
CREATE TABLE \`feed\` (\`stream_id\` INTEGER NOT NULL, \`subscription_id\` INTEGER NOT NULL, PRIMARY KEY(\`stream_id\`, \`subscription_id\`), FOREIGN KEY(\`stream_id\`) REFERENCES \`streams\`(\`uid\`) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, FOREIGN KEY(\`subscription_id\`) REFERENCES \`subscriptions\`(\`uid\`) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE \`feed_group\` (\`uid\` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, \`name\` TEXT NOT NULL, \`icon_id\` INTEGER NOT NULL, \`sort_order\` INTEGER NOT NULL);
CREATE TABLE \`feed_group_subscription_join\` (\`group_id\` INTEGER NOT NULL, \`subscription_id\` INTEGER NOT NULL, PRIMARY KEY(\`group_id\`, \`subscription_id\`));
CREATE TABLE \`feed_last_updated\` (\`subscription_id\` INTEGER NOT NULL, \`last_updated\` INTEGER, PRIMARY KEY(\`subscription_id\`));
CREATE TABLE \`playlist_stream_join\` (\`playlist_id\` INTEGER NOT NULL, \`stream_id\` INTEGER NOT NULL, \`join_index\` INTEGER NOT NULL, PRIMARY KEY(\`playlist_id\`, \`join_index\`), FOREIGN KEY(\`playlist_id\`) REFERENCES \`playlists\`(\`uid\`) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, FOREIGN KEY(\`stream_id\`) REFERENCES \`streams\`(\`uid\`) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE "playlists" (\`uid\` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, \`name\` TEXT, \`is_thumbnail_permanent\` INTEGER NOT NULL, \`thumbnail_stream_id\` INTEGER NOT NULL, \`display_index\` INTEGER NOT NULL);
CREATE TABLE "remote_playlists" (\`uid\` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, \`service_id\` INTEGER NOT NULL, \`name\` TEXT, \`url\` TEXT, \`thumbnail_url\` TEXT, \`uploader\` TEXT, \`display_index\` INTEGER NOT NULL, \`stream_count\` INTEGER);
CREATE TABLE room_master_table (id INTEGER PRIMARY KEY, identity_hash TEXT);
CREATE TABLE \`search_history\` (\`id\` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, \`creation_date\` INTEGER, \`service_id\` INTEGER NOT NULL, \`search\` TEXT);
CREATE TABLE \`stream_history\` (\`stream_id\` INTEGER NOT NULL, \`access_date\` INTEGER NOT NULL, \`repeat_count\` INTEGER NOT NULL, PRIMARY KEY(\`stream_id\`, \`access_date\`), FOREIGN KEY(\`stream_id\`) REFERENCES \`streams\`(\`uid\`) ON UPDATE CASCADE ON DELETE CASCADE);
CREATE TABLE \`stream_state\` (\`stream_id\` INTEGER NOT NULL, \`progress_time\` INTEGER NOT NULL, PRIMARY KEY(\`stream_id\`), FOREIGN KEY(\`stream_id\`) REFERENCES \`streams\`(\`uid\`) ON UPDATE CASCADE ON DELETE CASCADE);
CREATE TABLE \`streams\` (\`uid\` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, \`service_id\` INTEGER NOT NULL, \`url\` TEXT NOT NULL, \`title\` TEXT NOT NULL, \`stream_type\` TEXT NOT NULL, \`duration\` INTEGER NOT NULL, \`uploader\` TEXT NOT NULL, \`thumbnail_url\` TEXT, \`view_count\` INTEGER, \`textual_upload_date\` TEXT, \`upload_date\` INTEGER, \`is_upload_date_approximation\` INTEGER, uploader_url TEXT);
CREATE TABLE \`subscriptions\` (\`uid\` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, \`service_id\` INTEGER NOT NULL, \`url\` TEXT, \`name\` TEXT, \`avatar_url\` TEXT, \`subscriber_count\` INTEGER, \`description\` TEXT, \`notification_mode\` INTEGER NOT NULL DEFAULT 0);
INSERT INTO room_master_table (id, identity_hash) VALUES (42, 'fixture0000000000000000000000000000');
INSERT INTO android_metadata VALUES ('en_US');
`;

const ADJ = ['Amber', 'Crimson', 'Silent', 'Golden', 'Velvet', 'Static', 'Hollow'];
const NOUN = ['Harbor', 'Signal', 'Meridian', 'Cascade', 'Lantern', 'Orbit', 'Canyon', 'Ember', 'Fjord', 'Beacon', 'Circuit'];
const N = 250;
const DAY = 86400000;
const START = Date.UTC(2024, 0, 1);
const END = Date.UTC(2026, 11, 1);

(async () => {
  const SQL = await initSqlJs({
    wasmBinary: fs.readFileSync(path.join(__dirname, '../vendor/sql-wasm.wasm')),
  });
  const db = new SQL.Database();
  db.run(SCHEMA);

  const insStream = db.prepare('INSERT INTO streams (uid, service_id, url, title, stream_type, duration, uploader, thumbnail_url) VALUES (?,?,?,?,?,?,?,?)');
  const insHist = db.prepare('INSERT INTO stream_history (stream_id, access_date, repeat_count) VALUES (?,?,?)');
  const insState = db.prepare('INSERT INTO stream_state (stream_id, progress_time) VALUES (?,?)');

  for (let i = 1; i <= N + 10; i++) {
    let title = ADJ[i % ADJ.length] + ' ' + NOUN[i % NOUN.length] + ' Session ' + i;
    // a few titles holding LIKE metacharacters, so tests can prove they match literally
    if (i === 60) title = 'Amber%Harbor Session 60';
    if (i === 90) title = 'Golden\\Signal Session 90';
    if (i === 137) title = 'Silent_Canyon Session 137';
    insStream.run([i, 0, 'https://www.youtube.com/watch?v=fixture' + String(i).padStart(4, '0'),
      title, 'VIDEO_STREAM', 60 + rnd(3600), NOUN[i % NOUN.length] + ' Channel',
      'https://i.ytimg.com/vi/fixture' + i + '/default.jpg']);
    if (i <= N) {
      // spread watches over ~3 years; a few streams watched twice
      const t = START + Math.floor((END - START) * i / N) + rnd(DAY);
      insHist.run([i, t, i % 37 === 0 ? 0 : 1 + rnd(20)]);
      if (i % 23 === 0) insHist.run([i, Math.min(END, t + 400 * DAY), 1 + rnd(5)]);
      if (i % 5 !== 0) insState.run([i, rnd(300000)]);
    }
    // streams N+1..N+10 have no history (feed/playlist-only)
  }
  insStream.free(); insHist.free(); insState.free();

  db.run(`
    INSERT INTO subscriptions (uid, service_id, url, name, notification_mode)
      VALUES (1, 0, 'https://www.youtube.com/channel/fixture', 'Fixture Channel', 0);
    INSERT INTO feed (stream_id, subscription_id) VALUES (3, 1), (251, 1), (252, 1);
    INSERT INTO playlists (uid, name, is_thumbnail_permanent, thumbnail_stream_id, display_index)
      VALUES (1, 'Fixture Playlist', 0, 4, 0);
    INSERT INTO playlist_stream_join (playlist_id, stream_id, join_index)
      VALUES (1, 2, 0), (1, 253, 1), (1, 254, 2);
    INSERT INTO search_history (creation_date, service_id, search) VALUES (${END}, 0, 'fixture search');
  `);

  fs.writeFileSync(OUT, Buffer.from(db.export()));
  const videos = db.exec('SELECT COUNT(DISTINCT stream_id) FROM stream_history')[0].values[0][0];
  const plays = db.exec('SELECT SUM(repeat_count) FROM stream_history')[0].values[0][0];
  console.log(`fixture written: ${OUT} (${videos} videos, ${plays} plays)`);
  db.close();
})().catch(e => { console.error(e); process.exit(1); });