// 股利總管 Web — 關注股票「ETF 評比」頁籤：全市場 ETF 依多項指標打分，各類取前 20 名
//
// 資料來源（全部經 GAS 代理，完全不用券商 API → 不佔永豐查詢流量）：
//   1) TWSE MIS all_etf.txt：全市場 ETF（上市＋上櫃約 360 檔）的受益權單位數、預估淨值、成交價、折溢價 → 規模＝單位數×淨值
//   2) 收盤價：TWSE MI_INDEX(type=0099P, ETF)＋TPEx 上櫃收盤行情，只抓「今天附近、半年前、一年前」三個日期 → 成長率
//   3) 除息：TWSE TWT49U＋TPEx exDailyQ（除權息計算結果表，含除息前收盤價＝填息基準價），近 12 個月
//   4) 填息率：只對第一輪篩出的前 30 名抓 Yahoo 一年日線（每檔 1 次，當日快取）
//   5) 內扣費用：沿用配息資料頁的官方 ETF 規格（div-meta.js，30 天快取），同樣只查前 30 名
//
// 評分：各指標在同類別內換算成百分位（0–100，越好越高；費用越低越好），依權重加權平均。
//   第一輪（全部）：一年含息 25、近 12 月殖利率 25、一年價格成長 15、規模 10
//   第二輪（前 30）：再加上 填息率 20、內扣費用 5 → 取前 20 名顯示
// 排除：槓桿／反向（L、R 尾碼或名稱含正向、反向、倍）、期貨／商品等其他型（U 尾碼）、上市未滿一年（缺一年前收盤）。
// 這份快取每天只重建一次，判斷依據只有日期。所以「怎麼建」的規則改了的時候，
// 當天已經建好的那份不會重建，程式換了新的照樣讀舊的——2026-12-14 補交易所總表
// 漏掉的 ETF 那次就是這樣：我這邊強制重建看到數字，使用者那邊整排還是空的。
// 規則一改就把這個名字往上加一版，舊的直接作廢。
var ES_LS = 'etf_screen_v2';          // { day, base }：第一輪基本資料（每日一次）
// 換版之後舊名字那份就沒人讀了，但它是整份全市場資料、上百 KB，
// 留著會一直占空間直到瀏覽器自己清。開頁時刪掉。
try { localStorage.removeItem('etf_screen_v1'); } catch (e) {}
var ES_FILL_LS = 'etf_screen_fill_v1'; // { day, map: { code: {n, filled, days} } }：填息結果（每日一次）
var ES_SORT_LS = 'etf_screen_sort_v1';
var ES_TOP1 = 30, ES_TOP = 20;
var ES_W1 = { tr12: 25, y12: 25, g12: 15, size: 10 };
var ES_W2 = { tr12: 25, y12: 25, g12: 15, size: 10, fill: 20, fee: 5 };
var ES_GROUPS = [
  { key: 'hy', label: '高股息', cats: ['高息型', '主動高息'] },
  { key: 'mkt', label: '市值型', cats: ['市值型', '主動市值'] },
  { key: 'bond', label: '債券', test: function (c) { return /債$/.test(c); } }
];
var ES_HY_EXTRA = /優息|股利|收益|股息/;   // category.js 的高息關鍵字之外，常見的高息命名（00929 優息、00701 股利、00927 收益）

var ES_GROUP_LS = 'etf_screen_group_v1';   // 分類頁籤（高股息／市值型／債券）也記住
var _esBase = null, _esFill = {}, _esBusy = false, _esMsg = '', _esFillBusy = {};
// 全市場 ETF 簡稱（etf-nav.json）。保守年配的同類型門檻要掃過配息紀錄檔裡的每一檔，
// 那份名單比表上列出來的多，光靠表上的名稱會漏掉已下市與沒成交的，門檻的分母就少了。
var _esNames = null;
var _esGroup = (function () { try { var g = localStorage.getItem(ES_GROUP_LS); return /^(hy|mkt|bond)$/.test(g || '') ? g : 'hy'; } catch (e) { return 'hy'; } })();
var _esSort = (function () {
  try { var v = localStorage.getItem(ES_SORT_LS); if (/^(score|code|px|y1|yEst|yCost|y12|fill|fillDays|g6|g12|tr6|tr12|size|fee|prem)(Asc|Desc)$/.test(v || '')) return v; } catch (e) {}
  return 'scoreDesc';
})();

function _esVia(u, ms) {
  // TWSE 直連、TPEx／MIS 走代理，由 _divViaFetch 依網址自己決定（見該函式的註解）
  return _divViaFetch(u, ms || 40000).then(function (r) { return r.text(); })
    .then(function (t) {
      var j;
      try { j = JSON.parse(t); }
      catch (e) { throw new Error('代理服務暫時無回應（回傳錯誤網頁）'); }   // GAS 忙碌／配額用完時回 HTML
      if (j && j.error) throw new Error(j.error);
      return j;
    });
}
function _esNum(x) { var v = parseFloat(String(x == null ? '' : x).replace(/,/g, '')); return isNaN(v) ? null : v; }
function _esIso(t) { return new Date(t).toISOString().slice(0, 10); }
function _esRocToIso(txt) {
  var m = String(txt || '').match(/(\d{2,3})\D(\d{1,2})\D(\d{1,2})/);
  return m ? (+m[1] + 1911) + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : null;
}

// 某日（遇假日往前找，最多 7 天）全部 ETF 收盤：{ code: {c, n, mkt} }

// 往前推 n 個日曆月。日期超過目標月份天數時收斂到該月最後一天
// （2024-02-29 往前 12 個月是 2023-02-28，不是 2023-03-01）。
function _esMonthsBack(iso, n) {
  var p = String(iso).split('-');
  var y = +p[0], m = +p[1], d = +p[2];
  var tm = m - n, ty = y;
  while (tm <= 0) { tm += 12; ty -= 1; }
  var last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  if (d > last) d = last;
  return ty + '-' + ('0' + tm).slice(-2) + '-' + ('0' + d).slice(-2);
}

async function _esClosesNear(iso) {
  var t = Date.parse(iso);
  var tries = async function (fn) { for (var a = 0; a < 3; a++) { try { var v = await fn(); if (v) return v; } catch (e) { hush('etf-screen', e); } } return null; };
  for (var k = 0; k < 7; k++) {
    var d = new Date(t - k * 86400000), ymd = _esIso(d).replace(/-/g, '');
    var roc = (d.getUTCFullYear() - 1911) + '/' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '/' + ('0' + d.getUTCDate()).slice(-2);
    // 上市：回 null＝抓取失敗（重試）、{}＝當天無資料（假日）
    var tse = await tries(async function () {
      var j = await _esVia('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=' + ymd + '&type=0099P&response=json');
      if (!j || (!j.tables && !j.stat)) return null;
      var o = {};
      (j.tables || []).forEach(function (tb) {
        if (!tb || !tb.fields || tb.fields[0] !== '證券代號') return;
        (tb.data || []).forEach(function (x) { var c = _esNum(x[8]); if (c) o[x[0]] = { c: c, n: x[1], mkt: 'TSE' }; });
      });
      return o;
    });
    if (!tse || !Object.keys(tse).length) continue;          // 假日或上市抓不到 → 往前一天
    var otc = await tries(async function () {
      var k2 = await _esVia('https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&d=' + roc + '&se=EW&o=json');
      var tb2 = k2 && k2.tables && k2.tables[0];
      if (!tb2 || !(tb2.data || []).length) return null;    // 上市當天有交易，上櫃不可能是空的 → 視為失敗重試
      var o = {};
      tb2.data.forEach(function (x) { if (/^00/.test(x[0])) { var c = _esNum(x[2]); if (c) o[x[0]] = { c: c, n: String(x[1]).trim(), mkt: 'OTC' }; } });
      return o;
    }) || {};
    return { day: _esIso(d), map: Object.assign({}, tse, otc), otcOk: Object.keys(otc).length > 0, at: t - k * 86400000 };
  }
  return { day: null, map: {} };
}

// 近 12 個月除息（官方計算結果表，含除息前收盤＝填息基準）：{ code: [{ex, amt, base}] }，由舊到新
async function _esDivs(todayIso) {
  var t = Date.parse(todayIso), DAY = 86400000, map = {};
  var spans = [[t - 365 * DAY, t - 183 * DAY], [t - 182 * DAY, t]];
  var roc = function (ms) { var d = new Date(ms); return (d.getUTCFullYear() - 1911) + '/' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '/' + ('0' + d.getUTCDate()).slice(-2); };
  var ymd = function (ms) { return _esIso(ms).replace(/-/g, ''); };
  var add = function (code, iso, amt, base) {
    code = String(code).trim();
    if (!/^00/.test(code) || !iso || !(amt > 0)) return;
    (map[code] = map[code] || []).push({ ex: iso, amt: amt, base: base });
  };
  var ok = 0;
  await Promise.all(spans.map(async function (sp) {
    for (var a = 0; a < 2; a++) {
      try {
        var j = await _esVia('https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=' + roc(sp[0]) + '&endDate=' + roc(sp[1]) + '&response=json');
        var tb = j && j.tables && j.tables[0];
        if (tb) { ok++; (tb.data || []).forEach(function (x) { add(x[1], _esRocToIso(x[0]), _esNum(x[6]), _esNum(x[3])); }); return; }
      } catch (e) { hush('etf-screen', e); }
    }
  }).concat(spans.map(async function (sp) {
    for (var a = 0; a < 2; a++) {
      try {
        var j = await _esVia('https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=' + ymd(sp[0]) + '&endDate=' + ymd(sp[1]) + '&response=json');
        var rows = j && (j.data || (j.tables && j.tables[0] && j.tables[0].data));
        if (rows) { ok++; rows.forEach(function (x) { if (/息/.test(x[6]) && !/權/.test(x[6])) add(x[1], _esRocToIso(x[0]), _esNum(x[5]), _esNum(x[3])); }); return; }
      } catch (e) { hush('etf-screen', e); }
    }
  })));
  Object.keys(map).forEach(function (c) {
    var seen = {};
    map[c] = map[c].filter(function (r) { if (seen[r.ex]) return false; seen[r.ex] = 1; return true; })
      .sort(function (a, b) { return a.ex < b.ex ? -1 : 1; });
  });
  return { ok: ok === 4, map: map };
}

// 第一輪：全市場基本資料（每日快取）
// ── 全市場重建的等待進度 ──
// 這是全站最久的一段等待：三個階段都要經過 GAS 代理去抓交易所的資料。
// 各段的毫秒數先放估計值，實際跑過一次就改用這台機器量到的中位數（見 wait.js）。
// 不平均分成三段：三段的長度差很多，平均分會讓條子在某一格停住不動。
var ES_LOAD_T = [
  { lb: '讀取全市場 ETF 規模與淨值', key: 'es-base-mis', ms: 9000 },
  { lb: '讀取收盤價（今天、半年前、一年前）', key: 'es-base-closes', ms: 14000 },
  { lb: '讀取近 12 個月除息紀錄', key: 'es-base-divs', ms: 12000 }
];
var _esLoadH = null;
function _esLoadStop(ok) { if (_esLoadH) { _esLoadH.done(ok === true); _esLoadH = null; } }

async function _esLoadBase(force) {
  var today = _divTwDate().iso;
  if (!force) {
    try { var c = JSON.parse(localStorage.getItem(ES_LS) || 'null'); if (c && c.day === today && c.base) return c.base; } catch (e) {}
  }
  _esMsg = ES_LOAD_T[0].lb + '…'; _esLoadStop(false); renderEtfScreen();
  // GAS 偶發「無法開啟網址」→ 重試 3 次（間隔 2 秒）
  var mis = null, misErr = null;
  var WAITS = [2000, 4000, 8000, 8000];              // 共 5 次、最多多等約 22 秒；最後一次失敗不再等
  for (var a = 0; a <= WAITS.length && !mis; a++) {
    try { mis = await _esVia('https://mis.twse.com.tw/stock/data/all_etf.txt'); }
    catch (e) {
      misErr = e;
      if (a === WAITS.length) break;
      _esMsg = '讀取全市場 ETF 規模與淨值…（代理服務忙碌，' + (WAITS[a] / 1000) + ' 秒後第 ' + (a + 2) + ' 次嘗試）'; renderEtfScreen();
      await new Promise(function (r) { setTimeout(r, WAITS[a]); });
    }
  }
  if (!mis) throw misErr || new Error('MIS 讀取失敗');
  var list = {};
  (mis.a1 || []).forEach(function (g) {
    (g.msgArray || []).forEach(function (x) {
      list[x.a] = { code: x.a, full: x.b, units: _esNum(x.c), nav: _esNum(x.f), px: _esNum(x.e), prem: _esNum(x.g) };
    });
  });
  var t = Date.parse(today), DAY = 86400000;
  _esMsg = ES_LOAD_T[1].lb + '…'; if (_esLoadH) _esLoadH.stage(1); renderEtfScreen();
  var now = await _esClosesNear(today);
  await _esNavTopUp(list, now.map);
  await _esLoadListed();
  var _d0 = now.day || today;
  var _nom6 = _esMonthsBack(_d0, 6), _nom12 = _esMonthsBack(_d0, 12);
  var m6 = await _esClosesNear(_nom6);
  var m12 = await _esClosesNear(_nom12);
  // 名義基準日當天沒有成交的標的要能往前找，最多三個交易日。回溯的單位是
  // 交易日不是日曆日，所以沿用 _esClosesNear 自己的找法。
  var _back = async function (p) {
    var out = [], at = p.at;
    for (var b = 0; b < 3 && at; b++) {
      var q = await _esClosesNear(_esIso(at - 86400000));
      if (!q.day) break;
      out.push({ day: q.day, map: q.map });
      at = q.at;
    }
    return out;
  };
  var back12 = await _back(m12), back6 = await _back(m6);
  _esMsg = ES_LOAD_T[2].lb + '…'; if (_esLoadH) _esLoadH.stage(2); renderEtfScreen();
  var dv = await _esDivs(now.day || today);
  // 除息紀錄有任一段抓失敗（常見：TPEx 經 GAS 逾時）→ 缺的代號沿用最後一次完整資料，
  // 否則上櫃 ETF（00984D 等）整批沒有配息，殖利率、含息報酬全部失真
  if (!dv.ok) {
    var lg = _esLastGood();
    if (lg && lg.divs) Object.keys(lg.divs).forEach(function (c) { if (!dv.map[c]) dv.map[c] = lg.divs[c]; });
  }
  _esLoadStop(true);
  var base = { day: today, d0: now.day, d6: m6.day, d12: m12.day, list: list, c0: now.map, c6: m6.map, c12: m12.map, divs: dv.map,
               nom6: _nom6, nom12: _nom12, back6: back6, back12: back12 };
  if (dv.ok && now.otcOk && m6.otcOk && m12.otcOk) {
    try { localStorage.setItem(ES_LS, JSON.stringify({ day: today, base: base })); } catch (e) {}
  }
  return base;
}

// ── 交易所總表漏掉的 ETF：用每日淨值檔補回來 ──
//
// 右邊那一整排指標的起點是交易所那份全市場 ETF 總表。不在總表裡的，
// 下面算指標時整檔跳過，結果不是少幾個數字，而是整列從排名、殖利率、填息
// 一路空到規模，股利估算、趨勢評估、持股評比、新上市、近期關注也跟著一起空。
//
// 2026-12-14 實測：總表 368 檔，少了 00996A、00921、00932、00943、00957B、00847B。
// 前五檔都是兆豐發行，但同為兆豐的 00690 在表裡，所以不是整家被排除，
// 是那份表自己漏。00847B 連收盤價都沒有（已下市），補了也會在下一關被濾掉。
//
// 每日淨值檔這幾檔都有受益權單位數與淨值，拿來補。兩個刻意的取捨：
//
// 規模用「單位數 × 當日收盤價」，不是其他檔用的「單位數 × 淨值」。
// 淨值檔落後兩到三個交易日：2026-12-14 最新淨值停在 12/09 的 9.42，當天收 8.66。
// 這批平時折溢價在 ±1% 以內，用收盤價頂多差 1%，用三天前的淨值會差到 9%。
//
// 折溢價不補，留空。拿落後的淨值去減今天的價格，算出來的是這幾天漲跌掉的幅度，
// 不是折溢價。那會生出一個看起來像訊號的假數字，比空白更糟。
async function _esNavTopUp(list, closes) {
  var j = null;
  try { var rs = await fetch('data/etf-nav.json', { cache: 'no-cache' }); j = rs.ok ? await rs.json() : null; }
  catch (e) { j = null; }
  if (!j) return;
  _esNames = j.names || _esNames;
  if (!j.map) return;
  var dates = (j.dates || []).map(function (s) {
    return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) : s;
  });
  Object.keys(j.map).forEach(function (code) {
    if (list[code]) return;                       // 總表有，照總表
    var c0 = closes[code];
    if (!(c0 && c0.c > 0)) return;                // 沒有收盤價（已下市）→ 不補
    var u = j.units && j.units[code];
    if (!u) return;
    var ks = Object.keys(u).sort();
    if (!ks.length) return;
    var units = u[ks[ks.length - 1]];
    if (!(units > 0)) return;
    list[code] = {
      code: code, full: (j.names && j.names[code]) || (c0.n || code),
      units: units, nav: null, px: c0.c, prem: null,
      size: units * c0.c / 1e8, navFb: 1
    };
  });
}

function _esGroupOf(code, name, full) {
  full = String(full || '').replace(/[（(].*$/, '');        // 去掉配息警語（內含「收益」會誤判成高息）
  if (/[LR]$/.test(code) || /正向|反向|槓桿|\d倍/.test(full)) return null;
  var nm = name + ' ' + full;
  // 4 碼的早期 ETF（0050、0056…）在 getCategory 會被當成個股，這裡直接依名稱判定
  var cat = /^00\d{2}$/.test(code) ? ((CAT_HY.test(nm) || ES_HY_EXTRA.test(nm)) ? '高息型' : '市值型') : getCategory(code, nm);
  if (cat === '市值型' && ES_HY_EXTRA.test(nm)) cat = '高息型';
  if (cat === '主動市值' && ES_HY_EXTRA.test(nm)) cat = '主動高息';
  for (var i = 0; i < ES_GROUPS.length; i++) {
    var g = ES_GROUPS[i];
    if (g.cats ? g.cats.indexOf(cat) >= 0 : g.test(cat)) return { key: g.key, cat: cat };
  }
  return null;
}

// 計算各檔指標（不含填息／費用）
function _esMetrics(base) {
  var today = base.day, t = Date.parse(today), DAY = 86400000;
  var d6 = _esIso(t - 182 * DAY), d12 = _esIso(t - 365 * DAY);
  var rows = [];
  Object.keys(base.list).forEach(function (code) {
    var L = base.list[code], c0 = base.c0[code], c12 = base.c12[code], c6 = base.c6[code];
    var c12day = base.d12, c12off = 0, c6day = base.d6, c6off = 0;
    var _walk = function (bk, cur) {
      for (var i = 0; i < (bk || []).length; i++) if (bk[i].map[code]) return { c: bk[i].map[code], day: bk[i].day, off: i + 1 };
      return null;
    };
    if (!c12) { var w12 = _walk(base.back12); if (w12) { c12 = w12.c; c12day = w12.day; c12off = w12.off; } }
    if (!c6) { var w6 = _walk(base.back6); if (w6) { c6 = w6.c; c6day = w6.day; c6off = w6.off; } }
    var name = (c0 && c0.n) || L.full;
    var g = _esGroupOf(code, name, L.full);
    if (!g) return;
    var px = (L.px > 0 ? L.px : null) || (c0 && c0.c);
    if (!px) return;
    var divs = base.divs[code] || [];
    var _end = base.d0 || today;
    // 殖利率：名義日曆基準日，左開右閉。回溯取價不會多算到一次配息。
    var d12s = divs.filter(function (r) { return r.ex > (base.nom12 || d12) && r.ex <= _end; });
    var d6s = divs.filter(function (r) { return r.ex > (base.nom6 || d6) && r.ex <= _end; });
    // 含息報酬：這一檔實際取價的那個交易日，左開右閉。
    var h12s = divs.filter(function (r) { return r.ex > c12day && r.ex <= _end; });
    var h6s = divs.filter(function (r) { return r.ex > c6day && r.ex <= _end; });
    var sum = function (a) { return a.reduce(function (s, r) { return s + r.amt; }, 0); };
    var last = divs[divs.length - 1];
    var step = null;
    if (divs.length) { try { step = _divInferStep(divs.map(function (r) { return { code: code, exDate: r.ex, amount: r.amt }; })); } catch (e) { step = null; } }
    var r = {
      code: code, name: name, grp: g.key, cat: g.cat, mkt: (c0 && c0.mkt) || ((c12 && c12.mkt) || 'TSE'),
      size: (L.size != null) ? L.size : ((L.units && L.nav) ? L.units * L.nav / 1e8 : null),
      nav: L.nav, prem0: L.prem, navFb: L.navFb || 0,
      lastAmt: last ? last.amt : null, step: step, sum6: sum(d6s), sum12: sum(d12s), n12: d12s.length,
      sumH6: sum(h6s), sumH12: sum(h12s), nH12: h12s.length,
      c12day: c12day, c12off: c12off, c6day: c6day, c6off: c6off,
      nom12: base.nom12, nom6: base.nom6,
      c6: c6 ? c6.c : null, c12: c12 ? c12.c : null,
      young: _esYoungV12(code, c12, base), events: d12s, day: today
    };
    _esDerive(r, px, true);
    rows.push(r);
  });
  _esVolAssign(rows);      // 門檻要看過全部才算得出來，所以放在最後一次定
  _esConsMismatch(rows);   // 同上：提醒的門檻取自同一批列的分布
  return rows;
}

// 殖利率的三個角度。三欄分母一律用現價，所以欄位之間可以直接比。
//
// 預估：最近一期（含已公告未除息）× 一年期數。看的是趨勢，不是樂觀值。
//   舊版用「最近一次已除息」，會忽略已經公告、確定會發的那一筆——
//   00989B 已公告 0.066、上一期 0.088，舊版顯示 10.56%，新版 7.92%。
//
// 保守：取樣區間內最低一期 × 一年期數。回答「每一期都像最差那一期時，
//   用現在的價格買進是多少」。分母不用「當時股價」：那個價格買不到，
//   而且實測十檔全部被墊高（最多 +3.3pp），墊高的幅度只反映股價漲了多少。
//
// 取樣區間隨頻率變：頻率越低間隔越久，而且實測年配 41 檔裡 40 檔是市值型、
// 高股息一檔都沒有；月配 57 檔裡市值型只有 2 檔。配息是不是主訴求不同，
// 該看多長的區間也不同。
var ES_WINM = { 1: 24, 2: 12, 4: 12, 6: 6, 12: 6 };   // 一年期數 → 取樣月數
function _esPerYear(code, step) {
  var f = _esFreq && _esFreq[code];
  if (f && f.s && 12 % f.s === 0) return 12 / f.s;
  return (step && 12 % step === 0) ? 12 / step : null;
}
// 區間內的配息序列（舊→新），最後接上已公告未除息的那一筆
function _esDivSeq(code, per, todayIso) {
  var recs = (_esMix && _esMix[code]) || [];
  var wm = ES_WINM[per] || 12;
  var cut = _esIso(Date.parse(todayIso) - Math.round(wm * 30.44) * 86400000);
  var all = recs.filter(function (x) { return x && x.amt > 0; })
    .sort(function (a, b) { return a.ex < b.ex ? -1 : 1; });
  var win = all.filter(function (x) { return x.ex >= cut; });
  if (!win.length) win = all;                       // 上市未滿區間：用全部已配
  var seq = win.map(function (x) { return x.amt; });
  var nx = (_esNext && _esNext[code]) || null;
  if (nx && nx.amt > 0 && nx.ex && nx.ex > todayIso) seq.push(nx.amt);
  return seq;
}

// ══════════ 配過兩期以下的保守年配：借同類型的下修幅度 ══════════
//
// 為什麼要兩套算法。保守年配問的是「這個配息還能掉多少」。配過三期以上的，
// 自己的紀錄裡就有高有低，最低那一期是它自己真的走過的下限。配過兩期以下的沒有這個
// 下限——最低一期跟最近一期往往就是同一個數字，算出來的保守年配等於預估年配。
// 結果是新上市、配息又高的那幾檔在畫面上看起來最穩。00996A 實例：只配過一期 0.73、
// 季配、現價 8.52，保守與預估同為 34.27%；而且因為比值剛好 100%，
// 連「撐不住」的箭頭都不會標。那一欄在這些檔上等於沒有作用。
//
// 改成借同類型的下修幅度：在已經走過一整年的那些 ETF 身上，量「某一期之後的一整年裡，
// 最低的一期剩下當期的幾成」，取同類型這個比值分布的第 25 百分位當門檻。
// 第 25 百分位的意思是「同類裡每四檔就有一檔掉得比這更兇」，不是最壞、也不是中間值。
//
// 同類型怎麼分：高股息與市值型的配息政策本來就不同，混在一起算門檻會互相稀釋；
// 配息來源再分一次，因為「錢從哪來」直接決定它掉不掉得下去——股利要看公司發多少，
// 賣股價差要看有沒有賺到價差可以實現。兩個軸交叉出四組，債券自成一組。
//
// 門檻不寫死，每次開頁從配息紀錄檔現算。資料每天在長，門檻會自己跟著更新。
var ES_CONS_FEW = 2;        // 配過幾期以下改用同類型門檻
var ES_CONS_PCTL = 25;      // 悲觀程度：同類型分布的第幾百分位
var ES_CONS_MINN = 20;      // 一組至少要這麼多筆觀察才拿得出門檻
var ES_SRC_LB = { d: '股利', i: '利息', e: '平準金', c: '賣股價差', cc: '權利金', o: '其他' };
// 權利金為主的（covered call，00406A 等）不給數字：它的配息來自賣選擇權收的權利金，
// 跟股利、賣股價差不是同一種錢，而且目前沒有第二檔走過一整年可以當同類。
var ES_CONS_SKIP = { cc: 1 };

// 線性內插的百分位。_esPct 是「把每一列排進百分位」，方向相反，不能互用。
function _esPctl(sorted, p) {
  var n = sorted.length;
  if (!n) return null;
  if (n === 1) return sorted[0];
  var i = (n - 1) * p / 100, lo = Math.floor(i), hi = Math.ceil(i);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
// 單一筆除息紀錄的主要配息來源（占比最高的那一項）
function _esSrcOf(rec) {
  var p = rec && rec.pct;
  if (!p) return null;
  var best = null, bv = 0;
  Object.keys(p).forEach(function (k) { var v = +p[k]; if (v > bv) { bv = v; best = k; } });
  return bv > 0 ? best : null;
}
// 配息紀錄檔裡同一檔的順序不保證依日期，用之前一定要自己排一次
function _esRecsOf(code) {
  return ((_esMix && _esMix[code]) || [])
    .filter(function (x) { return x && x.amt > 0 && x.ex; })
    .sort(function (a, b) { return a.ex < b.ex ? -1 : 1; });
}
// 進不進門檻池。只收被動：主動式自己就是待測對象，拿它們當尺等於用答案算答案；
// 而且主動式全部是近一兩年才上市的，走過一整年的期數本來就不夠。
function _esConsPoolKey(code) {
  var nm = (_esNames && _esNames[code]) || '';
  if (!nm) return null;
  var g = _esGroupOf(code, nm, nm);
  if (!g) return null;
  if (g.key === 'bond') return 'bond';
  return (g.cat === '高息型' || g.cat === '市值型') ? g.cat : null;
}
// 目標標的要套哪一組。主動式借同風格的被動組，借來的會在說明裡標出來。
function _esConsKeyOf(cat, src) {
  if (/債$/.test(cat || '')) return { k: 'bond', lb: '債券', borrow: false };
  var st = (cat === '高息型' || cat === '主動高息') ? '高息型'
    : (cat === '市值型' || cat === '主動市值') ? '市值型' : null;
  if (!st) return null;
  return { k: st + '|' + src, lb: st + ' × ' + (ES_SRC_LB[src] || src), borrow: /^主動/.test(cat) };
}
// 門檻表：掃過配息紀錄檔裡每一檔的每一期，量「這一期之後一整年內最低一期 ÷ 這一期」
var _esConsTh = null, _esConsThKey = null;
function _esConsTable() {
  if (!_esMix || !_esNames) return null;
  var key = Object.keys(_esMix).length + '|' + Object.keys(_esNames).length;
  if (_esConsTh && _esConsThKey === key) return _esConsTh;
  var bag = {};
  Object.keys(_esMix).forEach(function (code) {
    var pk = _esConsPoolKey(code);
    if (!pk) return;
    var recs = _esRecsOf(code);
    var endIso = recs.length ? recs[recs.length - 1].ex : null;
    for (var i = 0; i < recs.length; i++) {
      var t0 = Date.parse(recs[i].ex);
      if (!(t0 > 0)) continue;
      var lim = _esIso(t0 + 365 * 86400000);
      // 一整年要整年都看得到才算數。只看得到半年的那幾期能挑的期數本來就少，
      // 挑出來的最低值自然不會低，整組門檻會被最近幾期墊高——實測墊了 0.28，
      // 市值型 × 賣股價差從 0.51 變成 0.79，等於把悲觀值算成了樂觀值。
      if (!endIso || endIso < lim) break;
      var mn = null;
      for (var k = i + 1; k < recs.length && recs[k].ex <= lim; k++) {
        if (mn == null || recs[k].amt < mn) mn = recs[k].amt;
      }
      if (mn == null) continue;            // 整年之內一期都沒配：沒有可觀察的落差
      var src = pk === 'bond' ? null : _esSrcOf(recs[i]);
      if (pk !== 'bond' && !src) continue;  // 查不到來源組成的那幾筆不進池
      var kk = pk === 'bond' ? 'bond' : (pk + '|' + src);
      (bag[kk] = bag[kk] || []).push(mn / recs[i].amt);
    }
  });
  var out = {};
  Object.keys(bag).forEach(function (k) {
    var a = bag[k].sort(function (x, y) { return x - y; });
    if (a.length >= ES_CONS_MINN) out[k] = { r: _esPctl(a, ES_CONS_PCTL), n: a.length };
  });
  _esConsTh = out; _esConsThKey = key;
  return out;
}
// 算保守年配。回傳 v＝數字（算不出來是 null）、few＝有沒有走借來的那一套、
// why＝算不出來的原因（空值要說出是哪一關卡住，不能只留一條槓）。
function _esConsCalc(r, seq, per, px, nAll) {
  if (!seq || !seq.length || !(per > 0) || !(px > 0)) return null;
  if (nAll > ES_CONS_FEW) return { v: Math.min.apply(null, seq) * per / px * 100, few: false };
  var out = { v: null, few: true, n: nAll };
  var base = seq[seq.length - 1];
  if (!(base > 0)) return out;
  var recs = _esRecsOf(r.code);
  var src = recs.length ? _esSrcOf(recs[recs.length - 1]) : null;
  out.src = src;
  var kk = /債$/.test(r.cat || '') ? _esConsKeyOf(r.cat, src) : null;
  if (!kk) {
    if (!src) { out.why = '查不到最近一期的配息來源組成，配不到同類型'; return out; }
    if (ES_CONS_SKIP[src]) {
      out.why = (ES_SRC_LB[src] || src) + '為主的配息目前沒有第二檔走過一整年，沒有同類可借';
      return out;
    }
    kk = _esConsKeyOf(r.cat, src);
  }
  if (!kk) { out.why = '名稱判不出是高股息還是市值型，配不到同類型'; return out; }
  var th = (_esConsTable() || {})[kk.k];
  if (!th) { out.why = '「' + kk.lb + '」目前不到 ' + ES_CONS_MINN + ' 筆觀察，算不出門檻'; return out; }
  out.v = base * th.r * per / px * 100;
  out.base = base; out.th = th.r; out.thN = th.n; out.lb = kk.lb; out.borrow = kk.borrow;
  // 地板：配過兩期、而且後面那期比前面高的檔，借來的數字會高過它自己配過的那個低點。
  // 00951 實例，兩期之間調升，舊算法 1.48%、借來的 10.98%。那個低點是它真的發過的
  // 金額，不是推估；這一欄既然是悲觀值，就不能比自己走過的低點還樂觀。兩者取低。
  var own = Math.min.apply(null, seq) * per / px * 100;
  if (own < out.v) { out.v = own; out.floor = true; out.lent = base * th.r * per / px * 100; }
  return out;
}
// 名稱判定與實際配息水位不一致的提醒。
// 分類是看名稱判的：00996A「兆豐主動台灣豐收」沒有高息字樣，判成市值型，
// 但年化配息 34%。借市值型那一組的門檻與借高股息那一組差了 8 個百分點，
// 所以這個不一致會實際改變數字，不只是標註好看。
// 提醒的門檻取自資料：被動高股息那一群「預估年配」的中位數。越過它，
// 代表這一檔的配息水位已經站到高股息的中間位置以上。
// 只標在借來的那幾檔上：有紀錄可算的那些不吃門檻，標了也不會改變任何數字。
function _esConsMismatch(rows) {
  var hy = rows.filter(function (r) { return r.cat === '高息型' && r.yEst != null; })
    .map(function (r) { return r.yEst; }).sort(function (a, b) { return a - b; });
  var med = _esPctl(hy, 50);
  rows.forEach(function (r) {
    r.consMix = null;
    if (med == null || r.yEst == null || !(r.consI && r.consI.few && r.consI.v != null)) return;
    if (r.cat !== '市值型' && r.cat !== '主動市值') return;
    if (r.yEst < med) return;
    r.consMix = { med: med, n: hy.length };
  });
}
// 配息走向：看「最近一次實際調整」的方向，持平的期數不打斷走勢。
//
// 舊寫法只看尾端兩期，遇到「階梯式調升」的檔會每一期翻一次。
// 00934 實例：0.25 0.25 → 0.30 0.30 → 0.33 → 0.50 0.50，
// 升一次、持一到兩期、再升。舊規則剛好採在平台上，
// 標成「連平」——但這條序列從 0.25 一路升到 0.50，從未調降。
//
// 改成：先把「持平」跳過，只數實際變動的方向。
// 連＝最近兩次以上變動同向，轉＝只有最近一次。
// 「停了幾期」改用小字表達，不再當成一種方向。
function _esChanges(seq) {
  var out = [];
  for (var i = 1; i < seq.length; i++) {
    if (seq[i] > seq[i - 1]) out.push(1);
    else if (seq[i] < seq[i - 1]) out.push(-1);
    else out.push(0);
  }
  return out;
}
// 「同一個金額已經配了幾期」。數期數不是數變動次數：
// 舊寫法數「平的變動次數」，與分母的「總期數」單位不同，
// 00934 的 0.5 明明配了兩期（ 10/19 與 11/17）卻寫 1/7，使用者還要自己加一。
function _esHold(seq) {
  if (!seq || seq.length < 1) return null;
  var k = 1;
  for (var i = seq.length - 1; i > 0; i--) { if (seq[i] === seq[i - 1]) k++; else break; }
  return k;
}
// 停多久算「不再是走勢進行中」？門檻取資料自己的節奏：
// 198 檔裡有調整紀錄的，調整間隔的 p25/p50/p75 全都是 1——
// 一檔 ETF 只要還在調整階段，幾乎每一期都在動。
// 所以同一個金額配到第 3 期，就是已經打破它自己的節奏。
var ES_HOLD_SETTLED = 3;
function _esTrend(seq) {
  if (!seq || seq.length < 2) return null;
  var mx = Math.max.apply(null, seq), mn = Math.min.apply(null, seq);
  if (!(mn > 0)) return null;
  if (mx === mn) return '固定';                 // 每一期同一個數字：定額政策
  var ch = _esChanges(seq).filter(function (x) { return x !== 0; });
  if (!ch.length) return '固定';
  var dir = ch[ch.length - 1], k = 0;
  for (var i = ch.length - 1; i >= 0 && ch[i] === dir; i--) k++;
  // 停得夠久就不再是「走勢進行中」，但停之前往哪邊走仍然要講——
  // 升到高點鎸住，跟降到底才不動，是兩回事。
  if (_esHold(seq) >= ES_HOLD_SETTLED) return dir > 0 ? '升後平' : '降後平';
  if (dir > 0) return k >= 2 ? '連升' : '轉升';
  return k >= 2 ? '連降' : '轉降';
}

// 波動度：每期「變動率」的標準差。
// 不用金額的標準差：那會把「金額本來就大」誤判成波動大。
//
// 走向跟波動是兩個軸，少一個就讀不出來：實測「連升」裡
// 波動小 24 檔、波動大 19 檔，前者像 00981B（0.063～0.064 節拍器）、
// 後者像 00947（0.12→0.12→0.3→2，末期是首期的 16 倍），現在標同一個字。
//
// 要 2 次以上變動（序列 ≥ 3 期）才算得出來。只有 2 期的只有 1 個變動值，
// 標準差恒為 0，會被誤判成「完全不波動」，所以那 31 檔回 null。
function _esVolSd(seq) {
  if (!seq || seq.length < 3) return null;
  var ch = [];
  for (var i = 1; i < seq.length; i++) if (seq[i - 1] > 0) ch.push(seq[i] / seq[i - 1] - 1);
  if (ch.length < 2) return null;
  var m = ch.reduce(function (a, b) { return a + b; }, 0) / ch.length;
  return Math.sqrt(ch.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / ch.length);
}

// 分級門檻取這批資料自己的四分位（p75），不自訂數字。
// 實測 p75 ≈ 0.15，分出無 38、小 87、大 42、期數不足 31。
function _esVolAssign(rows) {
  var a = [];
  rows.forEach(function (r) { if (r.volSd != null) a.push(r.volSd); });
  if (a.length < 8) { rows.forEach(function (r) { r.vol = null; }); return; }
  a.sort(function (x, y) { return x - y; });
  var i = (a.length - 1) * 0.75, lo = Math.floor(i), hi = Math.ceil(i);
  var th = a[lo] + (a[hi] - a[lo]) * (i - lo);
  rows.forEach(function (r) {
    r.volTh = th;
    r.vol = (r.volSd == null) ? null : (r.volSd <= 1e-9 ? '無' : (r.volSd < th ? '小' : '大'));
  });
}

// 畫面符號：無→·、小→～、大→※、期數不足→—
function _esVolMark(r) {
  if (!r.trend) return '';
  if (r.volSd == null) {
    return '<span class="es-vol es-vol-na" title="只有 ' + (r.seqN || 0)
      + ' 期，變動率的標準差要 3 期以上才算得出來">—</span>';
  }
  var sd = r.volSd.toFixed(2);
  if (r.vol === '無') {
    return '<span class="es-vol es-vol-0" title="從未調整過金額">·</span>';
  }
  if (r.vol === '小') {
    return '<span class="es-vol es-vol-s" title="波動小：每期變動率標準差 ' + sd
      + '，低於全市場前四分之一的門檻 ' + (r.volTh ? r.volTh.toFixed(2) : '') + '">～</span>';
  }
  return '<span class="es-vol es-vol-b" title="波動大：每期變動率標準差 ' + sd
    + '，落在全市場前四分之一（門檻 ' + (r.volTh ? r.volTh.toFixed(2) : '')
    + '）。走向向上加上波動大，意思是成長來自大幅跳動而非穩定累積">※</span>';
}

// 走向標籤＋波動符號＋期數，三頁共用同一個寫法
var ES_TR_CLS = { '連升': 'up', '轉升': 'up', '固定': 'flat',
                  '升後平': 'flat', '降後平': 'flat',
                  '轉降': 'dn', '連降': 'dn' };
// 小字要讓人看出「停了多久」，不是只有取樣區間有幾期。
// 00934 [0.25,0.25,0.3,0.3,0.33,0.5,0.5]  剛升完停 1 期
// 00929 [0.13,0.26,0.38,0.38,0.38,0.38,0.38] 升完停了 4 期
// 兩檔都是升勢，差在停多久，所以小字印「停幾期 / 共幾期」。
// 固定沒有「停多久」可言（它全程沒動），只留總期數。

function esTrendHtml(r) {
  if (!r || !r.trend) return null;
  var tot = r.seqN || 0;
  // 小字：距最近一次調整幾期 ／ 取樣區間共幾期。
  // 00934（1/7）與 00929（4/7）走勢都是升，差在停了多久。
  var num;
  if (r.trend === '固定' || r.hold == null) {
    num = '<span class="es-trn" title="取樣區間的配息期數；固定代表每一期都是同一個金額">'
      + tot + ' 期</span>';
  } else {
    num = '<span class="es-trn" title="現在這個金額已經配了 ' + r.hold
      + ' 期（含已公告未除息），取樣區間共 ' + tot + ' 期。'
      + '配到第 ' + ES_HOLD_SETTLED + ' 期就改標「升後平」或「降後平」">'
      + r.hold + '/' + tot + ' 期</span>';
  }
  return '<span class="es-tr es-tr-' + (ES_TR_CLS[r.trend] || 'flat') + '">' + r.trend + '</span>'
    + _esVolMark(r) + num;
}

// 與價格有關的指標（現價變動時重算；排名用開頁時的價格，避免盤中每 30 秒名次跳動）
function _esDerive(r, px, init) {
  r.px = px;
  var per = _esPerYear(r.code, r.step);
  var nx = (_esNext && _esNext[r.code]) || null;
  var ann = (nx && nx.amt > 0 && nx.ex && nx.ex > r.day) ? nx.amt : null;
  var base1 = ann != null ? ann : r.lastAmt;
  r.annAmt = ann;
  // 單次配：金額與百分比用同一筆錢——最近一期（含已公告未除息）。
  //
  // 舊寫法的百分比用「最近一次已除息」的金額。一旦公告了新金額，
  // 跟旁邊「預估年配」（本來就用含已公告的）基準不同，同一列兩個數字指不同期。
  // 這一欄沒有進綜合分，改定義不影響排名。
  r.y1Amt = base1 || null;
  r.y1Ann = ann != null;
  r.y1 = base1 ? base1 / px * 100 : null;
  r.yEst = (base1 && per) ? base1 * per / px * 100 : null;
  var seq = per ? _esDivSeq(r.code, per, r.day) : null;
  r.seqN = seq ? seq.length : 0;
  r.volSd = seq ? _esVolSd(seq) : null;
  // 配過幾期要看這一檔總共配過幾期，不是取樣區間裡有幾期：年配的檔區間裡本來就只有兩期，
  // 但它可能已經配了十年。年配 006204 與只配過一次的 00996A 不是同一件事。
  var nAll = _esRecsOf(r.code).length + (ann != null ? 1 : 0);
  r.consI = _esConsCalc(r, seq, per, px, nAll);
  r.yCons = r.consI ? r.consI.v : null;
  r.trend = seq ? _esTrend(seq) : null;
  r.hold = seq ? _esHold(seq) : null;                    // 同一個金額已配幾期
  r.y12 = r.n12 ? r.sum12 / px * 100 : 0;
  r.g6 = r.c6 ? (px / r.c6 - 1) * 100 : null;
  r.g12 = r.c12 ? (px / r.c12 - 1) * 100 : null;
  r.tr6 = r.c6 ? ((px + (r.sumH6 != null ? r.sumH6 : r.sum6)) / r.c6 - 1) * 100 : null;
  r.tr12 = r.c12 ? ((px + (r.sumH12 != null ? r.sumH12 : r.sum12)) / r.c12 - 1) * 100 : null;
  // 折溢價：開頁時用 MIS 給的值；即時價則以前一營業日淨值（MIS 預估淨值）換算
  r.prem = init ? r.prem0 : (r.nav ? (px / r.nav - 1) * 100 : r.prem0);
  r.live = !init;
  return r;
}

// 同組內百分位（0–100）：dir=1 越大越好、-1 越小越好；缺值者不計分（權重自動重新分配）
function _esPct(rows, key, dir) {
  var vals = rows.filter(function (r) { return r[key] != null; }).map(function (r) { return r[key]; }).sort(function (a, b) { return a - b; });
  var n = vals.length;
  rows.forEach(function (r) {
    if (r[key] == null || n < 2) { r['p_' + key] = null; return; }
    var lo = 0; while (lo < n && vals[lo] < r[key]) lo++;
    var hi = lo; while (hi < n && vals[hi] === r[key]) hi++;
    var p = ((lo + hi - 1) / 2) / (n - 1) * 100;
    r['p_' + key] = dir > 0 ? p : 100 - p;
  });
}
function _esScore(rows, W) {
  rows.forEach(function (r) {
    var s = 0, w = 0;
    Object.keys(W).forEach(function (k) { var p = r['p_' + k]; if (p != null) { s += p * W[k]; w += W[k]; } });
    r.score = w ? s / w : null;
  });
}

// 填息：Yahoo 一年日線；除息後（不含除息日前）首次收盤 ≥ 基準價即填息，天數以交易日計
var _esBars = {};   // code → [[iso, close]]（一年日線，記憶體快取；填息計算與明細走勢圖共用）
async function _esBarsOf(code, mkt) {
  if (_esBars[code]) return _esBars[code];
  var syms = mkt === 'OTC' ? [code + '.TWO', code + '.TW'] : [code + '.TW', code + '.TWO'];
  var bars = [];
  for (var i = 0; i < syms.length && !bars.length; i++) {
    try {
      var j = await _esVia('https://query1.finance.yahoo.com/v8/finance/chart/' + syms[i] + '?interval=1d&range=2y', 30000);
      var res = j.chart && j.chart.result && j.chart.result[0];
      var ts = (res && res.timestamp) || [], cl = (res && res.indicators.quote[0].close) || [];
      for (var k = 0; k < ts.length; k++) if (cl[k] != null) bars.push([new Date(ts[k] * 1000 + 8 * 3600000).toISOString().slice(0, 10), cl[k]]);
    } catch (e) { hush('etf-screen', e); }
  }
  if (bars.length) _esBars[code] = bars;
  return bars;
}
async function _esFillOne(r) {
  var bars = await _esBarsOf(r.code, r.mkt);
  if (!bars.length) return null;
  var n = 0, filled = 0, days = [], want = 0, skip = 0, later = 0;
  r.events.forEach(function (e) {
    if (!(e.base > 0)) return;
    want++;                                   // 本來應該算得到的除息次數
    var i0 = -1;
    for (var k = 0; k < bars.length; k++) if (bars[k][0] >= e.ex) { i0 = k; break; }
    if (i0 < 0) {
      // 找不到有兩種：除息日比第一根日線還早（日線不夠長，缺的是歷史），
      // 或除息日比最後一根還晚（已公告還沒除息，或今天剛除息，日線還沒出來）。
      // 後者是正常的，每一檔都會輪到，標成資料不足就會天天誤報。
      if (e.ex < bars[0][0]) skip++; else later++;
      return;
    }
    n++;
    for (var q = i0; q < bars.length; q++) if (bars[q][1] >= e.base - 1e-9) { filled++; days.push(q - i0 + 1); return; }
  });
  // want 與 n 的差就是「日線不夠長而沒算到的除息次數」。
  // 不記下來的話，填息率會用剩下的幾次算出一個看起來正常的數字。
  // 2026-12-18 實測 00972：Yahoo 只給 11 根日線（淨值有 470 天），四次除息只有
  // 最後一次落在範圍內，填息率就變成那一次的結果，而且畫面上看不出任何異常。
  // 這裡只記錄，不改 V1 的計分方式：分母仍然是 n，權重仍然是 20%。
  return { n: n, filled: filled, want: want, skip: skip, later: later,
           bars: bars.length, from: bars[0][0], to: bars[bars.length - 1][0],
           days: days.length ? days.reduce(function (a, b) { return a + b; }, 0) / days.length : null };
}

async function _esEnsureFill(list) {
  var today = _divTwDate().iso;
  try { var c = JSON.parse(localStorage.getItem(ES_FILL_LS) || 'null'); if (c && c.day === today) _esFill = c.map || {}; } catch (e) {}
  var need = list.filter(function (r) { return !_esFill[r.code] && !_esFillBusy[r.code] && r.events.length; });
  if (!need.length) return;
  var done = 0, total = need.length;
  need.forEach(function (r) { _esFillBusy[r.code] = true; });
  var q = need.slice();
  var worker = async function () {
    while (q.length) {
      var r = q.shift();
      try { var f = await _esFillOne(r); if (f) _esFill[r.code] = f; } catch (e) { hush('etf-screen', e); }
      done++;
      _esMsg = '計算填息率 ' + done + '/' + total + '（Yahoo 日線，當日快取）';
      renderEtfScreen();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  need.forEach(function (r) { delete _esFillBusy[r.code]; });
  try { localStorage.setItem(ES_FILL_LS, JSON.stringify({ day: today, map: _esFill })); } catch (e) {}
  _esMsg = '';
}

// 目前分類的前 20 名（第一輪 → 前 30 → 第二輪）
function _esRank() {
  if (!_esBase) return null;
  var all = _esMetrics(_esBase).filter(function (r) { return r.grp === _esGroup; });
  var rank = all.filter(function (r) { return !r.young; });
  ['tr12', 'y12', 'g12', 'size'].forEach(function (k) { _esPct(rank, k, 1); });
  _esScore(rank, ES_W1);
  rank.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
  var short = rank.slice(0, ES_TOP1);
  short.forEach(function (r) {
    var f = _esFill[r.code];
    r.fill = f && f.n ? f.filled / f.n * 100 : null;
    r.fillN = f ? f.filled + '/' + f.n : null;
    r.fillDays = f ? f.days : null;
    esFlagData(r, f);
    var m = (typeof _divMeta !== 'undefined' && _divMeta[r.code]) || {};
    var mg = (typeof _divFeePct === 'function') ? _divFeePct(m.mgmt) : null, cu = (typeof _divFeePct === 'function') ? _divFeePct(m.cust) : null;
    r.fee = (mg != null && cu != null) ? mg + cu : null;
  });
  _esPct(short, 'fill', 1);
  _esPct(short, 'fee', -1);
  _esScore(short, ES_W2);
  short.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
  short.forEach(function (r, i) { r.rank = i + 1; });
  var top = short.slice(0, ES_TOP);
  // ── 自己持有或關注的，不管排第幾都要列出來 ──
  //
  // 這張表只列前 20 名，而一個分類有上百檔（2026-11-18 實測市值型 117 檔）。
  // 排到 21 名之後就整檔消失，畫面上也沒有任何跡象，於是「找不到 00922」
  // 看起來像資料漏抓，實際上是被截掉。
  //
  // 而且這正好是最需要看到的那幾檔：這張表的用途是比較買進與換股，
  // 手上那幾檔是比較的基準，基準不在表上就比不了。
  //
  // 補進來的那幾列照樣算所有指標，只有名次那一欄要標出「不在前 20」，
  // 不然會讓人以為它排在補進來的位置。
  var mineSet = {};
  (function () {
    var sm = (typeof _sharesMap !== 'undefined' && _sharesMap) || {};
    Object.keys(sm).forEach(function (c) { if (sm[c] > 0) mineSet[String(c)] = 'held'; });
    if (typeof _wtLoad === 'function' && typeof _wtList !== 'undefined' && !_wtList) _wtLoad();
    ((typeof _wtList !== 'undefined' && _wtList) || []).forEach(function (c) {
      if (!mineSet[String(c)]) mineSet[String(c)] = 'watch';
    });
  })();
  var inTop = {};
  top.forEach(function (r) { inTop[r.code] = 1; });
  var extra = rank.filter(function (r) { return mineSet[r.code] && !inTop[r.code]; });
  extra.forEach(function (r) { r.mine = mineSet[r.code]; r.outRank = true; });
  top = top.concat(extra);
  var fresh = all.filter(function (r) { return r.young; });          // 上市未滿一年：另列「新上市 ETF」表，不排名
  top.concat(fresh).forEach(function (r) { if (_esLive[r.code] > 0) _esDerive(r, _esLive[r.code]); });
  _esShown = top.concat(fresh).map(function (r) { return { code: r.code, mkt: r.mkt }; });
  return { top: top, short: short, fresh: fresh, total: all.length, young: fresh.length,
           extra: extra.length };
}

var _esLive = {}, _esChg = {}, _esShown = [], _esLiveTimer = null, _esLiveAt = null;
async function _esLiveTick(always) {
  var wrap = document.getElementById('wt-screen-wrap');
  if (!wrap || wrap.style.display === 'none' || document.hidden || !_esShown.length || typeof fetchSnapshots !== 'function') return;
  if (!always && typeof _twOpen === 'function' && !_twOpen()) return;       // 盤後只在進頁時抓一次最後價
  try {
    var sn = await fetchSnapshots(_esShown.map(function (x) { return { exchange: x.mkt === 'OTC' ? 'OTC' : 'TSE', code: x.code }; }));
    // change_rate 一併存：評比頁沒有合約參考價，現價要上漲跌色就靠這個
    (sn || []).forEach(function (x) {
      if (x && x.code && x.close > 0) {
        _esLive[x.code] = +x.close;
        if (x.change_rate != null) _esChg[x.code] = +x.change_rate;
      }
    });
    _esLiveAt = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 19);
    renderEtfScreen();
  } catch (e) { /* 券商連線中斷 → 維持開頁價格 */ }
}
function _esLiveStart() {
  _esLiveTick(true);
  if (!_esLiveTimer) _esLiveTimer = setInterval(function () { _esLiveTick(false); }, 30000);
}

var _esBasePromise = null, _esStale = null, _esRetryTimer = null;
// 最後一次完整成功的資料（不限日期）：今天讀取失敗時先沿用，畫面標示資料日期
function _esLastGood() {
  try { var c = JSON.parse(localStorage.getItem(ES_LS) || 'null'); return c && c.base ? c.base : null; } catch (e) { return null; }
}
function _esGetBase(force) {
  if (!force && _esBase && _esBase.day === _divTwDate().iso) return Promise.resolve(_esBase);
  if (_esBasePromise) return _esBasePromise;
  _esBasePromise = _esLoadBase(force).then(function (b) { _esBase = b; _esStale = null; return b; })
    .catch(function (e) {
      var old = _esLastGood();
      if (!old) throw e;
      _esBase = old; _esStale = old.day;
      // 2 分鐘後自動再試一次（使用者不用自己按重新整理）
      clearTimeout(_esRetryTimer);
      _esRetryTimer = setTimeout(function () { _esStale && startEtfScreen(false); }, 120000);
      return old;
    })
    .finally(function () { _esBasePromise = null; });
  return _esBasePromise;
}
async function startEtfScreen(force) {
  if (_esBusy) return;
  _esBusy = true;
  try {
    await _esGetBase(force);
    _esMsg = '';
    renderEtfScreen();
    _esLiveStart();
    await _esLoadExtra();
  } catch (e) {
    _esMsg = '讀取失敗：' + e.message + '（稍後按「↻ 重新整理」再試）';
  } finally { _esBusy = false; renderEtfScreen(); }
}
// 前 30 名的費用，加上「表上看得到的每一列」的填息（切換分類時也會呼叫）
async function _esLoadExtra() {
  var rk = _esRank();
  if (!rk) return;
  // 前 30 名要費用；不列入排名的那幾列要掛牌日期，才分得出是新上市還是
  // 基準日沒有成交。兩者都在官方規格裡，一起抓。
  var codes = rk.short.map(function (r) { return r.code; })
    .concat((rk.fresh || []).map(function (r) { return r.code; }));
  if (typeof divMetaLoad === 'function') { divMetaLoad(codes).then(renderEtfScreen).catch(function (e) { hush('etf-screen', e); }); }
  _esLoadFreq().then(renderEtfScreen).catch(function (e) { hush('etf-screen', e); });
  // 填息要算「表上列出來的那些」，不是「前 30 名」。
  // 舊寫法只排 short，標「新」的幾列永遠沒算過，表上是空的。
  // 空值分成 X 與 — 之後這件事更嚴重：沒算過會被標成「日線抽不到」，
  // 那是講錯話——根本沒去抽。實測高息類 00408A、00406A、00400A、00998A 四檔中招。
  var seen = {}, need = [];
  rk.short.concat(rk.top, rk.fresh).forEach(function (r) {
    if (seen[r.code]) return;
    seen[r.code] = 1; need.push(r);
  });
  await _esEnsureFill(need);
  renderEtfScreen();
}
function esSetGroup(k) {
  _esGroup = k;
  try { localStorage.setItem(ES_GROUP_LS, k); } catch (e) {}
  renderEtfScreen();
  if (_esBase) _esLoadExtra();
}
function esSortCol(key) {
  _esSort = (_esSort === key + 'Desc') ? key + 'Asc' : key + 'Desc';
  try { localStorage.setItem(ES_SORT_LS, _esSort); } catch (e) {}
  renderEtfScreen();
}

// 填息率顯示：「(4/4) 100%」次數在前、比例固定寬度靠右，各列的 % 才會上下對齊
// 評比排名前的配息頻率標記。關注清單拿掉名稱欄之後完全看不到頻率，
// 而這一欄的寬度是被表頭「評比排名」四個字擐開的（72px），
// 內容最寬只有 13px（「14」），裡面空著約 50px。
// 實測加一個中文字後欄寬與表格最小寬完全沒變（1581 → 1581）。
//
// 頻率來源與「預估年配」用的是同一個（_esPerYear），兩欄不會各說各話。
// s＝除息間隔月數。實測分佈：月 58、雙 2、季 121、半 26、年 41。
var ES_FREQ_CH = { 1: '月', 2: '雙', 3: '季', 6: '半', 12: '年' };
var ES_FREQ_TIP = { 1: '月配', 2: '雙月配', 3: '季配', 6: '半年配', 12: '年配' };

function esFreqChip(code, step) {
  var per = (typeof _esPerYear === 'function') ? _esPerYear(code, step) : null;
  var m = per ? Math.round(12 / per) : null;
  var ch = (m && ES_FREQ_CH[m]) || '無';
  var tip = (m && ES_FREQ_TIP[m]) || '查不到配息頻率（未配息、個股或資料未揭露）';
  return '<span class="es-fq' + (m ? '' : ' es-fq-0') + '" title="' + tip + '">' + ch + '</span>';
}

// ═════ 評比排名（關注清單要用）═════
//
// 評比頁的「#」是二輪分數在「同類前 30 名」裡的名次，與已有的「類別排名」
// 不同：後者是一輪分數在同類全部 ETF 裡的名次，每一檔都有。
// 評比排名只有前 30 名有，其餘是「—」。
//
// 要跟評比頁算出同一個名次，二輪的填息率與內扣費用就必須到齊。
// 沒到齊就算，出來的名次會跟評比頁不一樣——兩頁數字對不起來比沒數字更糟。
// 所以 esRankPrep 先把關注清單所屬分類的前 30 名補齊（與評比頁共用當日快取）。
var _esRankAll = null, _esRankAllKey = '';

function _esRankKey() {
  return (_esBase ? (_esBase.d0 || '?') : '-') + '|'
    + Object.keys((typeof _esFill !== 'undefined' && _esFill) || {}).length + '|'
    + Object.keys((typeof _divMeta !== 'undefined' && _divMeta) || {}).length;
}

function esRankAll() {
  if (!_esBase) return {};
  var key = _esRankKey();
  if (_esRankAll && _esRankAllKey === key) return _esRankAll;
  var rows = _esMetrics(_esBase), map = {};
  ES_GROUPS.forEach(function (g) {
    var rank = rows.filter(function (r) { return r.grp === g.key && !r.young; });
    ['tr12', 'y12', 'g12', 'size'].forEach(function (k) { _esPct(rank, k, 1); });
    _esScore(rank, ES_W1);
    rank.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
    var short = rank.slice(0, ES_TOP1);
    short.forEach(function (r) {
      var f = (typeof _esFill !== 'undefined' && _esFill[r.code]) || null;
      r.fill = f && f.n ? f.filled / f.n * 100 : null;
      esFlagData(r, f);
      var m = (typeof _divMeta !== 'undefined' && _divMeta[r.code]) || {};
      var mg = (typeof _divFeePct === 'function') ? _divFeePct(m.mgmt) : null;
      var cu = (typeof _divFeePct === 'function') ? _divFeePct(m.cust) : null;
      r.fee = (mg != null && cu != null) ? mg + cu : null;
    });
    _esPct(short, 'fill', 1);
    _esPct(short, 'fee', -1);
    _esScore(short, ES_W2);
    short.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
    short.forEach(function (r, i) {
      map[r.code] = { rank: i + 1, label: g.label, listed: i < ES_TOP };
    });
  });
  _esRankAll = map; _esRankAllKey = key;
  return map;
}

// 把這些代號所屬分類的前 30 名補齊，排名才跟評比頁一致
async function esRankPrep(codes) {
  if (!_esBase) return;
  var rows = _esMetrics(_esBase), want = {};
  (codes || []).forEach(function (c) {
    var r = rows.filter(function (x) { return x.code === String(c); })[0];
    if (r) want[r.grp] = 1;
  });
  var need = [], seen = {};
  ES_GROUPS.forEach(function (g) {
    if (!want[g.key]) return;
    var rank = rows.filter(function (r) { return r.grp === g.key && !r.young; });
    ['tr12', 'y12', 'g12', 'size'].forEach(function (k) { _esPct(rank, k, 1); });
    _esScore(rank, ES_W1);
    rank.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
    rank.slice(0, ES_TOP1).forEach(function (r) { if (!seen[r.code]) { seen[r.code] = 1; need.push(r); } });
  });
  if (!need.length) return;
  var ncodes = need.map(function (r) { return r.code; });
  if (typeof divMetaLoad === 'function') { try { await divMetaLoad(ncodes); } catch (e) { hush('etf-screen', e); } }
  try { await _esEnsureFill(need); } catch (e) { hush('etf-screen', e); }
}

// ═════ 空值有兩種，要分得出來 ═════
//   X ＝資料源沒給。Yahoo 日線抽不到、資料檔沒這檔。重新整理有機會會有。
//   — ＝資料拿到了，但這個數字在這個情況下算不出來。樣本不足或不適用，重抓也沒用。
//
// 兩者混用的話，「只配過一期所以比不出走向」會被讀成「系統壞了」，
// 使用者會去按重新整理——而那件事按幾次都不會變。
function esGap(tip) {   // X：抽不到
  return '<span class="na-gap" title="' + (tip || '資料源沒給這筆資料') + '">✕</span>';
}
function esDash(tip) {  // —：算不出來
  return '<span class="dm-dim"' + (tip ? ' title="' + tip + '"' : '') + '>—</span>';
}
// 填息的兩欄：沒除息事件是不適用，有事件卻沒結果就是日線抽不到
// ══════ 不列入排名的原因，分兩種 ══════
//
// 程式判斷「不列入排名」的條件只有一個：一年前基準日沒有收盤價。但這件事有兩種
// 完全不同的成因，而畫面上一律標成「上市未滿一年」。
//
// 2026-12-18 實測：00734B、00775B、00867B 都是 2019 年前後上市的債券 ETF，
// 一年前那一天收盤欄是「----」，就是當天沒有成交。它們被標成新上市，基準日
// 往後移一天就又回到排名裡。成交清淡不等於剛上市，兩者該不該參考完全相反：
// 剛上市是真的沒有歷史，成交清淡是歷史有、只差那一天。
//
// 判斷依據是官方規格裡的掛牌日期。規格還沒載入就說不知道，不猜。
// V1.1 只改標示，排名資格維持原樣；要改資格會動到排名母體，留到 V1.2 實驗。
function esYoungWhy(r) {
  var b = (typeof _esBase !== 'undefined' && _esBase) || null;
  var nom = b && b.nom12;
  var d = _esListedOf(r.code);
  if (!d || !nom) return 'unknown';
  return d > nom ? 'new' : 'noclose';
}

function esYoungTag(r) {
  var why = esYoungWhy(r);
  if (why === 'noclose') {
    return '<span class="es-tag es-dflag" title="一年前的基準日沒有成交，所以沒有一年期基準價，'
      + '不列入排名。這檔上市已經超過一年，不是新上市：基準日往後移一天就會回到排名裡">無基準價</span>';
  }
  if (why === 'unknown') {
    return '<span class="es-tag es-new-tag" title="沒有一年期基準價，不列入排名。'
      + '官方規格還沒載入，分不出是上市未滿一年還是基準日沒有成交">無基準價</span>';
  }
  return '<span class="es-tag es-new-tag" title="上市未滿一年，無一年期報酬與填息紀錄，不列入排名">新</span>';
}

// ══════ 資料完整度旗標 ══════
//
// 分數算得出來不代表資料是完整的。缺資料時 V1 會把那一項的權重分攤給其他項，
// 於是同一張排名表裡有些檔用六項評分、有些用五項，畫面上完全看不出差別。
// 這裡只負責把已知的缺漏標出來，不改任何計分方式。
//
// 判斷一律由資料本身決定，不寫死任何代號：寫死就只擋得住今天這一檔。
var ES_FLAG_TXT = {
  bars: '歷史日線不足',
  fee: '費用資料不足'
};

function esFlagData(r, f) {
  var w = [];
  // 日線不夠長，有幾次除息根本沒被算進填息率
  if (f && f.skip > 0) {
    w.push({ k: 'bars', msg: '近 12 個月有 ' + f.want + ' 次除息，其中 ' + f.skip
      + ' 次落在可取得的日線範圍之外（日線只有 ' + f.bars + ' 根，' + f.from
      + ' 起），填息率只用剩下的 ' + f.n + ' 次算出來，不能當成這檔的填息表現' });
  }
  r.dflag = w.length ? w : null;
  return r;
}

// 費用要等 r.fee 填好之後才判斷得了，所以另外一支，由顯示端呼叫
function esFlagsOf(r) {
  var w = (r.dflag || []).slice();
  if (r.fee == null && r.score != null) {
    w.push({ k: 'fee', msg: '查不到管理費或保管費，內扣費用這一項沒有參與評分，'
      + '它的權重被分攤給其他項目，與同表其他檔的評分基礎不同' });
  }
  return w;
}

function esFlagMark(r) {
  var w = esFlagsOf(r);
  if (!w.length) return '';
  var tip = w.map(function (x) { return ES_FLAG_TXT[x.k] + '：' + x.msg; }).join('\n');
  return '<span class="es-dflag" title="' + tip.replace(/"/g, '&quot;') + '">⚠</span>';
}

function esFillNA(r) {
  if (!r.events || !r.events.length) return esDash('近 12 個月沒有除息，沒有可算的樣本');
  // 算過了、有結果物但 n＝0：日線是抽到了，是除息日沒落在可取得的範圍內
  // （剛上市的檔常見）。這是算不出來，不是抽不到，按重新整理也不會變。
  var f = (typeof _esFill !== 'undefined' && _esFill[r.code]) || null;
  if (f) return esDash('除息日不在可取得的日線範圍內，算不出填息');
  return esGap('Yahoo 日線抽不到，按「重新整理」再試');
}
function esFillDaysNA(r) {
  var f = (typeof _esFill !== 'undefined' && _esFill[r.code]) || null;
  if (f && f.skip > 0) return esDash(ES_FLAG_TXT.bars + '，平均天數算出來不具代表性');
  // 算得出填息率但沒一次填成功：沒樣本可平均，不是抽不到
  if (f && !f.filled) return esDash('這段期間沒有一次填息，沒有天數可平均');
  return esFillNA(r);
}
// 保守年配與配息走向：頻率資料檔沒這檔是抽不到，有檔但期數不足是算不出來
function esSeqNA(r, needTwo) {
  var has = (typeof _esFreq !== 'undefined' && _esFreq && _esFreq[String(r.code)]);
  if (!has) return esGap('配息頻率資料檔沒收錄這檔');
  if (needTwo && r.seqN === 1) return esDash('只有 1 期紀錄，比不出走向');
  return esDash('沒有可用的配息紀錄可算');
}

// 只留次數比，百分比刪掉：5/6 跟 83% 是同一件事，而且分子分母本身就說明了樣本大小
// （1/1 的 100% 跟 6/6 的 100% 不是同一回事，百分比看不出來）。省下來的寬度給成本年配。
function _esFillTxt(r) {
  // 日線不夠長的，不顯示比率。顯示 1/1 會讓人以為百分之百填息，
  // 實際上另外三次根本沒被算到，這比沒有數字更會誤導。
  var f = (typeof _esFill !== 'undefined' && _esFill[r.code]) || null;
  if (f && f.skip > 0) {
    return '<span class="es-dflag-txt" title="' + ES_FLAG_TXT.bars + '：近 12 個月有 '
      + f.want + ' 次除息，只有 ' + f.n + ' 次落在可取得的日線範圍內（日線 '
      + f.bars + ' 根，' + f.from + ' 起）">' + ES_FLAG_TXT.bars + '</span>';
  }
  return '<span class="es-fratio">' + r.fillN + '</span>';
}

// ══════ 殖利率級距上色 ══════
//
// 級距取 10／15／20／25。2026-12-03 用現有配息與淨值資料實測全市場 164 檔，
// 股票型 59 檔落在五格的比例是 42／22／15／14／7，每一格都有東西，沒有哪一格吃掉一半。
// 債券型 105 檔有 104 檔在 10% 以下，那兩個分頁整欄會是同一個亮度。那不是上色失敗，
// 是債券本來就全在同一個水位；級距是絕對值，跨分頁同一把尺才比得出股債的差距。
//
// 用亮度不用色相：紅綠在這幾頁是漲跌，不能拿來分級。亮度分級與夜推「說明力」同一套慣例。
var ES_YB = [10, 15, 20, 25];
// 兩段補充說明抽成常數：債券分頁不上色，標題提示也要跟著拿掉，
// 否則那一頁會教使用者看一個那一頁沒有的東西。
var ES_YB_TIP_E = '&#10;字越亮級距越高：10% 以下／10～15／15～20／20～25／25% 以上，最高那一格另加底色';
var ES_YB_TIP_C = '&#10;亮度級距與「預估年配」同一把尺，兩欄的亮度差就是配息掉下來的幅度。&#10;數字前面的 ↓ 代表這一欄不到「預估年配」的一半，那個高配息多半是一次性的';
function esYbWrap(v) {
  if (v == null) return '';
  var i = 0;
  while (i < ES_YB.length && v >= ES_YB[i]) i++;
  // 每一格都包同一個殼，只有最高那一格多底色：殼上的 padding 一致，整欄才對得齊
  return '<b class="es-yb es-yb' + (i + 1) + '">' + v.toFixed(2) + '%</b>';
}

// 高配息撐不撐得住：保守年配不到預估年配的一半就標記。
//
// 門檻 50% 不是挑的整數，2026-12-03 實測 164 檔，這個比值的第 10 百分位是 49%，
// 中位數是 95%。所以「不到一半」等於全市場最極端的那一成。
// 為什麼要這個標記：照數值上色會把最亮的給最高的那一檔，而最高的那幾檔多半是一次性的。
// 實測 00947 預估 28.32%、保守 1.71%，只有 6% 撐得住；00918 是 22.79% 對 7.36%，32%。
// 沒有標記的話，這兩檔在畫面上會跟真的配得穩的那些長得一樣亮。
var ES_CONS_LOW = 50;
// plain：債券 ETF 分頁不上色也不標記。
// 2026-12-03 實測 105 檔債券 ETF，104 檔的預估年配在 10% 以下，最高的才 10.58%，
// 五個級距只用得到第一格，整欄同一個亮度等於沒上色；而且 105 檔沒有一檔的保守年配
// 掉到預估年配的一半以下，標記欄會是整欄空的佔位。兩個都拿掉，那一頁維持純文字。
// estRef：主動式分頁自己算一份預估年配，跟評比那一套在剛公告配息那幾天會差一期。
// 箭頭要跟畫面上看得到的那個數字比，不然會出現「標了箭頭，旁邊兩個數字却沒差一半」。
// 空值的原因分三層：借不到同類型時原因在算的那一步，要原原本本說出是哪一關卡住，
// 不能退回「沒有可用的配息紀錄」——那句話是錯的，紀錄有，是沒有同類可借。
function esConsNA(r) {
  var ci = r.consI;
  if (ci && ci.why) return esDash(ci.why);
  return esSeqNA(r, false);
}
// 借來的數字的說明。六個環節一次講完：配過幾期、借哪一組、幾筆觀察、門檻怎麼來、
// 怎麼算的、以及名稱判定對不對得上配息水位。
function _esConsTip(r) {
  var ci = r.consI;
  var t = '這一檔只配過 ' + ci.n + ' 期，自己的紀錄裡沒有高低可比，改借同類型的下修幅度。&#10;'
    + '同類型：' + ci.lb + '，' + ci.thN + ' 筆觀察'
    + (ci.borrow ? '（主動式自己的期數不夠，借同風格的被動組）' : '') + '。&#10;'
    + '門檻 ' + ci.th.toFixed(2) + '：這些 ETF 在某一期之後的一整年裡，最低一期剩下當期幾成，'
    + '取第 ' + ES_CONS_PCTL + ' 百分位——同類裡每四檔就有一檔掉得比這更兇。&#10;'
    + '算法：最近一期 ' + ci.base.toFixed(3) + ' × ' + ci.th.toFixed(2) + ' × 一年期數 ÷ 現價'
    + (ci.floor ? ' ＝ ' + ci.lent.toFixed(2) + '%。&#10;'
        + '但它自己配過更低的一期，照那一期算是 ' + ci.v.toFixed(2) + '%，這一欄取低的那個：'
        + '那個金額是真的發過的，不是推估，悲觀值不該比自己走過的低點還樂觀。' : '。');
  if (r.consMix) {
    t += '&#10;提醒：分類是看名稱判的，這一檔判成市值型，但預估年配已達被動高股息的中位數 '
      + r.consMix.med.toFixed(2) + '%（' + r.consMix.n + ' 檔）。'
      + '配息水位比較像高股息，而高股息那一組的門檻更低，借到的數字會比現在更保守。';
  }
  return t;
}
function esConsCell(r, plain, estRef) {
  // 債券分頁是純文字（那一頁整欄同一個水位，上色沒有分辨力）。借來的數字在那裡
  // 一樣要看得出是借來的，不然畫面上它跟自己配過的紀錄長得一模一樣。
  if (plain) {
    if (r.yCons == null) return esConsNA(r);
    var pt = r.yCons.toFixed(2) + '%';
    return (r.consI && r.consI.few)
      ? '<span class="es-cbor-p" title="' + _esConsTip(r) + '">' + pt + '</span>' : pt;
  }
  if (r.yCons == null) return '<i class="es-cflag"></i>' + esConsNA(r);
  // 借來的數字不標 ↓：這一欄跟預估年配的比值就是借來的門檻本身，一定會在同一個地方
  // 觸發，標了只是把門檻換個樣子再寫一次，不是另一個發現。箭頭的位子留著，整欄才對得齊。
  if (r.consI && r.consI.few) {
    return '<i class="es-cflag"></i><span class="es-cbor' + (r.consMix ? ' mix' : '')
      + '" title="' + _esConsTip(r) + '">' + esYbWrap(r.yCons) + '</span>';
  }
  var est = (estRef != null) ? estRef : r.yEst;
  var ratio = (est > 0) ? r.yCons / est * 100 : null;
  var low = (ratio != null && ratio < ES_CONS_LOW);
  // 標記放在數字前面而且固定寬度：放後面會把數字往左推，整欄的小數點就對不齊了
  return '<i class="es-cflag' + (low ? ' on' : '') + '"'
    + (low ? ' title="最差那一期只剩 ' + Math.round(ratio) + '% 的水準，這個配息多半是一次性的。'
        + '門檻 50%：全市場這個比值的第 10 百分位是 49%，中位數 95%。"' : '')
    + '>' + (low ? '↓' : '') + '</i>' + esYbWrap(r.yCons);
}
var ES_COLS = [
  // key, 標題, 格式, 說明
  ['watch', '關注', 'watch', '加入／移出關注清單（與「關注股票」頁籤同一份清單）'],
  ['rank', '#', 'int', '綜合排名'],
  ['code', '代號', 'code', ''],
  ['score', '綜合', 'f1', '各指標同類百分位加權：一年含息 25、近12月殖利率 25、填息率 20、一年價格 15、規模 10、內扣費用 5'],
  ['px', '現價', 'f2', '盤中每 30 秒更新（券商快照）；殖利率、成長率、折溢價跟著現價重算，排名維持開頁時的計算'],
  ['y1', '單次配', 'amtpct', '最近一期每股配息金額（含已公告未除息）與它的單次殖利率。&#10;兩個數字是同一筆錢，與「預估年配」同一個基準。&#10;金額標黃色＝已公告、還沒除息'],
  ['yEst', '預估年配', 'yld', '趨勢：最近一期（含已公告未除息）× 一年期數 ÷ 現價。配息調高調低都會立刻反映。&#10;這一欄一律用現價，回答的是「現在買進能領多少」。手上這些實際領多少看右邊的「成本年配」' + ES_YB_TIP_E],
  ['yCost', '成本年配', 'ycost', '最近一期 × 一年期數 ÷ 成本均價：我手上這些一年實際領多少。&#10;未持股留「—」，那一格本來就沒有答案。&#10;與左邊的「預估年配」是不同的問題：那一欄問現在買進能領多少，這一欄問已經買的現在領多少。&#10;成本是還原過的（券商記的已經扣掉領過的配息），與庫存頁同一個數字'],
  ['yCons', '保守年配', 'cons', '風險：回答「每一期都像最差那一期時，用現在的價格買進是多少」。&#10;'
    + '配過 3 期以上：取樣區間內最低一期 × 一年期數 ÷ 現價。'
    + '區間是年配 2 年、半年配與季配 1 年、雙月配與月配 6 個月。&#10;'
    + '配過 2 期以下：自己的紀錄裡沒有高低可比，改用最近一期 × 同類型的下修門檻 × 一年期數 ÷ 現價，'
    + '數字帶虛線底線，滑上去看借的是哪一組。'
    + '如果它自己配過更低的一期，取那一期——悲觀值不該比自己走過的低點還樂觀。&#10;'
    + '門檻每次開頁從配息紀錄現算，不是寫死的數字' + ES_YB_TIP_C],
  ['trend', '配息走向', 'trend',
    '看最近一次實際調整的方向，持平的期數不打斷走勢：&#10;'
    + '連升＝最近兩次以上調整都是升、轉升＝只最近一次是升、&#10;'
    + '升後平＝升過，但同一個金額已經配 3 期以上（超過全市場的調整節奏）、&#10;'
    + '固定＝每一期同一個數字、降後平、轉降、連降同理。&#10;'
    + '小字＝現在這個金額已配幾期／取樣區間共幾期。&#10;'
    + '後面的符號是波動度：· 從未調整、～ 小、※ 大（前四分之一）、— 期數不足'],
  ['y12', '近12月', 'pct', '近 12 個月殖利率：近 12 個月實際配息合計 ÷ 現價'],
  ['n12', '已配次數', 'cnt', '近 12 個月內已除息次數。新上市的次數不足，「近 12 月配」會因此偏低'],
  ['fill', '填息率', 'fill', '近 12 個月：已填息次數 ／ 除息次數（除息後收盤回到除息前收盤即算填息）。&#10;不印百分比：分子分母本身就說明了樣本大小，1/1 的 100% 與 6/6 的 100% 不是同一回事'],
  ['fillDays', '平均填息', 'days', '已填息者平均花幾個交易日'],
  ['g6', '半年價', 'sgn', '不含配息的價格變化：負值代表本金被侵蝕'],
  ['g12', '一年價', 'sgn', '不含配息的價格變化：負值代表本金被侵蝕'],
  ['tr6', '半年含息', 'sgn', '（現價＋期間配息）÷ 半年前收盤 − 1'],
  ['tr12', '一年含息', 'sgn', '（現價＋期間配息）÷ 一年前收盤 − 1：最公平的總成績'],
  ['size', '規模', 'size', '基金規模（億元）：受益權單位數 × 淨值'],
  ['fee', '內扣', 'fee', '管理費＋保管費（年率，級距制取最低級距）'],
  ['prem', '折溢價', 'sgn', '市價相對預估淨值；正＝溢價（買貴了）']
];

// 加入／移出關注清單：停留在評比頁（不跳頁），背景重新載入關注清單（補合約、報價、訂閱）
async function esWatchToggle(code) {
  code = String(code);
  if (typeof _wtLoad !== 'function') return;
  var list = _wtLoad(), i = list.indexOf(code);
  if (i >= 0) {
    if (typeof wtRemove === 'function') wtRemove(code);
    _esMsg = code + ' 已移出關注清單';
  } else {
    if (list.length >= WT_MAX) { _esMsg = '關注清單已達上限 ' + WT_MAX + ' 檔，請先到「關注股票」移除'; renderEtfScreen(); return; }
    list.push(code);
    _wtSave();
    _esMsg = code + ' 已加入關注清單';
    if (typeof startWatch === 'function') startWatch().catch(function (e) { hush('etf-screen', e); });
  }
  renderEtfScreen();
  setTimeout(function () { if (/關注清單/.test(_esMsg)) { _esMsg = ''; renderEtfScreen(); } }, 4000);
}

// 配息頻率標籤（接在代號後）。
// 月份一律取自「實際除息紀錄」，不用公開說明書上的月份——
// 那是收益評價月，比除息早約一個月，直接顯示會被誤認為除息月（配息資料頁已踩過）。
// 取最近一個完整週期（季配 4 次、半年配 2 次、年配 1 次），
// 固定用「近 13 個月」的話一半的年配檔會落空。
// 月配不列月份：紀錄本身不齊（有的近 13 月只出現 4 個月），列出來反而像漏配。
var _esFreq = null, _esMix = null, _esNext = null, _esFreqBusy = false, _esFreqDay = null;
async function _esLoadFreq() {
  if (_esFreq || _esFreqBusy) return;
  _esFreqBusy = true;
  var get = function (u) {
    return fetch(u, { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  };
  try {
    // 全市場簡稱一起抓。規模那一關也會抓同一個檔並順手記下來，但那一關在
    // 全市場規模讀取失敗、改用上次成功結果的那些日子不會跑到；保守年配的同類型門檻
    // 沒有簡稱就整個算不出來，所以這裡自己補一次，不靠另一關有沒有跑過。
    var r = await Promise.all([get('data/etf-freq.json'), get('data/etf-div-mix.json'),
      get('data/etf-div-next.json'), _esNames ? Promise.resolve(null) : get('data/etf-nav.json')]);
    if (r[3] && r[3].names) _esNames = r[3].names;
    _esFreq = (r[0] && r[0].map) || {};
    _esFreqDay = (r[0] && r[0].updated) || null;   // 名單的日期，用來說明「為什麼沒有這一檔」
    _esMix = (r[1] && r[1].map) || {};
    _esNext = (r[2] && r[2].map) || {};
  } catch (e) { hush('etf-screen', e); _esFreq = _esFreq || {}; _esMix = _esMix || {}; }
  _esFreqBusy = false;
}
function _esFreqTag(code) {
  if (!_esFreq) return '';
  var f = _esFreq[String(code)];
  var s = f ? f.s : null, t = (f && f.t) || '';
  var wrap = function (txt, tip) { return '<span class="es-freq" title="' + tip + '">(' + txt + ')</span>'; };
  // 括號整個不見與括號裡寫 N/A，在表上是兩種看起來完全不同的東西，
  // 但原因都只是「來源沒有這一檔的頻率」。原本名單裡沒有的那幾檔是整個不印，
  // 看起來像這一欄壞掉。兩種都印 N/A，差別寫在滑過去的說明裡：
  //   名單裡有、頻率是 N/A → 來源查過了，沒有標頻率。
  //   名單裡沒有這一檔     → 來源還沒涵蓋到，新掛牌的通常是這一種。
  if (!f) return wrap('N/A', '配息頻率：來源（MoneyDJ）的名單還沒有這一檔，'
    + '新掛牌的通常要等它更新才會出現。'
    + (_esFreqDay ? '這份名單的日期是 ' + _esFreqDay + '。' : ''));
  if (s === 1) return wrap('月配', '配息頻率：月配（來源 MoneyDJ）');
  if (!s || 12 % s) {
    // 來源自己就寫 N/A 的，說明要講「查過了但沒標」，不能只把 N/A 重複一次
    var na = (!t || t === 'N/A');
    return wrap(na ? 'N/A' : t, na
      ? '配息頻率：來源（MoneyDJ）查過這一檔，但沒有標配息頻率'
      : '配息頻率：' + t + '（來源 MoneyDJ）');
  }
  // 月份的推法搬到除息紀錄合併表，三頁同一套。
  // 原本這裡是自己寫的一套：拿最後一次除息的月份，無條件照頻率往後推一輪，
  // 沒發生過的標「?」。那個推法對半年配是錯的——00922 的章程寫「3 月、10 月起算」，
  // 實際間隔是 5,7,5,7，照 6 個月往後推會推到不存在的月份。
  // 合併表那一套先量這一檔自己的間隔，間隔不等於頻率就不推。
  var fo = (typeof drMonthsDeclared === 'function') ? drMonthsDeclared(String(code), s) : null;
  if (!fo) {
    return wrap(t, '配息頻率：' + t + '。'
      + ((typeof drReady === 'function' && !drReady()) ? '除息紀錄還在載入，載完會補上月份'
                                                       : '查不到實際除息紀錄，無法列出月份'));
  }
  var dv = {};
  fo.derived.forEach(function (x) { dv[x] = 1; });
  var txt = fo.ms.map(function (m) {
    return dv[m] ? '<span class="divest-fmo-d">' + m + '*</span>' : String(m);
  }).join(',') + (fo.partial ? '…' : '');
  if (fo.ms.length === 1 && !fo.partial) txt += '月';
  var tip = t + '。月份取自實際除息紀錄（共 ' + fo.n + ' 次，最後一次 ' + fo.last + '）';
  if (fo.derived.length) {
    tip += '；標 * 的還沒實際除息過，是依'
      + (fo.measured ? '這一檔實測的間隔' : '宣告的頻率') + '（' + s + ' 個月）往後推的'
      + (fo.measured ? '' : '；這一檔自己的間隔還沒量到，只有一期紀錄');
  } else if (fo.partial) {
    tip += '；這一檔實測的除息間隔不等於宣告的頻率，不照間隔往後推：推出來會錯月份。列出的是已經發生的';
  }
  return wrap(txt, tip);
}

function renderEtfScreen() {
  var wrap = document.getElementById('wt-screen-wrap');
  if (!wrap || wrap.style.display === 'none') return;
  var held = (typeof _sharesMap !== 'undefined' && _sharesMap) || {};
  if (typeof _wtLoad === 'function' && !_wtList) _wtLoad();
  var watched = {}; (typeof _wtList !== 'undefined' && _wtList || []).forEach(function (c) { watched[c] = true; });

  var h = '<div class="tr-toolbar es-bar">' + ES_GROUPS.map(function (g) {
    return '<button class="tx-subtab' + (g.key === _esGroup ? ' active' : '') + '" onclick="esSetGroup(\'' + g.key + '\')">' + g.label + '</button>';
  }).join('') +
    '<button class="btn-query" onclick="startEtfScreen(true)">↻ 重新整理</button>' +
    (_esStale ? '<span class="es-info swap-warn">今日資料讀取失敗（代理服務忙碌），暫用 ' + _esStale.slice(5).replace('-', '/') + ' 的資料，2 分鐘後自動重試</span>' : '') +
    // 重建期間階段訊息由下面的進度條出，這裡就不再講一次同一句
    '<span class="es-info">' + (((!_esBase && _esBusy) ? '' : _esMsg) || (_esBase ? '資料日 ' + (_esBase.d0 || '—') + '（半年前 ' + (_esBase.d6 || '—') + '、一年前 ' + (_esBase.d12 || '—') + '）' +
      (_esLiveAt ? '｜現價更新 ' + _esLiveAt : '') + '｜點列展開配息與走勢' : '')) + '</span></div>';
  // 只列前 20 名這件事要寫出來。不寫的話，一個分類有上百檔卻只看到 20 列，
  // 找不到某一檔會被當成資料漏抓。
  var _rkInfo = _esBase ? _esRank() : null;
  if (_rkInfo) {
    h += '<div class="es-cut nb-keep">這一類共 <b>' + _rkInfo.total + '</b> 檔，'
      + '其中 <b>' + (_rkInfo.total - _rkInfo.young) + '</b> 檔列入排名。'
      + '上面列的是<b>前 ' + ES_TOP + ' 名</b>'
      + (_rkInfo.extra ? '，加上你持有或關注、但不在前 ' + ES_TOP + ' 名的 <b>' + _rkInfo.extra + '</b> 檔（名次標「外」）' : '')
      + (_rkInfo.young ? '，以及上市未滿一年、不列入排名的 <b>' + _rkInfo.young + '</b> 檔' : '')
      + '。其餘沒有列出來。</div>';
  }
  if (!_esBase) {
    // 等候畫面：全市場重建要等很久，只有一行字的話，卡住與正常等待分不出來。
    // 這一段每換一次階段就會重畫，所以把手要認得現有的那個盒子，不能每次都重開。
    wrap.innerHTML = h + '<div id="es-load-box"></div>';
    if (_esBusy) {
      if (!_esLoadH) _esLoadH = waitBegin('es-load-box', { stages: ES_LOAD_T, patient: true });
      else _esLoadH.repaint('es-load-box');
    } else {
      document.getElementById('es-load-box').innerHTML =
        '<div class="modal-loading">' + (_esMsg || '讀取中…') + '</div>';
    }
    return;
  }

  var rk = _esRank();
  // 新上市不再另列一張表：兩張表各自有內部捲軸，滑鼠停在哪裡決定捲到誰。
  // 合一之後預設依「綜合」排，新上市沒分數會沉底，看起來跟分開差不多；
  // 真正的差別在於改成依「預估年配」等欄位排序時，新舊會交錯直接比 —— 兩張表做不到。
  var rows = rk.top.concat(rk.fresh);
  var key = _esSort.replace(/(Asc|Desc)$/, ''), asc = /Asc$/.test(_esSort);
  // 新上市沒有名次，同值時用它做次序會拿到 undefined；給一個排在所有名次之後的值
  var rnk = function (r) { return r.rank == null ? 9999 : r.rank; };
  if (key !== 'score') {
    var gv = (key === 'yCost')
      ? function (r) { return esCostYieldVal(r.code, r.yEst, r.px); }
      : function (r) { return r[key]; };
    rows.sort(function (a, b) {
      var va = gv(a), vb = gv(b);
      if (va == null && vb == null) return rnk(a) - rnk(b);
      if (va == null) return 1;
      if (vb == null) return -1;
      var c = typeof va === 'string' ? va.localeCompare(vb, undefined, { numeric: true }) : va - vb;
      return (asc ? c : -c) || rnk(a) - rnk(b);
    });
  } else {
    rows.sort(function (a, b) { return rnk(a) - rnk(b); });
    if (asc) rows.reverse();
  }

  var dim = function (s) { return '<span class="dm-dim">' + s + '</span>'; };
  var sg = function (v, d) { if (v == null) return dim('—'); var cls = v > 0 ? 'up' : (v < 0 ? 'down' : ''); return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(d == null ? 2 : d) + '%</span>'; };
  var fmt = function (r, c) {
    var v = r[c[0]];
    switch (c[2]) {
      // 補進來的那幾列沒有前 20 的名次，標出來，不然會被當成排在這個位置
      case 'int': return r.outRank
        ? '<span class="es-tag es-out" title="不在前 20 名。這一列是因為你'
          + (r.mine === 'held' ? '持有' : '關注') + '它才列出來，指標照樣算，只是沒有名次">外</span>'
        : (v == null ? dim('—') : v);   // 新上市沒有名次，不能讓它印出 undefined
      // 「持」挪到代號前面，與關注股票那幾個子頁籤一致，而且不再用紅色：
      // 紅綠在這一頁是漲跌，拿來標「有沒有持有」會跟現價那幾欄互相干擾。
      // 「關」「新」留在代號後面：那兩個講的是這檔 ETF 本身的屬性，
      // 「持」講的是我跟它的關係，位置分開才看得出是兩回事。
      case 'code': return ((typeof _wtHeldTag === 'function') ? _wtHeldTag(v)
            : (held[v] > 0 ? '<span class="es-tag es-held" title="目前持有">持</span>' : ''))
        + '<span class="code-link" title="' + (r.name || '').replace(/"/g, '&quot;') + '（點代號看線圖，點列展開配息明細）" onclick="openChartPop(\'' + v + '\')">' + v + '</span>' + _esFreqTag(v) +
        (watched[v] ? '<span class="es-tag es-watch" title="已在關注清單">關</span>' : '')
        // 不標的話，一排「—」會被讀成「這檔資料抓不到」，而不是「它還沒有一年歷史」
        + (r.young ? esYoungTag(r) : '');
      case 'txt': return v || '';
      // 綜合分數旁掛資料完整度旗標：分數算得出來不代表每一項都有參與評分
      case 'f1': return v == null ? dim('—')
        : '<b>' + v.toFixed(1) + '</b>' + (c[0] === 'score' ? esFlagMark(r) : '');
      // 現價依當日漲跌上色，與關注清單、債券、主動式、新上市四個頁籤同一個寫法
      case 'f2': {
        if (v == null) return dim('—');
        var cv = (_esChg[r.code] != null) ? _esChg[r.code]
          : ((typeof wtChgPct === 'function') ? wtChgPct(r.code, v) : null);
        return cv == null ? v.toFixed(2)
          : '<span class="' + colorClass(cv) + '">' + v.toFixed(2) + '</span>';
      }
      case 'pct': return v == null ? dim('—') : v.toFixed(2) + '%';
      case 'yld': return v == null ? dim('—') : esYbWrap(v);
      case 'ycost': return esCostCell(r.code, r.yEst, r.px);
      case 'cons': return esConsCell(r);
      // 金額固定寬度右對齊，整欄才排得齊；每一列都有，所以不拆行
      case 'amtpct': return v == null ? dim('—')
        : '<span class="es-amt' + (r.y1Ann ? ' es-amt-ann' : '') + '"'
            + (r.y1Ann ? ' title="已公告、還沒除息"' : '') + '>'
            + (r.y1Amt != null ? r.y1Amt.toFixed(3) : '—') + '</span>' + v.toFixed(2) + '%';
      case 'fill': return v == null ? (_esFillBusy[r.code] || (_esMsg && /填息/.test(_esMsg)) ? '<span class="const-spin"></span>' : esFillNA(r)) : _esFillTxt(r);
      case 'days': return v == null
        ? (_esFillBusy[r.code] ? '<span class="const-spin"></span>' : esFillDaysNA(r)) : v.toFixed(1) + ' 天';
      case 'cnt': return v == null ? dim('—') : v + ' 次';
      case 'trend': return v == null ? esSeqNA(r, true) : esTrendHtml(r);
      case 'sgn': return (c[0] === 'prem') ? esPremHtml(r, sg) : sg(v);
      case 'size': return esSizeHtml(r);
      case 'fee': return v == null ? dim('—') : v.toFixed(2) + '%';
      // 按鈕上的字是「按下去會發生什麼」，不是「現在是什麼狀態」。
      // 「✓ 已關注」讀起來像狀態標示，讓人不確定點下去會不會取消。
      case 'watch': return watched[r.code]
        ? '<button class="swap-mini es-wbtn on" title="取消關注" onclick="esWatchToggle(\'' + r.code + '\')">－ 關注</button>'
        : '<button class="swap-mini es-wbtn off" title="加入關注清單" onclick="esWatchToggle(\'' + r.code + '\')">＋ 關注</button>';
    }
    return '';
  };
  h += '<div class="inv-table-wrap es-wrap"><table class="inv-table es-table"><thead><tr>' + ES_COLS.map(function (c) {
    var sortable = c[0] !== 'rank' && c[0] !== 'watch';
    var k = c[0] === 'rank' ? 'score' : c[0];
    var on = sortable && _esSort.indexOf(k) === 0 && _esSort.replace(/(Asc|Desc)$/, '') === k;
    return '<th class="' + (/^(code|name)$/.test(c[0]) ? '' : 'num ') + (sortable ? 'sort-th' + (on ? ' sorted' : '') : '') + _esStaticCls(c[0]) + '"' +
      (sortable ? ' onclick="esSortCol(\'' + k + '\')"' : '') + (_esStaticTip(c[0], c[3]) ? ' title="' + _esStaticTip(c[0], c[3]) + '"' : '') + '>' + c[1] +
      (sortable ? '<span class="sort-ind">' + (on ? (asc ? '▲' : '▼') : '↕') + '</span>' : '') + '</th>';
  }).join('') + '</tr></thead><tbody>';
  rows.forEach(function (r) {
    var open = _esOpen === r.code;
    h += '<tr class="es-row' + (open ? ' es-row-open' : '') + '" onclick="esRowClick(event,\'' + r.code + '\')">' + ES_COLS.map(function (c) {
      return '<td class="' + (c[0] === 'code' ? 'inv-code' : (c[0] === 'name' ? 'inv-name' : (c[0] === 'watch' ? 'es-wcell' : 'num'))) + '">' + fmt(r, c) + '</td>';
    }).join('') + '</tr>';
    if (open) h += '<tr class="es-drow"><td colspan="' + ES_COLS.length + '" class="es-dslot" data-code="' + r.code + '"></td></tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    esStaticNote(ES_COLS.map(function (c) { return c[0]; }).filter(function (k) { return !/^(watch|code|px)$/.test(k); })) +
    '<dt>綜合分</dt><dd>各指標在同類中的<b>百分位</b>加權：' +
    '<code>一年含息 25 ＋ 近12月殖利率 25 ＋ 填息率 20 ＋ 一年價格 15 ＋ 規模 10 ＋ 內扣費用 5</code>。' +
    '內扣費用只對前 ' + ES_TOP1 + ' 名計算；填息率表上每一列都算。</dd>' +
    '<dt>兩欄殖利率的亮度</dt><dd>「預估年配」與「保守年配」用<b>同一把尺</b>分五個亮度：' +
    '<code>10% 以下／10～15／15～20／20～25／25% 以上</code>，最高那一格另加底色。' +
    '不用紅綠是因為那兩個色在這幾頁是漲跌。' +
    '級距取自實測：全市場股票型 ETF 落在這五格的比例是 <code>42／22／15／14／7</code>，每一格都有東西。' +
    '<b>債券 ETF 那一頁不上色</b>：105 檔裡有 104 檔在 10% 以下，最高的才 10.58%，' +
    '五個級距只用得到第一格，整欄同一個亮度等於沒上色；而且 105 檔沒有一檔的保守年配' +
    '掉到預估年配的一半以下，標記也是整欄空的。那一頁維持純文字。' +
    '<br>兩欄的亮度差就是配息掉下來的幅度。「保守年配」數字前面的 <b>↓</b> ' +
    '代表它不到「預估年配」的一半，那個高配息多半是一次性的。' +
    '這個門檻是全市場這個比值的第 10 百分位（實測 49%，中位數 95%），不是挑的整數。' +
    '<br>亮度只講水位，不講撐不撐得住。最亮的那幾檔常常是把資本利得配出來的，' +
    '所以要配上 ↓ 一起看：只看亮度會挑到最不可靠的那一檔。</dd>' +
    '<dt>單次配</dt><dd>左邊是<b>最近一期每股配息金額</b>（含已公告未除息），' +
      '右邊是它除以現價的單次殖利率。兩個數字是同一筆錢，' +
      '與「預估年配」同一個基準（那一欄就是這個金額×一年期數）。' +
      '金額標黃色代表已公告、還沒除息。</dd>' +
    '<dt>配息走向怎麼讀</dt><dd>三個資訊，要一起看。<br>'
      '<b>標籤</b>看最近一次<b>實際調整</b>的方向，持平的期數不打斷走勢：'
      '<code>連升＝最近兩次以上都是升、轉升＝只最近一次是升、'
      '固定＝每期同一個數字、轉降、連降同理</code>。'
      '階梯式調升的檔（升一次、持一期、再升）不會因為採在平台上就被標成停滞。<br>'
      '<b>停得夠久就不再是走勢</b>：同一個金額配到第 3 期改標「升後平」或「降後平」。'
      '這個 3 不是自訂的：實測有調整紀錄的檔，調整間隔的四分位全部是 1——'
      '還在調整階段就幾乎每期都在動，所以配到第 3 期已經是打破自己的節奏。'
      '升後平與降後平分開，是因為升到高點鎸住跟降到底才不動是兩回事。<br>'
      '<b>小字</b>是「現在這個金額已配幾期／取樣區間共幾期」，兩邊都是期數。'
      '00934（0.25→0.25→0.30→0.30→0.33→0.50→0.50）是 <b>連升 2/7</b>：0.50 配了兩期；'
      '00406A（0.128→0.138→0.138→0.138）是 <b>升後平 3/4</b>：0.138 配了三期，已經停了。<br>'
      '<b>符號</b>是波動度，用每期變動率的標準差（不是金額的，否則金額大的會被誤判）：'
      '<span class="es-vol es-vol-0">·</span> 從未調整、'
      '<span class="es-vol es-vol-s">～</span> 波動小、'
      '<span class="es-vol es-vol-b">※</span> 波動大（門檻取全市場的前四分之一，不自訂數字）、'
      '<span class="es-vol es-vol-na">—</span> 只有 2 期、算不出標準差。<br>'
      '<b>同樣是連升，※ 跟 ～ 是兩回事</b>：連升～是穩定累積'
      '（實例 00981B，0.063～0.064 七期），連升※ 是成長來自大幅跳動'
      '（實例 00947，0.12→0.12→0.3→2）。</dd>' +
    '<dt>走向不是預測</dt><dd>它描述的是這條序列<b>已經</b>長成什麼樣，' +
      '不是下一期會怎樣。「連降」不等於下一期還會再降。</dd>' +
    '<dt>空格的兩種意思</dt><dd><span class="na-gap">✕</span> 是<b>資料源沒給</b>' +
      '（日線抽不到、資料檔沒收錄這檔），按「重新整理」有機會會有；' +
      '<span class="dm-dim">—</span> 是<b>資料拿到了但算不出來</b>（樣本不足、不適用），重抓也不會變。' +
      '滑過去會說是哪一種。</dd>' +
    '<dt>範圍</dt><dd>本類共 ' + rk.total + ' 檔：排名前 ' + ES_TOP + ' 名，加上標「新」的 ' + rk.young + ' 檔全列。' +
    '已排除槓桿／反向與期貨商品型。</dd>' +
    '<dt>標「新」的那幾檔怎麼看</dt><dd>上市未滿一年，缺一年期報酬與填息紀錄，' +
    '綜合、名次、填息率、一年價格、一年含息、內扣這幾欄會是「—」，' +
    '<b>那是沒有資格算，不是資料抓不到</b>。殖利率要看「預估年配」：' +
    '「近 12 月配」會因為配息次數不足而偏低（旁邊的「已配次數」就是這個意思）。' +
    '預設依綜合排序時它們會在最下面；改依預估年配或規模排，就會跟老牌的交錯比較。</dd>' +
    '<dt>讀法</dt><dd>含息報酬未計再投入；價格成長為負代表淨值被配息侵蝕。</dd>' +
    '<dt>資料來源</dt><dd>TWSE／TPEx 官方行情與除權息結果表、Yahoo 日線（填息）。歷史統計，非投資建議。</dd>' +
    '</dl></div>';

  // 重繪時保留已展開的明細（圖已畫好、資料已載入），不重建 → 即時價格每 30 秒刷新也不會閃
  var keep = _esOpen ? wrap.querySelector('.es-detail[data-code="' + _esOpen + '"]') : null;
  if (keep) keep.remove();
  wrap.innerHTML = h;
  esMountDetail(wrap.querySelector('.es-dslot'), keep);
}
// 新上市 ETF 已併入主表，ES_NCOLS 僅供關注頁籤參考欄位定義使用
try { localStorage.removeItem('etf_screen_new_sort_v1'); } catch (e) {}   // 舊的排序記憶已無用
var ES_NCOLS = [
  ['watch', '關注', 'watch', '加入／移出關注清單'],
  ['code', '代號', 'code', ''],
  ['px', '現價', 'f2', '盤中每 30 秒更新（券商快照）'],
  ['y1', '單次配', 'pct', '單次殖利率：最近一次配息 ÷ 現價'],
  ['yEst', '預估年配', 'yld', '預估年殖利率：最近一次配息 × 年配息次數 ÷ 現價（新 ETF 看這欄，近 12 月配會因配息次數不足而偏低）&#10;字越亮級距越高：10% 以下／10～15／15～20／20～25／25% 以上'],
  ['n12', '已配次數', 'cnt', '上市以來（近 12 個月內）已除息次數'],
  ['g6', '半年價格', 'sgn', '不含配息的價格變化（上市未滿半年顯示 —）'],
  ['tr6', '半年含息', 'sgn', '（現價＋期間配息）÷ 半年前收盤 − 1（上市未滿半年顯示 —）'],
  ['size', '規模', 'size', '基金規模（億元）：受益權單位數 × 淨值'],
  ['prem', '折溢價', 'sgn', '市價相對預估淨值；正＝溢價（買貴了）']
];
var _esOpen = null;
function esRowClick(ev, code) {
  if (ev && ev.target && ev.target.closest('button, a, input, .code-link')) return;   // 按鈕／代號連結各有用途
  _esOpen = (_esOpen === code) ? null : code;
  renderEtfScreen();
}

// ══════════ 關注清單共用：ETF 評比指標欄位 ══════════
// 指標與評比頁同源（_esBase，當日快取）；「類別排名」＝第一輪分數（一年含息、近12月殖利率、一年價格、規模）在同類全部 ETF 中的名次。
// 填息率、內扣費用：關注清單中的 ETF 另外補算（Yahoo 日線／官方規格，同樣有快取）。
var _esAllMap = null, _esAllMapBase = null, _esAllMapFreq = false;
function esMetricsFor(code) {
  if (!_esBase) return null;
  // 頻率檔是非同步載的。先算好再載到的話，保守年配與配息走向
  // 會永遠停在 null（實測關注清單：單次配有值、這兩欄全空）。
  // 所以快取鍵要含「頻率檔載了沒」，載到之後重算一次。
  var fq = !!(typeof _esFreq !== 'undefined' && _esFreq);
  if (_esAllMapBase !== _esBase || _esAllMapFreq !== fq) {
    var rows = _esMetrics(_esBase), map = {};
    ES_GROUPS.forEach(function (g) {
      var grp = rows.filter(function (r) { return r.grp === g.key; });
      var rank = grp.filter(function (r) { return !r.young; });
      ['tr12', 'y12', 'g12', 'size'].forEach(function (k) { _esPct(rank, k, 1); });
      _esScore(rank, ES_W1);
      rank.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
      rank.forEach(function (r, i) { r.grpRank = i + 1; r.grpN = rank.length; });
      grp.forEach(function (r) { r.grpLabel = g.label; map[r.code] = r; });
    });
    _esAllMap = map; _esAllMapBase = _esBase; _esAllMapFreq = fq;
  }
  var r = _esAllMap[String(code)];
  if (!r) return null;
  // 價格要用最新的。_esBase 是當日快取（收盤前是前一日收盤），
  // 而關注清單的「現價」欄走訂閱即時報價，兩者不同源。
  // 2026-11-11 實例：00406A 列上寫 7.96，配息紀錄卻用 7.65 算「距現價」，
  // 連單次配的 1.80% 也是用 7.65 除的——跟旁邊顯示的現價對不起來。
  // 這裡拿得到即時價就重算一次（只重算跟價格有關的欄位，
  // 排名與分數不動，與評比頁盤中的做法一致）。
  // SSE 優先、快照當退路。順序原本是反的，而 _esLive 只有「ETF 評比」
  // 子頁籤顯示時才更新（_esLiveTick 第一行就檢查容器是不是隱藏的）。
  // 結果：進過評比再切回關注股票，快照停在離開那一刻且不再更新，
  // 現價欄繼續跳（它走 SSE），配息％卻一直除那個舊價，而且看不出來。
  // 展開「除息紀錄」算「距現價」本來就是 SSE 優先，這裡跟它對齊。
  // 沒有 SSE 訂閱的代號（非持股、非關注）_rows 是空的，照樣走快照，行為不變。
  var live = (typeof _rows !== 'undefined' && _rows[String(code)] && _rows[String(code)].close > 0)
    ? _rows[String(code)].close
    : ((_esLive && _esLive[String(code)] > 0) ? _esLive[String(code)] : null);
  if (live && r.px !== live) _esDerive(r, live);
  var f = _esFill[r.code];
  r.fill = f && f.n ? f.filled / f.n * 100 : null;
  r.fillN = f ? f.filled + '/' + f.n : null;
  r.fillDays = f ? f.days : null;
  esFlagData(r, f);
  var m = (typeof _divMeta !== 'undefined' && _divMeta[r.code]) || {};
  var mg = (typeof _divFeePct === 'function') ? _divFeePct(m.mgmt) : null, cu = (typeof _divFeePct === 'function') ? _divFeePct(m.cust) : null;
  r.fee = (mg != null && cu != null) ? mg + cu : null;
  return r;
}
var _esWatchBusy = {};
// 補齊指標欄要的四份資料，每一份到位就重畫一次（先出現的欄不必等最慢的那一份）。
// key 讓三張表各自有自己的闥：債券頁籤在補的時候，主動式頁籤不該被擋掉。
async function esMetricsPrep(key, codes, render) {
  if (_esWatchBusy[key]) return;
  _esWatchBusy[key] = true;
  render = render || function () {};
  try {
    await _esGetBase(false);
    render();
    try { await _esLoadFreq(); } catch (e) { hush('etf-screen', e); }
    var etfs = (codes || []).map(esMetricsFor).filter(Boolean);
    if (!etfs.length) return;
    if (typeof divMetaLoad === 'function') divMetaLoad(etfs.map(function (r) { return r.code; })).then(render).catch(function (e) { hush('etf-screen', e); });
    // 保守年配與配息走向要配息頻率與歷次金額那幾份資料檔，
    // 沒載的話兩欄全是 ✕（跟股利估算那邊踩過同一個坑）
    _esLoadFreq().then(render).catch(function (e) { hush('etf-screen', e); });
    await _esEnsureFill(etfs);
    render();
    // 排名要跟評比頁一致，就得把所屬分類的前 30 名補齊
    await esRankPrep(etfs.map(function (r) { return r.code; }));
    render();
  } catch (e) { console.warn('[ETF 指標欄]', e); }
  finally { _esWatchBusy[key] = false; }
}
function esWatchPrep(codes) {
  return esMetricsPrep('list', codes, function () { if (typeof renderWatch === 'function') renderWatch(); });
}
// 不隨現價重算的欄。其餘指標欄的分母都是現價，盤中每一筆 tick 跟著變；
// 這七欄不是。排名要全市場同一時點比，盤中逐筆重排會讓名次跳個不停；
// 配息走向看的是金額序列；填息率、平均填息、規模、內扣是每日資料。
// 欄名後面標 * ，讀表時才分得出哪個數字是活的。
var ES_STATIC = { rank: 1, score: 1, trend: 1, fill: 1, fillDays: 1, size: 1, fee: 1 };
// 標記用欄名顏色，不加符號。加一個 * 實測讓債券 ETF 那張從 1619 變 1636，
// 容器只有 1619，直接冲出橫向捲軸（使用者剛確認過那張本來沒有）。
// 顏色不吃寬度：活的欄維持表頭的暖褐 --th，不動的改冷灰 --text3，
// 冷暖分群掃一眼就分得出來。
function _esStaticCls(k) { return ES_STATIC[k] ? ' es-th-static' : ''; }
// 四張表共用的說明條目。像像各寫一份的話，日後動了欄位定會漏改其中一張。
// cols 要傳進來：債券與主動式那兩張用 ES_WCOLS2，沒有單次配與預估年配。
function esStaticNote(cols) {
  cols = cols || ES_WCOLS;
  var nm = function (k) {
    var c = ES_COLS.filter(function (x) { return x[0] === k; })[0];
    return k === 'score' ? '類別排名' : (k === 'rank' ? '評比排名' : (c ? c[1] : k));
  };
  var live = cols.filter(function (k) { return !ES_STATIC[k]; }).map(nm).join('、');
  var stat = cols.filter(function (k) { return ES_STATIC[k]; }).map(nm).join('、');
  return '<dt>哪幾欄是活的</dt><dd>這幾欄的分母是現價，盤中每一筆報價跟著重算：'
    + live + '。<b>欄名標冷灰色</b>的不隨現價動：' + stat + '。'
    + '排名要全市場同一時點比，盤中逐筆重排名次會跳個不停；'
    + '配息走向看的是金額序列；填息率、規模、內扣是每日資料。</dd>';
}
function _esStaticTip(k, tip) {
  if (!ES_STATIC[k]) return tip;
  return (tip ? tip + '&#10;&#10;' : '') + '這一欄不隨現價重算（欄名標冷灰色）。';
}
var ES_WCOLS = ['rank', 'score', 'y1', 'yEst', 'yCost', 'yCons', 'trend', 'y12', 'fill', 'fillDays',
                'g6', 'g12', 'tr6', 'tr12', 'size', 'fee', 'prem'];
// 債券 ETF 與主動式 ETF 兩張表用的子集：少了「單次配、預估年配」。
// 那兩個頁籤本來就各自算過這兩個數字（債券還有「僅 1 筆紀錄推定為月配」那條規則），
// 再放一份會在同一列給出兩個不同的百分比——剛公告配息那幾天最明顯。
var ES_WCOLS2 = ['rank', 'score', 'yCons', 'trend', 'y12', 'fill', 'fillDays',
                 'g6', 'g12', 'tr6', 'tr12', 'size', 'fee', 'prem'];
function esWatchHeads(cols, sortState, sortFn, plain) {
  cols = cols || ES_WCOLS;
  if (sortState == null) sortState = (typeof _wtSort !== 'undefined') ? _wtSort : '';
  sortFn = sortFn || 'wtSortCol';
  return cols.map(function (k) {
    var c = ES_COLS.filter(function (x) { return x[0] === k; })[0];
    var label = k === 'score' ? '類別排名' : (k === 'rank' ? '評比排名' : c[1]);
    var tip = k === 'score' ? '在同類 ETF 中的名次（一年含息、近12月殖利率、一年價格、規模加權；上市未滿一年不排名）'
      : (k === 'rank' ? '前面那個字是配息頻率：月、雙（雙月）、季、半（半年）、年、無（查不到）。&#10;'
          + '數字是 ETF 評比表上的名次，與那一頁的「#」同一個。&#10;只有同類前 30 名有，其餘為「—」。&#10;'
          + '與左邊「類別排名」的差別：那一欄是在同類全部 ETF 裡的名次，每一檔都有' : c[3]);
    var on = sortState.replace(/(Asc|Desc)$/, '') === k;
    var asc = on && /Asc$/.test(sortState);
    if (plain) tip = tip.split(ES_YB_TIP_E).join('').split(ES_YB_TIP_C).join('');
    tip = _esStaticTip(k, tip);
    return '<th class="num sort-th' + (on ? ' sorted' : '') + _esStaticCls(k) + '" onclick="' + sortFn + '(\'' + k + '\')"' + (tip ? ' title="' + tip + '"' : '') + '>' + label +
      '<span class="sort-ind">' + (on ? (asc ? '▲' : '▼') : '↕') + '</span></th>';
  }).join('');
}
// 關注清單排序用的數值：類別排名越前面越好 → 取負名次，降冪時第 1 名在最上
function esWatchSortVal(code, key) {
  // 排名是「小的在前」，跟其他欄相反，取負號讓降冪預設（第 1 名在上）一致
  if (key === 'rank') {
    var m = (typeof esRankAll === 'function') ? esRankAll()[String(code)] : null;
    return m ? -m.rank : null;
  }
  var r = esMetricsFor(code);
  if (!r) return null;
  if (key === 'score') return r.grpRank ? -r.grpRank : null;
  // 配息走向是文字，排序要按「好到壞」而不是筆畫：成長 > 持平 > 波動 > 下調
  if (key === 'trend') {
    var ord = { '連升': 7, '轉升': 6, '升後平': 5, '固定': 4,
                '降後平': 3, '轉降': 2, '連降': 1 };
    return r.trend ? ord[r.trend] : null;
  }
  // 成本年配：未持股沒有這個數字，排序時墊底（_wtSorted 自己處理 null）
  if (key === 'yCost') return esCostYieldVal(code, r.yEst, r.px);
  return r[key] == null ? null : r[key];
}
// ── 持股的預估年配改用成本均價 ──
//
// 現價殖利率回答的是「現在買進的話，一年領多少」；成本殖利率回答的是
// 「我手上這些，一年實際領多少」。持有中的標的要問的是後者，前者跟我無關：
// 我不會為了那個數字再買一次，而價格跌了讓現價殖利率變好看，
// 不代表我的配息收入變多，我領到的錢跟當初付的成本綁在一起。
//
// 成本取庫存頁那一套還原過的均價（券商的原始 price 扣掉已領配息，
// 配息領愈多成本看起來愈低，同一檔在兩頁會變成兩個數字）。
//
// 換算不必重新取配息金額：原本的值是「每股年配 ÷ 現價」，
// 乘回現價再除成本就是「每股年配 ÷ 成本」。
// 成本年配的數值。未持股回 null —— 那一格要留「—」，不是回現價殖利率。
// 顯示與排序共用這一個函式，不然會變成「顯示一個數、照另一個數排」。
function esCostYieldVal(code, yPx, px) {
  var c = esCostYield(code, yPx, px);
  return c ? c.y : null;
}
function esCostYield(code, yPx, px) {
  if (!(yPx > 0) || !(px > 0)) return null;
  if (typeof _ovCost !== 'function') return null;
  var cost = null;
  try { cost = _ovCost(code); } catch (e) { cost = null; }
  if (!(cost > 0)) return null;
  return { y: yPx * px / cost, cost: cost };
}
// 成本基準的那幾格要看得出來，但不能在數字後面加字 —— 那會把整欄的右對齊打掉。
// 改成換字色（與代號前面的「持」同一個金色，兩者是同一件事的兩面），
// 詳情寫在提示裡。
// 成本年配那一格。未持股留「—」：那一格本來就沒有答案，
// 填現價殖利率會讓它變成旁邊那一欄的複製品。
function esCostCell(code, yPx, px) {
  var c = esCostYield(code, yPx, px);
  if (!c) return '<span class="dm-dim">—</span>';
  return '<span class="es-yoc" title="每股年配 ÷ 成本均價 ' + c.cost.toFixed(2)
    + '：我手上這些一年實際領多少。&#10;旁邊的預估年配是用現價 ' + px.toFixed(2)
    + ' 算的，回答的是現在買進能領多少，兩欄問的是不同的事。&#10;'
    + '成本是還原過的：券商記的已經扣掉領過的配息，這裡加回去，與庫存頁同一個數字。">'
    + c.y.toFixed(2) + '%</span>';
}

// 總表漏掉、改用每日淨值檔補的那幾列，規模與折溢價要看得出來源不同。
// 兩張表共用這兩個函式：各寫一份的話，日後改了說明一定會漏掉其中一張。
function esSizeHtml(r) {
  if (r.size == null) return '<span class="dm-dim">—</span>';
  var t = Math.round(r.size).toLocaleString('zh-TW');
  if (!r.navFb) return t;
  return '<span class="es-navfb" title="交易所的全市場 ETF 總表沒有這一檔，規模改用每日淨值檔的受益權單位數 × 當日收盤價。&#10;'
    // 原本寫「平時兩者差距在 1% 以內」。那句話沒有任何實測依據，連日期都沒有，
    // 純粹是當時的印象。拿掉這個數字，留下真正站得住的那個理由：
    // 淨值檔落後兩到三個交易日，用舊淨值算出來的規模比用當日收盤價更偏。
    + '其他 ETF 是單位數 × 淨值。這一檔用收盤價代淨值，差距多大沒有實測過，'
    + '之所以還是這樣算，是因為淨值檔落後兩到三個交易日，用舊淨值反而更偏。">' + t + '</span>';
}
function esPremHtml(r, sg) {
  if (r.prem != null || !r.navFb) return sg(r.prem);
  return esDash('交易所的全市場 ETF 總表沒有這一檔，拿不到當日預估淨值。&#10;'
    + '每日淨值檔有淨值，但落後兩到三個交易日，拿它減今天的價格算出來的是這幾天漲跌掉的幅度，'
    + '不是折溢價，所以這一格留空。');
}

function esWatchCells(code, cols, plain, estRef) {
  cols = cols || ES_WCOLS;
  var r = esMetricsFor(code);
  var dim = function (t) { return '<span class="dm-dim">' + t + '</span>'; };
  if (!r) {
    var loading = !_esBase && (typeof isEtfCode === 'function') && isEtfCode(code);
    return cols.map(function () { return '<td class="num">' + (loading ? '<span class="const-spin"></span>' : dim('—')) + '</td>'; }).join('');
  }
  var sg = function (v) { if (v == null) return dim('—'); var cls = v > 0 ? 'up' : (v < 0 ? 'down' : ''); return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(2) + '%</span>'; };
  var pct = function (v) { return v == null ? dim('—') : v.toFixed(2) + '%'; };
  var rkAll = (typeof esRankAll === 'function') ? esRankAll() : {};
  var rk = rkAll[String(r.code)];
  var cell = {
    // 評比表只列前 20 名，第 21～30 名有名次但那一頁上看不到，標起來免得找不到
    // 名次也要固定寬，否則 9 與 20 不同寬，前面的頻率標記會跟著左右跑。
    rank: esFreqChip(r.code, r.step)
      + '<span class="es-rkn">'
      + (rk ? ('<b>' + rk.rank + '</b>' + (rk.listed ? '' : dim('（未入表）')))
            : (r.young ? esDash('上市未滿一年，不列入評比排名')
                       : esDash('沒進同類前 30 名，評比表沒給名次')))
      + '</span>',
    // 分類與名次各自固定寬、各自右對齊，有排名與沒排名的列才排得齊。
    // 分類兩種情況用同一個字色：它是輔助資訊，有沒排名不該改變它的亮度，
    // 否則同一個「高股息」在上下兩列會是兩種顏色。強調給名次。
    score: '<span class="es-grp"' + (r.grpRank ? ''
        : ' title="上市未滿一年，缺一年期報酬與填息紀錄，不列入排名"')
      + '>' + (r.grpLabel || '—') + '</span>'
      + '<span class="es-grpn">'
      + (r.grpRank ? '<b>' + r.grpRank + '</b>' + dim('/' + r.grpN) : '')
      + '</span>',
    y1: (r.y1 == null ? dim('—')
      : '<span class="es-amt' + (r.y1Ann ? ' es-amt-ann' : '') + '">'
        + (r.y1Amt != null ? r.y1Amt.toFixed(3) : '—') + '</span>' + r.y1.toFixed(2) + '%'),
    // 這兩欄跟評比表同一個級距與同一個標記：
    // 兩張表的同一個數字兩種亮度，切頁籤就讀不下去了。
    yEst: (r.yEst == null ? dim('—') : (plain ? pct(r.yEst) : esYbWrap(r.yEst))),
    yCost: esCostCell(code, r.yEst, r.px),
    yCons: esConsCell(r, plain, estRef),
    trend: r.trend == null ? esSeqNA(r, true) : esTrendHtml(r),
    y12: pct(r.y12),
    fill: r.fill == null ? (_esFillBusy[r.code] ? '<span class="const-spin"></span>' : esFillNA(r)) : _esFillTxt(r),
    fillDays: r.fillDays == null
      ? (_esFillBusy[r.code] ? '<span class="const-spin"></span>' : esFillDaysNA(r)) : r.fillDays.toFixed(1) + ' 天',
    g6: sg(r.g6), g12: sg(r.g12), tr6: sg(r.tr6), tr12: sg(r.tr12),
    size: esSizeHtml(r),
    fee: r.fee == null ? dim('—') : r.fee.toFixed(2) + '%',
    prem: esPremHtml(r, sg)
  };
  return cols.map(function (k) { return '<td class="num es-wm">' + cell[k] + '</td>'; }).join('');
}

// ══════════ 展開明細（ETF 評比與關注股票共用）══════════
// 左：配息走勢圖（沿用股利估算的歷年配息圖，近 2 年：長條＝每股配息、折線＝年化殖利率）
// 右：近 2 年配息紀錄（除息日、發放日、每股配息、當次／年化殖利率、填息狀態）
// 填息狀態：官方除權息結果表的「除息前收盤」為基準，除息後首次收盤 ≥ 基準即填息（日線只有一年，更早的顯示「—」）
// 表格很寬（可左右捲動）：明細寬度固定為「看得到的寬度」並黏在左側，圖才不會被推到畫面外、也不會被壓扁
function _esFitDetail(slot, det, tries) {
  var box = slot.closest('.inv-table-wrap');
  var vis = box ? box.clientWidth : 0;
  if (!(vis > 0)) {                                   // 版面還沒排好（剛插入、分頁剛顯示）→ 下一個畫格再量
    if ((tries || 0) < 30) setTimeout(function () { if (det.isConnected) _esFitDetail(slot, det, (tries || 0) + 1); }, 100);   // 不用 rAF：分頁在背景時 rAF 不會執行
    return;
  }
  // 跟「表格實際寬度」對齊，不跟外框：外框可能比表格寬（右邊空一塊），
  // 也可能比表格窄（表格畫到框外）。取兩者較小者：跟表格齊頭，又不超出畫面。
  var tbl = box.querySelector('table');
  var tw = tbl ? Math.ceil(tbl.getBoundingClientRect().width) : 0;
  var w = (Math.max(Math.min(tw || vis, vis), 200) - 2) + 'px';
  if (det.style.width === w) return;
  det.style.width = w;
  // 寬度變了 → 配息圖依新寬度重畫（紀錄已載入才畫，否則等 _esLoadDetail 畫）
  var he = det.querySelector('.divest-hist'), code = det.getAttribute('data-code');
  if (he && he.querySelector('svg') && typeof _divHistDraw === 'function') _divHistDraw(he, code);
}
// 關注股票的三張表：表格真的比容器寬才開橫向捲動。
// 寫死斷點的話，欄位一增加就會出現「表格畫到框外、明細對不齊」。
function wtFitWrap() {
  document.querySelectorAll('.wt-wrap').forEach(function (w) {
    var t = w.querySelector('table');
    if (!t) return;
    w.classList.remove('wt-scroll');
    if (t.scrollWidth > w.clientWidth + 1) w.classList.add('wt-scroll');
  });
}
// 順序要緊：先決定表格要不要捲動（會改變容器的可視寬），
// 等版面重排完再量明細的寬度，否則量到的是舊值。
function wtRefit() {
  if (typeof wtFreqFit === 'function') wtFreqFit();   // 視窗變寬變窄，配息頻率放不放得下會跟著變
  if (typeof wtFitWrap === 'function') wtFitWrap();
  setTimeout(function () {
    document.querySelectorAll('.es-detail').forEach(function (d) { var sl = d.closest('.es-dslot'); if (sl) _esFitDetail(sl, d); });
  }, 0);
}
window.addEventListener('resize', wtRefit);
// 名稱來源：評比資料（官方短名）→ 合約 → 關注清單的合約索引
function _esNameOf(code) {
  var c0 = _esBase && _esBase.c0[code];
  if (c0 && c0.n) return c0.n;
  if (typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].name) return _contracts[code].name;
  var f = (typeof _wtIdx !== 'undefined' && _wtIdx || []).filter(function (x) { return x.c === code; })[0];
  return f ? f.n : '';
}
function esMountDetail(slot, keep) {
  if (!slot) return;
  var code = slot.getAttribute('data-code');
  if (keep && keep.getAttribute('data-code') === code) { slot.appendChild(keep); _esFitDetail(slot, keep); return; }
  // 近期關注多一欄「掛單參考」，其他四個頁籤維持兩欄。
  // 判斷用 slot 的位置，不加參數：這個函式有五個呼叫點，多一個參數等於五處都要改，
  // 而「在哪一頁」本來就看得出來。
  var near = !!slot.closest('#wt-near-wrap');
  slot.innerHTML = '<div class="es-detail' + (near ? ' es-d3' : '') + '" data-code="' + code + '">' +
    '<div class="es-dhead"><span class="es-dcode">' + code + '</span><span class="es-dname">' + _esNameOf(code) + '</span>'
      + ((typeof wnBtnHtml === 'function') ? wnBtnHtml(code) : '') + '</div>' +
    (near ? '<div class="es-ds"><div class="sub-title">掛單參考（明天）'
      + ((typeof wsMarkBtns === 'function') ? wsMarkBtns(code) : '') + '</div>'
      + '<div class="ws-box" data-code="' + code + '"></div></div>' : '') +
    '<div class="es-dl"><div class="sub-title">配息走勢（近 2 年）</div><div class="divest-hist" data-code="' + code + '">'
      + waitLater({ key: 'row-divhist', normalMs: 2000, label: '讀取配息走勢' }) + '</div></div>' +
    '<div class="es-dr"><div class="sub-title">配息紀錄（近 2 年，新→舊）</div><div class="es-evt">'
      + waitLater({ key: 'row-divrecs', normalMs: 2000, label: '讀取除息紀錄' }) + '</div></div>' +
  '</div>';
  _esFitDetail(slot, slot.firstChild);
  _esLoadDetail(slot.firstChild, code);
  var ws = slot.querySelector('.ws-box');
  // 掛單參考是非同步算出來的，算完列高才定下來，所以那時候要再畫一次圖。
  if (ws && typeof wsFill === 'function') {
    wsFill(ws, code).then(function () {
      var he = slot.querySelector('.divest-hist');
      if (he && he.isConnected && typeof _divHistDraw === 'function') _divHistDraw(he, code);
    }).catch(function (e) { hush('etf-screen', e); });
  }
}
async function _esLoadDetail(el, code) {
  try { if (typeof _divGetRecs === 'function') await _divGetRecs(code); } catch (e) { hush('etf-screen', e); }
  try { await _esGetBase(false); } catch (e) { hush('etf-screen', e); }
  if (!el.isConnected) return;
  var recs = ((typeof _divRecMap !== 'undefined' && _divRecMap[code]) || []).filter(function (r) { return r.exDate; })
    .slice().sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });

  // 左：配息走勢圖（折線要 2 年收盤，抓完再重畫一次）
  var he = el.querySelector('.divest-hist');
  if (typeof _divHistDraw === 'function') _divHistDraw(he, code);

  // 右：配息紀錄（先出表，填息狀態等日線抓到再補）
  var te = el.querySelector('.es-evt');
  var mkt = (_esBase && _esBase.c0[code] && _esBase.c0[code].mkt) ||
    ((typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].exchange === 'OTC') ? 'OTC' : 'TSE');
  var base = {};
  ((_esBase && _esBase.divs[code]) || []).forEach(function (e) { base[e.ex] = e; });
  te.innerHTML = _esRecTable(code, recs, base, null);
  var bars = await _esBarsOf(code, mkt);
  if (el.isConnected && bars.length) te.innerHTML = _esRecTable(code, recs, base, bars);

  for (var i = 0; i < 40 && el.isConnected; i++) {
    if (typeof _divPx !== 'undefined' && _divPx[code]) { if (typeof _divHistDraw === 'function') _divHistDraw(he, code); break; }
    await new Promise(function (r) { setTimeout(r, 1000); });
  }
}
// 單次除息的填息結果（除息後首次收盤 ≥ 除息前收盤）
function _esFillOf(bars, ex, basePx) {
  if (!bars || !bars.length || !(basePx > 0)) return null;
  var i0 = -1;
  for (var k = 0; k < bars.length; k++) if (bars[k][0] >= ex) { i0 = k; break; }
  if (i0 < 0) return bars[bars.length - 1][0] < ex ? { wait: true } : null;
  if (bars[0][0] > ex) return null;                                  // 除息早於日線範圍（一年前）
  for (var q = i0; q < bars.length; q++) if (bars[q][1] >= basePx - 1e-9) return { date: bars[q][0], days: q - i0 + 1 };
  return { pending: true, days: bars.length - i0, gap: (basePx - bars[bars.length - 1][1]) / basePx * 100 };
}
function _esRecTable(code, recs, base, bars) {
  var today = _divTwDate().iso;
  var d24 = _esIso(Date.parse(today) - 730 * 86400000);
  var list = recs.filter(function (r) { return r.exDate >= d24; });
  if (!list.length) return '<div class="detail-note nb-keep">近 2 年無配息紀錄</div>';
  var step = null;
  try { step = _divInferStep(recs.map(function (r) { return Object.assign({ code: code }, r); })); } catch (e) { hush('etf-screen', e); }
  var perYear = step ? 12 / step : null;
  var md = function (iso) { return iso ? iso.slice(2).replace(/-/g, '/') : '—'; };
  var dim = function (t) { return '<span class="dm-dim">' + t + '</span>'; };
  // 現價：整張表同一個數字，寫在表頭一次；每一列改放「距現價」（金額與 %），那個每列不同。
  // 即時優先，抓不到才退回當日快取。順序反了的話收盤後會停在前一日收盤。
  var mr = (typeof esMetricsFor === 'function') ? esMetricsFor(code) : null;
  var nowPx = (typeof _rows !== 'undefined' && _rows[code] && _rows[code].close > 0) ? _rows[code].close
    : ((_esLive && _esLive[String(code)] > 0) ? _esLive[String(code)]
      : ((mr && mr.px > 0) ? mr.px : null));
  var h = '<div class="es-nowpx">現價 <b>' + (nowPx != null ? nowPx.toFixed(2) : '—') + '</b>'
    + '<span class="es-nowpx-n">「距現價」是現價減除息當日收盤，紅＝現在比那天高</span></div>'
    + '<table class="detail-table es-evt-t"><thead><tr><th>除息日</th><th>發放日</th><th class="num">每股配息</th>' +
    '<th class="num" title="除息當天的收盤價（日線，近兩年）">除息當日收盤</th>' +
    '<th class="num" title="現價 − 除息當日收盤，右側為同一個差距的百分比">距現價</th>' +
    '<th class="num" title="當次殖利率：每股配息 ÷ 除息前收盤">當次配</th>' +
    '<th class="num" title="年化殖利率：每股配息 × 年配息次數 ÷ 除息前收盤">年化配</th><th>填息</th></tr></thead><tbody>';
  // 除息當日收盤：日線裡該日的收盤（除息日一定是交易日，找不到就是超出日線範圍）
  var exClose = function (ex) {
    if (!bars || !bars.length) return null;
    for (var k = 0; k < bars.length; k++) if (bars[k][0] === ex) return bars[k][1];
    return null;
  };
  list.slice().reverse().forEach(function (r) {
    var b = base[r.exDate], bp = b && b.base;
    var amt = r.amount;
    var y1 = (amt > 0 && bp > 0) ? amt / bp * 100 : null;
    var yA = (y1 != null && perYear) ? y1 * perYear : null;
    var fut = r.exDate > today;
    var f = fut ? null : _esFillOf(bars, r.exDate, bp);
    var st = fut ? dim('未除息')
      : (!bars ? (bp ? '<span class="const-spin"></span>' : dim('—'))
      : (!f ? dim('—')
      : (f.wait ? dim('待收盤資料')
      : (f.pending ? '<span class="up">貼息中 ' + f.days + ' 天　距 ' + f.gap.toFixed(2) + '%</span>'
      : '<span class="down">已填息（' + f.days + ' 天）</span>'))));
    var exc = fut ? null : exClose(r.exDate);
    var gap = (exc > 0 && nowPx != null) ? nowPx - exc : null;
    var gapTd = gap == null
      ? '<td class="num">' + dim('—') + '</td>'
      : '<td class="num ' + (gap > 0 ? 'up' : (gap < 0 ? 'down' : '')) + '">'
        + (gap > 0 ? '+' : (gap < 0 ? '−' : '')) + Math.abs(gap).toFixed(2)
        + '<span class="es-gappct">' + (gap > 0 ? '+' : (gap < 0 ? '−' : ''))
        + Math.abs(gap / exc * 100).toFixed(2) + '%</span></td>';
    h += '<tr' + (fut ? ' class="es-fut"' : '') + '><td>' + md(r.exDate) + '</td><td>' + (r.payDate ? md(r.payDate) : dim('—')) + '</td>' +
      '<td class="num">' + (amt != null ? amt.toFixed(3) : dim('待公告')) + '</td>' +
      '<td class="num">' + (exc > 0 ? exc.toFixed(2) : dim('—')) + '</td>' + gapTd +
      '<td class="num">' + (y1 != null ? y1.toFixed(2) + '%' : dim('—')) + '</td>' +
      '<td class="num">' + (yA != null ? yA.toFixed(2) + '%' : dim('—')) + '</td><td>' + st + '</td></tr>';
  });
  return h + '</tbody></table>' +
    '<div class="detail-note nb-keep">年配息 ' + (perYear ? perYear + ' 次' : '—') + '；殖利率以除息前收盤計（官方除權息結果表，近 12 個月內才有）。'
    + '「除息當日收盤」與「填息」以近兩年日線判定，更早的紀錄超出範圍會是空的。'
    + '「距現價」是現價減除息當日收盤，它跟「填息」不同：'
    + '填息比的是除息「前」收盤且只看除息後第一次追上，距現價比的是今天。</div>';
}

// ══════ 正式掛牌日期 ══════
//
// 官方規格整包有原始回應，一檔六、七 KB，不適合每次開頁都載。掛牌日期本身是固定
// 資料，由每日排程抽出來另存一份，只有幾十 KB。
var _esListed = null;
async function _esLoadListed() {
  if (_esListed) return _esListed;
  try {
    var r = await fetch('data/etf-listed.json?v=' + Date.now());
    var j = await r.json();
    _esListed = (j && j.map) || {};
  } catch (e) { hush('etf-screen', e); _esListed = {}; }
  return _esListed;
}
function _esListedOf(code) {
  var d = String((_esListed && _esListed[code]) || '').replace(/[./]/g, '-');
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

// 不列入排名的原因拆成三件事，不再用「有沒有歷史價格」一招打死：
//   年資：正式掛牌日是否早於或等於名義基準日。
//   價格：回溯之後有沒有取到基準價。
//   掛牌日查不到：不當成未滿一年，退回價格判斷，並在畫面上說明分不出原因。
function _esYoungV12(code, c12, base) {
  var d = _esListedOf(code);
  if (d && base.nom12 && d > base.nom12) return true;   // 掛牌日晚於名義基準日：真的未滿一年
  if (!c12) return true;                                 // 回溯之後仍然沒有基準價
  return false;
}
