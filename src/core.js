/* NewPipe History Explorer: core logic (browser + node compatible).
 * All functions operate on an opened sql.js Database. Nothing here touches the DOM or the network.
 */
(function (global) {
  'use strict';

  var SORTS = {
    recent:   'last_seen DESC',
    oldest:   'last_seen ASC',
    plays:    'plays DESC, last_seen DESC',
    duration: 'duration DESC',
    title:    'title COLLATE NOCASE ASC',
    first:    'first_seen ASC'
  };

  function tableExists(db, name) {
    var r = db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [name]);
    return r.length > 0 && r[0].values.length > 0;
  }

  function tableColumns(db, table) {
    var res = db.exec('PRAGMA table_info(' + table + ')');
    if (!res.length) return [];
    return res[0].values.map(function (row) { return row[1]; });
  }

  /* Validate + open. Throws on anything that is not a NewPipe database. */
  function openHistory(SQL, bytes) {
    var header = new TextDecoder().decode(bytes.slice(0, 16));
    if (header.indexOf('SQLite format 3') !== 0) {
      throw new Error('Not a SQLite database file.');
    }
    var db = new SQL.Database(bytes);
    if (!tableExists(db, 'stream_history') || !tableExists(db, 'streams')) {
      db.close();
      throw new Error('This SQLite file has no NewPipe history tables (stream_history / streams).');
    }
    return db;
  }

  /* Plain substring search: % and _ are LIKE operators, so they get escaped
   * along with the escape character itself. Otherwise typing '%' would match
   * every row. SQLite's LIKE is already case-insensitive for ASCII. */
  function likePattern(term) {
    return '%' + term.replace(/[\\%_]/g, function (ch) { return '\\' + ch; }) + '%';
  }

  /* Build WHERE/HAVING + params from filters.
   * Date range filters on the LAST watch of each video. */
  function filterClause(f) {
    var where = [];
    var having = [];
    var params = {};
    if (f.search && f.search.trim()) {
      where.push("(s.title LIKE $q ESCAPE '\\' OR s.uploader LIKE $q ESCAPE '\\'" +
        " OR s.url LIKE $q ESCAPE '\\')");
      params.$q = likePattern(f.search.trim());
    }
    if (f.from) having.push('MAX(h.access_date) >= $from');
    if (f.to) having.push('MAX(h.access_date) <= $to');
    if (f.from) params.$from = f.from;
    if (f.to) params.$to = f.to;
    return {
      where: where.length ? 'WHERE ' + where.join(' AND ') : '',
      having: having.length ? 'HAVING ' + having.join(' AND ') : '',
      params: params
    };
  }

  var AGG_SELECT =
    'SELECT s.uid AS uid, s.title AS title, s.uploader AS uploader, s.url AS url, ' +
    's.thumbnail_url AS thumbnail_url, s.service_id AS service_id, ' +
    'MAX(s.duration) AS duration, SUM(h.repeat_count) AS plays, ' +
    'MAX(h.access_date) AS last_seen, MIN(h.access_date) AS first_seen ' +
    'FROM stream_history h JOIN streams s ON s.uid = h.stream_id ';
  var AGG_GROUP = 'GROUP BY s.uid ';

  function rowsAsObjects(stmt) {
    var out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    stmt.free();
    return out;
  }

  function listEntries(db, f, limit, offset) {
    var fc = filterClause(f);
    var sort = SORTS[f.sort] || SORTS.recent;
    var countSql = 'SELECT COUNT(*) FROM (' + AGG_SELECT + fc.where + ' ' + AGG_GROUP + fc.having + ')';
    var cstmt = db.prepare(countSql);
    cstmt.bind(fc.params);
    cstmt.step();
    var total = cstmt.get()[0];
    cstmt.free();

    var sql = AGG_SELECT + fc.where + ' ' + AGG_GROUP + fc.having +
      ' ORDER BY ' + sort + ' LIMIT $limit OFFSET $offset';
    var params = Object.assign({}, fc.params, { $limit: limit, $offset: offset });
    var stmt = db.prepare(sql);
    stmt.bind(params);
    var rows = rowsAsObjects(stmt);
    return { rows: rows, total: total };
  }

  function allMatchingIds(db, f) {
    var fc = filterClause(f);
    var sql = 'SELECT s.uid FROM stream_history h JOIN streams s ON s.uid = h.stream_id ' +
      fc.where + ' ' + AGG_GROUP + fc.having;
    var stmt = db.prepare(sql);
    stmt.bind(fc.params);
    var ids = [];
    while (stmt.step()) ids.push(stmt.get()[0]);
    stmt.free();
    return ids;
  }

  function scalar(db, sql) {
    var r = db.exec(sql);
    return r.length && r[0].values.length ? r[0].values[0][0] : null;
  }

  function stats(db) {
    return {
      videos: scalar(db, 'SELECT COUNT(DISTINCT stream_id) FROM stream_history') || 0,
      plays: scalar(db, 'SELECT SUM(repeat_count) FROM stream_history') || 0,
      watchSeconds: scalar(db,
        'SELECT SUM(s.duration * h.repeat_count) FROM stream_history h ' +
        'JOIN streams s ON s.uid = h.stream_id') || 0,
      firstDate: scalar(db, 'SELECT MIN(access_date) FROM stream_history'),
      lastDate: scalar(db, 'SELECT MAX(access_date) FROM stream_history')
    };
  }

  /* Charts use raw history rows weighted by repeat_count, in the viewer's
   * local timezone. JS computes the buckets, which keeps DST correct. */
  function charts(db) {
    var monthly = {}, byYear = {}, hourly = new Array(24).fill(0), weekday = new Array(7).fill(0);
    var stmt = db.prepare('SELECT access_date, repeat_count FROM stream_history');
    while (stmt.step()) {
      var row = stmt.get();
      var d = new Date(row[0]);
      var n = row[1] || 0; // keep consistent with SUM(repeat_count); rows with 0 plays add nothing
      var year = d.getFullYear(), month = d.getMonth();
      var key = year + '-' + String(month + 1).padStart(2, '0');
      monthly[key] = (monthly[key] || 0) + n;
      if (!byYear[year]) byYear[year] = new Array(12).fill(0);
      byYear[year][month] += n;
      hourly[d.getHours()] += n;
      weekday[d.getDay()] += n;
    }
    stmt.free();
    var months = Object.keys(monthly).sort().map(function (k) {
      return { key: k, plays: monthly[k] };
    });
    var years = Object.keys(byYear).map(Number).sort(function (a, b) { return a - b; });
    return { monthly: months, hourly: hourly, weekday: weekday, years: years, byYear: byYear };
  }

  function captureRows(db, table, ids) {
    var cols = tableColumns(db, table);
    var stmt = db.prepare('SELECT * FROM ' + table + ' WHERE ' +
      (table === 'streams' ? 'uid' : 'stream_id') + ' IN (' + ids.join(',') + ')');
    var rows = [];
    while (stmt.step()) rows.push(stmt.get());
    stmt.free();
    return { table: table, cols: cols, rows: rows };
  }

  function chunk(arr, n) {
    var out = [];
    for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  /* Delete watch history for the given stream uids.
   * Mirrors NewPipe's own behaviour: history + resume state go away, and stream rows are pruned only when
   * nothing else references them (other history, state, feed, playlist joins, playlist thumbnails).
   * Returns a journal entry that undoDelete() can replay backwards. */
  function deleteStreams(db, uids) {
    var ids = uids.map(function (x) {
      var n = Number(x);
      if (!Number.isInteger(n) || n < 0) throw new Error('Invalid stream id: ' + x);
      return n;
    });
    if (!ids.length) return null;

    var journal = { history: [], state: [], streams: [] };
    var optionalRefs = ['feed', 'playlist_stream_join'].filter(function (t) { return tableExists(db, t); });
    var hasPlaylists = tableExists(db, 'playlists');
    var hasState = tableExists(db, 'stream_state');

    db.run('BEGIN');
    try {
      chunk(ids, 500).forEach(function (part) {
        var inList = '(' + part.join(',') + ')';
        journal.history.push(captureRows(db, 'stream_history', part));
        db.run('DELETE FROM stream_history WHERE stream_id IN ' + inList);
        if (hasState) {
          journal.state.push(captureRows(db, 'stream_state', part));
          db.run('DELETE FROM stream_state WHERE stream_id IN ' + inList);
        }
        var orphanSql = 'SELECT uid FROM streams WHERE uid IN ' + inList +
          ' AND uid NOT IN (SELECT stream_id FROM stream_history)' +
          (hasState ? ' AND uid NOT IN (SELECT stream_id FROM stream_state)' : '');
        optionalRefs.forEach(function (t) {
          orphanSql += ' AND uid NOT IN (SELECT stream_id FROM ' + t + ')';
        });
        if (hasPlaylists) {
          orphanSql += ' AND uid NOT IN (SELECT thumbnail_stream_id FROM playlists)';
        }
        var orphans = [];
        var stmt = db.prepare(orphanSql);
        while (stmt.step()) orphans.push(stmt.get()[0]);
        stmt.free();
        if (orphans.length) {
          journal.streams.push(captureRows(db, 'streams', orphans));
          db.run('DELETE FROM streams WHERE uid IN (' + orphans.join(',') + ')');
        }
      });
      db.run('COMMIT');
    } catch (e) {
      db.run('ROLLBACK');
      throw e;
    }
    return journal;
  }

  function insertCaptured(db, cap) {
    if (!cap.rows.length) return;
    var sql = 'INSERT OR REPLACE INTO ' + cap.table + ' (' + cap.cols.join(',') + ') VALUES (' +
      cap.cols.map(function () { return '?'; }).join(',') + ')';
    var stmt = db.prepare(sql);
    cap.rows.forEach(function (row) { stmt.run(row); });
    stmt.free();
  }

  function undoDelete(db, journal) {
    db.run('BEGIN');
    try {
      journal.streams.forEach(function (cap) { insertCaptured(db, cap); });
      journal.history.forEach(function (cap) { insertCaptured(db, cap); });
      journal.state.forEach(function (cap) { insertCaptured(db, cap); });
      db.run('COMMIT');
    } catch (e) {
      db.run('ROLLBACK');
      throw e;
    }
  }

  /* Compact + serialize. Returns Uint8Array of a fresh SQLite file. */
  function exportDb(db) {
    db.run('VACUUM');
    return db.export();
  }

  var api = {
    openHistory: openHistory,
    listEntries: listEntries,
    allMatchingIds: allMatchingIds,
    stats: stats,
    charts: charts,
    deleteStreams: deleteStreams,
    undoDelete: undoDelete,
    exportDb: exportDb,
    tableExists: tableExists
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.NPCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
