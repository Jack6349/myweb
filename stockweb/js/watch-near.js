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

var WN_LS = 'watch_near_v1';            // [{ c, e, m }]（m＝買／賣標記）：代號與交易所（提醒要自己抓價，先存起來才不用再查合約）
var WN_AL_LS = 'watch_near_alert_v1';   // { code: { buy, sell } }
var WN_SORT_LS = 'watch_near_sort_v1';
var WN_MAX = 30;                        // 比照「關注股票」；訂閱額度 200 檔，持股與兩份清單加起來還有餘裕

// 欄位：比照「關注股票」自選，去掉一年價（g12）與一年含息（tr12）
// 沒有 yCost（成本年配）：那是「用我的成本算出來的殖利率」，問的是手上這一筆划不划算。
// 這一頁問的是要不要換過去，還沒有成本可言，對候選標的它一律是空的。
var WN_COLS = ['rank', 'score', 'y1', 'yEst', 'yCons', 'trend', 'y12', 'fill', 'fillDays',
               'g6', 'tr6', 'size', 'fee', 'prem'];

var _wnList = null, _wnAl = null, _wnOpen = null, _wnSubbed = [], _wnNote = '';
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
  // 門檻改了就是新的一題：正在成立的那一筆由「警示」自己丟掉，這裡不必處理。
  if (typeof rmTick === 'function') rmTick();      // 設完立刻重算，不等下一輪輪詢
}
function _wnAlOf(code) { return _wnAlLoad()[String(code)] || {}; }

// ── 買／賣標記 ──
//
// 記的是「這一檔留在清單裡是為了什麼」：準備買進，還是手上有、在等價錢出。
// 跟清單同一份資料存在一起，不另開一份：它只對清單裡的標的有意義，
// 移出清單的時候跟著消失才對，分兩份存會留下沒有主人的標記。
//
// 它只影響呈現。掛單參考那三張表會把對應的那一半加上底色，清單那一列的代號後面多一個字。
// 不影響數字、不影響排序、不影響警示：標記是備註，不是條件。
function wnMarkOf(code) {
  code = String(code);
  var f = _wnLoad().filter(function (x) { return x.c === code; })[0];
  return (f && (f.m === 'buy' || f.m === 'sell')) ? f.m : null;
}
function wnSetMark(code, side) {
  code = String(code);
  var f = _wnLoad().filter(function (x) { return x.c === code; })[0];
  if (!f) return null;
  if (f.m === side) delete f.m; else f.m = side;    // 點同一顆＝取消，點另一顆＝換邊
  _wnSave();
  return f.m || null;
}
// 清單那一列的小標。固定寬度並留佔位符，沒標記的那幾列代號後面也不會塌掉。
function wnMkChip(code) {
  code = String(code);
  var mk = wnMarkOf(code);
  var tip = mk ? ('這一檔標成' + (mk === 'buy' ? '買進' : '賣出')
    + '目的。展開明細的掛單參考會把對應的那一半加底色。在那裡改') : '';
  return '<span class="wn-mk ' + (mk ? 'wn-mk-' + mk : 'wn-mk-no') + '" data-code="' + code + '"'
    + (tip ? ' title="' + tip + '"' : '') + '>'
    + (mk === 'buy' ? '買' : (mk === 'sell' ? '賣' : '—')) + '</span>';
}

// ── 提醒價的判斷不在這裡 ──
//
// 成不成立、退回多少才算解除、兩區怎麼分，全部在 price-alert.js（頂欄「警示」抽屜）。
// 這一頁只負責兩件事：讓你設門檻，以及把每一個門檻配上它現在的價交出去。
// 為什麼不各留一份：狀態留兩份就會互相矛盾，表格說成立、抽屜說解除，兩個都在畫面上。
//
// 兩邊都可能同時成立（買進價設得比賣出價高），那是使用者自己設的，照實兩條都交出去，
// 不替他決定哪一條才算。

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
  // 成不成立問「警示」，不自己算：那邊才有狀態（上一輪成不成立、退回多少算解除）
  var hit = (typeof paIsOn === 'function')
    ? paIsOn(code, side === 'buy' ? 'near-buy' : 'near-sell') : null;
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
    codeTail: wnMkChip(code),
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
    '<dt>展開明細最左邊那一塊</dt><dd>掛單參考：掛在哪、掛得到的機率多少，'
      + '跟「進場訊號板」同一份推估，只是列成表。<br>'
      + '它要台指期夜盤、費半與這一檔兩年日線才算得出來，所以是點開那一列才去備料，'
      + '第一次要幾秒。算不出來時會寫原因（債券型不適用、樣本不足、夜盤拿不到）。<br>'
      + '不能告訴你什麼：它算的是價格走到哪裡的機率，不是該不該買。'
      + '說明力那一欄是夜盤與費半解釋了多少隔日漲跌，它從來不高。</dd>' +
    '<dt>買／賣標記</dt><dd>掛單參考的標題旁有兩顆按鈕。標成「買」，'
      + '下面三張表裡跟買價有關的那幾格會上底色；標成「賣」就換成賣的那幾格。'
      + '那一欄裡機率 50% 以下的幾列，機率與價會再提亮一層：'
      + '標「買」時是掛得深、買得便宜的那幾列，標「賣」時是掛得高、賣得貴的那幾列。'
      + '底色說現在在看哪一半，提亮說那一半裡哪幾列價錢划算。<br>'
      + '兩邊的 50% 來源不一樣。掛買機率是左欄的列標題本身，固定就是 50、40、30、20、10 那五列；'
      + '掛賣機率是算出來的，每一檔分布不同，可能只亮一列，也可能亮四列。<br>'
      + '再點同一顆取消，同時只會有一邊成立。標記存在清單裡，'
      + '收合之後代號後面也看得到是哪一邊。<br>'
      + '另一半不會被壓暗：掛買與掛賣要對照著看才知道區間有多寬，'
      + '壓暗其中一半會讓這件事變難。底色用的是現成的表頭那一階，沒有新顏色進場。<br>'
      + '不能告訴你什麼：它只是你自己寫的備註，不會改變任何數字，'
      + '不會把估出來的價填進提醒價，也不會變成警示條件，清單排序同樣不受它影響。</dd>' +
    '<dt>為什麼沒有一年價、一年含息與成本年配</dt><dd>換股看的是接下來這一段。'
      + '一年期的兩個數字在「ETF 評比」那一頁已經有，這一頁只留半年以內的。'
      + '成本年配是用你的成本算的，問的是手上這一筆划不划算，對還沒買的候選標的一律是空的。'
      + '省下來的寬度給提醒價那兩欄。</dd>' +
    '<dt>買進提醒與賣出提醒</dt><dd>現價低於等於買進價、或高於等於賣出價，'
      + '右上角的提醒就多一條。留白＝不設定，輸入即存，觸發中的那一格邊框會亮起來。'
      + '<br>提醒自己抓價，不靠這一頁開著：你在別頁一樣會響。'
      + '<br>與「停損停利」那一頁分開存：一檔可能同時是持股又在這份清單裡，'
      + '共用一份資料會互相覆蓋，而且兩邊問的事情不同。'
      + '<br>不能告訴你什麼：它只比價格，不管配息、不管為什麼跌到那裡。'
      + '觸發只代表你設的價到了，接下來要看的還是這張表上的其他欄。</dd>' +
    '<dt>觸發之後在哪裡看</dt><dd>頂欄的「警示」抽屜，在「提醒」左邊。'
      + '現價還在門檻那一側的排在上面、亮色；跌回來的掉到下面、暗色，只留最近 20 筆。'
      + '同一個門檻在上面只有一列，現價每輪覆蓋。'
      + '<br>這張表這一格的框線也跟著走：成立時亮框，'
      + '現價已退回門檻另一側但還沒超過一個升降單位（還算成立）時是虛線框。'
      + '<br>解除要退回<b>超過一個最小升降單位</b>（門檻 55 的 ETF 一檔是 0.05，'
      + '所以 55.05 還算成立、55.10 才解除）。這樣價格停在門檻上來回跳的時候，'
      + '一條真實事件不會被報成好幾次。改了門檻數字就是新的一題，正在成立的那一筆丟掉重算。</dd>' +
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

// ── 交給「警示」的資料：每一個設了門檻的（代號＋方向）配上它現在的價 ──
//
// 這裡不判斷成不成立，只負責取價。
//
// 為什麼要自己抓價：這幾檔不是持股，進頁籤才訂閱、離開就退訂。
// 不自己抓的話，你一離開那一頁警示就永遠不會響，那等於沒有這個功能。
// 抓的是本機行情伺服器的快照，不經外部代理、沒有配額成本，評比頁本來就每 30 秒在做一樣的事。
// 訂閱中的價比快照新，所以有訂閱就用訂閱那一份。
// 取不到價時 px 給 null 交出去，由「警示」決定怎麼處理，不在這裡假裝沒事。
async function wnAlertQuotes() {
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
    if (px == null) px = null;
    var a = all[x.c] || {};
    if (a.buy != null) out.push({ code: x.c, kind: 'near-buy', th: a.buy, px: px });
    if (a.sell != null) out.push({ code: x.c, kind: 'near-sell', th: a.sell, px: px });
  });
  return out;
}
