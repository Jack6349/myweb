// 股利總管 Web — 總現值走勢（頂欄抽屜）
//
// 上方：總現值(含借出) 折線（左軸、元）＋ 資本報酬率 折線（右軸、%）
// 下方：資本損益 長條（紅正綠負）
//
// 歷史怎麼來：券商沒有「每日總現值」這種 API，但買賣台帳查得到，逐日重算即可。
//   現有批次：_lotsMap（持股庫存載入時已抓）→ 建倉日、股數、成本
//   賣掉的：  /api/v1/portfolio/profit_loss（區間內每筆賣出：日期、代號、id）
//             → /api/v1/portfolio/profit_loss_detail（該筆賣出對應的買進批次：買進日、成本）
//   少了第二段就只剩「現在還持有」的批次，過去的總現值會缺一塊（倖存者偏差）。
//   實測近 90 天有 5 檔賣出紀錄，其中 2 檔現在已不在持股。
//
// 成本口徑對齊：position_detail 與 profit_loss_detail 的成本都是「已扣掉累積配息」的淨額
//   （profit_loss_detail 實測 00900：10 張 × 13.02 ＋ 手續費 51 − 配息 35,210 ＝ 95,041；
//    position_detail 實測 00923 2026-03-23 淨額 25.201／加回 28.251，當日成交 28.04～28.40）。
//   兩邊一律還原成「原始成本 ＝ 淨額 ＋ 累積配息」，成本線才是當初實際付出的錢。
//   這張圖畫的是資本損益與資本報酬率（純價差）。配息沒有逐日資料，不在圖上。
//
// 收盤價：kbars 固定 1 分 K，前端聚合成日 K（與 chart.js 日線同一套做法）。
//   成交清淡的日子沒有分 K（實測同區間 00918 有 89 個交易日、2380 只有 82），缺的日子用前一日收盤補。
//
// 快取：過去某一天的數字不會再變 → 整條序列算一次存 localStorage，當天重開直接用。

var PV_SHOW = 90;              // 抓與存的交易日數（序列長度）
var PV_WINS = [90, 30];        // 可選的顯示窗格（交易日），皆由同一份序列取尾段
var PV_BACK_DAYS = 150;        // 往前抓幾個日曆天（要蓋過 90 個交易日）
var PV_LS = 'pv_hist_v5';   // v5：建倉批次補回了被截掉的零股，舊快取的整條現值偏低
var PV_WIN_LS = 'pv_win';   // 記住選的窗格：每次開抽屜都退回 90 天會一直要重按

var _pvOpen = false, _pvData = null, _pvLoading = false, _pvErr = '';
var _pvWin = (function () {
  try {
    var v = parseInt(localStorage.getItem(PV_WIN_LS) || '', 10);
    if (PV_WINS.indexOf(v) >= 0) return v;
  } catch (e) {}
  return PV_SHOW;
})();

// 兩個頁籤共用同一份序列，短窗格只取尾段：不重抓、不改快取版號、不多一個 API 請求。
// 切窗格因此是純繪圖動作，切回去也不會有載入等待。
function _pvView(data) {
  if (!data || !data.days || _pvWin >= data.days.length) return data;
  var o = {}, k;
  for (k in data) if (Object.prototype.hasOwnProperty.call(data, k)) o[k] = data[k];
  o.days = data.days.slice(data.days.length - _pvWin);
  return o;
}
function pvWin(w) {
  if (PV_WINS.indexOf(w) < 0 || w === _pvWin) return;
  _pvWin = w;
  try { localStorage.setItem(PV_WIN_LS, String(w)); } catch (e) {}
  pvRender();
}

function _pvYmd(d) {
  return new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10);   // 台灣日期
}
async function _pvPost(path, body) {
  var r = await fetch(API + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  if (!r.ok) throw new Error(path + ' HTTP ' + r.status);
  return r.json();
}

// ── 買賣台帳：現有批次 ＋ 區間內賣掉的批次 ──
async function _pvLedger(begin, end) {
  var lots = [], warn = [];
  Object.keys(_lotsMap || {}).forEach(function (code) {
    (_lotsMap[code] || []).forEach(function (l) {
      // 原始成本：券商記錄的成本已扣掉該筆累積配息，sub 為真表示被扣過，加回才與賣出批次同口徑
      lots.push({ code: String(code), buy: l.date, shares: l.shares,
                  cost: l.cost + (l.sub ? (l.div || 0) : 0), sell: null });
    });
  });
  var pl = [];
  try {
    pl = await _pvPost('/api/v1/portfolio/profit_loss', { begin_date: begin, end_date: end }) || [];
  } catch (e) { warn.push('已實現損益查詢失敗：' + e.message); return { lots: lots, warn: warn }; }

  for (var i = 0; i < pl.length; i++) {
    var rec = pl[i];
    if (rec.id == null) continue;
    try {
      var det = await _pvPost('/api/v1/portfolio/profit_loss_detail', { detail_id: rec.id }) || [];
      // detail_id 是「上一次查詢結果」的索引，對不上就不要硬算
      if (det.length && det[0].code && String(det[0].code) !== String(rec.code)) {
        warn.push(rec.code + ' ' + rec.date + ' 明細對應不上，略過'); continue;
      }
      det.forEach(function (x) {
        var cost = (x.cost || 0) + (x.ex_dividend_amt || 0);        // 還原成未扣配息的買進成本
        var sh = x.price ? Math.round((cost - (x.fee || 0)) / x.price) : (x.quantity || 0) * 1000;
        if (sh > 0) lots.push({ code: String(rec.code), buy: x.date, shares: sh, cost: cost, sell: rec.date });
      });
    } catch (e) { warn.push(rec.code + ' ' + rec.date + ' 明細讀取失敗'); }
  }
  return { lots: lots, warn: warn };
}

// ── 日收盤：1 分 K 聚合 ──
async function _pvCloses(code, begin, end) {
  var j = await _pvPost('/api/v1/data/kbars', {
    contract: { security_type: 'STK', exchange: ((_contracts || {})[code] || {}).exchange || 'TSE', code: code },
    start: begin, end: end
  });
  var out = {};
  if (!j || !j.datetime) return out;
  for (var i = 0; i < j.datetime.length; i++) out[j.datetime[i].slice(0, 10)] = j.Close[i];   // 當日最後一筆即收盤
  return out;
}

// 併發上限，避免一次開十幾個 1 分 K 請求
async function _pvPool(items, n, fn) {
  var idx = 0;
  async function worker() { while (idx < items.length) { var k = idx++; await fn(items[k], k); } }
  var ws = []; for (var i = 0; i < Math.min(n, items.length); i++) ws.push(worker());
  await Promise.all(ws);
}

async function pvBuild() {
  var today = new Date();
  var end = _pvYmd(today), begin = _pvYmd(new Date(today.getTime() - PV_BACK_DAYS * 86400000));

  // 除息金額要用配息組成的除息日，先等它載完（_dmReady 由 div-mix.js 建立）
  if (typeof _dmReady !== 'undefined') { try { await _dmReady; } catch (e) { hush('pvhist', e); } }
  var led = await _pvLedger(begin, end);
  var lots = led.lots;
  if (!lots.length) throw new Error('沒有建倉批次可用');

  var codes = [];
  lots.forEach(function (l) { if (codes.indexOf(l.code) < 0) codes.push(l.code); });

  var px = {}, bad = [];
  await _pvPool(codes, 4, async function (code) {
    try { px[code] = await _pvCloses(code, begin, end); }
    catch (e) { px[code] = {}; bad.push(code); }
  });

  // 交易日曆：所有標的有報價的日子取聯集
  var dayset = {};
  codes.forEach(function (c) { Object.keys(px[c] || {}).forEach(function (d) { dayset[d] = 1; }); });
  var days = Object.keys(dayset).sort();
  if (days.length > PV_SHOW) days = days.slice(days.length - PV_SHOW);
  if (!days.length) throw new Error('抓不到任何收盤價');

  // 每檔補齊：當天沒成交就沿用前一日收盤
  var fill = {};
  codes.forEach(function (c) {
    var m = px[c] || {}, prev = null, all = Object.keys(m).sort(), ai = 0, row = {};
    // 先把視窗之前的最後一筆帶進來，否則視窗第一天沒成交就會是空的
    while (ai < all.length && all[ai] < days[0]) { prev = m[all[ai]]; ai++; }
    days.forEach(function (d) { if (m[d] != null) prev = m[d]; row[d] = prev; });
    fill[c] = row;
  });

  // 除息日索引：date → [{code, amt}]（每股金額，乘當日持股才是對總現值的影響）
  var mix = (typeof _dmMap !== 'undefined' && _dmMap) || {};
  var exByDay = {};
  Object.keys(mix).forEach(function (c) {
    (mix[c] || []).forEach(function (e) {
      if (!e.ex || e.amt == null) return;
      (exByDay[e.ex] = exByDay[e.ex] || []).push({ code: c, amt: e.amt });
    });
  });

  // 逐日分解：當日變動 ＝ 市場效應 ＋ 買進 － 賣出 － 除息。
  // 買賣一律以當日收盤計價，與總現值同一套，三項才加得回變動；
  // 代價是當天買進後到收盤的漲跌被歸進市場效應。
  var out = days.map(function (d) {
    var val = 0, cost = 0, noPx = 0, buy = 0, sell = 0, exAmt = 0, shBy = {};
    lots.forEach(function (l) {
      var px = fill[l.code][d];
      if (l.buy === d) buy += (px || 0) * l.shares;
      if (l.sell === d) sell += (px || 0) * l.shares;
      if (l.buy > d) return;
      if (l.sell && l.sell <= d) return;            // 賣出當天收盤已不持有
      cost += l.cost;
      shBy[l.code] = (shBy[l.code] || 0) + l.shares;
      if (px == null) { noPx++; return; }
      val += px * l.shares;
    });
    (exByDay[d] || []).forEach(function (e) {
      if (shBy[e.code]) exAmt += e.amt * shBy[e.code];
    });
    return { d: d, v: Math.round(val), c: Math.round(cost), n: noPx,
             b: Math.round(buy), s: Math.round(sell), x: Math.round(exAmt) };
  });

  return { built: end, days: out, codes: codes.length, warn: led.warn.concat(bad.length ? ['無日 K：' + bad.join('、')] : []) };
}

function _pvCacheRead() {
  try { return JSON.parse(localStorage.getItem(PV_LS) || 'null'); } catch (e) { return null; }
}
function _pvCacheWrite(d) {
  try { localStorage.setItem(PV_LS, JSON.stringify(d)); } catch (e) {}
}

async function pvEnsure(force) {
  if (_pvLoading) return _pvData;
  var today = _pvYmd(new Date());
  if (!force) {
    if (_pvData && _pvData.built === today) return _pvData;
    var cc = _pvCacheRead();
    if (cc && cc.built === today && cc.days && cc.days.length) { _pvData = cc; return _pvData; }
  }
  _pvLoading = true; _pvErr = '';
  try {
    _pvData = await pvBuild();
    _pvCacheWrite(_pvData);
  } catch (e) {
    _pvErr = e.message || String(e);
  } finally { _pvLoading = false; }
  return _pvData;
}

// ── 繪圖 ──
// 幾何常數：畫圖與十字線對位共用同一組。
// 原本兩邊各寫一份寫死的數字，右邊距從 184 改成 172 時只改到畫圖那一邊，
// 十字線就整條偏掉，而且越靠右偏越多（最後一天差約 12 單位，肉眼看得出來）。
// 這種錯不會噴錯誤，只會讓線停在旁邊一格，所以常數只准定義在這裡。
var PV_W = 1180, PV_PAD_L = 74;
var PV_SPC_PAD_R = 172;     // 管制圖右側：相對刻度欄 ＋ 端點註解欄
var PV_TREND_PAD_R = 58;    // 走勢圖右側：只有報酬率的軸標
function _pvStep(padR, n) { return (PV_W - PV_PAD_L - padR) / n; }

function _pvWan(v) {
  var w = v / 10000;
  return (Math.abs(w) >= 1000 ? Math.round(w).toLocaleString('zh-TW') : w.toFixed(0)) + '萬';
}

// ── 含息報酬率的配息序列 ──
// 券商的配息欄位是「自買進以來的累計」，沒有日期可拆，所以沒辦法直接知道
// 視窗第一天的累計配息是多少。這裡用倒推：
//   視窗起點基數 ＝ 迄今已領配息總額 － 視窗內逐日除息金額的總和
//   第 k 天累計配息 ＝ 起點基數 ＋ 第 0..k 天的除息金額
// 終點因此必然等於「迄今已領配息」，曲線尾端與頂欄的損益率對得起來。
// 代價寫在圖下說明：除息金額是「每股配息 × 當日持股」的推算，高估的部分
// （二代健保補充保費、匯費）會全部被擠進起點基數，起點偏低、斜率偏陡。
// 視窗內賣掉的批次同樣往這個方向偏：它的除息算在視窗內，卻不在「已領配息」裡。
function _pvDivCum(rows) {
  if (typeof _positions === 'undefined' || !_positions || !_positions.length) return null;
  if (typeof invDivSum !== 'function') return null;
  var total = null;
  _positions.forEach(function (p) {
    var d = invDivSum(String(p.code));
    if (d != null) total = (total || 0) + d;
  });
  if (total == null) return null;
  var win = 0;
  rows.forEach(function (r) { win += (r.x || 0); });
  var base = total - win, acc = base;
  return rows.map(function (r) { acc += (r.x || 0); return Math.round(acc); });
}

function pvSvg(data) {
  var rows = (data && data.days) || [];
  if (rows.length < 2) return '<div class="modal-loading">資料不足</div>';
  var tax = (typeof _taxMode !== 'undefined' && _taxMode) ? 0.997735 : 1;
  var dcum = _pvDivCum(rows);
  var pts = rows.map(function (r, k) {
    var v = Math.round(r.v * tax), p = r.c ? v - r.c : null;
    // 含息報酬率：配息是已入袋的現金，不隨賣出稅費打折，所以稅費只套在現值上
    var dv = dcum ? dcum[k] : null;
    return { d: r.d, v: v, c: r.c, p: p, dv: dv,
             rate: (p != null && r.c) ? p / r.c * 100 : null,
             wrate: (p != null && r.c && dv != null) ? (p + dv) / r.c * 100 : null };
  });

  var W = PV_W, H = 380, PAD_L = PV_PAD_L, PAD_R = PV_TREND_PAD_R, PAD_T = 14, BAR_H = 86, GAP = 26, FOOT = 16;
  var PH = H - PAD_T - GAP - BAR_H - FOOT;
  var n = pts.length, step = (W - PAD_L - PAD_R) / n;
  var x = function (k) { return PAD_L + step * (k + 0.5); };

  // 左軸要同時容得下總現值與原始成本。實測 90 天：現值 1,540–1,813 萬、成本 1,111–1,371 萬，
  // 軸高因此從 317 萬變成 815 萬，現值的 273 萬波動由 205px 壓到 80px。
  // 壓縮是把兩條線放在同一把尺上的必然代價 —— 分開兩把尺就看不出「現在的錢比投入的錢多多少」。
  var vlo = Infinity, vhi = -Infinity, rlo = Infinity, rhi = -Infinity, plo = Infinity, phi = -Infinity;
  pts.forEach(function (o) {
    if (o.v < vlo) vlo = o.v; if (o.v > vhi) vhi = o.v;
    if (o.c) { if (o.c < vlo) vlo = o.c; if (o.c > vhi) vhi = o.c; }
    if (o.rate != null) { if (o.rate < rlo) rlo = o.rate; if (o.rate > rhi) rhi = o.rate; }
    if (o.wrate != null) { if (o.wrate < rlo) rlo = o.wrate; if (o.wrate > rhi) rhi = o.wrate; }
    if (o.p != null) { if (o.p < plo) plo = o.p; if (o.p > phi) phi = o.p; }
  });
  if (plo === Infinity) { plo = 0; phi = 1; }
  if (rlo === Infinity) { rlo = 0; rhi = 1; }
  var vp = (vhi - vlo) * 0.08 || 1; vlo -= vp; vhi += vp;
  var rp = (rhi - rlo) * 0.08 || 0.5; rlo -= rp; rhi += rp;

  var yv = function (v) { return PAD_T + (vhi - v) * PH / (vhi - vlo); };
  var yr = function (r) { return PAD_T + (rhi - r) * PH / (rhi - rlo); };
  // 長條的底：有正有負就用 0；整段同號時 0 基準會讓每根都頂到天花板、看不出變化，
  // 改錨在區間外側並把基準值標在軸上（不是 0 就寫出實際金額，免得被讀成「從 0 起算」）
  var pbase = (plo < 0 && phi > 0) ? 0 : (phi <= 0 ? phi + (phi - plo) * 0.12 : plo - (phi - plo) * 0.12);
  var ptop = (plo < 0 && phi > 0) ? Math.max(Math.abs(plo), Math.abs(phi)) : phi + (phi - plo) * 0.12;
  var pspan = Math.abs(ptop - pbase) || 1;
  var bTop = PAD_T + PH + GAP, bBot = bTop + BAR_H;
  var b0 = (plo < 0 && phi > 0) ? bTop + BAR_H / 2 : bBot;
  var yb = function (p) { return b0 - (p - pbase) / pspan * ((plo < 0 && phi > 0) ? BAR_H / 2 : BAR_H); };

  var s = '<svg class="chart-svg pv-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
  for (var g = 0; g <= 4; g++) {
    var vv = vhi - (vhi - vlo) * g / 4, rv = rhi - (rhi - rlo) * g / 4, yy = PAD_T + PH * g / 4;
    s += '<line class="ck-grid" x1="' + PAD_L + '" y1="' + yy.toFixed(1) + '" x2="' + (W - PAD_R) + '" y2="' + yy.toFixed(1) + '"/>' +
      '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (yy + 3.5).toFixed(1) + '" text-anchor="end">' + _pvWan(vv) + '</text>' +
      '<text class="ck-axis pv-ax-r" x="' + (W - PAD_R + 6) + '" y="' + (yy + 3.5).toFixed(1) + '" text-anchor="start">' + rv.toFixed(1) + '%</text>';
  }
  // 月分隔線與月份標籤
  var prevMo = '';
  pts.forEach(function (o, k) {
    var mo = o.d.slice(0, 7);
    if (mo !== prevMo) {
      if (k > 0) s += '<line class="ck-sep" x1="' + (x(k) - step / 2).toFixed(1) + '" y1="' + PAD_T + '" x2="' + (x(k) - step / 2).toFixed(1) + '" y2="' + (PAD_T + PH + GAP + BAR_H) + '"/>';
      s += '<text class="ck-axis" x="' + x(k).toFixed(1) + '" y="' + (H - 3) + '" text-anchor="middle">' + o.d.slice(5).replace('-', '/') + '</text>';
      prevMo = mo;
    }
  });
  // 損益長條（紅正綠負）
  var bw = Math.max(1, step * 0.6);
  pts.forEach(function (o, k) {
    if (o.p == null) return;
    var y1 = yb(o.p), h = Math.max(0.8, Math.abs(b0 - y1));
    s += '<rect class="pv-bar ' + (o.p >= 0 ? 'up' : 'dn') + '" x="' + (x(k) - bw / 2).toFixed(1) + '" y="' + Math.min(b0, y1).toFixed(1) +
      '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>';
  });
  s += '<line class="ck-grid" x1="' + PAD_L + '" y1="' + b0.toFixed(1) + '" x2="' + (W - PAD_R) + '" y2="' + b0.toFixed(1) + '"/>' +
    '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (b0 - 3).toFixed(1) + '" text-anchor="end">損益 ' + _pvWan(pbase) + '</text>' +
    '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (bTop + 9) + '" text-anchor="end">' + _pvWan(ptop) + '</text>';
  // 折線
  var lv = [], lr = [], lw = [];
  pts.forEach(function (o, k) {
    lv.push(x(k).toFixed(1) + ',' + yv(o.v).toFixed(1));
    if (o.rate != null) lr.push(x(k).toFixed(1) + ',' + yr(o.rate).toFixed(1));
    if (o.wrate != null) lw.push(x(k).toFixed(1) + ',' + yr(o.wrate).toFixed(1));
  });
  // 原始成本是階梯不是曲線：實測 90 天裡 54 天完全沒動，只在有買賣的 35 天跳。
  // 用一般折線會在兩個交易日之間拉出斜坡，看起來像成本每天慢慢爬，那是假的。
  // 垂直段落在成本真正改變的那一天。
  var lc = [];
  pts.forEach(function (o, k) {
    if (!o.c) return;
    if (k > 0 && pts[k - 1].c && pts[k - 1].c !== o.c) lc.push(x(k).toFixed(1) + ',' + yv(pts[k - 1].c).toFixed(1));
    lc.push(x(k).toFixed(1) + ',' + yv(o.c).toFixed(1));
  });
  if (lc.length > 1) s += '<polyline class="pv-line cost" points="' + lc.join(' ') + '"/>';
  s += '<polyline class="pv-line val" points="' + lv.join(' ') + '"/>';
  if (lr.length > 1) s += '<polyline class="pv-line rate" points="' + lr.join(' ') + '"/>';
  if (lw.length > 1) s += '<polyline class="pv-line wrate" points="' + lw.join(' ') + '"/>';
  s += '<rect id="pv-hit" x="' + PAD_L + '" y="' + PAD_T + '" width="' + (W - PAD_L - PAD_R) + '" height="' + (PH + GAP + BAR_H) + '" fill="transparent"/>' +
    '<line id="pv-cross" class="ck-cross" x1="0" y1="' + PAD_T + '" x2="0" y2="' + (PAD_T + PH + GAP + BAR_H) + '" style="display:none"/></svg>';

  var a = pts[0], z = pts[n - 1], dv = z.v - a.v;
  var cls = dv >= 0 ? 'up' : 'down';
  var head = '<div class="chart-info"><span id="pv-tip">' +
    n + ' 日　總現值 <b>' + a.v.toLocaleString('zh-TW') + '</b> → <b>' + z.v.toLocaleString('zh-TW') + '</b>　' +
    '<span class="' + cls + '">' + (dv >= 0 ? '+' : '') + dv.toLocaleString('zh-TW') + '</span>' +
    '</span></div>';
  // 圖例移到圖下面：它是對照表不是結論，擺在標題列會跟上面那排數字搶同一條閱讀動線。
  // 依左右軸分組，因為兩條百分比線讀的是右邊那一排刻度，跟上面兩條不是同一個單位。
  // 線型就是軸別：實線讀左軸的元，非實線讀右軸的百分比。
  // 起因是含息報酬率跟總現值的亮度幾乎一樣（淺藍對金），交疊時分不出誰是誰；
  // 既然要改線型，兩條百分比線一起改才成規則，否則「非實線」只代表其中一條。
  // 兩條之間再用虛線（資本）與點線（含息）分開，它們同色系只差一階深淺。
  var leg = '<div class="pv-legend">'
    + '<span class="pv-lgx">左軸 元</span>'
    + '<span class="pv-lg val">總現值</span><span class="pv-lg cost">原始成本</span>'
    + '<span class="pv-lgx">右軸 %</span>'
    + '<span class="pv-lg rate">資本報酬率</span>'
    + (lw.length > 1 ? '<span class="pv-lg wrate">含息報酬率</span>' : '')
    + '<span class="pv-lgx">下方長條</span>'
    + '<span class="pv-lg bar">資本損益</span></div>';
  return head + s + leg;
}

function pvBindHover(data) {
  var svg = document.querySelector('#pv .pv-svg');
  var hit = document.getElementById('pv-hit'), cross = document.getElementById('pv-cross'), tip = document.getElementById('pv-tip');
  if (!svg || !hit || !cross || !tip) return;
  var tax = (typeof _taxMode !== 'undefined' && _taxMode) ? 0.997735 : 1;
  var rows = data.days, n = rows.length;
  var dcum = _pvDivCum(rows);
  var PAD_L = PV_PAD_L, step = _pvStep(PV_TREND_PAD_R, n), base = tip.innerHTML;
  hit.addEventListener('mousemove', function (ev) {
    var vx = (typeof _chartVX === 'function') ? _chartVX(svg, ev.clientX) : null;
    if (vx == null) return;
    var k = Math.floor((vx - PAD_L) / step);
    if (k < 0) k = 0; if (k > n - 1) k = n - 1;
    var xx = PAD_L + step * (k + 0.5);
    cross.setAttribute('x1', xx); cross.setAttribute('x2', xx); cross.style.display = '';
    var r = rows[k], v = Math.round(r.v * tax), p = r.c ? v - r.c : null;
    var rate = (p != null && r.c) ? p / r.c * 100 : null;
    var dv = dcum ? dcum[k] : null;
    var wr = (p != null && r.c && dv != null) ? (p + dv) / r.c * 100 : null;
    var c2 = p == null ? '' : (p >= 0 ? 'up' : 'down');
    tip.innerHTML = r.d.slice(5).replace('-', '/') +
      '　總現值 <b>' + v.toLocaleString('zh-TW') + '</b>' +
      '　原始成本 <b>' + (r.c ? r.c.toLocaleString('zh-TW') : '—') + '</b>' +
      '　資本損益 <b class="' + c2 + '">' + (p == null ? '—' : (p >= 0 ? '+' : '') + p.toLocaleString('zh-TW')) + '</b>' +
      '　資本報酬率 <b class="' + c2 + '">' + (rate == null ? '—' : (rate > 0 ? '+' : '') + rate.toFixed(2) + '%') + '</b>' +
      (wr == null ? '' : '　含息報酬率 <b class="' + (wr >= 0 ? 'up' : 'down') + '">' +
        (wr > 0 ? '+' : '') + wr.toFixed(2) + '%</b>' +
        '<span class="pv-tip-sub">（累計配息 ' + dv.toLocaleString('zh-TW') + '）</span>');
  });
  hit.addEventListener('mouseleave', function () { cross.style.display = 'none'; tip.innerHTML = base; });
}

// ── 頁籤二：管制圖 ──
// 用途是看資產波動，不是品管意義的製程管制：目標上下限是你自己設的資產水位
// （設定 → 退休現金流），不是從資料算出來的 ±3σ。
//
// 配色與走勢頁籤刻意不同（這一頁屬管制圖性質，顏色只在這張圖內有意義）：
//   折線：紅＝連續上升達標、綠＝連續下降達標、黃＝未達標準（紅漲綠跌，跟全站同一套）。
//   燈號是另一套安燈語意：綠＝上升正常、紅＝下降警示、黃當空位，正好與折線相反。
// 「連續 N 日」以「每日較前一日」計：N=5 就是連續 5 個交易日同方向（5 段、6 個點）。
// 實測 90 個交易日內總現值沒有任何一天與前一日完全相同，所以持平不必特別處理。

// 逐段方向：回傳每一段（第 i 段＝第 i 點到第 i+1 點）的狀態 'up'|'dn'|'na'
function _pvRuns(vals, n) {
  var m = vals.length, dirs = [], i;
  for (i = 1; i < m; i++) dirs.push(vals[i] > vals[i - 1] ? 1 : (vals[i] < vals[i - 1] ? -1 : 0));
  var state = dirs.map(function () { return 'na'; });
  var st = 0;
  for (i = 0; i <= dirs.length; i++) {
    if (i < dirs.length && dirs[i] !== 0 && dirs[i] === dirs[st]) continue;
    var len = i - st;
    if (len >= n && dirs[st] !== 0) {
      for (var k = st; k < i; k++) state[k] = dirs[st] > 0 ? 'up' : 'dn';
    }
    st = i;
  }
  return state;
}

// 目前（從最後一點往回算）的連續方向與長度，供燈號用
function _pvCurRun(vals) {
  var cur = 0, dir = 0;
  for (var i = vals.length - 1; i > 0; i--) {
    var sgn = vals[i] > vals[i - 1] ? 1 : (vals[i] < vals[i - 1] ? -1 : 0);
    if (sgn === 0) break;
    if (dir === 0) { dir = sgn; cur = 1; } else if (sgn === dir) cur++; else break;
  }
  return { dir: dir, len: cur };
}

function _pvLampsHtml(vals, n) {
  var r = _pvCurRun(vals), cls = r.dir > 0 ? 'up' : (r.dir < 0 ? 'dn' : 'na');
  var lit = Math.min(r.len, n), h = '';
  for (var i = 0; i < n; i++) h += '<span class="pv-lamp ' + (i < lit ? cls : 'na') + '"></span>';
  var txt = r.dir === 0 ? '無連續' : (r.dir > 0 ? '連續上升 ' : '連續下降 ') + r.len + ' 日';
  return '<span class="pv-lamps" title="設定 ' + n + ' 日；目前 ' + txt + '">' + h +
    '<span class="pv-lamptx ' + cls + '">' + txt + (r.len >= n ? '（達標）' : '') + '</span></span>';
}

// 整數刻度：從 10／20／25／50／100／200／250／500 萬裡挑一個，讓格線落在 3～6 條。
// 不寫死 100 萬，資料範圍變了會自己換（現在幅度 297 萬會選 100 萬；縮到 100 萬會選 25 萬）。
// 軸底與軸頂都對齊該刻度的整數倍，右軸的相對刻度才會是整數。
// 刻度優先用固定的 50 萬：這張圖看的是自己的資產水位，格線間距固定才有
// 「這一格等於多少錢」的肌肉記憶，間距會自己換反而每次都要重讀一次軸。
// 只有當 50 萬會畫出超過 PV_GRID_MAX 條格線時才退回自動挑階（整張圖糊掉比
// 間距不固定更糟）。
//
// 自動挑階那一段的刻度梯要往下留到 1 萬，收不到時也不能跳回最大的那一階：
// 原本梯最小只有 10 萬，幅度不足 30 萬就沒有任何一階落在 3～6 格，
// 於是落到「取最後一階」的 2000 萬，軸會變成 0～2000 萬、整條線貼著頂緣壓成一條。
// 收不到就改取最接近 4 格的那一階，寧可格數少，不要整張圖失真。
var PV_GRID_UNIT = 50;    // 單位：萬
var PV_GRID_MAX = 16;     // 固定間距最多畫幾條格線，超過就讓它自動挑
function _pvNiceAxis(lo, hi) {
  var steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];   // 單位：萬
  var st = steps[steps.length - 1], best = 1e9;
  var fixed = Math.ceil(hi / 10000 / PV_GRID_UNIT) - Math.floor(lo / 10000 / PV_GRID_UNIT);
  if (fixed >= 1 && fixed <= PV_GRID_MAX) {
    var u0 = PV_GRID_UNIT * 10000;
    var b0 = Math.floor(lo / u0) * u0, t0 = Math.ceil(hi / u0) * u0;
    if (t0 === b0) t0 = b0 + u0;
    return { lo: b0, hi: t0, u: u0, n: Math.round((t0 - b0) / u0) };
  }
  for (var i = 0; i < steps.length; i++) {
    var k = Math.ceil(hi / 10000 / steps[i]) - Math.floor(lo / 10000 / steps[i]);
    if (k >= 3 && k <= 6) { st = steps[i]; break; }
    var gap = Math.abs(k - 4);
    if (gap < best) { best = gap; st = steps[i]; }
  }
  var u = st * 10000;
  var base = Math.floor(lo / u) * u, top = Math.ceil(hi / u) * u;
  if (top === base) top = base + u;
  return { lo: base, hi: top, u: u, n: Math.round((top - base) / u) };
}

function pvSpcSvg(data) {
  var rows = (data && data.days) || [];
  if (rows.length < 2) return '<div class="modal-loading">資料不足</div>';
  var tax = (typeof _taxMode !== 'undefined' && _taxMode) ? 0.997735 : 1;
  var pts = rows.map(function (r) { return { d: r.d, v: Math.round(r.v * tax) }; });
  var vals = pts.map(function (o) { return o.v; });
  var cfg = (typeof rtSpc === 'function') ? rtSpc()
    : { n: 5, up: 18000000, lo: 17000000, mid: 17500000, avg: true };
  var mean = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;

  // 右邊距：兩欄對調之後，寬的那一欄（註解）換到最外面，量完實際佔用再收回來。
  // 實測最寬的一行是「30 日平均 1,683萬」佔 89 單位，刻度欄 36 單位，
  // 172 讓最右緣落在 1,159，距畫布邊緣還有 21 的餘裕（夠吃下九位數的總現值）。
  // 原本是 184，所以這次對調反而讓繪圖區變寬。
  var W = PV_W, H = 450, PAD_L = PV_PAD_L, PAD_R = PV_SPC_PAD_R, PAD_T = 14, FOOT = 18;
  // 右側 gutter 分兩欄：內欄放相對刻度（貼著軸，才讀得出哪一條格線是多少），
  // 外欄放端點註解（目前／窗格平均／市場效應均線）。
  // 刻度是數字，右對齊才對得齊位數；註解是文字，左對齊才會切齊成一落。
  // 兩欄不可以排在同一個 x：那樣「距 1,500萬」會疊到「400萬」。
  var GUT_SC = W - PAD_R + 52;    // 相對刻度的右緣
  var GUT_IN = GUT_SC + 10;       // 端點註解的左緣
  var BAR_H = 92, GAP = 26;                      // 下段：逐日分解的堆疊直條
  var PH = H - PAD_T - FOOT - GAP - BAR_H;
  var n = pts.length, step = (W - PAD_L - PAD_R) / n;
  var x = function (k) { return PAD_L + step * (k + 0.5); };

  // 逐日分解與均線要先算出來，軸的範圍才納得進均線，零線也才能釘在格線上。
  // 當日變動 ＝ 市場效應 ＋ 買賣淨額 － 除息。
  var comp = [];
  for (var j = 1; j < n; j++) {
    var dvj = vals[j] - vals[j - 1];
    var bq = Math.round((rows[j].b || 0) * tax), sq = Math.round((rows[j].s || 0) * tax);
    var xq = Math.round((rows[j].x || 0) * tax);
    var tradej = bq - sq;
    comp.push({ i: j, dv: dvj, mkt: dvj - tradej + xq, trade: tradej, ex: -xq, b: bq, s: sq });
  }
  var mvals = [];
  for (var q = cfg.n - 1; q < comp.length; q++) {
    var acc = 0;
    for (var w = 0; w < cfg.n; w++) acc += comp[q - w].mkt;
    mvals.push({ i: comp[q].i, v: acc / cfg.n });
  }
  var maLo = 0, maHi = 0;
  mvals.forEach(function (o) { if (o.v < maLo) maLo = o.v; if (o.v > maHi) maHi = o.v; });

  // 短窗格：目標上下限不強制撐開縱軸。它們是固定的資產水位，天數變少不會跟著縮，
  // 硬納進去會把 30 天那段窄值域撐成跟 90 天一樣高，曲線就放不大。
  // 代價是界線可能落在圖外，所以圖外的界線改在圖頭標出來，連「離目前多遠」一起寫。
  // 「區間內幾天」那個統計不受影響：它直接比 cfg，與縱軸怎麼取無關。
  var limFree = (n < PV_SHOW);
  var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  (limFree ? [] : [cfg.up, cfg.lo, cfg.mid]).concat(cfg.avg ? [mean] : []).forEach(function (v) {
    if (v == null) return;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  });
  // 零線 ＝ 只看總現值與界線時算出來的軸底（目前 1,500 萬）。均線以它為 0，
  // 用與左右軸相同的刻度，右軸因此同時是「總現值比零線高多少」與「均線的值」，
  // 不需要第三條軸。實測零線放 1,600 萬時均線與總現值最近只差 2,793 元會重疊，
  // 放 1,500 萬則最近 766,925，淨空夠。
  var ax0 = _pvNiceAxis(lo, hi);
  var zeroV = ax0.lo;
  var ax = _pvNiceAxis(Math.min(lo, zeroV + maLo), Math.max(hi, zeroV + maHi));
  zeroV = Math.round(zeroV / ax.u) * ax.u;               // 換刻度時重新貼齊格線
  // 軸底至少比零線低一格，均線才有向下的空間；不夠就再往下延
  while (ax.lo > zeroV - ax.u || ax.lo > zeroV + maLo) { ax.lo -= ax.u; ax.n++; }
  lo = ax.lo; hi = ax.hi;
  var y = function (v) { return PAD_T + (hi - v) * PH / (hi - lo); };

  var s = '<svg class="chart-svg pv-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
  // 左軸＝絕對金額，右軸＝距軸底多少（相對刻度，兩邊都是整數且對齊同一條格線）
  for (var g = 0; g <= ax.n; g++) {
    var gv = hi - ax.u * g, gy = PAD_T + PH * g / ax.n;
    s += '<line class="ck-grid" x1="' + PAD_L + '" y1="' + gy.toFixed(1) + '" x2="' + (W - PAD_R) + '" y2="' + gy.toFixed(1) + '"/>' +
      '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (gy + 3.5).toFixed(1) + '" text-anchor="end">' + _pvWan(gv) + '</text>' +
      '<text class="ck-axis pv-ax-rel" x="' + GUT_SC + '" y="' + (gy + 3.5).toFixed(1) + '" text-anchor="end">' +
        (gv === zeroV ? '0萬' : (gv > zeroV ? '+' : '-') + _pvWan(Math.abs(gv - zeroV))) + '</text>';
  }
  var prevMo = '';
  pts.forEach(function (o, k) {
    var mo = o.d.slice(0, 7);
    if (mo !== prevMo) {
      if (k > 0) s += '<line class="ck-sep" x1="' + (x(k) - step / 2).toFixed(1) + '" y1="' + PAD_T +
        '" x2="' + (x(k) - step / 2).toFixed(1) + '" y2="' + (PAD_T + PH + GAP + BAR_H) + '"/>';
      s += '<text class="ck-axis" x="' + x(k).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">' +
        o.d.slice(5).replace('-', '/') + '</text>';
      prevMo = mo;
    }
  });

  // 目標區間鋪極淡底色：不新增顏色，「在不在區間內」不用對照線就看得出來。
  // 畫在格線之後、界線與折線之前，免得蓋住線。
  // 區間與縱軸沒有交集時整段不畫：夾住的寫法會把軸頂軸底當邊界，
  // 等於把整張圖塗成區間底色（界線不撐軸之後才會遇到這個情形）。
  var bOver = (cfg.up != null && cfg.lo != null && cfg.up >= lo && cfg.lo <= hi);
  var bTop = y(Math.min(cfg.up, hi)), bBot = y(Math.max(cfg.lo, lo));
  if (bOver && bBot > bTop) {
    s += '<rect class="pv-band" x="' + PAD_L + '" y="' + bTop.toFixed(1) + '" width="' + (W - PAD_L - PAD_R) +
      '" height="' + (bBot - bTop).toFixed(1) + '"/>';
  }

  // 界線與標註分兩側：
  //   左側（目標上限、中線、目標下限）貼著 Y 軸刻度，重疊時往右退一格。
  //   右側留白放「90 日平均」與線尾的「目前總現值」。右側沒有往右退的空間，
  //   所以改成把下面那個往下挪，挪到彼此至少差 13px（實測兩者只差約 12 萬，會疊住）。
  var lastV = vals[n - 1], lastY = y(lastV);
  var leftLims = [[cfg.up, 'up', '目標上限'], [cfg.mid, 'mid', '中線'], [cfg.lo, 'lo', '目標下限']]
    .filter(function (a) { return a[0] != null && a[0] >= lo && a[0] <= hi; })
    .map(function (a) { return { v: a[0], cls: a[1], lb: a[2], y: y(a[0]) }; })
    .sort(function (a, b) { return a.y - b.y; });
  var prevY = -99, slot = 0;
  leftLims.forEach(function (o) {
    if (o.y - prevY < 13) slot++; else slot = 0;
    prevY = o.y;
    s += '<line class="pv-lim ' + o.cls + '" x1="' + PAD_L + '" y1="' + o.y.toFixed(1) +
      '" x2="' + (W - PAD_R) + '" y2="' + o.y.toFixed(1) + '"/>' +
      '<text class="pv-limtx ' + o.cls + '" x="' + (PAD_L + 6 + slot * 118) + '" y="' + (o.y - 4).toFixed(1) +
      '" text-anchor="start">' + o.lb + ' ' + _pvWan(o.v) + '</text>';
  });

  // 市場效應 N 日均：與上方折線同一個窗格、同一套刻度，零線釘在右軸的 0（zeroV）。
  // 畫在總現值折線之前，交疊時讓總現值蓋在上面。
  if (mvals.length > 1) {
    s += '<line class="pv-mzero" x1="' + PAD_L + '" y1="' + y(zeroV).toFixed(1) +
      '" x2="' + (W - PAD_R) + '" y2="' + y(zeroV).toFixed(1) + '"/>' +
      _pvMmaPath(mvals, x, y, zeroV) +
      '<text class="ck-axis pv-ax-mma" x="' + GUT_IN + '" y="' + (y(zeroV) + 3.5).toFixed(1) +
      '" text-anchor="start">市場效應 ' + cfg.n + ' 日均</text>';
  }

  // 折線逐段著色：達標的連續段紅（上升）／綠（下降），其餘黃
  var state = _pvRuns(vals, cfg.n);
  for (var i = 1; i < n; i++) {
    s += '<line class="pv-seg ' + state[i - 1] + '" x1="' + x(i - 1).toFixed(1) + '" y1="' + y(vals[i - 1]).toFixed(1) +
      '" x2="' + x(i).toFixed(1) + '" y2="' + y(vals[i]).toFixed(1) + '"/>';
  }

  // 右側：窗格平均線（畫線）＋線尾的目前總現值（畫點）
  var right = [];
  if (cfg.avg && mean >= lo && mean <= hi) {
    s += '<line class="pv-lim avg" x1="' + PAD_L + '" y1="' + y(mean).toFixed(1) +
      '" x2="' + (W - PAD_R) + '" y2="' + y(mean).toFixed(1) + '"/>';
    right.push({ y: y(mean), cls: 'avg', lb: n + ' 日平均 ' + _pvWan(mean) });
  }
  s += '<circle class="pv-dot ' + (state[n - 2] || 'na') + '" cx="' + x(n - 1).toFixed(1) +
    '" cy="' + lastY.toFixed(1) + '" r="3.5"/>';
  right.push({ y: lastY, cls: 'now ' + (state[n - 2] || 'na'),
    lb: '目前 ' + lastV.toLocaleString('zh-TW') });
  right.sort(function (a, b) { return a.y - b.y; });
  var usedY = -99;
  right.forEach(function (o) {
    var ty = Math.max(o.y + 4, usedY + 13);
    usedY = ty;
    s += '<text class="pv-limtx ' + o.cls + '" x="' + GUT_IN + '" y="' + ty.toFixed(1) +
      '" text-anchor="start">' + o.lb + '</text>';
  });

  // ── 逐日分解（堆疊直條）──
  // 當日變動 ＝ 市場效應 ＋ 買賣淨額 － 除息。三段相加等於上方折線的日變動。
  // 顏色：市場正紅負綠（跟全站同一套）、買賣白（中性，正號是資金搬進來不是賺）、除息黃（不是市場造成的）。
  var bTopY = PAD_T + PH + GAP, bBotY = bTopY + BAR_H;
  var span = 1;
  comp.forEach(function (o) {
    var pos = (o.mkt > 0 ? o.mkt : 0) + (o.trade > 0 ? o.trade : 0);
    var neg = (o.mkt < 0 ? -o.mkt : 0) + (o.trade < 0 ? -o.trade : 0) + (-o.ex);
    if (pos > span) span = pos;
    if (neg > span) span = neg;
  });
  var bZero = bTopY + BAR_H / 2;
  var bh = function (v) { return Math.abs(v) / span * (BAR_H / 2); };
  var bw2 = Math.max(1, step * 0.6);
  comp.forEach(function (o) {
    var cx = x(o.i) - bw2 / 2, up = bZero, dn = bZero;
    var put = function (v, cls) {
      if (!v) return;
      var h = bh(v);
      if (h < 0.5) h = 0.5;
      if (v > 0) { up -= h; s += '<rect class="pv-bseg ' + cls + '" x="' + cx.toFixed(1) + '" y="' + up.toFixed(1) + '" width="' + bw2.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; }
      else { s += '<rect class="pv-bseg ' + cls + '" x="' + cx.toFixed(1) + '" y="' + dn.toFixed(1) + '" width="' + bw2.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; dn += h; }
    };
    put(o.mkt, o.mkt >= 0 ? 'mkt-up' : 'mkt-dn');
    put(o.trade, 'trade');
    put(o.ex, 'ex');
  });
  s += '<line class="ck-grid" x1="' + PAD_L + '" y1="' + bZero.toFixed(1) + '" x2="' + (W - PAD_R) + '" y2="' + bZero.toFixed(1) + '"/>' +
    '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (bZero + 3.5).toFixed(1) + '" text-anchor="end">0</text>' +
    '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (bTopY + 9) + '" text-anchor="end">' + _pvWan(span) + '</text>' +
    '<text class="ck-axis" x="' + (PAD_L - 6) + '" y="' + (bBotY) + '" text-anchor="end">-' + _pvWan(span) + '</text>';

  s += '<rect id="pvs-hit" x="' + PAD_L + '" y="' + PAD_T + '" width="' + (W - PAD_L - PAD_R) + '" height="' + PH + '" fill="transparent"/>' +
    '<line id="pvs-cross" class="ck-cross" x1="0" y1="' + PAD_T + '" x2="0" y2="' + (PAD_T + PH) + '" style="display:none"/></svg>';

  var inBand = vals.filter(function (v) { return v >= cfg.lo && v <= cfg.up; }).length;
  // 落在縱軸之外的界線：圖上看不到，但「離目前多遠」還是要給，否則短窗格就失去這個讀法
  var offTx = [[cfg.up, '目標上限'], [cfg.mid, '中線'], [cfg.lo, '目標下限']]
    .filter(function (a) { return a[0] != null && (a[0] > hi || a[0] < lo); })
    .map(function (a) {
      return a[1] + ' ' + _pvWan(a[0]) + ' 在圖外（目前' +
        (a[0] > lastV ? '差 ' : '高出 ') + _pvWan(Math.abs(a[0] - lastV)) + '）';
    });
  var head = '<div class="chart-info"><span id="pvs-tip">' +
    n + ' 日　' + _pvLampsHtml(vals, cfg.n) +
    '　區間內 <b>' + inBand + '</b>/' + n + ' 日（' + (inBand / n * 100).toFixed(0) + '%）' +
    (offTx.length ? '　<span class="pv-off">' + offTx.join('、') + '</span>' : '') +
    '　<span class="pv-lg2 duo"><span class="pv-sw up">▌</span><span class="pv-sw dn">▌</span>市場</span>' +
    '<span class="pv-lg2 trade">買賣</span><span class="pv-lg2 ex">除息</span>' +
    '<span class="pv-lg2 duo"><span class="pv-sw up">━</span><span class="pv-sw dn">━</span>市場效應 ' + cfg.n + ' 日均</span>' +
    '</span></div>';
  return head + s;
}

// 均線跟著零線切色：零線之上紅、之下綠，跨零的那一段在交點精確切開。
// 整條一色會讓「現在是正是負」讀不出來，與下方直條的讀法也對不起來。
function _pvMmaPath(mvals, x, y, zeroV) {
  var up = '', dn = '', yz = y(zeroV);
  var seg = function (x1, y1, x2, y2, red) {
    var d = 'M' + x1.toFixed(1) + ' ' + y1.toFixed(1) + 'L' + x2.toFixed(1) + ' ' + y2.toFixed(1);
    if (red) up += d; else dn += d;
  };
  for (var i = 0; i < mvals.length - 1; i++) {
    var a = mvals[i], b = mvals[i + 1];
    var ax = x(a.i), ay = y(zeroV + a.v), bx = x(b.i), by = y(zeroV + b.v);
    if ((a.v >= 0) === (b.v >= 0)) { seg(ax, ay, bx, by, a.v >= 0); continue; }
    var cx = ax + (bx - ax) * (0 - a.v) / (b.v - a.v);
    seg(ax, ay, cx, yz, a.v >= 0);
    seg(cx, yz, bx, by, b.v >= 0);
  }
  return (dn ? '<path class="pv-mma dn" d="' + dn + '"/>' : '') +
         (up ? '<path class="pv-mma up" d="' + up + '"/>' : '');
}

// 第 k 天往前 n 天的市場效應平均（含當天）。資料不足回「—」。
// 與繪圖那一段同一套定義：市場 ＝ 當日變動 － 買賣淨額 ＋ 除息。
function _pvMktMa(rows, k, n, tax) {
  if (k < n) return null;
  var acc = 0;
  for (var i = 0; i < n; i++) {
    var j = k - i;
    var dv = Math.round(rows[j].v * tax) - Math.round(rows[j - 1].v * tax);
    acc += dv - (Math.round((rows[j].b || 0) * tax) - Math.round((rows[j].s || 0) * tax)) +
      Math.round((rows[j].x || 0) * tax);
  }
  return Math.round(acc / n);
}

function pvBindSpcHover(data) {
  var svg = document.querySelector('#pv .pv-svg');
  var hit = document.getElementById('pvs-hit'), cross = document.getElementById('pvs-cross'), tip = document.getElementById('pvs-tip');
  if (!svg || !hit || !cross || !tip) return;
  var tax = (typeof _taxMode !== 'undefined' && _taxMode) ? 0.997735 : 1;
  var rows = data.days, n = rows.length;
  var PAD_L = PV_PAD_L, step = _pvStep(PV_SPC_PAD_R, n), base = tip.innerHTML;
  var cfg = (typeof rtSpc === 'function') ? rtSpc() : { lo: 17000000, up: 18000000, n: 5 };
  hit.addEventListener('mousemove', function (ev) {
    var vx = (typeof _chartVX === 'function') ? _chartVX(svg, ev.clientX) : null;
    if (vx == null) return;
    var k = Math.floor((vx - PAD_L) / step);
    if (k < 0) k = 0;
    if (k > n - 1) k = n - 1;
    var xx = PAD_L + step * (k + 0.5);
    cross.setAttribute('x1', xx); cross.setAttribute('x2', xx); cross.style.display = '';
    var v = Math.round(rows[k].v * tax);
    var prev = k > 0 ? Math.round(rows[k - 1].v * tax) : null;
    var dv = prev == null ? null : v - prev;
    var pos = v > cfg.up ? '高於上限' : (v < cfg.lo ? '低於下限' : '區間內');
    // 分解：當日變動 ＝ 市場 ＋ 買賣淨額 － 除息
    var ex = Math.round((rows[k].x || 0) * tax);
    var trade = Math.round((rows[k].b || 0) * tax) - Math.round((rows[k].s || 0) * tax);
    var mkt = dv == null ? null : dv - trade + ex;
    var sgn = function (x) { return x === 0 ? '0' : (x > 0 ? '+' : '') + x.toLocaleString('zh-TW'); };
    // 三段一律用與圖例相同的〔圖標 類別 數據〕，沒有事件的那天顯示 0，
    // 版面才不會因為當天有沒有買賣而跳動。市場的色塊跟著正負換，與直條同色。
    var seg = function (cls, lb, txt) {
      return '<span class="pv-lg2 ' + cls + '">' + lb + ' <b>' + txt + '</b></span>';
    };
    tip.innerHTML = rows[k].d.slice(5).replace('-', '/') +
      '　總現值 <b>' + v.toLocaleString('zh-TW') + '</b>' +
      (dv == null ? '' : '　較前日 <b class="' + (dv >= 0 ? 'pv-c-up' : 'pv-c-dn') + '">' + sgn(dv) + '</b>') +
      '　' + pos + '　' +
      (mkt == null ? '' :
        seg(mkt >= 0 ? 'mkt' : 'mktdn', '市場', sgn(mkt)) +
        seg('trade', '買賣', sgn(trade)) +
        seg('ex', '除息', ex ? '-' + ex.toLocaleString('zh-TW') : '0') +
        (function () {
          var mv = _pvMktMa(rows, k, cfg.n, tax);
          return seg('mma ' + (mv == null ? 'na' : (mv >= 0 ? 'up' : 'dn')),
            '市場效應 ' + cfg.n + ' 日均', mv == null ? '—' : sgn(mv));
        })());
  });
  hit.addEventListener('mouseleave', function () { cross.style.display = 'none'; tip.innerHTML = base; });
}

// ── 抽屜 ──
function pvToggle() {
  _pvOpen = !_pvOpen;
  // 一次只開一個，名單在 DW_PANELS
  if (_pvOpen && typeof dwCloseOthers === 'function') dwCloseOthers('pv');
  pvRender();
  if (typeof renderTopbarTotals === 'function') renderTopbarTotals();
  if (_pvOpen) {
    pvEnsure().then(function () { pvRender(); }).catch(function (e) { console.warn('[總現值走勢]', e); });
  }
}
function pvClose() { _pvOpen = false; pvRender(); if (typeof renderTopbarTotals === 'function') renderTopbarTotals(); }
function pvReload() { _pvData = null; try { localStorage.removeItem(PV_LS); } catch (e) {} pvRender(); pvEnsure(true).then(pvRender); }

// 抽屜兩個頁籤共用同一份 90 日序列，切換不重抓。
// 兩個頁籤的金額都是紅漲綠跌；管制圖的燈號是另一套安燈（綠正常紅警示），載體不同不混。
var _pvTab = 'trend';
function pvTab(t) { _pvTab = t; pvRender(); }
// 登入後 retire.js 會把設定標記為待重讀，管制圖開著時要跟著重畫，否則停在未登入時的值
window.addEventListener('owner-ready', function () { if (_pvOpen && _pvTab === 'spc') pvRender(); });

function pvRender() {
  var el = document.getElementById('pv');
  if (!el) return;
  el.hidden = !_pvOpen;
  var btn = document.getElementById('pv-btn');
  if (btn) { btn.textContent = (_pvOpen ? '▴' : '▾') + ' 走勢'; btn.className = 'dw-btn' + (_pvOpen ? ' on' : ''); }
  if (!_pvOpen) { el.innerHTML = ''; return; }

  var ready = _pvData && !_pvLoading && !_pvErr;
  var view = _pvView(_pvData);
  var body;
  if (_pvLoading) body = '<div id="pv-wait-box"></div>';
  else if (_pvErr) body = '<div class="modal-loading">載入失敗：' + _pvErr + '</div>';
  else if (!_pvData) body = '<div class="modal-loading">載入中…</div>';
  // 管制圖的連續天數與目標上下限來自退休現金流設定。那份設定是延遲載入的，
  // 不先等它就會拿到 rtSpc() 的預設值，畫出來與設定不符（實測設 3 日卻畫成 5 日）。
  // rtLoad() 結束時一定會把 _rtLoaded 設為 true，所以這裡不會無限重繪。
  else if (_pvTab === 'spc' && typeof rtReady === 'function' && typeof _rtLoaded !== 'undefined' && !_rtLoaded) {
    body = '<div id="pv-spc-wait-box"></div>';
    rtReady().then(function () { if (_pvOpen && _pvTab === 'spc') pvRender(); },
                   function () { if (_pvOpen && _pvTab === 'spc') pvRender(); });
  }
  else body = (_pvTab === 'spc') ? pvSpcSvg(view) : pvSvg(view);

  var warn = (_pvData && _pvData.warn && _pvData.warn.length)
    ? '<div class="detail-note">' + _pvData.warn.join('；') + '</div>' : '';

  var tab = function (id, lb) {
    return '<button class="pv-tab' + (_pvTab === id ? ' on' : '') + '" onclick="pvTab(\'' + id + '\')">' + lb + '</button>';
  };
  // 窗格是頁籤之下一層的選擇，所以不做成第三顆頁籤：無框、只有選中的那個上色。
  var winBtn = function (w) {
    return '<button class="pv-win' + (_pvWin === w ? ' on' : '') + '" onclick="pvWin(' + w + ')">' + w + ' 日</button>';
  };

  var note = (_pvTab === 'spc')
    ? '<div class="detail-note">近 ' + _pvWin + ' 個交易日的總現值，用來看資產波動。' +
      '<b>目標上限／下限</b>是你自己設的資產水位（設定 → 退休現金流），不是從資料算出來的統計界線；' +
      '<b>中線</b>是上下限的中點，<b>窗格平均</b>是這段期間的實際平均，兩條不是同一回事。' +
      '折線逐段著色：<span class="pv-c-up">紅＝連續上升達標</span>、' +
      '<span class="pv-c-dn">綠＝連續下降達標</span>、<span class="pv-c-na">黃＝未達設定天數</span>，與全站的紅漲綠跌同一套。' +
      '<b>上方燈號是另一套語意</b>：它是安燈不是漲跌，' +
      '<span class="pv-lamptx up">綠＝上升正常</span>、<span class="pv-lamptx dn">紅＝下降警示</span>、' +
      '<span class="pv-lamptx na">黃＝還沒走到的格數</span>，所以燈號與折線末段的顏色永遠相反。' +
      '亮幾格就是目前連續幾日。連續天數以「每日較前一日」計。' +
      '線尾的「目前」是這張圖建立當下的分 K 收盤，與頂欄的即時報價取樣時點不同，' +
      '盤中會有小幅落差（實測 11,262 元，0.065%），按 ↻ 重新計算即對齊。' +
      '下方堆疊直條把當日變動拆開：<code>當日變動 ＝ 市場效應 ＋ 買賣淨額 － 除息</code>，' +
      '三段相加等於上方折線的日變動。<span class="pv-c-up">市場正紅</span>／<span class="pv-c-dn">負綠</span>、' +
      '<span class="pv-c-tr">買賣白</span>（中性：正號是資金搬進部位，不是賺）、<span class="pv-c-na">除息黃</span>（恒為負，不是市場造成的）。' +
      '以 90 日窗格實測，43 天出現事件，其中 15 天總現值的方向與市場相反，所以看到連續綠段要先看直條是不是自己的動作造成的。' +
      '橫跨整張圖的那條線是<b>市場效應 N 日均</b>（N 共用上面的連續天數設定）：把單日噪音濾掉之後市場的方向。' +
      '它跟全站同一套色，零線之上紅、之下綠；它與總現值折線在同一個窗格、又同一套顏色，' +
      '所以用線型分：<b>實線是總現值、虛線是均線</b>。' +
      '它與總現值同一個窗格、同一套刻度，零線就是右軸的 0（左軸在同一列標的就是基準金額），' +
      '所以右軸同時是「總現值比零線高多少」與「均線的值」。' +
      '它平均的是<b>每日市場效應</b>，與那條「窗格平均」不同：後者是總現值本身的平均，兩者不要混。' +
      '它只平滑市場那一段，不含買賣與除息。' +
      '上方折線的左軸是絕對金額、右軸是距軸底多少；軸底只在資料跨過整數刻度時才跳一格，基準值標在右軸最上面。' +
      '買賣一律以當日收盤計價（與總現值同一套，三段才加得回變動），當天買進後到收盤的漲跌會被歸進市場效應；' +
      '除息金額是<b>每股配息 × 當日持股</b>的推算，回答「價格為什麼掉」，不能拿去跟股利估算的本月發放對帳。' +
      '<b>窗格</b>切 90 或 30 個交易日，兩個頁籤一起套用，取的是同一份序列的尾段，不重抓也不會等。' +
      '30 日時<b>目標上下限不強制撐開縱軸</b>：它們是固定的資產水位，天數變少不會跟著縮，' +
      '硬納進來就會把 30 天那段較窄的值域撐成跟 90 天一樣高，曲線放不大。' +
      '因此短窗格的界線可能落在圖外，改標在圖頭並寫出離目前多遠；' +
      '「區間內幾天」那個統計與縱軸無關，不受影響。' +
      '短窗格還有兩個邊緣效應：左緣少掉市場效應均線的前幾天，折線的連續段也可能被窗格切短，' +
      '因為兩者都要往前數滿設定的天數才算得出來。</div>'
    : '<div class="detail-note">近 ' + _pvWin + ' 個交易日。持股與成本由買賣台帳逐日重建' +
      (_pvData ? '（' + _pvData.codes + ' 檔）' : '') + '，收盤價用 Shioaji 1 分 K 聚合、無成交日沿用前一日。' +
      '<code>資本損益 ＝ 現值 － 原始成本</code>，資本報酬率為其除以原始成本；' +
      '賣出當天現值與成本會同時減少，已實現獲利不留在線上；除息當天價格先扣、配息還沒入帳，' +
      '總現值會出現向下的台階，那不是虧損。長條的底是區間外側、不是 0（整段同號時 0 基準每根都會頂到天花板），實際基準標在左軸。' +
      '<b>含息報酬率</b> ＝（資本損益 ＋ 累計配息）÷ 原始成本，與頂欄「損益」的百分比同一個口徑；' +
      '兩條線的垂直間距就是配息的貢獻，間距只在除息日變寬。' +
      '配息的逐日序列是倒推的：券商的配息欄位是自買進以來的累計、沒有日期可拆，' +
      '所以用「迄今已領配息 － 視窗內除息金額合計」當視窗起點，再逐日加回。' +
      '終點因此必然等於目前的已領配息，但<b>起點會偏低、斜率偏陡</b>：' +
      '除息金額是「每股配息 × 當日持股」的推算，被二代健保補充保費與匯費吃掉的部分全擠進起點；' +
      '視窗內賣掉的批次也同向偏（它的除息算在視窗內，卻不在「已領配息」裡，那只統計目前還持有的批次）。' +
      '這張圖的現值跟著「含稅費」切換走，與頂欄同一套；尾端與頂欄仍會差一點，' +
      '因為圖上是當日收盤、頂欄是即時報價。</div>';

  el.innerHTML =
    '<button class="dw-close" onclick="pvClose()" title="關閉">✕</button>' +
    '<div class="dw-sec">總現值' +
      '<button class="fx-reload" onclick="pvReload()" title="重新計算（清快取重抓分 K）">↻</button>' +
      '<span class="pv-wins">' + PV_WINS.map(winBtn).join('') + '</span>' +
      '<span class="pv-tabs">' + tab('trend', '走勢') + tab('spc', '管制圖') + '</span>' +
    '</div>' + body + warn + note;

  // 等候的進度條要在內容放進畫面之後才開得起來：它畫的是上面那個佔位的盒子。
  if (_pvLoading) {
    waitBegin('pv-wait-box', { key: 'pv-build', normalMs: 4000,
                               label: '重建買賣台帳與日收盤',
                               note: '首次較慢，當天會快取' });
  } else if (document.getElementById('pv-spc-wait-box')) {
    waitBegin('pv-spc-wait-box', { key: 'rt-params', normalMs: 1500, label: '載入管制圖參數' });
  }

  if (!ready) return;
  if (_pvTab === 'spc') pvBindSpcHover(view); else pvBindHover(view);
}
