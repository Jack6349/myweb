// 股利總管 Web — 加減碼報告：系統性風險評分（量化取代質化 veto）
// ※ 依使用者自訂規則自動算分的參考工具，非投資建議。門檻為初始值，待 6 個月歷史回測校準。
// 六項各 0/1/2 分（總 0–12）＋「股債同向重挫」旗標（觸發直接 veto，不論總分）。
// 資料源：Yahoo（^VIX/^TNX/DX-Y.NYB/^SOX/^IXIC，經 GAS 代理）＋ Shioaji 台指期夜盤 TXFR1。

// ── 門檻常數（回測校準後改這裡即可） ──
// 六項門檻改由 data/risk-th.json 供應，risk-th.py 每日從各指標自己的歷史分布重算：
// 黃燈取第 70 百分位、紅燈取第 90 百分位。原本那組是市場慣例值，頁面上自己標著
// 「待 6 個月歷史回測校準」，這就是那次校準。實測六項裡有五項本來就落在 p62–p91，
// 換成分位數是微調；真正壞掉的是信用利差的紅燈 5.0，在拿得到的資料裡永遠不會亮。
// 信用利差因此是唯一不用 p90 的一項：FRED 公開檔封頂近三年，那三年沒有信用事件，
// 用它的 p90 當紅燈會在平靜市場一直亮，比訂太高更糟。黃燈維持慣例的 3.5，
// 紅燈取那個視窗真的到得了的 p99。
// 下面這一組是資料檔載不到時頂著用的舊值，不是第二份設定：真的用到它時
// 畫面會標「門檻用內建值」，不會安靜地退回去讓人以為看到的是校準過的結果。
var RS_TH_FB = {
  vix:    [20, 25],     // VIX 水準（絕對值）
  vix5:   [20, 50],     // VIX 近 5 日累計漲幅%（只計上升）
  oas:    [3.5, 5.0],   // 非投等債信用利差 OAS 水準%
  oas20:  [0.3, 0.8],   // OAS 近 20 日變化（百分點，只計走闊）
  dd:     [8, 15],      // 台股距近一年高點回檔%
  night:  [1, 3]        // 台指期夜盤跌幅%
};
var RS_TH = RS_TH_FB;   // 載到資料檔後整組換掉
var RS_THD = null;      // data/risk-th.json 全文；null＝還沒載或載不到
var RS_CUT = [4, 8];    // 燈號切點；資料檔會覆蓋，並附上它們是第幾百分位

async function _rsLoadTh() {
  if (RS_THD) return RS_THD;
  try {
    var r = await fetch('data/risk-th.json');
    if (!r.ok) return null;
    var j = await r.json();
    if (!j || !j.th) return null;
    RS_THD = j;
    var t = {};
    Object.keys(RS_TH_FB).forEach(function (k) {
      t[k] = (j.th[k] && j.th[k].lo != null) ? [j.th[k].lo, j.th[k].hi] : RS_TH_FB[k];
    });
    RS_TH = t;
    if (j.total && j.total.cut && j.total.cut.length === 2) RS_CUT = j.total.cut;
    return j;
  } catch (e) { hush('risk-score', e); return null; }
}

// 當下的值落在這個指標自己的歷史分布第幾百分位。
// 資料檔裡放的是 p0…p100 的 101 點階梯，不是原始序列：VIX 十年有 2,516 根，
// 階梯 101 個數字就夠把一個值定位，整包資料小一個量級。
function _rsPct(k, v) {
  var d = RS_THD && RS_THD.th && RS_THD.th[k];
  if (!d || !d.lad || v == null) return null;
  for (var p = 0; p < 101; p++) if (v <= d.lad[p]) return p;
  return 100;
}
function _rsPctTxt(k, v) {
  var p = _rsPct(k, v);
  return p == null ? '—' : '第 ' + p + ' 百分位';
}
// 門檻值現在帶小數（VIX 紅燈 27.48），整數的照整數印，不要變成 20.00
function _rsN(v) { return v == null ? '—' : String(Math.round(v * 100) / 100); }
// 股債同向重挫旗標：股市跌幅≥且美10年債殖利率同步漲幅≥（兩者皆達極端 → 傳統對沖失效）
var RS_FLAG = { equityDrop: 4, yieldUp: 2 };
// 債券型（非投等債，標的自持股偵測）信用風險兩層門檻（待 6 個月回測校準）
// drop：HYG/JNK 單日跌幅%（近一年 p10≈0.31–0.34%，取 0.35 為初始值）
// discount：折價達 pp（債券 ETF 折溢價常態 <0.2%）；volShrink：當日量 < 近90日中位數 %
var RS_BOND_TH = { drop: 0.35, discount: 0.5, volShrink: 50 };
// 非投等債 ETF 以「持股中自動偵測」為準，不寫死清單（加減碼要看的是手上實際部位）。
// 用名稱而非代號末碼判斷：末碼 B 是債券 ETF，但主動式非投等債 ETF 末碼是 D（例 00984D），
// 且 Shioaji 合約名稱截斷至 8 字（「主動聯博全球非投等債」→「主動聯博全球非投」），故關鍵字取「非投」。
// 判定改呼叫 category.js 的 catOf()（同一套規則，不再兩處各判一次）；
// 非投等債的分類名為「非投債」（被動）與「主動非投債」，兩者都要納入。
function _rsBondHoldings() {
  var m = (typeof _sharesMap !== 'undefined' && _sharesMap) || {};
  return Object.keys(m).filter(function (c) {
    if (!(m[c] > 0)) return false;
    return typeof catOf === 'function' && /非投債$/.test(catOf(c));
  }).sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true }); });
}

function _rsScore(v, th) { return v == null ? null : (v < th[0] ? 0 : (v <= th[1] ? 1 : 2)); }
// 指標說明：量的是什麼＋各分數的數字區間＋這兩個切點是怎麼來的。
// 後面那段是刻意加的：只給 20.54 這種數字，讀的人沒辦法判斷它憑什麼是切點。
function _rsDesc(k, what, th, unit, words) {
  var d = RS_THD && RS_THD.th && RS_THD.th[k], src = '';
  if (d) {
    src = '　切點取自近 ' + d.n + ' 筆（' + d.from + '→' + d.to + '）的' +
      (d.loQ ? '第 ' + d.loQ + ' / ' + d.hiQ + ' 百分位' : '市場慣例值 / 第 ' + d.hiQ + ' 百分位');
  } else {
    src = '　切點為內建值（歷史檔未載入）';
  }
  return what + '　< ' + _rsN(th[0]) + unit + ' ' + words[0] +
    '｜' + _rsN(th[0]) + '–' + _rsN(th[1]) + unit + ' ' + words[1] +
    '｜> ' + _rsN(th[1]) + unit + ' ' + words[2] + src;
}
function _rsColor(s) { return s == null ? 'var(--text3)' : (s === 0 ? 'var(--down)' : (s === 1 ? 'var(--accent2)' : 'var(--up)')); }

var _rsCache = {}; // sym → {ts,data}；成功結果快取 3 分鐘，減少 GAS urlfetch 消耗
var _rsSummary = null;  // 本次算出的系統性風險評分，供新聞情勢頁複核用；null＝本次未計算
async function _rsYahoo(sym) {
  var c = _rsCache[sym];
  if (c && Date.now() - c.ts < 180000) return c.data;
  try {
    // range 取 3mo（原為 5d）以便同時算近 5 日／20 日趨勢；chg 定義不變（仍為最後兩個交易日的%變化），
    // 六項評分沿用 chg，不受影響。
    var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1d&range=3mo';
    var r = await fetch(NEWS_GAS_URL + '?url=' + encodeURIComponent(url));
    var j = await r.json();
    var res = j.chart && j.chart.result && j.chart.result[0];
    if (!res) return null;
    if (typeof usxWatch === 'function') usxWatch(sym, res);
    var closes = ((res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [])
      .filter(function (x) { return x != null; });
    if (closes.length < 2) return null;
    var n = closes.length;
    var last = closes[n - 1], prev = closes[n - 2];
    // 兩種變化並存：abs＝絕對差（殖利率用，單位為百分點）、pct＝%變化（價格型用）
    var back = function (k) { return n > k ? closes[n - 1 - k] : null; };
    var absD = function (k) { var b = back(k); return b == null ? null : last - b; };
    var pctD = function (k) { var b = back(k); return (b == null || !b) ? null : (last - b) / b * 100; };
    var data = {
      value: last, chg: prev ? (last - prev) / prev * 100 : null,
      abs1: absD(1), abs5: absD(5), abs20: absD(20),
      pct5: pctD(5), pct20: pctD(20), bars: n
    };
    _rsCache[sym] = { ts: Date.now(), data: data };
    return data;
  } catch (e) { return null; }
}
async function _rsNight() {
  try {
    var r = await fetch('/api/v1/data/snapshots', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contracts: [{ security_type: 'FUT', exchange: 'TAIFEX', code: 'TXFR1' }] })
    });
    var a = await r.json();
    if (a && a[0] && a[0].close != null) return { value: a[0].close, chg: a[0].change_rate };
  } catch (e) { hush('risk-score', e); }
  return null;
}

// ── 債券型（非投等債）信用風險子模組資料源 ──
// OAS：FRED ICE BofA US High Yield OAS（BAMLH0A0HYM2），fredgraph.csv 走 GAS ?urltext=；約 1 交易日延遲
async function _rsOAS() {
  var c = _rsCache['__oas']; if (c && Date.now() - c.ts < 180000) return c.data;
  try {
    var url = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAMLH0A0HYM2';
    var r = await fetch(NEWS_GAS_URL + '?urltext=' + encodeURIComponent(url));
    var text = await r.text();
    if (text.charAt(0) === '{') { var je = null; try { je = JSON.parse(text); } catch (e) { hush('risk-score', e); } if (je && je.error) return null; }
    var lines = text.trim().split(/\r?\n/), pts = [];
    for (var i = 1; i < lines.length; i++) {
      var p = lines[i].split(','); var v = parseFloat(p[1]);
      if (!isNaN(v)) pts.push({ date: (p[0] || '').trim(), val: v });
    }
    if (pts.length < 2) return null;
    var n = pts.length, last = pts[n - 1], prev = pts[n - 2];
    // 多日變化（百分點）：供一致性檢查與信用債價格的近 20 日走勢對等比較
    var back = function (k) { return n > k ? pts[n - 1 - k].val : null; };
    var d = function (k) { var b = back(k); return b == null ? null : last.val - b; };
    var data = { value: last.val, chg: last.val - prev.val, date: last.date, d5: d(5), d20: d(20) };
    _rsCache['__oas'] = { ts: Date.now(), data: data };
    return data;
  } catch (e) { return null; }
}
// 折溢價：優先用 nav-premium.js（MoneyDJ 淨值，有一年歷史，可判水位並排除淨值沿用前值的日子），
// 取不到時退回 signals.js 的 TWSE 淨值（只有當日）。
async function _rsBondNav(code) {
  try {
    if (typeof npPremium === 'function') {
      var p = npPremium(code);
      if (p) return { nav: p.nav, premium: p.prem, price: p.px, date: p.date, src: 'np' };
    }
  } catch (e) { hush('risk-score', e); }
  try {
    if (typeof sigEnsureNavMap === 'function') await sigEnsureNavMap();
    if (typeof sigGetNav === 'function') return sigGetNav(code); // {nav, premium(%), price, date}
  } catch (e) { hush('risk-score', e); }
  return null;
}
// 成交量比：當日量 vs 近 90 日中位數（换股試算的「換手品質」仍在用，見 swap.js _swapQualEnsure）
async function _rsBondVol(code) {
  try {
    if (typeof _chartFetchDay !== 'function') return null;
    var bars = await _chartFetchDay(code);
    if (!bars || bars.length < 10) return null;
    var today = bars[bars.length - 1];
    var hist = bars.slice(0, -1).slice(-90).map(function (b) { return b.v; }).filter(function (v) { return v > 0; });
    if (!hist.length) return null;
    hist.sort(function (a, b) { return a - b; });
    var n = hist.length, med = n % 2 ? hist[(n - 1) / 2] : (hist[n / 2 - 1] + hist[n / 2]) / 2;
    return { today: today.v, median: med, ratio: med ? today.v / med * 100 : null };
  } catch (e) { return null; }
}

// 近 20 個交易日的日均成交金額（中位數，元）：流動性用金額而非張數，不同價位的 ETF 才能相比。
// 不含當日：盤中查看時當日量是累計中，會嚴重低估。需要 broker session（Shioaji 日 kbars）。
async function _rsBondLiq(code) {
  try {
    if (typeof _chartFetchDay !== 'function') return null;
    var bars = await _chartFetchDay(code);
    if (!bars || bars.length < 5) return null;
    var recent = bars.slice(-21, -1);
    if (!recent.length) recent = bars.slice(-20);
    var a = recent.map(function (b) { return b.v * b.c * 1000; }).filter(function (v) { return v > 0; });
    if (!a.length) return null;
    a.sort(function (x, y) { return x - y; });
    var n = a.length;
    return { med: n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2, days: n };
  } catch (e) { return null; }
}

async function startRiskReport(force) {
  var wrap = document.getElementById('risk-wrap');
  var info = document.getElementById('risk-info');
  wrap.innerHTML = '<div class="modal-loading">抓取總經與台指夜盤資料…</div>';

  // 債券區塊要依「實際持有的非投等債 ETF」列出 → 本頁需先有持股資料（本頁原本不載入持股）
  if (typeof ensureFeed === 'function' && !Object.keys((typeof _sharesMap !== 'undefined' && _sharesMap) || {}).length) {
    try { await ensureFeed(function (m) { info.textContent = m; }); } catch (e) { hush('risk-score', e); }
  }

  // 門檻要先到位：下面六列的說明文字會引用它是第幾百分位、樣本多少。
  // 跟行情一起併發，載不到就用內建值，不擋整頁。
  var res = await Promise.all([
    _rsYahoo('^VIX'), _rsYahoo('^TNX'), _rsYahoo('^SOX'), _rsYahoo('^IXIC'),
    _rsNight(), _rsOAS(), _rsBars1y('^TWII'), _rsLoadTh()
  ]);
  var vix = res[0], tnx = res[1], sox = res[2], ndx = res[3], night = res[4], oas = res[5];
  var twRange = _rsRange(res[6]);

  // 帶正負號顯示（漲跌都可能，非只跌）
  var sp = function (v, d) { return v == null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d) + '%'; };
  // 費半/Nasdaq 取「較弱者」（最負）當代表值；僅供股債同向重挫旗標判定
  var soxC = sox ? sox.chg : null, ndxC = ndx ? ndx.chg : null;
  var equityWorst = (soxC != null && ndxC != null) ? Math.min(soxC, ndxC) : (soxC != null ? soxC : ndxC);
  var equityDrop = equityWorst != null ? Math.max(0, -equityWorst) : null;
  var nightChg = night && night.chg != null ? night.chg : null;
  var nightDrop = nightChg != null ? Math.max(0, -nightChg) : null;
  var vix5 = vix && vix.pct5 != null ? Math.max(0, vix.pct5) : null;
  var twDrop = twRange && twRange.dd != null ? Math.max(0, -twRange.dd) : null;

  // 六項「狀態型」指標。舊版六項全是單日變化，抓到的是雜訊級事件；
  // 系統性風險是持續數日到數週的狀態，用單日變化當觸發會讓核心部位被雜訊反覆打斷。
  // 每一列多一個「歷史位置」：切點是第幾百分位算出來的，當下的值也要用同一把尺報位置，
  // 不然讀的人只看到 17.9 與 20.54 兩個數字，仍然得自己換算現在算不算緊張。
  // 位置用的是該指標自己的歷史分布（跟自己比），不是跟別的指標比。
  var rows = [
    { k: 'VIX 水準', desc: _rsDesc('vix', '市場避險情緒', RS_TH.vix, '', ['平穩', '升溫', '濃厚']),
      val: vix ? vix.value.toFixed(2) : '—', pct: vix ? _rsPctTxt('vix', vix.value) : '—',
      score: vix ? _rsScore(vix.value, RS_TH.vix) : null },
    { k: 'VIX 近 5 日變化', desc: _rsDesc('vix5', '恐慌情緒五日累計升幅', RS_TH.vix5, '%', ['平穩', '升溫', '急升']),
      val: vix && vix.pct5 != null ? sp(vix.pct5, 1) : '—',
      // 分布只取上升的日子，所以下跌時沒有位置可報，印「未上升」而不是第 0 百分位
      pct: vix5 == null ? '—' : (vix5 > 0 ? _rsPctTxt('vix5', vix5) : '未上升'),
      score: _rsScore(vix5, RS_TH.vix5) },
    { k: '信用利差 OAS 水準', desc: _rsDesc('oas', '非投等債要求的風險補償', RS_TH.oas, '%', ['寬鬆', '轉緊', '緊縮']),
      val: oas ? oas.value.toFixed(2) + '%' : '—', pct: oas ? _rsPctTxt('oas', oas.value) : '—',
      score: oas ? _rsScore(oas.value, RS_TH.oas) : null },
    { k: 'OAS 近 20 日變化', desc: _rsDesc('oas20', '信用環境近月走向', RS_TH.oas20, 'pp', ['持平', '走闊', '急擴']),
      val: oas && oas.d20 != null ? (oas.d20 > 0 ? '+' : '') + oas.d20.toFixed(2) + 'pp' : '—',
      pct: (oas && oas.d20 != null) ? (oas.d20 > 0 ? _rsPctTxt('oas20', oas.d20) : '未走闊') : '—',
      score: oas && oas.d20 != null ? _rsScore(Math.max(0, oas.d20), RS_TH.oas20) : null },
    { k: '台股距一年高點', desc: _rsDesc('dd', '大盤回檔幅度', RS_TH.dd, '%', ['高檔', '回檔', '深跌']),
      val: twRange && twRange.dd != null ? sp(twRange.dd, 1) : '—',
      pct: twDrop == null ? '—' : _rsPctTxt('dd', twDrop), score: _rsScore(twDrop, RS_TH.dd) },
    { k: '台指期夜盤變化', desc: _rsDesc('night', '台股隔夜跌幅', RS_TH.night, '%', ['平穩', '下挫', '重挫']),
      val: nightChg != null ? sp(nightChg, 2) : '—',
      pct: nightDrop == null ? '—' : (nightDrop > 0 ? _rsPctTxt('night', nightDrop) : '未下跌'),
      score: _rsScore(nightDrop, RS_TH.night) }
  ];

  var total = 0, avail = 0;
  rows.forEach(function (r) { if (r.score != null) { total += r.score; avail++; } });

  // 股債同向重挫旗標：股跌且殖利率同步大漲＝傳統對沖失效，直接跳紅燈
  var flag = (equityDrop != null && tnx && tnx.chg != null && equityDrop >= RS_FLAG.equityDrop && tnx.chg >= RS_FLAG.yieldUp);

  // 三色燈。紅燈才進入「核心減倉評估」，符合核心只在系統性風險時減倉的原則。
  var light, verdict, vColor;
  if (flag || total >= RS_CUT[1]) {
    light = 2; vColor = 'var(--up)';
    verdict = flag ? '🔴 股債同向重挫，系統性風險，啟動核心減倉評估' : '🔴 系統性風險，啟動核心減倉評估';
  } else if (total >= RS_CUT[0]) {
    light = 1; vColor = 'var(--accent2)'; verdict = '🟡 暫停加碼，觀察是否止穩';
  } else {
    light = 0; vColor = 'var(--down)'; verdict = '🟢 正常，可執行加碼計畫';
  }

  // 總分自己也有歷史分布：同一個 3 分，在六項都緊的年代與現在不是同一回事。
  var tot = RS_THD && RS_THD.total;
  var totPct = null;
  if (tot && tot.lad) {
    for (var _p = 0; _p < 101; _p++) { if (total <= tot.lad[_p]) { totPct = _p; break; } }
    if (totPct == null) totPct = 100;
  }

  // 把算好的結論留一份給新聞情勢頁用。那一頁原本要 AI 看著同一批數字再判一次
  // 系統性風險，但它手上沒有各指標的歷史分布，等於用眼睛重做這裡的工作。
  // 留這份之後，那邊的工作改成「複核」：這個量化結論有沒有新聞面的理由該調整。
  // 只在使用者這次開過本頁時才有；沒有就由那邊自己講「本次未計算」，不要假裝有。
  _rsSummary = {
    total: total, max: 12, cut: RS_CUT.slice(), totPct: totPct,
    light: light, verdict: verdict.replace(/^[^ ]+ /, ''), flag: flag,
    rows: rows.map(function (r) { return { k: r.k, val: r.val, pct: r.pct, score: r.score }; }),
    thSrc: RS_THD ? (RS_THD.saved || '資料檔') : '內建值',
    at: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
  };

  var tw = new Date(Date.now() + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 16);
  info.innerHTML = '更新：' + tw + '（台北）' + (typeof dmPill === 'function' ? ' ' + dmPill() : '');

  var html = '';
  // 判定卡
  html += '<div class="rs-verdict" style="border-color:' + vColor + '">' +
    '<div class="rs-score-big" style="color:' + vColor + '">' + total + '<span style="font-size:16px;color:var(--text3)"> / 12</span></div>' +
    '<div class="rs-verdict-txt"><div class="rs-vlabel">建議動作</div><div style="color:' + vColor + ';font-weight:700">' + verdict + '</div>' +
    '<div style="font-size:11px;color:var(--text3);margin-top:2px">六項狀態型指標各 0–2 分' +
    (avail < 6 ? '；' + avail + '/6 項有資料，' + (6 - avail) + ' 項暫缺' : '') +
    (tot ? '；這個分數在近 ' + tot.n + ' 個交易日裡' +
      (totPct == null ? '' : '高於 ' + totPct + '% 的日子') : '') + '</div>' +
    '</div></div>';
  // 旗標（正向表列：顯示實際值與門檻比較，不用「需…≥」的反向敘述）
  var eqTxt = equityWorst != null ? sp(equityWorst, 2) : '—';
  var tnxTxt = tnx && tnx.chg != null ? sp(tnx.chg, 2) : '—';
  html += '<div class="rs-flag ' + (flag ? 'on' : '') + '">' +
    (flag ? '🔴 股債同向重挫：費半/Nasdaq ' + eqTxt + ' ≥ 跌幅 ' + RS_FLAG.equityDrop + '%　且　美10年債殖利率 ' + tnxTxt +
        ' ≥ 漲幅 ' + RS_FLAG.yieldUp + '%　→　暫停加碼' :
      '🟢 股債同向重挫：費半/Nasdaq ' + eqTxt + ' < 跌幅 ' + RS_FLAG.equityDrop + '%　且　美10年債殖利率 ' + tnxTxt +
        ' < 漲幅 ' + RS_FLAG.yieldUp + '%') +
    '</div>';
  // 指標明細（股票型系統性風險；每列附說明小字）
  html += '<div class="sec-title">股票型系統性風險 · 指標明細</div><table class="rs-table"><thead><tr><th>指標</th>' +
    '<th class="num">數值</th>' +
    '<th class="num" title="這個數值落在該指標自己的歷史分布第幾百分位。切點也是用同一把尺訂的">歷史位置</th>' +
    '<th class="num">得分</th></tr></thead><tbody>';
  rows.forEach(function (r) {
    html += '<tr><td>' + r.k + (r.desc ? '<div class="rs-idesc">' + r.desc + '</div>' : '') + '</td><td class="num">' + r.val + '</td>' +
      '<td class="num" style="color:var(--text2)">' + (r.pct || '—') + '</td>' +
      '<td class="num" style="color:' + _rsColor(r.score) + ';font-weight:700">' + (r.score == null ? '—' : r.score) + '</td></tr>';
  });
  html += '</tbody></table>';
  // 對照與免責（股票區塊）
  var cutTxt = tot
    ? '🟢 0–' + (RS_CUT[0] - 1) + ' 正常加碼｜🟡 ' + RS_CUT[0] + '–' + (RS_CUT[1] - 1) +
      ' 暫停加碼、觀察｜🔴 ' + RS_CUT[1] + ' 分以上啟動核心減倉評估。'
    : '🟢 0–3 正常加碼｜🟡 4–7 暫停加碼、觀察｜🔴 8 分以上啟動核心減倉評估。';
  html += '<div class="detail-note"><dl>' +
    '<dt>動作對照</dt><dd>' + cutTxt + '股債同向重挫直接跳紅燈。' +
    (tot ? '<br>這兩個切點沒有改，因為資料說它們已經在對的位置：' +
      tot.from + '→' + tot.to + ' 六項齊全的 ' + tot.n + ' 個交易日裡，' +
      '黃燈以上佔 ' + tot.share[0].toFixed(1) + '%、紅燈佔 ' + tot.share[1].toFixed(1) + '%，' +
      '等於黃燈切在第 ' + Math.round(100 - tot.share[0]) + ' 百分位、紅燈切在第 ' +
      Math.round(100 - tot.share[1]) + ' 百分位。' : '') + '</dd>' +
    '<dt>得分色</dt><dd><span style="color:var(--down)">0 低</span>／' +
    '<span style="color:var(--accent2)">1 中</span>／<span style="color:var(--up)">2 高</span>。</dd>' +
    '<dt>看狀態不看單日</dt><dd>系統性風險持續數日到數週。全用單日變化會讓核心部位被雜訊反覆打斷。</dd>' +
    '<dt>資料來源</dt><dd>Yahoo（VIX／美10年債／費半／Nasdaq／台股大盤）＋ FRED（信用利差 OAS, BAMLH0A0HYM2，' +
    '延遲約 1 個交易日' + (oas && oas.date ? '，資料日 ' + oas.date : '') + '）＋ Shioaji 台指期夜盤(TXFR1)。<br>' +
    '依你設定的規則自動計算，非投資建議。</dd>' +
    '<dt>門檻怎麼來的</dt><dd>' +
    (RS_THD
      ? '六項的切點每日從各自的歷史分布重算：黃燈取第 ' + RS_THD.q.lo + ' 百分位、紅燈取第 ' +
        RS_THD.q.hi + ' 百分位。取分位數不取水準值，是因為水準值會隨市場結構漂移' +
        '（VIX 的常態區間十年來往下移），分位數不會。各項的樣本區間列在上表每一列的說明裡。' +
        '<br><b>信用利差水準是唯一的例外</b>：' + RS_THD.oasNote +
        '<br>所以這一項要兩個基準一起看。只看百分位，' +
        (oas ? oas.value.toFixed(2) + '% 是這三年的高位；' : '') +
        '只看絕對值，它在更長的歷史裡算正常。兩個基準講的是相反的故事，少一個就會誤判。' +
        '<br>資料檔更新於 ' + RS_THD.saved + '。'
      : '<b>歷史檔沒載到，現在用的是內建的初始門檻</b>（VIX 20/25、信用利差 3.5/5.0、' +
        '台股回檔 8/15、夜盤 1/3）。那組是市場慣例值，不是從資料算出來的，' +
        '得分與燈號會偏離校準後的結果。') + '</dd>' +
    '<dt>這張表不能告訴你什麼</dt><dd>它只答「現在是不是系統性風險」，不答「要減哪一檔、減多少」，' +
    '那是下面兩張表的事。分數高也不代表會續跌：' +
    (tot ? '紅燈在歷史上佔 ' + tot.share[1].toFixed(1) + '% 的日子，' : '') +
    '它標示的是當下的緊張程度，不是方向預測。六項裡有四項是美國市場的指標，' +
    '台股自己的事件（單一產業、匯率、本地政策）不會反映在這個分數上。</dd>' +
    '</dl></div>';

  // ── 表一：核心持股（只在系統性風險時減倉）──
  html += await _rsCoreTableHtml(light);

  // ── 區塊：持股配置結構（依分類）──
  html += _rsCatBlockHtml();

  // ── 表二：非投等債（每月基本收入）──
  html += await _rsBondTableHtml();

  // ── 換股評估 B／C／D（swap-scan.js）──
  // 接在表二後面：A（持股現況）就是表二本身，B 由它往外延伸到互換、C 到全市場、D 到指定標的。
  // 用容器包住是因為 D 區加減標的後要能單獨重繪，不必重跑整份報告。
  html += '<div id="swap-scan">' + (typeof swAllHtml === 'function' ? swAllHtml() : '') + '</div>';

  // ── 表三：衛星配置（增加資產與月收入）──
  html += await _rsSatTableHtml();

  wrap.innerHTML = html;
}

// 持股配置結構：依分類加總成本/現值/損益，回答「現在偏向哪一類」。
// 加減碼前先看這張：分數說的是時機，這裡說的是部位，兩者分開看。
// 金額一律未扣稅費（與庫存表「付出成本」「現值」同基準），不隨含稅費切換變動。
function _rsCatBlockHtml() {
  if (typeof catAggregate !== 'function' || typeof _positions === 'undefined') return '';
  var groups = catAggregate(_positions);
  if (!groups.length) return '';
  var tc = 0, tv = 0;
  groups.forEach(function (g) { tc += g.cost; tv += g.val; });
  var money = function (v) { return Math.round(v).toLocaleString('zh-TW'); };
  var pct = function (v, t) { return t ? (v / t * 100).toFixed(1) + '%' : '\u2014'; };
  var pnlTd = function (v, base) {
    var cls = v == null ? 'flat' : (typeof colorClass === 'function' ? colorClass(v) : 'flat');
    var c = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--text3)' }[cls];
    return '<td class="num" style="color:' + c + '">' + (v >= 0 ? '+' : '') + money(v) + '</td>' +
      '<td class="num" style="color:' + c + '">' + (base ? (v / base * 100 >= 0 ? '+' : '') + (v / base * 100).toFixed(1) + '%' : '\u2014') + '</td>';
  };
  var h = '<div class="sec-title">\u6301\u80a1\u914d\u7f6e\u7d50\u69cb\uff08\u4f9d\u5206\u985e\uff09</div>' +
    '<div class="rs-cat-wrap"><table class="rs-table rs-cat-table"><thead><tr><th>\u5206\u985e</th><th class="num">\u6a94\u6578</th>' +
    '<th class="num">\u4ed8\u51fa\u6210\u672c</th><th class="num">\u6210\u672c\u5360\u6bd4</th>' +
    '<th class="num">\u73fe\u503c</th><th class="num">\u73fe\u503c\u5360\u6bd4</th>' +
    '<th class="num">\u640d\u76ca</th><th class="num">\u640d\u76ca\u7387</th></tr></thead><tbody>';
  groups.forEach(function (g) {
    h += '<tr><td>' + g.cat + '</td><td class="num">' + g.n + '</td>' +
      '<td class="num">' + money(g.cost) + '</td><td class="num">' + pct(g.cost, tc) + '</td>' +
      '<td class="num">' + money(g.val) + '</td><td class="num">' + pct(g.val, tv) + '</td>' +
      pnlTd(g.val - g.cost, g.cost) + '</tr>';
  });
  h += '</tbody><tfoot><tr><td>\u5408\u8a08</td><td class="num">' +
    groups.reduce(function (a, g) { return a + g.n; }, 0) + '</td>' +
    '<td class="num">' + money(tc) + '</td><td class="num">100.0%</td>' +
    '<td class="num">' + money(tv) + '</td><td class="num">100.0%</td>' +
    pnlTd(tv - tc, tc) + '</tr></tfoot></table></div>';
  h += '<div class="detail-note"><dl>' +
    '<dt>\u5206\u985e\u4f9d\u64da</dt><dd>\u4ee3\u78bc\u5c3e\u78bc\uff08A\uff1d\u4e3b\u52d5\u80a1\u7968\u3001B\uff1d\u88ab\u52d5\u50b5\u5238\u3001D\uff1d\u4e3b\u52d5\u50b5\u5238\u3001L/R\uff1d\u69d3\u687f\u53cd\u5411\uff09\u52a0\u4e0a\u5408\u7d04\u540d\u7a31\u95dc\u9375\u5b57\u3002' +
    '\u65b0\u8cb7\u9032\u7684 ETF \u82e5\u6b78\u985e\u4e0d\u5c0d\u8acb\u544a\u8a34\u6211\u3002</dd>' +
    '<dt>\u5176\u4ed6</dt><dd>\u540d\u7a31\u622a\u65b7\u81f3 8 \u5b57\u3002\u91d1\u984d\u672a\u6263\u7a05\u8cbb\u3002</dd>' +
    '</dl></div>';
  return h;
}

// ══════════ 表一：核心持股（只在系統性風險時減倉）══════════
// 依使用者原則：00918／00922／00923 是核心，平常一律持有，只有系統性風險發生時才考慮
// 減倉停利、保留現金或轉往債券避險。所以這張表只回答兩件事：
//   1. 現在是不是系統性風險（上方的系統風險燈）
//   2. 真要減倉時，先減哪一檔（用單因子 beta 排序）
//
// beta 只對台股大盤（^TWII）跑單因子迴歸，不做多因子拆解。多因子（費半／金融／匯率／信用）
// 對「先減哪一檔」沒有額外幫助，而單因子可以直接翻成一句話：大盤跌某個幅度時這檔預估跌多少。
// 那個幅度不自己訂，取台股單日跌幅的第 99 百分位（見 _rsCoreTableHtml 的 dropPct）。

// 1 年日線快取（記憶體，開頁一次）。指數（^TWII）不能走 _esBarsOf，它只會試 .TW／.TWO。
var _rsBars = {};
async function _rsBars1y(sym) {
  if (_rsBars[sym]) return _rsBars[sym];
  var bars = [];
  try {
    var j = await _esVia('https://query1.finance.yahoo.com/v8/finance/chart/' +
      encodeURIComponent(sym) + '?interval=1d&range=1y', 30000);
    var res = j.chart && j.chart.result && j.chart.result[0];
    var ts = (res && res.timestamp) || [], cl = (res && res.indicators.quote[0].close) || [];
    for (var k = 0; k < ts.length; k++) {
      if (cl[k] != null) bars.push([new Date(ts[k] * 1000 + 8 * 3600000).toISOString().slice(0, 10), cl[k]]);
    }
  } catch (e) { hush('risk-score', e); }
  if (bars.length) _rsBars[sym] = bars;
  return bars;
}

// 近一年高低點與位階：dd＝距高點回檔%（負值），pos＝在高低區間中的位置%（100＝在高點）
function _rsRange(bars) {
  if (!bars || bars.length < 20) return null;
  var v = bars.map(function (x) { return x[1]; });
  var hi = Math.max.apply(null, v), lo = Math.min.apply(null, v), last = v[v.length - 1];
  return { last: last, hi: hi, lo: lo, dd: hi > 0 ? (last - hi) / hi * 100 : null,
           pos: hi > lo ? (last - lo) / (hi - lo) * 100 : null };
}

// 單因子 beta：以最近 n 個共同交易日的日報酬對大盤迴歸（beta = cov/var）
function _rsBeta(bars, mkt, n) {
  if (!bars || !mkt || bars.length < 30 || mkt.length < 30) return null;
  var m = {};
  mkt.forEach(function (x) { m[x[0]] = x[1]; });
  var ds = [], px = [], mx = [];
  bars.forEach(function (x) { if (m[x[0]] != null) { ds.push(x[0]); px.push(x[1]); mx.push(m[x[0]]); } });
  var ra = [], rb = [];
  for (var i = 1; i < ds.length; i++) {
    if (px[i - 1] > 0 && mx[i - 1] > 0) { ra.push(px[i] / px[i - 1] - 1); rb.push(mx[i] / mx[i - 1] - 1); }
  }
  if (ra.length < 30) return null;
  ra = ra.slice(-(n || 120)); rb = rb.slice(-(n || 120));
  var k = ra.length, ma = 0, mb = 0;
  for (var t = 0; t < k; t++) { ma += ra[t]; mb += rb[t]; }
  ma /= k; mb /= k;
  var cov = 0, vb = 0;
  for (var t2 = 0; t2 < k; t2++) { cov += (ra[t2] - ma) * (rb[t2] - mb); vb += (rb[t2] - mb) * (rb[t2] - mb); }
  return vb > 0 ? { beta: cov / vb, n: k } : null;
}

// light: 0 綠 / 1 黃 / 2 紅（由系統風險燈傳入，決定「建議」欄的語氣）
async function _rsCoreTableHtml(light) {
  var held = (typeof _sharesMap !== 'undefined' && _sharesMap) || {};
  var codes = RS_CORE.filter(function (c) { return held[c] > 0; });
  var head = '<div class="sec-title">表一 · 核心持股（只在系統性風險時減倉）</div>';
  if (!codes.length) {
    return head + '<div class="rs-bond-verdict" style="border-color:var(--text3);color:var(--text3)">目前未持有核心標的（' + RS_CORE.join('／') + '）</div>';
  }
  var mkt = await _rsBars1y('^TWII');
  var barsArr = await Promise.all(codes.map(function (c) {
    return (typeof _esBarsOf === 'function') ? _esBarsOf(c).catch(function () { return []; }) : Promise.resolve([]);
  }));

  var rows = codes.map(function (code, i) {
    var bars = barsArr[i];
    var rg = _rsRange(bars), bt = _rsBeta(bars, mkt, 120);
    var r = (typeof _rows !== 'undefined') && _rows[code];
    return {
      code: code,
      name: (typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].name) || '',
      px: (r && r.close > 0) ? r.close : (rg ? rg.last : null),
      rg: rg, beta: bt ? bt.beta : null, bn: bt ? bt.n : 0
    };
  });
  // 減倉順序：beta 大者先減（同樣減一張，對總市值的保護效果較大）
  var ranked = rows.filter(function (x) { return x.beta != null; })
    .slice().sort(function (a, b) { return b.beta - a.beta; });
  ranked.forEach(function (x, i) { x.cut = i + 1; });

  var mrg = _rsRange(mkt);
  var num = function (v, dp) { return v == null ? '—' : v.toFixed(dp == null ? 2 : dp); };
  var sgn = function (v, dp) {
    if (v == null) return '<span class="dm-dim">—</span>';
    var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'flat');
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(dp == null ? 1 : dp) + '%</span>';
  };

  // 情境用的跌幅不自己訂。原本寫死 5%，那個 5 沒有來源。
  // 改成台股自己的單日跌幅第 99 百分位：近五年真的發生過的「最壞那 1% 的日子」，
  // 不是假設出來的數字。資料檔沒載到才退回 5。
  var twd = RS_THD && RS_THD.twDayDrop;
  var dropPct = (twd && twd.p99) || 5;
  var dropTitle = twd
    ? '大盤單日跌 ' + dropPct + '% 時，依敏感度推算的預估跌幅。'
      + dropPct + '% 是台股 ' + twd.from + '→' + twd.to + ' 共 ' + twd.days
      + ' 個交易日裡，' + twd.n + ' 個下跌日的第 99 百分位（第 95 百分位是 ' + twd.p95 + '%）'
    : '大盤單日跌 ' + dropPct + '% 時，依敏感度推算的預估跌幅（歷史檔未載入，用內建值）';
  // 回檔加碼的門檻跟上面六項同一組：黃燈那一條（第 70 百分位）
  var dipTh = RS_TH.dd[0];

  var h = head + '<div class="inv-table-wrap"><table class="inv-table rs-b-table"><thead><tr>' +
    '<th>代號</th>' +
    '<th class="num" title="最新成交價；盤後為收盤價">現價</th>' +
    '<th class="num" title="相對近一年最高收盤價的回檔幅度">距一年高</th>' +
    '<th class="num" title="現價在近一年高低區間中的位置；100% 代表就在最高點、0% 在最低點">一年位階</th>' +
    '<th class="num" title="近 120 個交易日的日報酬對台股大盤迴歸；1.0 代表跟大盤同步">大盤敏感度</th>' +
    '<th class="num" title="' + dropTitle + '">跌' + _rsN(dropPct) + '%預估</th>' +
    '<th>建議</th></tr></thead><tbody>';

  rows.forEach(function (x) {
    var adv, cls = '';
    if (light >= 2) {
      adv = x.cut ? '減倉順序 ' + x.cut : '評估減倉';
      cls = 'rs-b-swap';
    } else if (light === 1) {
      adv = '持有，暫停加碼';
    } else {
      adv = '持有' + (x.rg && x.rg.dd != null && x.rg.dd <= -dipTh ? '，已回檔可考慮加碼' : '');
    }
    h += '<tr><td>' + x.code + (x.name ? '<div class="rs-b-name">' + x.name + '</div>' : '') + '</td>' +
      '<td class="num">' + num(x.px) + '</td>' +
      '<td class="num">' + sgn(x.rg && x.rg.dd) + '</td>' +
      '<td class="num">' + (x.rg && x.rg.pos != null ? Math.round(x.rg.pos) + '%' : '—') + '</td>' +
      '<td class="num">' + (x.beta == null ? '—' : x.beta.toFixed(2)) + '</td>' +
      '<td class="num">' + (x.beta == null ? '—' : '<span class="down">−' + (x.beta * dropPct).toFixed(1) + '%</span>') + '</td>' +
      '<td>' + (cls ? '<span class="' + cls + '">' + adv + '</span>' : adv) + '</td></tr>';
  });
  h += '</tbody></table></div>';

  h += '<div class="detail-note"><dl>' +
    '<dt>大盤敏感度</dt><dd>近 120 個交易日日報酬對台股大盤的迴歸斜率。1.0＝與大盤同步，' +
    '0.6＝大盤跌 10% 時約跌 6%。要減倉時先減高的那檔。</dd>' +
    '<dt>回檔加碼提示</dt><dd>距近一年高點回檔 ' + _rsN(dipTh) + '% 以上才出現。' +
    (RS_THD && RS_THD.th && RS_THD.th.dd
      ? '這個 ' + _rsN(dipTh) + '% 跟上面「台股距一年高點」的黃燈是同一條線：大盤回檔幅度在近 ' +
        RS_THD.th.dd.n + ' 個交易日裡的第 ' + RS_THD.th.dd.loQ + ' 百分位。' +
        '意思是「比七成的日子回得更深」，不是「跌夠了」——它只說現在便宜於多數日子，' +
        '不說會不會再往下。' : '') + '</dd>' +
    '<dt>跌' + _rsN(dropPct) + '%預估不是預測</dt><dd>它回答的是「如果再來一個那種等級的壞日子，' +
    '這檔大概跟著跌多少」，用來排減倉順序，不是說它會發生。' +
    '敏感度是近 120 日的迴歸斜率，市場結構一變它就不準；' +
    '而且迴歸抓的是平均關係，真正的壞日子相關性會比平常高，估出來的跌幅通常偏小。</dd>' +
    (mrg ? '<dt>台股大盤</dt><dd>近一年高點 ' + Math.round(mrg.hi).toLocaleString('zh-TW') +
      '，目前 ' + Math.round(mrg.last).toLocaleString('zh-TW') + '（距高點 ' + num(mrg.dd, 1) + '%、位階 ' +
      (mrg.pos != null ? Math.round(mrg.pos) + '%' : '—') + '）。</dd>' : '') +
    '<dt>用途</dt><dd>核心部位只在系統性風險時減倉，燈號綠色時答案就是持有，轉紅時「減倉順序」才有意義。' +
    '資料來源 Yahoo 日線（近一年）。依你設定的規則自動計算，非投資建議。</dd>' +
    '</dl></div>';
  return h;
}

// ══════════ 表二：非投等債（每月基本收入）══════════
// 決策權重依使用者設定：殖利率 75%、流動性 25%。違約風險交給發行商經理人，此處不判定
// （分析端能取得的信用指標與經理人之間資訊量差太大，做出來的判定沒有決策價值）。
//
// 殖利率一律用「真實配息率」＝年化配息率 ×（股利＋利息占比），理由：
//   收益平準金＝把新申購者的本金撥出來當配息發，等於本金退回，還會稀釋淨值；
//   已實現資本利得＝賣債賺的價差，行情反轉就沒有。
// 兩者都不是債息收入，卻會讓帳面配息率看起來很高。占比取近 12 個月線性遞減加權（見 div-mix.js），
// 最新一期權重最高，避免單純平均把趨勢抹掉。
var RS_B_W = { yield: 0.75, liq: 0.25 };     // 綜合分權重（使用者設定，不自行更動）

// 原本有 RS_B_GAP = 15：最低分與最高分差距達 15 分才標「換股候選」，註解寫「避免四檔差不多時亂標」。
// 那個 15 沒有依據，而且流動性取不到時綜合分只剩真實配息率一個維度，
// min-max 之後最高必為 100、最低必為 0，差距恆等於 100，門檻永遠成立、形同虛設。
// 改成一律標在最低者，但把「比最高者低幾個百分點」寫進標籤裡：
// 「換股候選 −6.00pp」和「換股候選 −0.05pp」讀起來就是兩回事，不需要我替你定義多少算大。

// 流動性那 25% 只用日均成交金額，不再拆內部權重。
// 原本是「成交金額 70% + 折溢價貼近度 30%」，那個 70/30 是我自己訂的，沒有依據；
// 而且成交金額取不到時程式會讓折溢價頂替整個 25%，實測四檔折溢價全距只有 0.13pp、
// 小於各檔自己的日標準差 0.31~0.38%，等於拿雜訊排序（00988B 因此多 11 分、00989B 少 15 分）。
// 折溢價改列獨立欄位並附組內排名，不進分數。
//
// 成交金額只要有任一檔取不到，就對「全部」檔都不計入流動性，分數退回純真實配息率。
// 不能只對缺的那檔跳過：有的檔算了兩項、有的只算一項，分數之間就不可比了。

// 年化配息率：近 12 個月各期配發金額的平均 × 每年期數。
// 用「平均 × 期數」而非「12 個月加總」，新上市未滿一年的 ETF（如 00989B）才不會被低估。
// 金額取自 MOPS 公告（與占比同一來源），期數由配息頻率（div-meta.js）決定。
// 已公告但 MOPS 尚未申報的下一期金額也算進來（見 div-mix.js dmNext）。
// 不納入的話年化配息率會落後：00988B 9/11 公告砍到 0.1410（前期 0.1530，砍 7.8%），
// 9/15 才除息，中間四天表上還是舊值；00984D 的 10/05 那期投信 9/20 就公告，早了 15 天。
function _rsBondYield(code, px) {
  if (!px || typeof dmRecs !== 'function') return null;
  var a = dmRecs(code, 12).map(function (x) { return x.amt; }).filter(function (v) { return v > 0; });
  var nx = (typeof dmNext === 'function') ? dmNext(code) : null;
  if (nx) a.unshift(nx.amt);
  if (!a.length) return null;
  var step = (typeof _divFreqOverride === 'function' && _divFreqOverride(code)) || 1;
  var avg = a.reduce(function (x, y) { return x + y; }, 0) / a.length;
  return avg * (12 / step) / px * 100;
}

// 組內 min-max 正規化（0–1）。只有一檔或全部相同時回 1，避免除以零把分數打成 0。
function _rsNorm(vals, v) {
  var ok = vals.filter(function (x) { return x != null; });
  if (!ok.length || v == null) return null;
  var mn = Math.min.apply(null, ok), mx = Math.max.apply(null, ok);
  return mx > mn ? (v - mn) / (mx - mn) : 1;
}

async function _rsBondTableHtml() {
  var codes = _rsBondHoldings();
  var head = '<div class="sec-title">表二 · 非投等債（每月基本收入）</div>';
  if (!codes.length) {
    return head + '<div class="rs-bond-verdict" style="border-color:var(--text3);color:var(--text3)">目前未持有非投等債 ETF</div>';
  }
  var navs = await Promise.all(codes.map(_rsBondNav));
  var liqs = await Promise.all(codes.map(_rsBondLiq));

  var rows = codes.map(function (code, i) {
    var nav = navs[i], liq = liqs[i];
    var r = (typeof _rows !== 'undefined') && _rows[code];
    var px = (r && r.close > 0) ? r.close : (nav && nav.price > 0 ? nav.price : null);
    var mix = typeof dmMix === 'function' ? dmMix(code, 12) : null;
    var yld = _rsBondYield(code, px);
    var core = mix ? mix.core / 100 : null;
    var last = typeof dmLatest === 'function' ? dmLatest(code) : null;
    return {
      code: code,
      name: (typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].name) || '',
      px: px, yld: yld, mix: mix, last: last,
      real: (yld != null && core != null) ? yld * core : null,
      realLast: (yld != null && last) ? yld * last.core / 100 : null,
      trend: typeof dmTrend === 'function' ? dmTrend(code, dmPickE) : null,
      pend: typeof dmPending === 'function' ? dmPending(code) : null,
      next: typeof dmNext === 'function' ? dmNext(code) : null,
      prem: nav && nav.premium != null ? nav.premium : null,
      rank: typeof npPremRank === 'function' ? npPremRank(code) : null,
      liq: liq ? liq.med : null
    };
  });

  // 綜合分：真實配息率 75% + 流動性 25%（流動性＝日均成交金額，見上方說明）
  var vReal = rows.map(function (x) { return x.real; });
  var vLiq = rows.map(function (x) { return x.liq == null ? null : Math.log(x.liq); });   // 金額量級差距大，取對數
  var liqUsable = rows.length > 1 && rows.every(function (x) { return x.liq != null; });
  rows.forEach(function (x) {
    var ys = _rsNorm(vReal, x.real);
    var ls = liqUsable ? _rsNorm(vLiq, Math.log(x.liq)) : null;
    x.sYield = ys; x.sLiq = ls;
    // 流動性不可用時只用真實配息率，不拿別的指標頂替那 25%
    x.score = (ys == null) ? null
      : 100 * (ls == null ? ys : ys * RS_B_W.yield + ls * RS_B_W.liq);
  });
  // 折溢價不進分數，只給組內排名（絕對值小者排前，越貼近淨值越好）
  var pr = rows.filter(function (x) { return x.prem != null; })
    .sort(function (a, b) { return Math.abs(a.prem) - Math.abs(b.prem); });
  pr.forEach(function (x, i) { x.premRank = (i + 1) + '/' + pr.length; });
  // 換股候選＝綜合分最低者，標籤附上與最高者的真實配息率差距（百分點），不設門檻
  var scored = rows.filter(function (x) { return x.score != null && x.real != null; });
  var worst = null, worstGap = null;
  if (scored.length >= 2) {
    var mn = Math.min.apply(null, scored.map(function (x) { return x.score; }));
    worst = scored.filter(function (x) { return x.score === mn; })[0];
    worstGap = worst.real - Math.max.apply(null, scored.map(function (x) { return x.real; }));
  }

  var pct = function (v, dp) { return v == null ? '—' : v.toFixed(dp == null ? 2 : dp) + '%'; };
  var money = function (v) {
    return v == null ? '—' : (v >= 1e8 ? (v / 1e8).toFixed(2) + ' 億' : Math.round(v / 1e4).toLocaleString('zh-TW') + ' 萬');
  };

  var h = head + '<div class="inv-table-wrap"><table class="inv-table rs-b-table"><thead><tr>' +
    '<th>代號</th>' +
    '<th class="num" title="近 12 個月各期配發金額平均 × 每年期數 ÷ 現價；這是公告上看得到的帳面數字">年化配</th>' +
    '<th class="num" title="年化配息率 ×（股利＋利息占比）＝真正來自債息的部分。&#10;' +
    '上排為近 12 個月線性遞減加權：最新一期權重 n、次新 n−1，依序遞減到最舊 1，再除以總和。&#10;' +
    '下排為最新一期未平滑的值。兩者差距大＝這段期間基金的收益結構改變了，平均不具代表性">真實配<div class="rs-b-sub">加權／最新</div></th>' +
    '<th class="num" title="收益平準金占比，同上為近 12 個月線性遞減加權。&#10;它本身不是負項（來自新申購者已含的應計收益），要對照右邊的上限看">平準金</th>' +
    '<th title="近半年平均減前半年平均，單位為百分點，不做門檻判定。&#10;新上市的檔前半年沒有期數可比，改列逐期原始序列">趨勢</th>' +
    '<th class="num" title="近 20 個交易日成交金額中位數（不含當日）。這是流動性那 25% 的唯一來源；&#10;' +
    '需要券商連線，只要有任一檔取不到就對全部檔都不計入，分數退回純真實配息率">日均成交</th>' +
    '<th class="num" title="市價相對淨值，正為溢價、負為折價。&#10;' +
    '「水位」＝近一年百分位，0 最便宜、100 最貴。「貼近」＝組內排名，絕對值小者在前。&#10;' +
    '不進綜合分：2026-09-26 實測四檔全距僅 0.13pp，小於各檔自己的日標準差 0.31~0.38%，拿它排序等於在排雜訊">折溢價<div class="rs-b-sub">不計分</div></th>' +
    '<th class="num" title="平準金占比的機制上限 u/(1+u)，u＝單位數成長率（月均規模成長扣除月均淨值漲跌）。&#10;新申購價內含應計未分配收益，這部分才是平準金的來源，所以新單位占比就是上限">上限</th>' +
    '<th title="平準金占比 vs 機制上限。超出＝該期有一部分平準金不是新單位帶進來的，動到本金；&#10;未超出不等於證明健康，只是不能證明有問題">健康度</th>' +
    (liqUsable ? '<th class="num" title="真實配息率 75% + 流動性 25%，組內 min-max 相對評分">綜合分</th>' : '') +
    '<th>建議</th></tr></thead><tbody>';

  rows.forEach(function (x) {
    var tip = '';
    if (x.mix) {
      tip = dmRecs(x.code, 12).map(function (r) { return r.ex + ' ' + (r.pct.e || 0).toFixed(1) + '%'; }).join('&#10;');
    }
    h += '<tr><td>' + x.code + (x.name ? '<div class="rs-b-name">' + x.name + '</div>' : '') + '</td>' +
      '<td class="num">' + pct(x.yld) + '</td>' +
      '<td class="num"><b>' + pct(x.real) + '</b>' +
      (x.realLast == null ? '' : '<div class="rs-b-sub' + (x.real != null && Math.abs(x.realLast - x.real) >= 1 ? ' rs-b-gapbig' : '') + '" title="最新一期 ' + x.last.ex + '：本業占比 ' + x.last.core.toFixed(1) + '%' +
        (x.real == null ? '' : '&#10;與加權值相差 ' + (x.realLast - x.real >= 0 ? '+' : '') +
          (x.realLast - x.real).toFixed(2) + ' pp') + '">' + pct(x.realLast) + '</div>') + '</td>' +
      '<td class="num"' + (tip ? ' title="每期平準金占比：&#10;' + tip + '"' : '') + '>' +
      (x.mix ? pct(x.mix.e, 1) : '—') + '</td>' +
      '<td>' + (typeof dmTrendHtml === 'function'
        ? dmTrendHtml(x.trend, false, x.code, dmPickE) : '—') + '</td>' +
      '<td class="num">' + money(x.liq) + '</td>' +
      '<td class="num">' + (x.prem == null ? '—' : (x.prem > 0 ? '+' : '') + x.prem.toFixed(2) + '%' +
        (x.rank ? '<span class="np-h-n" title="近 ' + x.rank.n + ' 個交易日中的百分位">水位 ' +
          Math.round(x.rank.pct) + '</span>' : '') +
        ((typeof npLagTag === 'function') ? npLagTag(x.code) : '') +
        (x.premRank ? '<div class="rs-b-sub">貼近 ' + x.premRank + '</div>' : '')) + '</td>' +
      '<td class="num">' + (typeof npCeilHtml === 'function' ? npCeilHtml(x.code) : '—') + '</td>' +
      '<td>' + (typeof npHealthHtml === 'function' ? npHealthHtml(x.code) : '—') + '</td>' +
      (liqUsable ? '<td class="num"><b>' + (x.score == null ? '—' : Math.round(x.score)) + '</b></td>' : '') +
      '<td>' + (worst && worst.code === x.code
        ? '<span class="rs-b-swap" title="真實配息率（加權）最低者；數字為與最高者的差距">換股候選' +
          (worstGap == null ? '' : ' ' + worstGap.toFixed(2) + 'pp') + '</span>' : '') +
      (x.next ? '<span class="rs-b-next" title="投信已公告下一期金額，MOPS 尚未申報；金額已計入年化配息率。&#10;' +
        '除息 ' + x.next.ex + (x.next.pay ? '　發放 ' + x.next.pay : '') + '　來源 Yahoo 台股">下期 ' +
        x.next.amt.toFixed(3) + '</span>' : '') +
      (x.pend ? '<span class="rs-b-pend" title="除息日 ' + x.pend.ex + ' 的組成占比公告尚未發布（發行商通常在除息後約 10 天才發）">占比待公告</span>' : '') +
      '</td></tr>';
  });
  h += '</tbody></table></div>';

  var noLiq = rows.some(function (x) { return x.liq == null; });
  h += '<div class="detail-note"><dl>' +
    '<dt>真實配息率</dt><dd><code>帳面年化配息率 ×（股利＋利息占比）</code>' +
    '＝扣掉收益平準金與資本利得後的部分。</dd>' +
    '<dt>換股候選</dt><dd>真實配息率最低的那一檔；標籤數字＝與最高者的差（pp）。不設門檻判定多少算大。</dd>' +
    '<dt>上下兩個值</dt><dd>上＝近 12 個月線性遞減加權（最新權重 n、最舊 1，除以 n(n+1)/2）；下＝最新一期未平滑。' +
    '兩者差距就是「平均可不可信」。例：00984D 平準金 11.8→40→35.3→50.6→57.6，加權 45.9%、最新 57.6%。</dd>' +
    '<dt>折溢價水位</dt><dd><code>(市價 − 淨值) ÷ 淨值</code>，括號為近一年百分位。' +
    '淨值採美國前一夜收盤、市價是台股當日，所以美股大動的隔天四檔會一起高或一起低。' +
    '換股看<b>價差</b>（賣出腳 − 買進腳），共同部分相減抵消。不列入評分。</dd>' +
    '<dt>平準金上限</dt><dd><code>u ÷ (1+u)</code>，u＝計息區間兩端的單位數成長率，' +
    '<code>單位數 ＝ 規模 ÷ 淨值</code>，區間＝上次除息日 → 本次除息日。<br>' +
    '這是上界不是估計值（假設每個新單位都帶滿整期應計收益）：<b>超出＝確定動到本金；未超出不等於健康</b>。' +
    '徽章看最新一期，近 12 期其他期的超出次數標在旁邊。</dd>' +
    '<dt>為什麼用計息區間</dt><dd>00984D 9/1 除息、區間 7/31→9/1 幾乎整段在八月，用九月規模會含 9/1 之後的申購。' +
    '實測「區間中點不在除息月」：00984D 3/4、00989B 2/2、00988B 1/3、00981B 0/4。</dd>' +
    '<dt>上限的兩種算法</dt><dd>無標記＝實際受益權單位數（TWSE MIS 每日快照），兩端相除。<br>' +
    '標「推算」／「約」＝快照未涵蓋端點，退回月均規模 ÷ 月均淨值；' +
    '規模只有月平均，端點靠相鄰月中點內插（「約」＝落在首末月中點之外，取整月均值）。<br>' +
    '快照只能從排程建立當天起累積，一期上限需要前後兩次除息日都有快照，' +
    '月配約兩個月、季配約半年後才會全面改用實際單位數。</dd>' +
    '<dt>綜合分</dt><dd><code>真實配息率 75% ＋ 流動性 25%</code>，流動性＝日均成交金額。' +
    // 這組數字是 2026-09-26 當時量的，之後沒有重測。日期要寫出來：
    // 折溢價的分布會變，三個月前的全距不保證現在還是這麼窄。
    '折溢價不列入：<b>2026-09-26 實測</b>四檔全距 0.13pp，小於各自的日標準差 0.31~0.38%，' +
    '用它排序等於排雜訊。之後沒有重測，若四檔的折溢價開始分化，這個結論要重算。</dd>' +
    (noLiq ? '<dt class="up">綜合分欄目前隱藏</dt><dd>日均成交金額需要券商連線（Shioaji 日 K），現有檔取不到。' +
      '任一檔缺就全部不計入，否則分數不可比。只剩真實配息率時 min-max 後排序完全相同、' +
      '最高 100 最低 0 是邊界效應不是滿分零分，所以隱藏。連線恢復後自動出現。</dd>' : '') +
    '<dt>違約風險</dt><dd>不在此表判定。</dd>' +
    '<dt>資料來源</dt><dd>配息金額與組成占比＝公開資訊觀測站；下期已公告金額＝Yahoo 台股（比 MOPS 早，實測可早 15 天）；' +
    '淨值與折溢價＝MoneyDJ（落後約一個交易日，美國休市日淨值未重新定價者不計）；月均規模＝TPEx；成交金額＝Shioaji 日 K。' +
    (typeof npStale === 'function' && npStale() ? '<span class="np-lag">整份淨值檔已 '
      + npStale() + ' 天未更新</span>' : '') +
    '</dd>' +
    _rsLagNote() +
    '<dt>用途</dt><dd>只比較「同樣一筆錢放哪一檔划算」，不預測漲跌。依你設定的規則自動計算，非投資建議。</dd>' +
    '</dl></div>';
  return h;
}

// 整份檔案是今天的，個別標的仍可能停在幾天前。檔案日期看不出這件事，所以單獨列一條。
function _rsLagNote() {
  var h = '<dt>淨值基準日</dt><dd><b>'
    + ((typeof npBaseDay === 'function' && npBaseDay()) || '—')
    + '</b>　價格序列的最後一個交易日。來源通常落後一個交易日，趕上時就是當天，'
    + '所以折溢價是不是今天的，要看這個日期。</dd>';
  var ds = (typeof npGoneList === 'function') ? npGoneList('dead') : [];
  if (ds.length) {
    h += '<dt>已終止上市櫃</dt><dd>'
      + ds.map(function (x) { return x.code + (x.date ? '（最後淨值 ' + x.date + '）' : ''); }).join('、')
      + '，已查到正式終止公告。歷史紀錄保留，不列入現行比較。</dd>';
  }
  var us = (typeof npGoneList === 'function') ? npGoneList('unseen') : [];
  if (us.length) {
    h += '<dt>名冊無此代號</dt><dd>'
      + us.map(function (x) { return x.code + (x.date ? '（最後淨值 ' + x.date + '）' : ''); }).join('、')
      + ' 不在 ' + ((typeof npLiveDay === 'function' && npLiveDay()) || '—')
      + ' 的交易所收盤行情檔裡。可能是終止上市櫃，也可能是分割或反分割期間暫停交易，'
      + '要查公告才分得出來。</dd>';
  }
  var ls = (typeof npLagList === 'function') ? npLagList(2) : [];
  if (ls.length) {
    h += '<dt>價格停更</dt><dd>下列標的仍在掛牌，但停在基準日之前，它們的折溢價是用那天的市價與淨值算的：'
      + ls.map(function (x) { return x.code + ' ' + x.date + '（落後 ' + x.lag + ' 個交易日）'; }).join('、')
      + '。落後一個交易日的不列，那是來源的正常節奏。</dd>';
  }
  return h;
}

// ══════════ 表三：衛星配置（增加資產與月收入）══════════
// 衛星＝股票型持股扣掉核心三檔與個股。核心只在系統性風險時減倉（見表一），不參與汰弱留強；
// 個股的總經解釋力太低（實測 R² 0.06），用同一套指標排序沒有意義，故排除。
//
// 兩個維度對應使用者對衛星的期待「增加資產」與「提高每月平均收入」：
//   資產成長＝價格報酬（不含息）
//   月收入  ＝真實配息率（年化配息率 × 本業占比）
// 刻意用價格報酬而非總報酬：總報酬已內含配息，與右邊的配息欄重複計分會讓高配息標的被算兩次。
// 兩者相加約等於總報酬，分開看才知道報酬是靠價差還是靠配息來的。
var RS_CORE = ['00918', '00922', '00923'];            // 核心持股，不列入衛星汰弱
var RS_S_CATS = /^(市值型|高息型|主動市值|主動高息)$/;
var RS_S_W = { ret: 0.5, inc: 0.5 };                  // 綜合分權重：資產成長 50%、月收入 50%

function _rsSatHoldings() {
  var m = (typeof _sharesMap !== 'undefined' && _sharesMap) || {};
  return Object.keys(m).filter(function (c) {
    if (!(m[c] > 0) || RS_CORE.indexOf(c) >= 0) return false;
    return typeof catOf === 'function' && RS_S_CATS.test(catOf(c));
  }).sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true }); });
}

// 區間價格報酬%：Yahoo 1 年日線（沿用 ETF 評比的 _esBarsOf，同一份記憶體快取，不重複打 GAS）
function _rsMonthsAgo(months) {
  var d = new Date(Date.now() + 8 * 3600000);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}
// 從 from（含）之後第一根 K 棒算到最後一根
function _rsRetFrom(bars, from) {
  if (!bars || bars.length < 5) return null;
  var i0 = -1;
  for (var k = 0; k < bars.length; k++) { if (bars[k][0] >= from) { i0 = k; break; } }
  if (i0 < 0 || i0 >= bars.length - 1) return null;
  var a = bars[i0][1], b = bars[bars.length - 1][1];
  return a > 0 ? (b - a) / a * 100 : null;
}
// 近 N 個月報酬。上市未滿 N 個月時仍算得出數字，但那是「上市以來」不是「近 N 月」，
// 所以一併回傳 full（起點是否真的被資料涵蓋）與 days（實際涵蓋天數），由使用端標示。
function _rsSatRet(bars, months) {
  if (!bars || bars.length < 5) return null;
  var from = _rsMonthsAgo(months);
  var v = _rsRetFrom(bars, from);
  if (v == null) return null;
  var full = bars[0][0] <= from;
  var days = Math.round((new Date(bars[bars.length - 1][0]) - new Date(bars[0][0])) / 86400000);
  return { v: v, full: full, days: days };
}
// 成長項排名要用同一段期間。近 6 月對上市未滿半年的檔只會給出「上市以來」，
// 拿 106 天和 183 天比名次，比到的是上市多久而不是表現：實測本組六檔，
// 00988A 名次 1→6、00999A 2→1，第一名與最後一名對調。
// 取「所有成員都完整涵蓋的最長區間」＝ 六個月起點與最晚上市日取較晚者，由資料決定，不是自訂門檻。
function _rsCommonFrom(barsArr, months) {
  var from = _rsMonthsAgo(months);
  (barsArr || []).forEach(function (b) {
    if (b && b.length >= 5 && b[0][0] > from) from = b[0][0];
  });
  return from;
}

// 依欄位排名並換成 0–1 分數（第一名 1、最後一名 0；同分同名次）。
// key 寫回 x[out]（分數）與 x['rk' + 後綴]（名次），名次供表格顯示與「兩項都吊車尾」判定。
function _rsRank(rows, field, out, descIsBetter) {
  var tag = 'rk' + out.slice(1);
  var vals = rows.map(function (x) { return x[field]; }).filter(function (v) { return v != null; });
  if (!vals.length) { rows.forEach(function (x) { x[out] = null; x[tag] = null; }); return; }
  var sorted = vals.slice().sort(function (a, b) { return descIsBetter ? b - a : a - b; });
  var n = rows.length;
  rows.forEach(function (x) {
    if (x[field] == null) { x[out] = null; x[tag] = null; return; }
    var r = sorted.indexOf(x[field]) + 1;                 // 同值取較前名次
    x[tag] = r;
    x[out] = n > 1 ? (n - r) / (n - 1) : 1;
  });
}

// 年化配息率：與表二同式（近 12 個月各期金額平均 × 每年期數 ÷ 現價）
function _rsSatYield(code, px) { return _rsBondYield(code, px); }

// 持有報酬（含息）＝(資本損益 ＋ 持有期間已領配息) ÷ 原始成本，資料來自建倉明細。
// 含息是因為衛星部位有一半的目的是月收入，只看價差會低估。
// 這一欄「不進綜合分」：換股當下賣出拿到的是市價、成本基準隨即重設，成本是沉沒成本
// （換股掃描已驗算：市價推得 5,446 對得上，成本推得 6,462 高估 19%）。
// 同一檔 ETF 兩個人成本不同，不該得到不同的汰弱結論，所以只列出來供判斷。
function _rsHoldRet(code) {
  var lots = (typeof _lotsMap !== 'undefined' && _lotsMap[String(code)]) || [];
  var cost = 0, pnl = 0, div = 0, first = null;
  lots.forEach(function (l) {
    if (!(l.cost > 0)) return;                 // 成本補正仍為 0 的筆無法計算報酬率，整筆略過
    // 原始成本：券商記錄的成本已扣掉該筆累積配息，sub 為真表示被扣過，加回才是實際付出
    cost += l.cost + (l.sub ? (l.div || 0) : 0);
    pnl += (l.pnl || 0) - (l.sub ? (l.div || 0) : 0);   // 資本損益
    div += (l.div || 0);
    if (!first || l.date < first) first = l.date;
  });
  if (!(cost > 0)) return null;
  var days = first
    ? Math.round((Date.now() + 8 * 3600000 - new Date(first + 'T00:00:00+08:00').getTime()) / 86400000)
    : null;
  return { ret: (pnl + div) / cost * 100, cost: cost, pnl: pnl, div: div, days: days, first: first };
}

async function _rsSatTableHtml() {
  var codes = _rsSatHoldings();
  var head = '<div class="sec-title">表三 · 衛星配置（增加資產與月收入）</div>';
  if (!codes.length) {
    return head + '<div class="rs-bond-verdict" style="border-color:var(--text3);color:var(--text3)">目前未持有衛星部位</div>';
  }
  var barsArr = await Promise.all(codes.map(function (c) {
    return (typeof _esBarsOf === 'function') ? _esBarsOf(c).catch(function () { return []; }) : Promise.resolve([]);
  }));
  var navs = await Promise.all(codes.map(_rsBondNav));

  // 成長項排名的共同區間：六個月起點與最晚上市日取較晚者
  var _rsCmnFrom = _rsCommonFrom(barsArr, 6);
  var _rsCmnFull = _rsCmnFrom <= _rsMonthsAgo(6);      // 全部都滿六個月時，共同區間就等於近6月
  var _rsCmnDays = Math.round((Date.now() + 8 * 3600000 -
    new Date(_rsCmnFrom + 'T00:00:00+08:00').getTime()) / 86400000);

  var rows = codes.map(function (code, i) {
    var bars = barsArr[i], nav = navs[i];
    var r = (typeof _rows !== 'undefined') && _rows[code];
    // 現價三層後備：即時快照 → TWSE 淨值檔（盤前偶爾缺檔）→ 日線最後一筆收盤
    var px = (r && r.close > 0) ? r.close
      : (nav && nav.price > 0 ? nav.price : (bars && bars.length ? bars[bars.length - 1][1] : null));
    var mix = typeof dmMix === 'function' ? dmMix(code, 12) : null;
    var yld = _rsSatYield(code, px);
    var core = mix ? mix.core / 100 : null;
    return {
      code: code,
      name: (typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].name) || '',
      cat: typeof catOf === 'function' ? catOf(code) : '',
      r3: _rsSatRet(bars, 3), r6: _rsSatRet(bars, 6),
      rk: _rsRetFrom(bars, _rsCmnFrom),          // 成長項排名用（共同區間）
      hold: _rsHoldRet(code),
      yld: yld, mix: mix, n: mix ? mix.n : 0,
      real: (yld != null && core != null) ? yld * core : null,
      trend: typeof dmTrend === 'function' ? dmTrend(code, dmPickCore) : null,
      pend: typeof dmPending === 'function' ? dmPending(code) : null
    };
  });

  // 評分用排名而非 min-max 正規化：衛星只有兩三檔時，min-max 會讓兩個極端值決定整個尺度，
  // 兩項都排中間的標的反而拿到最低分（實測 00878 成長第一/收入最後 50 分、00999A 兩項都第二卻只有 36 分）。
  // 排名制不受極端值影響，名次相同就同分。
  _rsRank(rows, 'rk', 'kR', true);
  _rsRank(rows, 'real', 'kI', true);
  rows.forEach(function (x) {
    var a = x.kR, b = x.kI;
    x.score = (a == null && b == null) ? null
      : (a == null ? b : (b == null ? a : a * RS_S_W.ret + b * RS_S_W.inc)) * 100;
  });
  // 換股候選：兩項都吊車尾才標（單項墊底可能只是風格差異，不構成汰換理由）
  var n = rows.length, worst = null;
  if (n >= 3) {
    worst = rows.filter(function (x) { return x.rkR === n && x.rkI === n; })[0] || null;
  }

  var pct = function (v, dp) { return v == null ? '—' : v.toFixed(dp == null ? 2 : dp) + '%'; };
  var ret = function (v) {
    if (v == null) return '<span class="dm-dim">—</span>';
    var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'flat');
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  };

  var h = head + '<div class="inv-table-wrap"><table class="inv-table rs-b-table"><thead><tr>' +
    '<th>代號</th>' +
    '<th class="num" title="近 3 個月價格報酬（不含配息）。這是標的本身的走勢，與你的成本無關。上市未滿 3 個月者標出實際涵蓋天數">近3月<div class="rs-b-sub">市場</div></th>' +
    '<th class="num" title="近 6 個月價格報酬（不含配息）。上市未滿 6 個月者為「上市以來」，會標出實際涵蓋天數' +
      (_rsCmnFull ? '' : '。因為有檔未滿半年，成長排名改用共同區間 ' + _rsCmnFrom + ' 起（' + _rsCmnDays + ' 天），另列一行') + '">' +
      '近6月<div class="rs-b-sub">市場</div></th>' +
    '<th class="num" title="(資本損益 ＋ 持有期間已領配息) ÷ 原始成本，含息。這是你在這一檔上實際賺多少，不列入綜合分">持有報酬<div class="rs-b-sub">對成本</div></th>' +
    '<th class="num" title="近 12 個月各期配發金額平均 × 每年期數 ÷ 現價">年化配</th>' +
    '<th class="num" title="年化配息率 ×（股利＋利息占比）；扣掉平準金與資本利得後真正來自成分股配息的部分">真實配</th>' +
    '<th class="num" title="收益平準金占比（近 12 個月加權）">平準金</th>' +
    '<th class="num" title="資本利得占比（近 12 個月加權）。括號內為賣出選擇權權利金，屬掩護性買權策略收入，會持續產生；其餘為賣股價差，行情反轉就沒有">資本利得</th>' +
    '<th title="本業占比（股利＋利息）近半年 vs 前半年，差距超過 5 個百分點才標箭頭">本業趨勢</th>' +
    '<th class="num" title="資產成長 50% + 月收入 50%，依組內名次計分（第一名 100、最後一名 0）">綜合分</th>' +
    '<th>建議</th></tr></thead><tbody>';

  rows.forEach(function (x) {
    var capTxt = '—';
    if (x.mix) {
      capTxt = pct(x.mix.cap, 1);
      if (x.mix.cc >= 0.5) capTxt += '<div class="rs-b-name">權利金 ' + x.mix.cc.toFixed(1) + '%</div>';
    }
    h += '<tr><td>' + x.code + (x.name ? '<div class="rs-b-name">' + x.name +
      (x.cat ? '・' + x.cat : '') + '</div>' : '') + '</td>' +
      // 涵蓋不足時標出實際天數：不標的話「近6月」對上市 106 天的檔就是假的
      '<td class="num">' + ret(x.r3 && x.r3.v) +
        (x.r3 && !x.r3.full ? '<div class="rs-b-name">實際 ' + x.r3.days + ' 天</div>' : '') + '</td>' +
      '<td class="num">' + ret(x.r6 && x.r6.v) +
        (x.r6 && !x.r6.full ? '<div class="rs-b-name">實際 ' + x.r6.days + ' 天</div>' : '') +
        // 共同區間與近6月不同時另列一行：排名看的是這個數字，不能只顯示排不到的那個
        (!_rsCmnFull && x.rk != null
          ? '<div class="rs-b-name">共同 ' + (x.rk > 0 ? '+' : '') + x.rk.toFixed(1) + '%</div>' : '') +
        (x.rkR ? '<div class="rs-b-name">成長 ' + x.rkR + '/' + rows.length + '</div>' : '') + '</td>' +
      // 持有天數一定要一起看：49 天與 194 天的報酬不可直接比較
      '<td class="num"' + (x.hold ? ' title="成本 ' + Math.round(x.hold.cost).toLocaleString('zh-TW') +
          '　資本損益 ' + (x.hold.pnl >= 0 ? '+' : '') + Math.round(x.hold.pnl).toLocaleString('zh-TW') +
          '　已領配息 ' + Math.round(x.hold.div).toLocaleString('zh-TW') +
          '　最早買進 ' + x.hold.first + '"' : '') + '>' +
        (x.hold ? ret(x.hold.ret) + '<div class="rs-b-name">持有 ' + x.hold.days + ' 天</div>'
                : '<span class="dm-dim">—</span>') + '</td>' +
      '<td class="num"' + (x.n ? ' title="近 12 個月取到 ' + x.n + ' 期"' : '') + '>' + pct(x.yld) + '</td>' +
      '<td class="num"><b>' + pct(x.real) + '</b>' + (x.rkI ? '<div class="rs-b-name">收入 ' + x.rkI + '/' + rows.length + '</div>' : '') + '</td>' +
      '<td class="num">' + (x.mix ? pct(x.mix.e, 1) : '—') + '</td>' +
      '<td class="num">' + capTxt + '</td>' +
      '<td>' + (typeof dmTrendHtml === 'function'
        ? dmTrendHtml(x.trend, true, x.code, dmPickCore) : '—') + '</td>' +
      '<td class="num"><b>' + (x.score == null ? '—' : Math.round(x.score)) + '</b></td>' +
      '<td>' + (worst && worst.code === x.code ? '<span class="rs-b-swap">換股候選</span>' : '') +
      (x.pend ? '<span class="rs-b-pend" title="除息日 ' + x.pend.ex + ' 的組成占比公告尚未發布">下期待公告</span>' : '') +
      '</td></tr>';
  });
  h += '</tbody></table></div>';

  var thin = rows.filter(function (x) { return x.mix && x.n < 3; }).map(function (x) { return x.code; });
  h += '<div class="detail-note"><dl>' +
    '<dt>綜合分</dt><dd><code>成長 50% ＋ 月收入 50%</code>，各維度依組內<b>名次</b>計分' +
    '（第一名 100、最後一名 0，同名次同分），不受單一極端值影響。</dd>' +
    '<dt>換股候選</dt><dd><b>兩項都吊車尾</b>才標記；只有一項墊底可能只是風格差異。' +
    '換去哪一檔看「關注股票 → ETF 評比」前 20 名。</dd>' +
    '<dt class="up">排名不等於換股訊號</dt><dd>本表比的是<b>同一段共同區間內的相對表現</b>，' +
    '而那段區間常常只有數十個交易日（上市未滿半年的檔會把它縮得更短）。' +
    '這個長度分不出主動經理人的好壞，也分不出<b>風格輪動</b>。<br>' +
    '如果你是刻意做族群分散（大型／中小型／高息各配一些），某一檔排名低多半只代表' +
    '它押的族群現在逆風，不構成換股理由。<b>跨風格的標的不該互相比名次。</b></dd>' +
    '<dt>風格輪動的實測尺度</dt><dd>台股大型對中小型的輪動，週期長、幅度大' +
    '（以 0050 對中型100／富邦中小／富櫃50 衡量，月頻含息還原，2015-01～2026-09；' +
    '2014 為 Yahoo 還原價斷點已排除）：<br>' +
    '・<b>單年超額可達 ±40～50pp</b>：2021 富邦中小 +40.9pp、2023 +45.1pp；2024 −50.3pp、2025 −42.9pp。<br>' +
    '・<b>一輪可以很久</b>：滾動 12 個月超額的連續正負，中位 4 個月但最長 35 個月。' +
    '2021-05→2024-04 小型領先 35 個月（中型100 超額 +35.4pp）；' +
    '2024-05 起大型領先，到 2026-09 已 29 個月且未結束。<br>' +
    '・<b>但小型長期是落後的</b>：2015-01 起年化，0050 +21.25%、中型100 +18.27%、' +
    '富櫃50 +15.17%、富邦中小 +14.71%，落後 3～6.5pp／年。滾動 12 個月勝率' +
    '中型100 44%、富邦中小 54%、富櫃50 32%。<br>' +
    '意思是：小型贏的時候贏很多，但要抓對時點，長期抱著是付代價的。' +
    '一檔只活了三個月的中小型主動 ETF，整個生命週期都在同一個風格環境裡，' +
    '用那三個月判它等於在 2023 年底用當時的資料判定 0050 不行。</dd>' +
    '<dt>哪些判斷不受輪動影響</dt><dd>排名與近期報酬會隨風格環境翻盤，但這兩項任何時候都成立：<br>' +
    '・<b>內扣費用</b>：合約寫死，每年確定發生。同族群之間差 0.5pp 就是每 100 萬每年 5,000 元。<br>' +
    '・<b>部位集中度</b>：把最大的部位放在波動最大的族群，是配置問題，與誰近期領先無關。<br>' +
    '要判斷一檔的風格屬性，用它的<b>持股結構</b>（台積電權重、前10大占比、與其他持股的重疊率），' +
    '那是當下事實；不要用近期報酬回推。</dd>' +
    '<dt>報酬用價格報酬</dt><dd><code>價格報酬 ＋ 配息率 ≈ 總報酬</code>。用總報酬會與右邊配息欄重複計分，' +
    '高配息標的被算兩次。</dd>' +
    '<dt>近3月／近6月是「市場」</dt><dd>標的本身的走勢，與你的成本無關，兩個人持有同一檔就該得到同一個數字。' +
    '評分用它，不用成本：換股當下賣出拿到的是市價、成本基準隨即重設，成本是沉沒成本。' +
    '（驗算：322 張 00981B 換 00989B，市價推得 5,446 對得上、成本推得 6,462 高估 19%。）<br>' +
    '上市未滿該區間的檔算出來的是「上市以來」，會標出<b>實際涵蓋天數</b>。</dd>' +
    '<dt>成長排名用共同區間</dt><dd>' +
    (_rsCmnFull
      ? '本組每一檔都滿六個月，排名就用近6月。'
      : '本組有檔上市未滿半年，排名改用 <b>' + _rsCmnFrom + ' 起（' + _rsCmnDays + ' 天）</b>' +
        '＝六個月起點與最晚上市日取較晚者，由資料決定，不是自訂門檻。' +
        '各檔的共同區間報酬另列一行「共同」。') +
    '<br>不這樣做的話會拿 106 天的報酬跟 183 天的報酬比名次，比到的是上市多久而不是表現：' +
    '實測本組第一名與最後一名會對調。</dd>' +
    '<dt>持有報酬是「對成本」</dt><dd><code>(資本損益 ＋ 持有期間已領配息) ÷ 原始成本</code>，含息。' +
    '回答「我在這一檔上實際賺多少」，<b>不列入綜合分</b>，否則會變成賺的捨不得賣、賠的不想認賠。' +
    '<b>務必同時看持有天數</b>：49 天與 194 天的報酬不可直接比較。' +
    '資料取自建倉明細（原始成本、資本損益、已領配息逐筆加總）。</dd>' +
    '<dt>資本利得</dt><dd>基金賣股價差發的配息，行情轉弱會縮水。括號內權利金＝掩護性買權收入' +
    '（主動式 ETF 才有），比賣股價差可重複。</dd>' +
    (thin.length ? '<dt class="up">' + thin.join('／') + ' 紀錄不足</dt><dd>近 12 個月只有 1–2 期配息（上市未滿一年），' +
      '年化與占比代表性有限。</dd>' : '') +
    '<dt>不列入此表</dt><dd>核心持股（' + RS_CORE.join('／') + '）只在系統性風險時減倉，不參與汰弱；個股也不列入。</dd>' +
    '<dt>資料來源</dt><dd>價格＝Yahoo 日線；配息金額與組成占比＝公開資訊觀測站（資料日見頁面上方）。' +
    '依你設定的規則自動計算，非投資建議。</dd>' +
    '</dl></div>';
  return h;
}

// ── 頂欄台指期即時徽章（僅「加減碼報告」頁；夜盤時即時、收盤後為最後/結算值） ──
var _txfTimer = null;
async function renderTxfBadge() {
  var el = document.getElementById('topbar-txf');
  if (!el) return;
  var n = await _rsNight();
  if (!n || n.value == null) { el.innerHTML = ''; return; }
  var cls = n.chg > 0 ? 'up' : (n.chg < 0 ? 'down' : 'flat'); // 台股慣例：漲紅跌綠
  var arrow = n.chg > 0 ? '▲' : (n.chg < 0 ? '▼' : '');
  el.innerHTML = '<span class="txf-lb">台指期</span>' +
    '<span class="txf-v ' + cls + '">' + Math.round(n.value).toLocaleString('zh-TW') +
    ' ' + arrow + Math.abs(n.chg == null ? 0 : n.chg).toFixed(2) + '%</span>';
}
function startTxfBadge() {
  renderTxfBadge();
  if (_txfTimer) clearInterval(_txfTimer);
  _txfTimer = setInterval(renderTxfBadge, 15000); // 夜盤即時；收盤後值不變、成本極低（直連 Shioaji 無 GAS 配額）
}
function stopTxfBadge() {
  if (_txfTimer) { clearInterval(_txfTimer); _txfTimer = null; }
  var el = document.getElementById('topbar-txf');
  if (el) el.innerHTML = '';
}
