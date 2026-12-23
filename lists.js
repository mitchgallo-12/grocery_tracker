/* ==========================================================================
   Grocery Tracker: lists.js
   Works out the next grocery list from past receipts. No DOM in here, so the
   same list can later feed something other than this page (an order, a reminder).
   ========================================================================== */

(function (root) {
  'use strict';

  var DAY = 24 * 60 * 60 * 1000;
  var VISITS = 10;            // how many recent trips to a store count
  var HALF_LIFE = 5;          // a trip this many trips back counts half as much
  var LIKELY = 0.4;           // weighted share of trips that puts an item on the list
  var POSSIBLE = 0.25;        // share that makes it worth a check at home
  var MIN_TIMES = 3;
  var MIN_VISITS = 5;         // trips before a store gets its own list
  var STORE_ACTIVE_DAYS = 90;

  // Receipts name the exact product, but a list needs "Eggs", whichever carton
  // was bought last time. First match wins. Anything unmatched keeps its name.
  var NEEDS = [
    ['Sushi', /sushi/],
    ['Coffee creamer', /\bcreamer\b/],
    ['Chobani Flips', /chobani|greek yogurt, s'mores/],
    ['Greek yogurt', /greek yogurt|skyr|oikos/],
    ['Eggs', /\beggs\b/],
    ['Protein shakes', /protein (shake|drink)/],
    ['Steak', /steak(?! seasoning)|tri-tip|flap meat|top cap/],
    ['Ground beef', /ground beef/],
    ['Prepared chicken', /oven-roasted|rotisserie|chicken, herb/],
    ['Chicken, raw', /chicken (thigh|breast(?! bites)|tenderloin|cutlet)|boneless chicken/],
    ['Sausage', /sausage/],
    ['Pork, raw', /\bpork\b|\bribs\b/],
    ['Grapes', /grapes/],
    ['Strawberries', /^strawberries/],
    ['Blueberries', /^blueberries/],
    ['Raspberries', /^raspberries/],
    ['Bananas', /^bananas/],
    ['Mangoes', /^(organic )?mango( \(|, yellow|$)/],
    ['Sweet potatoes', /^sweet potato(?!.*fries)/],
    ['Asparagus', /^asparagus/],
    ['Kale', /^kale/],
    ['Spring mix', /spring (spinach )?mix/],
    ['Sweet or yellow onions', /^onions, (sweet|yellow)/],
    ['Red onions', /^onions, red/],
    ['Peppers, sweet or bell', /bell pepper|sweet pepper|lollipop pepper/],
    ['Mushrooms', /mushroom|portabella/],
    ['Cucumbers', /^cucumber/],
    ['Tomatoes, fresh', /tomatoes(?!, diced)/],
    ['Celery', /^celery( hearts)?$/],
    ['Canned chickpeas', /chick ?peas?(?! pasta)|garbanzo/],
    ['Broth or stock', /\b(broth|stock)\b/],
    ['Coconut water', /coconut water/],
    ['Kombucha', /kombucha/],
    ['Wraps', /\bwraps?\b/],
    ['Coffee', /\bcoffee\b(?!.*filter)/],
    ['Pasta sauce', /pasta sauce|spaghetti sauce|lafamiglia/],
    ['Pasta', /^pasta,|rummo|ravioli|\bpasta$/],
    ['Quinoa', /quinoa/],
    ['Sun Cruiser', /sun cruiser/]
  ];

  function needFor(name) {
    var n = String(name).toLowerCase();
    for (var i = 0; i < NEEDS.length; i++) if (NEEDS[i][1].test(n)) return NEEDS[i][0];
    return String(name).charAt(0).toUpperCase() + String(name).slice(1);
  }

  function toDate(s) {
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function days(a, b) { return Math.round((toDate(b) - toDate(a)) / DAY); }
  function median(nums) {
    var s = nums.slice().sort(function (a, b) { return a - b; }), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function unique(list) { return list.filter(function (x, i) { return list.indexOf(x) === i; }); }
  function group(list, f) {
    var by = {};
    list.forEach(function (x) { var k = f(x); (by[k] = by[k] || []).push(x); });
    return by;
  }

  // Share of recent trips to the store that included the item, newest trips first.
  function share(visits, bought) {
    var got = 0, all = 0;
    visits.slice(-VISITS).reverse().forEach(function (d, i) {
      var w = Math.pow(0.5, i / HALF_LIFE);
      all += w;
      if (bought.indexOf(d) >= 0) got += w;
    });
    return all ? got / all : 0;
  }

  // How much to buy and what it should cost, from the last few times at this store.
  function usual(lines) {
    var trips = group(lines, function (l) { return l.date; });
    var recent = Object.keys(trips).sort().slice(-5).map(function (d) { return trips[d]; });
    var isLb = function (l) { return String(l.unit).toLowerCase() === 'lb'; };
    var last = recent[recent.length - 1];
    var lb = isLb(last[last.length - 1]);
    var qtys = recent.map(function (ls) {
      return ls.filter(function (l) { return isLb(l) === lb; }).reduce(function (t, l) { return t + (Number(l.qty) || 0); }, 0);
    }).filter(function (q) { return q > 0; });
    var qty = qtys.length ? median(qtys) : 1;
    return {
      unit: lb ? 'lb' : 'each',
      qty: lb ? Math.max(0.5, Math.round(qty * 2) / 2) : Math.max(1, Math.round(qty)),
      cost: median(recent.map(function (ls) { return ls.reduce(function (t, l) { return t + (Number(l.line_total) || 0); }, 0); }))
    };
  }

  /**
   * lines: line items with date, store, normalized_name, category, qty, unit, line_total
   * today: 'YYYY-MM-DD'
   * Returns [{ store, lastVisit, visits, likely: [item], possible: [item] }]
   */
  function build(lines, today) {
    lines = lines.filter(function (l) { return toDate(l.date) && l.date <= today; });
    var stores = group(lines, function (l) { return l.store; });
    var lists = Object.keys(stores).map(function (s) {
      var visits = unique(stores[s].map(function (l) { return l.date; })).sort();
      return { store: s, visits: visits, lastVisit: visits[visits.length - 1], likely: [], possible: [] };
    }).filter(function (s) {
      return s.visits.length >= MIN_VISITS && days(s.lastVisit, today) <= STORE_ACTIVE_DAYS;
    }).sort(function (a, b) { return b.visits.length - a.visits.length || (a.store < b.store ? -1 : 1); });

    var needs = group(lines, function (l) { return needFor(l.normalized_name); });
    Object.keys(needs).forEach(function (name) {
      var all = needs[name].slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
      var dates = unique(all.map(function (l) { return l.date; }));
      if (dates.length < 2) return;
      var gap = median(dates.slice(1).map(function (d, i) { return days(dates[i], d); }));
      var since = days(dates[dates.length - 1], today);
      if (since < gap * 0.5) return;       // bought recently, probably still have it

      // One store per item: the one whose trips include it most often.
      var best = null;
      lists.forEach(function (s) {
        var here = all.filter(function (l) { return l.store === s.store; });
        if (!here.length) return;
        var bought = unique(here.map(function (l) { return l.date; }));
        var score = share(s.visits, bought);
        if (!best || score > best.score) best = { list: s, here: here, bought: bought, score: score };
      });
      if (!best) return;

      var kind = null;
      if (best.bought.length >= MIN_TIMES && best.score >= LIKELY) kind = 'likely';
      else if (best.bought.length >= MIN_TIMES && best.score >= POSSIBLE) kind = 'possible';
      // Paper towels and the like: rare, so judged by time since the last pack.
      else if (/^(Household|Personal Care)$/.test(all[0].category) && since >= gap * 0.85 && since <= gap * 1.5) kind = 'possible';
      if (!kind) return;

      var u = usual(best.here), last = best.here[best.here.length - 1];
      var recent = best.list.visits.slice(-VISITS);
      best.list[kind].push({
        name: name, store: best.list.store, category: last.category,
        product: last.normalized_name, lastDate: dates[dates.length - 1],
        qty: u.qty, unit: u.unit, cost: u.cost, gap: Math.round(gap), score: best.score,
        hits: recent.filter(function (d) { return best.bought.indexOf(d) >= 0; }).length, of: recent.length
      });
    });
    lists.forEach(function (s) {
      ['likely', 'possible'].forEach(function (k) { s[k].sort(function (a, b) { return b.score - a.score || (a.name < b.name ? -1 : 1); }); });
      s.visits = s.visits.length;
    });
    return lists;
  }

  var api = { build: build, needFor: needFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GroceryLists = api;
})(this);
