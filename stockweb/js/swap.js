// 股利總管 Web — 換股試算（股利估算子頁籤）
// 賣出部分/全部張數 → 手動輸入各檔買入張數（上限為賣出淨額），試算下個月起未來 12 個月每月股利增減
// 純前端試算：不下單、不改持股、不寫 Firestore。配息資料與推估規則沿用 dividend-est.js。

// 交易成本改由 swap-fee.js 依商品別計算，這兩個保留為該模組沒載入時的退路。
// 原本對所有 ETF 一視同仁課 0.2265%，但證交稅只在賣出側，而且被動債券 ETF
// 停徵（到 2026-12-31），主動債券與股票型照課 0.1%。
var SWAP_SELL_FEE = 0.002265;  // 退路：手續費＋交易稅合計
var SWAP_BUY_FEE = 0.001425;   // 退路：買入手續費率
function _swapSellRate(code) { return (typeof feeSell === 'function') ? feeSell(code) : SWAP_SELL_FEE; }
function _swapBuyRate() { return (typeof feeBuy === 'function') ? feeBuy() : SWAP_BUY_FEE; }
var SWAP_N = 12;               // 試算期數（下個月起 12 個月）
var SWAP_LS = 'swap_state_v2';   // v1→v2：舊版曾把買入張數夾成 0 存檔，遷移時丟棄該欄避免卡住不跟隨
var SWAP_LS_OLD = 'swap_state_v1';

var _swapState = null;   // {sells:{code:張}, buyExist:[], buyCodes:[], buyLots:{code:張}}
var _swapPx = {};        // code → 鎖定的現價快照（進頁時取，按鈕才刷新）
var _swapCalc = null;    // 最近一次試算結果
var _swapNote = '';      // 指定代碼載入訊息
var _swapBusy = false;

function _swapDefault() {
  return { sells: {}, buyExist: [], buyCodes: [], buyLots: {} };
}
function _swapLoad() {
  try {
    var raw = localStorage.getItem(SWAP_LS), migrated = false;
    if (raw == null) { raw = localStorage.getItem(SWAP_LS_OLD); migrated = true; }   // 由 v1 遷移
    var s = JSON.parse(raw || 'null');
    if (s && typeof s === 'object') {
      if (migrated) delete s.buyLots;                    // 丟掉舊版殘留的買入張數覆寫
      var d = _swapDefault();
      Object.keys(d).forEach(function (k) { if (s[k] == null) s[k] = d[k]; });
      return s;
    }
  } catch (e) {}
  return _swapDefault();
}
function _swapSave() { try { localStorage.setItem(SWAP_LS, JSON.stringify(_swapState)); } catch (e) {} }

// ── 子頁籤切換（股利估算 / 換股試算 / 填息追蹤）──
// 配息資料已提到主選單（divmeta-view），不在這裡。
var DIV_TABS = ['est', 'dchg', 'swap', 'refill'];
// 子頁籤（股利估算／換股試算／填息追蹤）記在本機：重新整理或從別頁回來時停在上次的頁籤
var DIV_TAB_LS = 'divest_tab_v1';
function divRestoreTab() {
  var t = null;
  try { t = localStorage.getItem(DIV_TAB_LS); } catch (e) {}
  if (t && t !== 'est' && DIV_TABS.indexOf(t) >= 0) divShowTab(t);
}
function divShowTab(tab) {
  if (DIV_TABS.indexOf(tab) < 0) tab = 'est';
  try { localStorage.setItem(DIV_TAB_LS, tab); } catch (e) {}
  // 顯示哪一個 pane 由 divnav.js 的左側選單決定，這裡只管延遲載入
  if (tab === 'dchg') { if (typeof startDivTrend === 'function') startDivTrend(); }
  else if (tab === 'swap') startSwap();
  else if (tab === 'refill' && typeof startRefill === 'function' &&
    (typeof _rfNeedsRefresh !== 'function' || _rfNeedsRefresh())) startRefill();   // 未算過、跨日、或收盤前算的 → 重算
}

// ── 期數/日期工具（ym = 年*12 + 月-1）──
function _swapYm(iso) { return (+iso.slice(0, 4)) * 12 + (+iso.slice(5, 7) - 1); }
function _swapYmLabel(ym) { return Math.floor(ym / 12) + '/' + ('0' + (ym % 12 + 1)).slice(-2); }
function _swapStartYm() { return _swapYm(_divTwDate().iso) + 1; }  // 下個月

// ── 配息事件序列（不含股數；股數由外層依除息日決定套舊或套新）──
// 三層來源：①已公告的真實紀錄 ②去年同月＋12 投影 ③依頻率補（新配息檔或投影未覆蓋的月份）
// 後兩層各自推算落點，可能對同一次配息產生兩個相鄰月份（例：半年配的 00922 曾同時排出
// 2026/10 與 2026/11，年配息被多算一次）。故第②③層加入最小間隔檢查：與既有事件相隔
// 不足配息週期一半者視為同一次配息的重複推估，跳過。①層為已公告事實，一律保留。
function _swapEvents(recs, startYm, n) {
  recs = (recs || []).filter(function (r) { return r.exDate; })
    .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  if (!recs.length) return [];
  var lastAmt = 0;
  for (var i = recs.length - 1; i >= 0; i--) { if (recs[i].amount != null) { lastAmt = recs[i].amount; break; } }
  var payOf = function (r) { return r.payDate || _divDerivePay(r.exDate); };   // 與股利估算同一推算規則
  var endYm = startYm + n - 1;
  var map = {};
  var step = _divInferStep(recs);
  // 最小間隔取週期一半：半年配(6)→3，季配(3)→1，月配(1)→1（月配相鄰本就是 1，不會誤殺）
  var minGap = Math.max(1, Math.floor(step / 2));
  var tooClose = function (ym) {
    return Object.keys(map).some(function (k) { return Math.abs(ym - (+k)) < minGap; });
  };

  recs.forEach(function (r) {
    var pay = payOf(r); if (!pay) return;
    var ym = _swapYm(pay);
    if (ym < startYm || ym > endYm) return;
    map[ym] = { ym: ym, exDate: r.exDate, payDate: pay, perShare: r.amount != null ? r.amount : lastAmt, src: 'actual' };
  });
  recs.forEach(function (r) {
    var pay = payOf(r); if (!pay) return;
    var pj = _addMonths(pay, 12), ym = _swapYm(pj);
    if (ym < startYm || ym > endYm || map[ym] || tooClose(ym)) return;
    map[ym] = { ym: ym, exDate: r.exDate ? _addMonths(r.exDate, 12) : null, payDate: pj, perShare: lastAmt, src: 'proj12' };
  });
  if (step > 0) {
    var ym2 = _swapYm(payOf(recs[recs.length - 1]));
    for (var k = 0; k < 40 && ym2 <= endYm; k++) {
      ym2 += step;
      if (ym2 < startYm || ym2 > endYm || map[ym2] || tooClose(ym2)) continue;
      var payIso = Math.floor(ym2 / 12) + '-' + ('0' + (ym2 % 12 + 1)).slice(-2) + '-15';
      map[ym2] = { ym: ym2, exDate: _addMonths(payIso, -1), payDate: payIso, perShare: lastAmt, src: 'freq' };
    }
  }
  return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return a.ym - b.ym; });
}

// ── 持股/報價小工具 ──
function _swapPos(code) {
  var out = null;
  (_positions || []).forEach(function (p) { if (String(p.code) === String(code)) out = p; });
  return out;
}
function _swapHeld(code) { return (_sharesMap && _sharesMap[String(code)]) || 0; }        // 總股數（含出借）
function _swapFree(code) {                                                                // 可直接賣（扣出借中）
  var p = _swapPos(code);
  return p ? Math.max(0, p.quantity - (p.lentShares || 0)) : _swapHeld(code);
}
// 每股成本均價（來自券商庫存 _positions[].price）
function _swapCostPx(code) {
  var p = _swapPos(code);
  return (p && p.price != null) ? p.price : null;
}
// 資本損益與含息損益：沿用持股庫存的 invOrigCost，不另外算一套。
// 同名的欄位在兩頁給出不同數字是最難查的那種錯，寧可依賴它。
// 成本要還原配息：券商記的成本已扣掉累積配息，加回才是當初實際付出的錢。
// 現值跟著「含稅費」切換走，與持股庫存同一個基準，所以這兩欄會跟左邊那個
// 未扣稅費的「市值」對不起來——那一欄問的是部位多大，這兩欄問的是賺賠多少。
function _swapPnl(code) {
  var p = _swapPos(code);
  var px = _swapPrice(code);
  if (!p || px == null || typeof invOrigCost !== 'function') return null;
  var oc = invOrigCost(p);
  var netVal = (typeof _taxMode !== 'undefined' && _taxMode) ? px * p.quantity * 0.997735 : px * p.quantity;
  var profit = netVal - oc.cost;
  return {
    profit: profit, div: oc.div, netVal: netVal, cost: oc.cost, ready: oc.ready,
    withDiv: (oc.div == null) ? null : profit + oc.div
  };
}
// 兩欄共用一個儲存格樣板：數值、顏色、提示的寫法在這裡定一次，
// 兩欄才不會日後各自飄掉。
function _swapPnlCell(v, tip) {
  var cls = (v == null) ? 'flat' : colorClass(v);
  return '<td class="num ' + cls + '"' + (tip ? ' title="' + tip + '"' : '') + '>' +
    (v == null ? '—' : (v >= 0 ? '+' : '') + Math.round(v).toLocaleString('zh-TW')) + '</td>';
}

// 預估殖利率＝最近一次配息 × 配息期數 ÷ 現價 ×100
// 配息期數：年配1、半年配2、季配4、月配12（由 _divInferStep 推得的月間隔換算：12÷間隔）
function _swapYield(code) {
  var recs = (typeof _divRecMap !== 'undefined') && _divRecMap[code];
  var px = _swapPrice(code);
  if (!recs || !recs.length || !(px > 0)) return null;
  var today = (typeof _divTwDate === 'function') ? _divTwDate().iso : '9999-99-99';
  var sorted = recs.filter(function (r) { return r.amount != null && r.exDate; })
    .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  if (!sorted.length) return null;
  var last = null;                                   // 最近一筆已發放（發放日已過）
  sorted.forEach(function (r) { if ((r.payDate || r.exDate) <= today) last = r; });
  if (!last) last = sorted[sorted.length - 1];        // 皆未發放（新檔）→ 取最近一筆
  var step = (typeof _divInferStep === 'function') ? _divInferStep(sorted) : 1;  // 月間隔 1/3/6/12
  var freq = 12 / step;                               // 配息期數 12/4/2/1
  return last.amount * freq / px * 100;
}
function _swapPrice(code) {
  code = String(code);
  if (_swapPx[code] != null) return _swapPx[code];
  var r = (typeof _rows !== 'undefined') && _rows[code];
  if (r && r.close != null) return r.close;
  var c = (typeof _contracts !== 'undefined') && _contracts[code];
  return (c && c.reference) || null;
}
function _swapName(code) {
  var c = (typeof _contracts !== 'undefined') && _contracts[code];
  return (c && c.name) || '';
}
// 買入清單：勾選的現有持股 ＋ 手動加入的指定代碼，合併去重（同代號以持股為準，避免重複計價）
function _swapPicks() {
  var out = [], seen = {};
  (_swapState.buyExist || []).concat(_swapState.buyCodes || []).forEach(function (c) {
    c = String(c);
    if (seen[c]) return;
    seen[c] = true; out.push(c);
  });
  return out;
}
function _swapCodes() {  // 持股代號（依代號排序）
  return Object.keys(_sharesMap || {}).filter(function (c) { return _sharesMap[c] > 0; })
    .sort(function (a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true }); });
}
function _swapLots(sh) { return (sh / 1000).toLocaleString('zh-TW', { maximumFractionDigits: 3 }); }
function _swapPlain(lots) { return String(Math.round(lots * 1000) / 1000); }  // 輸入框用純數字（無千分位）
function _swapSigned(v) { return (v > 0 ? '+' : (v < 0 ? '−' : '')) + fmtMoney(Math.abs(v)); }

// ── 核心試算 ──
function swapCompute() {
  var todayIso = _divTwDate().iso;
  var startYm = _swapStartYm();
  var thisYear = _divTwDate().y;

  var oldShares = {}, newShares = {};
  _swapCodes().forEach(function (c) { oldShares[c] = _swapHeld(c); newShares[c] = _swapHeld(c); });

  // 賣出
  var sellNet = 0, sellGross = 0, sellRows = [], recallShares = 0;
  Object.keys(_swapState.sells).forEach(function (code) {
    var lots = parseFloat(_swapState.sells[code]);
    if (!(lots > 0)) return;
    var px = _swapPrice(code); if (px == null) return;
    var sh = Math.min(Math.round(lots * 1000), oldShares[code] || 0);
    if (!(sh > 0)) return;
    var gross = px * sh, net = gross * (1 - _swapSellRate(code));
    sellGross += gross; sellNet += net;
    newShares[code] = (oldShares[code] || 0) - sh;
    var need = Math.max(0, sh - _swapFree(code));
    recallShares += need;
    sellRows.push({ code: code, sh: sh, px: px, gross: gross, net: net, recall: need });
  });

  // 買入標的：現有持股與指定代碼可同時買進 → 兩份清單合併（持股在前）並去重
  var picks = _swapPicks().filter(function (c) { return _swapPrice(c) != null; });

  // 買入張數改為完全手動輸入：無自動分配，未輸入即為 0
  // 買入總額以「賣出淨額」為硬上限：逐列用剩餘可用資金夾住，剩餘現金永不為負
  // capLots＝該列在剩餘資金下能買到的最大張數（手動輸入與上下鍵的天花板）
  var rowMap = {}, usedCash = 0;
  picks.forEach(function (code) {
    var px = _swapPrice(code), per = px * (1 + _swapBuyRate());
    var avail = Math.max(0, sellNet - usedCash);              // 這一列可動用的資金
    var capRaw = per > 0 ? avail / per : 0;
    var capSh = Math.floor(capRaw);
    var capLots = capSh / 1000;
    var ov = _swapState.buyLots[code];
    var lots = (ov != null && ov !== '') ? Math.max(0, Math.min(parseFloat(ov) || 0, capLots)) : 0;
    var sh = Math.min(Math.round(lots * 1000), capSh);
    var cost = sh * per;
    usedCash += cost;
    newShares[code] = (newShares[code] || 0) + sh;
    if (oldShares[code] == null) oldShares[code] = 0;
    rowMap[code] = { code: code, sh: sh, capLots: capLots, px: px, cost: cost };
  });
  var buyRows = picks.map(function (c) { return rowMap[c]; });  // 顯示順序仍依清單順序
  var cashLeft = Math.max(0, sellNet - usedCash);

  // 月度序列：涵蓋全部持股＋買入標的（未變動者前後相同，仍計入月現金流總額）
  var all = {};
  Object.keys(oldShares).forEach(function (c) { all[c] = true; });
  Object.keys(newShares).forEach(function (c) { all[c] = true; });

  var before = [], after = [];
  for (var i = 0; i < SWAP_N; i++) { before.push(0); after.push(0); }
  var beforeYear = 0, afterYear = 0;   // 今年剩餘月份小計
  var perCode = [];

  Object.keys(all).forEach(function (code) {
    var recs = (typeof _divRecMap !== 'undefined') && _divRecMap[code];
    var o = oldShares[code] || 0, nw = newShares[code] || 0;
    if (!recs || !recs.length) {
      if (o !== nw) perCode.push({ code: code, oldSh: o, newSh: nw, before: 0, after: 0, nodata: true });
      return;
    }
    var evs = _swapEvents(recs, startYm, SWAP_N);
    var bSum = 0, aSum = 0;
    evs.forEach(function (e) {
      var idx = e.ym - startYm;
      if (idx < 0 || idx >= SWAP_N) return;
      // 已除息未發放者仍歸原持有人 → 該期套「舊股數」；未除息才套「新股數」
      var past = e.exDate && e.exDate <= todayIso;
      var vb = e.perShare * o, va = e.perShare * (past ? o : nw);
      before[idx] += vb; after[idx] += va;
      bSum += vb; aSum += va;
      if (Math.floor(e.ym / 12) === thisYear) { beforeYear += vb; afterYear += va; }
    });
    if (o !== nw || bSum || aSum) perCode.push({ code: code, oldSh: o, newSh: nw, before: bSum, after: aSum });
  });

  perCode.sort(function (a, b) { return (b.after - b.before) - (a.after - a.before); });

  // ── 除息還原（只還原「下一次」除息）──
  // 賣出未除息的股票：該次配息領不到，但賣價仍含息（除息後股價才會扣掉）→ 等於已在賣價中收回 → 加回
  // 買進未除息的股票：領得到該次配息，但買價也含息、除息後股價會跌同額 → 扣回
  // 只還原下一次：現價只反映即將到來的那次配息，更後面的配息要持有時間累積，本來就該比兩邊的配息現金流。
  // 與「今年剩餘增減」同口徑：只計發放在今年的那次（除息 12 月、明年 1 月發放者不在今年剩餘增減內，也不還原）。
  var restoreYear = 0, restoreRows = [];
  var nextEx = function (code) {
    var recs = (typeof _divRecMap !== 'undefined') && _divRecMap[code];
    if (!recs || !recs.length) return null;
    return _swapEvents(recs, startYm - 1, SWAP_N + 1)          // 含本月發放，才不會漏掉這個月就除息的那次
      .filter(function (e) { return e.exDate && e.exDate > todayIso && e.perShare > 0; })[0] || null;
  };
  var addRestore = function (code, sh, sign) {
    var e = nextEx(code);
    if (!e || !(sh > 0) || Math.floor(e.ym / 12) !== thisYear) return;
    var v = sign * e.perShare * sh;
    restoreYear += v;
    restoreRows.push({ code: code, side: sign > 0 ? '賣' : '買', exDate: e.exDate, perShare: e.perShare, sh: sh, v: v, est: e.src !== 'actual' });
  };
  sellRows.forEach(function (r) { addRestore(r.code, r.sh, 1); });
  buyRows.forEach(function (r) { if (r) addRestore(r.code, r.sh, -1); });

  var annBefore = before.reduce(function (a, b) { return a + b; }, 0);
  var annAfter = after.reduce(function (a, b) { return a + b; }, 0);

  // 殖利率（以總現值為分母；換股後總市值＝原市值−賣出毛額＋買入成本＋剩餘現金）
  var totalVal = 0;
  _swapCodes().forEach(function (c) { var px = _swapPrice(c); if (px != null) totalVal += px * _swapHeld(c); });

  _swapCalc = {
    startYm: startYm, before: before, after: after, perCode: perCode,
    sellRows: sellRows, buyRows: buyRows, sellNet: sellNet, sellGross: sellGross,
    usedCash: usedCash, cashLeft: cashLeft, recallShares: recallShares,
    annBefore: annBefore, annAfter: annAfter, beforeYear: beforeYear, afterYear: afterYear,
    restoreYear: restoreYear, restoreRows: restoreRows,
    totalVal: totalVal
  };
  return _swapCalc;
}

// ── 進入頁面 ──
async function startSwap() {
  var wrap = document.getElementById('swap-wrap');
  var info = document.getElementById('swap-info');
  if (_swapBusy) return;
  _swapBusy = true;
  try {
    if (!_divEstResult) {
      waitBegin(wrap, { key: 'divest-all', normalMs: 17100, label: '載入持股與配息資料' });
      try { await startDividendEst(); } catch (e) { hush('swap', e); }
    }
    if (!_divEstResult) {
      wrap.innerHTML = '<div class="modal-loading">尚無配息資料，請先切到「股利估算」頁載入成功後再試。</div>';
      return;
    }
    _swapState = _swapLoad();
    _swapSnapPrices();
    // 指定代碼：補合約/報價/配息（重進頁沿用 localStorage 的清單）
    for (var i = 0; i < _swapState.buyCodes.length; i++) {
      await _swapEnsureCode(_swapState.buyCodes[i]);
    }
    if (info) info.textContent = _swapYmLabel(_swapStartYm()) + ' 起 12 個月';
    renderSwap();
  } finally { _swapBusy = false; }

}

// 鎖定現價快照（進頁時取一次；之後只有按「刷新現價」才更新，避免試算結果隨 tick 跳動）
function _swapSnapPrices() {
  _swapCodes().forEach(function (c) {
    var r = (typeof _rows !== 'undefined') && _rows[c];
    if (r && r.close != null) _swapPx[c] = r.close;
    else if (_swapPx[c] == null) {
      var ct = _contracts[c];
      if (ct && ct.reference) _swapPx[c] = ct.reference;
    }
  });
}

// 指定代碼：查合約 → 快照 → 配息紀錄（皆有每日快取／失敗容忍）
async function _swapEnsureCode(code) {
  code = String(code);
  if (!_contracts[code]) {
    try { _contracts[code] = await fetchContract(code); } catch (e) { hush('swap', e); }
  }
  if (!_contracts[code]) return false;
  if (_swapPx[code] == null) {
    try {
      var snaps = await fetchSnapshots([_contracts[code]]);
      (snaps || []).forEach(function (s) { if (s.close != null) _swapPx[String(s.code)] = s.close; });
    } catch (e) { hush('swap', e); }
    if (_swapPx[code] == null && _contracts[code].reference) _swapPx[code] = _contracts[code].reference;
  }
  if (typeof _divGetRecs === 'function' && !(_divRecMap[code] && _divRecMap[code].length)) {
    try { await _divGetRecs(code); } catch (e) { hush('swap', e); }
  }
  return true;
}

// ── 事件處理 ──
async function swapRefreshPrices() {
  var info = document.getElementById('swap-info');
  if (info) info.textContent = '刷新現價…';
  try {
    var codes = _swapCodes().concat(_swapState ? _swapState.buyCodes : []);
    var cons = codes.map(function (c) { return _contracts[c]; }).filter(Boolean);
    if (cons.length) {
      var snaps = await fetchSnapshots(cons);
      snaps.forEach(function (s) {
        if (s.close != null) { _swapPx[String(s.code)] = s.close; _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) }; }
      });
    }
  } catch (e) { console.warn('[swap refresh px]', e); }
  if (info) info.textContent = _swapYmLabel(_swapStartYm()) + ' 起 12 個月';
  renderSwap();
}

function swapReset() {
  _swapState = _swapDefault();
  _swapNote = '';
  _swapSave();
  renderSwap();
}

// 買入張數為使用者手動輸入，除非該標的被移出清單，否則不清除；金額上限由 swapUpdate 依剩餘資金夾住
function _swapClearBuyLots(code) {
  if (code == null) _swapState.buyLots = {};
  else delete _swapState.buyLots[code];
}

function swapSellInput(code, el) {
  var v = parseFloat(el.value);
  var maxLots = _swapHeld(code) / 1000;        // 上限＝持有張數（含出借）
  if (v > maxLots) { v = maxLots; el.value = v; }
  if (!(v > 0)) delete _swapState.sells[code]; else _swapState.sells[code] = v;
  _swapSave();
  swapUpdate();                                 // 賣出淨額變 → 買入張數保留，僅上限重算
}
function swapSellAll(code) {
  _swapState.sells[code] = _swapHeld(code) / 1000;
  _swapSave();
  renderSwap();
}
function swapToggleBuy(code, el) {
  var i = _swapState.buyExist.indexOf(code);
  if (el.checked) { if (i < 0) _swapState.buyExist.push(code); }
  else if (i >= 0) { _swapState.buyExist.splice(i, 1); _swapClearBuyLots(code); }  // 移出清單才清該檔
  _swapSave();
  renderSwap();
}
// 手動買入張數：空值＝不買；上限夾回於 swapUpdate 處理
function swapBuyLotsInput(code, el) {
  var v = el.value;
  if (v === '' || parseFloat(v) < 0) delete _swapState.buyLots[code];
  else _swapState.buyLots[code] = parseFloat(v);
  _swapSave();
  swapUpdate();
}
// ── 指定代碼的建議清單 ──
// 原本是純文字框，要先知道代碼才打得出來，打錯只會得到「查無代碼」。
// 資料用關注股票那份全市場合約索引（_wtEnsureContracts，當日快取在 localStorage），
// 樣式沿用它的搜尋建議（.wt-sug）。行為自己寫：那邊的動作是加入自選清單，
// 這裡是加進試算的買入標的，不是同一件事。
var _swapSug = [], _swapSugI = -1;

function swapCodeSug(el) {
  var q = String(el.value || '').trim().toUpperCase();
  // 索引還沒載入就先去載，載完再跑一次。載入要抓好幾頁合約，
  // 不能讓它擋住輸入，所以不 await，回來再重畫。
  if (typeof _wtIdx === 'undefined' || !_wtIdx || !_wtIdx.length) {
    if (typeof _wtEnsureContracts === 'function') {
      var box0 = document.getElementById('swap-code-sug');
      if (box0 && q) {
        box0.innerHTML = '<div class="wt-sug-item swap-sug-none">清單載入中…</div>';
        box0.style.display = '';
      }
      _wtEnsureContracts().then(function () {
        var cur = document.getElementById('swap-code-inp');
        if (cur && document.activeElement === cur) swapCodeSug(cur);
      });
    }
    return;
  }
  var idx = _wtIdx, byCode = [], byName = [];
  for (var i = 0; i < idx.length && byCode.length + byName.length < 60; i++) {
    var x = idx[i];
    if (!q) { byCode.push(x); continue; }
    if (x.c.toUpperCase().indexOf(q) === 0) byCode.push(x);
    else if (x.n && x.n.toUpperCase().indexOf(q) >= 0) byName.push(x);
  }
  _swapSug = byCode.concat(byName).slice(0, 20);
  _swapSugI = -1;
  _swapRenderSug();
}

function _swapRenderSug() {
  var box = document.getElementById('swap-code-sug');
  if (!box) return;
  if (!_swapSug.length) {
    box.innerHTML = '<div class="wt-sug-item swap-sug-none">沒有符合的標的</div>';
    box.style.display = '';
    return;
  }
  // 已經在買入清單或已持有的照樣列出來，但標示清楚，點了不會重複加
  var have = {};
  (_swapState.buyCodes || []).forEach(function (c) { have[c] = '已加入'; });
  box.innerHTML = _swapSug.map(function (x, i) {
    var tag = have[x.c] || '';
    return '<div class="wt-sug-item' + (tag ? ' added' : '') + (i === _swapSugI ? ' on' : '') + '"' +
      (tag ? '' : ' onmousedown="swapPickCode(\'' + x.c + '\')"') + '>' +
      '<span class="wt-sug-c">' + x.c + '</span>' +
      '<span class="wt-sug-n">' + (x.n || '') + '</span>' +
      '<span class="wt-sug-a">' + (tag || '＋ 加入') + '</span></div>';
  }).join('');
  box.style.display = '';
}

// 上下鍵選、Enter 加入。直接打完整代碼再按 Enter 的舊用法要留著，
// 所以沒有選中任何一列時，Enter 照原本的走。
function swapCodeKey(e) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!_swapSug.length) return;
    e.preventDefault();
    _swapSugI += (e.key === 'ArrowDown' ? 1 : -1);
    if (_swapSugI < -1) _swapSugI = _swapSug.length - 1;
    if (_swapSugI >= _swapSug.length) _swapSugI = -1;
    _swapRenderSug();
    return;
  }
  if (e.key === 'Escape') { swapCodeSugHide(); return; }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (_swapSugI >= 0 && _swapSug[_swapSugI]) swapPickCode(_swapSug[_swapSugI].c);
  else swapAddCode();
}

function swapPickCode(code) {
  var inp = document.getElementById('swap-code-inp');
  if (inp) inp.value = code;
  swapCodeSugHide();
  swapAddCode();
}

// 點選用 onmousedown，它比 blur 早一步，所以 blur 直接關就好
function swapCodeSugHide() {
  _swapSug = []; _swapSugI = -1;
  var box = document.getElementById('swap-code-sug');
  if (box) box.style.display = 'none';
}

async function swapAddCode() {
  var inp = document.getElementById('swap-code-inp');
  if (!inp) return;
  var code = (inp.value || '').trim().toUpperCase();
  if (!code) return;
  if (_swapState.buyCodes.indexOf(code) >= 0) { _swapNote = code + ' 已在清單中'; renderSwap(); return; }
  _swapNote = code + ' 載入中…';
  renderSwap();
  var ok = await _swapEnsureCode(code);
  if (!ok) { _swapNote = '查無代碼 ' + code; renderSwap(); return; }
  _swapState.buyCodes.push(code);
  if (inp) inp.value = '';   // 加完清空，不然下一檔要先自己刪掉上一個
  _swapClearBuyLots();
  var recs = _divRecMap[code];
  _swapNote = (recs && recs.length) ? '' : code + '（' + (_swapName(code) || '—') + '）查無配息紀錄，將以 0 計';
  _swapSave();
  renderSwap();
}
function swapDelCode(code) {
  var i = _swapState.buyCodes.indexOf(code);
  if (i >= 0) _swapState.buyCodes.splice(i, 1);
  _swapClearBuyLots();
  delete _swapState.buyLots[code];
  _swapSave();
  renderSwap();
}

// ── 渲染 ──
// 結構區（賣出/買入清單）只在增刪標的、切換模式時重繪；輸入數字時只更新衍生數字與結果區，避免游標跳掉
function renderSwap() {
  var wrap = document.getElementById('swap-wrap');
  if (!wrap || !_swapState) return;
  wrap.innerHTML = _swapSellHtml() + _swapBuyHtml() + '<div id="swap-result"></div>';
  swapUpdate();
}

// ── 賣出表排序 ──
// 表頭樣式與比較函式沿用關注股票那一套（_wtSortTh／_wtSortRows）：
// 缺值墊底、字串用 numeric 比較、點同一欄換升降，這些規則兩邊必須一致，
// 各寫一份遲早會飄掉。那邊的鍵名有一組是去評比資料現問的（rank/size/fee…），
// 這裡的鍵刻意避開那組，不會誤觸。
var SWAP_SSORT_LS = 'swap_sell_sort_v1';
var SWAP_SSORT_RE = /^(code|name|px|yld|cost|held|free|val|base|profit|withDiv)(Asc|Desc)$/;
var _swapSellSort = (function () {
  try { var v = localStorage.getItem(SWAP_SSORT_LS); if (SWAP_SSORT_RE.test(v || '')) return v; } catch (e) {}
  return 'codeAsc';                      // 預設維持原本的代號遞增，不按就跟以前一樣
})();
function swapSellSort(k) {
  _swapSellSort = (typeof _wtNextSort === 'function') ? _wtNextSort(_swapSellSort, k)
    : (_swapSellSort === k + 'Desc' ? k + 'Asc' : k + 'Desc');
  try { localStorage.setItem(SWAP_SSORT_LS, _swapSellSort); } catch (e) {}
  renderSwap();
}

function _swapSellHtml() {
  var codes = _swapCodes();
  // 「可賣」只在有出借／匯撥中的檔才有意義（可賣＝持有－出借中）；都沒出借時整欄與「持有」相同 → 不顯示
  var anyLent = (typeof _positions !== 'undefined' && _positions || []).some(function (p) { return p.lent && p.lentShares > 0; });
  var sh = function (k, label, cls, tip) { return _wtSortTh(_swapSellSort, 'swapSellSort', k, label, cls, tip); };
  // 年配息那一格平常是 swapUpdate 依代號填進去的，排序要在畫之前就知道值，
  // 所以這裡先算一次。格子本身仍由 swapUpdate 負責，這份只給排序用。
  var baseMap = {};
  try {
    (swapCompute().perCode || []).forEach(function (r) { baseMap[r.code] = r.before; });
  } catch (e) { hush('swap', e); }
  var rows = codes.map(function (code) {
    var px = _swapPrice(code), held = _swapHeld(code);
    var g = _swapPnl(code);
    return { code: code, name: _swapName(code), px: px, yld: _swapYield(code), cost: _swapCostPx(code),
      held: held, free: _swapFree(code), val: (px != null ? px * held : null),
      base: (baseMap[code] > 0 ? baseMap[code] : null),
      profit: g ? g.profit : null, withDiv: g ? g.withDiv : null, pnl: g };
  });
  if (typeof _wtSortRows === 'function') rows = _wtSortRows(rows, _swapSellSort);
  var h = '<div class="tx-box"><div class="tx-box-head"><span class="sub-title">賣出</span>' +
    '<span class="detail-note nb-keep">輸入張數或按「全部」；零股可輸入小數（0.5＝500 股）</span></div>' +
    '<div class="inv-table-wrap swap-tw"><table class="inv-table swap-table"><thead><tr>' +
    sh('code', '代號') + sh('name', '名稱') + sh('px', '現價', 'num') +
    sh('yld', '預估殖利率', 'num', '最近一次配息 × 配息期數 ÷ 現價（月配12、季配4、半年2、年配1）') +
    sh('cost', '成本', 'num', '每股成本均價（券商庫存）') +
    sh('held', '持有(張)', 'num') +
    (anyLent ? sh('free', '可賣(張)', 'num', '持有扣掉出借／匯撥中，可直接賣出的張數') : '') +
    sh('val', '市值', 'num') + sh('base', '年配息', 'num') +
    sh('profit', '資本損益', 'num', '現值 － 原始成本，純價差。原始成本是券商淨成本加回累積配息，' +
      '也就是當初實際付出的錢。與持股庫存同一個數字，一樣跟著「含稅費」切換。&#10;' +
      '這是整個部位的，不是你要賣的那幾張的。') +
    sh('withDiv', '含息損益', 'num', '資本損益 ＋ 已配息。配息只算目前還持有的批次，已賣掉的批次領過的不在內。&#10;' +
      '這是整個部位的，不是你要賣的那幾張的。') +
    // 這三欄不排：值來自輸入框，而輸入時整張表刻意不重繪（重繪游標會跳掉），
    // 排了之後順序會停在上一次重繪的狀態，看起來像排錯。
    '<th class="num">賣出張數</th><th></th><th class="num">賣出淨額</th></tr></thead><tbody>';
  rows.forEach(function (r) {
    var code = r.code, px = r.px, held = r.held, free = r.free, val = r.val;
    var v = _swapState.sells[code];
    var cost = r.cost, yld = r.yld;
    // 底色標「這一列我要賣」。狀態寫在列上，但平常不靠重繪維持：
    // 打字時整張表刻意不重繪（重繪游標會跳掉），所以底色由 swapUpdate 逐列切換。
    h += '<tr id="swap-row-' + code + '"' + (v > 0 ? ' class="swap-sel-on"' : '') + '>' +
      '<td class="inv-code"><span class="code-link" title="看線圖" onclick="openChartPop(\'' + code + '\')">' + code + '</span></td>' +
      '<td class="inv-name">' + _swapName(code) + '</td>' +
      '<td class="num">' + (px != null ? px.toFixed(2) : '—') + '</td>' +
      '<td class="num swap-yield">' + (yld != null ? yld.toFixed(2) + '%' : '—') + '</td>' +
      '<td class="num swap-cost">' + (cost != null ? cost.toFixed(2) : '—') + '</td>' +
      '<td class="num">' + _swapLots(held) + '</td>' +
      (anyLent ? '<td class="num' + (free < held ? ' swap-warn' : '') + '">' + _swapLots(free) + '</td>' : '') +
      '<td class="num">' + (val != null ? fmtMoney(val) : '—') + '</td>' +
      '<td class="num" id="swap-base-' + code + '">—</td>' +
      (function () {
        var g = r.pnl;
        if (!g) return '<td class="num flat">—</td><td class="num flat">—</td>';
        var warn = g.ready ? '' : '&#10;建倉明細尚未到齊，成本還沒還原配息，暫以券商淨成本計。';
        return _swapPnlCell(g.profit, '現值 ' + Math.round(g.netVal).toLocaleString('zh-TW') +
            ' － 原始成本 ' + Math.round(g.cost).toLocaleString('zh-TW') + warn) +
          _swapPnlCell(g.withDiv, g.withDiv == null ? ''
            : '資本損益 ' + Math.round(g.profit).toLocaleString('zh-TW') +
              ' ＋ 已配息 ' + Math.round(g.div).toLocaleString('zh-TW') + warn);
      })() +
      '<td class="num"><input class="sbl-inp swap-inp" type="number" min="0" max="' + (held / 1000) + '" step="1" value="' + (v != null ? v : '') + '"' +
        ' title="上下鍵每次 ±1 張；上限為持有 ' + _swapLots(held) + ' 張；零股請手動輸入小數（0.5＝500 股）" oninput="swapSellInput(\'' + code + '\',this)"></td>' +
      '<td><button class="swap-mini" onclick="swapSellAll(\'' + code + '\')">全部</button></td>' +
      '<td class="num" id="swap-sell-' + code + '">—</td>' +
    '</tr>';
  });
  h += '</tbody></table></div>' +
    '<div class="swap-foot">賣出總淨額 <b id="swap-sell-total">$0</b>' +
    '<span class="swap-dim">（已扣手續費 ' + (_swapBuyRate() * 100).toFixed(4) +
    '%，證交稅依商品別 0% 或 0.1%）</span>' +
    '<span class="swap-dim">　資本損益與含息損益是整個部位的，與賣出張數無關</span>' +
    '<span id="swap-recall" class="swap-warn"></span></div></div>';
  return h;
}

function _swapBuyHtml() {
  var h = '<div class="tx-box"><div class="tx-box-head"><span class="sub-title">買入</span>' +
    '<span class="detail-note nb-keep">現有持股與指定代碼可同時買進</span></div>';

  // 現有持股（勾選）
  h += '<div class="swap-sec-lb">現有持股</div><div class="swap-picks">';
  _swapCodes().forEach(function (code) {
    var on = _swapState.buyExist.indexOf(code) >= 0;
    var nm = _swapName(code);
    h += '<label class="swap-chip' + (on ? ' on' : '') + '" title="' + code + ' ' + nm + '"><input type="checkbox"' + (on ? ' checked' : '') +
      ' onchange="swapToggleBuy(\'' + code + '\',this)"><span class="swap-chip-c">' + code + '</span>' +
      '<span class="swap-dim swap-chip-n">' + nm + '</span></label>';
  });
  h += '</div>';

  // 指定代碼（手動加入）
  h += '<div class="swap-sec-lb">加入其他標的</div>' +
    '<div class="swap-opts"><span class="swap-code-wrap">' +
    '<input id="swap-code-inp" class="sbl-inp swap-code-inp" type="text" autocomplete="off"' +
    ' placeholder="輸入代碼或名稱，例 009、台積電"' +
    ' oninput="swapCodeSug(this)" onfocus="swapCodeSug(this)" onblur="swapCodeSugHide()"' +
    ' onkeydown="swapCodeKey(event)">' +
    '<div class="wt-sug swap-code-sug" id="swap-code-sug" style="display:none"></div></span>' +
    '<button class="btn-query" onclick="swapAddCode()">＋ 加入</button>' +
    (_swapNote ? '<span class="swap-warn">' + _swapNote + '</span>' : '') + '</div>';
  if ((_swapState.buyCodes || []).length) {
    h += '<div class="swap-picks">';
    _swapState.buyCodes.forEach(function (code) {
      var nm = _swapName(code);
      h += '<span class="swap-chip on" title="' + code + ' ' + nm + '"><span class="swap-chip-c">' + code + '</span>' +
        '<span class="swap-dim swap-chip-n">' + nm + '</span>' +
        '<button class="swap-x" title="移除" onclick="swapDelCode(\'' + code + '\')">×</button></span>';
    });
    h += '</div>';
  }

  var picks = _swapPicks();   // 兩區合併去重，依序分配資金
  if (picks.length) {
    h += '<div class="inv-table-wrap swap-tw"><table class="inv-table swap-table"><thead><tr>' +
      '<th>代號</th><th>名稱</th><th class="num">現價</th>' +
      '<th class="num" title="最近一次配息 × 配息期數 ÷ 現價（月配12、季配4、半年2、年配1）">預估殖利率</th>' +
      '<th class="num">買入張數</th><th class="num">年配息(新增)</th></tr></thead><tbody>';
    picks.forEach(function (code) {
      var px = _swapPrice(code);
      var bov = _swapState.buyLots[code];
      var yld = _swapYield(code);
      h += '<tr>' +
        '<td class="inv-code"><span class="code-link" title="看線圖" onclick="openChartPop(\'' + code + '\')">' + code + '</span></td>' +
        '<td class="inv-name">' + _swapName(code) + '</td>' +
        '<td class="num">' + (px != null ? px.toFixed(2) : '—') + '</td>' +
        '<td class="num swap-yield">' + (yld != null ? yld.toFixed(2) + '%' : '—') + '</td>' +
        '<td class="num"><input class="sbl-inp swap-inp swap-buylots" id="swap-buylots-' + code + '" type="number" min="0" step="1" value="' +
          (bov != null ? bov : '') + '" title="手動輸入買入張數；上限為剩餘可用資金買得起的張數，不會超過賣出總額" oninput="swapBuyLotsInput(\'' + code + '\',this)"></td>' +
        '<td class="num" id="swap-div-' + code + '">—</td>' +
      '</tr>';
    });
    h += '</tbody></table></div>';
  }
  h += '<div class="swap-foot">買入總額 <b id="swap-buy-total">$0</b>' +
    '<span class="swap-dim">（含 ' + (_swapBuyRate() * 100).toFixed(4) + '% 手續費）</span>' +
    '　剩餘現金 <b id="swap-cash">$0</b></div></div>';
  return h;
}

// 只更新衍生數字＋結果區（不動輸入元素，游標不跳）
function swapUpdate() {
  var c = swapCompute();
  var set = function (id, html) { var el = document.getElementById(id); if (el) el.innerHTML = html; };

  // 賣出列：年配息（基準）與該列賣出淨額
  var baseMap = {};
  c.perCode.forEach(function (r) { baseMap[r.code] = r; });
  _swapCodes().forEach(function (code) {
    var b = baseMap[code];
    set('swap-base-' + code, b && b.before ? fmtMoney(b.before) : '—');
    set('swap-sell-' + code, '—');
  });
  c.sellRows.forEach(function (r) {
    set('swap-sell-' + r.code, fmtMoney(r.net));
  });
  // 底色：有填張數的那幾列標起來。用 sells 而不是 sellRows，
  // 因為張數填了但當下算不出淨額（例如還沒拿到價）的列也該標，
  // 那一列一樣是「我要賣它」。
  _swapCodes().forEach(function (code) {
    var tr = document.getElementById('swap-row-' + code);
    if (tr) tr.classList.toggle('swap-sel-on', _swapState.sells[code] > 0);
  });
  set('swap-sell-total', fmtMoney(c.sellNet));
  set('swap-recall', c.recallShares > 0 ? '　需先召回出借中 ' + _swapLots(c.recallShares) + ' 張' : '');

  // 買入列：買入張數為手動輸入，超過剩餘可用資金自動夾回；年配息依實際買入計算
  c.buyRows.forEach(function (r) {
    var pc = baseMap[r.code];
    var binp = document.getElementById('swap-buylots-' + r.code);
    if (binp) {
      var ov = _swapState.buyLots[r.code];
      // 超過剩餘可用資金買得起的張數 → 夾回上限（買入總額不會超過賣出淨額）
      if (ov != null && ov !== '' && parseFloat(ov) > r.capLots) {
        _swapState.buyLots[r.code] = r.capLots; binp.value = _swapPlain(r.capLots); _swapSave();
      }
      binp.setAttribute('max', _swapPlain(r.capLots));
    }
    var inc = pc ? pc.after - pc.before : 0;
    set('swap-div-' + r.code, (inc ? '<span class="' + colorClass(inc) + '">' + fmtMoney(inc) + '</span>' : '—'));
  });
  set('swap-buy-total', fmtMoney(c.usedCash));
  set('swap-cash', fmtMoney(c.cashLeft));

  // 頂部摘要條（清空試算下方）：有賣出才顯示，隨賣出調整即時重算
  set('swap-sumbar', c.sellRows.length ? _swapSumPairs(c) : '');

  set('swap-result', _swapResultHtml(c));
}

// 摘要 7 項（年配息前/後、增減、殖利率、今年剩餘增減、除息還原、今年剩餘實質增減）；結果區與頂部摘要條共用，隨賣出即時重算
function _swapSumPairs(c) {
  var diff = c.annAfter - c.annBefore;
  var diffYear = c.afterYear - c.beforeYear;
  var yBefore = c.totalVal ? c.annBefore / c.totalVal * 100 : null;
  var yAfter = c.totalVal ? c.annAfter / c.totalVal * 100 : null;
  var sp = function (lb, v, color) {
    return '<span class="divest-sp"><span class="divest-sp-lb">' + lb + '</span>' +
      '<span class="divest-sp-v"' + (color ? ' style="color:' + color + '"' : '') + '>' + v + '</span></span>';
  };
  var cv = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--text3)' };
  // 標示期間：本頁為「下個月起 12 個月」的滾動年化，與股利估算頁的「當年曆年」不同基準，
  // 兩處數字不會相等（今年才建倉的標的，曆年只計得到剩餘幾次）
  var span = _swapYmLabel(c.startYm) + '–' + _swapYmLabel(c.startYm + SWAP_N - 1);
  var lb = '<span title="下個月起 12 個月的滾動年化；與股利估算頁的當年曆年總額基準不同">' +
    '年配息（前）<span class="swap-span">' + span + '</span></span>';
  var lb2 = '<span title="下個月起 12 個月的滾動年化">年配息（後）<span class="swap-span">' + span + '</span></span>';
  return sp(lb, fmtMoney(c.annBefore), 'var(--text2)') +
    sp(lb2, fmtMoney(c.annAfter), 'var(--accent2)') +
    sp('增減', _swapSigned(diff), cv[colorClass(diff)]) +
    sp('殖利率', (yBefore != null ? yBefore.toFixed(2) + '% → ' + yAfter.toFixed(2) + '%' : '—'), 'var(--text)') +
    sp('<span title="今年剩餘月份：換股後配息現金 − 換股前配息現金">今年剩餘增減</span>', _swapSigned(diffYear), cv[colorClass(diffYear)]) +
    sp('<span title="' + _swapRestoreTip(c) + '">除息還原</span>', _swapSigned(c.restoreYear || 0), cv[colorClass(c.restoreYear || 0)]) +
    sp('<span title="今年剩餘增減 ＋ 除息還原">今年剩餘實質增減</span>', _swapSigned(diffYear + (c.restoreYear || 0)), cv[colorClass(diffYear + (c.restoreYear || 0))]);
}
function _swapRestoreTip(c) {
  var head = '只還原各檔「下一次」除息（發放在今年者）：賣出未除息→賣價含息，加回；買進未除息→買價含息，扣回。';
  if (!c.restoreRows || !c.restoreRows.length) return head + '\n本次試算沒有需要還原的除息。';
  return head + '\n' + c.restoreRows.map(function (r) {
    return r.side + ' ' + r.code + '　' + r.exDate.slice(5).replace('-', '/') + ' 除息 ' + r.perShare.toFixed(3) +
      (r.est ? '（預估）' : '') + ' × ' + r.sh.toLocaleString('zh-TW') + ' 股 = ' + _swapSigned(r.v);
  }).join('\n');
}

// ── 換手品質：賣出 vs 買入的「相對面」並排比較 ──
// 為何只看相對面：賣買兩邊若同屬非投等債，存續期與信用曝險相近，利率／信用的方向變動
// 會同時打到兩邊、大致抵銷。真正決定「這一步換得划不划算」的是兩邊的差：
//   殖利率差（換過去多賺多少）、折溢價差（買貴賣便宜會直接侵蝕收益）、流動性（能否不滑價成交）。
// 信用環境（HYG/JNK/OAS）決定的是「要不要持有非投等債」，屬加減碼報告，不在此處重複判斷。
// 折溢價需 TWSE 淨值、量能需日 K，單檔約 1–2 秒 → 只抓「當前這一對」而非全部持股，
// 抓過的存在 _swapQual 供後續沿用；抓取中以 _swapQualBusy 去重，避免重繪時重覆發動。
var _swapQual = {};        // code → {prem, ratio}（已取得）
var _swapQualBusy = {};    // code → true（抓取中）
function _swapQualEnsure(codes) {
  if (typeof _rsBondNav !== 'function' || typeof _rsBondVol !== 'function') return;
  var need = codes.filter(function (c) { return c && !_swapQual[c] && !_swapQualBusy[c]; });
  if (!need.length) return;
  need.forEach(function (c) { _swapQualBusy[c] = true; });
  Promise.all(need.map(function (c) {
    return Promise.all([_rsBondNav(c), _rsBondVol(c)]).then(function (a) {
      return { code: c, nav: a[0], vol: a[1] };
    }).catch(function () { return { code: c, nav: null, vol: null }; });
  })).then(function (got) {
    got.forEach(function (g) {
      _swapQual[g.code] = {
        prem: (g.nav && g.nav.premium != null) ? g.nav.premium : null,
        ratio: (g.vol && g.vol.ratio != null) ? g.vol.ratio : null
      };
      delete _swapQualBusy[g.code];
    });
    if (document.getElementById('swap-wrap')) renderSwap();
  }).catch(function (e) {
    need.forEach(function (c) { delete _swapQualBusy[c]; });
    console.warn('[swap quality]', e);
  });
}

function _swapQualHtml(c) {
  // 只在「單賣單買」時比較：一對一才有明確的相對關係，多對多沒有可讀的兩欄對照
  if (!c.sellRows.length || !c.buyRows) return '';
  var buys = c.buyRows.filter(function (r) { return r && r.sh > 0; });
  if (c.sellRows.length !== 1 || buys.length !== 1) return '';
  var s = c.sellRows[0], b = buys[0];
  _swapQualEnsure([s.code, b.code]);          // 尚未取得就背景抓，完成後自動重繪
  var q = _swapQual || {};
  var qs = q[s.code] || {}, qb = q[b.code] || {};
  var loading = (_swapQualBusy[s.code] || _swapQualBusy[b.code]);
  var yS = _swapYield(s.code), yB = _swapYield(b.code);

  var num = function (v, dp, suf, sign) {
    if (v == null) return '<span class="swap-dim">—</span>';
    return (sign && v > 0 ? '+' : '') + v.toFixed(dp) + (suf || '');
  };
  // 差異欄：正向有利＝紅（台股慣例），不利＝綠；無資料留白
  var diff = function (a, bb, dp, suf, goodIsUp) {
    if (a == null || bb == null) return '<span class="swap-dim">—</span>';
    var d = bb - a;
    var good = goodIsUp ? d > 0 : d < 0;
    var cls = Math.abs(d) < 1e-9 ? 'flat' : (good ? 'up' : 'down');
    return '<span class="' + cls + '">' + (d > 0 ? '+' : '') + d.toFixed(dp) + (suf || '') + '</span>';
  };
  var nm = function (code) { return _swapName(code) || ''; };

  var h = '<div class="sec-title">換手品質（賣出 vs 買入）</div>' +
    '<div class="inv-table-wrap"><table class="inv-table swap-table swap-qual"><thead><tr>' +
    '<th>項目</th><th class="num">' + s.code + ' <span class="swap-dim">' + nm(s.code) + '</span>（賣）</th>' +
    '<th class="num">' + b.code + ' <span class="swap-dim">' + nm(b.code) + '</span>（買）</th>' +
    '<th class="num">差異</th></tr></thead><tbody>';

  // 分類：同類換股（换標的，配置不變）還是跨類調節（風險結構改變）
  var catS = (typeof catOf === 'function') ? catOf(s.code) : null;
  var catB = (typeof catOf === 'function') ? catOf(b.code) : null;
  if (catS && catB) {
    var same = catS === catB;
    h += '<tr><td title="依代碼尾碼＋ETF 名稱關鍵字判定">分類</td>' +
      '<td class="num">' + catS + '</td><td class="num">' + catB + '</td>' +
      '<td class="num" style="color:' + (same ? 'var(--text3)' : 'var(--accent2)') + ';font-weight:700">' +
      (same ? '同類換股' : '跨類調節') + '</td></tr>';
  }

  h += '<tr><td title="最近一次配息 × 配息期數 ÷ 現價">預估年殖利率</td>' +
    '<td class="num swap-yield">' + num(yS, 2, '%') + '</td>' +
    '<td class="num swap-yield">' + num(yB, 2, '%') + '</td>' +
    '<td class="num">' + diff(yS, yB, 2, 'pp', true) + '</td></tr>';

  h += '<tr><td title="市價相對官方淨值；正=溢價（買貴）、負=折價（買便宜）。賣溢價、買折價最有利">折溢價</td>' +
    '<td class="num">' + num(qs.prem, 2, '%', true) + '</td>' +
    '<td class="num">' + num(qb.prem, 2, '%', true) + '</td>' +
    '<td class="num">' + diff(qs.prem, qb.prem, 2, 'pp', false) + '</td></tr>';

  h += '<tr><td title="當日成交量 ÷ 近90日中位數；偏低時大額進出容易滑價">成交量／90日中位</td>' +
    '<td class="num">' + num(qs.ratio, 0, '%') + '</td>' +
    '<td class="num">' + num(qb.ratio, 0, '%') + '</td>' +
    '<td class="num"><span class="swap-dim">—</span></td></tr>';

  h += '</tbody></table></div>' +
    (loading ? '<div class="detail-note">折溢價與成交量載入中…</div>' : '') +
    '<div class="detail-note"><dl>' +
    '<dt>殖利率差</dt><dd>換股的收益來源。</dd>' +
    '<dt>折溢價差</dt><dd><code>賣出腳溢價 − 買進腳溢價</code>，是立即成本：賣得比淨值便宜、買得比淨值貴都侵蝕收益。</dd>' +
    '<dt>成交量</dt><dd>偏低時分批進出可降低滑價。</dd>' +
    '<dt>同類換股</dt><dd>只換標的、配置比重不變，比的就是上面三項。</dd>' +
    '<dt>跨類調節</dt><dd>改變風險結構（股轉債、市值轉高息），殖利率高低不足以判斷好壞，' +
    '要搭配「加減碼報告」的持股配置結構看。</dd>' +
    '<dt>範圍</dt><dd>只比較兩檔的相對條件。整體該不該持有屬系統性判斷，見「加減碼報告」。</dd>' +
    '</dl></div>';
  return h;
}

function _swapResultHtml(c) {
  if (!c.sellRows.length) {
    return '<div class="tx-box"><div class="modal-loading">在「賣出」區輸入張數後即可看到試算結果。</div></div>';
  }
  var h = '<div class="tx-box"><div class="tx-box-head"><span class="sub-title">試算結果</span>' +
    '<span class="detail-note nb-keep">' + _swapYmLabel(c.startYm) + ' ～ ' + _swapYmLabel(c.startYm + SWAP_N - 1) + '（未來 12 個月）</span></div>' +
    '<div class="swap-sum">' + _swapSumPairs(c) + '</div>';

  h += _swapQualHtml(c);
  // 換手品質比的是交易面（殖利率差、折溢價、成交量），這一塊補持有面
  // （報酬、回撤、波動、配息來源），資料讀衛星評比的匯出檔。
  if (typeof _swsHtml === 'function') h += _swsHtml(c);
  // 換手品質比的是比率，歷程表補「這一刻實際換得到幾股」，兩者相鄰才讀得起來
  if (typeof _swlHtml === 'function') h += _swlHtml(c);

  // 月度對照
  var maxV = 1;
  for (var i = 0; i < SWAP_N; i++) maxV = Math.max(maxV, c.before[i], c.after[i]);
  h += '<div class="sec-title">每月股利對照</div><div class="swap-months">';
  for (var m = 0; m < SWAP_N; m++) {
    var b = c.before[m], a = c.after[m], d = a - b;
    h += '<div class="swap-mrow">' +
      '<span class="swap-mlabel">' + _swapYmLabel(c.startYm + m) + '</span>' +
      '<span class="swap-mval">' + (b ? fmtMoney(b) : '—') + '</span>' +
      '<span class="swap-marrow">→</span>' +
      '<span class="swap-mval swap-mafter">' + (a ? fmtMoney(a) : '—') + '</span>' +
      '<span class="swap-mdiff ' + colorClass(d) + '">' + (d ? _swapSigned(d) : '—') + '</span>' +
      '<span class="swap-track"><span class="swap-bar-b" style="width:' + Math.round(b / maxV * 100) + '%"></span>' +
        '<span class="swap-bar-a" style="width:' + Math.round(a / maxV * 100) + '%"></span></span>' +
    '</div>';
  }
  // ── 合計列：預估年收股利 ──
  //
  // 就是上面 12 格的總和，也就是頁首摘要那兩格的年配息（前）／（後），同一個數字。
  // 放在這裡是因為看完逐月分布之後，下一個問題就是「一整年總共多少」，
  // 不該為了這個數字再捲回頁首去對。
  var sB = 0, sA = 0;
  for (var k = 0; k < SWAP_N; k++) { sB += c.before[k]; sA += c.after[k]; }
  var sD = sA - sB;
  h += '<div class="swap-mrow swap-mfoot">' +
    '<span class="swap-mlabel" title="上面 12 個月加起來，與頁首摘要的年配息（前）／（後）是同一個數字">預估年收股利</span>' +
    '<span class="swap-mval">' + (sB ? fmtMoney(sB) : '—') + '</span>' +
    '<span class="swap-marrow">→</span>' +
    '<span class="swap-mval swap-mafter">' + (sA ? fmtMoney(sA) : '—') + '</span>' +
    '<span class="swap-mdiff ' + colorClass(sD) + '">' + (sD ? _swapSigned(sD) : '—') + '</span>' +
    '<span class="swap-mnote">' + _swapYmLabel(c.startYm) + '–' + _swapYmLabel(c.startYm + SWAP_N - 1) +
      '　下個月起 12 個月，不是當年曆年</span>' +
  '</div>';
  h += '</div>';

  // 逐檔明細（僅列股數有變動者）
  var chg = c.perCode.filter(function (r) { return r.oldSh !== r.newSh; });
  if (chg.length) {
    h += '<div class="divest-divider"></div><div class="sec-title">逐檔明細</div>' +
      '<div class="inv-table-wrap swap-tw"><table class="inv-table swap-table"><thead><tr>' +
      '<th>代號</th><th>名稱</th><th class="num">股數（前）</th><th class="num">股數（後）</th>' +
      '<th class="num">年配息（前）</th><th class="num">年配息（後）</th><th class="num">增減</th></tr></thead><tbody>';
    chg.forEach(function (r) {
      var d = r.after - r.before;
      h += '<tr>' +
        '<td class="inv-code"><span class="code-link" onclick="openChartPop(\'' + r.code + '\')">' + r.code + '</span></td>' +
        '<td class="inv-name">' + _swapName(r.code) + (r.nodata ? ' <span class="swap-warn">無配息資料</span>' : '') + '</td>' +
        '<td class="num">' + r.oldSh.toLocaleString('zh-TW') + '</td>' +
        '<td class="num swap-mafter">' + r.newSh.toLocaleString('zh-TW') + '</td>' +
        '<td class="num">' + fmtMoney(r.before) + '</td>' +
        '<td class="num">' + fmtMoney(r.after) + '</td>' +
        '<td class="num ' + colorClass(d) + '">' + (d ? _swapSigned(d) : '—') + '</td>' +
      '</tr>';
    });
    // ── 合計列 ──
    //
    // 三欄的性質不一樣，不能一起讀：
    //   增減合計 ＝ 上面摘要那一格的「增減」，兩個數字必定相同。股數沒變的持股
    //     前後配息一模一樣，差額是 0，所以只列出有變動的也不會漏。
    //   年配息合計 ≠ 摘要那兩格。這張表只列股數有變動的，沒變動的那些照樣在配息，
    //     只是沒出現在這裡。差的就是那些。
    // 股數不給合計：不同標的的股數加起來不對應任何東西。
    var tB = 0, tA = 0;
    chg.forEach(function (r) { tB += r.before; tA += r.after; });
    var tD = tA - tB;
    h += '</tbody><tfoot><tr class="swap-tfoot">'
      + '<td class="inv-code">合計</td>'
      + '<td class="inv-name swap-tnote">以上 ' + chg.length + ' 檔，不含股數沒變動的持股</td>'
      + '<td class="num"><span class="swap-dim">—</span></td>'
      + '<td class="num"><span class="swap-dim">—</span></td>'
      + '<td class="num" title="只加總上面這幾檔。沒變動的持股照樣在配息，'
        + '所以這個數字會小於摘要的年配息（前）。">' + fmtMoney(tB) + '</td>'
      + '<td class="num swap-mafter" title="只加總上面這幾檔，同上。">' + fmtMoney(tA) + '</td>'
      + '<td class="num ' + colorClass(tD) + '" title="這一格等於上面摘要的「增減」：'
        + '股數沒變動的持股前後配息一樣，差額是 0，不影響總計。">'
        + (tD ? _swapSigned(tD) : '—') + '</td>'
      + '</tr></tfoot></table></div>';
  }

  h += '<div class="detail-note nb"><dl>' +
    '<dt>期間</dt><dd>下個月起 12 個月。配息推估沿用股利估算頁規則：已公告用實際金額，未公告以「去年同月＋12」投影、金額取最近一次。</dd>' +
    '<dt>已除息未發放</dt><dd>仍歸原持有人，該期一律以<b>換股前股數</b>計：賣出仍領得到、新買進領不到。</dd>' +
    '<dt>費用</dt><dd>手續費買賣各 ' + (_swapBuyRate() * 100).toFixed(4) +
    '%（牌告 0.1425% 打 2.8 折），已用 12 筆實際成交紀錄核對，每一筆都吻合到個位數。' +
    '證交稅只在賣出側，依商品別：被動債券 ETF 停徵至 2026-12-31 為 0%，' +
    '主動債券 ETF 與股票型 0.1%，到期前後自動改用當日適用的稅率。' +
    '實際扣款是先無條件捨去到整數元，這裡用費率直接乘，算出來會比實際略高，差額在個位數。</dd>' +
    '<dt>現價</dt><dd>進頁快照，按「刷新現價」更新，不隨盤中跳動。殖利率分母為換股前總持股現值。</dd>' +
    '<dt>未計入</dt><dd>賣出的已實現損益與稅務、除息前後價差、流動性與召回限制。' +
    '純試算，不下單、不改動持股資料，非投資建議。</dd>' +
    '</dl></div></div>';
  return h;
}
