// 換股評估。非多頭市況下，比較兩檔候選跟現有持股的關係。
//
// 這一頁要回答什麼
//   手上已經有一組持股，現在要加碼，兩檔候選選哪一檔。預估年配高的那檔不一定比較好：
//   如果它的成份股跟現有持股高度重疊，加了等於把同一批股票再買一次，分散沒有增加。
//
// 為什麼只看非多頭
//   這一頁是給大盤盤整或下跌時用的。真正多頭時的選法不同，那時預估年配的權重會拉高，
//   所以這一頁的每個數字都只用非多頭的日子算，不把多頭混進來稀釋。
//
// 資料來源
//   data/sector-hist.json，由 sector-hist.py 每日產生。裡面有各 ETF 的成份股權重、
//   各檔股票的產業別、各類股的等權日報酬序列，以及各 ETF 在非多頭日子的實際表現。
//
// 這一頁不做什麼
//   不給推薦，不給傾向。三個證據攤開，選項與各自的代價列清楚，選擇是使用者的事。

var SWEV_URL = 'data/sector-hist.json';
var SWEV_VIEW_LS = 'swapev_view_v1';   // 決策／分析視圖
var SWEV_PICK_LS = 'swapev_pick_v1';   // 上次比的兩檔
var SWEV_TOPSEC = 6;                   // 類股分布列幾項

var _swevData = null, _swevErr = '', _swevBusy = false;


// ── 資料 ──

async function swevLoad(force) {
  if (_swevData && !force) return _swevData;
  try {
    var r = await fetch(SWEV_URL + '?v=' + Date.now());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    _swevData = await r.json();
    _swevSecCutsCache = null;   // 換了一份資料，分位數要重算
    _swevPerfCutsCache = null;
    _swevErr = '';
  } catch (e) {
    _swevErr = String(e && e.message || e);
    _swevData = null;
  }
  return _swevData;
}

// 兩檔的權重重疊。跟持股評比用同一個算法（取兩邊權重的較小值相加），
// 換算法會讓這一頁跟重疊矩陣對不起來。
function _swevOv(a, b) {
  var A = _swevData.mix[a], B = _swevData.mix[b];
  if (!A || !B) return null;
  var s = 0, n = 0;
  for (var k in A.tw) {
    if (B.tw[k] != null) { s += Math.min(A.tw[k], B.tw[k]); n++; }
  }
  return { ov: s, n: n };
}

// 一檔對一組持股的重疊，由高到低
function _swevOvList(code, against) {
  var out = [];
  against.forEach(function (c) {
    if (c === code) return;
    var o = _swevOv(code, c);
    if (o) out.push({ c: c, ov: o.ov, n: o.n });
  });
  out.sort(function (x, y) { return y.ov - x.ov; });
  return out;
}

// 門檻取自資料：把所有有名單的 ETF 兩兩重疊算一遍，取分位數。
// 不自訂「40% 算高」這種數字，那是憑印象。
function _swevOvCuts() {
  var codes = Object.keys(_swevData.mix).sort(), vals = [];
  for (var i = 0; i < codes.length; i++) {
    for (var j = i + 1; j < codes.length; j++) {
      var o = _swevOv(codes[i], codes[j]);
      if (o) vals.push(o.ov);
    }
  }
  vals.sort(function (a, b) { return a - b; });
  var q = function (p) { return vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] : null; };
  return { n: vals.length, p50: q(0.5), p75: q(0.75), p90: q(0.9) };
}

// 一檔的類股分布。回已排序的切片，末尾固定補上「名單外」那一塊。
// 名單外不歸一化：主動式的期貨與選擇權部位是真的不在成份股名單上，
// 把 82% 當成 100% 會讓它的半導體權重看起來比實際高。
function _swevSecMix(code) {
  var m = _swevData.mix[code];
  if (!m) return null;
  var agg = {}, cat = _swevData.cat, S = _swevData.sectors;
  for (var s in m.tw) {
    var k = cat[s] || '';
    agg[k] = (agg[k] || 0) + m.tw[s];
  }
  var rows = [];
  for (var k2 in agg) {
    rows.push({ k: k2, name: (S[k2] && S[k2].name) || ('類別 ' + k2), w: agg[k2] });
  }
  rows.sort(function (a, b) { return b.w - a.w; });
  return { rows: rows, listed: m.listed, off: 100 - m.listed, n: Object.keys(m.tw).length };
}

// 一檔的前三大類股合計。選項卡用它當「類股集中」的數字，跟證據二同一個來源。
function _swevSecTop3(code) {
  var m = _swevSecMix(code);
  if (!m || !m.rows.length) return null;
  return m.rows.slice(0, 3).reduce(function (t, r) { return t + r.w; }, 0);
}

// 類股集中的門檻，跟重疊度一樣取自資料，不自訂「六成算高」這種數字。
//
// 比較對象要先篩：這份 mix 裡有全球型 ETF，它們的台股名單只有個位數趴
// （00737 的 listed 是 1.3%），前三大類股合計自然趨近 0，混進來會把中位數
// 整個拉低，拿那條線去看一檔台股 ETF 等於拿錯尺。
// 篩的門檻不自己訂：把 listed 排序後找最大的一道斷層，從斷層上緣起算。
// 目前那道斷層在 21.9% 與 55.1% 之間，寬 33 個百分點，是第二大的 1.7 倍，
// 位置明確不需要人為介入。斷層會隨資料變，所以每次重算，不寫死。
var _swevSecCutsCache = null;
function _swevSecCuts() {
  if (_swevSecCutsCache) return _swevSecCutsCache;
  var codes = Object.keys(_swevData.mix);
  var ls = codes.map(function (c) { return _swevData.mix[c].listed; })
    .sort(function (a, b) { return a - b; });
  var cut = 0, big = -1;
  for (var i = 0; i < ls.length - 1; i++) {
    var g = ls[i + 1] - ls[i];
    if (g > big) { big = g; cut = ls[i + 1]; }
  }
  var vals = [];
  codes.forEach(function (c) {
    if (_swevData.mix[c].listed < cut) return;
    var t = _swevSecTop3(c);
    if (t != null) vals.push(t);
  });
  vals.sort(function (a, b) { return a - b; });
  var q = function (p) {
    return vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] : null;
  };
  // rank：一個值落在這份分布的第幾百分位
  var rank = function (v) {
    if (!vals.length || v == null) return null;
    var k = 0;
    for (var i = 0; i < vals.length; i++) if (vals[i] <= v) k++;
    return k / vals.length * 100;
  };
  _swevSecCutsCache = { n: vals.length, all: codes.length, listedCut: cut, gap: big,
    p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), rank: rank };
  return _swevSecCutsCache;
}

// 非多頭表現的全體分位數。給選項卡的橫條當軸的上緣用：
// 軸的上緣若取「這兩檔的較大值」，贏的那一檔永遠貼著軸底，條長就不帶訊息，
// 四條看起來一樣長。取全體的第 90 百分位，條長才代表「在所有 ETF 裡的位置」。
var _swevPerfCutsCache = null;
function _swevPerfCuts() {
  if (_swevPerfCutsCache) return _swevPerfCutsCache;
  var ups = [], dns = [];
  for (var c in _swevData.perf) {
    if (c === '_market') continue;
    var p = _swevData.perf[c];
    if (!p || p.short) continue;
    if (p.up != null) ups.push(p.up);
    if (p.dn != null) dns.push(Math.abs(p.dn));
  }
  var q = function (arr, x) {
    arr.sort(function (a, b) { return a - b; });
    return arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * x))] : null;
  };
  _swevPerfCutsCache = { n: ups.length, up90: q(ups, 0.9), dn90: q(dns, 0.9) };
  return _swevPerfCutsCache;
}

// 一個類股近 N 個交易日的累計報酬。序列存的是萬分之一，所以要除回來。
function _swevSecCum(k, days) {
  var S = _swevData.sectors[k];
  if (!S) return null;
  var r = S.r.slice(-days), cum = 1, hit = 0;
  for (var i = 0; i < r.length; i++) {
    if (r[i] == null) continue;
    cum *= 1 + r[i] / 10000;
    hit++;
  }
  return hit ? { cum: (cum - 1) * 100, n: hit } : null;
}


// ── 共用小工具 ──

function _swevPct(v, d) {
  if (v == null) return '—';
  return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d == null ? 2 : d) + '%';
}
// 漲跌色只給報酬用。這一頁的狀態標記不用紅綠，紅綠在這個網站一律是漲跌。
function _swevCol(v) {
  return v == null ? 'var(--text3)' : (v > 0 ? 'var(--up)' : (v < 0 ? 'var(--down)' : 'var(--text)'));
}
function _swevName(c) {
  return (typeof _esNameOf === 'function') ? (_esNameOf(c) || '') : '';
}
function _swevHeld() {
  return (typeof hdHoldings === 'function') ? hdHoldings() : [];
}

// 比較中的兩檔。預設取使用者上次選的，沒有就留空等他選。
function _swevPick() {
  try {
    var v = JSON.parse(localStorage.getItem(SWEV_PICK_LS) || 'null');
    if (v && v.length === 2) return v;
  } catch (e) {}
  return ['', ''];
}
function swevSetPick(i, code) {
  var p = _swevPick();
  p[i] = code;
  try { localStorage.setItem(SWEV_PICK_LS, JSON.stringify(p)); } catch (e) {}
  renderSwapEv();
}
function _swevViewSel() {
  try {
    if (localStorage.getItem(SWEV_VIEW_LS) === 'ana') return 'ana';
  } catch (e) {}
  return 'dec';
}
function swevView(v) {
  try { localStorage.setItem(SWEV_VIEW_LS, v); } catch (e) {}
  renderSwapEv();
}

// 可以選的標的：有成份股名單的都能比較類股與重疊，
// 有非多頭指標的才有實際表現。兩種都列，沒有指標的在選單上標出來。
function _swevOptions() {
  var mix = _swevData.mix, perf = _swevData.perf, out = [];
  for (var c in mix) {
    var p = perf[c];
    out.push({ c: c, hasPerf: !!(p && !p.short), n: p ? p.n : 0 });
  }
  out.sort(function (a, b) { return a.c < b.c ? -1 : 1; });
  return out;
}

// 選單做成可打字過濾，不是純下拉。
// 候選有五十幾檔，純下拉只能用捲的找，打三個字比捲快得多。
// 樣式沿用關注股票搜尋框那一組（.wt-sug / .wt-sug-item），行為自己寫：
// 那一組的動作是「加入自選清單」，這裡是「選一檔來比較」，不是同一件事。
function _swevSelHtml(i, cur) {
  var nm = cur ? _swevName(cur) : '';
  return '<div class="swev-pick" id="swev-pick-' + i + '">' +
    '<input class="swev-inp" id="swev-inp-' + i + '" type="text" autocomplete="off"' +
    ' placeholder="' + (i === 0 ? '第一檔' : '第二檔') + '：輸入代碼或名稱，例 009"' +
    ' value="' + (cur ? cur + (nm ? '　' + nm : '') : '') + '"' +
    ' oninput="swevFilter(' + i + ', this)"' +
    ' onfocus="this.select(); swevFilter(' + i + ', this)"' +
    ' onblur="swevBlur(' + i + ')">' +
    '<div class="wt-sug swev-sug" id="swev-sug-' + i + '" style="display:none"></div></div>';
}

// 輸入時過濾。空字串就把全部列出來，讓它也能當一般下拉用。
function swevFilter(i, el) {
  var q = String(el.value || '').trim().toUpperCase();
  // 已經選好的那檔，框裡是「代號　名稱」，一聚焦就全選，
  // 所以這裡把分隔符後面的部分切掉，不然搜尋字串會帶著名稱永遠對不到。
  q = q.split('\u3000')[0];
  var opts = _swevOptions(), hit = [];
  for (var k = 0; k < opts.length; k++) {
    var o = opts[k], nm = _swevName(o.c);
    if (!q || o.c.toUpperCase().indexOf(q) === 0 ||
        (nm && nm.toUpperCase().indexOf(q) >= 0)) hit.push(o);
  }
  var box = document.getElementById('swev-sug-' + i);
  if (!box) return;
  if (!hit.length) {
    box.innerHTML = '<div class="wt-sug-item swev-sug-none">沒有符合的標的</div>';
    box.style.display = '';
    return;
  }
  box.innerHTML = hit.map(function (o) {
    return '<div class="wt-sug-item" onmousedown="swevSetPick(' + i + ', \'' + o.c + '\')">' +
      '<span class="wt-sug-c">' + o.c + '</span>' +
      '<span class="wt-sug-n">' + (_swevName(o.c) || '') + '</span>' +
      '<span class="wt-sug-a">' + (o.hasPerf ? (o.n + ' 天') : '無實際表現') + '</span></div>';
  }).join('');
  box.style.display = '';
}

// 點選用 onmousedown，它比 blur 早一步，所以 blur 直接關就好。
function swevBlur(i) {
  var box = document.getElementById('swev-sug-' + i);
  if (box) box.style.display = 'none';
}


// ── 小圖 ──
//
// 為什麼要圖：數字少也還是要經過一次換算才比得出高低。「下跌日跌 3.11%、大盤 1.07%」
// 要在腦子裡除一次才知道是三倍，橫條的長度本身就是那個倍率，不必換算。
//
// 三段都用橫條，但每一組的軸各自獨立。跨組共用一個軸會把短的那幾根壓成一條線：
// 單日平均落在正負三之間，最慘十天合計到負八十，差了二十幾倍。
// 同一組之內才比長度，跨組只比方向。
//
// 顏色：報酬與走勢線用漲跌色（紅漲綠跌，與全站一致）。權重、重疊度、占比不是漲跌，
// 一律用中性色，超過門檻的改用琥珀色，不借用紅綠。
//
// 純 CSS 橫條加純 SVG 走勢線，不引外部繪圖套件。

// 一組同軸橫條。rows 每筆 {lab, sub, v, txt, col, base}
// opt：lo／hi 軸範圍（不給就從資料取）；org 長條從哪個值長出來，預設 0；
//      ref 參考線的值；refLab 參考線的說明文字。
function _swevBars(rows, opt) {
  opt = opt || {};
  var vs = [];
  rows.forEach(function (r) { if (r.v != null) vs.push(r.v); });
  if (opt.ref != null) vs.push(opt.ref);
  var org = (opt.org == null) ? 0 : opt.org;
  vs.push(org);
  var lo = (opt.lo != null) ? opt.lo : Math.min.apply(null, vs);
  var hi = (opt.hi != null) ? opt.hi : Math.max.apply(null, vs);
  if (!(hi > lo)) hi = lo + 1;
  var pos = function (v) { return (v - lo) / (hi - lo) * 100; };
  var p0 = pos(org);
  var h = '<div class="swev-bars">';
  rows.forEach(function (r) {
    var p = (r.v == null) ? null : pos(r.v);
    var l = (p == null) ? 0 : Math.min(p, p0);
    var w = (p == null) ? 0 : Math.abs(p - p0);
    h += '<div class="swev-brow' + (r.base ? ' swev-bbase' : '') + '">' +
      '<div class="swev-blab">' + r.lab +
      (r.sub ? '<span class="swev-sub">　' + r.sub + '</span>' : '') + '</div>' +
      '<div class="swev-btrk">' +
      // 填充先畫，基準線後畫，理由同 _swevMini
      ((p == null) ? '' : '<i class="swev-bfill" style="left:' + l.toFixed(2) +
        '%;width:' + w.toFixed(2) + '%;background:' + (r.col || 'var(--text2)') + '"></i>') +
      ((opt.ref != null) ? '<i class="swev-bref" style="left:' + pos(opt.ref).toFixed(2) + '%"></i>' : '') +
      '</div>' +
      '<div class="swev-bval">' + ((r.txt == null) ? '—' : r.txt) + '</div></div>';
  });
  h += '</div>';
  if (opt.refLab) h += '<div class="swev-bnote">' + opt.refLab + '</div>';
  return h;
}

// 左右對稱橫條。一個類股一列，左邊是第一檔的權重、右邊是第二檔的，
// 兩邊共用同一個軸（取兩邊的最大值），所以左右長度可以直接對比。
// rows 每筆 {lab, sub, a, b, atxt, btxt, right（右側附加欄的 HTML）, off}
function _swevDiv(rows, max, la, lb, rhead) {
  if (!(max > 0)) max = 1;
  // 權重是 null 代表這一類根本沒買，不畫長條。
  // 畫一條寬度 0 的會被 min-width 擐成 1px，看起來像「有但很少」。
  var bar = function (v) {
    return (v == null || v <= 0) ? '' :
      '<i style="width:' + (v / max * 100).toFixed(2) + '%"></i>';
  };
  var h = '<div class="swev-div">';
  h += '<div class="swev-drow swev-dhead">' +
    '<div class="swev-dva">' + la + '</div><div></div>' +
    '<div class="swev-dlab">類股</div><div></div>' +
    '<div class="swev-dvb">' + lb + '</div>' +
    '<div class="swev-dx">' + (rhead || '') + '</div></div>';
  rows.forEach(function (r) {
    h += '<div class="swev-drow' + (r.off ? ' swev-doff' : '') + '">' +
      '<div class="swev-dva">' + r.atxt + '</div>' +
      '<div class="swev-dbar swev-dbl">' + bar(r.a) + '</div>' +
      '<div class="swev-dlab">' + r.lab +
      (r.sub ? '<span class="swev-sub">　' + r.sub + '</span>' : '') + '</div>' +
      '<div class="swev-dbar swev-dbr">' + bar(r.b) + '</div>' +
      '<div class="swev-dvb">' + r.btxt + '</div>' +
      '<div class="swev-dx">' + (r.right || '') + '</div></div>';
  });
  h += '</div>';
  return h;
}

// 一條走勢線。把日報酬由左到右累計，零軸畫一條細線。
// 線色照終點相對起點的方向，跟同一列的累計百分比是同一件事，不會互相矛盾。
function _swevSpark(k, days) {
  var S = _swevData.sectors[k];
  if (!S || !S.r) return '';
  var r = S.r.slice(-days), cum = 1, pts = [], lo = 1, hi = 1, i;
  for (i = 0; i < r.length; i++) {
    if (r[i] != null) cum *= 1 + r[i] / 10000;
    pts.push(cum);
    if (cum < lo) lo = cum;
    if (cum > hi) hi = cum;
  }
  if (pts.length < 2) return '';
  var W = 72, H = 20, pad = 2;
  if (!(hi > lo)) hi = lo + 1e-6;
  var x = function (j) { return j / (pts.length - 1) * W; };
  var y = function (v) { return pad + (hi - v) / (hi - lo) * (H - pad * 2); };
  var d = pts.map(function (v, j) { return x(j).toFixed(1) + ',' + y(v).toFixed(1); }).join(' ');
  var end = pts[pts.length - 1];
  var col = (end > 1) ? 'var(--up)' : ((end < 1) ? 'var(--down)' : 'var(--text2)');
  var y0 = y(1);
  return '<svg class="swev-spk" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
    '<line class="swev-spk0" x1="0" y1="' + y0.toFixed(1) + '" x2="' + W + '" y2="' + y0.toFixed(1) + '"/>' +
    '<polyline class="swev-spkl" points="' + d + '" style="stroke:' + col + '"/></svg>';
}


// ── 證據一：跟現有持股的重疊度 ──

function _swevEv1(a, b, held, cuts) {
  var rows = [a, b].map(function (c) {
    var L = _swevOvList(c, held);
    var hi = L.filter(function (x) { return x.ov >= cuts.p90; });
    var top = L[0] || null;
    var avg = L.length ? L.reduce(function (s, x) { return s + x.ov; }, 0) / L.length : null;
    return { c: c, list: L, hi: hi, top: top, avg: avg };
  });
  var h = '<table class="detail-table swev-tb"><thead><tr>' +
    '<th>項目</th>' + rows.map(function (r) {
      return '<th class="num">' + r.c + '</th>';
    }).join('') + '</tr></thead><tbody>';
  h += '<tr><td>跟持股的平均重疊</td>' + rows.map(function (r) {
    return '<td class="num">' + (r.avg == null ? '—' : r.avg.toFixed(1) + '%') + '</td>';
  }).join('') + '</tr>';
  // 代號放前面當固定寬前綴，百分比收在最右邊。
  // 反過來寫（數字在前、代號在後）會讓右對齊的數字被長度不一的代號往左推，
  // 上下幾列的小數點就對不起來，整欄沒辦法一眼掃。
  h += '<tr><td>最高那一檔</td>' + rows.map(function (r) {
    return '<td class="num">' + (r.top ?
      '<span class="swev-pre">' + r.top.c + '</span>' + r.top.ov.toFixed(1) + '%' : '—') + '</td>';
  }).join('') + '</tr>';
  h += '<tr><td>超過第 90 百分位（' + cuts.p90.toFixed(1) + '%）的檔數</td>' + rows.map(function (r) {
    return '<td class="num">' + r.hi.length + ' / ' + r.list.length + '</td>';
  }).join('') + '</tr>';
  h += '</tbody></table>';
  // 主表維持表格：三列的單位各不相同（平均百分比、單一檔百分比、檔數比），
  // 不同單位放同一個軸上會變成硬比，比表格更難讀。
  // 逐檔明細相反，那是一整排同單位的百分比，改成橫條才一眼看得出誰凸出來。
  var top = Math.max(cuts.p90, rows[0].top ? rows[0].top.ov : 0, rows[1].top ? rows[1].top.ov : 0);
  h += '<details class="swev-det"><summary>逐檔重疊明細</summary><div class="swev-detbody">';
  h += '<div class="swev-vnote">兩檔共用同一個軸（0 到 ' + (top * 1.05).toFixed(1) +
    '%），所以上下兩組的長度可以直接比。虛線是第 90 百分位 ' + cuts.p90.toFixed(1) +
    '%，超過的用琥珀色標出來。</div>';
  rows.forEach(function (r) {
    h += '<div class="swev-sub2">' + r.c + '　' + (_swevName(r.c) || '') + '</div>';
    if (!r.list.length) { h += '<div class="set-hint">沒有可比的持股</div>'; return; }
    h += _swevBars(r.list.map(function (x) {
      return {
        lab: x.c, sub: _swevName(x.c), v: x.ov,
        txt: x.ov.toFixed(1) + '%<span class="swev-sub">（共同 ' + x.n + ' 檔）</span>',
        col: (x.ov >= cuts.p90) ? 'var(--accent)' : 'var(--text2)'
      };
    }), { lo: 0, hi: top * 1.05, ref: cuts.p90 });
  });
  h += '</div></details>';
  return { html: h, rows: rows };
}


// ── 證據二：類股分布與走勢 ──

function _swevEv2(a, b) {
  var A = _swevSecMix(a), B = _swevSecMix(b);
  if (!A || !B) return { html: '<div class="set-hint">缺成份股名單，這一段算不出來</div>', A: A, B: B };
  // 兩檔的類股聯集，照兩邊合計權重由大到小
  var keys = {};
  A.rows.forEach(function (r) { keys[r.k] = (keys[r.k] || 0) + r.w; });
  B.rows.forEach(function (r) { keys[r.k] = (keys[r.k] || 0) + r.w; });
  var ks = Object.keys(keys).sort(function (x, y) { return keys[y] - keys[x]; }).slice(0, SWEV_TOPSEC);
  // 完全沒有持有那一類時要顯示「—」，不是 0.0%。
  // 0.0% 會被讀成「有但很少」，跟「這一類根本沒買」是兩件事。
  var wOf = function (M, k) {
    var f = M.rows.filter(function (r) { return r.k === k; })[0];
    return (f && f.w > 0) ? f.w : null;
  };
  var fmt = function (v) { return (v == null) ? '—' : v.toFixed(1) + '%'; };
  var rows = ks.map(function (k) {
    var S = _swevData.sectors[k];
    var c20 = _swevSecCum(k, 20), c60 = _swevSecCum(k, 60);
    var wa = wOf(A, k), wb = wOf(B, k);
    var cell = function (c) {
      return '<span class="swev-dnum" style="color:' + _swevCol(c && c.cum) + '">' +
        _swevPct(c && c.cum, 1) + '</span>';
    };
    return {
      k: k, lab: (S && S.name) || ('類別 ' + k),
      sub: ((S && S.n) || 0) + ' 檔',
      a: wa, b: wb, atxt: fmt(wa), btxt: fmt(wb),
      right: _swevSpark(k, 60) + cell(c20) + cell(c60)
    };
  });
  var maxW = 0;
  rows.forEach(function (r) {
    if (r.a > maxW) maxW = r.a;
    if (r.b > maxW) maxW = r.b;
  });
  if (A.off > maxW) maxW = A.off;
  if (B.off > maxW) maxW = B.off;
  rows.push({
    lab: '名單外（期貨、選擇權、現金）', sub: '',
    a: A.off, b: B.off, atxt: A.off.toFixed(1) + '%', btxt: B.off.toFixed(1) + '%',
    right: '', off: 1
  });
  var h = _swevDiv(rows, maxW, a, b,
    '<span class="swev-dnum">走勢</span><span class="swev-dnum">近 20 日</span>' +
    '<span class="swev-dnum">近 60 日</span>');
  h += '<div class="swev-bnote">左右共用同一個軸（0 到 ' + maxW.toFixed(1) +
    '%），長度可以直接對比。走勢線是近 60 日的等權累計，零軸是 60 日前的起點。</div>';
  return { html: h, A: A, B: B, keys: ks };
}


// 一格小橫條。axis 給 {lo, hi, org, ref}，每一欄自己一個軸。
function _swevMini(v, txt, col, axis) {
  var lo = axis.lo, hi = axis.hi;
  if (!(hi > lo)) hi = lo + 1;
  var pos = function (x) { return (x - lo) / (hi - lo) * 100; };
  var p0 = pos(axis.org == null ? 0 : axis.org);
  var h = '<div class="swev-pfc"><div class="swev-btrk">';
  // 填充先畫，基準線後畫：基準落在填充範圍內時，先畫會被蓋掉只剩上下各 2px。
  if (v != null) {
    var p = pos(v);
    h += '<i class="swev-bfill" style="left:' + Math.min(p, p0).toFixed(2) +
      '%;width:' + Math.abs(p - p0).toFixed(2) + '%;background:' + (col || 'var(--text2)') + '"></i>';
  }
  if (axis.ref != null) h += '<i class="swev-bref" style="left:' + pos(axis.ref).toFixed(2) + '%"></i>';
  h += '</div><div class="swev-pfv">' + txt + '</div></div>';
  return h;
}


// ── 證據三：非多頭的日子，實際表現 ──

function _swevEv3(a, b) {
  var P = _swevData.perf, M = P._market;
  var cols = [
    { k: 'up', t: '反彈日跟到', tip: '大盤上漲的那幾天，這檔平均漲多少', d: 2, ret: 1 },
    { k: 'dn', t: '下跌日跌', tip: '大盤下跌的那幾天，這檔平均跌多少', d: 2, ret: 1 },
    { k: 'worst', t: '最慘十天合計', tip: '大盤跌最深的十天，這檔合計跌多少', d: 1, ret: 1 },
    { k: 'same', t: '同跌比例', tip: '大盤下跌的日子裡，這檔也跌的占幾成', d: 0, ret: 0 }
  ];
  var list = [{ c: '大盤', p: M, base: 1 }, { c: a, p: P[a] }, { c: b, p: P[b] }];
  // 四個指標的尺度差到二十幾倍（單日平均在正負三之間，最慘十天合計到負八十），
  // 放同一個軸上會把短的那幾根全部壓成一條線。所以每一欄各自一個軸，
  // 同一欄之內跟大盤比長度，跨欄只比方向。
  cols.forEach(function (c) {
    var vs = [0];
    list.forEach(function (x) { if (x.p && !x.p.short) vs.push(x.p[c.k]); });
    c.axis = c.ret ?
      { lo: Math.min.apply(null, vs), hi: Math.max.apply(null, vs), org: 0,
        ref: (M && !M.short) ? M[c.k] : null } :
      { lo: 0, hi: 100, org: 0, ref: (M && !M.short) ? M[c.k] : null };
  });
  var h = '<div class="swev-pf"><div class="swev-pfr swev-pfh"><div></div>' +
    cols.map(function (c) {
      return '<div title="' + c.tip + '">' + c.t + '</div>';
    }).join('') + '</div>';
  list.forEach(function (x) {
    h += '<div class="swev-pfr' + (x.base ? ' swev-pfbase' : '') + '">' +
      '<div class="swev-pflab">' + x.c +
      (x.base ? '' : '<span class="swev-sub">　' + _swevName(x.c) + '</span>') + '</div>';
    h += cols.map(function (c) {
      if (!x.p) return '<div>' + _swevMini(null, '沒有日線', null, c.axis) + '</div>';
      if (x.p.short) return '<div>' + _swevMini(null, '樣本不足', null, c.axis) + '</div>';
      var v = x.p[c.k];
      // 同跌比例是占比，不是漲跌，不上漲跌色
      return '<div>' + _swevMini(v, c.ret ? _swevPct(v, c.d) : v.toFixed(0) + '%',
        c.ret ? _swevCol(v) : 'var(--text2)', c.axis) + '</div>';
    }).join('');
    h += '</div>';
  });
  h += '</div>';
  h += '<div class="swev-bnote">每一欄自己一個軸，虛線是大盤那一列的位置。' +
    '同一欄之內比長度（長一倍就是跌一倍），不要跨欄比長度。</div>';
  h += '<details class="swev-det"><summary>樣本天數</summary><div class="swev-detbody">';
  h += '<div class="swev-vnote">天數差很多的兩檔不能直接比，那幾個平均的可信度不一樣。</div>';
  h += _swevBars(list.map(function (x) {
    return {
      lab: x.c, sub: x.base ? '' : _swevName(x.c), base: x.base,
      v: x.p ? x.p.n : null, txt: x.p ? x.p.n + ' 天' : '—'
    };
  }), { lo: 0 });
  h += '</div></details>';
  var r = _swevData.regime;
  h += '<div class="set-hint">只算非多頭的日子。多頭的判斷是大盤 ' + r.win +
    ' 日報酬排進最高的三分之一（門檻 ' + _swevPct(r.cut, 1) +
    '，由歷史資料切出來，不是自訂）。</div>';
  return { html: h, P: P, M: M };
}


// ── 選項與代價 ──
// 每條路的輪廓要畫完整，取得與代價都要有數字，不寫推薦也不寫傾向。
// 代價跟風險是兩回事：代價是選了這條路放棄的東西，不是某一檔會跌多少。
//
// 原本只寫「代價」，而且代價定義成「比另一個選項差的面向」。
// 於是量得到的面向全贏的那一檔，差的面向是空集合，整張卡退回一句罐頭話
// （「它的代價不在這一頁」），把判斷工作整個丟回去給使用者。
// 更嚴重的是，那句話蓋掉了真正量得出來的代價：抗跌的那一檔反彈也跟不上，
// 00929 反彈日只跟到 0.71%，00406A 跟到 2.10%，而非多頭的日子裡過半是上漲日。
// 所以改成四個面向兩個方向都寫：贏的進「取得」，輸的進「代價」。

function _swevOptionsHtml(a, b, e1, e2, e3) {
  var P = e3.P, M = e3.M;
  var ok = function (p) { return p && !p.short; };
  var top3 = function (X) {
    return X ? X.rows.slice(0, 3).reduce(function (s, r) { return s + r.w; }, 0) : null;
  };
  var side = [
    { c: a, ov: e1.rows[0].avg, t3: top3(e2.A), p: P[a] },
    { c: b, ov: e1.rows[1].avg, t3: top3(e2.B), p: P[b] }
  ];
  // 幾倍：跟大盤同一天的平均比。大盤那一列是 1 倍。
  var mul = function (v, base) { return (base) ? (v / base).toFixed(1) : '—'; };
  // 非多頭裡上漲日佔幾成。反彈跟不跟得上值不值得在意，看的就是這個比例。
  var upShare = (M && M.n) ? (M.nUp / M.n * 100) : null;
  var dnShare = (M && M.n) ? (M.nDn / M.n * 100) : null;   // 只給留現金那張卡

  var ovc = _swevOvCuts(), sec = _swevSecCuts(), pc = _swevPerfCuts();

  // 一條 bullet 前面的小橫條。數字只出現一次（條旁邊），句子接在下一行。
  // 另外加一塊圖會讓同一組數字在同一頁出現兩次，所以嵌進來不另開區塊。
  //
  // 四條各自一個軸，不共用：23.6 個百分點的「持股重疊」跟 2.03 個百分點的
  // 「單日跌幅」不是同一把尺，壓在同一條軸上，分散度那條會是其他三條的十倍長，
  // 看起來像它重要十倍。要壓成同一軸就得自己訂一套換算，那是憑空發明數字。
  // 所以同一條之內比長度，跨條只比方向。
  function oBar(lab, v, ov, axis, vtxt, sent) {
    var lo = axis.lo, hi = axis.hi;
    if (!(hi > lo)) hi = lo + 1;
    var pos = function (x) { return Math.max(0, Math.min(100, (x - lo) / (hi - lo) * 100)); };
    var h = '<div class="swev-ob"><b>' + lab + '</b>' +
      '<div class="swev-btrk swev-obtrk">';
    // 填充先畫，兩條標記後畫：基準線常常落在填充範圍內，先畫會被蓋掉看不見。
    if (v != null) h += '<i class="swev-bfill" style="left:0;width:' + pos(v).toFixed(2) +
      '%;background:var(--accent)"></i>';
    if (axis.ref != null) h += '<i class="swev-bref" style="left:' + pos(axis.ref).toFixed(2) + '%"></i>';
    if (ov != null) h += '<i class="swev-obo" style="left:' + pos(ov).toFixed(2) + '%"></i>';
    h += '</div><span class="swev-obv">' + vtxt + '</span></div>' +
      '<div class="swev-obs">' + sent + '</div>';
    return h;
  }
  // 軸上緣取全體第 90 百分位（兩檔若超過就以較大者為準），條長才代表
  // 「在所有 ETF 裡的位置」，而不是「這兩檔誰比較大」。
  var top = function (p90, x, y) { return Math.max(p90 || 0, x, y) * 1.05; };

  // 四個面向，兩檔各自算一次。
  // 方向寫在資料裡，不在句子裡：low 代表數字小的好，high 代表大的好。
  // val 是畫出來的長度（回檔取絕對值，條長代表跌多深），d 一律用原值算差距。
  var AX = [
    { k: 'ov', dir: 'low', src: 'ov', lab: '分散度',
      val: function (v) { return v; },
      vtxt: function (v) { return v.toFixed(1) + '%'; },
      axis: function (mv, ov) {
        return { lo: 0, hi: top(ovc.p90, mv, ov), org: 0, ref: ovc.p50 };
      },
      say: function (me, ot, d) {
        return '跟現有持股的平均重疊 ' + me.toFixed(1) + '%，比 ' + ot.c + ' ' +
          (d < 0 ? '低 ' : '高 ') + Math.abs(d).toFixed(1) + ' 個百分點。' +
          (d < 0 ? '加進去之後，整體才不是同一批股票。'
                 : '加進去之後，整體還是同一批股票。');
      } },
    { k: 't3', dir: 'low', src: 't3', lab: '類股集中',
      val: function (v) { return v; },
      vtxt: function (v) { return v.toFixed(1) + '%'; },
      axis: function () { return { lo: 0, hi: 100, org: 0, ref: sec.p50 }; },
      say: function (me, ot, d) {
        var r = sec.rank(me);
        return '前三大類股合計 ' + me.toFixed(1) + '%，比 ' + ot.c + ' ' +
          (d < 0 ? '少 ' : '多 ') + Math.abs(d).toFixed(1) + ' 個百分點。' +
          (r != null ? '兩檔都在全體的中位數 ' + sec.p50.toFixed(1) + '% 以' +
            (me <= sec.p50 ? '下' : '上') + '（這檔第 ' + r.toFixed(0) + ' 百分位），' +
            '這 ' + Math.abs(d).toFixed(1) + ' 個百分點的差距在分布裡不算大。' : '');
      } },
    { k: 'dn', dir: 'high', src: 'p', lab: '回檔幅度',
      val: function (v) { return Math.abs(v); },
      vtxt: function (v) { return Math.abs(v).toFixed(2) + '%'; },
      axis: function (mv, ov) {
        var mk = (M && M.dn != null) ? Math.abs(M.dn) : 0;
        return { lo: 0, hi: top(pc.dn90, Math.abs(mv), Math.abs(ov)), org: 0,
                 ref: mk || null };
      },
      say: function (me, ot, d, meP, otP) {
        return '非多頭的下跌日平均跌 ' + Math.abs(meP).toFixed(2) + '%，是大盤的 ' +
          mul(meP, M && M.dn) + ' 倍；' + ot.c + ' 跌 ' + Math.abs(otP).toFixed(2) +
          '%，' + mul(otP, M && M.dn) + ' 倍。';
      } },
    { k: 'up', dir: 'high', src: 'p', lab: '反彈跟進',
      val: function (v) { return v; },
      vtxt: function (v) { return _swevPct(v, 2); },
      axis: function (mv, ov) {
        var mk = (M && M.up != null) ? M.up : 0;
        return { lo: 0, hi: top(pc.up90, mv, ov), org: 0, ref: mk || null };
      },
      say: function (me, ot, d, meP, otP) {
        return '大盤上漲的日子平均跟到 ' + _swevPct(meP, 2) + '，是大盤的 ' +
          mul(meP, M && M.up) + ' 倍；' + ot.c + ' 跟到 ' + _swevPct(otP, 2) + '，' +
          mul(otP, M && M.up) + ' 倍。' +
          (upShare != null ? '非多頭的 ' + M.n + ' 天裡有 ' + M.nUp + ' 天上漲，佔 ' +
            upShare.toFixed(0) + '%，每一個上漲日差 ' + Math.abs(d).toFixed(2) +
            ' 個百分點。' : '');
      } }
  ];

  // 回傳 {gain:[], cost:[]}：同一個面向只會落在其中一邊，兩檔持平就兩邊都不寫。
  function split(me, ot) {
    var g = [], c = [];
    AX.forEach(function (x) {
      var mv, ov;
      if (x.src === 'p') {
        if (!ok(me.p) || !ok(ot.p)) return;
        mv = me.p[x.k]; ov = ot.p[x.k];
      } else {
        mv = me[x.src]; ov = ot[x.src];
        if (mv == null || ov == null) return;
      }
      var d = mv - ov;
      if (Math.abs(d) < 0.005) return;              // 兩檔實質持平，不硬分邊
      var better = (x.dir === 'low') ? (d < 0) : (d > 0);
      var txt = oBar(x.lab, x.val(mv), x.val(ov), x.axis(mv, ov),
        x.vtxt(mv), x.say(mv, ot, d, mv, ov));
      (better ? g : c).push(txt);
    });
    return { gain: g, cost: c };
  }

  // 底線：任何一欄都不准只印文字。印不出數字就指名缺的是哪一個數字、為什麼缺。
  function fallback(me, ot, which) {
    var miss = [];
    if (me.ov == null || ot.ov == null) miss.push('重疊度（成份股名單沒抓到）');
    if (me.t3 == null || ot.t3 == null) miss.push('類股分布（類股對照沒抓到）');
    if (!ok(me.p)) miss.push('非多頭表現（' + me.c + ' 的樣本' +
      (me.p ? '只有 ' + me.p.n + ' 天' : '沒有日線') + '）');
    else if (!ok(ot.p)) miss.push('非多頭表現（' + ot.c + ' 的樣本' +
      (ot.p ? '只有 ' + ot.p.n + ' 天' : '沒有日線') + '）');
    if (miss.length) {
      return '這一欄算不出來，缺的是：' + miss.join('、') + '。補到資料才排得出' +
        (which === 'gain' ? '取得' : '代價') + '。';
    }
    return '四個面向（重疊度、類股集中、回檔幅度、反彈跟進）兩檔算出來一樣，' +
      '這一欄沒有東西可排。';
  }

  // 前提：樣本天數。兩檔的平均不是同一個可信度，少的那一檔要先講。
  function preOf(me, ot) {
    if (!me.p) return me.c + ' 沒有日線，第三段那幾個平均算不出來。';
    if (me.p.short) return me.c + ' 的非多頭樣本只有 ' + me.p.n +
      ' 天，第三段的平均還不能當結論用。';
    if (ok(ot.p) && me.p.n < ot.p.n) {
      return '非多頭樣本只有 ' + me.p.n + ' 天，' + ot.c + ' 有 ' + ot.p.n +
        ' 天，大盤 ' + (M ? M.n : '—') + ' 天。上面的回檔幅度與反彈跟進還不穩，' +
        '不能跟另一張卡的同一欄等重看待。';
    }
    return null;
  }

  var row = function (title, gain, cost, pre) {
    var li = function (arr) {
      return '<ul class="swev-opt-l">' +
        arr.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul>';
    };
    return '<div class="swev-opt"><div class="swev-opt-t">' + title + '</div>' +
      '<div class="swev-opt-c"><b>取得</b></div>' + li(gain) +
      '<div class="swev-opt-c"><b>代價</b></div>' + li(cost) +
      (pre ? '<div class="swev-opt-c"><b>前提</b>　' + pre + '</div>' : '') + '</div>';
  };

  var h = '<div class="swev-opts">';
  [[0, 1], [1, 0]].forEach(function (ix) {
    var me = side[ix[0]], ot = side[ix[1]];
    var sp = split(me, ot);
    h += row('加碼 ' + me.c,
      sp.gain.length ? sp.gain : [fallback(me, ot, 'gain')],
      sp.cost.length ? sp.cost : [fallback(me, ot, 'cost')],
      preOf(me, ot));
  });

  // 留現金：取得與代價一樣要有數字，來源是大盤那一列。
  // 標題不掛「或加既有部位」：那要用合併後的表現才算得出來，這一頁沒有那份資料。
  var cashG, cashC, cashPre = null;
  if (M && M.n && M.nDn != null && M.dn != null) {
    cashG = ['非多頭的 ' + M.n + ' 天裡有 ' + M.nDn + ' 天下跌（佔 ' + dnShare.toFixed(0) +
      '%），大盤平均跌 ' + Math.abs(M.dn).toFixed(2) + '%，現金那一份不跟著跌。'];
    cashC = ['另外 ' + M.nUp + ' 天上漲（佔 ' + upShare.toFixed(0) + '%），大盤平均漲 ' +
      _swevPct(M.up, 2) + '，現金那一份也不跟著漲。'];
  } else {
    cashG = ['大盤的非多頭日線算不出來，這一欄排不出數字。'];
    cashC = ['大盤的非多頭日線算不出來，這一欄排不出數字。'];
  }
  cashPre = '加既有部位是另一條路，要用合併後的表現才量得出來，這一頁沒有那份資料。';
  h += row('兩檔都不加，先留現金', cashG, cashC, cashPre);
  h += '</div>';
  // 不在這一頁的面向只講一次，不在每張卡重複（重複等於把頁面層級的話塞進指標層級）。
  h += '<div class="set-hint">橫條是這張卡那一檔，藍線是另一檔，虛線是基準：' +
    '分散度與類股集中的基準是全體 ETF 的中位數（' + (ovc.p50 != null ? ovc.p50.toFixed(1) : '—') +
    '%、' + (sec.p50 != null ? sec.p50.toFixed(1) : '—') + '%），回檔幅度與反彈跟進的基準是大盤。' +
    '類股集中的中位數取自 ' + sec.n + ' 檔台股部位為主的 ETF（全部 ' + sec.all +
    ' 檔裡，台股名單占比低於 ' + sec.listedCut.toFixed(1) +
    '% 的全球型不納入，那條界線是 listed 排序後最大的一道斷層，不是自訂）。' +
    '條長代表在全體 ETF 裡的位置：軸的上緣是全體第 90 百分位（重疊度 ' +
    (ovc.p90 != null ? ovc.p90.toFixed(1) : '—') + '%、回檔 ' +
    (pc.dn90 != null ? pc.dn90.toFixed(2) : '—') + '%、反彈 ' +
    (pc.up90 != null ? pc.up90.toFixed(2) : '—') + '%，類股集中的軸是 0 到 100%）。' +
    '每一條各自一個軸，同一條之內比長度，跨條只比方向。<br>' +
    '三張卡都只用這一頁量得到的四個面向。' +
    '配息、費用率、規模、流動性沒有進這份資料，' +
    '留現金少掉的那段配息也一樣，要另外查才算得出來。</div>';
  return h;
}


// ── 決策視圖 ──

function _swevDecHtml(a, b) {
  var held = _swevHeld();
  if (!held.length) {
    return '<div class="set-hint">讀不到持股，重疊度要跟現有持股比才有意義。' +
      '先到持股庫存讓它載入一次再回來。</div>';
  }
  var cuts = _swevOvCuts();
  var e1 = _swevEv1(a, b, held, cuts);
  var e2 = _swevEv2(a, b);
  var e3 = _swevEv3(a, b);
  var h = '';
  // 選項放最上面：那是結論。三段依據是支持它的材料，材料排在結論後面。
  h += '<div class="sub-title">選項</div>' + _swevOptionsHtml(a, b, e1, e2, e3);
  h += '<div class="sub-title">一　成份股重疊度</div>' + e1.html;
  h += '<div class="sub-title">二　類股分布與走勢</div>' + e2.html;
  h += '<div class="sub-title">三　非多頭實際表現</div>' + e3.html;
  return h;
}


// ── 分析視圖：六欄推理鏈 ──

function _swevField(t, v) {
  return '<dt>' + t + '</dt><dd>' + v + '</dd>';
}

function _swevAnaHtml(a, b) {
  var cuts = _swevOvCuts();
  var r = _swevData.regime;
  var h = '<div class="sub-title">說明</div>';

  h += '<div class="swev-card"><div class="swev-card-t">成份股重疊度</div><dl class="detail-note nb-keep swev-dl">';
  h += _swevField('定義',
    '兩檔成份股權重取較小值相加。A 持有台積電 9%、B 持有 5%，這一檔就貢獻 5%。' +
    '全部加總就是「這兩檔實際上買到同一批股票的比例」。成份股名單來自 MoneyDJ 與 CMoney，每日更新。');
  h += _swevField('比較基準',
    '不是跟 40% 這種印象數字比。把所有有名單的 ETF 兩兩算一遍，共 ' + cuts.n +
    ' 組，取分位數當門檻：第 50 百分位 ' + cuts.p50.toFixed(1) + '%、第 75 百分位 ' +
    cuts.p75.toFixed(1) + '%、第 90 百分位 ' + cuts.p90.toFixed(1) +
    '%。上面標成高重疊的，是超過第 90 百分位的那些。');
  h += _swevField('白話意義',
    '重疊 50% 代表把這檔加進去，有一半的錢是在買你已經有的東西。' +
    '分散沒有增加，但手續費與稅照付。');
  h += _swevField('機制',
    'ETF 的淨值是成份股加權而來。兩檔若壓在同一批股票上，同一則利空會同時打到兩邊的淨值，' +
    '而不是一邊跌一邊撐。這跟「同一個類股」還不一樣：同類股至少是不同公司，' +
    '重疊是連公司都一樣。所以重疊度講的是「未來會不會一起跌」的結構原因，' +
    '不是過去有沒有一起跌。');
  h += _swevField('行動含義',
    '重疊高的那檔，加碼之後要重算整體的單一持股上限。原本分散在兩檔的部位，' +
    '可能合起來讓某一檔個股超過你能接受的比重。');
  h += _swevField('不能告訴你',
    '只看得到名單上的股票。期貨與選擇權部位不在名單裡，而多方台指期等於持有整個大盤，' +
    '跟每一檔台股部位都重疊。所以名單外占比高的標的，這個數字是低估的。' +
    '要配上下面的類股分布一起看，才知道名單外那塊有多大。');
  h += '</dl></div>';

  h += '<div class="swev-card"><div class="swev-card-t">類股分布與走勢</div><dl class="detail-note nb-keep swev-dl">';
  h += _swevField('定義',
    '把成份股依證交所產業別歸類，權重相加。類股走勢是該類股所有成份股的等權日報酬累計，' +
    '不是證交所的市值加權類股指數，兩者數字不會一樣。目前涵蓋 ' +
    Object.keys(_swevData.sectors).length + ' 類、' + _swevData.days.length + ' 個交易日。');
  h += _swevField('比較基準',
    '兩檔同一張表並排，直接比同一個類股的權重差距。類股走勢則是跟其他類股比同期間的累計。');
  h += _swevField('白話意義',
    '這檔的錢實際壓在哪幾種生意上。權重最高的兩三類如果近期都走弱，' +
    '它的淨值就很難獨自撐住。');
  h += _swevField('機制',
    '台股有類股輪動：資金在半導體、金融、傳產之間移動，不是全市場齊漲齊跌。' +
    '所以兩檔即使重疊度低，只要壓在同一個類股，輪動到那一類時還是會一起走。' +
    '反過來說，權重分散在多個類股的標的，單一類股退潮時被拖累的幅度比較小。');
  h += _swevField('行動含義',
    '看權重最高那兩三類最近的方向。候選檔壓最重的類股近期落後時，' +
    '要把它當成「這筆錢進去之後會跟著那一類走」，而不是獨立的一檔。' +
    '配息與費用不在這一頁的資料裡，要判斷那一面要另外查。');
  h += _swevField('不能告訴你',
    '等權報酬會放大小型股的影響，跟市值加權的官方類股指數不同，不能拿來跟新聞上的類股指數對照。' +
    '另外近 20 日只是近期方向，不代表趨勢；要配上近 60 日一起看，' +
    '兩個期間方向不一致時，代表這一類正在轉向，單看哪一個都會誤判。');
  h += '</dl></div>';

  h += '<div class="swev-card"><div class="swev-card-t">非多頭實際表現</div><dl class="detail-note nb-keep swev-dl">';
  h += _swevField('定義',
    '用各檔的還原收盤算逐日報酬，只留非多頭的日子，再分成大盤上漲與大盤下跌兩組，' +
    '各算平均。最慘十天是大盤跌最深的十個交易日，把這檔同一天的報酬加起來。' +
    '同跌比例是大盤下跌的日子裡，這檔也收黑的天數占比。');
  h += _swevField('比較基準',
    '表上第一列固定是大盤，所有數字都跟它對照。跟大盤比才看得出是跟著走、放大走，' +
    '還是走自己的。');
  h += _swevField('白話意義',
    '「下跌日跌 2.85%、大盤跌 1.07%」就是大盤跌一塊錢的時候，這檔跌快三塊。' +
    '不用換算，就是這個意思。');
  h += _swevField('機制',
    '為什麼放大：高權重集中在少數股票，加上成份股彼此相關，同族群一起跌，' +
    '所以淨值的波動比大盤大。主動式還多一層，經理人的持股集中度通常比被動指數高。' +
    '為什麼有的檔跌得少：權重分散在多個類股，或持股是防禦性類股，' +
    '資金從電子撤出時不一定會同時撤出它們。');
  h += _swevField('行動含義',
    '這組數字決定「加碼之後，下一次大盤回檔時整體帳面會難看到什麼程度」。' +
    '它不決定要不要加碼，只決定加多少才在你能看的範圍內。');
  h += _swevField('不能告訴你',
    '樣本天數差很多的兩檔不能直接比。新上市的標的只有不到一百天，' +
    '而且那一百天剛好是同一段行情，換一段市況數字可能完全不同。' +
    '平均也藏不住極端：平均跌 2% 可以是天天跌 2%，也可以是大部分小跌、少數幾天崩掉。' +
    '要配上最慘十天合計才看得出是哪一種。');
  h += '</dl></div>';

  h += '<details class="swev-det"><summary>驗證過程</summary><div class="swev-detbody">';
  h += '<div class="swev-vnote">市況門檻怎麼來的：把大盤還原報酬指數的 ' + r.win +
    ' 日報酬排序，取三分位。最高那三分之一算多頭，門檻 ' + _swevPct(r.cut, 2) +
    '。門檻是資料切出來的，不是挑一個好看的數字。</div>';
  var g = _swevData.gaps || {};
  h += '<div class="swev-vnote">涵蓋範圍：成份股名單 ' + Object.keys(_swevData.mix).length +
    ' 檔 ETF，聯集 ' + Object.keys(_swevData.cat).length + ' 檔台股，' +
    '全部查到產業別與日線。' + ((g.noDayk && g.noDayk.length) ?
      '另有 ' + g.noDayk.length + ' 檔 ETF 網站沒有存日線，算不出實際表現，選單上已標示。' : '') +
    '資料日 ' + _swevData.saved + '。</div>';
  h += '</div></details>';
  return h;
}


// ── 畫面 ──

function renderSwapEv() {
  var wrap = document.getElementById('wt-swev-wrap');
  if (!wrap) return;
  if (!_swevData) {
    wrap.innerHTML = '<div class="set-hint">' +
      (_swevErr ? ('讀不到換股評估資料（' + _swevErr + '）。資料由每日排程產生，' +
        '如果剛部署過，重新整理一次再看。') : '載入中…') + '</div>';
    return;
  }
  var pick = _swevPick(), a = pick[0], b = pick[1];
  var view = _swevViewSel();
  var h = '';
  // 頁面層級的說明只放這一次，不穿插在證據之間
  h += '<div class="nv-note"><b>非多頭市況下</b>，兩檔候選與現有持股的關係。' +
    '三項依據並排：<b>成份股重疊度</b>、<b>類股分布與走勢</b>、<b>非多頭實際表現</b>。' +
    '前兩項是結構，指向未來會不會一起跌；第三項是已實現，記錄過去確實一起跌了沒。' +
    '資料日 ' + _swevData.saved + '。</div>';
  h += '<div class="swev-bar">' + _swevSelHtml(0, a) + _swevSelHtml(1, b) +
    '<span class="swev-tabs">' +
    '<button class="pv-tab' + (view === 'dec' ? ' on' : '') + '" onclick="swevView(\'dec\')">決策</button>' +
    '<button class="pv-tab' + (view === 'ana' ? ' on' : '') + '" onclick="swevView(\'ana\')">分析</button>' +
    '</span></div>';
  if (!a || !b) {
    h += '<div class="set-hint">選兩檔要比較的標的。' +
      '選單裡是有成份股名單的標的，標了「無實際表現」的代表網站沒有存它的日線，' +
      '重疊度與類股分布照樣算得出來，只有第三段的實際表現會缺。</div>';
  } else if (a === b) {
    h += '<div class="set-hint">兩邊選到同一檔，換一檔再比。</div>';
  } else {
    h += (view === 'ana') ? _swevAnaHtml(a, b) : _swevDecHtml(a, b);
  }
  wrap.innerHTML = h;
}

async function startSwapEv(force) {
  if (_swevBusy) return;
  _swevBusy = true;
  try {
    // 重疊度要跟現有持股比，所以先確保持股已經載入過
    if (typeof hdHoldings === 'function' && !_swevHeld().length &&
        typeof hdRoleLoad === 'function') {
      try { await hdRoleLoad(); } catch (e) {}
    }
    if (!_swevData || force) {
      renderSwapEv();
      await swevLoad(force);
    }
    renderSwapEv();
  } finally {
    _swevBusy = false;
  }
}
