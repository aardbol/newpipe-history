/* NewPipe History Explorer: UI. Depends on NPCore, initSqlJs, fflate. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var NEEDS_SERVER = 'This build loads its SQLite engine from vendor/, which a browser only fetches over http. ' +
    'Serve it with: python3 -m http.server 8000 -d site — or use the hosted version at ' +
    'https://aardbol.github.io/newpipe-history/';
  var IS_FILE = location.protocol === 'file:';

  var state = {
    db: null,
    fileName: '',
    carried: {},            // 'newpipe.settings' / 'preferences.json' bytes from the original export
    filters: { search: '', from: 0, to: 0, sort: 'recent' },
    page: 0,
    pageSize: 100,
    total: 0,
    maxPage: 0,
    pageRows: [],
    chartYear: null,
    chartYearsKey: '',
    selection: new Set(),
    journal: [],
    thumbs: false,
    sqlPromise: null
  };

  var SERVICES = { 0: 'YouTube', 1: 'SoundCloud', 2: 'media.ccc.de', 3: 'PeerTube', 4: 'Bandcamp' };
  var SERVICE_SHORT = { 0: 'YT', 1: 'SC', 2: 'CCC', 3: 'PT', 4: 'BC' };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* formatting */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtInt(n) { return (n || 0).toLocaleString(); }
  function fmtDuration(sec) {
    sec = Math.round(sec || 0);
    if (sec <= 0) return 'live';
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }
  function fmtWatchTime(sec) {
    if (!sec) return '0';
    var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return d + ' d ' + h + ' h';
    if (h) return h + ' h ' + m + ' m';
    return m + ' m';
  }
  var dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  var timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  function fmtDate(ms) { return ms ? dateFmt.format(new Date(ms)) : '—'; }
  function fmtDateTime(ms) { return ms ? fmtDate(ms) + ' ' + timeFmt.format(new Date(ms)) : '—'; }
  function shortTitle(t) { return t.length > 44 ? t.slice(0, 43) + '…' : t; }

  /* toast */

  function toast(msg, kind, action) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    var ms = 4000;
    if (action) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', function () { el.remove(); action.fn(); });
      el.appendChild(btn);
      ms = 8000;
    }
    $('toasts').appendChild(el);
    setTimeout(function () { el.classList.add('out'); }, ms - 500);
    setTimeout(function () { el.remove(); }, ms);
  }

  /* loading */

  function getSQL() {
    if (!state.sqlPromise) {
      // Keep this path relative: the glue resolves it against the document base URL,
      // which keeps the site working under /newpipe-history/.
      state.sqlPromise = initSqlJs({
        locateFile: function (f) { return 'vendor/' + f; }
      }).catch(function (err) {
        // Do not cache a rejection: one transient fetch failure would otherwise
        // fail every later drop until the page is reloaded.
        state.sqlPromise = null;
        throw new Error('could not load the SQLite engine from vendor/sql-wasm.wasm: ' +
          ((err && err.message) || err));
      });
    }
    return state.sqlPromise;
  }

  function findEntry(files, suffix) {
    return Object.keys(files).find(function (k) {
      return k === suffix || k.endsWith('/' + suffix);
    });
  }

  async function handleFiles(fileList) {
    if (IS_FILE) { toast(NEEDS_SERVER, 'err'); return; }
    var files = Array.from(fileList || []);
    if (!files.length) return;
    $('loading').hidden = false;
    try {
      var dbBytes = null, dbName = '', carried = {};
      // zips first, loose files second
      files.sort(function (a, b) { return (/\.zip$/i.test(b.name) ? 1 : 0) - (/\.zip$/i.test(a.name) ? 1 : 0); });
      for (var f of files) {
        var buf = new Uint8Array(await f.arrayBuffer());
        if (/\.zip$/i.test(f.name)) {
          var entries = fflate.unzipSync(buf);
          var dbKey = findEntry(entries, 'newpipe.db');
          if (!dbKey) throw new Error('No newpipe.db found inside ' + f.name);
          if (!dbBytes) { dbBytes = entries[dbKey]; dbName = f.name; }
          ['newpipe.settings', 'preferences.json'].forEach(function (name) {
            var k = findEntry(entries, name);
            if (k && !carried[name]) carried[name] = entries[k];
          });
        } else if (/newpipe\.settings$/i.test(f.name)) {
          carried['newpipe.settings'] = buf;
        } else if (/preferences\.json$/i.test(f.name)) {
          carried['preferences.json'] = buf;
        } else if (!dbBytes) {
          dbBytes = buf; dbName = f.name;
        }
      }
      if (!dbBytes) throw new Error('No database file found. Drop newpipe.db or the NewPipe export .zip.');
      var SQL = await getSQL();
      if (state.db) state.db.close();
      state.db = NPCore.openHistory(SQL, dbBytes);
      state.fileName = dbName;
      state.carried = carried;
      state.journal = [];
      state.selection.clear();
      state.page = 0;
      state.chartYear = null;
      state.chartYearsKey = '';
      $('dropzone').hidden = true;
      $('app').hidden = false;
      $('fileName').textContent = dbName;
      renderAll();
      toast('Loaded ' + fmtInt(NPCore.stats(state.db).videos) + ' watched videos.');
    } catch (e) {
      console.error(e);
      toast(e.message || String(e), 'err');
    } finally {
      $('loading').hidden = true;
      $('fileInput').value = '';
    }
  }

  /* rendering */

  function renderAll() {
    renderStats();
    renderCharts();
    renderTable();
    renderButtons();
  }

  function renderStats() {
    var s = NPCore.stats(state.db);
    $('statVideos').textContent = fmtInt(s.videos);
    $('statPlays').textContent = fmtInt(s.plays);
    $('statTime').textContent = fmtWatchTime(s.watchSeconds);
    $('statRange').textContent = s.firstDate ? fmtDate(s.firstDate) + ' → ' + fmtDate(s.lastDate) : '—';
  }

  /* Local calendar date as the value format of <input type=date>. */
  function ymd(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }
  /* monthBounds(2026, 0) -> the first and last day of January 2026. Day 0 of the next
   * month is the last day of this one, which keeps month lengths and leap years right. */
  function monthBounds(year, month0) {
    return { from: ymd(new Date(year, month0, 1)), to: ymd(new Date(year, month0 + 1, 0)) };
  }
  /* 'YYYY-MM' when the two date boxes hold exactly one whole calendar month, else null.
   * Read back from the boxes, so editing them by hand cannot leave a highlighted bar
   * claiming a filter that is no longer there. */
  function monthFilter() {
    var from = $('dateFrom').value, to = $('dateTo').value;
    var m = /^(\d{4})-(\d{2})-\d{2}$/.exec(from);
    if (!m) return null;
    var b = monthBounds(+m[1], +m[2] - 1);
    return from === b.from && to === b.to ? m[1] + '-' + m[2] : null;
  }
  /* Clicking a bar writes that month into the date boxes, so the filter stays visible
   * and editable where the other filters live, and Clear filters clears it with them.
   * Clicking the month that is already on takes it back off. */
  function pickMonth(year, month) {
    var key = year + '-' + String(month).padStart(2, '0');
    var b = monthBounds(year, month - 1);
    if (monthFilter() === key) {
      $('dateFrom').value = '';
      $('dateTo').value = '';
    } else {
      $('dateFrom').value = b.from;
      $('dateTo').value = b.to;
    }
    state.page = 0;
    renderTable();
    paintSelection();
  }
  /* Repaints which bar is highlighted without re-running charts(), whose full rescan
   * is the expensive part of a render and does not depend on the filter. */
  function paintSelection() {
    var sel = monthFilter(), el = $('chartMonthly');
    el.classList.toggle('filtered', sel !== null);
    Array.from(el.children).forEach(function (col, i) {
      var key = state.chartYear === null ? '' :
        state.chartYear + '-' + String(i + 1).padStart(2, '0');
      col.classList.toggle('active', sel !== null && sel === key);
      col.setAttribute('aria-pressed', String(sel !== null && sel === key));
    });
  }
  function barChart(el, labels, values, titles, onClick, selKey) {
    selKey = selKey || null;
    var max = Math.max.apply(null, values.concat([1]));
    el.innerHTML = '';
    values.forEach(function (v, i) {
      var col = document.createElement('div');
      col.className = 'bar-col';
      col.title = (titles ? titles[i] : labels[i]) + ': ' + fmtInt(v) + ' plays';
      var bar = document.createElement('div');
      bar.className = 'bar';
      bar.style.height = Math.max(v > 0 ? 3 : 0, Math.round(v / max * 100)) + '%';
      var lbl = document.createElement('div');
      lbl.className = 'bar-label';
      lbl.textContent = labels[i];
      if (onClick) {
        // The whole column takes the click, so a month with zero plays can still
        // clear a filter someone set earlier.
        col.classList.add('clickable');
        col.tabIndex = 0;
        col.setAttribute('role', 'button');
        col.setAttribute('aria-pressed', String(titles && titles[i] === selKey));
        col.title += ' (click to filter the list to this month)';
        col.addEventListener('click', function () { onClick(i); });
        col.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(i); }
        });
      }
      col.appendChild(bar);
      col.appendChild(lbl);
      el.appendChild(col);
    });
    el.classList.toggle('filtered', selKey !== null);
    if (selKey) {
      Array.from(el.children).forEach(function (col, i) {
        if (titles && titles[i] === selKey) col.classList.add('active');
      });
    }
  }

  /* The year picker scopes the monthly chart; the stat tiles stay all-time. */
  function syncYear(c) {
    var sel = $('chartYear');
    if (!c.years.length) {
      state.chartYear = null;
      // Clear even when the key is already empty: a reset leaves the old options in place.
      sel.length = 0;
      state.chartYearsKey = '';
      return;
    }
    if (c.years.indexOf(state.chartYear) === -1) state.chartYear = c.years[c.years.length - 1];
    // Rebuilding options on every render would drop the user's selection focus, so it
    // only happens when the set of years changed.
    var key = c.years.join(',');
    if (key !== state.chartYearsKey) {
      sel.length = 0;
      c.years.forEach(function (y) {
        var o = document.createElement('option');
        o.value = y;
        o.textContent = y;
        sel.appendChild(o);
      });
      state.chartYearsKey = key;
    }
    sel.value = state.chartYear;
  }
  function renderCharts() {
    var c = NPCore.charts(state.db);
    syncYear(c);
    var vals = c.byYear[state.chartYear] || new Array(12).fill(0);
    var titles = state.chartYear === null ? null : MONTHS.map(function (_, i) {
      return state.chartYear + '-' + String(i + 1).padStart(2, '0');
    });
    barChart($('chartMonthly'), MONTHS, vals, titles, titles ? function (i) {
      pickMonth(state.chartYear, i + 1);
    } : null, monthFilter());
  }

  function readFilters() {
    state.filters.search = $('searchInput').value;
    var from = $('dateFrom').value, to = $('dateTo').value;
    state.filters.from = from ? new Date(from + 'T00:00:00').getTime() : 0;
    state.filters.to = to ? new Date(to + 'T23:59:59.999').getTime() : 0;
    state.filters.sort = $('sortSelect').value;
  }

  function renderTable() {
    readFilters();
    var res = NPCore.listEntries(state.db, state.filters, state.pageSize, state.page * state.pageSize);
    state.pageRows = res.rows;
    state.total = res.total;
    state.maxPage = Math.max(0, Math.ceil(res.total / state.pageSize) - 1);
    if (state.page > state.maxPage) {
      state.page = state.maxPage;
      res = NPCore.listEntries(state.db, state.filters, state.pageSize, state.page * state.pageSize);
      state.pageRows = res.rows;
      state.total = res.total;
    }

    var tbody = $('historyBody');
    tbody.innerHTML = '';
    state.pageRows.forEach(function (r) {
      var tr = document.createElement('tr');
      if (state.selection.has(r.uid)) tr.classList.add('selected');

      var tdCheck = document.createElement('td');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.selection.has(r.uid);
      cb.addEventListener('change', function () {
        if (cb.checked) state.selection.add(r.uid); else state.selection.delete(r.uid);
        tr.classList.toggle('selected', cb.checked);
        renderSelection();
        syncCheckAll();
      });
      tdCheck.appendChild(cb);

      var tdThumb = document.createElement('td');
      tdThumb.className = 'thumb-cell';
      if (state.thumbs && r.thumbnail_url) {
        var img = document.createElement('img');
        img.loading = 'lazy';
        img.src = r.thumbnail_url;
        img.alt = '';
        img.addEventListener('error', function () { img.replaceWith(thumbPlaceholder(r)); });
        tdThumb.appendChild(img);
      } else {
        tdThumb.appendChild(thumbPlaceholder(r));
      }

      var tdTitle = document.createElement('td');
      tdTitle.className = 'title-cell';
      tdTitle.innerHTML = '<a href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">' + esc(r.title) + '</a>' +
        '<div class="channel">' + esc(r.uploader || 'unknown channel') + '</div>';

      var tdDur = document.createElement('td');
      tdDur.className = 'num';
      tdDur.textContent = fmtDuration(r.duration);

      var tdPlays = document.createElement('td');
      tdPlays.className = 'num';
      tdPlays.innerHTML = '<span class="plays-badge' + (r.plays > 9 ? ' hot' : '') + '">' + fmtInt(r.plays) + '</span>';

      var tdLast = document.createElement('td');
      tdLast.className = 'date-cell';
      tdLast.textContent = fmtDateTime(r.last_seen);
      tdLast.title = 'First watched: ' + fmtDateTime(r.first_seen);

      var tdAct = document.createElement('td');
      tdAct.className = 'act-cell';
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del danger';
      del.textContent = '✕';
      del.title = 'Delete this video from history';
      del.setAttribute('aria-label', 'Delete "' + r.title + '" from history');
      del.addEventListener('click', function () {
        performDelete([r.uid], 'Deleted "' + shortTitle(r.title) + '" from history.');
      });
      tdAct.appendChild(del);

      tr.append(tdCheck, tdThumb, tdTitle, tdDur, tdPlays, tdLast, tdAct);
      tbody.appendChild(tr);
    });

    var start = res.total ? state.page * state.pageSize + 1 : 0;
    var end = Math.min(res.total, (state.page + 1) * state.pageSize);
    $('pageInfo').textContent = fmtInt(start) + '–' + fmtInt(end) + ' of ' + fmtInt(res.total);
    $('firstPage').disabled = state.page === 0;
    $('prevPage').disabled = state.page === 0;
    $('nextPage').disabled = state.page >= state.maxPage;
    $('lastPage').disabled = state.page >= state.maxPage;
    $('deleteMatching').textContent = 'Delete all ' + fmtInt(res.total) + ' matching';
    $('deleteMatching').disabled = res.total === 0;
    $('selectMatching').textContent = 'Select all ' + fmtInt(res.total) + ' matching';
    $('selectMatching').disabled = res.total === 0;
    syncCheckAll();
    renderSelection();
  }

  function thumbPlaceholder(r) {
    var div = document.createElement('div');
    div.className = 'thumb-placeholder';
    div.textContent = SERVICE_SHORT[r.service_id] || '?';
    div.title = SERVICES[r.service_id] || ('service ' + r.service_id);
    return div;
  }

  function syncCheckAll() {
    var ca = $('checkAll');
    var onPage = state.pageRows.filter(function (r) { return state.selection.has(r.uid); }).length;
    ca.checked = state.pageRows.length > 0 && onPage === state.pageRows.length;
    ca.indeterminate = onPage > 0 && onPage < state.pageRows.length;
  }

  function renderSelection() {
    var n = state.selection.size;
    $('selCount').textContent = fmtInt(n) + ' selected';
    $('deleteSelected').disabled = n === 0;
    $('clearSelection').disabled = n === 0;
    $('selectionBar').classList.toggle('active', n > 0);
  }

  function renderButtons() {
    $('undoBtn').disabled = state.journal.length === 0;
    $('undoBtn').textContent = state.journal.length ? 'Undo (' + state.journal.length + ')' : 'Undo';
    $('exportBtn').disabled = !state.db;
    $('dirtyBadge').hidden = state.journal.length === 0;
  }

  /* actions */

  function doDelete(ids, label) {
    if (!ids.length) return;
    var msg = 'Delete watch history for ' + fmtInt(ids.length) + ' video' + (ids.length === 1 ? '' : 's') +
      (label ? ' (' + label + ')' : '') + '?\n\n' +
      'This removes ALL their history entries and resume positions. Videos that are also in ' +
      'playlists, the feed or subscriptions are kept there. You can undo until you reload the page.';
    if (!confirm(msg)) return;
    performDelete(ids, 'Deleted ' + fmtInt(ids.length) + ' videos from history.');
  }
  /* The delete itself. Every caller is one click, so the toast has to carry the way back. */
  function performDelete(ids, message) {
    if (!ids.length) return;
    try {
      var entry = NPCore.deleteStreams(state.db, ids);
      if (entry) state.journal.push(entry);
      ids.forEach(function (id) { state.selection.delete(id); });
      renderAll();
      toast(message, '', { label: 'Undo', fn: function () { undoEntry(entry); } });
    } catch (e) {
      console.error(e);
      toast('Delete failed: ' + e.message, 'err');
    }
  }

  /* Undo one journal entry by identity, so a toast restores the delete it names
   * even when several deletes are pending. */
  function undoEntry(entry) {
    var i = state.journal.indexOf(entry);
    if (i === -1) return;
    try {
      NPCore.undoDelete(state.db, entry);
      state.journal.splice(i, 1);
      renderAll();
      toast('Restored.');
    } catch (e) {
      console.error(e);
      toast('Undo failed: ' + e.message, 'err');
    }
  }
  function doUndo() {
    if (!state.journal.length) return;
    undoEntry(state.journal[state.journal.length - 1]);
  }

  function doExport() {
    if (!state.db) return;
    try {
      var dbBytes = NPCore.exportDb(state.db);
      /* Only carry settings files that were in the input. NewPipe checks for newpipe.settings and, when present,
       * Java-deserializes it, so a placeholder would make the import fail after it already replaced the
       * database. Without the file, NewPipe keeps its current settings. */
      var entries = { 'newpipe.db': dbBytes };
      if (state.carried['newpipe.settings']) entries['newpipe.settings'] = state.carried['newpipe.settings'];
      if (state.carried['preferences.json']) entries['preferences.json'] = state.carried['preferences.json'];
      var zipped = fflate.zipSync(entries, { level: 6 });
      var now = new Date();
      var stamp = now.getFullYear() + String(now.getMonth() + 1).padStart(2, '0') + String(now.getDate()).padStart(2, '0') +
        '_' + String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0') + String(now.getSeconds()).padStart(2, '0');
      var name = 'NewPipeData-modified-' + stamp + '.zip';
      var blob = new Blob([zipped], { type: 'application/zip' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
      var extra = Object.keys(entries).filter(function (n) { return n !== 'newpipe.db'; });
      toast('Exported ' + name + ' (' +
        (extra.length ? 'with ' + extra.join(' + ') : 'database only: your NewPipe settings stay untouched') +
        '). Import it in NewPipe under Settings → Backup and restore → Import database.');
    } catch (e) {
      console.error(e);
      toast('Export failed: ' + e.message, 'err');
    }
  }

  function resetToDropzone() {
    if (state.journal.length && !confirm('You have unexported changes. Load another file anyway?')) return;
    if (state.db) { state.db.close(); state.db = null; }
    state.journal = [];
    state.selection.clear();
    state.carried = {};
    state.chartYear = null;
    state.chartYearsKey = '';
    $('app').hidden = true;
    $('dropzone').hidden = false;
  }

  /* wiring */

  function debounce(fn, ms) {
    var t;
    return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  function init() {
    if (IS_FILE) toast(NEEDS_SERVER, 'err');
    if (!IS_FILE) {
      // Fetch the engine now so opening the first file needs no network. A failure is
      // left quiet on purpose: getSQL clears the cached promise, so the first drop
      // retries and reports the problem where the user can act on it.
      getSQL().catch(function () {});
    }
    var dz = $('dropzone');
    $('pickBtn').addEventListener('click', function () { $('fileInput').click(); });
    $('fileInput').addEventListener('change', function (e) { handleFiles(e.target.files); });
    ['dragover', 'dragenter'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('drag'); });
    });
    dz.addEventListener('drop', function (e) { handleFiles(e.dataTransfer.files); });
    // also accept drops anywhere once the app is visible (replaces current db)
    document.addEventListener('dragover', function (e) { e.preventDefault(); });
    document.addEventListener('drop', function (e) {
      e.preventDefault();
      if (!$('app').hidden && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
    });

    $('openOther').addEventListener('click', resetToDropzone);
    $('exportBtn').addEventListener('click', doExport);
    $('undoBtn').addEventListener('click', doUndo);

    var refilter = function () { state.page = 0; renderTable(); paintSelection(); };
    $('searchInput').addEventListener('input', debounce(refilter, 250));
    $('dateFrom').addEventListener('change', refilter);
    $('dateTo').addEventListener('change', refilter);
    $('sortSelect').addEventListener('change', refilter);
    $('clearFilters').addEventListener('click', function () {
      $('searchInput').value = '';
      $('dateFrom').value = '';
      $('dateTo').value = '';
      $('sortSelect').value = 'recent';
      refilter();
    });

    $('thumbToggle').addEventListener('change', function (e) {
      state.thumbs = e.target.checked;
      renderTable();
    });

    $('chartYear').addEventListener('change', function (e) {
      var month = monthFilter();
      state.chartYear = +e.target.value;
      // A month from the old year no longer matches the chart it came from.
      if (month && +month.slice(0, 4) !== state.chartYear) {
        $('dateFrom').value = '';
        $('dateTo').value = '';
        state.page = 0;
        renderTable();
      }
      renderCharts();
    });

    $('checkAll').addEventListener('change', function (e) {
      state.pageRows.forEach(function (r) {
        if (e.target.checked) state.selection.add(r.uid); else state.selection.delete(r.uid);
      });
      renderTable();
    });
    $('selectMatching').addEventListener('click', function () {
      readFilters();
      NPCore.allMatchingIds(state.db, state.filters).forEach(function (id) { state.selection.add(id); });
      renderTable();
    });
    $('clearSelection').addEventListener('click', function () {
      state.selection.clear();
      renderTable();
    });
    $('deleteSelected').addEventListener('click', function () {
      doDelete(Array.from(state.selection), 'selected');
    });
    $('deleteMatching').addEventListener('click', function () {
      readFilters();
      var ids = NPCore.allMatchingIds(state.db, state.filters);
      doDelete(ids, 'everything matching the current filters');
    });

    $('firstPage').addEventListener('click', function () { state.page = 0; renderTable(); });
    $('prevPage').addEventListener('click', function () { state.page--; renderTable(); });
    $('nextPage').addEventListener('click', function () { state.page++; renderTable(); });
    $('lastPage').addEventListener('click', function () { state.page = state.maxPage; renderTable(); });
    $('pageSize').addEventListener('change', function (e) {
      state.pageSize = +e.target.value;
      state.page = 0;
      renderTable();
    });

    window.addEventListener('beforeunload', function (e) {
      if (state.journal.length) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
