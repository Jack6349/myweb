// 股利總管 Web — 關注股票／近期關注
//
// 這一頁要回答什麼：手上這幾檔要不要換過去。所以它是換股的檢視表，不是買進候選池。
//
// 為什麼沒有一年價與一年含息：換股看的是接下來這一段。一年期的兩個數字在
// 「ETF 評比」那一頁已經有，這一頁只留半年以內的，省下來的寬度給提醒價那兩欄。
//
// 清單與「關注股票」那一份各自獨立：同一檔可以同時在兩邊，也可以只在一邊。
// 兩邊問的事情不一樣——那一份問值不值得進場，這一份問要不要把手上的換成它。
//
// 提醒價與「停損停利」那一頁分開存。一檔可能同時是持股又在這份清單裡，
// 共用一份資料會互相覆蓋，而且兩邊問的事情不同：那一頁問要不要出場，
// 這一頁問要不要換過去。

var WN_LS = 'watch_near_v1';            // [{ c, e }]：代號與交易所（提醒要自己抓價，先存起來才不用再查合約）
var WN_AL_LS = 'watch_near_alert_v1';   // { code: { buy, sell } }
var WN_SORT_LS = 'watch_near_sort_v1';
var WN_LATCH_LS = 'watch_near_latch_v1';   // { 'code|side': 'YYYY-MM-DD' }：今天已觸發且還鎖著的
var WN_MAX = 30;                        // 比照「關注股票」；訂閱額度 200 檔，持股與兩份清單加起來還有餘裕

// 欄位：比照「關注股票」自選，去掉一年價（g12）與一年含息（tr12）
var WN_COLS = ['rank', 'score', 'y1', 'yEst', 'yCost', 'yCons', 'trend', 'y12', 'fill', 'fillDays',
               'g6', 'tr6', 'size', 'fee', 'prem'];

var _wnList = null, _wnAl = null, _wnOpen = null, _wnSubbed = [], _wnNote = '';
var _wnLatch = null;
var _wnPx = {};        // 提醒自己抓回來的快照價（不寫進 _rows，免得跟訂閱那一份打架）
var _wnSort = (function () { try { return localStorage.getItem(WN_SORT_LS) || ''; } catch (e) { return ''; } })();

// ── 清單 ──
function _wnLoad() {
  if (_wnList) return _wnList;
  try {
    var a = JSON.parse(localStorage.getItem(WN_LS) || '[]') || [];
    _wnList = a.map(function (x) { return (typeof x === 'string') ? { c: x, e: 'TSE' } : x; })
      .filter(function (x) { return x && x.c; });
  } catch (e) { _wnList = []; }
  return _wnList;
}
function _wnSave() { try { localStorage.setItem(WN_LS, JSON.stringify(_wnList || [])); } catch (e) {} }
function _wnCodes() { return _wnLoad().map(function (x) { return x.c; }); }
function _wnHas(code) {
  code = String(code);
  return _wnLoad().some(function (x) { return x.c === code; });
}

// 交易所：快照要帶，而且提醒在任何一頁都要能跑，所以加入當下就定下來。
// 合約 → 關注頁的合約索引 → 評比表的上市櫃別，都查不到才當上市。
function _wnEx(code) {
  code = String(code);
  var c = (typeof _contracts !== 'undefined' && _contracts[code]) || null;
  if (c && c.exchange) return c.exchange;
  var f = ((typeof _wtIdx !== 'undefined' && _wtIdx) || []).filter(function (x) { return x.c === code; })[0];
  if (f && f.e) return f.e;
  var m = (typeof esMetricsFor === 'function') ? esMetricsFor(code) : null;
  if (m && m.mkt) return m.mkt === 'OTC' ? 'OTC' : 'TSE';
  return 'TSE';
}

// ── 提醒價 ──
function _wnAlLoad() {
  if (_wnAl) return _wnAl;
  try { _wnAl = JSON.parse(localStorage.getItem(WN_AL_LS)) || {}; } catch (e) { _wnAl = {}; }
  return _wnAl;
}
function _wnAlSave() { try { localStorage.setItem(WN_AL_LS, JSON.stringify(_wnAlLoad())); } catch (e) {} }
function wnSetAlert(code, side, value) {
  code = String(code);
  var all = _wnAlLoad(), a = all[code] || {};
  var v = (value === '' || value == null) ? null : parseFloat(value);
  a[side] = (v == null || isNaN(v)) ? null : v;
  all[code] = a;
  _wnAlSave();
  // 門檻改了就是新的一題，舊的鎖不能留：55 鎖著的時候改成 50，
  // 不清掉就會用舊事件的鎖去判斷新門檻。
  var L = _wnLatchLoad();
  if (L[code + '|' + side]) { delete L[code + '|' + side]; _wnLatchSave(); }
  if (typeof rmTick === 'function') rmTick();      // 設完立刻重算，不等下一輪輪詢
}
function _wnAlOf(code) { return _wnAlLoad()[String(code)] || {}; }

// ── 防抖：越過門檻就鎖住，要退回超過一個最小升降單位才解除 ──
//
// 要解決的事：價格停在門檻上來回跳的時候，同一檔會反覆出現又消失在「現在成立」裡。
// 55.00 成立、55.05 解除、55.00 又成立，一條真實事件被報成好幾次，
// 而且每解除一次就重新武裝，紀錄清單也跟著多一列。
//
// 退回多少才算真的離開：取這一檔的最小升降單位，也就是交易所規定的檔位。
// 這個數字不是我訂的，是制度給的，而且它本來就隨價位變。
// 選它的理由：價格能做的最小動作就是一檔，所以「只動一檔」本來就不該算離開門檻；
// 要再寬就得自己發明一個百分比，那是沒有依據的數字。
//
// 它擋不掉什麼：真的往反方向走了兩檔以上再回頭，照樣算新的一次。
// 那是價格真的離開又回來，不是雜訊，報兩次是對的。
//
// 鎖只在當天有效，日期一換就重新算，所以不會有昨天的提醒掛在今天。
function _wnTickSize(code, px) {
  px = +px || 0;
  // ETF（受益憑證）兩檔：未滿 50 元 0.01、50 元以上 0.05
  if (/^0/.test(String(code))) return px < 50 ? 0.01 : 0.05;
  // 個股六檔
  if (px < 10) return 0.01;
  if (px < 50) return 0.05;
  if (px < 100) return 0.1;
  if (px < 500) return 0.5;
  if (px < 1000) return 1;
  return 5;
}
function _wnLatchLoad() {
  if (_wnLatch) return _wnLatch;
  try { _wnLatch = JSON.parse(localStorage.getItem(WN_LATCH_LS)) || {}; } catch (e) { _wnLatch = {}; }
  return _wnLatch;
}
function _wnLatchSave() { try { localStorage.setItem(WN_LATCH_LS, JSON.stringify(_wnLatchLoad())); } catch (e) {} }
function _wnDay() {
  return (typeof _divTwDate === 'function') ? _divTwDate().iso
    : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}

// 觸發判定：低於等於買進價、高於等於賣出價。兩邊都可能同時成立（買進價設得比賣出價高），
// 那是使用者自己設的，照實兩條都報，不替他決定哪一條才算。
//
// commit＝要不要把鎖的狀態寫回去。只有提醒那條路（wnAlertHits）會寫，
// 畫表格時一律唯讀：每一筆 tick 都在重畫，讓畫面去改狀態等於讓顯示決定判斷結果。
function _wnEval(code, px, commit) {
  code = String(code);
  if (!(px > 0)) return [];
  var a = _wnAlOf(code), L = _wnLatchLoad(), day = _wnDay(), out = [], dirty = false;
  ['buy', 'sell'].forEach(function (side) {
    var k = code + '|' + side, th = a[side];
    if (th == null) { if (commit && L[k]) { delete L[k]; dirty = true; } return; }
    var tick = _wnTickSize(code, th);
    var over = (side === 'buy') ? (px <= th) : (px >= th);        // 門檻這一側
    var back = (side === 'buy') ? (px > th + tick) : (px < th - tick);  // 退回超過一檔
    var held = (L[k] === day);                                     // 今天鎖著
    var on = over || (held && !back);
    if (commit) {
      if (on && !held) { L[k] = day; dirty = true; }
      else if (!on && L[k]) { delete L[k]; dirty = true; }
    }
    if (on) out.push({ side: side, th: th, latched: !over });
  });
  if (commit) {
    // 清掉不是今天的鎖，免得這份資料無限長大
    Object.keys(L).forEach(function (k) { if (L[k] !== day) { delete L[k]; dirty = true; } });
    if (dirty) _wnLatchSave();
  }
  return out;
}

// ── 清單增刪 ──
function wnAdd(code) {
  code = String(code);
  if (_wnHas(code)) return true;
  var list = _wnLoad();
  if (list.length >= WN_MAX) { _wnNote = '近期關注上限 ' + WN_MAX + ' 檔，請先移除再加入'; renderWatchNear(); return false; }
  list.push({ c: code, e: _wnEx(code) });
  _wnSave();
  _wnNote = code + ' 已加入近期關注';
  if (_wnTabOn()) startWatchNear().catch(function (e) { hush('watch-near', e); });
  return true;
}
// 從共用的搜尋框加入。跟明細裡那顆按鈕的差別只有善後：加成功才清掉搜尋字，
// 被上限擋掉就留著，使用者看得到自己剛剛按的是哪一檔。
function wnAddFromSearch(code) {
  if (!wnAdd(code)) return;
  if (typeof wtSyncSearchBar === 'function') wtSyncSearchBar();
  else if (typeof wtClearSug === 'function') wtClearSug();
}
function wnRemove(code) {
  code = String(code);
  var list = _wnLoad(), i = -1;
  list.forEach(function (x, k) { if (x.c === code) i = k; });
  if (i < 0) return;
  list.splice(i, 1);
  _wnSave();
  _wnUnsub(code);
  _wnNote = code + ' 已移出近期關注';
  if (_wnTabOn()) { renderWatchNear(); if (typeof wtSyncSearchBar === 'function') wtSyncSearchBar(); }
}
function _wnTabOn() {
  var v = document.getElementById('watch-view');
  return !!(v && v.style.display !== 'none' && typeof _wtTab !== 'undefined' && _wtTab === 'near');
}

// ── 展開明細裡的那顆按鈕（五個頁籤共用的明細都有）──
//
// 放在名稱後面而不是另外開一欄：那幾張表當初都是為了不橫向捲動才把名稱欄拿掉的，
// 多一欄等於把省下來的寬度又吃回去。明細本來就是「看完這一檔再決定」的地方，
// 決定要追蹤它的動作接在那裡最順。
function wnBtnHtml(code) {
  code = String(code);
  var on = _wnHas(code);
  return '<button class="es-dadd' + (on ? ' on' : '') + '" data-wn="' + code + '"'
    + ' title="' + (on ? '從「近期關注」移出' : '加入「近期關注」：換股檢視用的清單，可設買進與賣出提醒價') + '"'
    + ' onclick="wnBtnClick(event,\'' + code + '\')">' + (on ? '✓ 近期關注' : '＋ 近期關注') + '</button>';
}
// 按完只改這顆按鈕的字，不重畫整列：重畫會把展開的明細收起來，
// 使用者正在看的東西不該因為按了一顆按鈕就消失。
function wnBtnClick(ev, code) {
  if (ev) { ev.stopPropagation(); ev.preventDefault(); }
  code = String(code);
  if (_wnHas(code)) wnRemove(code); else wnAdd(code);
  document.querySelectorAll('.es-dadd[data-wn="' + code + '"]').forEach(function (b) {
    var on = _wnHas(code);
    b.classList.toggle('on', on);
    b.textContent = on ? '✓ 近期關注' : '＋ 近期關注';
    b.title = on ? '從「近期關注」移出' : '加入「近期關注」：換股檢視用的清單，可設買進與賣出提醒價';
  });
}

// ── 訂閱／退訂（比照關注清單：進頁訂閱、離開退訂，持股由行情引擎訂過的不重複）──
function _wnUnsub(code) {
  var i = _wnSubbed.indexOf(code);
  if (i < 0) return;                       // 不是這一頁訂的（持股或自選清單）→ 不動
  var c = (typeof _contracts !== 'undefined') ? _contracts[code] : null;
  _wnSubbed.splice(i, 1);
  if (!c) return;
  fetch(API + '/api/v1/stream/unsubscribe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ security_type: 'STK', exchange: c.exchange, code: code, quote_type: 'Tick' })
  }).catch(function (e) { hush('watch-near', e); });
}
function stopWatchNear() {
  _wnSubbed.slice().forEach(function (code) { _wnUnsub(code); });
  _wnSubbed = [];
}

// ── 進入頁籤 ──
async function startWatchNear() {
  var wrap = document.getElementById('wt-near-wrap');
  if (!wrap) return;
  var codes = _wnCodes();
  if (!codes.length) { renderWatchNear(); return; }
  if (!(await checkServer())) { renderWatchNear(); return; }
  for (var i = 0; i < codes.length; i++) {
    var code = codes[i];
    if (!_contracts[code]) { try { _contracts[code] = await fetchContract(code); } catch (e) { hush('watch-near', e); } }
    if (!_rows[code]) _rows[code] = { close: null, total_volume: null, time: '' };
  }
  try {
    var cons = codes.map(function (c) { return _contracts[c]; }).filter(Boolean);
    if (cons.length) {
      var snaps = await fetchSnapshots(cons);
      snaps.forEach(function (s) { _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) }; });
    }
  } catch (e) { hush('watch-near', e); }
  var own = {}; ((typeof _positions !== 'undefined' && _positions) || []).forEach(function (p) { own[String(p.code)] = true; });
  var subbed = (typeof _wtSubbed !== 'undefined' && _wtSubbed) || [];
  for (var j = 0; j < codes.length; j++) {
    var cd = codes[j], ct = _contracts[cd];
    if (ct && !own[cd] && subbed.indexOf(cd) < 0 && _wnSubbed.indexOf(cd) < 0) {
      try { await subscribeTick(ct); _wnSubbed.push(cd); } catch (e) { hush('watch-near', e); }
    }
  }
  renderWatchNear();
  if (typeof esMetricsPrep === 'function') esMetricsPrep('near', codes, function () { renderWatchNear(); });
}

// ── 排序 ──
function wnSortCol(key) {
  if (_wnSort === key + 'Desc') _wnSort = key + 'Asc';
  else if (_wnSort === key + 'Asc') _wnSort = '';
  else _wnSort = key + 'Desc';
  try { localStorage.setItem(WN_SORT_LS, _wnSort); } catch (e) {}
  renderWatchNear();
}
function _wnSortVal(code, key) {
  if (key === 'code') return code;
  if (key === 'buy' || key === 'sell') { var v = _wnAlOf(code)[key]; return v == null ? null : v; }
  if (key === 'px' || key === 'chg') {
    var r = _rows[code], c = _contracts[code];
    var px = (r && r.close != null) ? r.close : null;
    if (key === 'px') return px;
    return (px != null && c && c.reference) ? (px - c.reference) / c.reference * 100 : null;
  }
  if (key === 'streak') return (typeof rbStreakVal === 'function') ? rbStreakVal(code) : null;
  return (typeof esWatchSortVal === 'function') ? esWatchSortVal(code, key) : null;
}
function _wnSorted(codes) {
  if (!_wnSort) return codes;
  var key = _wnSort.replace(/(Asc|Desc)$/, ''), asc = /Asc$/.test(_wnSort);
  var idx = {}; codes.forEach(function (c, i) { idx[c] = i; });
  return codes.slice().sort(function (a, b) {
    var va = _wnSortVal(a, key), vb = _wnSortVal(b, key);
    if (va == null && vb == null) return idx[a] - idx[b];
    if (va == null) return 1;
    if (vb == null) return -1;
    var c = typeof va === 'string' ? va.localeCompare(vb, undefined, { numeric: true }) : va - vb;
    return (asc ? c : -c) || idx[a] - idx[b];
  });
}
function _wnTh(key, label, cls, tip) {
  var on = _wnSort.replace(/(Asc|Desc)$/, '') === key, asc = on && /Asc$/.test(_wnSort);
  return '<th class="' + (cls ? cls + ' ' : '') + 'sort-th' + (on ? ' sorted' : '') + '"'
    + (tip ? ' title="' + tip + '"' : '') + ' onclick="wnSortCol(\'' + key + '\')">' + label +
    '<span class="sort-ind">' + (on ? (asc ? '▲' : '▼') : '↕') + '</span></th>';
}

// ── 渲染 ──
function _wnAlCell(code, side) {
  var v = _wnAlOf(code)[side];
  var hit = _wnEval(code, (_rows[code] && _rows[code].close != null) ? _rows[code].close : null)
    .filter(function (h) { return h.side === side; })[0];
  return '<td class="num">'
    + '<input type="number" step="0.01" class="al-in' + (hit ? ' wn-hit' : '')
    + ((hit && hit.latched) ? ' wn-latch' : '') + '"'
    + ((hit && hit.latched) ? ' title="現價已經退回門檻另一側，但還在一個升降單位之內，仍算成立。'
        + '退回超過一檔才解除。"' : '')
    + ' value="' + (v == null ? '' : v) + '"'
    + ' onclick="event.stopPropagation()"'
    + ' oninput="wnSetAlert(\'' + code + '\',\'' + side + '\',this.value)"></td>';
}
function _wnRowHtml(code) {
  return _wtRowHtml(code, {
    open: _wnOpen === code,
    toggle: 'wnToggleDetail',
    cols: WN_COLS,
    tailCells: _wnAlCell(code, 'buy') + _wnAlCell(code, 'sell'),
    remove: 'wnRemove'
  });
}
function wnToggleDetail(code) { _wnOpen = (_wnOpen === code) ? null : code; renderWatchNear(); }
function wnRowClick(ev, code) {
  if (ev && ev.target && ev.target.closest('button, a, input, .code-link')) return;
  wnToggleDetail(code);
}
function renderWatchNear() {
  var wrap = document.getElementById('wt-near-wrap');
  if (!wrap) return;
  var codes = _wnCodes();
  var h = '';
  if (_wnNote) h += '<div class="wt-note">' + _wnNote + '</div>';
  if (!codes.length) {
    h += '<div class="modal-loading">近期關注還是空的。用上方搜尋框以代碼或名稱加入，'
      + '或到任一頁籤點開某一檔的明細，名稱後面有〔＋ 近期關注〕。上限 ' + WN_MAX + ' 檔。</div>';
    wrap.innerHTML = h;
    return;
  }
  h += '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table wn-table"><thead><tr>' +
    '<th></th>' + _wnTh('code', '代號') +
    _wnTh('streak', '趨勢', 'inv-st-cell',
      '連續漲跌的天數：▲N 連漲 N 天、▼N 連跌 N 天、⤴ 今天轉漲、⤵ 今天轉跌。&#10;'
      + '排序帶方向：降冪是連漲最久的在上、升冪是連跌最久的在上。') +
    _wnTh('px', '現價', 'num') + _wnTh('chg', '漲跌', 'num', '超過門檻的數字底下會多一條線，漲紅跌綠。門檻在參數設定的「顯示標記」') +
    (typeof esWatchHeads === 'function' ? esWatchHeads(WN_COLS, _wnSort, 'wnSortCol') : '') +
    _wnTh('buy', '買進提醒≤', 'num al-green',
      '現價低於等於這個數字，右上角的提醒就多一條。留白＝不設定，輸入即存。&#10;'
      + '與「停損停利」那一頁分開存：那一頁問要不要出場，這一頁問要不要換過去。') +
    _wnTh('sell', '賣出提醒≥', 'num al-red',
      '現價高於等於這個數字，右上角的提醒就多一條。留白＝不設定，輸入即存。') +
    '<th></th></tr></thead><tbody>';
  // 6：〔細／成〕｜代號｜趨勢｜現價｜漲跌｜移除，加上指標欄與提醒價那兩欄
  var ncol = 6 + WN_COLS.length + 2;
  _wnSorted(codes).forEach(function (code) {
    h += '<tr id="wn-tr-' + code + '" class="es-row' + (_wnOpen === code ? ' es-row-open' : '') + '" onclick="wnRowClick(event,\'' + code + '\')">' + _wnRowHtml(code) + '</tr>';
    if (_wnOpen === code) h += '<tr class="es-drow"><td colspan="' + ncol + '" class="es-dslot" data-code="' + code + '"></td></tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    '<dt>這一頁要回答什麼</dt><dd>手上這幾檔要不要換過去。所以它是換股的檢視表，'
      + '不是買進候選池——那是「自選」那一份清單的事，兩份各自獨立，同一檔可以同時在兩邊。</dd>' +
    '<dt>為什麼沒有一年價與一年含息</dt><dd>換股看的是接下來這一段。'
      + '一年期的兩個數字在「ETF 評比」那一頁已經有，這一頁只留半年以內的，'
      + '省下來的寬度給提醒價那兩欄。</dd>' +
    '<dt>買進提醒與賣出提醒</dt><dd>現價低於等於買進價、或高於等於賣出價，'
      + '右上角的提醒就多一條。留白＝不設定，輸入即存，觸發中的那一格邊框會亮起來。'
      + '<br>提醒自己抓價，不靠這一頁開著：你在別頁一樣會響。'
      + '<br>與「停損停利」那一頁分開存：一檔可能同時是持股又在這份清單裡，'
      + '共用一份資料會互相覆蓋，而且兩邊問的事情不同。'
      + '<br>不能告訴你什麼：它只比價格，不管配息、不管為什麼跌到那裡。'
      + '觸發只代表你設的價到了，接下來要看的還是這張表上的其他欄。</dd>' +
    '<dt>為什麼不會一直跳</dt><dd>價格停在門檻上來回跳的時候，'
      + '一條真實事件會被報成好幾次：55.00 成立、55.05 解除、55.00 又成立。'
      + '所以越過門檻之後會鎖住，要退回<b>超過一個最小升降單位</b>才解除'
      + '（門檻 55 的 ETF 一檔是 0.05，所以 55.05 還算成立、55.10 才解除）。'
      + '鎖著的時候那一格的框線是虛線。'
      + '<br>為什麼用一檔：那是交易所規定的檔位，不是自訂的數字，'
      + '而且價格能做的最小動作就是一檔，只動一檔本來就不該算離開門檻。'
      + '要再寬就得自己發明一個百分比。'
      + '<br>擋不掉什麼：真的往反方向走兩檔以上再回頭，照樣算新的一次。'
      + '那是價格真的離開又回來，報兩次是對的。'
      + '<br>鎖只在當天有效，不會有昨天的提醒掛在今天。改了門檻數字，舊的鎖也清掉。</dd>' +
    '<dt>怎麼加進來</dt><dd>兩個入口。一是上方搜尋框，打代碼或名稱，全市場都找得到，'
      + '適合心裡已經有那一檔的時候。二是任一頁籤點開某一檔的明細，名稱後面有〔＋ 近期關注〕，'
      + '適合看完指標才決定要不要追蹤。上限 ' + WN_MAX + ' 檔。</dd>' +
    '<dt>即時性</dt><dd>現價與漲跌盤中即時（進頁籤訂閱、離開退訂）。</dd>' +
    (typeof esStaticNote === 'function' ? esStaticNote(WN_COLS) : '') +
    '<dt>儲存</dt><dd>清單與提醒價都存於本機瀏覽器。</dd>' +
    '</dl></div>';
  var keep = _wnOpen ? wrap.querySelector('.es-detail[data-code="' + _wnOpen + '"]') : null;
  if (keep) keep.remove();
  wrap.innerHTML = h;
  if (typeof rbStreakFill === 'function') rbStreakFill(wrap);
  if (typeof wtFitWrap === 'function') wtFitWrap();
  if (typeof esMountDetail === 'function') esMountDetail(wrap.querySelector('.es-dslot'), keep);
}

// ── 右上角提醒要用的資料 ──
//
// 為什麼要自己抓價：這幾檔不是持股，進頁籤才訂閱、離開就退訂。
// 不自己抓的話，你一離開那一頁提醒就永遠不會響，那等於沒有這個功能。
// 抓的是本機行情伺服器的快照，不經外部代理、沒有配額成本，評比頁本來就每 30 秒在做一樣的事。
// 訂閱中的價比快照新，所以有訂閱就用訂閱那一份。
async function wnAlertHits() {
  var all = _wnAlLoad();
  var armed = _wnLoad().filter(function (x) {
    var a = all[x.c];
    return a && (a.buy != null || a.sell != null);
  });
  if (!armed.length) return [];
  var needPx = armed.filter(function (x) {
    var r = (typeof _rows !== 'undefined' && _rows[x.c]) || null;
    return !(r && r.close > 0);
  });
  if (needPx.length && typeof fetchSnapshots === 'function') {
    try {
      var sn = await fetchSnapshots(needPx.map(function (x) { return { exchange: x.e === 'OTC' ? 'OTC' : 'TSE', code: x.c }; }));
      (sn || []).forEach(function (s) { if (s && s.code && s.close > 0) _wnPx[s.code] = +s.close; });
    } catch (e) { hush('watch-near', e); }
  }
  var out = [];
  armed.forEach(function (x) {
    var r = (typeof _rows !== 'undefined' && _rows[x.c]) || null;
    var px = (r && r.close > 0) ? r.close : _wnPx[x.c];
    _wnEval(x.c, px, true).forEach(function (h) {
      out.push({ code: x.c, side: h.side, th: h.th, px: px, latched: h.latched });
    });
  });
  return out;
}
