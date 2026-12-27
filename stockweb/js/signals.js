// 股利總管 Web — 籌碼淨值評估（L2 淨值錨 + L3 籌碼行為）
// L2：TWSE 官方淨值/市價/折溢價%（?etfnav=；大幅折價=可能錯殺、大幅溢價=追價過熱）
// L3：MI_MARGN 融資熱度 ＋ TDCC 大戶/散戶週變化
// 註：券商 App 的「診斷分數」為加值產品、不在 Shioaji API；此處為自算公開資料指標。
//
// 2026-12-27 移除 L3-a「穿透成分股的三大法人籌碼分數」。
// 2026-12-02 實測那個因子對判斷沒有幫助，而它同時是這一頁的排序依據，
// 等於讓一個沒有幫助的數字決定你先看到哪一檔。排序改用折溢價在自己歷史的百分位，
// 那是這一頁剩下的主要訊號，而且改成逐檔之後才真的可比。
// 連帶拿掉每天把 1MB 的 T86 整日資料存進 localStorage 這件事。
// 新聞情勢那一頁有自己的一套三大法人顯示（_chipDay），與這裡無關，沒有動到；
// 它用到本檔的 _sigNum 與 _sigTodayYmd，那兩個要留著。
var SIG_GAS = NEWS_GAS_URL;
var SIG_MGN_DAYS = 5;

// 一次性清掉舊的 T86 整日快取。那個功能已經移除，不會再寫新的，
// 但之前存進去的還佔著位子：每天一份、每份約 1MB，而 localStorage 全站共用額度，
// 不清掉會把別的功能的快取擠掉。清完留一個旗標，之後不再掃。
(function () {
  try {
    if (localStorage.getItem('t86_purged_v1')) return;
    var dead = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf('t86_v2_') === 0) dead.push(k);
    }
    dead.forEach(function (k) { localStorage.removeItem(k); });
    localStorage.setItem('t86_purged_v1', '1');
    if (dead.length) console.info('[signals] 已清掉 ' + dead.length + ' 份舊的法人整日快取');
  } catch (e) {}
})();
var _sigRows = [];   // [{code,name,nav,margin,tdcc}] 供 Prompt

// ═════ 折溢價門檻：逐檔自己的歷史 ═════
// 原本兩側都是寫死的 ±1%。那個 1 沒有來源，更要緊的是一條線套在行為差很多的標的上：
// 2026-12-27 實測 54,254 筆，|折溢價| 超過 1% 的比例，債券型 7.0%、股票型 17.8%，
// 同一條線債券型十四天標一次、股票型六天標一次。逐檔差異又比分組更大
// （249 檔各自的 |折溢價| p90 從 0.59 到 5.12）。所以改成每一檔用自己的歷史訂線。
// 門檻由 nav-prem.py 每日從 etf-nav.json 的淨值與市價序列重算，寫進 data/nav-prem.json。
// 兩側分開取（折價線 p5、溢價線 p95）而不是取絕對值：折價與溢價是兩件事，
// 常態就溢價的標的取絕對值會把它的正常狀態算進異常裡。
var SIG_PREM_URL = 'data/nav-prem.json';
var _sigPrem = null, _sigPremTried = false;

async function sigLoadPrem() {
  if (_sigPrem || _sigPremTried) return _sigPrem;
  _sigPremTried = true;
  try {
    var r = await fetch(SIG_PREM_URL);
    if (!r.ok) return null;
    var j = await r.json();
    if (j && j.code) _sigPrem = j;
  } catch (e) { hush('signals', e); }
  return _sigPrem;
}

// 債券型／股票型兩大組：尾碼 B（被動債）D（主動債）算債券，其餘算股票。
// 與 category.js 判結構的規則同一條，不另外發明。
function _sigCoarse(code) { return /[BD]$/.test(String(code)) ? '債券型' : '股票型'; }

// 這一檔該用哪一組線。回 {lo, hi, mid, n, dec, src, label}，載不到回 null。
// src：self＝這一檔自己的歷史；cat＝同分類；grp＝債券型／股票型。
// 退到哪一層一定要讓畫面講得出來，不能讓人以為看到的是這一檔自己的線。
function sigPremTh(code) {
  var d = _sigPrem;
  if (!d) return null;
  var c = d.code && d.code[String(code).toUpperCase()];
  var src = c ? c.src : 'grp';
  var base = null, label = '';
  if (c && src === 'self') {
    base = c;
    label = '跟這一檔自己的 ' + c.n + ' 天比';
  } else {
    var cat = c && c.cat;
    base = (src === 'cat' && cat && d.cat && d.cat[cat]) ? d.cat[cat] : null;
    if (base) {
      label = '這一檔只有 ' + (c.n || 0) + ' 天，不足 ' + d.minDays + ' 天，改跟同為「' + cat + '」的 ' + base.n + ' 筆比';
    } else {
      var g = _sigCoarse(code);
      base = d.grp && d.grp[g];
      if (!base) return null;
      label = (c ? '這一檔只有 ' + (c.n || 0) + ' 天' : '這一檔沒有歷史') +
        '，分類樣本也不夠，改跟全體' + g + '的 ' + base.n + ' 筆比';
      src = 'grp';
    }
  }
  return { lo: base.lo, hi: base.hi, mid: base.mid, n: base.n, dec: base.dec, src: src, label: label };
}

// 當下的折溢價落在那組分布的第幾百分位。dec 是 p0、p10…p100 共 11 點，中間線性內插。
function sigPremPct(th, v) {
  if (!th || !th.dec || v == null) return null;
  var a = th.dec, k = a.length - 1;
  if (v <= a[0]) return 0;
  if (v >= a[k]) return 100;
  for (var i = 1; i <= k; i++) {
    if (v <= a[i]) {
      var span = a[i] - a[i - 1];
      return Math.round((i - 1) * 10 + (span ? (v - a[i - 1]) / span * 10 : 0));
    }
  }
  return 100;
}

// ═════ 融資 5 日增幅門檻（data/margin-th.json，margin-hist.py 每日重算）═════
// 原本是寫死的 10%，是這一頁最後一個沒有推導的數字。
// 各檔的融資規模差好幾個數量級：餘額幾百張的標的進出幾十張就是 10%，
// 餘額上萬張的要一次增兩千張才到得了，同一個百分比在兩邊的意思完全不同。
// 改成各檔自己歷史的第 90 百分位。樣本不足就退回全市場的分布，並標明退了。
var SIG_MGNTH_URL = 'data/margin-th.json';
var _sigMgnTh = null, _sigMgnThTried = false;

async function sigLoadMgnTh() {
  if (_sigMgnTh || _sigMgnThTried) return _sigMgnTh;
  _sigMgnThTried = true;
  try {
    var r = await fetch(SIG_MGNTH_URL);
    if (!r.ok) return null;
    var j = await r.json();
    if (j && j.self) _sigMgnTh = j;
  } catch (e) { hush('signals', e); }
  return _sigMgnTh;
}

// 回 {hi, n, dec, src, label}，載不到回 null。src：self＝自己的歷史，all＝全市場。
function sigMgnTh(code) {
  var d = _sigMgnTh;
  if (!d) return null;
  var c = d.self && d.self[String(code).toUpperCase()];
  if (c) {
    return { hi: c.hi, n: c.n, dec: c.dec, src: 'self',
      label: '跟這一檔自己的 ' + c.n + ' 筆比' };
  }
  if (!d.all) return null;
  return { hi: d.all.hi, n: d.all.n, dec: d.all.dec, src: 'all',
    label: '這一檔的樣本不足 ' + d.minDays + ' 筆，改跟全市場的 ' + d.all.n + ' 筆比' };
}

// ═════ L2 官方淨值 ═════
var _sigNavMap = null, _sigNavDay = null;
function _sigToday() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
async function sigEnsureNavMap(force) {
  var today = _sigToday();
  if (!force && _sigNavMap && _sigNavDay === today && Object.keys(_sigNavMap).length) return _sigNavMap;
  var map = null;
  try {
    var r = await fetch(SIG_GAS + '?etfnav=1');
    var j = await r.json();
    if (j && j.stat === 'OK' && j.map && Object.keys(j.map).length) map = j.map;
  } catch (e) { hush('signals', e); }
  if (!map) { // 回退：直抓 all_etf.txt
    map = {};
    for (var a = 0; a < 4 && !Object.keys(map).length; a++) {
      try {
        var r2 = await fetch(SIG_GAS + '?url=' + encodeURIComponent('https://mis.twse.com.tw/stock/data/all_etf.txt'));
        var d2 = await r2.json();
        var insts = d2.a1 || (Array.isArray(d2) ? d2 : []);
        insts.forEach(function (inst) {
          (inst.msgArray || []).forEach(function (x) {
            if (!x.a) return;
            var nav = parseFloat(x.f), prem = parseFloat(x.g), price = parseFloat(x.e);
            if (!isNaN(nav) && nav > 0) map[String(x.a).toUpperCase()] = { nav: nav, premium: isNaN(prem) ? null : prem, price: isNaN(price) ? null : price, date: x.i };
          });
        });
      } catch (e) { hush('signals', e); }
      if (!Object.keys(map).length) await new Promise(function (rs) { setTimeout(rs, 500); });
    }
  }
  _sigNavMap = map || {}; _sigNavDay = today;
  return _sigNavMap;
}
function sigGetNav(code) { return (_sigNavMap && _sigNavMap[String(code).toUpperCase()]) || null; }

// 共用小工具。原本屬於 L3-a 的區塊，那一段已經移除，但這兩個函式
// 融資餘額（下面）與新聞情勢的籌碼表（news.js 的 _chipDay）都還在用，所以留著。
function _sigNum(s) { return parseInt(String(s).replace(/,/g, ''), 10) || 0; }
function _sigTodayYmd() { var tw = new Date(Date.now() + 8 * 3600000); return tw.getUTCFullYear() * 10000 + (tw.getUTCMonth() + 1) * 100 + tw.getUTCDate(); }

// ═════ L3-b 融資餘額 ═════
async function sigFetchMarginDay(ymd) {
  var key = 'mgn_v1_' + ymd;
  try { var c = localStorage.getItem(key); if (c === 'HOLIDAY') return null; if (c) return JSON.parse(c); } catch (e) {}
  var j = null;
  try { var r = await fetch('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=' + ymd + '&selectType=ALL&response=json'); j = await r.json(); } catch (e) { return null; }
  var tb = j && j.stat === 'OK' && Array.isArray(j.tables) ? j.tables.find(function (t) { return t.fields && t.fields[0] === '代號' && Array.isArray(t.data) && t.data.length > 100; }) : null;
  if (!tb) { if (ymd < _sigTodayYmd()) { try { localStorage.setItem(key, 'HOLIDAY'); } catch (e) {} } return null; }
  var map = {};
  tb.data.forEach(function (row) { map[String(row[0]).trim()] = _sigNum(row[6]); });
  try { localStorage.setItem(key, JSON.stringify(map)); } catch (e) {}
  return map;
}
async function sigRecentMargin(n) {
  var out = [], now = new Date(Date.now() + 8 * 3600000);
  for (var back = 0; back < 16 && out.length < n; back++) {
    var d = new Date(now.getTime() - back * 86400000), dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    var ymd = d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    var map = await sigFetchMarginDay(ymd);
    if (map) out.push({ ymd: ymd, map: map });
  }
  return out;
}
// 回傳 {cur, chgPct, overheat}
function sigMargin(code, mgnDays) {
  if (!mgnDays.length) return null;
  var series = mgnDays.map(function (d) { return d.map[code]; });
  var cur = series[0];
  if (cur == null) return null;
  var oldest = null;
  for (var i = series.length - 1; i >= 1; i--) { if (series[i] != null) { oldest = series[i]; break; } }
  var chg = null, overheat = false;
  if (oldest != null && oldest >= 50) {
    chg = (cur - oldest) / oldest * 100;
    var nav = sigGetNav(code);
    // 原本是寫死的 0.3%，跟卡片標籤的 ±1% 不同數字也沒有來源。
    // 改用同一條溢價線：同一頁上「溢價偏高」只能有一個定義。
    var oth = sigPremTh(code);
    // 融資那一半也改成逐檔線。門檻檔載不到就不判過熱，不退回 10%：
    // 退回去等於把這次要拿掉的東西裝回來，而且畫面會講不出它跟什麼比。
    var mth = sigMgnTh(code);
    overheat = mth != null && chg >= mth.hi &&
      nav && nav.premium != null && nav.premium >= (oth ? oth.hi : 1);
  }
  return { cur: cur, chgPct: chg, days: series.length, overheat: overheat,
           mth: (typeof mth === 'undefined' ? null : mth),
           mpct: (typeof mth !== 'undefined' && mth && chg != null) ? sigPremPct(mth, chg) : null };
}

// ═════ L3-c TDCC 大戶/散戶週報 ═════
var TDCC_HIST_KEY = 'tdcc_hist_v1', TDCC_KEEP = 26;
function _tdccHist() { try { return JSON.parse(localStorage.getItem(TDCC_HIST_KEY)) || {}; } catch (e) { return {}; } }
function _tdccSave(h) { try { localStorage.setItem(TDCC_HIST_KEY, JSON.stringify(h)); } catch (e) {} }
async function sigFetchTdcc(codes) {
  var r = await fetch(SIG_GAS + '?tdcc=' + encodeURIComponent(codes.join(',')));
  var j = await r.json();
  if (j.stat !== 'OK' || !j.rows) throw new Error(j.error || 'TDCC 查詢失敗');
  return j;
}

// ═════ L2b 隔夜美股預估開盤（純美股 ETF）＋ ADR 隔夜參考（台股 ETF）═════
// 台股→美股 ADR 對照（主要 NYSE/Nasdaq 掛牌者）
var TW_ADR = { '2330': 'TSM', '2303': 'UMC', '2412': 'CHT', '3711': 'ASX', '2409': 'AUO' };

function sigIsUsHolding(holdings) {
  var codes = (holdings || []).map(function (h) { return String(h.code || ''); });
  if (!codes.length) return false;
  return codes.filter(function (c) { return /\sUS$/i.test(c); }).length / codes.length >= 0.5;
}

async function sigUsPrices(syms) {
  if (!syms.length) return null;
  try { var r = await fetch(SIG_GAS + '?usprices=' + encodeURIComponent(syms.join(','))); var j = await r.json();
    if (j.stat === 'OK') return { prices: j.prices || {}, fx: j.fx || null }; } catch (e) { hush('signals', e); }
  return null;
}

// 純美股 ETF：隔夜成分股漲跌 × 權重 × 匯率 → 預估今日開盤淨值漲跌%
async function sigEstNavUS(holdings) {
  var syms = Array.from(new Set((holdings || []).map(function (h) { return String(h.code).replace(/\s*US$/i, '').trim(); }).filter(Boolean)));
  var pd = await sigUsPrices(syms);
  if (!pd) return null;
  var fxR = (pd.fx && pd.fx.changePct != null) ? pd.fx.changePct / 100 : 0;
  var wret = 0, covered = 0;
  (holdings || []).forEach(function (h) {
    if (typeof h.weight !== 'number') return;
    var sym = String(h.code).replace(/\s*US$/i, '').trim();
    var p = pd.prices[sym];
    if (p && p.changePct != null) { var usdR = p.changePct / 100; wret += (h.weight / 100) * ((1 + usdR) * (1 + fxR) - 1); covered += h.weight; }
  });
  if (covered < 15) return null;
  return { estChangePct: wret * 100, coveredPct: Math.round(covered), fxPct: fxR * 100 };
}

// 台股 ETF：成分股中有美股 ADR 者，取 ADR 隔夜漲跌加權 → 開盤前偏向
async function sigAdrBias(holdings) {
  var list = [];
  (holdings || []).forEach(function (h) {
    if (typeof h.weight !== 'number') return;
    var code = String(h.code).trim();
    var sym = TW_ADR[code] || TW_ADR[code.replace(/[A-Z]$/, '')];
    if (sym) list.push({ code: code, sym: sym, name: h.name || '', weight: h.weight });
  });
  if (!list.length) return null;
  var res = await Promise.all(list.map(async function (a) {
    var closes = (typeof fetchDailyCloses === 'function') ? await fetchDailyCloses(a.sym) : null;
    if (!closes || closes.length < 2) return null;
    var last = closes[closes.length - 1], prev = closes[closes.length - 2];
    if (!prev) return null;
    return { sym: a.sym, code: a.code, name: a.name, weight: a.weight, chgPct: (last - prev) / prev * 100 };
  }));
  var valid = res.filter(Boolean);
  if (!valid.length) return null;
  var wsum = 0, wtot = 0;
  valid.forEach(function (v) { wsum += v.weight * v.chgPct; wtot += v.weight; });
  return { bias: wsum / wtot, coveredPct: Math.round(wtot), items: valid.sort(function (a, b) { return b.weight - a.weight; }).slice(0, 3) };
}

// ═════ 主流程 ═════
async function startSignals() {
  var errEl = document.getElementById('sig-error');
  var wrap = document.getElementById('sig-wrap');
  var info = document.getElementById('sig-info');
  errEl.style.display = 'none';
  waitBegin(wrap, { key: 'signals', normalMs: 12000, label: '載入官方淨值、法人籌碼、集保週報' });
  // 折溢價與融資的線都要先到位，卡片才畫得出比較基準。載不到不擋頁，畫面會標明。
  await sigLoadPrem();
  await sigLoadMgnTh();

  // 持股全部列入（ETF 與個股）
  var held = [];
  try {
    var positions = (_positions && _positions.length) ? _positions : await fetchBrokerPositions();
    var names = {};
    try { (await loadPortfolioFallback()).forEach(function (s) { if (s.name) names[String(s.code)] = s.name; }); } catch (e) { hush('signals', e); }
    held = (positions || []).map(function (p) { return { code: String(p.code).toUpperCase(), name: (_contracts[String(p.code)] && _contracts[String(p.code)].name) || names[String(p.code)] || '' }; })
      .map(function (h) { h.isEtf = /^00/.test(h.code); return h; });
  } catch (e) { errEl.style.display = 'block'; errEl.textContent = '讀不到持股：' + e.message; wrap.innerHTML = ''; return; }
  if (!held.length) { wrap.innerHTML = '<div class="modal-loading">無持股</div>'; return; }

  await sigEnsureNavMap();
  var mgnDays = [];
  try { mgnDays = await sigRecentMargin(SIG_MGN_DAYS); } catch (e) { hush('signals', e); }

  // TDCC 週快照（距上次≥6天才重抓）
  var hist = _tdccHist();
  var latest = ''; Object.keys(hist).forEach(function (c) { Object.keys(hist[c] || {}).forEach(function (d) { if (d > latest) latest = d; }); });
  var now = new Date(Date.now() + 8 * 3600000);
  var todayD = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86400000;
  var latestD = latest ? Date.UTC(+latest.slice(0, 4), +latest.slice(4, 6) - 1, +latest.slice(6, 8)) / 86400000 : 0;
  var codes = held.map(function (h) { return h.code; });
  var stale = !latest || (todayD - latestD) >= 6 || codes.some(function (c) { return !(hist[c] && hist[c][latest]); });
  if (stale) {
    try {
      var snap = await sigFetchTdcc(codes);
      codes.forEach(function (c) {
        var row = snap.rows[c]; if (!row) return;
        if (!hist[c]) hist[c] = {};
        hist[c][snap.date] = row;
        var ds = Object.keys(hist[c]).sort(); while (ds.length > TDCC_KEEP) delete hist[c][ds.shift()];
      });
      _tdccSave(hist);
    } catch (e) { hush('signals', e); }
  }

  info.textContent = '折溢價門檻 ' + (_sigPrem ? _sigPrem.saved + ' 重算' : '未載入') +
    '｜官方淨值 ' + (_sigNavMap && Object.keys(_sigNavMap).length ? '已載入' : 'N/A');

  // 逐檔並行
  _sigRows = [];
  var built = await Promise.all(held.map(async function (h) {
    var nav = sigGetNav(h.code);
    var mgn = sigMargin(h.code, mgnDays);
    var overnight = null, adr = null;
    try {
      var parts = h.isEtf ? (await fetchEtfConstituents(h.code)).holdings : sigSelfHolding(h.code, h.name);
      if (sigIsUsHolding(parts)) overnight = await sigEstNavUS(parts);
      else adr = await sigAdrBias(parts);
    } catch (e) { hush('signals', e); }
    var rec = hist[h.code] || {}; var ds = Object.keys(rec).sort().reverse();
    var tdcc = ds.length ? { cur: rec[ds[0]], prev: ds.length > 1 ? rec[ds[1]] : null, date: ds[0], prevDate: ds[1] } : null;
    _sigRows.push({ code: h.code, name: h.name, nav: nav, margin: mgn, tdcc: tdcc, overnight: overnight, adr: adr });
    // 排序鍵＝折溢價在這一檔自己的歷史分布第幾百分位。沒有淨值的（個股）排不進來。
    var pp = (nav && nav.premium != null) ? sigPremPct(sigPremTh(h.code), nav.premium) : null;
    return { code: h.code, score: pp, html: sigCardHtml(h, nav, mgn, tdcc, overnight, adr) };
  }));

  // 排序：偏折價的在上、偏溢價的在後，各自依偏離程度排。
  // 分界用第 50 百分位，那是「這一檔自己的常態」的定義，不是挑出來的切點。
  // 折價側先，因為那一側是「可能被錯殺」，要看的是機會；溢價側是要留意的。
  // 沒有淨值的（個股）排不進來，整組放最後並用橫線隔開。
  var scored = built.filter(function (x) { return x.score != null; });
  var unscored = built.filter(function (x) { return x.score == null; });
  scored.sort(function (a, b) {
    var ga = a.score < 50 ? 0 : 1, gb = b.score < 50 ? 0 : 1;
    if (ga !== gb) return ga - gb;
    if (ga === 0) return a.score - b.score;     // 折價側：百分位最低（最折價）的在前
    return b.score - a.score;                   // 溢價側：百分位最高（最溢價）的在前
  });
  unscored.sort(function (a, b) { return String(a.code).localeCompare(String(b.code), undefined, { numeric: true }); });
  var cards = scored.map(function (x) { return x.html; });
  if (unscored.length) {
    cards.push('<div class="sig-divider">以下 ' + unscored.length +
      ' 檔沒有官方淨值（個股，或主動式／上櫃不在列），算不出折溢價，不列入排序</div>');
    unscored.forEach(function (x) { cards.push(x.html); });
  }
  wrap.innerHTML = cards.join('') +
    '<div class="detail-note"><dl>' +
    '<dt>隔夜美股</dt><dd><code>成分股隔夜漲跌 × 匯率</code>，推估純美股 ETF 今日開盤方向。</dd>' +
    '<dt>ADR 隔夜</dt><dd>台股成分股在美股掛牌的 ADR 隔夜漲跌，與台股高連動。</dd>' +
    '<dt>L2 折溢價</dt><dd>折價（市價 &lt; 淨值）＝可能被錯殺；溢價＝追價過熱。' +
    (_sigPrem
      ? '兩條線是每一檔<b>用自己的歷史</b>訂的：折價線取第 ' + _sigPrem.p.lo +
        ' 百分位、溢價線取第 ' + _sigPrem.p.hi + ' 百分位，資料是 ' +
        _sigPrem.win.from + '→' + _sigPrem.win.to + ' 的淨值與市價（' + _sigPrem.win.days + ' 個交易日），' +
        '每日重算，更新於 ' + _sigPrem.saved + '。' +
        // 這兩個數字原本是字面值（債券型 0.87%、股票型 1.62%），寫下的那天是對的，
        // 但門檻檔每天重算，說明不會跟著動。2026-12-28 核對時檔案裡已經是 0.74／1.45。
        // 改成直接讀檔案裡那兩組線，日期用檔案自己的 saved。
        '<br>不用同一條 ±1%，是因為各檔的常態差很多：' +
        (function () {
          var g = _sigPrem.grp || {};
          var one = function (k) {
            var v = g[k];
            return v ? k + '（' + v.n.toLocaleString('zh-TW') + ' 筆）折價線 ' + _sigPct(v.lo) +
              '、溢價線 ' + _sigPct(v.hi) : null;
          };
          var parts = ['債券型', '股票型'].map(one).filter(Boolean);
          return parts.length
            ? '光是退路那兩組就相差一倍：' + parts.join('；') + '（' + _sigPrem.saved + ' 重算）。逐檔之間差距更大。'
            : '退路那兩組的線目前讀不到。';
        })() +
        '同一條線會把常態就溢價的標的一直標成異常，也會讓貼著淨值走的標的永遠標不出來。' +
        '<br>淨值沿用前值的日子不列入計算（' + _sigPrem.stale.pct + '% 的樣本）：' +
        '那是美國休市或淨值未公告，市價動而淨值不動，算出來的偏離是淨值的延遲不是市場的偏離。' +
        '<br>樣本不足 ' + _sigPrem.minDays + ' 天的退回同分類、再不足退回債券型／股票型，' +
        '退到哪一層會寫在卡片上那一行。' +
        '<br><b>它不能告訴你什麼</b>：折價不等於便宜。線只說「比這一檔自己九成五的日子更折價」，' +
        '不說淨值本身合不合理，也不說會不會繼續折下去。真正長期的折價通常是流動性問題，' +
        '不是錯殺。'
      : '<b>門檻檔未載入，暫時用 ±1%</b>，那是人工設定的值，不是從資料算出來的。') + '</dd>' +
    '<dt>L3 融資熱度</dt><dd>融資增幅達該檔自己歷史的第 90 百分位，' +
      '而且折溢價達該檔自己的溢價線 → ⚠️過熱。兩個條件都是逐檔的線，不是同一個數字套全部。' +
      '<br>增幅的算法：最近 5 個交易日的餘額，拿第 1 天跟第 5 天比，所以實際跨 4 個交易日。' +
      '餘額低於 50 張不算，幾十張的餘額算出來的百分比是雜訊不是籌碼。' +
      '<br>為什麼不能用同一個百分比：各檔的融資規模差好幾個數量級。' +
      '餘額幾百張的標的進出幾十張就是 10%，餘額上萬張的要一次增兩千張才到得了。' +
      '同一個門檻套在兩邊，一邊天天觸發、一邊幾乎不觸發，而觸發與否跟追價的實際程度無關。' +
      '<br>門檻來源：證交所信用交易統計，每日累積，自己的樣本不足 120 筆就退回全市場的分布並標明。' +
      '<br>這個指標不能告訴你什麼：融資是散戶槓桿的水位，不是全部的買盤。' +
      '法人與自有資金的買進完全不經過融資，所以融資沒增不代表沒人追價。' +
      '它也分不出「融資增是因為看多」還是「因為現股被賣掉改用融資接」。</dd>' +
    '<dt>為什麼沒有法人籌碼了</dt><dd>原本這裡有一項「穿透成分股加權的三大法人連買賣分數」，' +
      '2026-12-02 實測對判斷沒有幫助，2026-12-27 移除。' +
      '它同時是這一頁的排序依據，等於讓一個沒有幫助的數字決定你先看到哪一檔。' +
      '連帶不再每天把 1MB 的法人整日資料存進瀏覽器。' +
      '新聞情勢那一頁的三大法人表是另一套，沒有動到。</dd>' +
    '<dt>排序</dt><dd>依折溢價在<b>該檔自己的歷史</b>第幾百分位排：偏折價的在上（最折價的最前）、' +
      '偏溢價的在後（最溢價的最前）。界線取第 <b>50</b> 百分位，那是「這一檔自己的常態」的定義，不是挑出來的切點。' +
      '沒有官方淨值的另成一段放最後，不列入排序。' +
      '<br>排在最前面不代表該買：它只說這一檔目前離自己的常態最遠，' +
      '離得遠的原因可能是錯殺，也可能是淨值還沒反映某件事。</dd>' +
    '<dt>TDCC 股權分散</dt><dd>千張大戶比升＝籌碼向大戶集中（偏多）；散戶比升＝轉散（警訊）。</dd>' +
    '<dt>涵蓋範圍</dt><dd>僅上市成分股，美股／債券型 ETF 籌碼不適用。</dd>' +
    '</dl></div>';
}

function _sigPct(v, dp) { return v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(dp == null ? 2 : dp) + '%'; }
function _sigCls(v, th) { th = th || 0; return v == null ? 'flat' : (v > th ? 'up' : (v < -th ? 'down' : 'flat')); }
function _fmtUnits(v) { return v >= 1e8 ? (v / 1e8).toFixed(2) + '億' : (v / 1e4).toFixed(1) + '萬'; }
function _tdRow(label, cur, prev, kind) {
  var curTxt, dTxt = '—', dcls = 'flat';
  if (kind === 'pp') { curTxt = cur.toFixed(2) + '%'; if (prev != null) { var d = cur - prev; dcls = _sigCls(d, 0.005); dTxt = Math.abs(d) < 0.005 ? '持平' : (d > 0 ? '▲' : '▼') + Math.abs(d).toFixed(2) + 'pp'; } }
  else if (kind === 'units') { curTxt = _fmtUnits(cur); if (prev != null) { var d2 = cur - prev; dcls = _sigCls(d2, 0.5); dTxt = Math.abs(d2) < 0.5 ? '持平' : (d2 > 0 ? '▲' : '▼') + _fmtUnits(Math.abs(d2)); } }
  else { curTxt = cur.toLocaleString('zh-TW'); if (prev != null) { var d3 = cur - prev; dcls = _sigCls(d3, 0.5); dTxt = Math.abs(d3) < 0.5 ? '持平' : (d3 > 0 ? '▲' : '▼') + Math.abs(d3).toLocaleString('zh-TW'); } }
  return '<div class="sig-tdrow"><span>' + label + '</span><span class="sig-tdcur">' + curTxt + '</span><span class="' + dcls + '">' + dTxt + '</span></div>';
}

function sigCardHtml(h, nav, mgn, tdcc, overnight, adr) {
  var isEtf = /^00/.test(String(h.code || '').toUpperCase());
  // L2b 隔夜美股預估開盤 / ADR 隔夜參考
  var onHtml = '';
  if (overnight) {
    var ocls = _sigCls(overnight.estChangePct, 0);
    onHtml = '<div class="sig-sec"><span class="sig-label">隔夜美股</span>' +
      '<span>預估開盤 <b class="' + ocls + '">' + _sigPct(overnight.estChangePct) + '</b>' +
      '<span class="sig-sub">成分覆蓋 ' + overnight.coveredPct + '%｜含匯率 ' + _sigPct(overnight.fxPct) + '</span></span></div>';
  } else if (adr) {
    var acls = _sigCls(adr.bias, 0);
    var items = adr.items.map(function (it) { return it.sym + ' ' + _sigPct(it.chgPct); }).join('、');
    onHtml = '<div class="sig-sec"><span class="sig-label">ADR 隔夜</span>' +
      '<span>偏向 <b class="' + acls + '">' + _sigPct(adr.bias) + '</b>' +
      '<span class="sig-sub">涵蓋權重 ' + adr.coveredPct + '%：' + items + '</span></span></div>';
  }
  // L2
  var navHtml;
  if (nav && nav.premium != null) {
    var pcls = nav.premium < 0 ? 'down' : (nav.premium > 0 ? 'up' : 'flat');
    var pth = sigPremTh(h.code);
    var plo = pth ? pth.lo : -1, phi = pth ? pth.hi : 1;
    var tag = nav.premium <= plo ? '折價（可能錯殺）' : (nav.premium >= phi ? '溢價（追價過熱）' : '折溢價正常');
    // 兩個基準一起給：一條線（它自己的 p5／p95）＋ 當下落在第幾百分位。
    // 只給百分位看不出線在哪，只給線看不出現在離線多遠。
    var ppct = sigPremPct(pth, nav.premium);
    var psub = pth
      ? pth.label + '：折價線 ' + _sigPct(plo) + '、溢價線 ' + _sigPct(phi) +
        (ppct == null ? '' : '，現在落在第 ' + ppct + ' 百分位')
      : '門檻檔未載入，暫用 ±1%';
    navHtml = '<div class="sig-sec"><span class="sig-label">L2 淨值錨</span>' +
      '<span>淨值 ' + nav.nav.toFixed(2) + '｜市價 ' + (nav.price != null ? nav.price.toFixed(2) : '—') +
      '｜折溢價 <b class="' + pcls + '">' + _sigPct(nav.premium) + '</b>（' + tag + '）' +
      '<span class="sig-sub">' + psub + '</span></span></div>';
  } else {
    navHtml = '<div class="sig-sec"><span class="sig-label">L2 淨值錨</span><span class="flat">' +
      (isEtf ? '官方淨值查無（主動式/上櫃可能不在列）' : '個股無淨值，折溢價不適用') + '</span></div>';
  }
  // margin
  var mgnHtml = '';
  if (mgn) {
    var mcls = mgn.chgPct == null ? 'flat' : _sigCls(mgn.chgPct, 0);
    mgnHtml = '<div class="sig-tdrow"><span>融資餘額(散戶)</span><span class="sig-tdcur">' + mgn.cur.toLocaleString('zh-TW') + ' 張</span>' +
      '<span class="' + mcls + '">' + (mgn.chgPct == null ? '—' : mgn.days + '日' + _sigPct(mgn.chgPct, 1)) +
      (mgn.overheat ? ' <span class="sig-warn" title="融資增幅達這一檔自己的高檔，而且折溢價也達自己的溢價線。'
        + '兩件事同時成立才叫過熱，單獨一件都不算：融資增但沒溢價只是有人加槓桿，'
        + '溢價但融資沒增是淨值落後價格。">⚠️過熱</span>' : '') +
      // 增幅後面要講得出它跟什麼比，否則「5日+3.2%」看不出算不算高。
      // 算不出增幅的時候不能照印門檻：2380 的融資餘額 264 天全部是 0，
      // 那不是「樣本不足所以借全市場的線」，是這一檔根本沒有融資，
      // 借一條線過來等於暗示它有可比的東西。
      '<span class="sig-sub">' + (mgn.chgPct == null
        ? (mgn.cur < 50 ? '餘額 ' + mgn.cur.toLocaleString('zh-TW')
            + ' 張，不到 50 張的門檻，增幅會是雜訊，不判過熱'
          : '這 5 個交易日缺餘額資料，算不出增幅')
        : (mgn.mth
          ? mgn.mth.label + '：增幅 ' + _sigPct(mgn.mth.hi, 1) + ' 以上算高檔'
            + (mgn.mpct == null ? '' : '，第 ' + mgn.mpct + ' 百分位')
          : '門檻檔未載入，這一檔不判過熱')) + '</span>' +
      '</span></div>';
  }
  // TDCC
  var tdccHtml = '';
  if (tdcc && tdcc.cur) {
    var cu = tdcc.cur, pv = tdcc.prev;
    tdccHtml = '<div class="sig-sec"><span class="sig-label">L3 集保大戶</span>' +
      '<span class="sig-sub">資料日 ' + tdcc.date.slice(4, 6) + '/' + tdcc.date.slice(6, 8) + (pv ? '｜vs ' + tdcc.prevDate.slice(4, 6) + '/' + tdcc.prevDate.slice(6, 8) : '（首週）') + '</span></div>' +
      _tdRow('受益人數', cu.people, pv && pv.people, 'int') +
      _tdRow('千張大戶比', cu.big1000, pv && pv.big1000, 'pp') +
      _tdRow('散戶比(≤10張)', cu.retail, pv && pv.retail, 'pp');
  }

  return '<div class="sig-card"><div class="sig-head"><span class="sig-code">' + h.code + '</span>' +
    '<span class="sig-name">' + (h.name || '') + '</span></div>' +
    onHtml + navHtml + mgnHtml + tdccHtml + '</div>';
}

// 個股沒有成分股，但本頁的各層算法都是「對一組 {code,name,weight} 做加權」。
// 把個股當成「成分只有自己、權重 100%」的組合，就能原封不動沿用：
//   籌碼分數 → 該股自己的外資／投信連買賣天數（覆蓋率必然 100%）
//   ADR      → 該股自己有無 ADR（虹光沒有，回 null；台積電這類就抓得到）
// 折溢價是 ETF 專有（個股沒有淨值），sigGetNav 回 null，卡片本來就會跳過那一段。
function sigSelfHolding(code, name) { return [{ code: String(code), name: name || '', weight: 100 }]; }

// ═════ 供 AI Prompt 併入 ═════
async function ensureSignals() {
  if (_sigRows.length) return;
  // 靜默：只算 L2 折溢價 + L3 法人分數（TDCC/融資略，避免過慢）
  try {
    var positions = (_positions && _positions.length) ? _positions : await fetchBrokerPositions();
    var held = (positions || []).map(function (p) { return String(p.code).toUpperCase(); });
    await sigLoadPrem();
    await sigLoadMgnTh();
    await sigEnsureNavMap();
    _sigRows = await Promise.all(held.map(async function (code) {
      var nav = sigGetNav(code), overnight = null, adr = null;
      try {
        var parts = /^00/.test(code) ? (await fetchEtfConstituents(code)).holdings
                                     : sigSelfHolding(code, (_contracts[code] && _contracts[code].name) || '');
        if (sigIsUsHolding(parts)) overnight = await sigEstNavUS(parts);
        else adr = await sigAdrBias(parts);
      } catch (e) { hush('signals', e); }
      return { code: code, name: (_contracts[code] && _contracts[code].name) || '', nav: nav, overnight: overnight, adr: adr };
    }));
  } catch (e) { hush('signals', e); }
}
function signalsSummaryForPrompt() {
  if (!_sigRows.length) return '';
  return _sigRows.map(function (r) {
    var parts = [];
    if (r.overnight) parts.push('隔夜美股預估開盤' + _sigPct(r.overnight.estChangePct) + '(覆蓋' + r.overnight.coveredPct + '%)');
    else if (r.adr) parts.push('ADR隔夜偏向' + _sigPct(r.adr.bias) + '(涵蓋權重' + r.adr.coveredPct + '%)');
    if (r.nav && r.nav.premium != null) {
      var qth = sigPremTh(r.code), qlo = qth ? qth.lo : -1, qhi = qth ? qth.hi : 1;
      parts.push('折溢價' + _sigPct(r.nav.premium) +
        (r.nav.premium <= qlo ? '(折價/可能錯殺)' : r.nav.premium >= qhi ? '(溢價/過熱)' : '') +
        (qth ? '(線 ' + _sigPct(qlo) + '/' + _sigPct(qhi) + ')' : ''));
    }
    else parts.push('淨值N/A');
    return '- ' + r.code + ' ' + (r.name || '') + '：' + parts.join('，');
  }).join('\n');
}
