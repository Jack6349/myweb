// 股利總管 Web — 持股的基準因子（beta、解釋力、超額報酬、波動）
//
// 這一支只做統計，不畫畫面。畫面在 holdings.js。
//
// ── 為什麼用週不用日 ──
// 日報酬的雜訊佔比太高，尤其債券：00984D 一天只動 0.01 到 0.03 元，而升降單位就是 0.01，
// 日報酬只有一到三檔的解析度，裡面幾乎全是量化造成的雜訊。
// 2026-12-11 實測 14 檔持股，週的解釋力幾乎每一檔都高於日：
//   00402A 0.58→0.78、00406A 0.87→0.95、00984D 對 HYG 0.23→0.33。
// 債券訊號那一頁早就是這個做法（彙總到一週，雜訊互相抵消，匯率的成分才浮出來）。
//
// ── 為什麼美股基準要落後一天 ──
// 台股當天反應的是前一夜的美股。不落後的話對應就錯一天，解釋力會被低估。
//
// ── 基準怎麼挑 ──
// 不憑名稱猜，一律迴歸出來比。先取解釋力最高的當主基準，再測其餘候選在它之上
// 還有沒有增量（增量 F 過門檻才收第二個因子）。
// 2026-12-11 實測的結果有兩個違反直覺的地方，都是這樣挑才看得出來的：
//   1. 13 檔的最佳基準都是台股加權，連主動安聯美國科技（00402A）也是。
//      它在台灣掛牌、台灣時段交易，本地情緒的影響大過它持有什麼。
//   2. 00402A 對費半的 beta 只有 0.19，對台股加權只有 0.52（14 檔裡最低）。
//      「費半大漲 6% 它漲幅有限」是 0.19 的 beta 本來就會有的結果，不是操盤能力。
//      用名目幅度比較，低 beta 的標的在多頭永遠「輸大盤」，那個尺是錯的。

var FC_YEARS = 2;        // 日線取幾年
var FC_WEEK = 5;         // 幾個交易日併成一期
var FC_N_MIN = 30;       // 低於這個期數標樣本不足。2026-12-11 實測主動式那幾檔只有 21 到 31 期
// 增量 F 的門檻：F(1, 大樣本) 的 95% 臨界值。沿用夜推債券那一頁同一個數字，
// 兩頁問的是同一件事（這個因子在既有因子之上還有沒有解釋力），門檻不該各用各的。
var FC_F_CRIT = 3.95;
// 解釋力門檻：低於這個值標「基準不明」，不給超額報酬。
// 取自 2026-12-11 的實測分布：14 檔的最佳基準解釋力落在 0.33 到 0.98，
// 第二低的 00918 是 0.59、最低的 00984D 是 0.33，中間沒有任何一檔。0.5 落在那個斷層裡。
var FC_R2_MIN = 0.5;

// 基準候選。債券與股票是兩組，不互相混。
// 2026-12-11 實測：美十年期對 00984D 完全沒有增量（F 0.4），台股加權也沒有（F 0），
// 所以債券那組只留 HYG 與匯率。
// 台股這條一定要用「報酬指數」不是電視上的加權指數。
// 加權指數是價格指數，成分股除息當天直接扣點，長期低估整體股市的真實回報；
// 基金這邊用的是還原收盤（含息）。兩把尺不同，差額會被整碗算成經理人的功勞。
// 2026-12-11 實測這個偏差有多大：用價格指數時，被動那五檔的年化超額全是正的
// （00918 +6.4%、00922 +5.1%、00927 +4.4%、00934 +4.1%、00923 +2.5%），
// 而那幾檔只是追蹤指數，本來不該有超額。那串數字就是市場殖利率本身。
var FC_CAND_EQ = ['TWTR', '^SOX', '^IXIC'];
var FC_CAND_BD = ['HYG', 'TWD=X'];
// 匯率只給債券。股票型那幾檔實測增量 F 雖然過門檻（00405A 5.8、00988A 5.0），
// 但 beta 是負的（−2.98、−2.42）：持有美元資產的基金在台幣貶值時該受益，方向與直覺相反，
// 而且樣本只有 50 期上下。查清楚之前不放進股票型的模型。
var FC_LAG = { '^SOX': 1, '^IXIC': 1, 'HYG': 1, '^TNX': 1, 'TWTR': 0, '^TWII': 0, 'TWD=X': 0 };
var FC_NAME = { 'TWTR': '台股報酬指數', '^TWII': '台股加權', '^SOX': '費半', '^IXIC': '納斯達克',
                'HYG': '美非投等債', '^TNX': '美十年期', 'TWD=X': '台幣匯率' };
// 美股那兩條指數也是價格指數，同樣有低估。只是它們只當第二個因子，
// 而且美股殖利率比台股低一個量級，偏差進不到主基準。這一點寫在頁面的說明裡。
var FC_TR_URL = 'data/taiex-tr.json';

function fcIsBond(code) { return /^00\d+[BD]$/.test(String(code)); }
function fcBenchName(s) { return FC_NAME[s] || s; }

var _fcBars = {};        // sym → 日線
var _fcRet = {};         // 基準 sym → { 日期: 當期報酬 }
var _fcPrev = {};        // 基準 sym → 取前一個交易日的函式
var _fcFit = {};         // code → 迴歸結果
var _fcDay = null;

function _fcPx(bars) {
  var m = {};
  bars.forEach(function (r) { var v = (r.a != null ? r.a : r.c); if (v > 0) m[r.d] = v; });
  return m;
}
// 美十年期給的是殖利率不是價格，所以用差分（百分點），不是報酬率
function _fcLevel(bars) {
  var m = {};
  bars.forEach(function (r) { var v = (r.c != null ? r.c : r.a); if (v != null) m[r.d] = v; });
  return m;
}
function _fcPrevFn(dates) {
  return function (d) {
    var lo = 0, hi = dates.length - 1, ans = null;
    while (lo <= hi) { var m = (lo + hi) >> 1; if (dates[m] < d) { ans = dates[m]; lo = m + 1; } else hi = m - 1; }
    return ans;
  };
}
async function _fcSeries(sym) {
  if (_fcBars[sym]) return _fcBars[sym];
  // 報酬指數不在 Yahoo，走本機排程產生的資料檔（證交所 MFI94U）。
  // 指數存成乘 100 的整數、日期沒有分隔符，這裡轉回跟日線同一個形狀。
  if (sym === 'TWTR') {
    var out = [];
    try {
      var r = await fetch(FC_TR_URL, { cache: 'no-cache' });
      var j = r.ok ? await r.json() : null;
      if (j && j.d) {
        for (var i = 0; i < j.d.length; i++) {
          var v = j.tr[i];
          if (!(v > 0)) continue;
          var d = j.d[i];
          out.push({ d: d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6), c: v / 100, a: v / 100 });
        }
      }
    } catch (e) { hush('factor', e); }
    _fcBars[sym] = out;
    return out;
  }
  var b = await _rbSeries(sym, FC_YEARS);
  _fcBars[sym] = b || [];
  return _fcBars[sym];
}
// 基準的每期報酬。對數報酬：併成一週時直接相加就對了，不用連乘。
async function _fcPrepBench(syms) {
  for (var i = 0; i < syms.length; i++) {
    var s = syms[i];
    if (_fcRet[s]) continue;
    var b = await _fcSeries(s);
    var m = (s === '^TNX') ? _fcLevel(b) : _fcPx(b);
    var d = Object.keys(m).sort(), o = {};
    for (var k = 1; k < d.length; k++) {
      o[d[k]] = (s === '^TNX') ? (m[d[k]] - m[d[k - 1]]) : Math.log(m[d[k]] / m[d[k - 1]]);
    }
    _fcRet[s] = o;
    _fcPrev[s] = _fcPrevFn(d);
  }
}
// 把一檔與一組基準排在同一批日期上：缺任何一個因子的那一天整列不收，
// 兩因子與單因子才會用到同一批樣本，增量 F 才比得過。
function _fcDesign(code, syms) {
  var b = _fcBars[code];
  if (!b) return null;
  var m = _fcPx(b), ds = Object.keys(m).sort(), X = [], y = [], dates = [];
  for (var i = 1; i < ds.length; i++) {
    var d = ds[i], p = ds[i - 1], row = [], ok = true;
    for (var j = 0; j < syms.length; j++) {
      var s = syms[j], key = FC_LAG[s] ? _fcPrev[s](d) : d;
      var v = (key == null) ? null : _fcRet[s][key];
      if (v == null) { ok = false; break; }
      row.push(v);
    }
    if (!ok) continue;
    X.push(row); y.push(Math.log(m[d] / m[p])); dates.push(d);
  }
  return { X: X, y: y, dates: dates };
}
// 併成週：不重疊的 FC_WEEK 個交易日一期
function _fcWeekly(dg) {
  var X = [], y = [], dates = [];
  for (var i = 0; i + FC_WEEK <= dg.y.length; i += FC_WEEK) {
    var row = new Array(dg.X[0].length).fill(0), s = 0;
    for (var j = 0; j < FC_WEEK; j++) {
      s += dg.y[i + j];
      for (var c = 0; c < row.length; c++) row[c] += dg.X[i + j][c];
    }
    X.push(row); y.push(s); dates.push(dg.dates[i + FC_WEEK - 1]);
  }
  return { X: X, y: y, dates: dates };
}
// 多元最小平方（含截距），正規方程加高斯消去。因子最多兩個，規模很小。
function _fcOls(X, y) {
  var n = y.length, k = X[0].length + 1, i, j, t;
  if (n < k + 8) return null;
  var A = [], b = [];
  for (i = 0; i < k; i++) { A.push(new Array(k).fill(0)); b.push(0); }
  for (t = 0; t < n; t++) {
    var r = [1].concat(X[t]);
    for (i = 0; i < k; i++) { b[i] += r[i] * y[t]; for (j = 0; j < k; j++) A[i][j] += r[i] * r[j]; }
  }
  for (i = 0; i < k; i++) {
    var p = i;
    for (var r2 = i + 1; r2 < k; r2++) if (Math.abs(A[r2][i]) > Math.abs(A[p][i])) p = r2;
    if (Math.abs(A[p][i]) < 1e-18) return null;
    var ta = A[i]; A[i] = A[p]; A[p] = ta;
    var tb = b[i]; b[i] = b[p]; b[p] = tb;
    for (var r3 = 0; r3 < k; r3++) {
      if (r3 === i) continue;
      var f = A[r3][i] / A[i][i];
      for (var c2 = i; c2 < k; c2++) A[r3][c2] -= f * A[i][c2];
      b[r3] -= f * b[i];
    }
  }
  var be = b.map(function (v, ix) { return v / A[ix][ix]; });
  var my = 0; for (t = 0; t < n; t++) my += y[t]; my /= n;
  var ss = 0, sr = 0;
  for (t = 0; t < n; t++) {
    var rr = [1].concat(X[t]), fit = 0;
    for (i = 0; i < k; i++) fit += be[i] * rr[i];
    sr += (y[t] - fit) * (y[t] - fit);
    ss += (y[t] - my) * (y[t] - my);
  }
  return { n: n, k: k, beta: be, rss: sr, r2: ss > 0 ? 1 - sr / ss : null };
}
function _fcCol(X, i) { return X.map(function (r) { return [r[i]]; }); }

// ── 一檔的完整配適 ──
// 回傳 null＝資料不足。syms 為空＝找不到任何基準。
function _fcRun(code) {
  var cand = fcIsBond(code) ? FC_CAND_BD : FC_CAND_EQ;
  var best = null, i;
  for (i = 0; i < cand.length; i++) {
    var dg = _fcDesign(code, [cand[i]]);
    if (!dg || !dg.y.length) continue;
    var w = _fcWeekly(dg);
    if (!w.y.length) continue;
    var f = _fcOls(w.X, w.y);
    if (!f || f.r2 == null) continue;
    if (!best || f.r2 > best.r2) best = { sym: cand[i], r2: f.r2, fit: f, w: w };
  }
  if (!best) return null;
  // 第二個因子：在主基準之上增量 F 過門檻才收，過門檻的取最大的那一個
  var add = null;
  for (i = 0; i < cand.length; i++) {
    if (cand[i] === best.sym) continue;
    var dg2 = _fcDesign(code, [best.sym, cand[i]]);
    if (!dg2 || !dg2.y.length) continue;
    var w2 = _fcWeekly(dg2);
    var full = _fcOls(w2.X, w2.y);
    var base = _fcOls(_fcCol(w2.X, 0), w2.y);
    if (!full || !base) continue;
    var df = full.n - full.k;
    if (df <= 0 || !(full.rss > 0)) continue;
    var F = ((base.rss - full.rss) / 1) / (full.rss / df);
    if (F >= FC_F_CRIT && (!add || F > add.F)) add = { sym: cand[i], F: F, fit: full, w: w2 };
  }
  var use = add ? add : { sym: null, fit: best.fit, w: best.w };
  var fit = use.fit, w = use.w;
  // 年化超額報酬：截距就是基準解釋不掉的部分，乘上一年的期數。
  // 用截距而不是殘差總和：含截距的迴歸殘差總和恆為 0，那個數字沒有意義。
  var perYear = 252 / FC_WEEK;
  var alpha = fit.beta[0];
  return {
    code: code, base: best.sym, add: use.sym, n: fit.n,
    r2: fit.r2, beta: fit.beta[1], beta2: use.sym ? fit.beta[2] : null,
    F: add ? add.F : null,
    alpha: Math.expm1(alpha * perYear),      // 年化，小數
    from: w.dates[0], to: w.dates[w.dates.length - 1],
    weak: fit.r2 < FC_R2_MIN, thin: fit.n < FC_N_MIN
  };
}

// ── 波動 ──
// 年化標準差用日報酬；債券另外給「日內變動的中位數」，單位是檔不是百分比：
// 一天只動一到三檔的標的，百分比小到看不出差別，而使用者本來就是用檔數在想這件事。
var _fcVol = {};
function fcVol(code) {
  if (_fcVol[code] !== undefined) return _fcVol[code];
  var b = _fcBars[code];
  // 用當日快取進來的那一次沒有日線（日線走代理、有配額，一天只抓一次）。
  // 波動與成交率是從日線算的，所以跟迴歸結果一起存進快取，否則第二次進頁
  // 這幾欄會整排空掉，看起來像壞掉。
  if (!b || b.length < 20) {
    var f = _fcFit[code];
    return (_fcVol[code] = (f && f.vol) ? f.vol : null);
  }
  var m = _fcPx(b), ds = Object.keys(m).sort(), r = [], tick = [];
  for (var i = 1; i < ds.length; i++) {
    r.push(Math.log(m[ds[i]] / m[ds[i - 1]]));
    tick.push(Math.abs(m[ds[i]] - m[ds[i - 1]]));
  }
  if (r.length < 20) return (_fcVol[code] = null);
  var mu = 0, j;
  for (j = 0; j < r.length; j++) mu += r[j]; mu /= r.length;
  var v = 0;
  for (j = 0; j < r.length; j++) v += (r[j] - mu) * (r[j] - mu);
  var sd = Math.sqrt(v / (r.length - 1));
  var ts = tick.slice().sort(function (a, b2) { return a - b2; });
  var h = ts.length >> 1;
  return (_fcVol[code] = {
    n: r.length,
    daily: sd,                       // 日報酬標準差，小數
    ann: sd * Math.sqrt(252),        // 年化，小數
    tickMed: ts.length % 2 ? ts[h] : (ts[h - 1] + ts[h]) / 2   // 日內變動中位數，元
  });
}
// 距成本距離換算成幾個日波動：同樣的 −2.97%，日波動 2.5% 是一天多的事，
// 日波動 0.5% 就是六天的事，難易度差五倍。沒有這個換算，百分比本身比不出難易。
function fcCostGap(code, px, cost) {
  if (!(px > 0) || !(cost > 0)) return null;
  var v = fcVol(code);
  var gap = px / cost - 1;
  if (!v || !(v.daily > 0)) return { gap: gap, sd: null };
  return { gap: gap, sd: gap / v.daily };
}

// ── 平盤成交率 ──
// 掛在前一日收盤的平盤價，當天的日內最低有沒有碰到（買得到）、
// 日內最高有沒有碰到（賣得掉）。現金替代要問的是「原價買得回來嗎」。
// 不用當下的買賣價差：那是一個快照，盤後看到的是前一筆；這個是歷史統計。
// 高低相等的那幾根排掉：上市後頭幾個交易日資料源給不出日內價，開高低收填同一個數字，
// 留著會讓平盤變成必定成交，等於灌水。
function fcFlat(code) {
  var b = _fcBars[code];
  if (!b) { var f0 = _fcFit[code]; return (f0 && f0.flat) ? f0.flat : null; }
  var bars = b.filter(function (x) { return x.l > 0 && x.h > 0 && x.c > 0 && x.h > x.l; });
  if (bars.length < 30) return null;
  var buy = 0, sell = 0, n = 0;
  for (var i = 1; i < bars.length; i++) {
    var pc = bars[i - 1].c;
    if (!(pc > 0)) continue;
    n++;
    if (bars[i].l <= pc) buy++;
    if (bars[i].h >= pc) sell++;
  }
  return n ? { n: n, buy: buy / n, sell: sell / n } : null;
}
// 最近一筆收盤：快取進來沒有日線時，現價那一欄的後備
function fcLastClose(code) {
  var b = _fcBars[code];
  if (b && b.length) { for (var i = b.length - 1; i >= 0; i--) if (b[i].c > 0) return b[i].c; }
  var f = _fcFit[code];
  return (f && f.last > 0) ? f.last : null;
}
function fcReady(code) { return _fcFit[code] !== undefined; }
function fcGet(code) { return _fcFit[code] || null; }
function fcDataDay() { return _fcDay; }

// ── 載入 ──
// 日線走 GAS 代理，有單日配額，所以一天只跑一次，結果記在本機。
var FC_LS = 'fc_fit_v1';
function _fcLoadCache() {
  try {
    var c = JSON.parse(localStorage.getItem(FC_LS) || 'null');
    if (c && c.day === _divTwDate().iso) { _fcFit = c.fit || {}; _fcDay = c.day; return true; }
  } catch (e) {}
  return false;
}
function _fcSaveCache() {
  try { localStorage.setItem(FC_LS, JSON.stringify({ day: _divTwDate().iso, fit: _fcFit })); } catch (e) {}
}
// 波動與距成本距離要日線，快取只存迴歸結果，所以用快取進來的那一次沒有日線。
// 這是刻意的：迴歸一天跑一次就夠，波動那兩欄等日線到了再補畫。
async function fcLoad(codes, force, onStep) {
  if (!force && _fcLoadCache() && codes.every(function (c) { return _fcFit[c] !== undefined; })) return _fcFit;
  var eq = false, bd = false;
  codes.forEach(function (c) { if (fcIsBond(c)) bd = true; else eq = true; });
  var need = [];
  if (eq) need = need.concat(FC_CAND_EQ);
  if (bd) need = need.concat(FC_CAND_BD);
  await _fcPrepBench(need);
  for (var i = 0; i < codes.length; i++) {
    var c = codes[i];
    try {
      await _fcSeries(c);
      var fit = _fcRun(c) || {};
      delete _fcVol[c];
      fit.vol = fcVol(c); fit.flat = fcFlat(c); fit.last = fcLastClose(c);
      _fcFit[c] = fit.base ? fit : (fit.vol || fit.flat ? fit : null);
    }
    catch (e) { hush('factor', e); _fcFit[c] = null; }
    if (typeof onStep === 'function') onStep(i + 1, codes.length, c);
  }
  _fcDay = _divTwDate().iso;
  _fcSaveCache();
  return _fcFit;
}
