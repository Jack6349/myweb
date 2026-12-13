// 股利總管 Web — 配息變化（股利估算頁的一個區塊）
//
// 為什麼：每一檔的配息走勢圖與除息紀錄本來只在「關注股票」逐檔展開時才看得到，
// 十四檔就是展開十四次，看完最後一檔已經忘了第一檔。這一頁把同一組圖表一次排出來，
// 並在代號旁標出最近一期是不是調降，讓「要不要換股」有一個起點。
//
// 圖與表完全沿用既有的那一組，不另寫一份：同一個數字在兩頁長得不一樣的話，
// 看到差異的人會先懷疑是哪一邊算錯。
//
// 警示（規則由使用者定）：
//   紅＝最近一期已公告但還沒除息，而且金額低於前一期（還來得及反應）
//   黃＝最近一期已經除息，而且金額低於前一期（已經少領了）
// 顏色在這裡是急迫度，不是漲跌。
//
// 走向分組：升（連升、轉升）／持平（固定、升後平、降後平）／降（轉降、連降）。
// 「降後平」歸持平：同一個金額已經穩住三期以上，當作已經止穩。
// 只配過兩期、推不出走向的，直接比那兩期的高低（使用者指定）；只有一期的沒得比。

var _dtRows = [], _dtBusy = false, _dtDone = false;
var _dtSortKey = 'dir', _dtSortAsc = false;
var DT_SORT_LS = 'divtrend_sort_v1';
try {
  var _dtS = JSON.parse(localStorage.getItem(DT_SORT_LS) || 'null');
  if (_dtS && _dtS.k) { _dtSortKey = (_dtS.k === 'alert') ? 'dir' : _dtS.k; _dtSortAsc = !!_dtS.a; }
} catch (e) {}

var DT_KEYS = [
  { k: 'dir',   label: '警示／走向' },
  { k: 'code',  label: '代碼' },
  { k: 'yCost', label: '成本預估年配' },
  { k: 'yEst',  label: '現價預估年配' },
  { k: 'yCons', label: '保守年配' }
];

// 走向分七級，降冪由「降最多」排到「連升」。
// 分數高的排前面（降冪），同為下降時再比降幅。
var DT_BUCKET = {
  '下降':   { s: 6, cls: 'dn' },
  '降轉平': { s: 5, cls: 'dn2' },
  '固定':   { s: 4, cls: 'flat' },
  '升轉平': { s: 3, cls: 'up2' },
  '平轉升': { s: 2, cls: 'up' },
  '上升':   { s: 1, cls: 'up' },
  '連升':   { s: 0, cls: 'up' }
};
// 既有走向用語 → 這一頁的七級。連降與轉降都是「下降」，差別改用降幅表達。
var DT_MAP = { '連降': '下降', '轉降': '下降', '降後平': '降轉平', '固定': '固定',
               '升後平': '升轉平', '轉升': '平轉升', '連升': '連升' };

// 目前持股（已出清的不列：配息再怎麼變都與現在無關）。
// 來源與換股試算同一份持股股數表，不自己從券商庫存列重組：
// 庫存列的欄位名稱是 quantity 不是 shares，自己數一次就有數錯的機會。
function _dtCodes() {
  // 不列入的個股沿用持股評比那份名單，不自己再寫一份
  var skip = (typeof HD_EXCLUDE !== 'undefined' && HD_EXCLUDE) || {};
  var sm = (typeof _sharesMap !== 'undefined' && _sharesMap) || null;
  if (sm && Object.keys(sm).length) {
    return Object.keys(sm).filter(function (c) { return sm[c] > 0 && !skip[c]; });
  }
  var ps = (typeof _positions !== 'undefined' && _positions) || [];
  var seen = {}, out = [];
  ps.forEach(function (p) {
    var c = String(p.code), q = (p.quantity != null) ? p.quantity : p.shares;
    if (!c || seen[c] || skip[c] || !(q > 0)) return;
    seen[c] = 1; out.push(c);
  });
  return out;
}

// 取樣區間＝旁邊那張圖與那張表的區間（近兩年，與 _esRecTable 的 730 天同一條線）。
// 不取全部：00929 全部有 42 期、回溯到 2023，但表只列 25 期。
// 走向寫「42 期」、表上數得出 25 期，就是同一張卡自己對不起來。
function _dtRecs(code) {
  var today = (typeof _divTwDate === 'function') ? _divTwDate().iso : '';
  var cut = today ? _esIso(Date.parse(today) - 730 * 86400000) : '';
  return ((typeof _divRecMap !== 'undefined' && _divRecMap[code]) || [])
    .filter(function (r) { return r.exDate && r.amount > 0 && (!cut || r.exDate >= cut); })
    .slice().sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
}

// 官方規格寫明不分配收益的（例：00407A 主動凱基台灣，收益分配欄「不分配收益」）。
// 這種檔不是「還沒配」，是這輩子都不會配，三個年配算出來都是零或無意義，
// 走向也沒有東西可走。與「尚未配息」分開：一個在等，一個不會來。
function _dtNoPay(code) {
  if (typeof _divFreqOverride === 'function' && _divFreqOverride(code)) return false;
  var m = (typeof _divMeta !== 'undefined' && _divMeta[code]) || null;
  return !!(m && /不配|不分配/.test(String(m.dist || '')));
}

// 還沒配過的檔：「尚未配息」四個字沒有資訊，旁邊三個「—」已經說完同一件事。
// 有資訊的是宣告頻率、上市多久、依那個頻率算應該已經配過幾次。
// 00405A 季配、上市 6 個月、兩個應配週期過了還沒紀錄，跟 00402A 年配、上市 6 個月、
// 第一個年度都還沒走完，是兩回事，但舊標籤把它們寫成同一句話。
function _dtPending(code) {
  var m = (typeof _divMeta !== 'undefined' && _divMeta[code]) || null;
  var step = (typeof _divFreqOverride === 'function') ? _divFreqOverride(code) : null;
  var lis = m && m.listed ? String(m.listed).replace(/\./g, '-') : null;
  var mo = null;
  if (lis) {
    var t = Date.parse(lis);
    if (!isNaN(t)) mo = Math.floor((Date.now() - t) / 86400000 / 30.44);
  }
  var cyc = (step && mo != null) ? Math.floor(mo / step) : null;
  return { step: step, months: mo, cycles: cyc };
}

// 趨勢判定抽出來共用：股利估算的個股明細要顯示同一個結果，
// 同一檔在兩頁不能有兩種說法。
// 不讓那邊直接呼叫 _dtRow：_dtRow 會回頭取股利估算算好的殖利率，
// 個股明細再呼叫 _dtRow 就繞成無窮迴圈。這裡只碰除息紀錄，不碰任何殖利率。
//
// pct＝最近一期與前一期的變動幅度。降轉平、升轉平、固定一律 0%：
// 最近一期確實沒有動，往哪邊走過由趨勢那一欄講。
function dtTrendOf(code) {
  var recs = _dtRecs(code);
  var seq = recs.map(function (x) { return x.amount; });
  var tr = (seq.length >= 2 && typeof _esTrend === 'function') ? _esTrend(seq) : null;
  var bucket;
  if (seq.length < 2) bucket = seq.length ? '固定' : null;
  else if (seq.length === 2) bucket = seq[1] > seq[0] ? '上升' : (seq[1] < seq[0] ? '下降' : '固定');
  else bucket = DT_MAP[tr] || '固定';
  var last = seq[seq.length - 1], prev = seq[seq.length - 2];
  var pct = (prev > 0 && last != null) ? (last - prev) / prev * 100 : null;
  return { bucket: bucket, trend: tr, seqN: seq.length, pct: pct, recs: recs };
}

// 配息頻率與除息月份：與股利估算的個股明細共用同一支（_divFreqMonths），
// 補齊規則、星號、「…」三件事都跟那邊一致，兩頁不會各寫各的。
function _dtFreqHtml(code) {
  var step = (typeof _divFreqOverride === 'function') ? _divFreqOverride(code) : null;
  if (!step) return '';
  var nm = (typeof DIV_FREQ_NAME !== 'undefined' && DIV_FREQ_NAME[step]) || (12 / step) + ' 次/年';
  var fo = (typeof _divFreqMonths === 'function') ? _divFreqMonths(code, step) : null;
  var txt = nm, tip = '宣告的配息頻率，取自官方規格或手動設定';
  if (fo) {
    var dv = {};
    fo.derived.forEach(function (x) { dv[x] = 1; });
    txt += '(' + fo.ms.map(function (x) {
      return dv[x] ? '<span class="divest-fmo-d">' + x + '*</span>' : x;
    }).join(',') + (fo.partial ? '…' : '') + ')';
    tip = fo.derived.length
      ? '標 * 的月份還沒實際除息過，是依' + (fo.measured ? '這一檔實測的間隔' : '宣告的頻率')
        + '（' + step + ' 個月）往後推的'
        + (fo.measured ? '' : '；這一檔自己的間隔還沒量到，只有一期紀錄')
      : fo.partial
        ? '這一檔實測的除息間隔不等於宣告的頻率，不照間隔往後推：推出來會錯月份。列出的是已經發生的'
        : '實際的除息月';
  }
  return '<span class="dt-freq" title="' + tip + '">' + txt + '</span>';
}

function _dtRow(code) {
  var recs = _dtRecs(code);
  var last = recs[recs.length - 1], prev = recs[recs.length - 2];
  var today = (typeof _divTwDate === 'function') ? _divTwDate().iso : '';
  var cut = (last && prev && last.amount < prev.amount)
    ? (last.exDate > today ? 'red' : 'yellow') : null;
  // 警示排序看的是降了多少，不是降了沒有：只看有沒有的話，排出來跟走向那一欄一模一樣
  var cutPct = cut ? (prev.amount - last.amount) / prev.amount * 100 : null;
  var r = (typeof esMetricsFor === 'function') ? esMetricsFor(code) : null;
  // 走向用這張卡片自己列出的那兩年序列判定，不用評比頁的短區間。
  // 評比頁依配息頻率取樣（半年配只看近 12 個月＝2 期），00923 因此被標成「平轉升」，
  // 但旁邊的表列著 0.770 → 0.923 → 1.710 → 3.050 四期連升，同一張卡兩種說法。
  // 標籤要跟看得到的證據一致，所以這裡改用整張表的期數。
  var seq = recs.map(function (x) { return x.amount; });
  var _t = dtTrendOf(code);
  var tr = _t.trend, bucket = _t.bucket;
  var hold = (typeof _esHold === 'function') ? _esHold(seq) : null;
  var name = (typeof _esNameOf === 'function') ? _esNameOf(code)
    : ((typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].name) || '');
  // 預估年配：與股利估算同一個算法，直接取那邊算好的
  var s = ((typeof _divEstResult !== 'undefined' && _divEstResult && _divEstResult.stocks) || [])
    .filter(function (x) { return x.code === code; })[0];
  var m = (s && typeof _divStockMetrics === 'function') ? _divStockMetrics(s) : null;
  var yEst = (m && m.yld != null) ? m.yld : _dtEstFallback(code, recs);
  // 成本版直接取股利估算算好的那一份（那邊叫「成本殖利率」）：
  // 分子與現價版同一個年化每股配息，分母換成券商的持股成本均價。
  // 同一個數字不自己再算一套，兩套遲早會對不起來。
  var yCost = (m && m.cyld != null) ? m.cyld : null;
  var nop = _dtNoPay(code);
  return {
    code: code, name: name, cut: cut, cutPct: cutPct, r: r,
    bucket: bucket, trend: tr, seqN: seq.length, hold: hold, noPay: _dtNoPay(code),
    recs: recs, last: last, prev: prev,
    yEst: nop ? null : yEst, yCost: nop ? null : yCost,
    yCons: nop ? null : ((r && r.yCons != null) ? r.yCons : _dtConsFallback(code, recs))
  };
}

// 預估年配優先取股利估算算好的那一份：同一個數字在兩個區塊不該有兩種算法。
// 那一份還沒算完時才自己算一次，公式相同（最近一期每股 × 一年期數 ÷ 現價）。
function _dtEstFallback(code, recs) {
  var last = recs[recs.length - 1];
  if (!last || !(last.amount > 0)) return null;
  var px = ((typeof _rows !== 'undefined' && _rows[code] && _rows[code].close > 0) ? _rows[code].close : null)
    || ((typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].reference) || null);
  if (!px) return null;
  var step = (typeof _divInferStep === 'function') ? _divInferStep(recs) : 12;
  return last.amount * (12 / step) / px * 100;
}

// 保守年配同理：評比頁算好就用它的，沒有才自己算（取樣區間內最低一期 × 一年期數 ÷ 現價）。
// 00996A 只配過一期，評比頁沒有它的值，但「最低一期」就是那一期，算得出來。
// 預估有值、保守卻留空白，會讓人以為算壞了。
function _dtConsFallback(code, recs) {
  if (!recs.length) return null;
  var px = ((typeof _rows !== 'undefined' && _rows[code] && _rows[code].close > 0) ? _rows[code].close : null)
    || ((typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].reference) || null);
  if (!px) return null;
  var mn = Math.min.apply(null, recs.map(function (x) { return x.amount; }));
  if (!(mn > 0)) return null;
  var step = (typeof _divInferStep === 'function') ? _divInferStep(recs) : 12;
  return mn * (12 / step) / px * 100;
}

// 排序：缺值一律沉底，不論升冪降冪。缺值跟著方向跑的話，
// 切一次方向就會有一整排「—」擋在最前面。
function _dtCmp(a, b) {
  var k = _dtSortKey, sgn = _dtSortAsc ? 1 : -1;
  if (k === 'code') return (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) * sgn;
  // 還沒配過息的檔沒有配息可比，任何一種排序都放最後（只有依代碼排序時照代號歸位）
  var ea = !a.recs.length, eb = !b.recs.length;
  if (ea !== eb) return ea ? 1 : -1;
  if (ea && eb) {
    // 同樣沉底，「不配息」再排在「尚未配息」之後：一個不會來，一個在等
    if (!a.noPay !== !b.noPay) return a.noPay ? 1 : -1;
    return a.code < b.code ? -1 : 1;
  }
  var va, vb;
  if (k === 'dir') { va = _dtScore(a); vb = _dtScore(b); }
  else { va = a[k]; vb = b[k]; }
  var na = (va == null), nb = (vb == null);
  if (na && nb) return a.code < b.code ? -1 : 1;
  if (na) return 1;
  if (nb) return -1;
  if (va === vb) return a.code < b.code ? -1 : 1;
  return (va < vb ? -1 : 1) * sgn;
}

// 走向的排序值：級距為主，同為下降時降幅大的在前
function _dtScore(row) {
  var b = DT_BUCKET[row.bucket];
  if (!b) return null;
  return b.s * 1000 + (row.cutPct || 0);
}

function dtSort(k) {
  if (_dtSortKey === k) _dtSortAsc = !_dtSortAsc;
  else { _dtSortKey = k; _dtSortAsc = (k === 'code'); }
  if (_dtSortKey === 'alert') _dtSortKey = 'dir';          // 舊的「警示」已併入走向
  try { localStorage.setItem(DT_SORT_LS, JSON.stringify({ k: _dtSortKey, a: _dtSortAsc })); } catch (e) {}
  dtRender();
}

function _dtCutHtml(row) {
  if (!row.cut) return '';
  var d = row.prev ? (row.last.amount - row.prev.amount) : 0;
  var pct = (row.prev && row.prev.amount) ? (d / row.prev.amount * 100) : null;
  var t = '最近一期 ' + row.last.amount.toFixed(3) + '，前一期 ' + row.prev.amount.toFixed(3)
    + (pct == null ? '' : '，少 ' + Math.abs(pct).toFixed(1) + '%')
    + (row.cut === 'red'
      ? '。這一期已公告、還沒除息，調整還來得及。'
      : '。這一期已經除息，這筆已經少領了。');
  return '<span class="dt-cut dt-cut-' + row.cut + '" title="' + t + '">⚠'
    + (pct == null ? '' : '<span class="dt-cutp">' + Math.abs(pct).toFixed(0) + '%</span>') + '</span>';
}

function _dtDirHtml(row) {
  if (row.noPay) {
    return '<span class="dt-dir dt-dir-na" title="官方規格的收益分配欄寫明不分配收益，不是還沒配">不配息</span>';
  }
  if (!row.bucket) {
    var p = _dtPending(row.code);
    var lb = p.step ? DIV_FREQ_NAME[p.step] : '頻率未知';
    var det = [];
    if (p.months != null) det.push('上市 ' + p.months + ' 個月');
    if (p.cycles != null) det.push(p.cycles >= 1 ? '已過 ' + p.cycles + ' 期無紀錄' : '首期未到');
    var late = p.cycles >= 1;
    return '<span class="dt-dir dt-dir-na" title="宣告的配息頻率，取自官方規格或手動設定">'
      + lb + '</span>'
      + (det.length ? '<span class="dt-few' + (late ? ' dt-late' : '') + '">' + det.join('，') + '</span>' : '');
  }
  var b = DT_BUCKET[row.bucket];
  var tip = row.seqN === 1 ? '只有一期紀錄，沒有前一期可以比，併入固定'
    : row.seqN === 2 ? '只有兩期，直接比這兩期的高低'
    : ('近兩年 ' + row.seqN + ' 期，看最近一次實際調整的方向'
       + (row.trend && row.trend !== row.bucket ? '（細分是「' + row.trend + '」）' : ''));
  return '<span class="dt-dir dt-dir-' + b.cls + '" title="' + tip + '">' + row.bucket + '</span>'
    + '<span class="dt-few">' + row.seqN + ' 期</span>';
}

function _dtPct(v) { return v == null ? '<span class="flat">—</span>' : v.toFixed(2) + '%'; }

// 等待的進度與停擺門檻。
//
// 門檻取自實測，不自己訂一個好聽的數字：同一台機器連抓三次券商庫存，
// 15.15／15.16／15.18 秒，幾乎沒有離散（券商只回 0.18 秒，其餘是逐檔建倉明細）。
// 一般值取 15 秒；等到兩倍還沒好，就不是慢，是沒回應。
var DT_WAIT_MS = 15200, DT_STALL_MS = DT_WAIT_MS * 2;
var _dtWaitT0 = 0, _dtWaitTimer = null;

// 進度條的 HTML 與股利估算頁共用（divProgBar 在 dividend-est.js）：同一個東西不畫兩套
function _dtBar(pct, warn) {
  if (typeof divProgBar === 'function') return divProgBar(pct, warn);
  return '<div class="dt-prog' + (warn ? ' dt-prog-warn' : '') + '">'
    + '<i style="width:' + Math.max(0, Math.min(100, pct)) + '%"></i></div>';
}
// 等券商庫存：只給一句話的話，卡住跟正常等待長得一模一樣。
// 秒數會動，代表還活著；進度條滿了還在原地，代表該重載了。
function _dtWaitHtml() {
  var el = Date.now() - _dtWaitT0, sec = Math.floor(el / 1000);
  var stall = el >= DT_STALL_MS;
  return '<div class="dt-wait">'
    + '<div>' + (stall
        ? '券商庫存超過 ' + Math.round(DT_STALL_MS / 1000) + ' 秒沒有回應，按頁首「重新載入整頁」。'
        : '待券商庫存載入，如未回應，按頁首「重新載入整頁」。') + '</div>'
    + _dtBar(el / DT_WAIT_MS * 100, stall)
    + '<div class="dt-wait-t">已等 ' + sec + ' 秒（一般約 '
      + Math.round(DT_WAIT_MS / 1000) + ' 秒）</div></div>';
}
function _dtWaitStop() { if (_dtWaitTimer) { clearInterval(_dtWaitTimer); _dtWaitTimer = null; } }
function _dtWaitTick() {
  var el = document.getElementById('dt-wait-box');
  if (!el || !el.offsetParent || _dtRows.length || _dtBusy) { _dtWaitStop(); return; }
  el.innerHTML = _dtWaitHtml();
}
// 讀取階段的進度：幾檔之中的第幾檔，附一條條。卡在第幾檔也看得出來。
function _dtLoadHtml(k, n, what) {
  return '<div class="dt-wait"><div>' + what + ' ' + k + '/' + n + '</div>'
    + _dtBar(n ? k / n * 100 : 0, false) + '</div>';
}
function _dtLoadShow(k, n, what) {
  var wrap = document.getElementById('dchg-wrap');
  if (!wrap || _dtRows.length) return;
  wrap.innerHTML = '<div id="dt-wait-box">' + _dtLoadHtml(k, n, what) + '</div>';
}

function dtRender() {
  var wrap = document.getElementById('dchg-wrap');
  if (!wrap) return;
  if (!_dtRows.length) {
    if (_dtBusy) {
      _dtWaitStop();
      wrap.innerHTML = '<div id="dt-wait-box">' + _dtLoadHtml(0, _dtCodes().length, '讀取配息紀錄') + '</div>';
      return;
    }
    if (!_dtWaitT0) _dtWaitT0 = Date.now();
    wrap.innerHTML = '<div id="dt-wait-box">' + _dtWaitHtml() + '</div>';
    _dtWaitStop();
    _dtWaitTimer = setInterval(_dtWaitTick, 1000);
    return;
  }
  _dtWaitStop();
  var rows = _dtRows.filter(function (r) { return r.name !== undefined; }).slice().sort(_dtCmp);
  var bar = '<div class="dt-bar"><span class="dt-bar-lb">排序</span>'
    + DT_KEYS.map(function (x) {
        var on = _dtSortKey === x.k;
        return '<button class="dt-sb' + (on ? ' on' : '') + '" onclick="dtSort(\'' + x.k + '\')">'
          + x.label + (on ? '<span class="dt-ar">' + (_dtSortAsc ? '▲' : '▼') + '</span>' : '') + '</button>';
      }).join('')
    + '<span class="dt-bar-n">' + rows.length + ' 檔</span></div>';

  var cards = rows.map(function (row) {
    var head = '<div class="es-dhead"><span class="es-dcode code-link" title="看線圖"'
      + ' onclick="event.stopPropagation();openChartPop(\'' + row.code + '\')">' + row.code + '</span>'
      + '<span class="es-dname">' + row.name + '</span>' + _dtCutHtml(row)
      + '<span class="dt-sp"></span>' + _dtDirHtml(row)
      + ((row.noPay || !row.recs.length) ? '' : _dtFreqHtml(row.code))   // 還沒配過的頻率已寫在走向那一格
      // 不配息與還沒配過的都不列三個年配：三個「—」佔一整排，卻只重複標籤已經說過的事
      + ((row.noPay || !row.recs.length) ? ''
        : '<span class="dt-kv"><span class="dt-k">成本預估年配</span>' + _dtPct(row.yCost) + '</span>'
          + '<span class="dt-kv"><span class="dt-k">現價預估年配</span>' + _dtPct(row.yEst) + '</span>'
          + '<span class="dt-kv"><span class="dt-k">保守年配</span>' + _dtPct(row.yCons) + '</span>')
      + '</div>';
    // 沒有任何紀錄的也只列一行：圖與表都是空的，兩個空框不會讓人多知道什麼
    if (row.noPay || !row.recs.length) return '<div class="dt-card dt-card-flat">' + head + '</div>';
    return '<div class="dt-card">'
      + '<div class="es-detail" data-code="' + row.code + '">' + head
        + '<div class="es-dl"><div class="sub-title">配息走勢（近 2 年）</div>'
          + '<div class="divest-hist" data-code="' + row.code + '"><div class="modal-loading">讀取中…</div></div></div>'
        + '<div class="es-dr"><div class="sub-title">配息紀錄（近 2 年，新→舊）</div>'
          + '<div class="es-evt" data-code="' + row.code + '"><div class="modal-loading">讀取中…</div></div></div>'
      + '</div></div>';
  }).join('');

  wrap.innerHTML = bar + cards + _dtNote();
  rows.forEach(function (row) { _dtFill(wrap, row.code); });
}

// 圖與紀錄表：兩邊都用既有的那一份，資料到齊才畫得出來，所以每次重畫都重填一次
function _dtFill(wrap, code) {
  var he = wrap.querySelector('.divest-hist[data-code="' + code + '"]');
  if (he && typeof _divHistDraw === 'function') {
    try { _divHistDraw(he, code); } catch (e) { hush('divtrend', e); }
  }
  var te = wrap.querySelector('.es-evt[data-code="' + code + '"]');
  if (te && typeof _esRecTable === 'function') {
    var recs = _dtRecs(code);
    var base = {};
    (((typeof _esBase !== 'undefined' && _esBase) && _esBase.divs[code]) || [])
      .forEach(function (e) { base[e.ex] = e; });
    var bars = (typeof _esBars !== 'undefined' && _esBars[code]) || null;
    try { te.innerHTML = _esRecTable(code, recs, base, bars); } catch (e) { hush('divtrend', e); }
  }
}

function _dtNote() {
  return '<div class="detail-note"><dl>'
    + '<dt>這一頁在回答什麼</dt><dd>手上每一檔最近一期配息是變多還是變少，一次看完，不用逐檔展開。'
    + '圖與右邊的紀錄表跟「關注股票」展開時是同一份資料，數字不會有兩套。</dd>'
    + '<dt>警示三角</dt><dd>最近一期比前一期少才會出現。'
    + '<span class="dt-cut dt-cut-red">⚠</span>＝那一期已經公告、但還沒除息，現在調整還來得及；'
    + '<span class="dt-cut dt-cut-yellow">⚠</span>＝那一期已經除息，這一筆已經少領了。'
    + '這裡的紅黃是急迫度，不是漲跌。三角後面那個百分比是這一期比前一期少了多少，'
    + '依「警示」排序就是依這個數字由大到小排，不是依紅黃排：'
    + '只看有沒有警示的話，排出來會跟「走向」那一欄一模一樣。</dd>'
    + '<dt>走向分七級，排序也是這七級</dt><dd>降冪由差到好：'
    + '下降（同級再比降幅，降多的在前）、降轉平、固定、升轉平、平轉升、上升、連升。升冪反向。'
    + '「降轉平」是降過但同一個金額已連配三期以上，當作已止穩；「升轉平」同理。'
    + '只有兩期的直接比高低，歸「上升」或「下降」；只有一期的沒有變化可言，歸「固定」。'
    + '還沒配過息的檔不參與排序，一律在最後，只有依代碼排序時才照代號歸位。'
    + '官方規格寫明不分配收益的（例 00407A）標「不配息」，排在最後面。</dd>'
    + '<dt>配息頻率後面的月份</dt><dd>實際的<b>除息月</b>，不是發放月。月配不列月份。'
    + '還沒走完一輪的檔會補齊，補出來的標<span class="divest-fmo-d">*</span>，'
    + '實際除息過之後自己就會變成實測值。補不補看這一檔自己量到的間隔：全部等於頻率才補，'
    + '有一個不等於就不補、改標「…」只列已發生的。原因是章程訂的是「哪幾個月」而不是「每隔幾個月」：'
    + '00922 的條文寫「每年 3 月、10 月起第 45 個營業日前進行分配」，'
    + '三年七次除息的間隔是 5、7、5、7、5、7。'
    + '與股利估算的個股明細同一份判定，兩頁不會各寫各的。</dd>'
    + '<dt>還沒配過的那幾檔寫什麼</dt><dd>不寫「尚未配息」：那句話旁邊的空欄已經說完了。'
    + '改寫宣告頻率、上市幾個月，以及依那個頻率算應該已經配過幾次。'
    + '00405A 季配、上市 6 個月、兩個應配週期過了仍無紀錄，與 00402A 年配、上市 6 個月、'
    + '第一個年度還沒走完，是兩回事。期數由上市至今的月數除以配息間隔推算，'
    + '不是逐一對官方的收益評價日，所以跨在評價日前後時可能差一期。'
    + '這幾檔與不配息的都只列一行：圖與表是空的，三個年配也算不出來。</dd>'
    + '<dt>走向看的是這張卡上的兩年</dt><dd>用右邊那張表的所有期數判定。'
    + '「關注股票」那一頁依配息頻率取較短的區間（半年配只看近 12 個月，等於 2 期），'
    + '所以同一檔在兩邊可能寫不同的字：00923 近兩年 0.770、0.923、1.710、3.050 四期連升，'
    + '在那一頁因為只採到最後兩期而標成轉升。這一頁的標籤要跟旁邊看得到的表一致，所以採整張表。</dd>'
    + '<dt>三個年配是三個問題</dt><dd>分子都一樣（最近一期每股 × 一年期數），差在分母與取樣。'
    + '「成本預估年配」分母是券商的持股成本均價，回答手上這批能領多少，與股利估算的「成本殖利率」同一份數字；'
    + '「現價預估年配」分母是現價，回答現在進場能領多少；'
    + '「保守年配」用近兩年最低的那一期當分子、現價當分母，回答每一期都像最差那一期時剩多少。'
    + '成本版低於現價版代表這檔從你買進之後跌了，高於則是漲了，兩者的差距就是價格變動，與配息政策無關。'
    + '已出清的沒有成本基準，寫「—」。</dd>'
    + '<dt>這一頁不能告訴你什麼</dt><dd>配息變少不等於該換，變多也不等於該留：'
    + '金額變化跟配息來源（本業賺的還是本金配回來）是兩件事，那在配息資料那一頁。'
    + '警示也只看最近一期對前一期，不看配息頻率有沒有改過，'
    + '頻率從月配改季配會讓單次金額自然變大，在這裡會看成「升」。</dd>'
    + '</dl></div>';
}

// 兩年日線同時給圖的折線與紀錄表的填息判斷用。原本兩邊各自抓一份一模一樣的，
// 單檔展開看不出來，一次列十四檔就是抓二十八次。這裡抓一次、兩邊共用。
async function _dtBars(code) {
  var mkt = ((typeof _esBase !== 'undefined' && _esBase && _esBase.c0[code] && _esBase.c0[code].mkt))
    || ((typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].exchange === 'OTC') ? 'OTC' : 'TSE');
  var bars = [];
  if (typeof _esBarsOf === 'function') {
    try { bars = await _esBarsOf(code, mkt); } catch (e) { hush('divtrend', e); }
  }
  if (bars && bars.length && typeof _divPx !== 'undefined' && typeof _divTwDate === 'function') {
    var day = _divTwDate().iso;
    if (!_divPx[code] || _divPx[code].day !== day || !(_divPx[code].bars || []).length) {
      _divPx[code] = { day: day, bars: bars };
    }
  }
  return bars;
}

async function startDivTrend(force) {
  if (_dtBusy) return;
  if (_dtDone && !force) { dtRender(); return; }
  _dtBusy = true;
  var info = document.getElementById('dchg-info');
  var codes = _dtCodes();
  try {
    // 沒有持股就不要去搬那幾份資料檔：它們要跑快一分鐘，跑完也沒有東西可以算
    if (!codes.length) {
      if (info) info.textContent = '待券商庫存';
      return;
    }
    if (info) info.textContent = '讀取配息紀錄…';
    dtRender();                 // 把等候畫面換掉，不要讓舊訊息留在畫面上誤導
    for (var i = 0; i < codes.length; i++) {
      if (info) info.textContent = '讀取配息紀錄 ' + (i + 1) + '/' + codes.length + '（' + codes[i] + '）';
      _dtLoadShow(i, codes.length, '讀取配息紀錄');
      if (typeof _divGetRecs === 'function') {
        try { await _divGetRecs(codes[i], force); } catch (e) { hush('divtrend', e); }
      }
    }
    // 走向、保守年配要評比那幾份資料檔
    _dtLoadShow(codes.length, codes.length, '讀取配息紀錄');
    if (info) info.textContent = '讀取走向與保守年配的資料…';
    if (typeof _esGetBase === 'function') { try { await _esGetBase(false); } catch (e) { hush('divtrend', e); } }
    if (typeof _esLoadFreq === 'function') { try { await _esLoadFreq(); } catch (e) { hush('divtrend', e); } }
    _dtRows = codes.map(_dtRow);
    dtRender();
    // 日線逐檔補，補一檔重畫一檔（先出現的不必等最慢的那一檔）
    for (var k = 0; k < codes.length; k++) {
      if (info) info.textContent = '讀取日線 ' + (k + 1) + '/' + codes.length + '（' + codes[k] + '）';
      await _dtBars(codes[k]);
      var wrap = document.getElementById('dchg-wrap');
      if (wrap) _dtFill(wrap, codes[k]);
    }
    _dtDone = codes.length > 0;
    if (info) info.textContent = codes.length + ' 檔，資料與關注股票同一份';
  } catch (e) {
    hush('divtrend', e);
    if (info) info.textContent = '載入失敗：' + (e && e.message ? e.message : e);
  } finally {
    // 提早結束（沒有持股）也要走到這裡，否則畫面會卡在載入中
    _dtBusy = false;
    dtRender();
  }
}

// 券商庫存載入完成時由 stream.js 叫一次：這一頁可能比庫存先開，
// 開的時候沒有持股可列。等使用者自己發現再按重新整理，等於把系統知道的事情
// 丟給使用者去猜。
function dtOnShares() {
  if (_dtBusy || _dtRows.length) return;
  // offsetParent 為 null＝這一頁或它的任何上層是隱藏的。只看自己那一層會誤判：
  // 整個股利估算收起來的時候，這一頁自己仍然是 display:block。
  var pane = document.getElementById('divest-tab-dchg');
  if (!pane || !pane.offsetParent) return;                          // 沒在看這一頁就不要搶資源
  if (!_dtCodes().length) return;
  startDivTrend(false);
}

function _dtRedrawAll() {
  var w = document.getElementById('dchg-wrap');
  if (w && w.offsetParent && w.querySelector('.divest-hist')) {
    _dtRows.forEach(function (r) { if (r.code) _dtFill(w, r.code); });
  }
}
window.addEventListener('resize', _dtRedrawAll);

// 這一頁可能在還沒顯示出來的時候就把資料備齊了（例如從別的分頁切過來、
// 或先在背景載入）。走勢圖要有寬度才畫得出來，寬度是 0 的時候畫不出任何東西，
// 而且不會自己再試一次，整頁就停在「載入中」。
// 寬度從 0 變成有值時補畫一次，不靠使用者去縮放視窗。
(function () {
  if (typeof ResizeObserver !== 'function') return;
  var started = false;
  function watch() {
    var w = document.getElementById('dchg-wrap');
    if (!w || started) return;
    started = true;
    var lastW = 0;
    new ResizeObserver(function () {
      var now = w.clientWidth;
      if (now > 0 && lastW === 0) _dtRedrawAll();
      lastW = now;
    }).observe(w);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
})();
