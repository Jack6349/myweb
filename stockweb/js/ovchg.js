// 股利總管 Web — 夜推漲跌（關注股票的第九個頁籤）
//
// 這一頁問的是一件很窄的事：
//
//     「如果今天真的走到夜推給的那個掛賣價，我的帳面會變成什麼樣子？」
//
// 左半邊整組欄位與即時持股完全相同（走勢小圖拿掉），右半邊五欄是把現價換成
// 掛賣參考之後重算的同一組數字。兩邊並排，差額就是推估的那一段。
//
// ── 掛賣參考是什麼，不是什麼 ──
//
// 它答的是「今天最高要漲到哪，掛在那裡才賣得掉」，是當日最高價的推估，
// 不是收盤的推估。所以這五欄是樂觀端的情境值：照這組數字看，每一檔都會比現在好看。
// 標題與說明一律寫「掛賣」不寫「預估價」，就是為了不讓它被讀成「明天大概會變成這樣」。
//
// ── 三種來源 ──
//
// 股票型（含被動 ETF）：夜推股票的掛賣參考。那一頁的名單只收主動式 ETF 與兩份
//   關注清單，所以不在名單裡的持股要另外補日線再算一次。推估是每一檔用自己的歷史
//   各配一條迴歸，不是共用一組係數，所以套到被動 ETF 上不是拿別人的模型硬套。
// 債券型：夜推債券沒有「掛賣參考」這個數字，它答的是「掛在前收上下各五檔各有多少
//   機率成交」。這裡取賣出那一側成交率還過半的最高一檔，當作「掛在這裡還賣得掉」。
//   成交率的樣本挑法跟那一頁的卡片一致（今天 HYG 往哪邊走就用哪一邊），不足就退回全部日子。
// 個股：不推估，五欄留空。夜推那套模型的輸入是隔夜的指數與期貨，個股自己的消息
//   不在裡面，硬算出來的數字看起來跟 ETF 一樣有根據，實際上沒有。
//
// ── 為什麼推估只算一次 ──
//
// 盤中每一筆成交都會重畫這張表。掛賣參考要跑一次迴歸，十幾檔逐筆重算會把畫面拖住，
// 而它本來就是開盤前那一版，盤中只有「被今天已經走出來的最高頂住」那一層會動。
// 所以進頁時算一次存起來，重畫只讀快取，要更新按重新整理。算出來的時刻標在框上。

var OCQ_SORT_LS = 'ocq_sort_v1';
var _ocqSort = (function () {
  try { var v = localStorage.getItem(OCQ_SORT_LS); if (/^(dot|code|qty|diff|chg|pnl|prate|epx|ediff|eamt|echg|epnl|eprate)(Asc|Desc)$/.test(v || '')) return v; } catch (e) {}
  return 'echgDesc';
})();
var _ocqEst = {};        // code → { px, kind, fill, base, off, n }
var _ocqAt = '';         // 推估算出來的時刻（台北）
var _ocqSkip = {};       // code → 沒有推估的原因
var _ocqBusy = false;

function _ocqIsBond(c) { return /^00\d+[BD]$/.test(String(c)); }
function _ocqIsEtf(c) { return /^00/.test(String(c)); }

// ── 股票型的掛賣參考 ──
function _ocqStkPx(code) {
  if (typeof ovEstimate !== 'function') return null;
  var r = null;
  try { r = ovEstimate(code); } catch (e) { hush('ovchg', e); }
  if (!r || !(r.hPx > 0)) return null;
  return { px: r.hPx, kind: 'stk', fill: r.hFill, base: r.base, n: r.hN };
}

// ── 債券型的掛賣參考 ──
// 階梯是由小到大排的，成交率對掛價單調遞減，所以「最後一個過半的」就是最高的那一檔。
function _ocqBondPx(code) {
  if (typeof bsFill !== 'function' || typeof _ovbDir !== 'function' || typeof _ovbRef !== 'function') return null;
  var all = function () { return true; };
  var f = null;
  try { f = bsFill(code, _ovbSel(_ovbDir())) || bsFill(code, all); } catch (e) { hush('ovchg', e); }
  if (!f || !f.sell) return null;
  var ref = _ovbRef(code, f.last);
  if (!ref || !(ref.px > 0)) return null;
  var k = -1;
  for (var i = 0; i < f.sell.length; i++) { if (f.sell[i] >= 50) k = i; }
  if (k < 0) return null;                 // 連平盤都不到一半的日子會碰到，等於「掛哪裡都不一定賣得掉」
  return { px: _bsAlign(ref.px + BS_OFFS[k] * f.tick), kind: 'bnd',
           fill: f.sell[k], base: ref.px, off: BS_OFFS[k], n: f.n };
}

// ── 把所有持股的推估算一輪 ──
function _ocqBuild() {
  _ocqEst = {}; _ocqSkip = {};
  (_positions || []).forEach(function (p) {
    var code = String(p.code);
    var e = null;
    if (_ocqIsBond(code)) {
      e = _ocqBondPx(code);
      if (!e) _ocqSkip[code] = '債券的成交率樣本不足，或今天沒有任何一個掛價的成交率過半';
    } else if (_ocqIsEtf(code)) {
      e = _ocqStkPx(code);
      if (!e) _ocqSkip[code] = '這一檔的日線或夜盤資料不足，算不出掛賣參考';
    } else {
      _ocqSkip[code] = '個股不推估：夜推的輸入是隔夜的指數與期貨，個股自己的消息不在裡面';
    }
    if (e) _ocqEst[code] = e;
  });
  _ocqAt = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16);
}

// ── 用掛賣參考重算的那一組數字 ──
// 與持股庫存的含息算法逐字對應，只有價格換掉：
// 現值＝價 × 股數（稅費模式跟著全站設定），含息＝現值 − 原始成本 ＋ 已領配息。
// 漲跌的基準用券商的昨收參考價，不是推估自己那一份日線的前收：這五欄就擺在
// 左邊的漲跌旁邊，兩邊基準不同的話並排就失去意義。兩者平常是同一個數字，
// 除息日或日線來源慢一天時會差一點，差多少看格子的提示。
function _ocqCalc(p, px) {
  var code = String(p.code), c = _contracts[code];
  var shares = p.quantity;
  var oc = (typeof invOrigCost === 'function') ? invOrigCost(p) : { cost: p.price * shares, div: null };
  var cost = oc.cost, div = oc.div;
  var netVal = (_taxMode ? px * shares * 0.997735 : px * shares);
  var profit = netVal - cost;
  var ref = (c && c.reference) ? c.reference : null;
  var withDiv = (div != null) ? profit + div : null;
  return {
    val: netVal,
    chgAmt: ref ? px - ref : null,
    chg: ref ? (px - ref) / ref * 100 : null,
    withDiv: withDiv,
    wrate: (withDiv != null && cost) ? withDiv / cost * 100 : null
  };
}

// 這一列的五個格子
function _ocqCells(p) {
  var code = String(p.code), e = _ocqEst[code];
  if (!e) {
    var why = _ocqSkip[code] || '沒有推估值';
    var blank = '<td class="num ocq-e" title="' + why + '">—</td>';
    return '<td class="num ocq-e ocq-e1" title="' + why + '">—</td>' +
      blank + blank + blank + blank + blank + blank;
  }
  var v = _ocqCalc(p, e.px);
  var ccls = v.chg == null ? 'flat' : colorClass(v.chg);
  var pcls = v.withDiv == null ? 'flat' : colorClass(v.withDiv);
  var tip = (e.kind === 'bnd'
      ? '掛賣參考 ' + e.px.toFixed(2) + '（平盤上 ' + e.off + ' 檔）｜這個價的成交率 '
        + (e.fill == null ? '—' : Math.round(e.fill) + '%') + '，樣本 ' + (e.n || '—') + ' 天'
      : '掛賣參考 ' + e.px.toFixed(2) + '｜掛在這裡賣掉的機率 '
        + (e.fill == null ? '—' : Math.round(e.fill) + '%'))
    + '｜推估的前收 ' + (e.base > 0 ? e.base.toFixed(2) : '—');
  var t = ' title="' + tip + '"';
  var now = (typeof liveCalc === 'function') ? liveCalc(p).price : null;
  var dv = (now == null) ? null : e.px - now;
  var dcls = dv == null ? 'flat' : colorClass(dv);
  var dt = ' title="掛賣參考 ' + e.px.toFixed(2) + ' － 現價 ' + (now == null ? '—' : now.toFixed(2)) + '"';
  return '<td class="num ocq-e ocq-e1"' + t + '>' + e.px.toFixed(2) + '</td>' +
    '<td class="num ocq-e ' + dcls + '"' + dt + '>' + (dv == null ? '—' : fmtChg(dv)) + '</td>' +
    '<td class="num ocq-e ' + ccls + '"' + t + '>' + (v.chgAmt == null ? '—' : fmtChg(v.chgAmt)) + '</td>' +
    '<td class="num ocq-e ' + ccls + '"' + t + '>' + (v.chg == null ? '—' : fmtPct(v.chg)) + '</td>' +
    '<td class="num ocq-e"' + t + '>' + Math.round(v.val).toLocaleString('zh-TW') + '</td>' +
    '<td class="num ocq-e ' + pcls + '"' + t + '>' + (v.withDiv == null ? '—' : (v.withDiv >= 0 ? '+' : '') + Math.round(v.withDiv).toLocaleString('zh-TW')) + '</td>' +
    '<td class="num ocq-e ' + pcls + '"' + t + '>' + (v.wrate == null ? '—' : (v.wrate > 0 ? '+' : '') + v.wrate.toFixed(2) + '%') + '</td>';
}

// ── 排序 ──
function _ocqVal(p, k) {
  var code = String(p.code), e = _ocqEst[code];
  if (k === 'code') return String(code);
  var lv = (typeof liveCalc === 'function') ? liveCalc(p) : {};
  // 這三個不靠推估值，沒有推估的那幾檔照樣排得出來，所以放在 e 的檢查前面。
  // 圓點排的是「有沒有標記成注意股」，標記的歸一邊：它是分組，不是大小。
  if (k === 'dot') return (typeof loadWatch === 'function' && loadWatch().has(String(code))) ? 1 : 0;
  if (k === 'qty') return p.quantity;
  if (k === 'diff') return (typeof _liveDiffVal === 'function') ? _liveDiffVal(code, lv.price) : null;
  if (k === 'chg') return lv.chg;
  if (k === 'pnl') return lv.profit;
  if (k === 'prate') return lv.prate;
  if (!e) return null;
  if (k === 'epx') return e.px;
  if (k === 'ediff') return (lv.price == null) ? null : e.px - lv.price;
  var v = _ocqCalc(p, e.px);
  if (k === 'eamt') return v.chgAmt;
  if (k === 'echg') return v.chg;
  if (k === 'epnl') return v.withDiv;
  if (k === 'eprate') return v.wrate;
  return null;
}
function _ocqSorted() {
  var arr = (_positions || []).slice();
  var k = _ocqSort.replace(/(Asc|Desc)$/, ''), desc = /Desc$/.test(_ocqSort);
  // 沒有推估值的那幾檔一律沉到底，不管升冪降冪：它們不是「數字很小」，是沒有數字，
  // 升冪時浮到最上面會把整頁的第一眼讓給空白列。
  var num = function (x) { return x == null ? null : x; };
  arr.sort(function (a, b) {
    if (k === 'code') {
      var r = String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
      return desc ? -r : r;
    }
    var va = num(_ocqVal(a, k)), vb = num(_ocqVal(b, k));
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return desc ? vb - va : va - vb;
  });
  return arr;
}
function ocqSortCol(key) {
  _ocqSort = (_ocqSort === key + 'Desc') ? key + 'Asc' : key + 'Desc';
  try { localStorage.setItem(OCQ_SORT_LS, _ocqSort); } catch (e) {}
  renderOvChg();
}
function _ocqTh(label, key, tip, cls) {
  var on = _ocqSort === key + 'Asc' || _ocqSort === key + 'Desc';
  var arrow = _ocqSort === key + 'Asc' ? '▲' : (_ocqSort === key + 'Desc' ? '▼' : '↕');
  return '<th class="num sort-th' + (cls ? ' ' + cls : '') + (on ? ' sorted' : '') + '" onclick="ocqSortCol(\'' + key + '\')"' +
    (tip ? ' title="' + tip + '（點擊排序）"' : ' title="點擊排序"') + '>' +
    label + '<span class="sort-ind">' + arrow + '</span></th>';
}

// ── 總計框 ──
// 現值用含借出的股數（與頂欄那一條同一個口徑），所以兩個數字可以直接相減看推估的那一段。
// 沒有推估值的那幾檔用現價代入：跳過它們的話現值會比頂欄少一截，並排會看起來像算錯。
// 代入幾檔要寫在框上，不能藏在提示裡：那幾檔的零變動會把右邊那個加權漲跌往下拉。
function _ocqTotHtml() {
  var cvar = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--text3)' };
  var tt = function (lb, v, c, tip) {
    return '<span class="tt"' + (tip ? ' title="' + tip.replace(/"/g, '&quot;') + '"' : '') +
      '><span class="tt-lb">' + lb + '</span><span class="tt-v" style="color:' + c + '">' + v + '</span></span>';
  };
  var h = '';

  // 推估的兩個輸入擺最前面：費半那一條餵股票的掛賣參考，HYG 那一條決定債券取哪一邊的樣本。
  var sx = (typeof _ovSoxLive !== 'undefined') ? _ovSoxLive : null;
  if (sx && sx.px > 0) {
    var stag = sx.at + (sx.open === true ? ' 盤中' : (sx.open === false ? ' 已收盤' : ''));
    h += tt('費半', sx.px.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
      '<span class="tt-sub" style="color:' + cvar[colorClass(sx.r)] + '">' + fmtPct(sx.r) + '</span>' +
      '<span class="ocq-at">' + stag + '</span>', 'var(--text2)',
      '費城半導體指數。股票那一邊的掛賣參考就是用隔夜的它與台指期夜盤推出來的。時刻是台北時間。');
  }
  var hy = (typeof _bsHyg !== 'undefined' && _bsHyg) ? _bsHyg.last : null;
  if (hy && hy.c > 0) {
    h += tt('HYG', hy.c.toFixed(2) +
      '<span class="tt-sub" style="color:' + cvar[colorClass(hy.r)] + '">' + fmtPct(hy.r) + '</span>' +
      '<span class="ocq-at">' + (hy.d || '') + '</span>', 'var(--text2)',
      '美國非投等債 ETF。債券那一邊用它決定成交率要取哪一邊的樣本：它跌的日子買得到的機率明顯較高。');
  }

  // 現值、損益、漲跌
  var grand = 0, wsum = 0, wtot = 0, fb = 0, noPx = 0;
  Object.keys(_sharesMap || {}).forEach(function (code) {
    var sh = _sharesMap[code];
    if (!sh) return;
    var e = _ocqEst[code];
    var r = _rows[code], c = _contracts[code];
    var live = (r && r.close != null) ? r.close : null;
    if (live == null) {
      (_positions || []).forEach(function (p) { if (String(p.code) === code && p.last_price != null) live = p.last_price; });
    }
    var px = e ? e.px : live;
    if (px == null) { noPx++; return; }
    if (!e) fb++;
    var val = px * sh;
    grand += val;
    if (c && c.reference) { wsum += val * ((px - c.reference) / c.reference * 100); wtot += val; }
  });
  if (!grand) return '';
  var curVal = Math.round(_taxMode ? grand * 0.997735 : grand);
  var divSum = null;
  (_positions || []).forEach(function (p) {
    var d = (typeof invDivSum === 'function') ? invDivSum(String(p.code)) : null;
    if (d != null) divSum = (divSum || 0) + d;
  });
  var profit = _totalCost ? curVal - _totalCost : null;
  var withDiv = (profit != null && divSum != null) ? profit + divSum : null;
  var wrate = (withDiv != null && _totalCost) ? withDiv / _totalCost * 100 : null;
  var wpct = wtot > 0 ? wsum / wtot : null;

  h += tt('現值(含借)', curVal.toLocaleString('zh-TW'), 'var(--accent2)',
    '全部持股（含借出）照掛賣參考算的現值。與頂欄那個現值同一個口徑，相減就是推估的那一段。');
  h += tt('損益', withDiv == null ? '—'
      : (withDiv >= 0 ? '+' : '') + withDiv.toLocaleString('zh-TW') +
        (wrate == null ? '' : '<span class="tt-sub">(' + (wrate > 0 ? '+' : '') + wrate.toFixed(2) + '%)</span>'),
    cvar[withDiv == null ? 'flat' : colorClass(withDiv)],
    '含息：推估現值 − 原始成本 ＋ 已領配息。與頂欄的損益同一條式子，只有價格換成掛賣參考。');
  h += tt('漲跌', wpct == null ? '—' : fmtPct(wpct), cvar[wpct == null ? 'flat' : colorClass(wpct)],
    '以推估現值加權的漲跌幅。沒有推估值而用現價代入的那幾檔算成零變動，會把這個數字往下拉。');

  var note = [];
  if (fb) note.push(fb + ' 檔無推估，以現價代入');
  if (noPx) note.push(noPx + ' 檔連現價都沒有，未計入');
  if (_ocqAt) note.push('推估算於 ' + _ocqAt);
  return '<div class="ocq-tot">' + h +
    (note.length ? '<span class="ocq-note">' + note.join('｜') + '</span>' : '') + '</div>';
}

// ── 畫面 ──
function _ocqHead() {
  var dotOn = /^dot/.test(_ocqSort);
  var dotArrow = _ocqSort === 'dotAsc' ? '▲' : (_ocqSort === 'dotDesc' ? '▼' : '↕');
  return '<thead><tr>' +
    '<th class="live-dot-cell sort-th' + (dotOn ? ' sorted' : '') + '" onclick="ocqSortCol(\'dot\')"' +
    ' title="標記成注意股的排在一起（點擊排序）"><span class="sort-ind">' + dotArrow + '</span></th>' +
    '<th class="inv-st-cell" title="連續漲跌的天數：▲N 連漲 N 天、▼N 連跌 N 天、⤴ 今天轉漲、⤵ 今天轉跌。">趨勢</th>' +
    '<th class="sort-th' + (/^code/.test(_ocqSort) ? ' sorted' : '') + '" onclick="ocqSortCol(\'code\')" title="點擊排序">代號<span class="sort-ind">' +
      (_ocqSort === 'codeAsc' ? '▲' : (_ocqSort === 'codeDesc' ? '▼' : '↕')) + '</span></th>' +
    _ocqTh('餘額', 'qty') +
    '<th class="num">成本均價</th>' +
    '<th class="num lb-cell" title="建倉明細裡日期最新的那一批：(買進日) 每股買價">最後買入</th>' +
    '<th class="num">現價</th>' +
    _ocqTh('差價', 'diff', '現價 － 最後買入價') +
    '<th class="num">漲跌</th>' +
    _ocqTh('漲跌幅', 'chg') +
    '<th class="num">現值</th>' +
    _ocqTh('含息損益', 'pnl') +
    _ocqTh('含息獲利', 'prate') +
    // 推估區的第一欄改成價格本身：右邊那幾欄全是用它算出來的，先看到基準再看結果。
    // ocq-e1 是推估區的左框線，跟著搬到這一欄。
    _ocqTh('※價格', 'epx', '掛賣參考價，右邊幾欄都是用它算的', 'ocq-e ocq-e1') +
    // 名稱刻意不叫「價差」：左邊已經有一欄「差價」（現價 － 最後買入），
    // 兩個名字只差字序卻是不同的東西，同一列並排會誤讀。
    _ocqTh('夜推差', 'ediff', '掛賣參考 － 現價', 'ocq-e') +
    _ocqTh('※漲跌', 'eamt', '掛賣參考 － 昨收參考價', 'ocq-e') +
    _ocqTh('※漲跌幅', 'echg', '（掛賣參考 － 昨收參考價）÷ 昨收參考價', 'ocq-e') +
    '<th class="num ocq-e" title="掛賣參考 × 股數，稅費處理與左邊的現值一致">※現值</th>' +
    _ocqTh('※含息', 'epnl', '※現值 － 原始成本 ＋ 已領配息', 'ocq-e') +
    _ocqTh('※含息％', 'eprate', '※含息 ÷ 原始成本', 'ocq-e') +
    '</tr></thead>';
}

function renderOvChg() {
  var box = document.getElementById('wt-ovchg-wrap');
  if (!box) return;
  if (!(_positions || []).length) {
    box.innerHTML = '<div class="modal-loading">沒有持股，這一頁沒有東西可以算。</div>';
    return;
  }
  var rows = _ocqSorted().map(function (p) {
    var c = String(p.code);
    return '<tr id="ocq-tr-' + c + '">' + liveRowHtml(p) + _ocqCells(p) + '</tr>';
  }).join('');
  // wt-wrap：解掉 .inv-table-wrap 的 max-height: calc(100vh - 150px)。
  // 十七列就超過那個上限，內框自己長出一條垂直捲軸，而頁面本來也在捲，
  // 一張表配兩條捲軸。關注股票的其他頁籤早就是這個解法，這一頁漏掉了。
  // 同時帶來表頭的 sticky 基準修正（.wt-wrap > ... > th 黏在 --h-chrome）
  // 與「表格真的比容器寬才橫捲」的判斷，見 wtFitWrap。
  box.innerHTML = _ocqTotHtml() +
    '<div class="inv-table-wrap wt-wrap"><table class="inv-table live-table ocq-table">' + _ocqHead() +
    '<tbody>' + rows + '</tbody></table></div>' +
    '<div class="detail-note">※ 這一組是把現價換成<b>掛賣參考</b>之後重算的同一批數字。' +
    '掛賣參考問的是「今天最高要漲到哪，掛在那裡才賣得掉」，是當日最高價的推估，<b>不是收盤的推估</b>，' +
    '所以這五欄一定比左邊好看，不能當成「明天大概會變成這樣」。' +
    'ETF 用夜推股票的掛賣參考；債券用夜推債券裡賣出成交率還過半的最高一檔；' +
    '個股不推估，因為夜推的輸入是隔夜的指數與期貨，個股自己的消息不在裡面。' +
    '推估在進頁時算一次，盤中不跟著每筆成交重算，要更新請按重新整理。</div>';
  if (typeof rbStreakFill === 'function') rbStreakFill(box);
  // 這一頁二十二欄，視窗放不下時要讓表格自己橫捲：html/body 是 overflow-x: clip，
  // 不加 wt-scroll 的話右邊幾欄會直接被切掉看不到。
  if (typeof wtFitWrap === 'function') wtFitWrap();
}

// 盤中逐筆：只重畫那一列的左半邊與總計，推估讀快取
function ocqOnTick(code) {
  var box = document.getElementById('wt-ovchg-wrap');
  if (!box || !box.children.length) return;
  if (box.style.display === 'none') return;      // 切到別的頁籤就不重畫，盤中每筆成交都會進來
  var tr = document.getElementById('ocq-tr-' + String(code));
  if (tr) {
    var p = (_positions || []).filter(function (x) { return String(x.code) === String(code); })[0];
    if (p) {
      tr.innerHTML = liveRowHtml(p) + _ocqCells(p);
      if (typeof rbStreakFill === 'function') rbStreakFill(tr);
    }
  }
  var tot = box.querySelector('.ocq-tot');
  if (tot) {
    var h = _ocqTotHtml();
    if (h) tot.outerHTML = h;
  }
}

async function startOvChg(force) {
  var box = document.getElementById('wt-ovchg-wrap');
  if (!box) return;
  if (_ocqBusy) return;
  if (!force && Object.keys(_ocqEst).length) { renderOvChg(); return; }
  _ocqBusy = true;
  var w = waitBegin(box, { key: 'ovchg', normalMs: 20000, label: '抓取夜盤與各檔日線' });
  var ok = true;
  try {
    if (typeof ensureFeed === 'function' && !(_positions || []).length) {
      try { await ensureFeed(function () {}); } catch (e) { hush('ovchg', e); }
    }
    // 夜推那一整套（日線、夜盤、費半、HYG、債券成交率）由進場訊號板備齊，這裡只是接過來用
    if (typeof startRebound === 'function') { try { await startRebound(force); } catch (e) { hush('ovchg', e); } }
    await _ocqFillSeries();
    if (typeof _ovbFillBars === 'function') { try { _ovbFillBars(); } catch (e) { hush('ovchg', e); } }
    _ocqBuild();
    // 圓點的固定識別色由即時持股那一頁建。沒去過那一頁的話整排圓點會是同一個灰，
    // 而這張表的左半邊就是那一頁，顏色不該因為先進哪一頁而不同。
    if (typeof buildLiveColors === 'function') { try { buildLiveColors(); } catch (e) { hush('ovchg', e); } }
  } catch (e) { ok = false; hush('ovchg', e); }
  finally {
    _ocqBusy = false;
    if (w) w.done(ok);
  }
  renderOvChg();
}

// 不在夜推股票名單裡的持股（被動 ETF）要自己補日線，否則算不出掛賣參考。
// 補進夜推自己那份序列快取裡，不動它的名單：名單是那一頁要畫哪幾張卡用的，
// 多塞幾檔會讓那一頁長出使用者沒有要看的卡片。
async function _ocqFillSeries() {
  if (!_rbData || !_rbData.series || typeof _rbSeries !== 'function') return;
  var cfg = (typeof _rbCfg === 'function') ? _rbCfg() : { years: 3 };
  var cal = (_rbData.idx || []).map(function (b) { return b.d; });
  var need = (_positions || []).map(function (p) { return String(p.code); })
    .filter(function (c) { return _ocqIsEtf(c) && !_ocqIsBond(c) && !_rbData.series[c]; });
  for (var i = 0; i < need.length; i++) {
    try {
      _rbData.series[need[i]] = await _rbSeries(need[i], cfg.years);
      if (cal.length) { try { await _rbPatchGaps(need[i], _rbData.series[need[i]], cal); } catch (e) { hush('ovchg', e); } }
      // 成份股的海外權重：推估裡那一道闘要用，沒有的話那一檔不會加計 Nasdaq
      if (typeof _constEnsure === 'function') { try { await _constEnsure(need[i]); } catch (e) { hush('ovchg', e); } }
    } catch (e) { hush('ovchg', e); }
  }
}
