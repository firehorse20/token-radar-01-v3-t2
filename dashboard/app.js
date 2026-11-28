// Token Radar v3 — page logic. Data arrives as window.RADAR_DATA (z-data.js).
// No network: every filter, sort and detail view runs on the snapshot data
// already in the page. Click a row for its value breakdown and farm plan.
(function () {
  'use strict';
  var D = window.RADAR_DATA;
  if (!D) { document.getElementById('rows').innerHTML = '<tr><td colspan="8" class="empty">Data failed to load (z-data.js missing). Run main.ts to generate it.</td></tr>'; return; }
  var rows = D.rows;

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  var money = function (n) { return '$' + Math.round(n).toLocaleString('en-US'); };
  var short = function (n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n);
  };
  var age = function (d) {
    if (d === null || d === undefined) return '—';
    if (d < 90) return d + 'd';
    if (d < 365) return Math.round(d / 30) + 'mo';
    return (d / 365).toFixed(1) + 'y';
  };

  // Header + stats.
  $('meta').textContent = 'Snapshot ' + D.generated_from.as_of + '\n' + D.generated_from.source +
    '\nFloor $' + D.generated_from.floor_usd.toLocaleString('en-US');
  $('asof').textContent = D.generated_from.as_of;
  var pre = rows.filter(function (r) { return r.token_status === 'pre-token'; });
  var watch = rows.filter(function (r) { return r.on_watchlist; });
  $('stats').innerHTML =
    stat(rows.length, 'protocols ranked') +
    stat(pre.length, 'pre-token') +
    stat(watch.length, 'on the watchlist') +
    stat(short(D.total_implied_value_usd), 'total implied value') +
    stat(short(rows[0].implied_value_usd), 'top implied value');
  function stat(v, label) { return '<div class="stat"><b>' + esc(v) + '</b><span>' + esc(label) + '</span></div>'; }

  // Filter option lists, built from the data (not a hardcoded list).
  var cats = {}, chains = {};
  rows.forEach(function (r) { if (r.category) cats[r.category] = 1; r.chains.forEach(function (c) { chains[c] = 1; }); });
  Object.keys(cats).sort().forEach(function (c) { $('cat').appendChild(opt(c, c)); });
  Object.keys(chains).sort().forEach(function (c) { $('chain').appendChild(opt(c, c)); });
  function opt(v, t) { var o = document.createElement('option'); o.value = v; o.textContent = t; return o; }

  var selected = null;

  function filtered() {
    var q = $('q').value.trim().toLowerCase();
    var cat = $('cat').value, ch = $('chain').value, st = $('status').value;
    var list = rows.filter(function (r) {
      if (st === 'pre' && r.token_status !== 'pre-token') return false;
      if (st === 'watch' && !r.on_watchlist) return false;
      if (st === 'live' && r.token_status !== 'token-live') return false;
      if (cat && r.category !== cat) return false;
      if (ch && r.chains.indexOf(ch) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var s = $('sort').value;
    var key = { value: 'implied_value_usd', tvl: 'tvl_usd', growth: 'change_7d', age: 'age_days' }[s];
    list.sort(function (a, b) { return (b[key] === null ? -1e18 : b[key]) - (a[key] === null ? -1e18 : a[key]); });
    return list;
  }

  function render() {
    var list = filtered();
    var html = list.map(function (r) {
      var g = r.change_7d === null ? '<span class="flat">—</span>'
        : '<span class="' + (r.change_7d >= 0 ? 'up' : 'down') + '">' + (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%</span>';
      var tag = r.on_watchlist ? '<span class="watch">WATCHLIST</span>'
        : (r.token_status === 'token-live' ? '<span class="live-tag">TOKEN LIVE</span>' : '');
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (selected === r.slug ? 'sel' : '') + '">' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' + tag + '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + r.chains.slice(0, 3).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') + (r.chains.length > 3 ? '<span class="chip">+' + (r.chains.length - 3) + '</span>' : '') + '</td>' +
        '<td class="num">' + short(r.tvl_usd) + '</td>' +
        '<td class="num">' + g + '</td>' +
        '<td class="num">' + age(r.age_days) + '</td>' +
        '<td class="num val">' + short(r.implied_value_usd) + '</td></tr>';
    }).join('');
    $('rows').innerHTML = html || '<tr><td colspan="8" class="empty">No protocols match these filters.</td></tr>';
    $('count').textContent = list.length + ' of ' + rows.length + ' protocols shown — ranked by implied value, rank 1 is the most valuable launch still to come.';
    Array.prototype.forEach.call($('rows').querySelectorAll('tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () { show(tr.getAttribute('data-slug')); });
    });
  }

  function bar(label, mult, max) {
    var pct = Math.max(4, Math.round((mult / max) * 100));
    return '<div class="bar-row"><span>' + esc(label) + '</span><span class="bar"><i style="width:' + pct + '%"></i></span><span>×' + mult.toFixed(2) + '</span></div>';
  }

  function show(slug) {
    selected = slug;
    var r = rows.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    var h = '<h2>' + esc(r.name) + '</h2><p class="sub">Rank #' + r.rank + ' · ' + esc(r.category || 'DeFi') + ' · ' + r.chains.map(esc).join(', ') +
      ' · TVL ' + money(r.tvl_usd) + ' · ' + age(r.age_days) + ' with no token recorded</p>' +
      '<div class="big">' + money(r.implied_value_usd) + '</div><p class="sub">implied value if it launched a token at today’s record</p>' +
      '<p class="why">' + esc(r.why) + '</p>';
    if (r.breakdown) {
      var b = r.breakdown;
      h += '<h3>Why this value — the multipliers</h3>' +
        bar('Category', b.category_mult, 1.3) +
        (b.watchlist_rule_mult < 1 ? bar('Watchlist rule', b.watchlist_rule_mult, 1.3) : '') +
        bar('7-day growth', b.growth_mult, 1.5) +
        bar('Age, no token', b.age_mult, 1.2) + bar('Chains', b.chain_mult, 1.25) +
        '<p class="sub">Launch rate ' + (b.launch_rate * 100).toFixed(1) + '% of TVL. Token status: records no token (gecko_id and symbol both null in the snapshot).</p>';
    } else {
      h += '<h3>Why this value</h3><p class="why">Token already trades' + (r.symbol ? ' as ' + esc(r.symbol) : '') +
        (r.mcap_usd ? ' at a ' + short(r.mcap_usd) + ' market cap' : '') + ', so the launch premium is gone. Residual value only.</p>';
    }
    h += '<h3>Farm plan — what to do, what it costs</h3><ol>' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="sub">Costs are estimates in the steps themselves; gas varies by chain and by week. Never farm more than you can afford to lose, and re-check the protocol before each deposit.</p>';
    $('detail').innerHTML = h;
    render();
    $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  ['q', 'cat', 'chain', 'status', 'sort'].forEach(function (id) {
    $(id).addEventListener('input', render);
    $(id).addEventListener('change', render);
  });
  render();
  show(rows[0].slug);
})();
