// 股利總管 Web — 關注股票（非持股的觀察清單，盤中即時報價）
// 搜尋：Shioaji 合約清單（本機 API，零 GAS 配額），濾除權證後約 3,100 檔，每日快取後純本地比對
// 顯示比照持股庫存；〔成份股〕複用 openConstituents、〔除息紀錄〕彈窗走 _divGetRecs（e添富→Yahoo）
// 進頁訂閱 tick、離開退訂；清單存本機 localStorage

var WT_MAX = 30;                    // 關注上限（訂閱額度 200 檔，持股外保留餘裕）
var WT_LS = 'watch_list_v1';        // 關注清單
var WT_CT_LS = 'watch_contracts_v1'; // 合約索引（每日快取）
var WT_YEARS = 2;                   // 除息紀錄顯示年數

var WT_BOND_LS = 'watch_bond_scan_v1';  // 債券篩選結果（永久，按鈕才更新）
var WT_DIV_LS = 'watch_div_v1';         // 除息資料（永久，key = code|年月；當月已公告即不再重抓）
var WT_ACT_LS = 'watch_act_v1';         // 主動式報酬（每日快取）
var WT_TH_LS = 'watch_bond_th';         // 年殖利率門檻
var WT_BATCH = 6;                       // 並行批次大小

var _wtList = null;      // [code]
var _wtIdx = null;       // [{c,n,e}] 合約索引
var _wtSubbed = [];      // 本頁新訂閱的代號（離開退訂）
var _wtSug = [];         // 目前下拉候選
var _wtNote = '';
var _wtTab = 'list';     // list | bond | act | screen | new
var _wtBond = null;      // 債券篩選結果
var _wtAct = null;       // 主動式報酬結果
var _wtBusy = false;
// 關注清單排序（存本機，重新整理後維持）；'' ＝加入順序
var WT_SORT_LS = 'watch_sort_v1';
var _wtSort = (function () { try { return localStorage.getItem(WT_SORT_LS) || ''; } catch (e) { return ''; } })();
function wtSortCol(key) {
  // 同欄：降冪 → 升冪 → 取消（回到加入順序）
  if (_wtSort === key + 'Desc') _wtSort = key + 'Asc';
  else if (_wtSort === key + 'Asc') _wtSort = '';
  else _wtSort = key + 'Desc';
  try { localStorage.setItem(WT_SORT_LS, _wtSort); } catch (e) {}
  renderWatch();
}
function _wtSortVal(code, key) {
  if (key === 'code') return code;
  if (key === 'px' || key === 'chg') {
    var r = _rows[code], c = _contracts[code];
    var px = (r && r.close != null) ? r.close : null;
    if (key === 'px') return px;
    return (px != null && c && c.reference) ? (px - c.reference) / c.reference * 100 : null;
  }
  if (key === 'streak') return (typeof rbStreakVal === 'function') ? rbStreakVal(code) : null;
  return (typeof esWatchSortVal === 'function') ? esWatchSortVal(code, key) : null;
}
function _wtSorted(list) {
  if (!_wtSort) return list;
  var key = _wtSort.replace(/(Asc|Desc)$/, ''), asc = /Asc$/.test(_wtSort);
  var idx = {}; list.forEach(function (c, i) { idx[c] = i; });
  return list.slice().sort(function (a, b) {
    var va = _wtSortVal(a, key), vb = _wtSortVal(b, key);
    if (va == null && vb == null) return idx[a] - idx[b];
    if (va == null) return 1;                       // 沒資料（個股、未滿一年）一律墊底
    if (vb == null) return -1;
    var c = typeof va === 'string' ? va.localeCompare(vb, undefined, { numeric: true }) : va - vb;
    return (asc ? c : -c) || idx[a] - idx[b];
  });
}
function _wtTh(key, label, cls, tip) {
  var on = _wtSort.replace(/(Asc|Desc)$/, '') === key, asc = on && /Asc$/.test(_wtSort);
  return '<th class="' + (cls ? cls + ' ' : '') + 'sort-th' + (on ? ' sorted' : '') + '"'
    + (tip ? ' title="' + tip + '"' : '') + ' onclick="wtSortCol(\'' + key + '\')">' + label +
    '<span class="sort-ind">' + (on ? (asc ? '▲' : '▼') : '↕') + '</span></th>';
}

function _wtLoad() {
  if (_wtList) return _wtList;
  try { _wtList = JSON.parse(localStorage.getItem(WT_LS) || '[]') || []; } catch (e) { _wtList = []; }
  return _wtList;
}
function _wtSave() { try { localStorage.setItem(WT_LS, JSON.stringify(_wtList || [])); } catch (e) {} }

// ── 合約索引：抓一次全量 → 濾權證 → 只留代碼/名稱/交易所，每日快取 ──
// 權證/牛熊證判定：名稱含「購/售」、名稱以「牛/熊＋數字」結尾（如 臺股指元大64牛15）、或純 6 碼數字（066270）
// ETF 的 6 碼含英文字母（00981B）與反向型（00666R 富邦恒生國企反1）不受影響
function _wtIsWarrant(code, name) {
  name = name || '';
  return /[購售]/.test(name) || /[牛熊]\d+$/.test(name) || /^\d{6}$/.test(String(code));
}
// force＝重新抓合約清單，不吃當日快取。
//
// 為什麼需要：這份清單是「要掃哪些標的」的來源，存一整天。如果第一次建立時
// Shioaji 的合約還沒下載完（上櫃那批特別容易晚到），清單就會少幾檔，
// 而且一整天的掃描都用那份短清單 —— 重新整理、重按篩選都救不回來。
// 2026-11-09 實測：使用者端掃 27 檔、我這邊重建後 28 檔，差的那檔是 00989B（上櫃）。
// 所以「重新篩選」要連清單一起重建，那顆按鈕的語意本來就是「全部重來」。
async function _wtEnsureContracts(force) {
  if (!force && _wtIdx && _wtIdx.length) return _wtIdx;
  var day = _divTwDate().iso;
  if (!force) try {
    var c = JSON.parse(localStorage.getItem(WT_CT_LS) || 'null');
    if (c && c.day === day && c.rows && c.rows.length) { _wtIdx = c.rows; return _wtIdx; }
  } catch (e) {}
  var rows = [];
  try {
    // 一定要翻頁：page_size 給 50000 不代表一次拿得完。
    // 2026-11-09 實測 total=56502、max_page=2，原本只抓第 1 頁就等於丟掉 6502 筆，
    // 而且丟掉的那批裡就有 00989B（上櫃）—— 債券篩選因此永遠掃不到它。
    // 回傳順序在不同次查詢間會變，被切掉的是哪幾檔也跟著變，所以症狀時有時無
    // （同一天掃出來一次 27 檔、一次 28 檔）。
    var page = 1, maxPage = 1;
    while (page <= maxPage && page <= 20) {        // 20 頁的上限只是防呆，正常是 2 頁
      var r = await fetch(API + '/api/v1/data/contracts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ security_type: 'STK', page: page, page_size: 50000 })
      });
      var j = await r.json();
      if (j && j.max_page > maxPage) maxPage = j.max_page;
      var got = (j && j.contracts) || [];
      if (!got.length) break;
      got.forEach(function (x) {
        if (_wtIsWarrant(x.code, x.name)) return;
        rows.push({ c: String(x.code), n: x.name || '', e: x.exchange || 'TSE' });
      });
      page++;
    }
  } catch (e) { hush('watch', e); }
  if (rows.length) {
    _wtIdx = rows;
    try { localStorage.setItem(WT_CT_LS, JSON.stringify({ day: day, rows: rows })); } catch (e) {}
  }
  return _wtIdx || [];
}

// ── 搜尋：代碼開頭符合優先，其次名稱包含 ──
function wtSearch(el) {
  var q = String(el.value || '').trim().toUpperCase();
  if (!q) { _wtSug = []; _wtRenderSug(); return; }
  var idx = _wtIdx || [];
  var byCode = [], byName = [];
  for (var i = 0; i < idx.length && byCode.length + byName.length < 60; i++) {
    var x = idx[i];
    if (x.c.toUpperCase().indexOf(q) === 0) byCode.push(x);
    else if (x.n.toUpperCase().indexOf(q) >= 0) byName.push(x);
  }
  _wtSug = byCode.concat(byName).slice(0, 20);
  _wtRenderSug();
}
function _wtRenderSug() {
  var el = document.getElementById('wt-sug');
  if (!el) return;
  if (!_wtSug.length) { el.innerHTML = ''; el.style.display = 'none'; return; }
  // 搜尋框由「關注股票」與「近期關注」共用，所以「已加入」要比對當下那一份清單，
  // 按下去也要加進當下那一份。共用是因為兩邊要找的東西完全一樣（全市場三千多檔），
  // 複製一份搜尋框只會多一個要同步維護的地方。
  var near = (typeof _wtTab !== 'undefined' && _wtTab === 'near' && typeof wnAddFromSearch === 'function');
  var have = {};
  (near ? _wnCodes() : _wtLoad()).forEach(function (c) { have[c] = true; });
  el.innerHTML = _wtSug.map(function (x) {
    var added = have[x.c];
    var fn = near ? 'wnAddFromSearch' : 'wtAdd';
    return '<div class="wt-sug-item' + (added ? ' added' : '') + '" onclick="' + (added ? '' : fn + '(\'' + x.c + '\')') + '">' +
      '<span class="wt-sug-c">' + x.c + '</span><span class="wt-sug-n">' + x.n + '</span>' +
      '<span class="wt-sug-a">' + (added ? '已加入' : '＋ 加入') + '</span></div>';
  }).join('');
  el.style.display = '';
}
function wtClearSug() { _wtSug = []; _wtRenderSug(); var i = document.getElementById('wt-inp'); if (i) i.value = ''; }

// 切頁籤時把搜尋框對齊現在這一份清單：提示字與右邊的計數都要跟著換，
// 不然在「近期關注」看到的是「關注 4/30」，按下去卻加到另一份，數字對不起來。
function wtSyncSearchBar() {
  var near = (_wtTab === 'near');
  var inp = document.getElementById('wt-inp');
  if (inp) {
    inp.placeholder = near ? '搜尋加入「近期關注」（例：2330、台積電、00919）'
                           : '輸入代碼或名稱搜尋（例：2330、台積電、00919）';
  }
  var info = document.getElementById('watch-info');
  if (info) {
    // 切回「關注股票」要把計數換回去，不然那一頁會掛著另一份清單的數字。
    // 這裡重算不會蓋掉連線狀態以外的東西，連線字樣由 startWatch 下次更新時補回。
    info.textContent = (_wtIdx || []).length.toLocaleString('zh-TW')
      + (near ? ' 檔可搜尋｜近期關注 ' + ((typeof _wnCodes === 'function') ? _wnCodes().length : 0)
                + '/' + ((typeof WN_MAX !== 'undefined') ? WN_MAX : 30)
              : ' 檔可搜尋｜關注 ' + _wtLoad().length + '/' + WT_MAX);
  }
  wtClearSug();
}

// ── 清單增刪 ──
async function wtAdd(code) {
  code = String(code);
  var list = _wtLoad();
  if (list.indexOf(code) >= 0) return;
  if (list.length >= WT_MAX) { _wtNote = '關注上限 ' + WT_MAX + ' 檔，請先移除再加入'; renderWatch(); return; }
  list.push(code);
  _wtSave();
  _wtNote = code + ' 已加入關注';
  wtClearSug();
  await startWatch();                       // 重新載入（補合約/報價/訂閱）
}
function wtRemove(code) {
  code = String(code);
  var list = _wtLoad(), i = list.indexOf(code);
  if (i < 0) return;
  list.splice(i, 1);
  _wtSave();
  _wtUnsub(code);
  _wtNote = code + ' 已移除';
  renderWatch();
}

// ── 訂閱／退訂 ──
function _wtUnsub(code) {
  var i = _wtSubbed.indexOf(code);
  if (i < 0) return;                        // 非本頁訂閱（可能是持股）→ 不動
  var c = _contracts[code];
  _wtSubbed.splice(i, 1);
  if (!c) return;
  fetch(API + '/api/v1/stream/unsubscribe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ security_type: 'STK', exchange: c.exchange, code: code, quote_type: 'Tick' })
  }).catch(function (e) { hush('watch', e); });
}
function stopWatch() {                      // 離開頁面：退訂本頁新訂閱者，歸還額度
  _wtSubbed.slice().forEach(function (code) { _wtUnsub(code); });
  _wtSubbed = [];
  if (typeof stopWatchNear === 'function') stopWatchNear();   // 近期關注那一份也要還
}

// ── 進入頁面 ──
async function startWatch() {
  var wrap = document.getElementById('watch-wrap');
  var info = document.getElementById('watch-info');
  if (!wrap) return;
  if (!(await checkServer())) { wrap.innerHTML = '<div class="stream-error" style="display:block">' + serverDownHtml() + '</div>'; return; }

  info.textContent = '載入合約清單…';
  await _wtEnsureContracts();

  var list = _wtLoad();
  info.textContent = (_wtIdx || []).length.toLocaleString('zh-TW') + ' 檔可搜尋｜關注 ' + list.length + '/' + WT_MAX;
  if (!list.length) { renderWatch(); return; }

  // 補合約 → 初始快照 → 訂閱（已是持股者由 ensureFeed 訂閱過，不重複）
  info.textContent = '取得報價…';
  for (var i = 0; i < list.length; i++) {
    var code = list[i];
    if (!_contracts[code]) { try { _contracts[code] = await fetchContract(code); } catch (e) { hush('watch', e); } }
    if (!_rows[code]) _rows[code] = { close: null, total_volume: null, time: '' };
  }
  try {
    var cons = list.map(function (c) { return _contracts[c]; }).filter(Boolean);
    if (cons.length) {
      var snaps = await fetchSnapshots(cons);
      snaps.forEach(function (s) { _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) }; });
    }
  } catch (e) { hush('watch', e); }
  var own = {}; (_positions || []).forEach(function (p) { own[String(p.code)] = true; });
  for (var j = 0; j < list.length; j++) {
    var cd = list[j], ct = _contracts[cd];
    if (ct && !own[cd] && _wtSubbed.indexOf(cd) < 0) {
      try { await subscribeTick(ct); _wtSubbed.push(cd); } catch (e) { hush('watch', e); }
    }
  }
  info.textContent = (_wtIdx || []).length.toLocaleString('zh-TW') + ' 檔可搜尋｜關注 ' + list.length + '/' + WT_MAX + '｜已連線';
  renderWatch();
  if (typeof esWatchPrep === 'function') esWatchPrep(list);   // 背景補 ETF 評比指標（當日快取，第一次約 1 分鐘）
}

// ── 渲染 ──
function renderWatch() {
  var wrap = document.getElementById('watch-wrap');
  if (!wrap) return;
  var list = _wtLoad();
  var h = '';
  if (_wtNote) h += '<div class="wt-note">' + _wtNote + '</div>';
  if (!list.length) {
    h += '<div class="modal-loading">尚未加入關注股票，請用上方搜尋框以代碼或名稱加入（上限 ' + WT_MAX + ' 檔）。</div>';
    wrap.innerHTML = h;
    return;
  }
  h += '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table"><thead><tr>' +
    '<th></th>' + _wtTh('code', '代號') +
    _wtTh('streak', '趨勢', 'inv-st-cell',
      '連續漲跌的天數：▲N 連漲 N 天、▼N 連跌 N 天、⤴ 今天轉漲、⤵ 今天轉跌。&#10;'
      + '排序帶方向：降冪是連漲最久的在上、升冪是連跌最久的在上。&#10;'
      + '日線是進頁後才補的，還沒算完的那幾檔會暫時墊底，補完自動歸位。') +
    _wtTh('px', '現價', 'num') + _wtTh('chg', '漲跌', 'num', '超過門檻的數字底下會多一條線，漲紅跌綠。門檻在參數設定的「顯示標記」') +
    (typeof esWatchHeads === 'function' ? esWatchHeads() : '') + '<th></th></tr></thead><tbody>';
  // 6：〔細／成〕｜代號｜趨勢｜現價｜漲跌｜移除（成份股與明細併成一格之後少一欄）
  var ncol = 6 + ((typeof ES_WCOLS !== 'undefined') ? ES_WCOLS.length : 0);
  _wtSorted(list).forEach(function (code) {
    h += '<tr id="wt-tr-' + code + '" class="es-row' + (_wtOpen === code ? ' es-row-open' : '') + '" onclick="wtRowClick(event,\'' + code + '\')">' + _wtRowHtml(code, { freq: true }) + '</tr>';
    if (_wtOpen === code) h += '<tr class="es-drow"><td colspan="' + ncol + '" class="es-dslot" data-code="' + code + '"></td></tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    '<dt>展開</dt><dd>點列或〔細〕看歷年配息、近 12 個月填息與一年走勢，一次一列。'
    + '〔成〕是成份股，只有 ETF 有。</dd>' +
    '<dt>代號前面的「持」</dt><dd>這一檔現在手上有部位，出借中的也算。'
    + '關注清單裡混著還在看的與已經買了還在追蹤的，兩者要問的事情不一樣：'
    + '前者問值不值得進場，後者問要不要加碼或減碼。</dd>' +
    '<dt>預估年配與成本年配</dt><dd>兩欄問的是不同的事。'
    + '<b>預估年配</b>一律用現價，回答「現在買進能領多少」，是買進與換股的比較基準，'
    + '所以每一列都同一個分母。'
    + '<b>成本年配</b>用成本均價，回答「我手上這些一年實際領多少」，未持股留「—」：'
    + '那一格本來就沒有答案，填現價殖利率會變成旁邊那一欄的複製品。'
    + '<br>兩欄並排才看得出差距：成本年配高於預估年配代表買在低點，反過來就是買貴了。'
    + '<br>成本是還原過的（券商記的已經扣掉領過的配息），與庫存頁同一個數字。'
    + '<br>不能告訴你什麼：換股真正拿得回來的錢是<b>現價</b>乘張數，不是成本乘張數，'
    + '所以兩欄都比不出「換過去之後每月領的錢是多是少」，那要再算一次賣出金額能買幾張。'
    + '配息率也不等於總報酬，價格那一邊兩欄都不管。</dd>' +
    '<dt>即時性</dt><dd>現價與漲跌盤中即時（進頁訂閱、離開退訂）。</dd>' +
    (typeof esStaticNote === 'function' ? esStaticNote() : '') +
    '<dt>名稱怎麼看</dt><dd>名稱欄拿掉了（它是最寬的文字欄，而〔明細〕裡已經有）。' +
      '滑過代號也會顯示名稱。</dd>' +
    '<dt>配息頻率</dt><dd>標在〔評比排名〕排名的前面，一個字：' +
      '<b>月</b>、<b>雙</b>（雙月）、<b>季</b>、<b>半</b>（半年）、<b>年</b>、' +
      '<b>無</b>（查不到：未配息、個股或資料未揭露）。' +
      '跟〔預估年配〕用同一個頻率來源，兩欄不會各說各話。</dd>' +
    '<dt>兩個排名欄的差別</dt><dd>〔評比排名〕是 ETF 評比表上的「#」，' +
      '只有同類<b>前 30 名</b>有（二輪分數，含填息率與內扣費用），第 21～30 名標「未入表」；' +
      '〔類別排名〕是一輪分數在同類<b>全部</b> ETF 裡的名次，每一檔都有。' +
      '兩者都跟評比頁同一套算法，數字對得起來。</dd>' +
    '<dt>各欄</dt><dd>〔成份股〕僅 ETF 提供；ETF 指標欄與「ETF 評比」同源（每日更新，算法見該頁說明），個股不適用；' +
    '〔除息紀錄〕近 ' + WT_YEARS + ' 年（上市 ETF＝e添富、其餘＝Yahoo，個股可能查無）。</dd>' +
    '<dt>儲存</dt><dd>清單存於本機瀏覽器。</dd>' +
    '</dl></div>';
  var keep = _wtOpen ? wrap.querySelector('.es-detail[data-code="' + _wtOpen + '"]') : null;
  if (keep) keep.remove();
  wrap.innerHTML = h;
  if (typeof rbStreakFill === 'function') rbStreakFill(wrap);
  wtFreqFit();                                        // 配息頻率撐不下就收起來，要在決定捲動之前
  if (typeof wtFitWrap === 'function') wtFitWrap();   // 先定表格要不要捲動，明細才量得到正確的可視寬
  if (typeof esMountDetail === 'function') esMountDetail(wrap.querySelector('.es-dslot'), keep);
}
var _wtOpen = null;   // 目前展開明細的代號（一次一列）
// 代號後面的配息頻率：放得下才顯示。
// 這張表當初就是為了不橫向捲動才把名稱欄拿掉的，標籤如果又把它撐出捲軸，
// 等於把省下來的寬度吐回去。所以不預先判斷，直接量：先讓標籤出現、拿掉捲動樣式，
// 量到表格比容器寬就把標籤收起來。用 class 收合不刪節點，視窗拉寬後會自己回來。
// 寬度取決於視窗大小與清單內容（雙月配要列六個月份，比季配長），兩者都會變，
// 所以每次渲染與每次改變視窗大小都重量一次。
function wtFreqFit() {
  wtShellFit();
  var w = document.querySelector('#watch-wrap .wt-wrap');
  if (!w) return;
  var t = w.querySelector('table');
  if (!t) return;
  w.classList.remove('wt-scroll', 'wt-nofreq');
  if (t.scrollWidth > w.clientWidth + 1) w.classList.add('wt-nofreq');
}

function wtToggleDetail(code) { _wtOpen = (_wtOpen === code) ? null : code; renderWatch(); }
function wtRowClick(ev, code) {
  if (ev && ev.target && ev.target.closest('button, a, input, .code-link')) return;
  wtToggleDetail(code);
}

// ── 券商庫存載完之後補畫「持」 ──
//
// 進頁時兩件事同時開始：關注清單只要有合約就畫得出來，券商庫存要再等十幾支
// 明細請求才齊。所以清單那一輪畫出來的時候 _sharesMap 還是空的，每一列都沒有
// 持股標記，而且之後沒有任何東西會再畫一次，整欄的「持」就永遠不出現。
// 2026-11-18 實測：十五列全部沒有標記，其中十列是持股。
//
// 只重畫目前顯示的那個子頁籤。沒在這一頁就不動，使用者切過去時本來就會重畫。
function wtOnShares() {
  var v = document.getElementById('watch-view');
  if (!v || v.style.display === 'none') return;
  try {
    if (_wtTab === 'near') { if (typeof renderWatchNear === 'function') renderWatchNear(); }
    else if (_wtTab === 'bond') { if (typeof renderWatchBond === 'function') renderWatchBond(); }
    else if (_wtTab === 'act') { if (typeof renderWatchAct === 'function') renderWatchAct(); }
    else if (_wtTab === 'screen') { if (typeof renderEtfScreen === 'function') renderEtfScreen(); }
    else if (_wtTab === 'new') { if (typeof renderEtfNew === 'function') renderEtfNew(); }
    else if (_wtTab === 'ovchg') { if (typeof renderOvChg === 'function') renderOvChg(); }
    else renderWatch();
  } catch (e) { hush('watch', e); }
}

// 關注股票各頁籤共用的「現價」儲存格：依當日漲跌上紅綠。
//
// 漲跌用券商合約的參考價（reference，即前一日收盤）算，與關注清單那一頁
// 本來就在用的是同一個來源，四個頁籤不會各說各話。
// 拿不到參考價就不上色（保持原色），不猜。
function wtChgPct(code, px) {
  var c = (typeof _contracts !== 'undefined' && _contracts[String(code)]) || null;
  if (px > 0 && c && c.reference > 0) return (px - c.reference) / c.reference * 100;
  // 沒有合約參考價時，用快照當時帶回來的漲跌幅
  var r = (typeof _rows !== 'undefined' && _rows[String(code)]) || null;
  return (r && r.chgPct != null) ? r.chgPct : null;
}
function wtPxCell(code, px, extraCls) {
  var cls = 'num' + (extraCls ? ' ' + extraCls : '');
  if (!(px > 0)) return { cls: cls, txt: null, chg: null };
  var v = wtChgPct(code, px);
  return { cls: cls + (v == null ? '' : ' ' + colorClass(v)), txt: px.toFixed(2), chg: v };
}

// 代號前面的「持」：這一檔現在手上有部位。
//
// 關注清單裡混著「還在看的」與「已經買了還在追蹤的」，兩者要看的東西不一樣：
// 前者問值不值得進場，後者問要不要加碼或減碼。清單上分不出來的話，每一列都要
// 回想一次手上到底有沒有它。
//
// 不用紅綠：那兩個色在這張表是漲跌。出借中的部位也算持有，股數本來就含在裡面。
// 沒持股的要留一個同寬的「—」，不是空字串。
// 空起來的話有標記與沒標記的列代號起點差 22px，整欄掃下來是鋸齒狀，
// 而這一欄的用處就是要一眼掃完。寬度固定在樣式裡，兩種狀態同寬。
// 〔持〕點得下去：開建倉明細，與持股庫存那顆〔細〕同一個視窗。
// 放在這顆而不是另外加一格：這張表當初是為了不橫向捲動才把名稱欄拿掉的，
// 多一顆按鈕等於把省下來的寬度又吃回去。語意也接得上 ——
// 這顆現在回答「我有沒有這檔」，點下去回答「我這檔是怎麼買的」。
// 整列點擊會展開配息明細，但那個處理本來就排除 button，改成按鈕不會互相打架。
// 找不到建倉編號時（券商庫存還沒載完、或庫存裡沒有這一檔的 id）退回純標籤：
// 一顆按下去沒反應的按鈕比不能按更糟。
function _wtHeldId(code) {
  var ps = (typeof _positions !== 'undefined' && _positions) || [];
  for (var i = 0; i < ps.length; i++) {
    if (String(ps[i].code) === String(code) && ps[i].id != null) return ps[i].id;
  }
  return null;
}
function _wtHeldTag(code) {
  var m = (typeof _sharesMap !== 'undefined' && _sharesMap) || {};
  var q = m[String(code)];
  if (!(q > 0)) return '<span class="wt-held wt-held-no">—</span>';
  var tip = '現有持股 ' + q.toLocaleString('zh-TW') + ' 股（含出借中）';
  var id = _wtHeldId(code);
  if (id == null || typeof openTradeDetail !== 'function') {
    return '<span class="wt-held" title="' + tip + '">持</span>';
  }
  return '<button class="wt-held wt-held-btn" title="' + tip + '，點看建倉明細"' +
    ' onclick="event.stopPropagation();openTradeDetail(\'' + code + '\',' + id + ')">持</button>';
}

// opt 讓「近期關注」那張表共用這一段，不另外複製一份：
//   open/toggle＝它自己的展開狀態與切換函式、cols＝它自己的指標欄（少了一年價與一年含息）、
//   tailCells＝接在指標欄後面的額外儲存格（提醒價那兩欄）、remove＝移除要呼叫誰、
//   codeTail＝接在代號後面的小標（近期關注的買／賣標記）。
// 複製一份的話，日後動了「持」標記、漲跌色或徽章只會改到其中一張。
function _wtRowHtml(code, opt) {
  opt = opt || {};
  var isOpen = (opt.open != null) ? opt.open : (_wtOpen === code);
  var fnToggle = opt.toggle || 'wtToggleDetail';
  var fnRemove = opt.remove || 'wtRemove';
  var c = _contracts[code], r = _rows[code];
  var price = (r && r.close != null) ? r.close : null;
  var ref = c && c.reference;
  var chgAmt = (price != null && ref) ? price - ref : null;
  var chgPct = (price != null && ref) ? (price - ref) / ref * 100 : null;
  var ccls = chgPct == null ? 'flat' : colorClass(chgPct);
  var lim = (typeof limitState === 'function') ? limitState(code, price) : '';
  var isEtf = (typeof isEtfCode === 'function') && isEtfCode(code);
  var name = (c && c.name) || (function () {
    var f = (_wtIdx || []).filter(function (x) { return x.c === code; })[0]; return f ? f.n : '';
  })();
  // 兩顆按鈕併成一格、各一個字，與持股庫存的〔細〕〔成〕同一個樣子。
  // 原本「成份股」「明細 ▶」兩格佔掉 150px 上下，而這張表當初就是為了不橫向捲動
  // 才把名稱欄拿掉的，兩顆文字鈕等於把省下來的寬度又吃回去。
  // 展開狀態改用按鈕的選取樣式表示，不再靠 ▼／▶ 兩個字元。
  return '<td class="inv-detail">'
      + '<button class="btn-detail btn-1w' + (isOpen ? ' active' : '')
      + '" title="' + (isOpen ? '收合明細' : '展開明細：歷年配息、近 12 個月填息、一年走勢')
      + '" onclick="' + fnToggle + '(\'' + code + '\')">細</button>'
      + (isEtf ? '<button class="btn-detail btn-1w" style="margin-left:4px" title="成份股"'
          + ' onclick="openConstituents(\'' + code + '\')">成</button>' : '')
      + '</td>' +
    '<td class="inv-code' + (lim ? ' lim-' + lim : '') + '">' + _wtHeldTag(code)
      + '<span class="code-link" title="' + (name ? name.replace(/"/g, '&quot;') + '（點代號看線圖）' : '看線圖') + '" onclick="openChartPop(\'' + code + '\')">' + code + '</span>'
      + (opt.codeTail || '')
      // 配息頻率／月份接在代號後面（與持股庫存同一支，括號內容一致）。
      // 這張表沒有名稱欄，當初就是為了不橫向捲動才拿掉的，所以標籤掛在代號格，
      // 而且只有主表要（opt.freq）；近期關注那張表的代號格已經有買賣標記。
      // 掛上去之後會不會撐出橫向捲軸，交給 wtFreqFit 量完決定，不在這裡猜。
      + (opt.freq && typeof _invFreqTag === 'function' ? _invFreqTag(code) : '') + '</td>' +
    // 徽章用精簡版（不帶天數，22px）：這幾張表當初是砲了不橫向捲動才挤出來的，
    // 完整版 34px 會超出容器。天數收到提示裡。
    '<td class="inv-st-cell">'
      + (price != null && typeof rbStreakSlot === 'function' ? rbStreakSlot(code) : '') + '</td>' +
    '<td class="num ' + ccls + '">'
      + (price != null ? '<span class="rb-bpx">' + price.toFixed(2) + '</span>' : '—') + '</td>' +
    '<td class="num ' + ccls + '">' + (chgAmt == null ? '—'
      : chgMarkSpan(fmtChg(chgAmt), chgPct) + '　' + chgMarkSpan(fmtPct(chgPct), chgPct)) + '</td>' +
    (typeof esWatchCells === 'function' ? esWatchCells(code, opt.cols) : '') +      // ETF 評比指標（etf-screen.js）
    (opt.tailCells || '') +
    '<td><button class="swap-mini" onclick="' + fnRemove + '(\'' + code + '\')">移除</button></td>';
}

// SSE tick：單列即時更新
function renderWatchRow(code) {
  code = String(code);
  // 夜推漲跌那一頁的同一列也要跟著跳：左半邊是即時數字，右半邊的推估讀快取不重算
  if (typeof ocqOnTick === 'function') ocqOnTick(code);
  _wtRedrawRow(document.getElementById('wt-tr-' + code), code, null);
  // 近期關注那張表也要跟著動：同一檔可能同時在兩份清單裡
  if (typeof _wnRowHtml === 'function') _wtRedrawRow(document.getElementById('wn-tr-' + code), code, _wnRowHtml);
}
// 盤中每筆 tick 都會進來。這一列裡有正在輸入的提醒價時不重畫：
// 重畫會把輸入框換成新的一個，游標跟還沒打完的數字一起消失。
function _wtRedrawRow(tr, code, fn) {
  if (!tr) return;
  var a = document.activeElement;
  if (a && a !== document.body && tr.contains(a)) return;
  tr.innerHTML = fn ? fn(code) : _wtRowHtml(code);
  // 單列重畫也要補徽章，否則會變回空框。rbDayBars 有快取，不會重複發請求。
  if (typeof rbStreakFill === 'function') rbStreakFill(tr);
}

// ── 除息紀錄彈窗（近 2 年）──
async function wtOpenDiv(code) {
  code = String(code);
  var title = document.getElementById('detail-title');
  var body = document.getElementById('detail-body');
  document.getElementById('detail-modal').style.display = 'flex';
  var c = _contracts[code];
  title.textContent = code + ' ' + ((c && c.name) || '') + ' — 除息紀錄（近 ' + WT_YEARS + ' 年）';
  waitBegin(body, { key: 'watch-div', normalMs: 5000, label: '讀取配息資料' });

  var recs = [];
  try { if (typeof _divGetRecs === 'function') recs = await _divGetRecs(code); } catch (e) { hush('watch', e); }
  if (!recs || !recs.length) {
    body.innerHTML = '<div class="modal-loading">查無配息紀錄（上市 ETF 取自 e添富，其餘取自 Yahoo；個股或未配息標的可能沒有資料）。</div>';
    return;
  }
  var tw = _divTwDate(), today = tw.iso;
  var minDate = new Date(Date.now() - WT_YEARS * 365 * 86400000 + 8 * 3600000).toISOString().slice(0, 10);
  var list = recs.filter(function (r) { return r.exDate && r.exDate >= minDate; })
    .sort(function (a, b) { return a.exDate < b.exDate ? 1 : -1; });   // 新→舊
  if (!list.length) { body.innerHTML = '<div class="modal-loading">近 ' + WT_YEARS + ' 年無除息紀錄。</div>'; return; }

  // 配息期數：以「全部」紀錄（非僅近 2 年）推得，避免視窗內只剩 1 筆而誤判；債券 ETF 僅 1 筆時推定為月配
  var allAsc = recs.filter(function (r) { return r.exDate && r.amount != null; })
    .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  var f = _wtFreq(code, allAsc);
  var step = f.step, freq = f.freq;
  var px = (typeof _swapPrice === 'function') ? _swapPrice(code)
    : ((_rows[code] && _rows[code].close != null) ? _rows[code].close : (c && c.reference) || null);

  var h = '<div class="detail-note nb-keep" style="margin:0 0 8px">現價 <b>' + (px != null ? px.toFixed(2) : '—') +
    '</b>｜配息頻率：' + ((typeof DIV_FREQ_NAME !== 'undefined' && DIV_FREQ_NAME[step]) || '年配') +
    '（年 ' + freq + ' 次）' + (f.guessed ? '<span class="wt-guess"> *推定：僅 ' + f.n + ' 筆紀錄，依債券 ETF 慣例假設月配</span>' : '') +
    '｜共 ' + list.length + ' 筆</div>' +
    '<div class="detail-scroll"><table class="detail-table"><thead><tr>' +
    '<th>發放月</th><th>除息</th><th>除息日</th><th>發放日</th><th class="num">每股金額</th>' +
    '<th class="num" title="每股金額 ÷ 現價">月殖利率</th>' +
    '<th class="num" title="每股金額 × 配息期數 ÷ 現價">預估年殖利率</th></tr></thead><tbody>';
  list.forEach(function (r) {
    var pay = r.payDate || _addMonths(r.exDate, 1);
    var amt = r.amount;
    var mY = (amt != null && px > 0) ? amt / px * 100 : null;
    var yY = (amt != null && px > 0) ? amt * freq / px * 100 : null;
    var done = r.exDate <= today;
    h += '<tr>' +
      '<td>' + (pay ? pay.slice(0, 7).replace('-', '/') : '—') + '</td>' +
      '<td class="' + (done ? 'down' : 'flat') + '">' + (done ? '已除息' : '未除息') + '</td>' +
      '<td>' + r.exDate + '</td>' +
      '<td>' + (r.payDate || (pay + ' *')) + '</td>' +
      '<td class="num">' + (amt != null ? amt.toFixed(3) : '待公告') + '</td>' +
      '<td class="num swap-yield">' + (mY != null ? mY.toFixed(2) + '%' : '—') + '</td>' +
      '<td class="num swap-yield">' + (yY != null ? yY.toFixed(2) + '%' : '—') + '</td>' +
    '</tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    '<dt>月殖利率</dt><dd><code>每股金額 ÷ 現價</code></dd>' +
    '<dt>預估年殖利率</dt><dd><code>每股金額 × 配息期數 ÷ 現價</code>，期數由除息間隔推得。</dd>' +
    '<dt>發放日標「*」</dt><dd>未公告，以「除息月＋1」推導。</dd>' +
    '<dt>資料來源</dt><dd>上市 ETF＝TWSE e添富，其餘＝Yahoo。</dd>' +
    '</dl></div>';
  body.innerHTML = h;
}

// ══════════ 頁籤：關注清單 / 債券 ETF / 主動式 ETF ══════════
// 子頁籤（關注股票／債券 ETF／主動式 ETF／ETF 評比）記在本機：重新整理或從別頁回來時停在上次的頁籤
var WT_TAB_LS = 'watch_tab_v1';
function wtRestoreTab() {
  var t = null;
  try { t = localStorage.getItem(WT_TAB_LS); } catch (e) {}
  if (/^(list|near|bond|act|screen|new|hold|ovm|ovchg)$/.test(t || '') && t !== 'list') wtShowTab(t);
}
function wtShowTab(tab) {
  _wtTab = tab;
  try { localStorage.setItem(WT_TAB_LS, tab); } catch (e) {}
  ['list', 'near', 'bond', 'act', 'screen', 'new', 'sat', 'hold', 'ovm', 'swev', 'ovchg'].forEach(function (t) {
    var b = document.getElementById('wt-subtab-' + t);
    if (b) b.classList.toggle('active', t === tab);
  });
  var bar = document.getElementById('wt-search-bar');
  if (bar) bar.style.display = (tab === 'list' || tab === 'near') ? '' : 'none';
  if (tab === 'list' || tab === 'near') wtSyncSearchBar();
  document.getElementById('watch-wrap').style.display = (tab === 'list') ? '' : 'none';
  document.getElementById('wt-near-wrap').style.display = (tab === 'near') ? '' : 'none';
  document.getElementById('wt-bond-wrap').style.display = (tab === 'bond') ? '' : 'none';
  document.getElementById('wt-act-wrap').style.display = (tab === 'act') ? '' : 'none';
  document.getElementById('wt-screen-wrap').style.display = (tab === 'screen') ? '' : 'none';
  document.getElementById('wt-new-wrap').style.display = (tab === 'new') ? '' : 'none';
  var sw = document.getElementById('wt-sat-wrap');
  if (sw) sw.style.display = (tab === 'sat') ? '' : 'none';
  var hw = document.getElementById('wt-hold-wrap');
  if (hw) hw.style.display = (tab === 'hold') ? '' : 'none';
  var ow = document.getElementById('wt-ovm-wrap');
  if (ow) ow.style.display = (tab === 'ovm') ? '' : 'none';
  var cw = document.getElementById('wt-ovchg-wrap');
  if (cw) cw.style.display = (tab === 'ovchg') ? '' : 'none';
  var ew = document.getElementById('wt-swev-wrap');
  if (ew) ew.style.display = (tab === 'swev') ? '' : 'none';
  if (tab === 'near') { if (typeof startWatchNear === 'function') startWatchNear().catch(function (e) { hush('watch', e); }); }
  else if (tab === 'new') { if (typeof startEtfNew === 'function') startEtfNew(false); }
  else if (tab === 'screen') { if (typeof startEtfScreen === 'function') { renderEtfScreen(); startEtfScreen(false); } }
  else if (tab === 'bond') { _wtBondLoad(); renderWatchBond(); wtBondRefreshPx(); _wtMetricsPrep('bond'); }
  else if (tab === 'act') { _wtActLoadCache(); renderWatchAct(); wtActRefreshPx(); _wtMetricsPrep('act'); }
  // 持股評比：迴歸要日線（走代理、有配額），所以不在進頁時自動跑，
  // 當日快取在就直接畫，沒有的話由使用者按「重新計算」。
  // 衛星評比：資料是靜態檔（data/sat-rank.json），不走代理也不佔配額，進頁就讀。
  else if (tab === 'sat') { if (typeof startSat === 'function') startSat(false); }
  else if (tab === 'hold') { renderHoldings(); startHoldings(false); }
  // 重疊矩陣：名單與持股評比共用同一份每日快取，所以只在手上沒有時才抓
  else if (tab === 'ovm') { if (typeof startOvMatrix === 'function') startOvMatrix(false); }
  // 夜推漲跌：要夜盤與各檔日線，第一次進頁要等，所以同樣只在切過來時才跑
  else if (tab === 'ovchg') { if (typeof startOvChg === 'function') startOvChg(false); }
  // 換股評估：資料是靜態檔（data/sector-hist.json），一次抓完不走代理，進頁就讀
  else if (tab === 'swev') { if (typeof startSwapEv === 'function') startSwapEv(false); }
  else renderWatch();
  wtShellFit();
  wtShellWatch();
}

// 子頁籤各自的捲動區：這一塊以上全部固定不動，捲的是這一塊。
// 沒列進來的四個子頁籤（衛星評比、持股評比、重疊矩陣、換股評估）是多張表格，
// 挑其中一張當捲動區，其餘會被釘在底下不能捲，比現在更難讀，所以維持整頁捲動。
var WT_SHELL_SEL = {
  list:   '#watch-wrap .wt-wrap',
  near:   '#wt-near-wrap .wt-wrap',
  bond:   '#wt-bond-wrap .wt-wrap',
  act:    '#wt-act-wrap .wt-wrap',
  screen: '#wt-screen-wrap > .inv-table-wrap',
  'new':  '#wt-new-wrap > .inv-table-wrap',
  ovchg:  '#wt-ovchg-wrap > .inv-table-wrap'
};
function wtShellFit() {
  var sel = WT_SHELL_SEL[_wtTab];
  if (sel && typeof pgShellFit === 'function') pgShellFit('watch-view', sel);
}
// 各子頁籤的資料是分批回來的（夜盤、日線、指標欄），表格長出來、上面的統計列才填好，
// 捲動區的高度都要跟著重算。只盯內容增減，不盯屬性：量完要寫回高度，
// 盯屬性會變成自己觸發自己。
var _wtShellObs = null, _wtShellPend = 0;
function wtShellWatch() {
  if (_wtShellObs || typeof MutationObserver === 'undefined') return;
  var view = document.getElementById('watch-view');
  if (!view) return;
  _wtShellObs = new MutationObserver(function () {
    if (_wtShellPend) return;
    _wtShellPend = setTimeout(function () { _wtShellPend = 0; wtShellFit(); }, 80);
  });
  _wtShellObs.observe(view, { childList: true, subtree: true });
}
window.addEventListener('resize', function () { wtShellFit(); });

// 指標欄的背景補資料（排名、填息、內扣、配息頻率）。
// 填息要逐檔抓日線，主動式 36 檔第一次進頁約一分鐘，之後當日快取。
function _wtMetricsPrep(tab) {
  if (typeof esMetricsPrep !== 'function') return;
  var codes = [];
  if (tab === 'bond') { var d = _wtBondLoad(); codes = d && d.rows ? d.rows.map(function (r) { return r.code; }) : []; }
  else { codes = (_wtAct && _wtAct.rows) ? _wtAct.rows.map(function (r) { return r.code; }) : []; }
  if (!codes.length) return;
  esMetricsPrep(tab, codes, function () {
    if (tab === 'bond') renderWatchBond(); else renderWatchAct();
  });
}

// ── 候選池（依代號末碼分類；債券再以名稱鎖定高息類，避免掃描投等債/公債浪費配額）──
// 債券 ETF：末碼 B＝被動、D＝主動（00984D 主動聯博全球非投等）。
// 合約名稱最長 8 字會被截斷（「主動聯博全球非投」後面的「等債」被切掉）→ 關鍵字用短前綴「非投」「高收」。
var WT_HY_RE = /非投|高收|高息|優先|新興/;
// 主動式（D）檔數少，全部掃描（投等、收益型也列入，由年殖利率門檻決定去留）；被動式（B）上百檔，仍只掃高收益類以節省配額
function _wtBondPool() {
  return (_wtIdx || []).filter(function (x) { return /^00\d+D$/.test(x.c) || (/^00\d+B$/.test(x.c) && WT_HY_RE.test(x.n)); });
}
function _wtActPool() {
  return (_wtIdx || []).filter(function (x) { return /^00\d+A$/.test(x.c); });
}

// 配息頻率（年幾次）：≥2 筆時由除息間隔推得；只有 1 筆時 _divInferStep 會回傳「年配」預設，
// 但債券 ETF（末碼 B）幾乎都是月配 → 僅該類推定為月配，其餘維持原預設。掃描與除息彈窗共用，避免兩處判斷分歧。
function _wtFreq(code, recsAsc) {
  var n = (recsAsc || []).length;
  // 頻率一律交給 _divInferStep（已內含「紀錄不足時債券 ETF 視為月配」的規則），此處只負責標記是否為推定值
  var recs = (recsAsc || []).slice();
  if (!recs.length) recs = [{ code: code }];
  else if (!recs[0].code) recs = recs.map(function (r) { return Object.assign({ code: code }, r); });
  var s = (typeof _divInferStep === 'function') ? _divInferStep(recs) : 12;
  var known = (typeof _divFreqOverride === 'function') && _divFreqOverride(code);   // 手動登錄或 TWSE 官方頻率 → 不是推定值
  return { step: s, freq: 12 / s, guessed: n < 2 && !known, n: n };
}

// ── 除息資料永久快取：key = code|年月；當月除息日已公告即命中，不再呼叫 Yahoo ──
function _wtDivCache() {
  try { return JSON.parse(localStorage.getItem(WT_DIV_LS) || '{}') || {}; } catch (e) { return {}; }
}
function _wtDivSave(map) { try { localStorage.setItem(WT_DIV_LS, JSON.stringify(map)); } catch (e) {} }

// 取單檔配息並算殖利率；優先讀永久快取（當月已公告者）
async function _wtDivOf(code, ym, cache) {
  var key = code + '|' + ym;
  if (cache[key]) return cache[key];
  var recs = [];
  try { if (typeof _divGetRecs === 'function') recs = await _divGetRecs(code); } catch (e) { hush('watch', e); }
  recs = (recs || []).filter(function (r) { return r.exDate && r.amount != null; })
    .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  if (!recs.length) return { code: code, none: true };
  var last = recs[recs.length - 1];
  var f = _wtFreq(code, recs);
  var rec = { code: code, amount: last.amount, exDate: last.exDate, payDate: last.payDate || null,
              freq: f.freq, step: f.step, guessed: f.guessed, n: f.n };
  // 只有「該檔最近一次除息落在本月」才永久存檔（符合：當月已公佈除息日的先存檔、不再重複讀取）
  if (last.exDate.slice(0, 7) === ym) { cache[key] = rec; _wtDivSave(cache); }
  return rec;
}

// ── 債券 ETF 掃描（按鈕觸發；分批並行）──
function _wtBondTh() {
  var v = parseFloat(localStorage.getItem(WT_TH_LS));
  return isNaN(v) ? 7 : v;
}
function wtBondThChanged(el) {
  var v = parseFloat(el.value);
  if (!isNaN(v) && v >= 0) localStorage.setItem(WT_TH_LS, String(v));
}
function _wtBondLoad() {
  if (_wtBond) return _wtBond;
  try { _wtBond = JSON.parse(localStorage.getItem(WT_BOND_LS) || 'null'); } catch (e) { _wtBond = null; }
  return _wtBond;
}
async function wtScanBond() {
  if (_wtBusy) return;
  _wtBusy = true;
  var info0 = document.getElementById('wt-bond-info');
  if (info0) info0.textContent = '更新合約清單…';
  // 先重建合約清單再掃：清單少一檔，後面做什麼都補不回來（見 _wtEnsureContracts 的註解）
  try { await _wtEnsureContracts(true); } catch (e) { hush('watch', e); }
  var th = _wtBondTh(), pool = _wtBondPool(), ym = _divTwDate().iso.slice(0, 7);
  var info = document.getElementById('wt-bond-info');
  var cache = _wtDivCache(), rows = [], done = 0;

  // 現價：Shioaji 批次快照（本機、零 GAS）
  var px = {};
  try {
    for (var i = 0; i < pool.length; i++) {
      var cd = pool[i].c;
      if (!_contracts[cd]) { try { _contracts[cd] = await fetchContract(cd); } catch (e) { hush('watch', e); } }
    }
    var cons = pool.map(function (x) { return _contracts[x.c]; }).filter(Boolean);
    if (cons.length) {
      var snaps = await fetchSnapshots(cons);
      // change_rate 一併存：債券頁籤是每日快取，下一次進頁時 _contracts 裡未必有這幾檔，
      // 沒有參考價就算不出漲跌、現價也就上不了色。
      snaps.forEach(function (s) { if (s.close != null) { px[String(s.code)] = s.close; _rows[s.code] = { close: s.close, chgPct: s.change_rate, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) }; } });
    }
  } catch (e) { console.warn('[watch bond px]', e); }

  for (var b = 0; b < pool.length; b += WT_BATCH) {
    var batch = pool.slice(b, b + WT_BATCH);
    if (info) info.textContent = '掃描中 ' + Math.min(b + WT_BATCH, pool.length) + '/' + pool.length + '…';
    var got = await Promise.all(batch.map(function (x) { return _wtDivOf(x.c, ym, cache); }));
    got.forEach(function (r, k) {
      done++;
      if (!r || r.none) return;
      var p = px[r.code] != null ? px[r.code] : (_contracts[r.code] && _contracts[r.code].reference);
      if (!(p > 0)) return;
      rows.push({ code: r.code, name: batch[k].n, px: p, amount: r.amount, exDate: r.exDate, payDate: r.payDate,
        freq: r.freq, guessed: !!r.guessed, n: r.n || 0,
        mY: r.amount / p * 100, yY: r.amount * r.freq / p * 100 });
    });
  }
  var pass = rows.filter(function (r) { return r.yY >= th; }).sort(function (a, b2) { return b2.yY - a.yY; });
  _wtBond = { at: new Date().toISOString(), th: th, scanned: pool.length, got: rows.length, rows: pass };
  try { localStorage.setItem(WT_BOND_LS, JSON.stringify(_wtBond)); } catch (e) {}
  _wtBusy = false;
  renderWatchBond();
  _wtMetricsPrep('bond');
}

// ── 主動式 ETF 報酬（Yahoo 日K；每日快取）──
// 快取版本。v2 之後每一列存的是錨點收盤（c0／c1／c3）與配息，報酬和殖利率由現價當場算；
// v1 存的是算好的報酬、沒有錨點，直接拿來重算會整排變成「—」。版本不符就當作沒有快取。
var WT_ACT_V = 3;
function _wtActLoadCache() {
  if (_wtAct) return _wtAct;
  try {
    var c = JSON.parse(localStorage.getItem(WT_ACT_LS) || 'null');
    if (c && c.v === WT_ACT_V && c.day === _divTwDate().iso) _wtAct = c;
  } catch (e) {}
  return _wtAct;
}
// 回傳 { cl: 收盤序列, live: Yahoo 的即時價或 null }
// 當天那根日 K 的 close 常常是 null（實測 2026-10-30 00981A：10/28、10/29 有值，
// 10/30 是 null），濾掉空值就會退回前一日收盤，畫面上的現價因此慢一個交易日。
// 同一個回應的 meta.regularMarketPrice 是對的（26.66，與券商快照一致），順手帶回來當備援。
async function _wtActFetch(code) {
  var syms = [code + '.TW', code + '.TWO'];
  for (var i = 0; i < syms.length; i++) {
    try {
      var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(syms[i]) + '?interval=1d&range=2y';
      var r = await fetch(NEWS_GAS_URL + '?url=' + encodeURIComponent(url));
      var j = await r.json();
      var res = j.chart && j.chart.result && j.chart.result[0];
      if (!res) continue;
      var cl = ((res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [])
        .filter(function (x) { return x != null; });
      // 舊門檿是 5 根。剛上市幾天的檔因此整列消失，
      // 使用者從表上看不出它存在。一根就收：成立以來算得出來，
      // 近 1 月與近 3 月天數不足時本來就是空值，畫面會顯示「—」。
      if (cl.length >= 1) return { cl: cl, live: (res.meta && res.meta.regularMarketPrice) || null };
    } catch (e) { hush('watch', e); }
  }
  return null;
}

// 現價與衍生欄位分開：歷史收盤（c0／c1／c3）當天只抓一次，現價可以單獨刷新後重算。
// 報酬的終點一律用現價，不是 Yahoo 序列的最後一筆，否則會出現現價是今天、報酬是昨天。
function _wtActDerive(r) {
  var px = r.px;
  if (!(px > 0)) { r.r1 = r.r3 = r.rAll = r.y1 = r.yEst = null; return r; }
  var g = function (base) { return base > 0 ? (px - base) / base * 100 : null; };
  r.r1 = g(r.c1); r.r3 = g(r.c3); r.rAll = g(r.c0);
  r.y1 = r.amount ? r.amount / px * 100 : null;
  r.yEst = (r.amount && r.freq) ? r.amount * r.freq / px * 100 : null;
  return r;
}

// 現價：券商快照（本機、零 GAS），與關注清單、債券 ETF、ETF 評比同一個來源。
// 抓不到就退回 Yahoo 的即時價，再退回序列最後一筆收盤。
async function _wtActPx(codes, fallback) {
  var px = {};
  try {
    for (var i = 0; i < codes.length; i++) {
      if (!_contracts[codes[i]]) { try { _contracts[codes[i]] = await fetchContract(codes[i]); } catch (e) { hush('watch', e); } }
    }
    var cons = codes.map(function (c) { return _contracts[c]; }).filter(Boolean);
    if (cons.length) {
      var snaps = await fetchSnapshots(cons);
      snaps.forEach(function (s) {
        if (s.close != null && s.close > 0) {
          px[String(s.code)] = s.close;
          _rows[s.code] = { close: s.close, chgPct: s.change_rate, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) };
        }
      });
    }
  } catch (e) { console.warn('[watch act px]', e); }
  codes.forEach(function (c) { if (px[c] == null && fallback && fallback[c] > 0) px[c] = fallback[c]; });
  return px;
}

// 回到頁籤時只刷現價（本機快照，不碰 Yahoo）：歷史收盤仍用當天的快取
// 債券頁籤的現價刷新：比照主動式那一支。
// 歷史掃描（配息、殖利率）仍用當日快取，只重抓報價與漲跌。
async function wtBondRefreshPx() {
  var d = _wtBondLoad();
  // 不擋 _wtBusy：那是給重量掃描用的闥，快照刷新跟它無關。
  // 擋了的話進頁當下主掃描還在跑，這一次就被吞掉，現價與顏色停在上次掃描。
  if (!d || !d.rows || !d.rows.length) return;
  var codes = d.rows.map(function (r) { return r.code; });
  var fb = {}; d.rows.forEach(function (r) { fb[r.code] = r.px; });
  try {
    var px = await _wtActPx(codes, fb);
    d.rows.forEach(function (r) { if (px[r.code] > 0) r.px = px[r.code]; });
  } catch (e) { hush('watch', e); }
  renderWatchBond();
}
async function wtActRefreshPx() {
  if (!_wtAct || _wtAct.v !== WT_ACT_V || !_wtAct.rows.length || _wtBusy) return;
  var fb = {}, codes = _wtAct.rows.map(function (r) { fb[r.code] = r.pxFb || r.px; return r.code; });
  var px = await _wtActPx(codes, fb);
  _wtAct.rows.forEach(function (r) { if (px[r.code] > 0) { r.px = px[r.code]; _wtActDerive(r); } });
  _wtAct.pxAt = new Date().toISOString();
  try { localStorage.setItem(WT_ACT_LS, JSON.stringify(_wtAct)); } catch (e) {}
  renderWatchAct();
}
async function wtLoadAct(force) {
  if (_wtBusy) return;
  if (!force && _wtActLoadCache()) { renderWatchAct(); wtActRefreshPx(); return; }
  _wtBusy = true;
  var info0 = document.getElementById('wt-act-info');
  if (info0) info0.textContent = '更新合約清單…';
  // 與債券篩選同理：清單少一檔就永遠掃不到那一檔（見 _wtEnsureContracts 的註解）
  if (force) { try { await _wtEnsureContracts(true); } catch (e) { hush('watch', e); } }
  var pool = _wtActPool(), info = document.getElementById('wt-act-info'), rows = [];
  var ym = _divTwDate().iso.slice(0, 7), dcache = _wtDivCache(), fb = {};
  for (var b = 0; b < pool.length; b += WT_BATCH) {
    var batch = pool.slice(b, b + WT_BATCH);
    if (info) info.textContent = '取得日K ' + Math.min(b + WT_BATCH, pool.length) + '/' + pool.length + '…';
    var got = await Promise.all(batch.map(function (x) { return _wtActFetch(x.c); }));
    var dv = await Promise.all(batch.map(function (x) { return _wtDivOf(x.c, ym, dcache); }));
    got.forEach(function (o, k) {
      var d = dv[k] || {};
      if (!o) {
        // 上市上櫃的主動式 ETF 一律列入，卿使日K 整個抽不到。
        // 原本這裡直接 return，等於把那幾檔從名單上抹掉，
        // 使用者沒辦法從表上分辨「沒這檔」與「這檔沒資料」。
        // 現價還有機會從券商快照補上（見下方 _wtActPx），
        // 所以這裡不寫死為空，只是沒有歷史錨點可算報酬。
        rows.push({ code: batch[k].c, name: batch[k].n, days: 0,
          px: null, pxFb: null, c0: null, c1: null, c3: null,
          amount: d.none ? null : (d.amount != null ? d.amount : null),
          freq: d.none ? null : (d.freq || null), exDate: d.none ? null : (d.exDate || null) });
        return;
      }
      var cl = o.cl, n = cl.length;
      fb[batch[k].c] = o.live || cl[n - 1];
      // 錨點：20／60 個交易日前與第一筆。現價另外取，報酬在 _wtActDerive 算
      rows.push({ code: batch[k].c, name: batch[k].n, days: n,
        px: o.live || cl[n - 1], pxFb: o.live || cl[n - 1],
        c0: cl[0], c1: n > 20 ? cl[n - 1 - 20] : null, c3: n > 60 ? cl[n - 1 - 60] : null,
        amount: d.none ? null : (d.amount != null ? d.amount : null),
        freq: d.none ? null : (d.freq || null), exDate: d.none ? null : (d.exDate || null) });
    });
  }
  var px = await _wtActPx(rows.map(function (r) { return r.code; }), fb);
  rows.forEach(function (r) { if (px[r.code] > 0) r.px = px[r.code]; _wtActDerive(r); });
  rows.sort(function (a, b2) { return (b2.rAll == null ? -1e9 : b2.rAll) - (a.rAll == null ? -1e9 : a.rAll); });
  _wtAct = { v: WT_ACT_V, day: _divTwDate().iso, at: new Date().toISOString(),
             pxAt: new Date().toISOString(), rows: rows, pool: pool.length };
  try { localStorage.setItem(WT_ACT_LS, JSON.stringify(_wtAct)); } catch (e) {}
  _wtBusy = false;
  renderWatchAct();
  _wtMetricsPrep('act');
}

// 勾選與批次加入已移除：兩個頁籤改用 ±關注，一檔一檔點。
// 時間戳顯示：快取存的是 toISOString()，那是 UTC，直接切字串會比台灣時間少 8 小時
// （實測 2026-10-31 01:42 存檔，畫面寫成 2026-10-30 17:42）。顯示前加回時差。
function _wtAtTw(iso) {
  var t = Date.parse(iso);
  if (isNaN(t)) return String(iso || '').replace('T', ' ').slice(0, 16);
  return new Date(t + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 16);
}

// ── 債券 ETF／主動式 ETF 排序（狀態存本機，重新整理後維持）──
var WT_BSORT_LS = 'watch_bond_sort_v1', WT_ASORT_LS = 'watch_act_sort_v1';
function _wtLoadSort(ls, def, re) {
  try { var v = localStorage.getItem(ls); if (re.test(v || '')) return v; } catch (e) {}
  return def;
}
// 指標欄的值不在列物件裡（它來自評比那份當日資料），排序時要另外去問
var WT_MKEY = /^(rank|score|yCons|trend|y12|fill|fillDays|g6|g12|tr6|tr12|size|fee|prem)$/;
var _wtBondSort = _wtLoadSort(WT_BSORT_LS, 'yYDesc',
  /^(code|px|amount|mY|yY|yCost|exDate|payDate|rank|score|yCons|trend|y12|fill|fillDays|g6|g12|tr6|tr12|size|fee|prem)(Asc|Desc)$/);
function _wtNextSort(cur, k) { return cur === k + 'Desc' ? k + 'Asc' : k + 'Desc'; }
function _wtSortRows(rows, state) {
  var k = state.replace(/(Asc|Desc)$/, ''), asc = /Asc$/.test(state);
  var get = WT_MKEY.test(k) && typeof esWatchSortVal === 'function'
    ? function (r) { return esWatchSortVal(r.code, k); }
    // 成本年配這一欄沒有存在列上，要現算；未持股回 null，缺值墊底
    : (k === 'yCost' && typeof esCostYieldVal === 'function'
        ? function (r) { return esCostYieldVal(r.code, r.yY != null ? r.yY : r.yEst, r.px); }
        // 週轉中位數／最高月也不在列上：那是另一份月資料，現查
        : ((k === 'tvMed' || k === 'tvMax') && typeof tvSortVal === 'function'
            ? function (r) { return tvSortVal(r.code, k); }
            : function (r) { return r[k]; }));
  return rows.slice().sort(function (a, b) {
    var x = get(a), y = get(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;                                  // 缺值一律墊底
    if (y == null) return -1;
    var c = typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true }) : x - y;
    return asc ? c : -c;
  });
}
function _wtSortTh(state, fn, k, label, cls, tip) {
  var on = state.replace(/(Asc|Desc)$/, '') === k, asc = on && /Asc$/.test(state);
  return '<th class="' + (cls ? cls + ' ' : '') + 'sort-th' + (on ? ' sorted' : '') + '" onclick="' + fn + '(\'' + k + '\')"' +
    (tip ? ' title="' + tip + '"' : '') + '>' + label + '<span class="sort-ind">' + (on ? (asc ? '▲' : '▼') : '↕') + '</span></th>';
}
// ±關注：與 ETF 評比同一顆按鈕、同一句話。
// 按鈕上的字是「按下去會發生什麼」，不是「現在是什麼狀態」。
var _wtWmsg = '';
function wtWatchBtn(code) {
  var on = _wtLoad().indexOf(code) >= 0;
  return '<button class="swap-mini es-wbtn ' + (on ? 'on' : 'off') + '" title="'
    + (on ? '取消關注' : '加入關注清單') + '" onclick="wtWatchToggle(\'' + code + '\')">'
    + (on ? '－ 關注' : '＋ 關注') + '</button>';
}
function wtWatchToggle(code) {
  code = String(code);
  var list = _wtLoad(), i = list.indexOf(code);
  if (i >= 0) {
    list.splice(i, 1); _wtSave(); _wtUnsub(code);
    _wtWmsg = code + ' 已移出關注清單';
  } else if (list.length >= WT_MAX) {
    _wtWmsg = '關注清單已達上限 ' + WT_MAX + ' 檔，請先到「關注股票」移除';
  } else {
    list.push(code); _wtSave();
    _wtWmsg = code + ' 已加入關注清單';
    if (typeof startWatch === 'function') startWatch().catch(function (e) { hush('watch', e); });
  }
  _wtReRender();
  setTimeout(function () { if (_wtWmsg) { _wtWmsg = ''; _wtReRender(); } }, 4000);
}
function _wtReRender() {
  if (_wtTab === 'bond') renderWatchBond();
  else if (_wtTab === 'act') renderWatchAct();
  else renderWatch();
}
function _wtWmsgHtml() { return _wtWmsg ? '<span class="wt-dim">' + _wtWmsg + '</span>' : ''; }

function wtBondSort(k) {
  _wtBondSort = _wtNextSort(_wtBondSort, k);
  try { localStorage.setItem(WT_BSORT_LS, _wtBondSort); } catch (e) {}
  renderWatchBond();
}

// ── 渲染：債券 ETF ──
// 欄位：±關注｜代號｜名稱｜現價｜每股金額｜月配｜預估年配｜除息｜發放 ＋ 14 欄評比指標。
// 除息、發放只留月日：年份在這張表上沒有作用，兩欄各省 30px，那是能不能不捲動的差別。
function renderWatchBond() {
  var wrap = document.getElementById('wt-bond-wrap');
  if (!wrap) return;
  var th = _wtBondTh(), d = _wtBondLoad();
  var h = '<div class="wt-bar">年殖利率 ≥ <input id="wt-bond-th" class="sbl-inp" type="number" min="0" step="0.5" value="' + th +
    '" onchange="wtBondThChanged(this)"> %' +
    '<button class="btn-query" onclick="wtScanBond()">↻ 重新篩選</button>' +
    '<span id="wt-bond-info" class="wt-dim">' +
      (d ? '上次篩選 ' + _wtAtTw(d.at) + '（門檻 ' + d.th + '%｜掃 ' + d.scanned + ' 檔、取得 ' + d.got + ' 檔、通過 ' + d.rows.length + ' 檔）'
         : '尚未篩選，按「重新篩選」開始（約 ' + _wtBondPool().length + ' 檔，數秒）') + '</span>' +
    _wtWmsgHtml() + '</div>';

  if (!d || !d.rows.length) {
    h += '<div class="modal-loading">' + (d ? '沒有年殖利率 ≥ ' + d.th + '% 的標的，可調低門檻後重新篩選。' : '尚未篩選。') + '</div>';
    wrap.innerHTML = h; return;
  }
  var mh = (typeof esWatchHeads === 'function') ? esWatchHeads(ES_WCOLS2, _wtBondSort, 'wtBondSort', true) : '';
  // 11：原本 9 欄加上趨勢與成本年配
  var ncol = 11 + ((typeof ES_WCOLS2 !== 'undefined') ? ES_WCOLS2.length : 0);
  var sh = function (k, label, cls, tip) { return _wtSortTh(_wtBondSort, 'wtBondSort', k, label, cls, tip); };
  h += '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table wt-bond-t"><thead><tr>' +
    '<th>關注</th>' + sh('code', '代號') +
    '<th class="inv-st-cell" title="連續漲跌的天數：▲N 連漲 N 天、▼N 連跌 N 天、⤴ 今天轉漲、⤵ 今天轉跌。&#10;原本接在現價右邊，把那一欄的右對齊打掉了，所以搶出來自己一欄。">趨勢</th>' +
    '<th>名稱</th>' +
    sh('px', '現價', 'num') + sh('amount', '每股金額', 'num') +
    sh('mY', '月配', 'num', '月殖利率：每股金額 ÷ 現價') +
    sh('yY', '預估年配', 'num', '預估年殖利率：最近一次配息 × 配息期數 ÷ 現價。這一欄一律用現價') +
    sh('yCost', '成本年配', 'num', '每股年配 ÷ 成本均價：我手上這些一年實際領多少。&#10;未持股留「—」，那一格本來就沒有答案。&#10;跟左邊的預估年配是兩個問題：那一欄問現在買進能領多少') +
    sh('exDate', '除息') + sh('payDate', '發放') + mh +
    '</tr></thead><tbody>';
  var md = function (iso) { return iso ? '<span title="' + iso + '">' + iso.slice(5).replace('-', '/') + '</span>' : '—'; };
  _wtSortRows(d.rows, _wtBondSort).forEach(function (r) {
    var open = _wtBondOpen === r.code;
    h += '<tr class="es-row' + (open ? ' es-row-open' : '') + '" onclick="wtBondRowClick(event,\'' + r.code + '\')">' +
      '<td class="es-wcell">' + wtWatchBtn(r.code) + '</td>' +
      '<td class="inv-code">' + _wtHeldTag(r.code)
        + '<span class="code-link" title="看線圖" onclick="openChartPop(\'' + r.code + '\')">' + r.code + '</span></td>' +
      '<td class="inv-st-cell">'
        + (typeof rbStreakSlot === 'function' ? rbStreakSlot(r.code) : '') + '</td>' +
      '<td class="inv-name">' + r.name + '</td>' +
      (function () { var pc = wtPxCell(r.code, r.px);
        return '<td class="' + pc.cls + '">'
          + (pc.txt ? '<span class="rb-bpx">' + pc.txt + '</span>' : '—')
          + '</td>'; })() +
      '<td class="num">' + r.amount.toFixed(3) + '</td>' +
      '<td class="num swap-yield">' + r.mY.toFixed(2) + '%</td>' +
      '<td class="num swap-yield" title="' + (r.guessed ? '僅 1 筆配息紀錄，頻率推定為月配（新上市債券 ETF 慣例），待累積紀錄後自動修正'
        : '依 ' + r.n + ' 筆除息間隔推得年 ' + r.freq + ' 次') + '"><b>' + r.yY.toFixed(2) + '%</b>' +
        (r.guessed ? '<span class="num-sub">*推定</span>' : '') + '</td>' +
      '<td class="num">' + ((typeof esCostCell === 'function') ? esCostCell(r.code, r.yY, r.px) : '—') + '</td>' +
      '<td>' + md(r.exDate) + '</td>' +
      '<td>' + md(r.payDate) + '</td>' +
      ((typeof esWatchCells === 'function') ? esWatchCells(r.code, ES_WCOLS2, true) : '') +
    '</tr>';
    if (open) h += '<tr class="es-drow"><td colspan="' + ncol + '" class="es-dslot" data-code="' + r.code + '"></td></tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    (typeof esStaticNote === 'function' ? esStaticNote(ES_WCOLS2) : '') +
    '<dt>預估年殖利率</dt><dd><code>最近一次配息 × 配息期數 ÷ 現價</code>，期數由歷次除息間隔推得。' +
    '預設依此由高至低排序，點欄位可改，排序會記住。' +
    '這一欄一律用現價，每一列同一個分母，所以比得動、也排得動。' +
    '<br>旁邊的<b>成本年配</b>用成本均價，回答「我手上這些一年實際領多少」，' +
    '未持股留「—」。兩欄並排才看得出差距：成本年配高於預估年配代表買在低點。</dd>' +
    '<dt>後面 14 欄</dt><dd>與「ETF 評比」「關注股票」同一份當日資料、同一套算法，欄位定義見評比頁說明。' +
    '這裡不重複放評比頁的「單次配、預估年配」：左邊的「月配、預估年配」是本頁自己掃出來的，' +
    '含「僅 1 筆紀錄推定為月配」那條規則，兩套並列會在剛公告配息時各說各話。</dd>' +
    '<dt>除息、發放</dt><dd>只顯示月日，滑過去看完整日期。</dd>' +
    '<dt>掃描範圍</dt><dd>末碼 D（主動式債券）全部，加上末碼 B 且名稱含「非投／高收／高息／優先／新興」者，共 ' +
    _wtBondPool().length + ' 檔。被動式投等債與公債檔數多、殖利率普遍偏低，不掃以節省配額。</dd>' +
    '<dt>標「*推定」</dt><dd>只有 1 筆配息紀錄（新上市），依債券 ETF 慣例推定為月配，累積第 2 筆後自動改用實際間隔。</dd>' +
    '<dt>快取</dt><dd>結果與「當月已公告除息」永久存檔，進頁不重抓，按「重新篩選」才更新。點列展開配息走勢與近 2 年紀錄。</dd>' +
    '</dl></div>';
  var keep = _wtBondOpen ? wrap.querySelector('.es-detail[data-code="' + _wtBondOpen + '"]') : null;
  if (keep) keep.remove();
  wrap.innerHTML = h;
  if (typeof rbStreakFill === 'function') rbStreakFill(wrap);
  if (typeof wtFitWrap === 'function') wtFitWrap();   // 先定表格要不要捲動，明細才量得到正確的可視寬
  if (typeof esMountDetail === 'function') esMountDetail(wrap.querySelector('.es-dslot'), keep);
}
var _wtBondOpen = null;   // 債券 ETF 頁籤：目前展開明細的代號（一次一列）
function wtBondRowClick(ev, code) {
  if (ev && ev.target && ev.target.closest('button, a, input, .code-link')) return;   // 勾選框、代號連結各有用途
  _wtBondOpen = (_wtBondOpen === code) ? null : code;
  renderWatchBond();
}

// ── 渲染：主動式 ETF ──
var _wtActSort = _wtLoadSort(WT_ASORT_LS, 'rAllDesc',
  /^(code|px|y1|yEst|yCost|tvMed|tvMax|r1|r3|rAll|days|rank|score|yCons|trend|y12|fill|fillDays|g6|g12|tr6|tr12|size|fee|prem)(Asc|Desc)$/);
function wtActSort(k) {
  _wtActSort = _wtNextSort(_wtActSort, k);
  try { localStorage.setItem(WT_ASORT_LS, _wtActSort); } catch (e) {}
  renderWatchAct();
}
// 欄位：±關注｜代號（含成份股）｜現價｜單次配｜預估年配｜成本年配｜週轉中位數｜最高月｜
//       近1月｜近3月｜成立以來｜天數 ＋ 14 欄評比指標。
// 名稱欄拿掉：它是這張表唯一長短差很多的文字欄，佔 112px，留著就一定會出現橫向捲軸。
// 名稱在滑過代號、展開明細時都看得到。成份股改成代號後面一顆小按鈕，不再自己佔一欄。
function renderWatchAct() {
  var wrap = document.getElementById('wt-act-wrap');
  if (!wrap) return;
  var d = _wtAct;
  var h = '<div class="wt-bar"><button class="btn-query" onclick="wtLoadAct(true)">↻ 重新計算</button>' +
    '<span id="wt-act-info" class="wt-dim">' +
      (d ? d.rows.length + ' 檔（上市上櫃全數）'
             + (function () {
                 var nd = d.rows.filter(function (r) { return !r.days; }).length;
                 return nd ? '，其中 ' + nd + ' 檔無日K' : '';
               })()
             + '｜更新 ' + _wtAtTw(d.at) + '（每日快取）'
         : '尚未載入，按「重新計算」開始（' + _wtActPool().length + ' 檔，約 10 秒）') + '</span>' +
    _wtWmsgHtml() + '</div>';
  if (!d || !d.rows.length) { h += '<div class="modal-loading">尚未載入報酬資料。</div>'; wrap.innerHTML = h; return; }

  var sh = function (k, label, cls, tip) { return _wtSortTh(_wtActSort, 'wtActSort', k, label, cls == null ? 'num' : cls, tip); };
  // 空值兩種：整檔抽不到日K 是 X，有日K 但天數不足是 —
  var gapX = function (t) { return '<span class="na-gap" title="' + t + '">✕</span>'; };
  var na = function (r, tip) {
    return r.days ? '<span class="flat" title="' + tip + '">—</span>'
                  : gapX('Yahoo 日K 整檔抽不到，按「重新計算」再試');
  };
  var pctR = function (v, r, tip) {
    return v == null ? na(r, tip) : '<span class="' + colorClass(v) + '">' + (v >= 0 ? '+' : '') + v.toFixed(2) + '%</span>';
  };
  // 殖利率不套漲跌色：它不是漲跌，正負沒有意義，與 ETF 評比、新上市 ETF 的呈現一致
  var yld = function (v) { return v == null ? '<span class="flat">—</span>' : v.toFixed(2) + '%'; };
  // 沒有配息紀錄的那幾檔要說明是「查不到」，不是「配 0」。
  // 每股金額本來獨立顯示在「單次配」裡，欄位擠不下之後移進這句提示。
  var dtip = function (r) {
    if (r.amount == null) return ' title="查無配息紀錄（未配息或資料未揭露）"';
    return ' title="最近一次 ' + r.exDate + ' 每股 ' + r.amount + ' 元，年 ' + r.freq + ' 次"';
  };
  var mh = (typeof esWatchHeads === 'function') ? esWatchHeads(ES_WCOLS2, _wtActSort, 'wtActSort') : '';
  // 13：原本 9 欄加上趨勢、成本年配，以及週轉中位數與最高月
  var ncol = 13 + ((typeof ES_WCOLS2 !== 'undefined') ? ES_WCOLS2.length : 0);
  h += '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table wt-act-t"><thead><tr>' +
    '<th>關注</th>' + sh('code', '代號', '') +
    '<th class="inv-st-cell" title="連續漲跌的天數：▲N 連漲 N 天、▼N 連跌 N 天、⤴ 今天轉漲、⤵ 今天轉跌。&#10;原本接在現價右邊，把那一欄的右對齊打掉了，所以搶出來自己一欄。">趨勢</th>' +
    sh('px', '現價') +
    sh('y1', '單次配', 'num', '單次殖利率：最近一次配息 ÷ 現價。滑過數字看除息日與每股金額') +
    sh('yEst', '預估年配', 'num', '預估年殖利率：最近一次配息 × 年配息次數 ÷ 現價。這一欄一律用現價') +
    sh('yCost', '成本年配', 'num', '每股年配 ÷ 成本均價：我手上這些一年實際領多少。&#10;未持股留「—」，那一格本來就沒有答案。&#10;跟左邊的預估年配是兩個問題：那一欄問現在買進能領多少') +
    sh('tvMed', '週轉中位數', 'num', '基金賣出週轉率的逐月中位數：經理人一個月主動換掉幾成部位。&#10;已扣掉投資人贖回與配息逼著賣的部分，所以會有負值，負值代表主動賣出實際上是零。&#10;滑過數字看有幾個月的資料，月份數少的不要跟多的直接比') +
    sh('tvMax', '最高月', 'num', '同期間的單月最高。中位數看不出時間趨勢，最高月補的是「最忙的那個月忙到什麼程度」') +
    sh('r1', '近1月') + sh('r3', '近3月') + sh('rAll', '成立以來') +
    sh('days', '天數', 'num', 'Yahoo 可取得的交易日數，越短代表上市越新') + mh + '</tr></thead><tbody>';
  _wtSortRows(d.rows, _wtActSort).forEach(function (r) {
    var open = _wtActOpen === r.code;
    h += '<tr class="es-row' + (open ? ' es-row-open' : '') + '" onclick="wtActRowClick(event,\'' + r.code + '\')">' +
      '<td class="es-wcell">' + wtWatchBtn(r.code) + '</td>' +
      '<td class="inv-code">' + _wtHeldTag(r.code)
        + '<span class="code-link" title="' + (r.name ? r.name.replace(/"/g, '&quot;') + '（點代號看線圖）' : '看線圖')
        + '" onclick="openChartPop(\'' + r.code + '\')">' + r.code + '</span>'
        + '<button class="btn-detail btn-1w wt-cst" title="成份股" onclick="openConstituents(\'' + r.code + '\')">成</button></td>' +
      '<td class="inv-st-cell">'
        + (typeof rbStreakSlot === 'function' ? rbStreakSlot(r.code) : '') + '</td>' +
      (function () { var pc = wtPxCell(r.code, r.px);
        return '<td class="' + pc.cls + '">'
          + (pc.txt ? '<span class="rb-bpx">' + pc.txt + '</span>'
                    : gapX('券商快照與 Yahoo 都取不到價'))
          + '</td>'; })() +
      '<td class="num"' + dtip(r) + '>' + yld(r.y1) + '</td>' +
      // 預估年配套上跟保守年配同一組亮度：這一頁的預估年配是本頁自己畫的，
      // 不走共用元件，漏掉的話同一列會一欄有亮度一欄白字。單次配不套，它是單期的尺度。
      '<td class="num"' + dtip(r) + '>'
        + (r.yEst == null ? '<span class="flat">—</span>'
           : ((typeof esYbWrap === 'function') ? esYbWrap(r.yEst) : yld(r.yEst))) + '</td>' +
      '<td class="num">' + ((typeof esCostCell === 'function') ? esCostCell(r.code, r.yEst, r.px) : '—') + '</td>' +
      '<td class="num">' + ((typeof tvCell === 'function') ? tvCell(r.code, 'med') : '—') + '</td>' +
      '<td class="num">' + ((typeof tvCell === 'function') ? tvCell(r.code, 'max') : '—') + '</td>' +
      '<td class="num">' + pctR(r.r1, r, '上市不足 20 個交易日，沒有一個月前的錨點') + '</td>' +
      '<td class="num">' + pctR(r.r3, r, '上市不足 60 個交易日，沒有三個月前的錨點') + '</td>' +
      '<td class="num"><b>' + pctR(r.rAll, r, '沒有可用的起點收盤') + '</b></td>' +
      '<td class="num' + (r.days && r.days < 60 ? ' swap-warn' : '') + '">'
        + (r.days ? r.days : gapX('Yahoo 日K 整檔抽不到')) + '</td>' +
      ((typeof esWatchCells === 'function') ? esWatchCells(r.code, ES_WCOLS2, false, r.yEst) : '') +
    '</tr>';
    if (open) h += '<tr class="es-drow"><td colspan="' + ncol + '" class="es-dslot" data-code="' + r.code + '"></td></tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    (typeof esStaticNote === 'function' ? esStaticNote(ES_WCOLS2) : '') +
    '<dt>現價</dt><dd>券商即時快照，與關注清單、債券 ETF、ETF 評比同一個來源，盤中回到本頁籤會自動刷新。' +
    'Yahoo 當天那根日 K 的收盤常常是空值，只靠它會慢一個交易日。</dd>' +
    '<dt>名稱與成份股</dt><dd>名稱欄拿掉了，它是這張表唯一長短差很多的文字欄，留著就會出現橫向捲軸。' +
    '滑過代號看得到名稱，展開明細也有。代號後面的〔成〕是成份股。</dd>' +
    '<dt>代號前面的「持」</dt><dd>這一檔現在手上有部位，出借中的也算。'
    + '四個子頁籤用的是同一個標記。</dd>' +
    '<dt>預估年配與成本年配</dt><dd>兩欄問的是不同的事。'
    + '<b>預估年配</b>一律用現價，回答「現在買進能領多少」，是買進與換股的比較基準，'
    + '所以每一列都同一個分母。'
    + '<b>成本年配</b>用成本均價，回答「我手上這些一年實際領多少」，未持股留「—」：'
    + '那一格本來就沒有答案，填現價殖利率會變成旁邊那一欄的複製品。'
    + '<br>兩欄並排才看得出差距：成本年配高於預估年配代表買在低點，反過來就是買貴了。'
    + '<br>成本是還原過的（券商記的已經扣掉領過的配息），與庫存頁同一個數字。'
    + '<br>不能告訴你什麼：換股真正拿得回來的錢是<b>現價</b>乘張數，不是成本乘張數，'
    + '所以兩欄都比不出「換過去之後每月領的錢是多是少」，那要再算一次賣出金額能買幾張。'
    + '配息率也不等於總報酬，價格那一邊兩欄都不管。</dd>' +
    '<dt>單次配／預估年配</dt><dd>最近一次配息 ÷ 現價，以及再乘上年配息次數。欄位定義與 ETF 評比、新上市 ETF 相同。' +
    '滑過數字可看除息日與每股金額。顯示「—」代表查無配息紀錄（未配息或資料未揭露）。</dd>' +
    '<dt>報酬</dt><dd>起點用 Yahoo 日收盤價，終點用現價。主動式 ETF 多未配息或配息少，<code>價格報酬 ≈ 總報酬</code>。</dd>' +
    '<dt>週轉中位數／最高月</dt><dd>' +
    '<b>定義</b>：投信投顧公會每月公布的「當月週轉率」，取這一檔所有有數字月份的中位數，'
    + '以及同期間的單月最高。這個欄位是賣出週轉率：當月賣出股票類標的的金額，'
    + '先扣掉投資人淨贖回的金額、再扣掉發放配息的金額，除以當月基金平均規模。'
    + '扣完可能是負的。資料自 2024 年 1 月起，每月更新一次'
    + (typeof tvDataMonth === 'function' && tvDataMonth() ? '，目前到 ' + tvDataMonth() : '') + '。'
    + '<br><b>比較基準</b>：只跟這張表裡的其他主動式 ETF 比。九檔有數字的中位數落在 2.5 到 64.7，'
    + '中間值 22.0；最高月落在 40.4 到 124.6，中間值 53.6。'
    + '不要拿去跟被動式 ETF 比：被動式三十五檔的中位數中間值只有 0.1，看起來低得多，'
    + '但它們的高峰月份固定撞在同幾個月（三十五檔裡二十五檔的前三高月份至少兩個落在同一個月），'
    + '那是指數換股，不是有人在操作；主動式有十一個月以上資料的五檔，一檔都沒有這種集中。'
    + '兩邊的數字長得一樣，意思完全不同。'
    + '<br><b>白話</b>：這個數字是經理人一個月主動換掉幾成部位。22 代表一個月換掉約兩成，'
    + '最高月 125 代表那個月整個組合幾乎翻過一遍。'
    + '<br><b>機制</b>：為什麼要扣掉贖回與配息。投資人贖回，基金必須賣股變現金還他；'
    + '要發配息，也必須賣股湊現金。這兩種賣出都不是經理人想賣的，留在分子裡會把「被迫賣」'
    + '算成「主動換股」，規模縮水的基金就會看起來特別積極。扣掉之後剩下的才是他自己的決定。'
    + '扣到變負數，代表那個月的賣出金額還不足以支付贖回與配息，主動賣出實際上是零，'
    + '不是「反向操作」。0050 三十四個月全是負的就是這個形狀。'
    + '<br><b>行動含義</b>：這一欄說明報酬是怎麼來的，不說明報酬好不好，要跟右邊的報酬欄一起看。'
    + '高週轉加上領先，報酬來自換股，換股停了報酬也會停；'
    + '高週轉加上落後，換了半天沒換出效果，交易成本卻都是基金在付；'
    + '低週轉加上領先，報酬來自當初選的那幾檔，看成分股比看這一欄有用；'
    + '低週轉加上落後，問題在選股本身，不在操作頻率。'
    + '<br><b>不能告訴你什麼</b>：不能說好或壞、貴或便宜，週轉高不等於亂做。'
    + '看不出換股的方向，加碼了什麼、減碼了什麼要看成分股。'
    + '中位數看不出時間趨勢，逐月升高和逐月下降可以有同一個中位數，旁邊才擺最高月。'
    + '月份數每一檔不同，最少的只有五個月，五個月的中位數和三十四個月的不是同一個強度的證據，'
    + '滑過數字會顯示有幾個月。還有三家投信完全沒申報，那幾檔沒有數字，'
    + '跟它們實際換了多少完全無關。</dd>' +
    '<dt>後面 14 欄</dt><dd>與「ETF 評比」「關注股票」同一份當日資料、同一套算法。' +
    '這批 ETF 多為今年上市，一年期的欄位（評比排名、類別排名、一年價格、一年含息）大半會是空的——' +
    '那是數字不存在，不是沒抓到。填息率與平均填息要有除息紀錄才算得出來。</dd>' +
    '<dt>空格的三種意思</dt><dd><span class="na-gap">✕</span> 是<b>資料源沒給</b>' +
      '（日K 整檔抽不到），按「重新計算」有機會會有；' +
      '<span class="flat">—</span> 是<b>資料拿到了但算不出來</b>（天數不足、查無配息紀錄），' +
      '重抓也不會變；週轉率那兩欄的 <span class="flat">未申報</span> 是' +
      '<b>那家投信沒有向公會申報這個欄位</b>，不是 0、也不是沒抓到，重抓永遠不會有。' +
      '滑過去會說是哪一種。</dd>' +
    '<dt>列入範圍</dt><dd>上市與上櫃的主動式股票型 ETF（代號結尾 A）<b>全數列入</b>，' +
      '抽不到資料的也列，欄位放「—」。這樣才分辨得出「沒這檔」與「這檔沒資料」。' +
      '主動式債券 ETF（結尾 D）在「債券 ETF」頁籤，不重複列在這裡。</dd>' +
    '<dt>務必同時看「天數」</dt><dd>多為新上市，49 天的報酬與 194 天的報酬不可直接比較。' +
    '天數不足者近1月／近3月顯示「—」。</dd>' +
    '<dt>排序與快取</dt><dd>預設依成立以來由高至低，點欄位可改、再點反向，排序會記住。' +
    '每日快取，按「重新計算」強制更新。點列展開配息走勢與近 2 年紀錄。</dd>' +
    '</dl></div>';
  var keep = _wtActOpen ? wrap.querySelector('.es-detail[data-code="' + _wtActOpen + '"]') : null;
  if (keep) keep.remove();
  wrap.innerHTML = h;
  if (typeof rbStreakFill === 'function') rbStreakFill(wrap);
  if (typeof wtFitWrap === 'function') wtFitWrap();   // 先定表格要不要捲動，明細才量得到正確的可視寬
  if (typeof esMountDetail === 'function') esMountDetail(wrap.querySelector('.es-dslot'), keep);
}
var _wtActOpen = null;   // 主動式 ETF 頁籤：目前展開明細的代號（一次一列）
function wtActRowClick(ev, code) {
  if (ev && ev.target && ev.target.closest('button, a, input, .code-link')) return;
  _wtActOpen = (_wtActOpen === code) ? null : code;
  renderWatchAct();
}
