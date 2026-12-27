// 股利總管 Web — 重疊矩陣（關注股票的第八個子頁籤）
//
// 持股評比那一頁的重疊度是「這一檔對其他人」，一次只看一檔。
// 這一頁把入選的持股兩兩攤開，看的是結構：哪幾檔其實是同一檔。
//
// 名單與算法完全沿用持股評比（同一份每日快取、同一個 hdOvPair），
// 這一頁不多打任何一次來源，也不自己算一套重疊度。
//
// ── 為什麼要排除一部分持股 ──
// 重疊度比的是成分股名單。一檔的名單裡如果根本沒有台股，拿它跟台股 ETF 比，
// 答案永遠是 0%，那不是「分散得很好」，是「兩張名單寫的不是同一件事」，
// 比較本身沒有意義。所以用「台股占這張名單的多少」當門檻，不寫死代號清單，
// 以後再買到同類的會自動排除。

// 台股代號是純數字，海外是「NVDA US」這種彭博格式或債券的 ISIN（US912810UW61），
// 兩種分得開，所以占比算得出來。
var OVM_TW_MIN = 0.5;   // 台股權重 ÷ 名單總權重，低於此不列入
// 門檻 0.5 的由來：2026-12-14 實測 18 檔庫存，台股占比是 0%（00402A）、0%（00984D）、
// 28%（00988A），其餘 14 檔全部 100%。28% 與 100% 之間沒有任何一檔，空了 72 個百分點，
// 門檻放在這個空隙的中間。不是訂一個「至少要有一半」的標準，是這批資料自己分成兩群。

var OVM_LS = 'ovm_order_v1';
var _ovmOrder = 'avg';   // avg｜code｜pivot:<代號>
var _ovmRankDesc = true;
var _ovmBusy = false;

try { _ovmOrder = localStorage.getItem(OVM_LS) || 'avg'; } catch (e) {}
// 舊版存過「相似分群」，那個排法已經移除，讀到就當預設
if (_ovmOrder === 'cluster') _ovmOrder = 'avg';

// ── 入選的持股 ──
// 三種情況分開：入選、台股太少、名單抓不到。
// 抓不到跟 0% 不是同一件事，混在一起會把「來源掛了」讀成「完全不重疊」。
function ovmPick() {
  var codes = (typeof hdHoldings === 'function') ? hdHoldings() : [];
  var keep = [], drop = [], nolist = [];
  codes.forEach(function (c) {
    var o = (typeof _hdOv !== 'undefined') ? _hdOv[c] : null;
    if (!o || !(o.cov > 0)) { nolist.push(c); return; }
    var tw = 0;
    for (var k in o.w) { if (/^\d{4,6}$/.test(k)) tw += o.w[k]; }
    var r = tw / o.cov;
    if (r >= OVM_TW_MIN) keep.push(c);
    else drop.push({ code: c, tw: r * 100 });
  });
  return { keep: keep, drop: drop, nolist: nolist };
}

// 這一檔對其他每一檔的平均重疊。排序用它，表格最右邊也把它列出來，
// 不然使用者看不到排序是依據什麼。
function ovmAvg(keep, a) {
  var s = 0, n = 0;
  keep.forEach(function (b) {
    if (b === a) return;
    var v = ovmPairVal(a, b);
    if (v != null) { s += v; n++; }
  });
  return n ? s / n : null;
}

function ovmPairVal(a, b) {
  var r = (typeof hdOvPair === 'function') ? hdOvPair(a, b) : null;
  return r ? r.ov : null;
}

// ── 排序 ──
// 三種順序都是「同時重排橫軸與縱軸」，對角線才留得住。
// 只重排其中一軸的話，自己跟自己那一格會散到表格各處，整張表讀不出對稱性。
function ovmOrderOf(keep) {
  var list = keep.slice();
  if (_ovmOrder === 'code') return list.sort();
  var m = /^pivot:(.+)$/.exec(_ovmOrder);
  if (m && list.indexOf(m[1]) >= 0) {
    var p = m[1];
    var rest = list.filter(function (c) { return c !== p; });
    rest.sort(function (x, y) {
      var vx = ovmPairVal(p, x), vy = ovmPairVal(p, y);
      if (vx == null && vy == null) return x < y ? -1 : 1;
      if (vx == null) return 1;
      if (vy == null) return -1;
      return vy - vx;
    });
    return [p].concat(rest);
  }
  // 預設：依平均重疊由高到低
  var avg = {};
  list.forEach(function (a) { var v = ovmAvg(list, a); avg[a] = (v == null) ? -1 : v; });
  return list.sort(function (x, y) { return avg[y] - avg[x] || (x < y ? -1 : 1); });
}
function ovmSetOrder(o) {
  // 已經照這一欄排了，再點一次回到平均排序
  if (_ovmOrder === o) o = 'avg';
  _ovmOrder = o;
  try { localStorage.setItem(OVM_LS, o); } catch (e) {}
  renderOvMatrix();
}
function ovmFlipRank() { _ovmRankDesc = !_ovmRankDesc; renderOvMatrix(); }

// ── 底色分界 ──
// 每次重畫都用「這一批配對自己的分布」重算，不寫死數字。
// 持股換了、檔數變了，分界線跟著變，因為這一頁問的是「這幾檔彼此之間」。
function ovmBands(keep) {
  var v = [];
  keep.forEach(function (a, i) {
    keep.forEach(function (b, j) { if (j > i) { var x = ovmPairVal(a, b); if (x != null) v.push(x); } });
  });
  if (v.length < 4) return null;
  v.sort(function (x, y) { return x - y; });
  function q(p) {
    var i = (v.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return v[lo] + (v[hi] - v[lo]) * (i - lo);
  }
  return { n: v.length, p25: q(.25), p50: q(.5), p75: q(.75), p90: q(.9),
           min: v[0], max: v[v.length - 1] };
}
// 共同檔數的分界，與重疊度各算各的：兩欄量的不是同一件事，
// 共用一組分界會讓「41 檔」跟「87.9%」看起來同一個深淺等級。
function ovmBandsN(v) {
  if (!v || v.length < 4) return null;
  var a = v.slice().sort(function (x, y) { return x - y; });
  function q(p) {
    var i = (a.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return a[lo] + (a[hi] - a[lo]) * (i - lo);
  }
  return { n: a.length, p25: q(.25), p50: q(.5), p75: q(.75), p90: q(.9),
           min: a[0], max: a[a.length - 1] };
}
function ovmLevel(x, b) {
  if (x == null || !b) return 0;
  if (x >= b.p90) return 4;
  if (x >= b.p75) return 3;
  if (x >= b.p50) return 2;
  if (x >= b.p25) return 1;
  return 0;
}

// ── 矩陣 ──
function _ovmName(c) { return (typeof _esNameOf === 'function') ? (_esNameOf(c) || '') : ''; }
function _ovmTip(c) { var n = _ovmName(c); return n ? n.replace(/"/g, '&quot;') + '｜' : ''; }
// 「平均排中段、但單一配對很高」這件事要指得到實際的那一組，不是寫死一組代號與數字。
// 原本寫「00922 跟 00923 那一組是全表最高的 87.9%」，2026-12-14 當時是對的，
// 但成分股會換，名單也會變，這個數字沒有來源也不會跟著更新。
// 回最高的那一組配對，以及那兩檔的平均各排第幾，讓那句話自己舉例。
function _ovmTopPair(order) {
  if (typeof hdOvPair !== 'function' || !order || order.length < 2) return null;
  var best = null, avg = {};
  order.forEach(function (a) { avg[a] = { sum: 0, k: 0 }; });
  for (var i = 0; i < order.length; i++) {
    for (var j = i + 1; j < order.length; j++) {
      var r = hdOvPair(order[i], order[j]);
      var v = r ? r.ov : null;          // hdOvPair 回 {ov, n}，ov 就是畫面上那個百分比
      if (v == null || isNaN(v)) continue;
      avg[order[i]].sum += v; avg[order[i]].k++;
      avg[order[j]].sum += v; avg[order[j]].k++;
      if (!best || v > best.v) best = { a: order[i], b: order[j], v: v };
    }
  }
  if (!best) return null;
  var rows = order.filter(function (c) { return avg[c].k; })
    .map(function (c) { return { c: c, m: avg[c].sum / avg[c].k }; })
    .sort(function (x, y) { return y.m - x.m; });
  var rank = {};
  rows.forEach(function (r, i) { rank[r.c] = i + 1; });
  return { a: best.a, b: best.b, v: best.v, rank: rank[best.a], of: rows.length };
}

function _ovmHead(order) {
  var h = '<th class="ovm-corner" title="橫軸與縱軸都是持股清單，只畫左下半（右上是同一組數字鏡射）。一檔對其他人的重疊度，一半在它那一列、一半在它那一欄。點任何一個代號，整張表就照「對那一檔的重疊度」由高到低重排，再點一次回到平均排序">／</th>';
  order.forEach(function (c) {
    var on = (_ovmOrder === 'pivot:' + c);
    h += '<th class="num ovm-h' + (on ? ' ovm-on' : '') + '" onclick="ovmSetOrder(\'pivot:' + c + '\')"'
      + ' title="' + _ovmTip(c) + '點一下照這一欄由高到低排">' + c + (on ? ' ↓' : '') + '</th>';
  });
  return h + '<th class="num ovm-h ovm-avg' + (_ovmOrder === 'avg' ? ' ovm-on' : '') + '"'
    + ' onclick="ovmSetOrder(\'avg\')"'
    + ' title="這一檔對其他每一檔的平均重疊，也是預設的排序依據。'
    + '平均會把單一極端值攤平'
    + (function () {
        var t = _ovmTopPair(order);
        if (!t) return '，單一配對的極端值請看下面的排行榜';
        return '：目前全表最高的一組是 ' + t.a + ' 跟 ' + t.b + '（' + t.v.toFixed(1) +
          '%），但 ' + t.a + ' 的平均只排第 ' + t.rank + '／' + t.of + '。要看極端值請看下面的排行榜';
      })()
    + '">平均' + (_ovmOrder === 'avg' ? ' ↓' : '') + '</th>';
}
function _ovmCell(a, b, bands) {
  if (a === b) return '<td class="num ovm-self" title="自己跟自己">·</td>';
  var r = (typeof hdOvPair === 'function') ? hdOvPair(a, b) : null;
  if (!r) return '<td class="num ovm-na" title="其中一檔的名單抓不到，不是 0%">?</td>';
  return '<td class="num ovm-c ovm-l' + ovmLevel(r.ov, bands) + '" title="' + a + ' × ' + b
    + '：共同持有 ' + r.n + ' 檔，權重重疊 ' + r.ov.toFixed(1) + '%">' + r.ov.toFixed(1) + '</td>';
}
function _ovmMatrix(order, bands) {
  var h = '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table ovm-t"><thead><tr>'
    + _ovmHead(order) + '</tr></thead><tbody>';
  order.forEach(function (a, i) {
    h += '<tr><th class="ovm-r" title="' + _ovmTip(a)
      + '這一列是 ' + a + ' 對排在它上面那幾檔的重疊度；排在它下面的，到那幾列的這一欄去看">'
      + a + '</th>';
    // 只畫左下半。右上是同一組數字鏡射一次，看兩遍不會多知道什麼，
    // 空著反而讓三角形的邊界本身變成刻度，一眼看得出這一列有幾個對手。
    // 整列空白的第一列與整欄空白的最後一欄留著：第一列那一檔的平均在最右邊要看，
    // 最後一欄的標題是用來對齊列名的，拿掉會對不上。
    order.forEach(function (b, j) {
      h += (j > i) ? '<td class="ovm-blank"></td>' : _ovmCell(a, b, bands);
    });
    var av = ovmAvg(order, a);
    h += '<td class="num ovm-avg">' + (av == null ? '—' : av.toFixed(1)) + '</td></tr>';
  });
  return h + '</tbody></table></div>';
}

// ── 排行榜 ──
// 矩陣看結構，排行榜看「最接近原地踏步的是哪幾對」。同一份數字，兩種讀法。
function _ovmRank(keep, bands) {
  var v = [];
  keep.forEach(function (a, i) {
    keep.forEach(function (b, j) {
      if (j <= i) return;
      var r = (typeof hdOvPair === 'function') ? hdOvPair(a, b) : null;
      if (r) v.push({ a: a, b: b, ov: r.ov, n: r.n });
    });
  });
  if (!v.length) return '';
  v.sort(function (x, y) { return _ovmRankDesc ? y.ov - x.ov : x.ov - y.ov; });
  var bn = ovmBandsN(v.map(function (r) { return r.n; }));
  var h = '<div class="sec-title">重疊度排行榜　<span class="wt-dim">' + keep.length + ' 檔兩兩配對共 '
    + v.length + ' 組（矩陣的右上與左下是同一組，這裡只列一次）</span></div>';
  if (bn) {
    h += '<div class="ovm-legend"><span class="wt-dim">共同檔數的底色換一個顏色，'
      + '因為它跟重疊度量的不是同一件事，深淺不能互相對照。分界同樣取自這 ' + bn.n + ' 組自己的分布：</span>'
      + '<span class="ovm-lg"><i class="ovm-n ovm-n0"></i>低於 ' + bn.p25.toFixed(0) + ' 檔</span>'
      + '<span class="ovm-lg"><i class="ovm-n ovm-n1"></i>' + bn.p25.toFixed(0) + '–' + bn.p50.toFixed(0) + '</span>'
      + '<span class="ovm-lg"><i class="ovm-n ovm-n2"></i>' + bn.p50.toFixed(0) + '–' + bn.p75.toFixed(0) + '</span>'
      + '<span class="ovm-lg"><i class="ovm-n ovm-n3"></i>' + bn.p75.toFixed(0) + '–' + bn.p90.toFixed(0) + '</span>'
      + '<span class="ovm-lg"><i class="ovm-n ovm-n4"></i>' + bn.p90.toFixed(0) + ' 檔以上</span>'
      + '<span class="wt-dim">｜最少 ' + bn.min.toFixed(0) + '、中位 ' + bn.p50.toFixed(0)
      + '、最多 ' + bn.max.toFixed(0) + ' 檔</span></div>';
  }
  h += '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table ovm-rk"><thead><tr>'
    + '<th class="num">#</th><th>配對</th>'
    + '<th class="num ovm-h" onclick="ovmFlipRank()" title="點一下換成由低到高">重疊度 '
    + (_ovmRankDesc ? '↓' : '↑') + '</th>'
    + '<th class="num" title="兩邊名單上都有的股票檔數。重疊度看的是權重，檔數看的是「重的是不是同幾檔」。'
    + '兩欄要一起看：重疊度高而檔數少，代表兩檔壓在同樣的少數幾檔上；'
    + '重疊度低而檔數多，代表名單撞很多但權重都很輕">共同檔數</th>'
    + '</tr></thead><tbody>';
  v.forEach(function (r, i) {
    h += '<tr><td class="num ovm-no">' + (i + 1) + '</td>'
      + '<td class="ovm-pair"><span class="code-link" title="' + _ovmTip(r.a) + '看線圖"'
      + ' onclick="openChartPop(\'' + r.a + '\')">' + r.a + '</span>'
      + '<span class="ovm-x">×</span>'
      + '<span class="code-link" title="' + _ovmTip(r.b) + '看線圖"'
      + ' onclick="openChartPop(\'' + r.b + '\')">' + r.b + '</span></td>'
      + '<td class="num ovm-c ovm-l' + ovmLevel(r.ov, bands) + '">' + r.ov.toFixed(1) + '</td>'
      + '<td class="num ovm-n ovm-n' + ovmLevel(r.n, bn) + '">' + r.n + '</td></tr>';
  });
  return h + '</tbody></table></div>';
}

// ── 圖例 ──
function _ovmLegend(b) {
  if (!b) return '';
  function seg(lv, txt) { return '<span class="ovm-lg"><i class="ovm-c ovm-l' + lv + '"></i>' + txt + '</span>'; }
  return '<div class="ovm-legend"><span class="wt-dim">底色分界取自這 ' + b.n + ' 組自己的分布：</span>'
    + seg(0, '低於 ' + b.p25.toFixed(1) + '%')
    + seg(1, b.p25.toFixed(1) + '–' + b.p50.toFixed(1) + '%')
    + seg(2, b.p50.toFixed(1) + '–' + b.p75.toFixed(1) + '%')
    + seg(3, b.p75.toFixed(1) + '–' + b.p90.toFixed(1) + '%')
    + seg(4, b.p90.toFixed(1) + '% 以上')
    + '<span class="wt-dim">｜最低 ' + b.min.toFixed(1) + '%、中位 ' + b.p50.toFixed(1)
    + '%、最高 ' + b.max.toFixed(1) + '%</span></div>';
}

// ── 說明 ──
var OVM_NOTE = '<div class="detail-note"><dl>'
  + '<dt>定義</dt><dd>兩檔共同持有的每一檔股票，取權重較小的那一邊，全部相加。'
  + '名單完全一樣是 100%，沒有任何一檔共同持股是 0%。'
  + '舉例：A 持台積電 30%、B 持台積電 20%，這一檔貢獻 20 個百分點；'
  + 'A 有鴻海 5% 而 B 沒有，鴻海貢獻 0。'
  + '名單與算法跟持股評比那一頁的重疊度同一套，不是另外算的。</dd>'
  + '<dt>比較基準</dt><dd>兩個維度要一起看，少一個就會誤判。'
  + '一是跟這批持股自己的分布比，底色的分界線就是這些配對自己的四分位數，'
  + '每次重畫重算，換了持股就跟著變。'
  + '二是跟絕對水位比：50% 代表換股只換掉一半，100% 代表換了等於沒換。'
  + '只看百分位會漏掉第二個，如果哪天所有配對都在 70% 以上，'
  + '最低的那一組照樣是淺色，但它其實已經很高了。</dd>'
  + '<dt>白話意義</dt><dd>這個數字回答「這兩檔算不算同一檔」。'
  + '數字越大，手上這兩檔在風險上越接近一檔，不是兩檔。</dd>'
  + '<dt>機制</dt><dd>台股主動式 ETF 的選股池就那麼大，'
  + '上市櫃裡流動性夠、市值夠大、進得了成分股的標的是同一批，'
  + '所以不同投信選出來的名單天然會撞。'
  + '撞上之後會發生什麼：這兩檔同漲同跌，原本用來分散的那筆錢實際買了同一條供應鏈。'
  + '想把 A 換成 B 時，真正換掉的只有不重疊的那一塊，'
  + '重疊 60% 代表賣掉再買進付的手續費與價差，有六成花在同一批股票上換手。</dd>'
  + '<dt>行動含義</dt><dd>要真的改變曝險，得往重疊低的方向換，或是把整組一起減碼。'
  + '排行榜最上面那幾對是「換過去最接近原地踏步」的組合，'
  + '最下面那幾對才是真的分得開。'
  + '這張表不足以單獨支撐賣出：重疊高只代表分散是假的，不代表那一檔不好。</dd>'
  + '<dt>這個指標不能告訴你什麼</dt><dd>它只比名單，不比權重結構。'
  + '兩檔都把三成壓在台積電、其他七成完全不同，重疊度只算得到 30%，'
  + '但真正決定漲跌的那一塊其實一模一樣。'
  + '它也看不到期貨、選擇權與現金部位，那些不在成分股名單上，'
  + '卻能讓兩檔名單幾乎一樣的 ETF 走出完全不同的曲線。'
  + '要補這一塊得看持股評比的衍生品欄，以及跟基準的連動係數。</dd>'
  + '</dl></div>';

function _ovmFoot(pick) {
  var h = '<div class="detail-note"><dl>'
    + '<dt>這一頁回答什麼</dt><dd>手上這些彼此有多像。'
    + '持股評比的重疊度一次只看一檔對其他人，這一頁一次攤開全部，'
    + '看的是結構：哪幾檔其實是同一檔、分成幾群。</dd>'
    + '<dt>哪些不列入，為什麼</dt><dd>重疊度比的是成分股名單。'
    + '一檔的名單裡如果沒有台股，拿它跟台股 ETF 比永遠是 0%，'
    + '那不是分散得好，是兩張名單寫的不是同一件事。'
    + '所以門檻是「台股占這張名單的多少」，不是寫死的代號清單，'
    + '以後再買到同類的會自動排除。';
  if (pick.drop.length) {
    h += '這次排除 ' + pick.drop.length + ' 檔：'
      + pick.drop.map(function (d) { return d.code + '（台股 ' + d.tw.toFixed(0) + '%）'; }).join('、')
      + '。門檻 50% 的由來：這批持股的台股占比分成兩群，'
      + '被排除的在 28% 以下，留下來的全部是 100%，中間空了 72 個百分點，'
      + '門檻放在空隙中間，不是自己訂一個標準。';
  }
  if (pick.nolist.length) {
    h += '另外 ' + pick.nolist.join('、') + ' 沒有成分股名單，'
      + '連台股占比都算不出來，一併不列入'
      + '（個股本來就沒有名單可比；如果是 ETF，代表來源暫時抓不到，按重新整理會再試一次）。';
  }
  h += '</dd>'
    + '<dt>排序</dt><dd>預設照最右邊那一欄的平均重疊由高到低，'
    + '平均值直接列出來，不是看不見的排序依據。'
    + '點任一欄的代號，整張表改照「對那一檔的重疊度」由高到低排，再點一次回到平均。'
    + '任何一種順序都是橫軸縱軸一起重排，對角線才留得住。'
    + '只畫左下半：右上半是同一組數字鏡射一次，看兩遍不會多知道什麼。'
    + '代價是一檔對其他人的重疊度不在同一條直線上，一半在它那一列、一半在它那一欄，'
    + '要一次看完一檔請點它的欄位標題，排序之後那一檔會排到最前面，整欄由高到低。'
    // 這裡原本又把平均欄那個例子講一次，而且多一個字面值（平均 34.3%、只排中段）。
    // 2026-12-28 實算是 88.4%、那一檔的平均排第 3／14，數字與「只排中段」都飄掉了。
    // 同一件事只在平均欄的滑過提示講一次，那裡由當下的名單算；這裡只留性質，不重複數字。
    + '平均看的是「這一檔整體上跟手上其他持股多像」，'
    + '它會把單一極端值攤平：平均排在前面不算突出的那一檔，'
    + '可能跟其中某一檔高度重疊。實際是哪一組、數字多少，寫在平均欄的滑過提示裡。'
    + '這張表不做分群，也不畫群的界線：要判斷「哪幾檔是同一群」需要先訂一個'
    + '「切在哪裡算一群」的門檻，而那個門檻沒有資料來源可以推。'
    + '要看最高的那幾對，看排行榜。</dd>'
    + '<dt>資料來源</dt><dd>成分股名單與持股庫存、持股評比共用同一份每日快取'
    + '（發行商官網優先，抓不到退回參數設定裡的手動清單）。'
    + '這一頁不另外抓任何一次，進來就是用今天已經抓好的那一份。'
    + '名單的權重合計不一定到 100%，差額是現金、期貨、避險部位，'
    + '或是來源漏了股票，後者會讓重疊度低估。</dd>'
    + '</dl></div>';
  return h;
}

// ── 畫面 ──
function renderOvMatrix() {
  var wrap = document.getElementById('wt-ovm-wrap');
  if (!wrap) return;
  var pick = ovmPick(), keep = pick.keep;
  var h = '<div class="wt-bar"><button class="btn-query" onclick="startOvMatrix(true)"'
    + (_ovmBusy ? ' disabled' : '') + '>↻ 重新整理</button>'
    + '<button class="btn-detail' + (_ovmOrder === 'avg' ? ' ovm-btn-on' : '') + '"'
    + ' onclick="ovmSetOrder(\'avg\')" title="依最右邊那一欄的平均重疊由高到低">平均重疊</button>'
    + '<button class="btn-detail' + (_ovmOrder === 'code' ? ' ovm-btn-on' : '') + '"'
    + ' onclick="ovmSetOrder(\'code\')" title="照代號排，好找某一檔">代號順序</button>'
    + '<span class="wt-dim">' + (_ovmBusy ? '成分股名單載入中…'
      : (keep.length ? keep.length + ' 檔入選'
          + (pick.drop.length ? '｜排除 ' + pick.drop.length + ' 檔（主要成分股非台股）' : '')
          + (pick.nolist.length ? '｜' + pick.nolist.length + ' 檔沒有名單' : '')
        : '還沒有可用的成分股名單')) + '</span></div>';
  if (keep.length < 2) {
    wrap.innerHTML = h + (_ovmBusy
      ? waitLater({ key: 'const-all', normalMs: 12000, label: '載入成分股名單' })
      : '<div class="modal-loading">可比對的持股不足兩檔，按「重新整理」再抓一次名單。</div>');
    return;
  }
  var bands = ovmBands(keep), order = ovmOrderOf(keep);
  h += _ovmLegend(bands) + _ovmMatrix(order, bands) + OVM_NOTE
    + _ovmRank(keep, bands) + _ovmFoot(pick);
  wrap.innerHTML = h;
  if (typeof wtFitWrap === 'function') wtFitWrap();
}

async function startOvMatrix(force) {
  if (_ovmBusy) return;
  var codes = (typeof hdHoldings === 'function') ? hdHoldings() : [];
  if (!codes.length) { renderOvMatrix(); return; }
  // 名單已經在手上就直接畫，不重抓：與持股評比共用同一份每日快取
  var have = codes.filter(function (c) { return typeof _hdOv !== 'undefined' && _hdOv[c]; }).length;
  if (have && !force) { renderOvMatrix(); return; }
  _ovmBusy = true; renderOvMatrix();
  try { await hdOvLoad(codes); } catch (e) { hush('overlap', e); }
  _ovmBusy = false;
  renderOvMatrix();
}
