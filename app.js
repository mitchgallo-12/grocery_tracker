/* ==========================================================================
   Grocery Tracker — app.js
   Vanilla JS dashboard. Pulls from Apps Script web app, renders views,
   POSTs flag/edit ops back. Single-user, read-mostly.
   ========================================================================== */

(function () {
  'use strict';

  // ----- State --------------------------------------------------------------
  var state = {
    data: null,            // last pulled data shape from the web app
    view: 'dashboard',
    syncUrl: null,         // Apps Script /exec URL (from localStorage)
    lastPulledAt: null,
    pulling: false,
    range: '30',           // '30' | '90' | 'all'
    itemQuery: '',
    itemScope: 'staples',  // 'staples' | 'all'
    itemSort: 'spent',
    openItem: null         // item to show expanded when the Items view opens
  };

  var LS_URL = 'grocery_tracker_sync_url';
  var LS_RANGE = 'grocery_tracker_range';
  var LS_DATA = 'grocery_tracker_data';
  var LS_LAST_PULL = 'grocery_tracker_last_pull';
  var LS_LIST = 'grocery_tracker_list';

  // ----- DOM helpers --------------------------------------------------------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (k === 'class') e.className = attrs[k];
        else if (k === 'html') e.innerHTML = attrs[k];
        else if (k === 'text') e.textContent = attrs[k];
        else if (k.indexOf('on') === 0 && typeof attrs[k] === 'function') {
          e.addEventListener(k.substring(2).toLowerCase(), attrs[k]);
        } else if (k === 'dataset') {
          for (var dk in attrs[k]) e.dataset[dk] = attrs[k][dk];
        } else if (attrs[k] != null) {
          e.setAttribute(k, attrs[k]);
        }
      }
    }
    if (children != null) {
      if (!Array.isArray(children)) children = [children];
      children.forEach(function (c) {
        if (c == null || c === false) return;
        if (typeof c === 'string' || typeof c === 'number') e.appendChild(document.createTextNode(c));
        else e.appendChild(c);
      });
    }
    return e;
  }

  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  // ----- Formatting ---------------------------------------------------------
  function fmtUSD(n, opts) {
    if (n == null || n === '' || isNaN(Number(n))) return '—';
    var num = Number(n);
    var minF = (opts && opts.minF != null) ? opts.minF : 2;
    var maxF = (opts && opts.maxF != null) ? opts.maxF : 2;
    return '$' + num.toLocaleString(undefined, { minimumFractionDigits: minF, maximumFractionDigits: maxF });
  }
  function fmtNum(n, digits) {
    if (n == null || n === '' || isNaN(Number(n))) return '—';
    return Number(n).toLocaleString(undefined, { maximumFractionDigits: digits == null ? 2 : digits });
  }
  function fmtDate(d) {
    if (!d) return '—';
    var dt = (d instanceof Date) ? d : parseDate(d);
    if (!dt) return String(d);
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function fmtRelative(dStr) {
    if (!dStr) return '—';
    var dt = new Date(dStr);
    if (isNaN(dt.getTime())) return '—';
    var diff = (Date.now() - dt.getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  }
  function parseDate(s) {
    if (!s) return null;
    if (s instanceof Date) return s;
    // Accept YYYY-MM-DD or full ISO
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  // Sun = 0, Sat = 6 — return the Sunday at the start of the given date's week
  function weekStart(d) {
    var dt = parseDate(d);
    if (!dt) return null;
    var day = dt.getDay();
    var s = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - day);
    return s;
  }
  function weekKey(d) {
    var s = weekStart(d);
    if (!s) return '—';
    var y = s.getFullYear();
    var m = String(s.getMonth() + 1).padStart(2, '0');
    var day = String(s.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }
  function weekLabel(key) {
    var dt = parseDate(key);
    if (!dt) return key;
    var end = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + 6);
    var sameMonth = dt.getMonth() === end.getMonth();
    var fmt = function (d, withYear) {
      var opts = { month: 'short', day: 'numeric' };
      if (withYear) opts.year = '2-digit';
      return d.toLocaleDateString(undefined, opts);
    };
    return sameMonth
      ? fmt(dt) + '–' + end.getDate()
      : fmt(dt) + '–' + fmt(end);
  }

  // ----- Sync / API ---------------------------------------------------------
  function loadSettings() {
    state.syncUrl = localStorage.getItem(LS_URL) || null;
    state.range = localStorage.getItem(LS_RANGE) || '30';
    // Show the last pull straight away; init() refreshes it in the background.
    try { state.data = JSON.parse(localStorage.getItem(LS_DATA)); } catch (_) { state.data = null; }
    state.lastPulledAt = localStorage.getItem(LS_LAST_PULL) || null;
  }
  function saveSyncUrl(url) {
    state.syncUrl = url;
    if (url) localStorage.setItem(LS_URL, url);
    else localStorage.removeItem(LS_URL);
  }
  function saveRange(v) {
    state.range = v;
    localStorage.setItem(LS_RANGE, v);
  }

  function pull() {
    if (!state.syncUrl) {
      openSyncModal();
      return Promise.resolve(null);
    }
    state.pulling = true;
    renderSyncStatus();
    var shown = JSON.stringify(state.data);
    return fetch(state.syncUrl, { method: 'GET', redirect: 'follow' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (text) {
        var json;
        try { json = JSON.parse(text); }
        catch (e) {
          throw new Error('Got HTML/non-JSON. Make sure the deployment is set to "Anyone with link".');
        }
        if (!json.ok) throw new Error(json.error || 'Pull failed');
        state.data = json.data;
        state.lastPulledAt = new Date().toISOString();
        localStorage.setItem(LS_LAST_PULL, state.lastPulledAt);
        try { localStorage.setItem(LS_DATA, JSON.stringify(state.data)); } catch (_) {}
      })
      .catch(function (err) {
        toast('Pull failed: ' + err.message, 'error');
      })
      .then(function () {
        state.pulling = false;
        renderSyncStatus();
        // Redraw only for new data, so a background refresh never interrupts typing.
        if (!state.data || JSON.stringify(state.data) !== shown) renderView();
      });
  }

  function postOp(op, payload) {
    if (!state.syncUrl) {
      toast('Configure Sync first', 'error');
      return Promise.reject(new Error('no sync url'));
    }
    // Apps Script doesn't preflight text/plain bodies — keeps CORS simple.
    return fetch(state.syncUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ op: op, payload: payload }),
      redirect: 'follow'
    })
      .then(function (r) { return r.text(); })
      .then(function (t) {
        var j;
        try { j = JSON.parse(t); }
        catch (e) { throw new Error('non-JSON response'); }
        if (!j.ok) throw new Error(j.error || 'op failed');
        return j.result;
      });
  }

  // ----- Modal --------------------------------------------------------------
  function openModal(node) {
    var root = $('#modal-root');
    clearNode(root);
    var backdrop = el('div', { class: 'modal-backdrop', onClick: function (e) {
      if (e.target === backdrop) closeModal();
    } });
    backdrop.appendChild(node);
    root.appendChild(backdrop);
  }
  function closeModal() {
    var root = $('#modal-root');
    clearNode(root);
  }

  function openSyncModal() {
    var input = el('input', { type: 'url', placeholder: 'https://script.google.com/macros/s/AKfy.../exec', value: state.syncUrl || '' });
    var modal = el('div', { class: 'modal' }, [
      el('h2', null, 'Sync settings'),
      el('div', { class: 'modal-sub' }, 'Paste the Web app URL from your Apps Script deployment. The browser remembers it locally — you only do this once per device.'),
      el('label', null, 'Apps Script /exec URL'),
      input,
      el('div', { class: 'modal-actions' }, [
        el('button', { onClick: closeModal }, 'Cancel'),
        el('button', { class: 'btn-primary', onClick: function () {
          var v = (input.value || '').trim();
          saveSyncUrl(v || null);
          closeModal();
          renderSyncStatus();
          if (v) pull();
        } }, 'Save')
      ])
    ]);
    openModal(modal);
    setTimeout(function () { input.focus(); }, 50);
  }

  // ----- Toast --------------------------------------------------------------
  function toast(msg, kind) {
    var root = $('#toast-root');
    var t = el('div', { class: 'toast' + (kind ? ' ' + kind : '') }, msg);
    root.appendChild(t);
    setTimeout(function () { try { root.removeChild(t); } catch (_) {} }, 3500);
  }

  // ----- Computations -------------------------------------------------------

  // All line items joined with their receipt's date/store (already denormalized
  // in the LineItems schema, but we double-check from receipts when missing).
  function getLineItems() {
    var d = state.data || {};
    var receipts = d.receipts || [];
    var byId = {};
    receipts.forEach(function (r) { byId[r.id] = r; });
    return (d.lineitems || []).map(function (li) {
      var rec = byId[li.receipt_id] || {};
      return {
        id: li.id,
        receipt_id: li.receipt_id,
        date: li.date || rec.date || '',
        store: li.store || rec.store || '',
        raw_name: li.raw_name || '',
        normalized_name: li.normalized_name || li.raw_name || '',
        category: li.category || 'Other',
        qty: Number(li.qty) || 0,
        unit: li.unit || '',
        unit_price: Number(li.unit_price) || 0,
        line_total: Number(li.line_total) || 0
      };
    });
  }

  // Price per pound or per piece.
  function priceFor(li) {
    if (li.unit_price) return li.unit_price;
    return li.qty > 0 ? li.line_total / li.qty : li.line_total;
  }

  // Sorted list of weeks (oldest → newest) covering the data range
  function weekRange(items) {
    if (!items.length) return [];
    var dates = items.map(function (i) { return parseDate(i.date); }).filter(Boolean).sort(function (a, b) { return a - b; });
    if (!dates.length) return [];
    var start = weekStart(dates[0]);
    var end = weekStart(dates[dates.length - 1]);
    var keys = [];
    var cur = new Date(start);
    while (cur <= end) {
      keys.push(weekKey(cur));
      cur.setDate(cur.getDate() + 7);
    }
    return keys;
  }

  // ----- Sync status (sidebar) ---------------------------------------------
  function renderSyncStatus() {
    var status = $('#sync-status');
    var last = $('#sync-last');
    var btn = $('#pull-btn');
    if (!state.syncUrl) {
      status.textContent = 'Not configured';
      last.textContent = '';
    } else if (state.pulling) {
      status.textContent = 'Refreshing…';
      last.textContent = '';
    } else {
      status.textContent = 'Connected';
      last.textContent = 'Updated ' + (state.lastPulledAt ? fmtRelative(state.lastPulledAt) : 'never');
    }
    btn.disabled = state.pulling;
  }

  // ----- Insight helpers ----------------------------------------------------
  var DAY = 24 * 60 * 60 * 1000;
  var STAPLE_MIN = 3;          // purchase dates before an item counts as a staple
  var RECENT_DAYS = 90;        // price moves older than this are stale

  function startOfToday() {
    var n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }
  function daysBetween(a, b) { return Math.round((b - a) / DAY); }
  function median(nums) {
    var s = nums.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function sum(list, f) { return list.reduce(function (t, x) { return t + f(x); }, 0); }
  function groupBy(list, f) {
    var by = {};
    list.forEach(function (x) { var k = f(x); (by[k] = by[k] || []).push(x); });
    return by;
  }
  function byDate(a, b) { return parseDate(a.date) - parseDate(b.date); }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  function shortDate(d) { return parseDate(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }

  // The sheet spells "sold by the piece" several ways (ea, each, pkg, pk).
  function unitClass(u) { return String(u).toLowerCase() === 'lb' ? 'lb' : 'each'; }
  function priceText(p, unit) { return fmtUSD(p) + (unit === 'lb' ? '/lb' : ''); }

  // Rows whose date falls in the `days` ending today, shifted back by `offset` days.
  function inWindow(rows, days, offset) {
    var today = startOfToday();
    return rows.filter(function (r) {
      var d = parseDate(r.date);
      if (!d) return false;
      var ago = daysBetween(d, today) - (offset || 0);
      return ago >= 0 && ago < days;
    });
  }

  function change(now, before) { return before > 0 ? (now - before) / before : null; }

  function deltaNode(d, suffix) {
    if (d == null) return null;
    var pct = Math.round(Math.abs(d) * 100);
    if (pct < 1) return el('span', { class: 'delta-flat' }, 'no change' + (suffix || ''));
    return el('span', { class: d > 0 ? 'delta-up' : 'delta-down' },
      (d > 0 ? '▲ ' : '▼ ') + pct + '%' + (suffix || ''));
  }

  // One price series per item + store + unit, so a pound is never compared
  // with a pack and one store is never compared with another. Free BOGO lines
  // are not prices and are left out.
  function priceSeries(items) {
    var groups = groupBy(items.filter(function (li) { return priceFor(li) > 0.001 && parseDate(li.date); }), function (li) {
      return [li.normalized_name, li.store, unitClass(li.unit)].join('|');
    });
    return Object.keys(groups).map(function (k) {
      var lines = groups[k];
      var dates = groupBy(lines, function (li) { return weekdayKey(li.date); });
      var points = Object.keys(dates).sort().map(function (d) {
        return { date: d, price: median(dates[d].map(priceFor)) };
      });
      var unit = unitClass(lines[0].unit);
      var distinct = Object.keys(groupBy(points, function (p) { return p.price.toFixed(2); })).length;
      return {
        name: lines[0].normalized_name, store: lines[0].store, unit: unit,
        category: lines[0].category, points: points,
        spent: sum(lines, function (li) { return li.line_total; }),
        // Meat and deli packs ring up at a new price every trip because the
        // weight changes. That is not a price change.
        byWeight: unit !== 'lb' && points.length >= STAPLE_MIN && distinct / points.length >= 0.7
      };
    });
  }
  function weekdayKey(d) {
    var dt = parseDate(d);
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  }

  // Latest price paid vs. the median of every earlier price.
  function priceMoves(items) {
    var today = startOfToday();
    return priceSeries(items).filter(function (s) {
      return !s.byWeight && s.points.length >= STAPLE_MIN &&
        daysBetween(parseDate(s.points[s.points.length - 1].date), today) <= RECENT_DAYS;
    }).map(function (s) {
      s.latest = s.points[s.points.length - 1].price;
      s.usual = median(s.points.slice(0, -1).map(function (p) { return p.price; }));
      s.change = change(s.latest, s.usual);
      return s;
    });
  }

  // ----- Views --------------------------------------------------------------
  function setView(view) {
    state.view = view;
    $$('.nav-link').forEach(function (n) {
      var on = n.dataset.view === view;
      n.classList.toggle('active', on);
      if (on) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
    });
    renderView();
    window.scrollTo(0, 0);
  }

  function renderView() {
    var main = $('#main');
    clearNode(main);
    if (!state.data) { main.appendChild(renderEmptyShell()); return; }
    if (!(state.data.receipts || []).length) { main.appendChild(renderEmptyShell()); return; }
    var views = { dashboard: renderDashboard, list: renderList, stores: renderStores, categories: renderCategories, items: renderItems, receipts: renderReceipts };
    main.appendChild((views[state.view] || renderDashboard)());
  }

  function renderEmptyShell() {
    var configured = !!state.syncUrl;
    return el('div', { class: 'empty' }, [
      el('div', { class: 'empty-title' }, state.pulling ? 'Loading your receipts…' : configured ? 'No data yet' : 'Welcome'),
      el('div', { class: 'empty-body' }, state.pulling ? '' : configured
        ? 'Drop a receipt photo into your Claude chat to add your first trip. Then press Refresh.'
        : 'Connect your Google Sheet to start tracking your weekly groceries.'),
      state.pulling ? null : el('div', { style: 'margin-top:18px;' }, [
        el('button', { class: 'btn-primary', onClick: openSyncModal }, configured ? 'Edit sync settings' : 'Set up sync')
      ])
    ]);
  }

  function viewHeader(title, sub, controls) {
    return el('div', { class: 'view-header' }, [
      el('div', null, [
        el('h1', { class: 'view-title' }, title),
        sub ? el('div', { class: 'view-sub' }, sub) : null
      ]),
      controls ? el('div', { class: 'view-controls' }, controls) : null
    ]);
  }

  function card(title, sub, body, cls) {
    return el('section', { class: 'card' + (cls ? ' ' + cls : '') }, [
      el('div', { class: 'card-header' }, [
        el('h2', { class: 'card-title' }, title),
        sub ? el('div', { class: 'card-sub' }, sub) : null
      ])
    ].concat(body));
  }

  function segmented(options, current, onPick, label) {
    return el('div', { class: 'toggle', role: 'group', 'aria-label': label }, options.map(function (o) {
      return el('button', {
        type: 'button', class: o.value === current ? 'on' : '',
        'aria-pressed': String(o.value === current), onClick: function () { onPick(o.value); }
      }, o.label);
    }));
  }

  function rangeToggle() {
    return segmented([
      { value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: 'all', label: 'All' }
    ], state.range, function (v) { saveRange(v); renderView(); }, 'Time range');
  }

  // Current rows for the chosen range, plus the equal span before it.
  function ranged(rows) {
    if (state.range === 'all') return { now: rows, before: null };
    var days = Number(state.range);
    return { now: inWindow(rows, days), before: inWindow(rows, days, days) };
  }

  // Stores you visit keep their own color; the occasional ones share a neutral.
  function storeColor(name) {
    return name === 'Costco' ? 'var(--costco)' : name === 'Publix' ? 'var(--publix)' : 'var(--other-store)';
  }

  // Horizontal bars. rows: { name, value, note, delta, color, onClick }
  function barList(rows) {
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([1]));
    return el('div', { class: 'bars' }, rows.map(function (r) {
      return el('div', { class: 'bar-row' }, [
        el('div', { class: 'bar-top' }, [
          el('span', { class: 'bar-name' }, r.name),
          el('span', { class: 'bar-value' }, [r.delta || null, fmtUSD(r.value, { minF: 0, maxF: 0 })])
        ]),
        el('div', { class: 'bar-track' }, el('div', {
          class: 'bar-fill', style: 'width:' + Math.max(0, r.value / max * 100) + '%;background:' + (r.color || 'var(--brackish)')
        })),
        r.note ? el('div', { class: 'bar-note' }, r.note) : null
      ]);
    }));
  }

  // ----- Dashboard ----------------------------------------------------------
  function renderDashboard() {
    var items = getLineItems();
    var receipts = state.data.receipts || [];
    var r = ranged(receipts), li = ranged(items);
    var paid = function (x) { return Number(x.total) || 0; };
    var spent = sum(r.now, paid);
    var before = r.before ? sum(r.before, paid) : 0;
    var label = state.range === 'all' ? 'since ' + fmtDate(receipts.slice().sort(byDate)[0].date) : 'in the last ' + state.range + ' days';

    var moves = priceMoves(items);
    var weight = sum(moves, function (m) { return m.spent; });
    var drift = weight ? sum(moves, function (m) { return m.change * m.spent; }) / weight : null;
    var basket = r.now.length ? spent / r.now.length : 0;
    var basketBefore = r.before && r.before.length ? before / r.before.length : 0;

    var cats = li.now.length ? categoryRows(li.now, li.before) : [];
    var top = cats.slice(0, 7);
    var rest = cats.slice(7);
    if (rest.length) top.push({ name: 'Everything else', value: sum(rest, function (c) { return c.value; }) });

    var stores = groupBy(r.now, function (x) { return x.store || 'Unknown'; });
    var storeRows = Object.keys(stores).map(function (s) {
      var t = sum(stores[s], paid);
      return { name: s, value: t, color: storeColor(s), note: plural(stores[s].length, 'trip') + ', ' + fmtUSD(t / stores[s].length, { minF: 0, maxF: 0 }) + ' average' };
    }).sort(function (a, b) { return b.value - a.value; });

    return el('div', null, [
      viewHeader('Dashboard', null, rangeToggle()),
      el('section', { class: 'hero' }, [
        el('div', { class: 'hero-main' }, [
          el('div', { class: 'hero-value' }, fmtUSD(spent, { minF: 0, maxF: 0 })),
          el('div', { class: 'hero-label' }, ['spent ' + label, r.before && before ? ' · ' : null,
            r.before && before ? deltaNode(change(spent, before), ' vs. the ' + state.range + ' days before') : null])
        ]),
        el('div', { class: 'hero-stats' }, [
          stat('Trips', String(r.now.length), r.before ? r.before.length + ' the period before' : null),
          stat('Average basket', fmtUSD(basket, { minF: 0, maxF: 0 }), basketBefore ? deltaNode(change(basket, basketBefore)) : null),
          stat('Staple prices', drift == null ? '—' : (Math.abs(drift) < 0.005 ? 'Flat' : (drift > 0 ? '+' : '−') + Math.abs(drift * 100).toFixed(1) + '%'),
            'latest vs. usual, ' + plural(moves.length, 'item'))
        ])
      ]),
      card('Weekly spend', 'Sunday to Saturday, tax included', weeklyChart(receipts)),
      el('div', { class: 'grid-2' }, [
        card('Price moves', 'Last price paid vs. your usual price at the same store', priceMoveList(moves)),
        card('Next grocery list', 'Based on what you usually buy', listCard())
      ]),
      el('div', { class: 'grid-2' }, [
        card('Where it goes', 'By category, before tax', cats.length ? barList(top) : emptyNote('No receipts in this period.')),
        card('By store', 'Tax included', storeRows.length ? barList(storeRows) : emptyNote('No receipts in this period.'))
      ])
    ]);
  }

  function emptyNote(t) { return el('div', { class: 'empty-body' }, t); }

  function stat(label, value, foot) {
    return el('div', { class: 'stat' }, [
      el('div', { class: 'stat-label' }, label),
      el('div', { class: 'stat-value' }, value),
      foot ? el('div', { class: 'stat-foot' }, foot) : null
    ]);
  }

  function categoryRows(now, before) {
    var a = groupBy(now, function (x) { return x.category; });
    var b = before ? groupBy(before, function (x) { return x.category; }) : {};
    var total = function (x) { return x.line_total; };
    return Object.keys(a).map(function (c) {
      var t = sum(a[c], total);
      var prev = b[c] ? sum(b[c], total) : 0;
      return { name: c, value: t, count: a[c].length, items: a[c], delta: prev > 0 ? deltaNode(change(t, prev)) : null };
    }).sort(function (x, y) { return y.value - x.value; });
  }

  // Stacked bars, one per week. Weeks with no receipt stay visible as gaps and
  // are left out of the average, since a missing receipt is not a $0 week.
  function weeklyChart(receipts) {
    var weeks = groupBy(receipts, function (r) { return weekKey(r.date); });
    var keys = weekRange(receipts);
    var totals = keys.map(function (k) { return sum(weeks[k] || [], function (r) { return Number(r.total) || 0; }); });
    var shopped = totals.filter(function (t) { return t > 0; });
    var avg = sum(shopped, function (t) { return t; }) / (shopped.length || 1);
    var step = Math.max.apply(null, totals) > 400 ? 200 : 100;
    var top = Math.ceil(Math.max.apply(null, totals) / step) * step || step;
    var ticks = [];
    for (var t = 0; t <= top; t += step) ticks.push(t);

    var readout = el('div', { class: 'chart-readout', 'aria-live': 'polite' });
    function describe(i) {
      clearNode(readout);
      if (i == null) {
        readout.appendChild(document.createTextNode('Average ' + fmtUSD(avg, { minF: 0, maxF: 0 }) + ' in the ' + shopped.length + ' weeks with receipts. ' + (keys.length - shopped.length) + ' weeks have none.'));
        return;
      }
      var rs = (weeks[keys[i]] || []).slice().sort(byDate);
      readout.appendChild(el('strong', null, weekLabel(keys[i]) + ': '));
      readout.appendChild(document.createTextNode(rs.length
        ? fmtUSD(totals[i]) + ' (' + rs.map(function (r) { return r.store + ' ' + fmtUSD(r.total); }).join(', ') + ')'
        : 'no receipts'));
    }
    describe(null);

    var lastMonth = -1;
    var cols = keys.map(function (k, i) {
      var month = parseDate(k).getMonth();
      var tick = month !== lastMonth ? parseDate(k).toLocaleDateString(undefined, { month: 'short' }) : '';
      lastMonth = month;
      // A first month with only a few weeks has no room for its label.
      if (i === 0 && keys[3] && parseDate(keys[3]).getMonth() !== month) tick = '';
      var parts = {};
      (weeks[k] || []).forEach(function (r) {
        var s = r.store === 'Costco' || r.store === 'Publix' ? r.store : 'Other';
        parts[s] = (parts[s] || 0) + (Number(r.total) || 0);
      });
      return el('button', {
        type: 'button', class: 'week' + (totals[i] ? '' : ' none'),
        'aria-label': weekLabel(k) + ', ' + (totals[i] ? fmtUSD(totals[i]) : 'no receipts'),
        onMouseenter: function () { describe(i); }, onFocus: function () { describe(i); }, onClick: function () { describe(i); }
      }, [
        el('span', { class: 'week-stack' }, ['Other', 'Publix', 'Costco'].filter(function (s) { return parts[s]; }).map(function (s) {
          return el('span', { class: 'week-seg', style: 'height:' + (parts[s] / top * 100) + '%;background:' + storeColor(s) });
        })),
        el('span', { class: 'week-tick' }, tick)
      ]);
    });

    return el('div', null, [
      el('div', { class: 'chart-top' }, [
        readout,
        el('div', { class: 'legend' }, ['Costco', 'Publix', 'Other stores'].map(function (s) {
          return el('span', null, [el('i', { style: 'background:' + storeColor(s) }), s]);
        }))
      ]),
      el('div', { class: 'weeks', onMouseleave: function () { describe(null); } }, [
        el('div', { class: 'weeks-grid', 'aria-hidden': 'true' }, ticks.map(function (t) {
          return el('span', { style: 'bottom:' + (t / top * 100) + '%' }, el('b', null, '$' + t));
        }).concat([el('span', { class: 'avg', style: 'bottom:' + (avg / top * 100) + '%' })])),
        el('div', { class: 'weeks-bars' }, cols)
      ])
    ]);
  }

  function priceMoveList(moves) {
    var moved = moves.filter(function (m) { return Math.abs(m.change) >= 0.03; });
    var steady = moves.length - moved.length;
    if (!moves.length) return emptyNote('Buy an item three times at one store to see its price trend here.');
    var up = moved.filter(function (m) { return m.change > 0; }).sort(function (a, b) { return b.change - a.change; }).slice(0, 5);
    var down = moved.filter(function (m) { return m.change < 0; }).sort(function (a, b) { return a.change - b.change; }).slice(0, 5);
    return el('div', null, [
      el('div', { class: 'move-list' }, up.concat(down).map(function (m) {
        return el('button', { type: 'button', class: 'move', onClick: function () { openItem(m.name); } }, [
          el('span', { class: 'move-name' }, [m.name, el('small', null, m.store + ' · ' + shortDate(m.points[m.points.length - 1].date))]),
          sparkline(m.points, m.change > 0),
          el('span', { class: 'move-price' }, [priceText(m.latest, m.unit), el('small', null, 'usually ' + fmtUSD(m.usual))]),
          deltaNode(m.change)
        ]);
      })),
      steady ? el('p', { class: 'card-foot' }, plural(steady, 'other staple') + ' cost what they usually do.') : null
    ]);
  }

  function svg(tag, attrs, children) {
    var n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    (children || []).forEach(function (c) { n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  function sparkline(points, up) {
    var W = 84, H = 26, P = 4;
    var ps = points.map(function (p) { return p.price; });
    var lo = Math.min.apply(null, ps), hi = Math.max.apply(null, ps), span = hi - lo || 1;
    var t0 = parseDate(points[0].date).getTime(), t1 = parseDate(points[points.length - 1].date).getTime();
    var xy = points.map(function (p) {
      return [P + (parseDate(p.date).getTime() - t0) / (t1 - t0 || 1) * (W - 2 * P), H - P - (p.price - lo) / span * (H - 2 * P)];
    });
    var end = xy[xy.length - 1];
    return svg('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, class: 'spark', 'aria-hidden': 'true' }, [
      svg('polyline', { points: xy.map(function (p) { return p.join(','); }).join(' '), fill: 'none', stroke: 'var(--warm-stone)', 'stroke-width': 1.5, 'stroke-linejoin': 'round' }),
      svg('circle', { cx: end[0], cy: end[1], r: 3.5, fill: up ? 'var(--danger)' : 'var(--success)' })
    ]);
  }

  // ----- Grocery list -------------------------------------------------------
  // lists.js works out what to suggest. Ticks, removals and added items live in
  // this browser, per store, until a newer receipt from that store arrives.
  function groceryLists() {
    return GroceryLists.build(getLineItems().filter(function (l) { return parseDate(l.date); }).map(function (l) {
      l.date = weekdayKey(l.date);
      return l;
    }), weekdayKey(new Date()));
  }

  function loadListEdits(lists) {
    var saved;
    try { saved = JSON.parse(localStorage.getItem(LS_LIST)); } catch (_) { saved = null; }
    saved = saved || {};
    var edits = {};
    lists.forEach(function (s) {
      var e = saved[s.store] || { got: {}, removed: {}, added: [], own: [] };
      if (e.after && e.after !== s.lastVisit) {
        // That trip is done. Keep only hand-written items that were never ticked.
        e = { got: {}, removed: {}, added: [], own: e.own.filter(function (n) { return !e.got[n]; }) };
      }
      e.after = s.lastVisit;
      edits[s.store] = e;
    });
    return edits;
  }
  function saveListEdits(edits) {
    try { localStorage.setItem(LS_LIST, JSON.stringify(edits)); } catch (_) {}
  }

  // The list as it stands: suggestions, minus removals, plus anything added.
  function currentList(s, e) {
    var on = s.likely.concat(s.possible.filter(function (i) { return e.added.indexOf(i.name) >= 0; }))
      .filter(function (i) { return !e.removed[i.name]; });
    var own = e.own.map(function (n) { return { name: n, own: true }; });
    var maybe = s.possible.filter(function (i) { return e.added.indexOf(i.name) < 0; });
    return { on: on.concat(own), maybe: maybe };
  }

  function qtyText(i) {
    return i.own ? '' : i.unit === 'lb' ? fmtNum(i.qty, 1) + ' lb' : i.qty > 1 ? '× ' + i.qty : '';
  }
  function whyText(i) {
    var same = i.product.toLowerCase() === i.name.toLowerCase();
    return (same ? '' : i.product + ' · ') + i.hits + ' of last ' + i.of + ' trips · bought ' + shortDate(i.lastDate);
  }

  // Another store on this page that usually charges at least 10% less by weight
  // or count for the same product. Needs a known size at both (pack-sizes.js).
  function cheaperStore(i, series, stores) {
    var prices = series.filter(function (s) { return s.name === i.product && stores.indexOf(s.store) >= 0; })
      .map(storePrice).filter(function (p) { return p.basis; });
    var here = prices.filter(function (p) { return p.store === i.store; })[0];
    if (!here) return null;
    var best = prices.filter(function (p) { return p.basis === here.basis; }).sort(function (a, b) { return a.per - b.per; })[0];
    return best.store !== i.store && best.per <= here.per * 0.9 ? best.store : null;
  }

  function cheaperNote(i) {
    return i.cheaper ? el('small', { class: 'cheaper' }, 'Usually cheaper at ' + i.cheaper + ' for the amount you get') : null;
  }

  function listAsText(lists, edits) {
    return lists.map(function (s) {
      var e = edits[s.store];
      var left = currentList(s, e).on.filter(function (i) { return !e.got[i.name]; });
      return left.length ? s.store + '\n' + left.map(function (i) { return '- ' + i.name + (qtyText(i) ? ' ' + qtyText(i) : ''); }).join('\n') : '';
    }).filter(Boolean).join('\n\n');
  }

  function shareList(lists, edits) {
    var text = listAsText(lists, edits);
    if (!text) { toast('Nothing left on the list.'); return; }
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      navigator.share({ title: 'Grocery list', text: text }).catch(function () {});
      return;
    }
    navigator.clipboard.writeText(text)
      .then(function () { toast('List copied.', 'success'); })
      .catch(function () { toast('This browser would not copy the list.', 'error'); });
  }

  function renderList() {
    var lists = groceryLists();
    var edits = loadListEdits(lists);
    var series = priceSeries(getLineItems());
    var names = lists.map(function (s) { return s.store; });
    lists.forEach(function (s) {
      s.likely.concat(s.possible).forEach(function (i) { i.cheaper = cheaperStore(i, series, names); });
    });
    var wrap = el('div', { class: 'grid-2 even' });
    function save() { saveListEdits(edits); }
    function draw() {
      save();
      clearNode(wrap);
      lists.forEach(function (s) { wrap.appendChild(storeList(s, edits[s.store], save, draw)); });
    }
    draw();
    return el('div', null, [
      viewHeader('Grocery list', 'What you usually buy on each trip and haven’t just bought.',
        lists.length ? el('button', { type: 'button', class: 'btn-primary', onClick: function () { shareList(lists, edits); } }, 'Share list') : null),
      lists.length ? wrap : emptyNote('A store gets a list once you have five trips there.')
    ]);
  }

  function storeList(s, e, save, redraw) {
    var now = currentList(s, e);
    var sub = el('div', { class: 'card-sub' });
    function count() {
      var left = now.on.filter(function (i) { return !e.got[i.name]; });
      sub.textContent = left.length
        ? left.length + ' to get, about ' + fmtUSD(sum(left, function (i) { return i.cost || 0; }), { minF: 0, maxF: 0 }) + ' before tax'
        : 'All done';
    }
    count();

    var rows = now.on.map(function (i) {
      var box = el('input', { type: 'checkbox' });
      box.checked = !!e.got[i.name];
      var row = el('div', { class: 'list-row' + (box.checked ? ' got' : '') }, [
        el('label', null, [
          box,
          el('span', { class: 'move-name' }, [i.name, qtyText(i) ? el('b', null, ' ' + qtyText(i)) : null, el('small', null, i.own ? 'Added by you' : whyText(i)), cheaperNote(i)]),
          el('span', { class: 'move-price' }, i.own ? '' : fmtUSD(i.cost))
        ]),
        el('button', { type: 'button', class: 'list-x', 'aria-label': 'Remove ' + i.name, onClick: function () {
          var a = e.added.indexOf(i.name);
          delete e.got[i.name];
          if (i.own) e.own.splice(e.own.indexOf(i.name), 1);
          else if (a >= 0) e.added.splice(a, 1);
          else e.removed[i.name] = true;
          redraw();
        } }, '×')
      ]);
      box.addEventListener('change', function () {
        if (box.checked) e.got[i.name] = true; else delete e.got[i.name];
        row.classList.toggle('got', box.checked);
        save();
        count();
      });
      return row;
    });

    var input = el('input', { type: 'text', placeholder: 'Add an item', 'aria-label': 'Add an item to the ' + s.store + ' list' });
    var form = el('form', { class: 'list-add', onSubmit: function (ev) {
      ev.preventDefault();
      var n = input.value.trim();
      if (!n) return;
      var taken = now.on.some(function (i) { return i.name.toLowerCase() === n.toLowerCase(); });
      if (taken) { toast(n + ' is already on the list.'); return; }
      e.own.push(n);
      redraw();
    } }, [input, el('button', { type: 'submit' }, 'Add')]);

    var gone = Object.keys(e.removed).length;
    return el('section', { class: 'card' }, [
      el('div', { class: 'card-header' }, [el('h2', { class: 'card-title' }, s.store), sub])
    ].concat(rows, [
      form,
      gone ? el('button', { type: 'button', class: 'link', onClick: function () { e.removed = {}; redraw(); } }, 'Put back ' + plural(gone, 'removed item')) : null,
      now.maybe.length ? el('h3', { class: 'sub-title' }, 'Check at home first') : null
    ], now.maybe.map(function (i) {
      return el('div', { class: 'list-row maybe' }, [
        el('span', { class: 'move-name' }, [i.name, el('small', null, whyText(i)), cheaperNote(i)]),
        el('button', { type: 'button', 'aria-label': 'Add ' + i.name, onClick: function () { e.added.push(i.name); redraw(); } }, 'Add')
      ]);
    })));
  }

  // Dashboard summary of the same list, so the two never disagree.
  function listCard() {
    var lists = groceryLists();
    var edits = loadListEdits(lists);
    var rows = lists.map(function (s) {
      var e = edits[s.store];
      return { store: s.store, left: currentList(s, e).on.filter(function (i) { return !e.got[i.name]; }) };
    }).filter(function (r) { return r.left.length; });
    return el('div', null, rows.map(function (r) {
      return el('div', { class: 'list-summary' }, [
        el('strong', null, [el('i', { class: 'store-dot', style: 'background:' + storeColor(r.store) }), r.store]),
        el('p', null, r.left.map(function (i) { return i.name; }).join(', '))
      ]);
    }).concat([
      rows.length ? null : emptyNote('Nothing on the list right now.'),
      el('button', { type: 'button', class: 'btn-primary', onClick: function () { setView('list'); } }, 'Open the list')
    ]));
  }

  // ----- Stores -------------------------------------------------------------
  function renderStores() {
    var items = getLineItems();
    var receipts = state.data.receipts || [];
    var trips = groupBy(receipts, function (r) { return r.store || 'Unknown'; });
    var lines = groupBy(items, function (l) { return l.store || 'Unknown'; });
    var paid = function (r) { return Number(r.total) || 0; };
    var names = Object.keys(trips).sort(function (a, b) { return sum(trips[b], paid) - sum(trips[a], paid); });
    var regular = names.filter(function (n) { return trips[n].length >= 3; });
    var rare = names.filter(function (n) { return trips[n].length < 3; });

    return el('div', null, [
      viewHeader('Stores', 'What you buy where, and how prices compare. All time.'),
      el('div', { class: 'grid-2 even' }, regular.map(function (n) {
        var total = sum(trips[n], paid);
        var its = groupBy(lines[n] || [], function (l) { return l.normalized_name; });
        var topItems = Object.keys(its).map(function (k) {
          return { name: k, times: Object.keys(groupBy(its[k], function (l) { return l.receipt_id; })).length, spent: sum(its[k], function (l) { return l.line_total; }) };
        }).sort(function (a, b) { return b.spent - a.spent; }).slice(0, 8);
        return card(n, fmtUSD(total, { minF: 0, maxF: 0 }) + ' over ' + plural(trips[n].length, 'trip') + ', ' + fmtUSD(total / trips[n].length, { minF: 0, maxF: 0 }) + ' average', [
          barList(categoryRows(lines[n] || []).slice(0, 5).map(function (c) { return { name: c.name, value: c.value, color: storeColor(n) }; })),
          el('h3', { class: 'sub-title' }, 'Most spent on'),
          el('table', { class: 'data compact' }, [
            el('thead', null, el('tr', null, [el('th', null, 'Item'), el('th', { class: 'num' }, 'Trips'), el('th', { class: 'num' }, 'Spent')])),
            el('tbody', null, topItems.map(function (i) {
              return el('tr', null, [el('td', null, itemLink(i.name)), el('td', { class: 'num' }, String(i.times)), el('td', { class: 'num' }, fmtUSD(i.spent))]);
            }))
          ])
        ]);
      })),
      rare.length ? card('Occasional stores', null, barList(rare.map(function (n) {
        return { name: n, value: sum(trips[n], paid), color: storeColor(n), note: plural(trips[n].length, 'trip') };
      }))) : null,
      card('Same item, different store', 'Your usual price at each store, by the pound', compareTable(items))
    ]);
  }

  function itemLink(name) {
    return el('button', { type: 'button', class: 'link', onClick: function () { openItem(name); } }, name);
  }

  function sizeText(size) {
    if (size.ct) return size.ct + ' ct';
    return size.oz >= 32 && size.oz % 4 === 0 ? size.oz / 16 + ' lb' : size.oz + ' oz';
  }

  // One store's usual price for an item, brought to a common measure (per pound
  // or per piece) when the pack size is known. See pack-sizes.js.
  function storePrice(s) {
    var size = s.unit === 'lb' ? null : ((window.PACK_SIZES || {})[s.name] || {})[s.store];
    var price = median(s.points.map(function (p) { return p.price; }));
    return {
      store: s.store, spent: s.spent, size: size, price: price, unit: s.unit,
      basis: s.unit === 'lb' || (size && size.oz) ? 'lb' : size ? 'each' : null,
      per: s.unit === 'lb' ? price : size ? price / (size.oz ? size.oz / 16 : size.ct) : null
    };
  }

  function compareTable(items) {
    var groups = groupBy(priceSeries(items), function (s) { return s.name; });
    var fair = [], missing = [];
    Object.keys(groups).forEach(function (n) {
      // keep the most-bought unit for each store
      var stores = groupBy(groups[n], function (s) { return s.store; });
      var list = Object.keys(stores).map(function (k) {
        return storePrice(stores[k].sort(function (a, b) { return b.points.length - a.points.length; })[0]);
      });
      if (list.length < 2) return;
      var known = list.filter(function (p) { return p.basis && p.basis === (list.filter(function (q) { return q.basis; })[0] || {}).basis; });
      var unknown = list.filter(function (p) { return known.indexOf(p) < 0; });
      if (known.length > 1) {
        known.sort(function (a, b) { return a.per - b.per; });
        fair.push({ name: n, list: known, spent: sum(list, function (p) { return p.spent; }) });
      }
      if (unknown.length) missing.push(n + ' (' + unknown.map(function (p) { return p.store; }).join(', ') + ')');
    });
    if (!fair.length && !missing.length) return emptyNote('Buy the same item at two stores to compare it here.');
    fair.sort(function (a, b) { return b.spent - a.spent; });
    return el('div', null, [
      el('table', { class: 'data compact' }, [
        el('thead', null, el('tr', null, [el('th', null, 'Item'), el('th', null, 'Usual price'), el('th', null, 'Cheaper')])),
        el('tbody', null, fair.map(function (r) {
          var lo = r.list[0], hi = r.list[r.list.length - 1];
          var gap = Math.round((1 - lo.per / hi.per) * 100);
          var assumed = r.list.some(function (p) { return p.size && p.size.from === 'typical'; });
          return el('tr', null, [
            el('td', null, itemLink(r.name)),
            el('td', null, r.list.map(function (p) {
              return el('div', { class: 'price-line' }, [
                p.store + ' ' + fmtUSD(p.per) + (p.basis === 'lb' ? '/lb' : ' each'),
                p.size ? el('span', { class: 'muted' }, ' ' + fmtUSD(p.price) + ' for ' + sizeText(p.size)) : null
              ]);
            })),
            el('td', null, [
              gap < 3 ? 'About the same' : lo.store + ' by ' + gap + '%',
              assumed ? el('div', { class: 'muted' }, 'size assumed') : null
            ])
          ]);
        }))
      ]),
      el('p', { class: 'card-foot' }, 'Free BOGO items are not counted, so a BOGO week can beat the usual price.'),
      missing.length ? el('p', { class: 'card-foot' }, 'Still need a pack size: ' + missing.join('; ') + '.') : null
    ]);
  }

  // ----- Categories ---------------------------------------------------------
  function renderCategories() {
    var li = ranged(getLineItems());
    var rows = categoryRows(li.now, li.before);
    var total = sum(rows, function (r) { return r.value; });
    var max = rows.length ? rows[0].value : 1;
    return el('div', null, [
      viewHeader('Categories', 'Before tax. Open a category to see what drives it.', rangeToggle()),
      rows.length ? el('section', { class: 'card flush' }, rows.map(function (c) {
        return disclosure('cat', c.name, [
          el('span', { class: 'cat-name' }, c.name),
          el('span', { class: 'cat-bar' }, el('span', { class: 'bar-fill', style: 'width:' + Math.max(0, c.value / max * 100) + '%;background:var(--brackish)' })),
          el('span', { class: 'cat-share' }, Math.round(c.value / total * 100) + '%'),
          el('span', { class: 'cat-total' }, fmtUSD(c.value, { minF: 0, maxF: 0 })),
          el('span', { class: 'cat-delta' }, c.delta)
        ], function () {
          var its = groupBy(c.items, function (l) { return l.normalized_name; });
          var top = Object.keys(its).map(function (k) { return { name: k, n: its[k].length, t: sum(its[k], function (l) { return l.line_total; }) }; })
            .sort(function (a, b) { return b.t - a.t; }).slice(0, 10);
          return el('table', { class: 'data compact' }, [
            el('thead', null, el('tr', null, [el('th', null, 'Item'), el('th', { class: 'num' }, 'Bought'), el('th', { class: 'num' }, 'Spent')])),
            el('tbody', null, top.map(function (i) {
              return el('tr', null, [el('td', null, itemLink(i.name)), el('td', { class: 'num' }, String(i.n)), el('td', { class: 'num' }, fmtUSD(i.t))]);
            }))
          ]);
        });
      })) : emptyNote('No receipts in this period.')
    ]);
  }

  // Native <details> whose body is built the first time it opens.
  function disclosure(cls, key, summary, build, open) {
    var d = el('details', { class: 'fold ' + cls }, el('summary', null, summary));
    var built = false;
    function fill() { if (!built) { built = true; d.appendChild(el('div', { class: 'fold-body' }, build())); } }
    d.addEventListener('toggle', function () { if (d.open) fill(); });
    if (open) { fill(); d.open = true; }
    return d;
  }

  // ----- Items --------------------------------------------------------------
  function openItem(name) {
    state.itemQuery = name;
    state.itemScope = 'all';
    state.openItem = name;
    setView('items');
  }

  function renderItems() {
    var items = getLineItems();
    var groups = groupBy(items, function (l) { return l.normalized_name || '(unnamed)'; });
    var all = Object.keys(groups).map(function (n) {
      var lines = groups[n].slice().sort(byDate);
      var priced = lines.filter(function (l) { return priceFor(l) > 0.001; });
      var last = priced[priced.length - 1];
      return {
        name: n, category: lines[0].category, lines: lines, last: last,
        times: Object.keys(groupBy(lines, function (l) { return l.receipt_id; })).length,
        spent: sum(lines, function (l) { return l.line_total; }),
        lastDate: parseDate(lines[lines.length - 1].date) || new Date(0)
      };
    });
    var limit = 50;
    var search = el('input', { type: 'text', id: 'item-search', placeholder: 'Search items', 'aria-label': 'Search items', value: state.itemQuery || '' });
    var sort = el('select', { 'aria-label': 'Sort by' }, [['spent', 'Most spent'], ['times', 'Most often'], ['recent', 'Most recent'], ['name', 'A to Z']].map(function (o) {
      return el('option', { value: o[0] }, o[1]);
    }));
    sort.value = state.itemSort;
    var scopeWrap = el('div'), list = el('section', { class: 'card flush' }), count = el('div', { class: 'view-sub' });

    function draw() {
      clearNode(scopeWrap);
      scopeWrap.appendChild(segmented([{ value: 'staples', label: 'Staples' }, { value: 'all', label: 'All' }], state.itemScope, function (v) {
        state.itemScope = v; limit = 50; draw();
      }, 'Which items'));
      var q = (state.itemQuery || '').toLowerCase().trim();
      var rows = all.filter(function (r) {
        return (state.itemScope === 'all' || r.times >= STAPLE_MIN) &&
          (!q || r.name.toLowerCase().indexOf(q) >= 0 || r.category.toLowerCase().indexOf(q) >= 0);
      });
      rows.sort({
        spent: function (a, b) { return b.spent - a.spent; }, times: function (a, b) { return b.times - a.times; },
        recent: function (a, b) { return b.lastDate - a.lastDate; }, name: function (a, b) { return a.name.localeCompare(b.name); }
      }[state.itemSort]);
      count.textContent = rows.length + ' of ' + all.length + ' items' + (state.itemScope === 'staples' ? ', bought on ' + STAPLE_MIN + ' or more trips' : '');
      clearNode(list);
      if (!rows.length) {
        list.appendChild(el('div', { class: 'empty-body', style: 'padding:30px 20px;' }, state.itemScope === 'staples' ? 'No staples match. Try All.' : 'No items match.'));
        return;
      }
      rows.slice(0, limit).forEach(function (r) {
        list.appendChild(disclosure('item', r.name, [
          el('span', { class: 'item-name' }, [r.name, el('small', null, r.category + ' · ' + plural(r.times, 'trip') + ' · last ' + shortDate(r.lastDate))]),
          el('span', { class: 'item-price' }, [r.last ? priceText(priceFor(r.last), unitClass(r.last.unit)) : '—', el('small', null, 'last price')]),
          el('span', { class: 'item-price' }, [fmtUSD(r.spent), el('small', null, 'total')])
        ], function () { return itemDetail(r); }, state.openItem === r.name));
      });
      state.openItem = null;
      if (rows.length > limit) list.appendChild(el('button', { type: 'button', class: 'more', onClick: function () { limit += 100; draw(); } }, 'Show more (' + (rows.length - limit) + ' left)'));
    }
    search.addEventListener('input', function () { state.itemQuery = search.value; limit = 50; draw(); });
    sort.addEventListener('change', function () { state.itemSort = sort.value; draw(); });
    draw();
    return el('div', null, [
      el('div', { class: 'view-header' }, [
        el('div', null, [el('h1', { class: 'view-title' }, 'Items'), count]),
        el('div', { class: 'view-controls' }, [search, sort, scopeWrap])
      ]),
      list
    ]);
  }

  function itemDetail(r) {
    var series = priceSeries(r.lines);
    var units = groupBy(series, function (s) { return s.unit; });
    var charts = Object.keys(units).filter(function (u) { return units[u].some(function (s) { return s.points.length > 1; }); })
      .map(function (u) { return priceChart(units[u], u); });
    return el('div', null, charts.concat([
      series.some(function (s) { return s.byWeight; }) ? el('p', { class: 'card-foot' }, 'This is priced by weight, so the pack price changes from trip to trip.') : null,
      el('table', { class: 'data compact' }, [
        el('thead', null, el('tr', null, [el('th', null, 'Date'), el('th', null, 'Store'), el('th', { class: 'num' }, 'Qty'), el('th', { class: 'num' }, 'Price'), el('th', { class: 'num' }, 'Paid')])),
        el('tbody', null, r.lines.slice().reverse().map(function (l) {
          var lb = unitClass(l.unit) === 'lb';
          return el('tr', null, [
            el('td', null, fmtDate(l.date)), el('td', null, l.store),
            el('td', { class: 'num' }, fmtNum(l.qty) + (lb ? ' lb' : '')),
            el('td', { class: 'num' }, l.line_total <= 0 ? 'Free' : priceText(priceFor(l), unitClass(l.unit))),
            el('td', { class: 'num' }, fmtUSD(l.line_total))
          ]);
        }))
      ])
    ]));
  }

  // Price over time, one line per store.
  function priceChart(series, unit) {
    var W = window.innerWidth < 700 ? 330 : 720, H = 190, L = 46, R = 74, T = 14, B = 26;
    var pts = series.reduce(function (a, s) { return a.concat(s.points); }, []);
    var prices = pts.map(function (p) { return p.price; });
    var times = pts.map(function (p) { return parseDate(p.date).getTime(); });
    var lo = Math.min.apply(null, prices), hi = Math.max.apply(null, prices);
    var pad = (hi - lo) * 0.2 || hi * 0.15;
    lo = Math.max(0, lo - pad); hi += pad;
    var t0 = Math.min.apply(null, times), t1 = Math.max.apply(null, times);
    var x = function (t) { return L + (t - t0) / (t1 - t0 || 1) * (W - L - R); };
    var y = function (p) { return T + (hi - p) / (hi - lo) * (H - T - B); };
    var kids = [];
    [lo, (lo + hi) / 2, hi].forEach(function (v) {
      kids.push(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--rule)' }));
      kids.push(svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, [fmtUSD(v)]));
    });
    kids.push(svg('text', { x: L, y: H - 6 }, [shortDate(new Date(t0))]));
    kids.push(svg('text', { x: W - R, y: H - 6, 'text-anchor': 'end' }, [shortDate(new Date(t1))]));
    var used = [];
    series.forEach(function (s) {
      var xy = s.points.map(function (p) { return [x(parseDate(p.date).getTime()), y(p.price)]; });
      kids.push(svg('polyline', { points: xy.map(function (p) { return p.join(','); }).join(' '), fill: 'none', stroke: storeColor(s.store), 'stroke-width': 2, 'stroke-linejoin': 'round' }));
      s.points.forEach(function (p, i) {
        kids.push(svg('circle', { cx: xy[i][0], cy: xy[i][1], r: 4, fill: storeColor(s.store), stroke: 'var(--parchment)', 'stroke-width': 2 }, [
          svg('title', {}, [s.store + ', ' + fmtDate(p.date) + ': ' + priceText(p.price, unit)])
        ]));
      });
      var end = xy[xy.length - 1], ly = end[1] + 4;
      while (used.some(function (u) { return Math.abs(u - ly) < 14; })) ly += 14;
      used.push(ly);
      kids.push(svg('text', { x: W - R + 8, y: ly, class: 'end-label' }, [s.store]));
    });
    return el('div', { class: 'price-chart' }, [
      el('div', { class: 'card-sub' }, unit === 'lb' ? 'Price per pound' : 'Price per pack or piece'),
      svg('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Price history, listed in the table below' }, kids)
    ]);
  }

  // ----- Receipts -----------------------------------------------------------
  function renderReceipts() {
    var receipts = (state.data.receipts || []).slice().sort(function (a, b) { return byDate(b, a); });
    var lines = groupBy(getLineItems(), function (l) { return l.receipt_id; });
    var flags = {};
    (state.data.flaggedrows || []).forEach(function (f) { if (!f.resolved_at) flags[f.row_id] = true; });
    var months = groupBy(receipts, function (r) { return weekdayKey(r.date).slice(0, 7); });
    return el('div', null, [
      viewHeader('Receipts', 'Open one to see its items. Flag a line to mark it for review in your Sheet.')
    ].concat(Object.keys(months).sort().reverse().map(function (m) {
      var rs = months[m];
      return el('section', { class: 'card flush' }, [
        el('div', { class: 'month-head' }, [
          el('h2', { class: 'card-title' }, parseDate(m + '-01').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
          el('span', null, plural(rs.length, 'receipt') + ', ' + fmtUSD(sum(rs, function (r) { return Number(r.total) || 0; })))
        ])
      ].concat(rs.map(function (r) { return receiptRow(r, lines[r.id] || [], flags); })));
    })));
  }

  function receiptRow(r, lines, flags) {
    var itemSum = sum(lines, function (l) { return l.line_total; });
    var off = Math.min(Math.abs(itemSum - Number(r.subtotal)), Math.abs(itemSum - Number(r.total)));
    return disclosure('receipt', r.id, [
      el('i', { class: 'store-dot', style: 'background:' + storeColor(r.store) }),
      el('span', { class: 'item-name' }, [r.store || 'Unknown store', el('small', null, shortDate(r.date) + ' · ' + plural(lines.length, 'line'))]),
      off > 1 ? el('span', { class: 'pill warning' }, 'Check total') : null,
      el('span', { class: 'item-price' }, fmtUSD(r.total))
    ], function () {
      return el('div', null, [
        r.notes ? el('p', { class: 'card-foot' }, r.notes) : null,
        off > 1 ? el('p', { class: 'card-foot' }, 'The items add up to ' + fmtUSD(itemSum) + ', but the receipt subtotal is ' + fmtUSD(r.subtotal) + '.') : null,
        el('table', { class: 'data compact' }, [
          el('thead', null, el('tr', null, [el('th', null, 'Item'), el('th', { class: 'num' }, 'Qty'), el('th', { class: 'num' }, 'Paid'), el('th', null, '')])),
          el('tbody', null, lines.map(function (l) {
            return el('tr', null, [
              el('td', null, [itemLink(l.normalized_name), l.raw_name !== l.normalized_name ? el('small', { class: 'raw' }, l.raw_name) : null]),
              el('td', { class: 'num' }, fmtNum(l.qty) + (unitClass(l.unit) === 'lb' ? ' lb' : '')),
              el('td', { class: 'num' }, fmtUSD(l.line_total)),
              el('td', { class: 'num' }, flagButton(l, flags))
            ]);
          }))
        ])
      ]);
    });
  }

  function flagButton(li, flags) {
    var btn = el('button', { type: 'button', class: 'flag-btn' + (flags[li.id] ? ' flagged' : ''), onClick: function () {
      if (flags[li.id]) return;
      btn.disabled = true;
      postOp('flagRow', { table: 'LineItems', row_id: li.id, reason: 'flagged from dashboard' })
        .then(function () {
          flags[li.id] = true;
          btn.disabled = false;
          btn.classList.add('flagged');
          btn.textContent = 'Flagged';
          toast('Flagged for review.', 'success');
        })
        .catch(function (err) {
          btn.disabled = false;
          toast('Flag failed: ' + err.message, 'error');
        });
    } }, flags[li.id] ? 'Flagged' : 'Flag');
    return btn;
  }

  // ----- Boot ---------------------------------------------------------------
  function init() {
    loadSettings();
    // Sidebar wiring
    $$('.nav-link').forEach(function (n) {
      n.addEventListener('click', function () {
        if (n.dataset.view === 'items') { state.itemQuery = ''; state.itemScope = 'staples'; }
        setView(n.dataset.view);
      });
    });
    $('#sync-meta').addEventListener('click', openSyncModal);
    $('#pull-btn').addEventListener('click', function () { pull(); });

    setView('dashboard');
    renderSyncStatus();

    if (state.syncUrl) {
      pull();
    } else {
      // First run — encourage sync setup
      renderView();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
