// 股利總管 Web — 籌碼淨值評估（L2 淨值錨 + L3 籌碼行為）
// L2：TWSE 官方淨值/市價/折溢價%（?etfnav=；大幅折價=可能錯殺、大幅溢價=追價過熱）
// L3：T86 三大法人買賣（穿透成分股加權籌碼分數）＋ MI_MARGN 融資熱度 ＋ TDCC 大戶/散戶週變化
// 註：券商 App 的「診斷分數」為加值產品、不在 Shioaji API；此處為自算公開資料指標。

var SIG_GAS = NEWS_GAS_URL;
var SIG_T86_DAYS = 5;
var _sigRows = [];   // [{code,name,nav,chip,margin,tdcc}] 供 Prompt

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

// ═════ L3-a T86 三大法人 ═════
function _sigNum(s) { return parseInt(String(s).replace(/,/g, ''), 10) || 0; }
function _sigTodayYmd() { var tw = new Date(Date.now() + 8 * 3600000); return tw.getUTCFullYear() * 10000 + (tw.getUTCMonth() + 1) * 100 + tw.getUTCDate(); }

// 快取鍵 v1 → v2：v1 只存了外資與投信，漏掉自營商。
// 實測 2026-11-06 00405A：外資＋投信 +2,133 張（看起來是買超日），
// 加上自營商是 −37,932 張——正負相反。同一天 00981A 從 −46,530 變成 −145,747，差 3 倍。
// 主動式 ETF 的自營商部位（造市與避險）常常比外資大，不能不算。
async function sigFetchT86Day(ymd) {
  var key = 't86_v2_' + ymd;
  try { var c = localStorage.getItem(key); if (c === 'HOLIDAY') return null; if (c) return JSON.parse(c); } catch (e) {}
  var j = null;
  try { var r = await fetch('https://www.twse.com.tw/rwd/zh/fund/T86?date=' + ymd + '&selectType=ALLBUT0999&response=json'); j = await r.json(); } catch (e) { return null; }
  if (!j || j.stat !== 'OK' || !Array.isArray(j.data) || !j.data.length) {
    if (ymd < _sigTodayYmd()) { try { localStorage.setItem(key, 'HOLIDAY'); } catch (e) {} }
    return null;
  }
  var map = {};
  // [外資, 投信, 自營商合計]
  j.data.forEach(function (row) { map[String(row[0]).trim()] = [_sigNum(row[4]), _sigNum(row[10]), _sigNum(row[11])]; });
  try { localStorage.setItem(key, JSON.stringify(map)); } catch (e) {}
  return map;
}
async function sigRecentT86(n) {
  var out = [], now = new Date(Date.now() + 8 * 3600000);
  for (var back = 0; back < 16 && out.length < n; back++) {
    var d = new Date(now.getTime() - back * 86400000), dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    var ymd = d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    var map = await sigFetchT86Day(ymd);
    if (map) out.push({ ymd: ymd, map: map });
  }
  return out;
}
function _sigStreak(vals) {
  if (!vals.length || vals[0] === 0) return 0;
  var dir = vals[0] > 0 ? 1 : -1, n = 0;
  for (var i = 0; i < vals.length; i++) { var v = vals[i]; if ((v > 0 ? 1 : v < 0 ? -1 : 0) !== dir) break; n++; }
  return dir * n;
}
function _sigClamp5(v) { return Math.max(-5, Math.min(5, v)); }
function sigComputeChipScore(holdings, t86days) {
  if (!t86days.length) return null;
  var wsum = 0, covered = 0, totalW = 0, rows = [];
  (holdings || []).forEach(function (h) {
    if (typeof h.weight !== 'number') return;
    totalW += h.weight;
    var code = String(h.code).trim();
    if (!/^\d{4,6}[A-Z]?$/.test(code)) return;
    var series = t86days.map(function (d) { return d.map[code]; });
    if (series.every(function (s) { return !s; })) return;
    var fS = _sigStreak(series.map(function (s) { return s ? s[0] : 0; }));
    var tS = _sigStreak(series.map(function (s) { return s ? s[1] : 0; }));
    var dS = _sigStreak(series.map(function (s) { return (s && s[2] != null) ? s[2] : 0; }));
    var sc = _sigClamp5(fS) + _sigClamp5(tS) + _sigClamp5(dS);   // 三家各截 ±5 → −15～+15
    wsum += h.weight * sc; covered += h.weight;
    rows.push({ code: code, name: h.name || '', weight: h.weight, f: fS, t: tS, d: dS, impact: Math.abs(h.weight * sc) });
  });
  if (covered <= 0 || totalW <= 0 || covered / totalW < 0.3) return null;
  rows.sort(function (a, b) { return b.impact - a.impact; });
  return { score: wsum / covered, coveredPct: Math.round(covered / totalW * 100), days: t86days.length, contributors: rows.slice(0, 3) };
}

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
    overheat = chg >= 10 && nav && nav.premium != null && nav.premium >= (oth ? oth.hi : 1);
  }
  return { cur: cur, chgPct: chg, days: series.length, overheat: overheat };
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
  // 折溢價的線要先到位，卡片才畫得出比較基準。載不到不擋頁，退回 ±1% 並標明。
  await sigLoadPrem();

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
  var t86days = [], mgnDays = [];
  try { t86days = await sigRecentT86(SIG_T86_DAYS); } catch (e) { hush('signals', e); }
  try { mgnDays = await sigRecentMargin(SIG_T86_DAYS); } catch (e) { hush('signals', e); }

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

  info.textContent = '近 ' + (t86days.length || 0) + ' 交易日法人｜官方淨值 ' + (_sigNavMap && Object.keys(_sigNavMap).length ? '已載入' : 'N/A');

  // 逐檔並行算成分股籌碼
  _sigRows = [];
  var built = await Promise.all(held.map(async function (h) {
    var nav = sigGetNav(h.code);
    var mgn = sigMargin(h.code, mgnDays);
    var chip = null, overnight = null, adr = null;
    try {
      var parts = h.isEtf ? (await fetchEtfConstituents(h.code)).holdings : sigSelfHolding(h.code, h.name);
      chip = sigComputeChipScore(parts, t86days);
      if (sigIsUsHolding(parts)) overnight = await sigEstNavUS(parts);
      else adr = await sigAdrBias(parts);
    } catch (e) { hush('signals', e); }
    var rec = hist[h.code] || {}; var ds = Object.keys(rec).sort().reverse();
    var tdcc = ds.length ? { cur: rec[ds[0]], prev: ds.length > 1 ? rec[ds[1]] : null, date: ds[0], prevDate: ds[1] } : null;
    _sigRows.push({ code: h.code, name: h.name, nav: nav, chip: chip, margin: mgn, tdcc: tdcc, overnight: overnight, adr: adr });
    return { code: h.code, score: chip ? chip.score : null, html: sigCardHtml(h, nav, chip, mgn, tdcc, overnight, adr) };
  }));

  // 排序：法人連買的在上、連賣的在後，都依強度排。
  // 界線用 0 而不是卡片標籤的 ±2——0 是「外資與投信都沒有淨連買賣」的定義，
  // 不是挑出來的切點；±2 是自訂的，不拿來分組。
  // 算不出籌碼分數的（美股／債券成分 ETF）不參與排序，整組放最後並用橫線隔開。
  var scored = built.filter(function (x) { return x.score != null; });
  var unscored = built.filter(function (x) { return x.score == null; });
  scored.sort(function (a, b) {
    var ga = a.score > 0 ? 0 : (a.score < 0 ? 1 : 2), gb = b.score > 0 ? 0 : (b.score < 0 ? 1 : 2);
    if (ga !== gb) return ga - gb;
    if (ga === 0) return b.score - a.score;     // 連買：分數高的在前
    if (ga === 1) return a.score - b.score;     // 連賣：分數低（賣最兇）的在前
    return String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
  });
  unscored.sort(function (a, b) { return String(a.code).localeCompare(String(b.code), undefined, { numeric: true }); });
  var cards = scored.map(function (x) { return x.html; });
  if (unscored.length) {
    cards.push('<div class="sig-divider">以下 ' + unscored.length +
      ' 檔算不出法人籌碼分數（美股或債券成分，無台股 T86 資料），不列入排序</div>');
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
        '<br>不用同一條 ±1%，是因為各檔的常態差很多：全體 |折溢價| 的第 90 百分位，' +
        '債券型是 0.87%、股票型是 1.62%，逐檔之間差距更大。同一條線會把常態就溢價的標的' +
        '一直標成異常，也會讓貼著淨值走的標的永遠標不出來。' +
        '<br>淨值沿用前值的日子不列入計算（' + _sigPrem.stale.pct + '% 的樣本）：' +
        '那是美國休市或淨值未公告，市價動而淨值不動，算出來的偏離是淨值的延遲不是市場的偏離。' +
        '<br>樣本不足 ' + _sigPrem.minDays + ' 天的退回同分類、再不足退回債券型／股票型，' +
        '退到哪一層會寫在卡片上那一行。' +
        '<br><b>它不能告訴你什麼</b>：折價不等於便宜。線只說「比這一檔自己九成五的日子更折價」，' +
        '不說淨值本身合不合理，也不說會不會繼續折下去。真正長期的折價通常是流動性問題，' +
        '不是錯殺。'
      : '<b>門檻檔未載入，暫時用 ±1%</b>，那是人工設定的值，不是從資料算出來的。') + '</dd>' +
    '<dt>L3 籌碼分數</dt><dd><code>Σ 成分股權重 ×（外資 ＋ 投信 ＋ 自營商的連買賣天數）</code>，各 ±5、合計範圍 ±15，' +
      '個股視為「成分只有自己、權重 100%」，算出來就是該股自己的連買賣天數。' +
      '上限 ±5 不是人工門檻，等於查詢區間 5 個交易日（連買最多就 5 天）。' +
    '正（紅）偏多。融資 5 日增 ≥ 10% 且折溢價達該檔自己的溢價線 → ⚠️過熱（與上面 L2 同一條線，同一頁不放兩個「溢價偏高」的定義）。</dd>' +
    '<dt>排序</dt><dd>分數 &gt; 0 由高到低、&lt; 0 由低到高。界線取 <b>0</b>（＝外資與投信都沒有淨連買賣），不用卡片標籤的 ±2，那個 2 是人工設定的。算不出分數的另成一段放最後，不列入排序。</dd>' +
    '<dt>TDCC 股權分散</dt><dd>千張大戶比升＝籌碼向大戶集中（偏多）；散戶比升＝轉散（警訊）。</dd>' +
    '<dt>涵蓋範圍</dt><dd>僅上市成分股，美股／債券型 ETF 籌碼不適用。</dd>' +
    '</dl></div>';
}

function _sigPct(v, dp) { return v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(dp == null ? 2 : dp) + '%'; }
function _sigCls(v, th) { th = th || 0; return v == null ? 'flat' : (v > th ? 'up' : (v < -th ? 'down' : 'flat')); }
function _sigStreakLabel(n, who) { return n === 0 ? who + '觀望' : who + (n > 0 ? '連買' : '連賣') + Math.abs(n) + '日'; }
function _fmtUnits(v) { return v >= 1e8 ? (v / 1e8).toFixed(2) + '億' : (v / 1e4).toFixed(1) + '萬'; }
function _tdRow(label, cur, prev, kind) {
  var curTxt, dTxt = '—', dcls = 'flat';
  if (kind === 'pp') { curTxt = cur.toFixed(2) + '%'; if (prev != null) { var d = cur - prev; dcls = _sigCls(d, 0.005); dTxt = Math.abs(d) < 0.005 ? '持平' : (d > 0 ? '▲' : '▼') + Math.abs(d).toFixed(2) + 'pp'; } }
  else if (kind === 'units') { curTxt = _fmtUnits(cur); if (prev != null) { var d2 = cur - prev; dcls = _sigCls(d2, 0.5); dTxt = Math.abs(d2) < 0.5 ? '持平' : (d2 > 0 ? '▲' : '▼') + _fmtUnits(Math.abs(d2)); } }
  else { curTxt = cur.toLocaleString('zh-TW'); if (prev != null) { var d3 = cur - prev; dcls = _sigCls(d3, 0.5); dTxt = Math.abs(d3) < 0.5 ? '持平' : (d3 > 0 ? '▲' : '▼') + Math.abs(d3).toLocaleString('zh-TW'); } }
  return '<div class="sig-tdrow"><span>' + label + '</span><span class="sig-tdcur">' + curTxt + '</span><span class="' + dcls + '">' + dTxt + '</span></div>';
}

function sigCardHtml(h, nav, chip, mgn, tdcc, overnight, adr) {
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
  // L3 chip
  var chipHtml;
  if (chip) {
    var sc = chip.score, ccls = _sigCls(sc, 0.75);
    var ctag = sc > 3 ? '偏多' : (sc < -3 ? '偏空' : '中性');   // 三家合計 ±15，門檻等比例從 2 調到 3
    var contrib = chip.contributors.map(function (c) {
      return '<div class="sig-contrib"><span>' + c.code + ' ' + c.name + '（' + c.weight.toFixed(1) + '%）</span>' +
        '<span><span class="' + _sigCls(c.f, 0) + '">' + _sigStreakLabel(c.f, '外') + '</span> ' +
        '<span class="' + _sigCls(c.t, 0) + '">' + _sigStreakLabel(c.t, '投') + '</span> ' +
        '<span class="' + _sigCls(c.d, 0) + '">' + _sigStreakLabel(c.d, '自') + '</span></span></div>';
    }).join('');
    var lowCov = chip.coveredPct < 60;
    chipHtml = '<div class="sig-sec"><span class="sig-label">L3 法人籌碼</span>' +
      '<span class="sig-score ' + ccls + '">' + (sc > 0 ? '+' : '') + sc.toFixed(1) + ' ' + ctag +
      '<span class="sig-sub' + (lowCov ? ' sig-warn' : '') + '">覆蓋 ' + chip.coveredPct + '%' +
      (lowCov ? ' ⚠️僅代表台股部位' : '') + '｜近' + chip.days + '日</span></span></div>' + contrib;
  } else {
    chipHtml = '<div class="sig-sec"><span class="sig-label">L3 法人籌碼</span><span class="flat">' +
      (isEtf ? '成分股籌碼不適用（美股/債券成分）' : '查無本檔法人買賣超（近日無 T86 紀錄）') + '</span></div>';
  }
  // margin
  var mgnHtml = '';
  if (mgn) {
    var mcls = mgn.chgPct == null ? 'flat' : _sigCls(mgn.chgPct, 0);
    mgnHtml = '<div class="sig-tdrow"><span>融資餘額(散戶)</span><span class="sig-tdcur">' + mgn.cur.toLocaleString('zh-TW') + ' 張</span>' +
      '<span class="' + mcls + '">' + (mgn.chgPct == null ? '—' : mgn.days + '日' + _sigPct(mgn.chgPct, 1)) +
      (mgn.overheat ? ' <span class="sig-warn" title="融資5日增逾10%且溢價，追價買貴風險">⚠️過熱</span>' : '') + '</span></div>';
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
    onHtml + navHtml + chipHtml + mgnHtml + tdccHtml + '</div>';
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
    await sigEnsureNavMap();
    var t86days = await sigRecentT86(SIG_T86_DAYS);
    _sigRows = await Promise.all(held.map(async function (code) {
      var nav = sigGetNav(code), chip = null, overnight = null, adr = null;
      try {
        var parts = /^00/.test(code) ? (await fetchEtfConstituents(code)).holdings
                                     : sigSelfHolding(code, (_contracts[code] && _contracts[code].name) || '');
        chip = sigComputeChipScore(parts, t86days);
        if (sigIsUsHolding(parts)) overnight = await sigEstNavUS(parts);
        else adr = await sigAdrBias(parts);
      } catch (e) { hush('signals', e); }
      return { code: code, name: (_contracts[code] && _contracts[code].name) || '', nav: nav, chip: chip, overnight: overnight, adr: adr };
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
    if (r.chip) {
      var conf = r.chip.coveredPct >= 60 ? '' : (r.chip.coveredPct >= 30 ? '，低覆蓋僅供參考' : '');
      parts.push('法人籌碼' + (r.chip.score > 0 ? '+' : '') + r.chip.score.toFixed(1) +
        (r.chip.score > 3 ? '(偏多)' : r.chip.score < -3 ? '(偏空)' : '') +
        '〔覆蓋' + r.chip.coveredPct + '%' + conf + '〕');
    } else parts.push('籌碼不適用(外資/債券成分)');
    return '- ' + r.code + ' ' + (r.name || '') + '：' + parts.join('，');
  }).join('\n');
}
