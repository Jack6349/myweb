// 股利總管 Web — 持股評比（關注股票的第七個子頁籤）
//
// 這一頁跟「ETF 評比」不是同一個問題，所以不排名。
//
// ETF 評比的每一列問的都是「現在買進划不划算」，同一個問題才排得出名次。
// 這一頁的每一列問的不一樣：核心持股問配息引擎有沒有變、現金替代問換出去再換回來
// 要付多少、汰弱互換問組內誰該被換掉。把它們排進同一個分數，低波動的現金替代
// 會排在核心持股前面，而那一檔根本不打算長抱。
//
// 所以這一頁是「分角色、每個角色自己一組欄位」。角色由使用者自己指定，
// 系統不猜：那是「你現在對這一檔的主要問題」，只有他知道。
//
// ── 角色與比較範圍是兩件事 ──
// 角色決定顯示哪些欄位，市場組決定超額報酬跟誰比。
// 00981A 與 00999A 的角色是檢討中，但它們是台股主動，真正的替換對象是
// 00404A 到 00407A 那幾檔。角色互斥，比較範圍不互斥，否則永遠比不出
// 「00999A 該不該換成 00405A」，而那正是要問的。

var HD_EXCLUDE = { '2380': 1 };     // 不列入評比的持股（個股，不是 ETF）
var HD_LS = 'hd_role_v1';
// 這個順序同時是頁面的顯示順序與每列下拉選單的順序：要先看的排前面。
// 檢討中最先（問題最急），核心最後（沒事的時候什麼都不用做）。
var HD_ROLES = [
  { k: 'check', label: '檢討中',   q: '當初買它的理由還在不在' },
  { k: 'add',   label: '加碼候選', q: '現在加碼划不划算、要不要等下次配息' },
  { k: 'cash',  label: '現金替代', q: '換出去再換回來要付多少' },
  { k: 'swap',  label: '汰弱互換', q: '組內誰該被換掉' },
  { k: 'core',  label: '核心',     q: '配息條件有沒有悄悄變壞' }
];
// 2026-12-19：原本這裡寫死了使用者的實際設定，而整個 repo 與 GitHub Pages 都是公開的，
// 等於把個人資料掛在網路上。設定已移到 Firestore stock_prefs/{uid}，這裡不再保留任何一筆。
// 兩邊都沒有資料時就是「從未設定過」，照預設規則處理，不塞任何代號。
// 儲存：Firestore stock_prefs/{uid} 的 hdRole 欄位（merge 寫入，不動同文件其他偏好）；
// 未登入或寫入失敗時退回 localStorage，登入後下次載入自動搬上雲端。
// 寫法與 cost-override.js 相同，不另創一套。
//
// 2026-12-19 之前這份只存在瀏覽器本機，沒有雲端。後果是清除瀏覽器資料或換一台電腦，
// 整份角色會整個消失，而當時用來重建的那份寫死的預設值已經過期，會把兩檔算成核心。
// 另一個改變：預設值不再於載入時寫進儲存區。以前會寫，等於把程式塞的值
// 變成使用者的「真實設定」，之後再也分不出哪些是他設的、哪些是程式塞的。
var _hdRole = null, _hdRoleLoaded = false, _hdRoleStore = 'local', _hdRoleErr = '';

function _hdRoleLocal() { try { return JSON.parse(localStorage.getItem(HD_LS) || 'null'); } catch (e) { return null; } }
function _hdRoleRef() { return window.FB.doc(window.FB.db, 'stock_prefs', window.OWNER_UID); }
function _hdRoleCloud() { return !!(window.FB && window.OWNER_UID); }

async function hdRoleLoad(force) {
  if (_hdRoleLoaded && !force) return _hdRole;
  var local = _hdRoleLocal();
  _hdRole = local || null; _hdRoleStore = 'local';
  if (_hdRoleCloud()) {
    try {
      var snap = await Promise.race([
        window.FB.getDoc(_hdRoleRef()),
        new Promise(function (_, rej) { setTimeout(function () { rej(new Error('Firestore 逾時')); }, 8000); })
      ]);
      var remote = (snap.exists() && snap.data().hdRole) || null;
      if (remote) {
        _hdRole = remote; _hdRoleStore = 'firestore'; _hdRoleErr = '';
        if (local) { try { localStorage.removeItem(HD_LS); } catch (e) {} }
      } else if (local) {
        // 本機有、雲端沒有：把本機這份搬上雲端。這是使用者實際改過的版本，
        // 不是預設值，因為預設值從此不寫進儲存區。
        await window.FB.setDoc(_hdRoleRef(), { hdRole: local, hdRoleUpdatedAt: new Date().toISOString() }, { merge: true });
        _hdRoleStore = 'firestore'; _hdRoleErr = '';
        try { localStorage.removeItem(HD_LS); } catch (e) {}
      }
    } catch (e) { _hdRoleErr = (e && (e.code || e.message)) || String(e); }
  } else { _hdRoleErr = '未登入 Google'; }
  _hdRoleLoaded = true;
  return _hdRole;
}
window.addEventListener('owner-ready', function () { _hdRoleLoaded = false; });

// 同步查詢用：尚未載入時先用本機值；兩者都沒有就是空的，交給 hdRole() 的預設規則。
function _hdRoleMap() { return _hdRole || _hdRoleLocal() || {}; }

async function _hdSaveRole() {
  if (_hdRoleCloud()) {
    try {
      await window.FB.setDoc(_hdRoleRef(), { hdRole: _hdRole, hdRoleUpdatedAt: new Date().toISOString() }, { merge: true });
      _hdRoleStore = 'firestore'; _hdRoleErr = '';
      try { localStorage.removeItem(HD_LS); } catch (e) {}
      return;
    } catch (e) { _hdRoleErr = (e && (e.code || e.message)) || String(e); }
  } else { _hdRoleErr = '未登入 Google'; }
  try { localStorage.setItem(HD_LS, JSON.stringify(_hdRole)); } catch (e) {}
  _hdRoleStore = 'local';
}
// 沒指定過的：債券歸現金替代、主動式歸汰弱互換、其餘歸核心。
// 這只是起點，不是判斷，使用者改了就以他的為準。
function hdRole(code) {
  var m = _hdRoleMap(), r = m[String(code)];
  if (r) return r;
  if (/^00\d+[BD]$/.test(String(code))) return 'cash';
  if (/^00\d+A$/.test(String(code))) return 'swap';
  return 'core';
}
// 使用者真的改了才寫入。先把目前這份具體化成 _hdRole，否則改到的可能是共用的空物件。
function hdSetRole(code, r) {
  if (!_hdRole) _hdRole = JSON.parse(JSON.stringify(_hdRoleMap()));
  _hdRole[String(code)] = r;
  _hdSaveRole();
  renderHoldings();
}

// ── 市場組 ──
// 海外與台股分開，不是看名稱是看迴歸：第二因子是費半或納斯達克，而且 beta 夠大。
// 門檻 0.1 取自 2026-12-11 的實測斷層：00402A 對費半 0.19、00988A 0.42，
// 而同樣被收進第二因子的 00923 只有 0.04，中間沒有別的值。
var HD_OVS_B2 = 0.1;
function hdGroup(code) {
  if (/^00\d+[BD]$/.test(String(code))) return 'bond';
  var f = (typeof fcGet === 'function') ? fcGet(code) : null;
  if (f && f.add && /SOX|IXIC/.test(f.add) && Math.abs(f.beta2) >= HD_OVS_B2) return 'ovs';
  return /^00\d+A$/.test(String(code)) ? 'twa' : 'twp';
}
var HD_GNAME = { bond: '債券', ovs: '海外主動', twa: '台股主動', twp: '台股被動' };

// ── 持股清單 ──
// 從券商庫存來（出借中的也算，股數本來就含在裡面），不是另一份手動清單：
// 手動清單一定會跟實際部位脫節，而這一頁問的全部是「我手上這些」。
function hdHoldings() {
  var m = (typeof _sharesMap !== 'undefined' && _sharesMap) || {}, out = [];
  for (var c in m) {
    if (!(m[c] > 0)) continue;
    if (HD_EXCLUDE[String(c)]) continue;
    out.push(String(c));
  }
  return out.sort();
}

// ── 配息月份 ──
// 核心那一組要的不只是「配多少」，還有「配在哪幾個月」。
// 使用者買 00934 的理由是補月配收入，賣掉它損失的是特定月份的現金流，
// 那個洞不是用殖利率補得回來的。整年的缺口不在這裡算，股利估算的月份總覽已經有了。
// 這一欄問的是「實際除息過哪幾個月」，不含推估，所以取合併表的實際月那一欄。
// 400 天：要蓋滿一輪年配，又不能把去年同月重複算成兩個月份。
function hdPayMonths(code) {
  return (typeof drMonthsActual === 'function') ? drMonthsActual(String(code), 400) : null;
}
// 下一次已公告的每股金額，與上一次比的變化
function hdNextChange(code) {
  var nx = (typeof dmNextRaw === 'function') ? dmNextRaw(code) : null;
  if (!nx || !nx.ex) return null;
  var list = (typeof _dmMap !== 'undefined' && _dmMap && _dmMap[String(code)]) || [];
  var prev = null;
  list.forEach(function (r) { if (r.ex && r.ex < nx.ex && r.amt > 0 && (!prev || r.ex > prev.ex)) prev = r; });
  return { ex: nx.ex, amt: nx.amt, prev: prev ? prev.amt : null,
           chg: (nx.amt > 0 && prev && prev.amt > 0) ? (nx.amt / prev.amt - 1) : null };
}
// ══════════ 畫面 ══════════
var _hdBusy = false, _hdPx = {}, _hdStep = '';

// ── 成分股重疊度 ──
// 兩檔共同持有的股票，各取權重較小的那一邊相加。完全一樣 100%，沒有共同持股 0%。
// 清單沿用持股庫存那一頁的每日快取（同一個 key），不另外增加抓取次數。
var _hdOv = {};            // code → { w:{sym:weight}, cov, n, src }
var _hdOvDone = false;
function _hdOvSym(c) { return String(c || '').trim().toUpperCase().split(/\s+/)[0]; }
function _hdOvNorm(d) {
  var hs = (d && d.holdings) || [];
  if (!hs.length) return null;
  var w = {}, cov = 0, n = 0;
  hs.forEach(function (h) {
    var k = _hdOvSym(h.code);
    if (!k) return;
    var v = +h.weight || 0;
    if (w[k] == null) n++;
    w[k] = (w[k] || 0) + v;
    cov += v;
  });
  return { w: w, cov: cov, n: n, src: (d && d.source) || '', deriv: (d && d.deriv) || null };
}
async function hdOvLoad(codes) {
  var day = (typeof _constDay === 'function') ? _constDay() : new Date().toISOString().slice(0, 10);
  var lsKey = 'const_list_v2', cache = null;
  try { cache = JSON.parse(localStorage.getItem(lsKey) || 'null'); } catch (e) {}
  if (!cache || cache.day !== day) cache = { day: day, map: {} };
  for (var i = 0; i < codes.length; i++) {
    var c = String(codes[i]);
    if (typeof isEtfCode === 'function' && !isEtfCode(c)) continue;
    var d = cache.map[c];
    // 有官網來源的優先走官網：手動清單是抓失敗時的備援，日期可能已經很舊
    var dvSrc = (typeof UNI_FUNDS !== 'undefined' && UNI_FUNDS[c])
      || (typeof AB_FUNDS !== 'undefined' && AB_FUNDS[c])
      || (typeof FUBON_FUNDS !== 'undefined' && FUBON_FUNDS[c])
      || (typeof KGI_FUNDS !== 'undefined' && KGI_FUNDS[c]);
    var hasDv = dvSrc ? !!(d && d.deriv) : true;
    if (typeof issuerFresh === 'function' && (!issuerFresh(c, d && d.source) || !hasDv)
        && ((typeof ALLIANZ_FUNDS !== 'undefined' && ALLIANZ_FUNDS[c])
            || (typeof UNI_FUNDS !== 'undefined' && UNI_FUNDS[c])
            || (typeof AB_FUNDS !== 'undefined' && AB_FUNDS[c])
            || (typeof FUBON_FUNDS !== 'undefined' && FUBON_FUNDS[c])
            || (typeof KGI_FUNDS !== 'undefined' && KGI_FUNDS[c]))) {
      try {
        var aj = await issuerHoldings(c);
        if (aj) { d = aj; cache.map[c] = aj; }
      } catch (e) { hush('holdings', e); }
    }
    if (typeof HOLDINGS_OVERRIDES !== 'undefined' && HOLDINGS_OVERRIDES[c]
        && !(d && (d.holdings || []).length)) d = HOLDINGS_OVERRIDES[c];
    if (!d || !(d.holdings || []).length) {
      try { d = await fetchEtfConstituents(c); } catch (e) { d = null; }
      if ((!d || !(d.holdings || []).length) && typeof HOLDINGS_OVERRIDES !== 'undefined') {
        d = HOLDINGS_OVERRIDES[c] || d;
      }
      if (d && (d.holdings || []).length) cache.map[c] = d;
    }
    _hdOv[c] = _hdOvNorm(d);
  }
  try { localStorage.setItem(lsKey, JSON.stringify(cache)); } catch (e) {}
  _hdOvDone = true;
}
// 兩檔的重疊：{ ov:權重重疊%, n:共同檔數 }
function hdOvPair(a, b) {
  var A = _hdOv[a], B = _hdOv[b];
  if (!A || !B) return null;
  var s = 0, n = 0;
  for (var k in A.w) {
    if (B.w[k] != null) { s += Math.min(A.w[k], B.w[k]); n++; }
  }
  return { ov: s, n: n };
}
// 這一檔對其他持股的重疊，由高到低
function hdOvList(code) {
  if (!_hdOv[code]) return null;
  var out = [];
  hdHoldings().forEach(function (c) {
    if (c === code || !_hdOv[c]) return;
    var r = hdOvPair(code, c);
    if (r) out.push({ code: c, ov: r.ov, n: r.n });
  });
  out.sort(function (x, y) { return y.ov - x.ov; });
  return out;
}

// ── 衍生品（期貨名目本金、選擇權）──
// 不是持股，所以不進成分股清單，但它決定這一檔真正的曝險，要單獨一欄。
// 空白與「查不到」是兩件事：查不到代表那個來源根本不揭露，不是沒有部位。
function hdDeriv(code) {
  var o = _hdOv[code];
  return (o && o.deriv) ? o.deriv : null;
}
function hdDerivCell(code) {
  if (!_hdOvDone) return '<span class="flat" title="清單還在載入">—</span>';
  var d = hdDeriv(code);
  if (!d) {
    return '<span class="na-gap" title="這一檔的清單來源只給持股，不揭露期貨與選擇權。'
      + '空白不代表它沒有部位，代表查不到。實測 00406A 就有台股期貨 24.3% 與賣出買權 −17.7%，'
      + '但程式抓不到，只能從網頁上看。">查不到</span>';
  }
  if (d.fut == null && d.opt == null && d.margin != null) {
    return '<span class="na-gap" title="官網有列保證金（押在期貨商的錢，占淨資產 '
      + d.margin.toFixed(2) + '%），所以這一檔確實有期貨帳戶，'
      + '但官網不列期貨契約與名目本金，所以部位多大、是多還是空都不知道。'
      + '保證金是押品不是部位，而且常常超額擺放，用它回推名目本金會得到自己編的數字，所以不換算。'
      + '">有帳戶<br>未揭露</span>';
  }
  var p = [];
  if (d.fut != null && Math.abs(d.fut) >= 0.005) p.push('期 ' + (d.fut >= 0 ? '+' : '') + d.fut.toFixed(1) + '%');
  if (d.opt != null && Math.abs(d.opt) >= 0.005) p.push('選 ' + (d.opt >= 0 ? '+' : '') + d.opt.toFixed(1) + '%');
  if (!p.length) {
    return d.opt == null
      ? '<span class="flat" title="來源有揭露期貨，數字是 0。選擇權這個來源沒有欄位，那一段仍然是查不到">無期貨</span>'
      : '<span class="flat" title="期貨與選擇權來源都有揭露，數字都是 0：這一檔目前沒有衍生品部位">無</span>';
  }
  var t = '期貨是名目本金占淨資產的比例，不是帳上市值'
    + (d.opt == null ? '。這個來源沒有選擇權欄位，所以選擇權的部分仍然是查不到' : '');
  return '<span title="' + t + '">' + p.join('<br>') + '</span>';
}

// ── 組內橫條：同一欄、同一組之內的相對位置，長＝數值大，不代表好 ──
var _hdRg = null;
function _hdBar(v, rg) {
  if (v == null || !rg || !(rg.hi > rg.lo)) return '';
  var p = Math.max(0, Math.min(1, (v - rg.lo) / (rg.hi - rg.lo)));
  return '<i class="hd-bar"><i style="width:' + Math.round(p * 100) + '%"></i></i>';
}
function _hdRanges(codes) {
  if (codes.length < 3) return null;
  var keys = ['r2', 'beta', 'alpha', 'tv', 'sd'], acc = {};
  keys.forEach(function (k) { acc[k] = []; });
  codes.forEach(function (c) {
    var f = (typeof fcGet === 'function') ? fcGet(c) : null;
    if (f && !f.weak) { if (f.r2 != null) acc.r2.push(f.r2); if (f.beta != null) acc.beta.push(f.beta); if (f.alpha != null) acc.alpha.push(f.alpha); }
    var t = (typeof tvStat === 'function') ? tvStat(c) : null;
    if (t && t.n) acc.tv.push(t.med);
    var g = (typeof fcCostGap === 'function') ? fcCostGap(c, _hdPxOf(c), (typeof _ovCost === 'function' ? _ovCost(c) : null)) : null;
    if (g && g.sd != null) acc.sd.push(g.sd);
  });
  var rg = {};
  keys.forEach(function (k) {
    if (acc[k].length < 3) { rg[k] = null; return; }
    rg[k] = { lo: Math.min.apply(null, acc[k]), hi: Math.max.apply(null, acc[k]) };
  });
  return rg;
}

function _hdPct(v, dp) { return v == null ? '<span class="flat">—</span>' : (v >= 0 ? '+' : '') + (v * 100).toFixed(dp == null ? 2 : dp) + '%'; }
// 超額報酬不套漲跌色：它不是當天的漲跌，紅綠在這幾頁是漲跌，借過來會讀錯。
function _hdNum(v, dp) { return v == null ? '<span class="flat">—</span>' : v.toFixed(dp == null ? 2 : dp); }
function _hdCode(code) {
  var nm = (typeof _esNameOf === 'function') ? _esNameOf(code) : '';
  return '<td class="inv-code"><span class="hd-caret">' + (_hdOpen === code ? '▾' : '▸') + '</span>'
    + (typeof _wtHeldTag === 'function' ? _wtHeldTag(code) : '')
    + '<span class="code-link" title="' + (nm ? nm.replace(/"/g, '&quot;') + '（點代號看線圖）' : '看線圖')
    + '" onclick="openChartPop(\'' + code + '\')">' + code + '</span>'
    + '<button class="btn-detail btn-1w wt-cst" title="成份股" onclick="openConstituents(\'' + code + '\')">成</button></td>';
}
function _hdRoleSel(code) {
  var cur = hdRole(code);
  var h = '<select class="hd-role" onchange="hdSetRole(\'' + code + '\',this.value)" title="改這一檔的角色。角色決定這一列顯示哪些欄位">';
  HD_ROLES.forEach(function (r) { h += '<option value="' + r.k + '"' + (r.k === cur ? ' selected' : '') + '>' + r.label + '</option>'; });
  return h + '</select>';
}
// 現價優先用券商快照（盤中會動），拿不到才退回最近一筆收盤
function _hdPxOf(code) {
  if (_hdPx[code] > 0) return _hdPx[code];
  return (typeof fcLastClose === 'function') ? fcLastClose(code) : null;
}
// 共用三欄：現價、資本報酬（現價對成本）、成本年配
function _hdCommon(code) {
  var px = _hdPxOf(code);
  var cost = (typeof _ovCost === 'function') ? _ovCost(code) : null;
  var gap = (px > 0 && cost > 0) ? (px / cost - 1) : null;
  var yEst = (typeof esMetricsFor === 'function' && esMetricsFor(code)) ? esMetricsFor(code).yEst : null;
  var yc = (yEst > 0 && px > 0 && cost > 0) ? yEst * px / cost : null;
  return '<td class="num">' + (px > 0 ? px.toFixed(2) : '<span class="flat">—</span>') + '</td>'
    + '<td class="num"' + (cost > 0 ? ' title="成本均價 ' + cost.toFixed(2) + '（已還原領過的配息）"' : '') + '>'
    + (gap == null ? '<span class="flat">—</span>' : '<span class="' + colorClass(gap * 100) + '">' + _hdPct(gap) + '</span>') + '</td>'
    + '<td class="num">' + (yc == null ? '<span class="flat">—</span>' : yc.toFixed(2) + '%') + '</td>';
}
var HD_COMMON_TH = '<th class="num">現價</th>'
  + '<th class="num" title="現價 ÷ 成本均價 − 1。成本已還原領過的配息，與持股庫存同一個數字">資本報酬</th>'
  + '<th class="num" title="每股年配 ÷ 成本均價：手上這些一年實際領多少">成本年配</th>';

// ── 各角色的表 ──
// 每一組只放回答得了那一組問題的欄位。刻意不放的寫在各組的說明裡。
function _hdTable(role, codes) {
  if (!codes.length) return '';
  var r = HD_ROLES.filter(function (x) { return x.k === role; })[0];
  var th = '<th>代號</th><th>角色</th>' + HD_COMMON_TH + _hdHead(role);
  var ncol = (th.match(/<th/g) || []).length;
  var h = '<div class="sec-title hd-sec">' + r.label + '　<span class="wt-dim">' + r.q + '</span></div>';
  h += '<div class="inv-table-wrap wt-wrap"><table class="inv-table wt-table hd-t"><thead><tr>'
    + th + '</tr></thead><tbody>';
  _hdRg = _hdRanges(codes);
  codes.forEach(function (c) {
    h += '<tr class="hd-row' + (_hdOpen === c ? ' hd-open' : '') + '" onclick="hdToggle(event,\'' + c + '\')">'
      + _hdCode(c) + '<td>' + _hdRoleSel(c) + '</td>' + _hdCommon(c) + _hdCells(role, c) + '</tr>';
    if (_hdOpen === c) h += '<tr class="hd-exp"><td colspan="' + ncol + '">' + _hdExpand(role, c) + '</td></tr>';
  });
  _hdRg = null;
  return h + '</tbody></table></div>' + _hdNote(role);
}
// 沿用 ETF 評比的欄位：同一份當日資料、同一套算法，不在這裡再算一次
function _hdEsCols(role) {
  if (role === 'core')  return ['trend', 'y12', 'fill', 'fillDays'];
  if (role === 'add')   return ['yEst', 'fill'];
  if (role === 'check') return ['trend', 'y12', 'fill'];
  if (role === 'swap')  return ['yEst'];
  return [];
}
function _hdHead(role) {
  var es = (typeof esWatchHeads === 'function') ? esWatchHeads(_hdEsCols(role), '', 'hdNoSort', true) : '';
  if (role === 'core') {
    return es + '<th class="num" title="近一年實際除息落在哪幾個月。賣掉它損失的是這幾個月的現金流，不是只有殖利率">配息月份</th>';
  }
  if (role === 'add') {
    return es
      + '<th class="num" title="現價距成本幾個日波動。同樣的 −3%，日波動 2.5% 是一天多的事、0.5% 是六天的事，難易度差五倍">距成本</th>'
      + '<th class="num" title="已公告的下一次除息日">下次除息</th>'
      + '<th class="num" title="下一次已公告每股 ÷ 上一次 − 1。加碼前最該看的一欄">金額變化</th>';
  }
  if (role === 'cash') {
    return '<th class="num" title="期貨的名目本金與選擇權占淨資產的比例。它不在成分股清單裡，但決定這一檔真正的曝險">衍生品</th>'
      + '<th class="num" title="日內變動的中位數，單位是元。一天只動一到三檔的標的，百分比小到看不出差別">日內變動</th>'
      + '<th class="num" title="掛在前收平盤，當天日內最低有沒有碰到（買得到）">平盤買到</th>'
      + '<th class="num" title="掛在前收平盤，當天日內最高有沒有碰到（賣得掉）">平盤賣出</th>'
      + '<th class="num" title="對台幣匯率的週報酬敏感度。持有美元資產，匯率會直接進到你的來回價差裡">匯率 beta</th>';
  }
  // swap / check
  return es
    + (role === 'check' ? '<th class="num" title="現在的成本年配減掉買進當時的年配率。分母都鎖在你的買價，所以只反映配息金額的變化，價格漲跌不進來">與買進時<br>落差</th>' : '')
    + '<th class="num" title="期貨的名目本金與選擇權占淨資產的比例。它不在成分股清單裡，但決定這一檔真正的曝險">衍生品</th>'
    + '<th title="解釋力最高的那一個指數，由迴歸挑，不憑名稱猜">基準</th>'
    + '<th class="num" title="判定係數：這一檔的週漲跌有多少比例是基準解釋得掉的">跟基準<br>同步</th>'
    + '<th class="num" title="對基準的敏感度（beta）。基準漲 1%，它預期漲幾 %">基準漲1%<br>它漲</th>'
    + '<th class="num" title="年化超額報酬：扣掉 beta 乘基準之後剩下的部分，才是經理人的決策">扣掉基準後<br>年化</th>'
    + '<th class="num" title="迴歸用到的週數。低於 30 標薄，那時的 beta 與超額都不穩">期數</th>'
    + '<th class="num" title="賣出週轉率的逐月中位數：經理人一個月主動換掉幾成部位">一個月<br>換掉幾成</th>'
    + '<th class="num" title="現價距成本幾個日波動">離成本<br>幾天波動</th>';
}
// ── 與買進時的落差（只有檢討中這一組用）──
// 問的是「當初衝著那個殖利率買的，現在同一筆錢實際領到多少」。
// 每一批各自比：用那一批買進日當天或之前最後一次已除息的每股金額，年化後除以那一批的
// 實際買價，再依股數加權。分母鎖在買價不動，所以這一欄只會因為配息金額變動而動，
// 價格漲跌進不來。
// 不用「近 12 月」當基準：檢討中這兩檔都是當年才上市，買的時候湊不滿十二個月，
// 算出來會低估到沒有意義。
function hdBuyYld(code) {
  var recs = ((typeof _esMix !== 'undefined' && _esMix && _esMix[String(code)]) || [])
    .filter(function (r) { return r.amt > 0; })
    .slice().sort(function (a, b) { return a.ex < b.ex ? -1 : 1; });
  var f = (typeof _esFreq !== 'undefined' && _esFreq) ? _esFreq[String(code)] : null;
  var per = (f && f.s && 12 % f.s === 0) ? 12 / f.s : null;
  var lots = (typeof _lotsMap !== 'undefined' && _lotsMap[String(code)]) || [];
  if (!per || !recs.length || !lots.length) return null;
  var shOk = 0, shAll = 0, sumY = 0, sumPx = 0, first = null, last = null;
  lots.forEach(function (l) {
    var sh = l.shares || 0;
    shAll += sh;
    // 券商記的成本已扣掉該批領過的配息，加回才是當初付出的錢（由認購價還原的那種沒被扣過）
    var oc = (l.cost || 0) + (l.sub ? (l.div || 0) : 0);
    var buyPx = sh ? oc / sh : null;
    var prior = null;
    recs.forEach(function (r) { if (r.ex <= l.date) prior = r; });
    if (!prior || !buyPx) return;   // 買在第一次配息之前，沒有基準，整批排除
    shOk += sh;
    sumY += prior.amt * per / buyPx * 100 * sh;
    sumPx += buyPx * sh;
    if (!first || l.date < first) first = l.date;
    if (!last || l.date > last) last = l.date;
  });
  if (!shOk) return { buy: null, now: null, gap: null, shOk: 0, shAll: shAll };
  var buy = sumY / shOk, wPx = sumPx / shOk;
  // 現在：跟旁邊「成本年配」同一個來源（最近一期，含已公告還沒除息的），
  // 但分母換成這幾批自己的買價，兩邊才比得起來
  var m = (typeof esMetricsFor === 'function') ? esMetricsFor(code) : null;
  var now = (m && m.yEst > 0 && m.px > 0) ? m.yEst * m.px / wPx : null;
  return { buy: buy, now: now, gap: (now == null ? null : now - buy),
           rel: (now == null || !buy) ? null : (now - buy) / buy * 100,
           shOk: shOk, shAll: shAll, wPx: wPx, from: first, to: last };
}
function _hdBuyCell(code) {
  var b = hdBuyYld(code);
  if (!b) return '<td class="num"><span class="flat">—</span></td>';
  if (b.gap == null) {
    var why = b.shOk ? '這一檔還沒有可用的最近一期金額'
      : '手上每一批都買在它第一次配息之前，沒有「買進時」可比';
    return '<td class="num" title="' + why + '"><span class="flat">—</span></td>';
  }
  var cls = b.gap < -0.005 ? 'hd-bg-dn' : (b.gap > 0.005 ? 'hd-bg-up' : 'hd-bg-fl');
  var mark = b.gap < -0.005 ? '⚠ ' : (b.gap > 0.005 ? '+' : '');
  var cov = (b.shOk < b.shAll)
    ? '｜涵蓋 ' + (b.shOk / 1000) + '／' + (b.shAll / 1000) + ' 張' : '';
  var tip = '買進時 ' + b.buy.toFixed(2) + '%（加權買價 ' + b.wPx.toFixed(2) + '）'
    + '，現在同一個買價換算 ' + b.now.toFixed(2) + '%，相當於少了 ' + Math.abs(b.rel).toFixed(1) + '%。'
    + (b.shOk < b.shAll ? ' 買在第一次配息之前的批次沒有基準，已排除在加權之外。' : '');
  return '<td class="num hd-bg" title="' + tip + '">'
    + '<div class="' + cls + '">' + mark + (b.gap < 0 ? '−' : '') + Math.abs(b.gap).toFixed(2) + '%</div>'
    + '<div class="hd-bg-s">當初 ' + b.buy.toFixed(2) + '%' + cov + '</div></td>';
}
function _hdCells(role, code) {
  var es = (typeof esWatchCells === 'function') ? esWatchCells(code, _hdEsCols(role), true) : '';
  var px = _hdPxOf(code), cost = (typeof _ovCost === 'function') ? _ovCost(code) : null;
  if (role === 'core') {
    var pm = hdPayMonths(code);
    var txt = !pm ? '<span class="flat">—</span>'
      : (pm.monthly ? '每月' : pm.months.join('、'));
    return es + '<td class="num"' + (pm ? ' title="近一年除息 ' + pm.n + ' 次"' : '') + '>' + txt + '</td>';
  }
  if (role === 'add') {
    var g = (typeof fcCostGap === 'function') ? fcCostGap(code, px, cost) : null;
    var nx = hdNextChange(code);
    return es
      + '<td class="num"' + (g ? ' title="距成本 ' + (g.gap * 100).toFixed(2) + '%"' : '') + '>'
        + (g && g.sd != null ? (g.sd >= 0 ? '+' : '') + g.sd.toFixed(1) + ' σ' : '<span class="flat">—</span>') + '</td>'
      + '<td class="num">' + (nx ? nx.ex.slice(5) : '<span class="flat">—</span>') + '</td>'
      + '<td class="num"' + (nx && nx.prev ? ' title="本次 ' + nx.amt + '、上次 ' + nx.prev + '"' : '') + '>'
        + (nx && nx.chg != null ? _hdPct(nx.chg, 1) : '<span class="flat">—</span>') + '</td>';
  }
  if (role === 'cash') {
    var v = (typeof fcVol === 'function') ? fcVol(code) : null;
    var ff = (typeof fcFlat === 'function') ? fcFlat(code) : null;
    var f = (typeof fcGet === 'function') ? fcGet(code) : null;
    var fxb = (f && f.add === 'TWD=X') ? f.beta2 : null;
    return '<td class="num">' + hdDerivCell(code) + '</td>'
      + '<td class="num">' + (v ? v.tickMed.toFixed(3) + ' 元' : '<span class="flat">—</span>') + '</td>'
      + '<td class="num"' + (ff ? ' title="' + ff.n + ' 個交易日"' : '') + '>' + (ff ? (ff.buy * 100).toFixed(0) + '%' : '<span class="flat">—</span>') + '</td>'
      + '<td class="num"' + (ff ? ' title="' + ff.n + ' 個交易日"' : '') + '>' + (ff ? (ff.sell * 100).toFixed(0) + '%' : '<span class="flat">—</span>') + '</td>'
      + '<td class="num">' + (fxb == null ? '<span class="flat">—</span>' : fxb.toFixed(2)) + '</td>';
  }
  var ft = (typeof fcGet === 'function') ? fcGet(code) : null;
  var gp = (typeof fcCostGap === 'function') ? fcCostGap(code, px, cost) : null;
  var tv = (typeof tvStat === 'function') ? tvStat(code) : null;
  var bn = ft ? fcBenchName(ft.base) + (ft.add ? ' ＋' + fcBenchName(ft.add) : '') : null;
  var rg = _hdRg || {};
  var ok = ft && !ft.weak;
  var tvv = (tv && tv.n) ? tv.med : null;
  return es
    + (role === 'check' ? _hdBuyCell(code) : '')
    + '<td class="num">' + hdDerivCell(code) + '</td>'
    + '<td class="hd-bench">' + (bn || '<span class="flat">—</span>') + '</td>'
    + '<td class="num">' + (ft ? (ft.weak ? '<span class="flat" title="解釋力低於 0.5，基準不明，超額報酬不可信">' + ft.r2.toFixed(2) + '</span>' : ft.r2.toFixed(2) + _hdBar(ft.r2, rg.r2)) : '<span class="flat">—</span>') + '</td>'
    + '<td class="num">' + (ft ? _hdNum(ft.beta) + (ok ? _hdBar(ft.beta, rg.beta) : '') : '<span class="flat">—</span>') + '</td>'
    + '<td class="num">' + (ok ? _hdPct(ft.alpha, 1) + _hdBar(ft.alpha, rg.alpha) : '<span class="flat" title="基準不明，不給超額報酬">—</span>') + '</td>'
    + '<td class="num' + (ft && ft.thin ? ' swap-warn' : '') + '"' + (ft ? ' title="' + ft.from + ' 到 ' + ft.to + '"' : '') + '>'
      + (ft ? ft.n : '<span class="flat">—</span>') + '</td>'
    + '<td class="num">' + (typeof tvCell === 'function' ? tvCell(code, 'med') : '—') + _hdBar(tvv, rg.tv) + '</td>'
    + '<td class="num"' + (gp ? ' title="距成本 ' + (gp.gap * 100).toFixed(2) + '%"' : '') + '>'
      + (gp && gp.sd != null ? (gp.sd >= 0 ? '+' : '') + gp.sd.toFixed(1) + ' σ' + _hdBar(gp.sd, rg.sd) : '<span class="flat">—</span>') + '</td>';
}
function hdNoSort() {}

// ── 點整列展開：細節放在列底下，不塞進同一列 ──
var _hdOpen = null;
function hdToggle(ev, code) {
  var t = ev && ev.target;
  if (t && t.closest && t.closest('select,button,.code-link,a')) return;
  _hdOpen = (_hdOpen === String(code)) ? null : String(code);
  renderHoldings();
}
function _hdOvSec(code) {
  var me = _hdOv[code];
  if (!me) {
    return '<div class="hd-x-t">成分股重疊度</div><div class="hd-x-p">'
      + (typeof isEtfCode === 'function' && !isEtfCode(code) ? '個股沒有成分股清單。'
        : (_hdOvDone ? '這一檔抓不到清單，所以算不出重疊度。來源偶爾會暫時掛掉，按「重新計算」會再試一次。'
                     : '清單還在載入。'))
      + '</div>';
  }
  var list = hdOvList(code) || [];
  if (!list.length) return '<div class="hd-x-t">成分股重疊度</div><div class="hd-x-p">其他持股都沒有可用的成分股清單，沒有對象可以比。</div>';
  var mine = hdRole(code);
  var h = '<div class="hd-x-t">成分股重疊度</div><div class="hd-ov">';
  list.forEach(function (o) {
    var same = hdRole(o.code) === mine;
    h += '<div class="hd-ov-r"><span class="hd-ov-c">' + o.code + '</span>'
      + '<span class="hd-ov-g">' + (same ? '同組' : '<span class="flat">' + (HD_ROLES.filter(function (x) { return x.k === hdRole(o.code); })[0] || {}).label + '</span>') + '</span>'
      + '<span class="hd-ov-b"><i style="width:' + Math.round(Math.max(0, Math.min(100, o.ov))) + '%"></i></span>'
      + '<span class="hd-ov-v">' + o.ov.toFixed(1) + '%</span>'
      + '<span class="hd-ov-n">' + o.n + ' 檔共同</span></div>';
  });
  h += '</div><div class="hd-x-p">清單來源：' + (me.src || '未標示') + '，' + me.n + ' 檔，權重合計 '
    + me.cov.toFixed(1) + '%。差到 100% 的那一段有兩種可能，而這一欄分不出是哪一種：'
    + '一種是現金、期貨、避險部位，那不影響重疊度；另一種是來源漏了股票，那重疊度就是低估的。'
    + '要分辨得去查那一檔的資產配置。</div>';
  return h;
}
// 這一列數字的白話：只講這一檔，缺的就不講，不硬湊
function _hdSay(role, code) {
  var ss = [];
  var px = _hdPxOf(code), cost = (typeof _ovCost === 'function') ? _ovCost(code) : null;
  if (px > 0 && cost > 0) {
    var g = (px / cost - 1) * 100;
    ss.push('現價 ' + px.toFixed(2) + '，你的成本 ' + cost.toFixed(2) + '，'
      + (g >= 0 ? '帳上賺 ' : '帳上賠 ') + Math.abs(g).toFixed(2) + '%（成本已還原領過的配息）。');
  }
  var gp = (typeof fcCostGap === 'function') ? fcCostGap(code, px, cost) : null;
  if (gp && gp.sd != null) {
    ss.push('這段距離等於 ' + Math.abs(gp.sd).toFixed(1) + ' 天的正常起伏（用它自己的日波動換算，'
      + '同樣的百分比在波動小的標的上是更遠的距離）。');
  }
  var f = (typeof fcGet === 'function') ? fcGet(code) : null;
  if (f && f.base) {
    var bn = fcBenchName(f.base);
    if (f.weak) {
      ss.push('跟「' + bn + '」只同步 ' + (f.r2 * 100).toFixed(0) + '%，低到不能說它跟著誰走，'
        + '所以這一列不給超額報酬：基準都不明了，扣完基準剩下的那個數字沒有意義。');
    } else {
      ss.push('週漲跌有 ' + (f.r2 * 100).toFixed(0) + '% 跟著「' + bn + '」走，那個指數漲 1%，'
        + '它平均漲 ' + f.beta.toFixed(2) + '%。'
        + (f.add ? '另外還吃得到「' + fcBenchName(f.add) + '」，敏感度 ' + f.beta2.toFixed(2) + '。' : ''));
      ss.push('扣掉基準本來就會給的那一段，一年還' + (f.alpha >= 0 ? '多 ' : '少 ')
        + Math.abs(f.alpha * 100).toFixed(1) + '%，那一段才是經理人做出來的。');
    }
  }
  var dv = hdDeriv(code);
  if (dv && dv.fut == null && dv.opt == null && dv.margin != null) {
    ss.push('官網有列保證金，占淨資產 ' + dv.margin.toFixed(2)
      + '%，所以它有期貨帳戶，但契約明細官網不給，部位多大與方向都不知道。');
  } else if (dv) {
    if ((dv.fut || 0) === 0 && (dv.opt || 0) === 0) {
      ss.push('沒有期貨也沒有選擇權，漲跌全部來自那些持股。');
    } else {
      ss.push('除了持股之外還有衍生品：'
        + (dv.fut ? '期貨名目本金相當於淨資產的 ' + dv.fut.toFixed(1) + '%' : '')
        + (dv.opt ? (dv.fut ? '、' : '') + '選擇權 ' + (dv.opt >= 0 ? '+' : '') + dv.opt.toFixed(1) + '%' : '')
        + '，這一段不在成分股名單上，重疊度也看不到它。');
    }
  } else if (_hdOvDone && typeof isEtfCode === 'function' && isEtfCode(code)) {
    ss.push('有沒有期貨或選擇權查不到：這一檔的清單來源只給持股。查不到不等於沒有。');
  }
  var tv = (typeof tvStat === 'function') ? tvStat(code) : null;
  if (tv && tv.n) {
    if (tv.med === 0 && tv.max === 0) {
      ss.push('週轉率申報值整排是 0：公會那個公式的分子只算股票類交易，'
        + '這一檔買賣的是債券，算出來必然是 0，不是經理人都沒換過。');
    } else {
      ss.push('經理人一個月主動換掉的部位，' + tv.n + ' 個月的中位數是 ' + tv.med.toFixed(1)
        + '%，最兇的一個月 ' + tv.max.toFixed(1) + '%。');
    }
  }
  if (role === 'cash') {
    var v = (typeof fcVol === 'function') ? fcVol(code) : null;
    var ff = (typeof fcFlat === 'function') ? fcFlat(code) : null;
    if (v) ss.push('一天的價格變動中位數 ' + v.tickMed.toFixed(3) + ' 元，年化波動 ' + (v.ann * 100).toFixed(0) + '%。');
    if (ff) ss.push('掛平盤，' + ff.n + ' 個交易日裡買得到的有 ' + (ff.buy * 100).toFixed(0)
      + '%、賣得掉的有 ' + (ff.sell * 100).toFixed(0) + '%。兩個數字都要看：'
      + '差的那幾趟就是要往上追價的那幾趟，追價的幅度就是這個用法的成本。');
  }
  if (role === 'check') {
    var by = hdBuyYld(code);
    if (by && by.gap != null) {
      ss.push('這幾批的買進時年配 ' + by.buy.toFixed(2) + '%（買進日 ' + by.from + ' 到 ' + by.to
        + '，加權買價 ' + by.wPx.toFixed(2) + '），現在同一個買價換算 ' + by.now.toFixed(2) + '%。'
        + (by.shOk < by.shAll ? '另外 ' + ((by.shAll - by.shOk) / 1000) + ' 張買在它第一次配息之前，沒有基準，不列入加權。' : ''));
    }
  }
  if (role === 'core') {
    var pm = hdPayMonths(code);
    if (pm) ss.push('近一年除息 ' + pm.n + ' 次，落在 ' + (pm.monthly ? '每個月' : pm.months.join('、') + ' 月')
      + '，賣掉它少的是這幾個月的現金流。');
  }
  if (role === 'add') {
    var nx = hdNextChange(code);
    if (nx) ss.push('下一次除息 ' + nx.ex + '，每股 ' + nx.amt
      + (nx.chg != null ? '，比上一次' + (nx.chg >= 0 ? '多' : '少') + Math.abs(nx.chg * 100).toFixed(1) + '%。' : '。'));
  }
  if (!ss.length) return '';
  return '<div class="hd-x-t">這一列在說什麼</div><div class="hd-x-p">' + ss.join('') + '</div>';
}
function _hdRange(code) {
  var f = (typeof fcGet === 'function') ? fcGet(code) : null;
  if (!f || !f.n) return '';
  return '<div class="hd-x-t">資料範圍</div><div class="hd-x-p">迴歸用了 ' + f.n + ' 週，'
    + f.from + ' 到 ' + f.to + '。'
    + (f.thin ? '不到 30 週，期數太少，年化是從二十幾週推出來的，雜訊被放大，'
        + '再過三個月可能變一個樣，這一列的 beta 與超額都先當參考值。'
      : (f.weak ? '期數夠，但解釋力低於 0.5，問題不在樣本長度，而是這幾個候選指數都解釋不了它，'
          + '所以不給超額報酬。'
        : '期數夠，解釋力也過得了門檻，beta 與超額站得住。'))
    + '</div>';
}
function _hdExpand(role, code) {
  return '<div class="hd-x">' + _hdOvSec(code) + _hdSay(role, code) + _hdRange(code) + '</div>';
}

// ── 各組的說明 ──
// 指標層級的說明放在它所屬的那一組，一次講完。頁面層級的（這一頁要回答什麼、
// 資料來源、不做什麼）只在頁尾出現一次，不穿插在各組之間。
var HD_NOTE_OV = '<dt>成分股重疊度（點整列展開）</dt><dd>'
  + '<b>定義</b>：兩檔共同持有的股票，各取權重較小的那一邊相加。'
  + '兩檔持股完全一樣是 100%，完全沒有共同持股是 0%。清單是發行商或資料商揭露的當日名單。'
  + '<br><b>比較基準</b>：跟你自己手上其他每一檔比，不跟全市場比。'
  + '這一頁問的是「賣 A 換 B 有沒有換到不一樣的東西」，對象只有手上這些。'
  + '<br><b>白話</b>：這兩檔其實是不是同一包股票。'
  + '<br><b>機制</b>：beta 與解釋力看的是漲跌同不同步，兩檔可以因為同屬台股而一起動，'
  + '裡面卻是不同的公司。重疊度直接比名單，回答的是「換過去會不會原地踏步」。'
  + '重疊高的兩檔，換股換掉的只是那一小塊不重疊的部位，'
  + '而手續費與價差是按全額算的，換的成本可能比換到的差異還大。'
  + '<br><b>行動含義</b>：重疊高代表這兩檔在分散風險上是一檔，不是兩檔；'
  + '要真的改變曝險得往重疊低的方向換，或是減碼整組。'
  + '<br><b>不能告訴你什麼</b>：它只看今天這一份名單。主動式基金隨時在換股，'
  + '今天 60% 不代表三個月後還是，週轉率越高的那幾檔越不穩。'
  + '它也不看權重大小的方向：兩檔都持有台積電，一檔 20% 一檔 3%，'
  + '重疊只算得到 3%，但那兩檔對台積電的依賴差很多。'
  + '清單只列得出「持股」，列不出衍生品。實測 00406A：股票 82.03% 已經是完整的股票清單，'
  + '另外還有台股期貨 23.12%、選擇權 −17.73%，加起來才是它真正的曝險。'
  + '這種檔的 beta 有一部分來自期貨槓桿，不是來自這張名單上的股票，'
  + '光看重疊度會低估它跟大盤的連動。'
  + '<br>各檔清單的權重覆蓋率不同（這次拿到的是 82% 到 99%）。'
  + '覆蓋低不一定代表資料不全：可能是現金與衍生品佔掉的，也可能是來源真的漏了股票，'
  + '要逐檔查資產配置才分得出來。</dd>';
var HD_NOTE_DV = '<dt>衍生品</dt><dd>'
  + '<b>定義</b>：期貨的名目本金、選擇權的部位，各自占淨資產的比例，取自發行商官網的每日揭露。'
  + '期貨記的是名目本金不是帳上市值，所以 17% 的意思是「這檔基金用期貨又多押了相當於淨資產 17% 的曝險」。'
  + '<br><b>比較基準</b>：跟 0 比。沒有衍生品的那幾檔，漲跌全部來自持股；有的那幾檔，'
  + '持股權重加起來不到 100% 不代表它保守，可能反而更積極。'
  + '<br><b>白話</b>：這一檔除了買股票之外，有沒有另外用期貨或選擇權加碼或調整。'
  + '<br><b>機制</b>：成分股清單只列持股，所以一檔股票 82%、期貨 24%、賣出買權 −18% 的基金，'
  + '在清單上看起來像「只有八成持股、很保守」，實際總曝險超過 100%，而且上檔被買權壓住。'
  + '這一段完全不會出現在重疊度裡：兩檔股票名單高度重疊，一檔有備兌一檔沒有，漲跌性格就是兩回事。'
  + '實測 00406A 是股票 82.0%、期貨 +24.3%、選擇權 −17.7%（備兌），'
  + '00404A 是股票 89.1%、期貨 +17.4%、選擇權 −0.6%（單純加槓桿），兩者做法不同。'
  + '<br><b>行動含義</b>：在汰弱互換組裡挑對象，股票名單接近而衍生品做法不同的兩檔，不能當成同一個東西換。'
  + '<br><b>三種標示</b>：有數字代表官網列出契約與名目本金；'
  + '「有帳戶未揭露」代表官網只列保證金（押在期貨商的錢），證明有期貨帳戶，但部位大小與方向不知道，'
  + '00405A 與 00407A 都是這一種；「查不到」代表那個來源連保證金都沒有。'
  + '保證金是押品不是部位，而且常常超額擺放，拿它回推名目本金會得到自己編的數字，所以不換算。'
  + '<br><b>不能告訴你什麼</b>：標「查不到」的那幾檔不是沒有部位，是那個清單來源不揭露，'
  + '00406A 就是這樣（它的數字是人工從網頁上看到的，程式抓不到）。'
  + '這一欄也不說期貨是在避險還是在加碼，名目本金是正的只代表方向偏多，'
  + '要配上基準與 beta 才看得出整體曝險。選擇權只給占比，不給履約價與到期日。</dd>';
var HD_NOTE_BUY = '<dt>與買進時落差</dt><dd>'
  + '<b>定義</b>：現在的成本年配，減掉買進當時的年配率。每一批各自算：'
  + '拿那一批買進日當天或之前最後一次已除息的每股金額，乘一年配息次數，除以那一批的實際買價'
  + '（券商記的成本已扣掉領過的配息，加回才是當初付出的錢），再依股數加權。'
  + '現在那一邊用最近一期（含已公告還沒除息的），分母換成同樣那幾批的買價。'
  + '<br><b>比較基準</b>：跟你自己當初的買價與當時那一期金額比，不跟別檔比，也不跟絕對門檻比。'
  + '不用「近 12 月」當基準：這一組都是上市不久的標的，買的時候湊不滿十二個月，'
  + '算出來會低估到沒有意義。'
  + '<br><b>白話</b>：當初是衝著那個殖利率買的，現在同一筆錢實際領到多少。'
  + '<br><b>機制</b>：分母鎖在買價不動，所以這一欄只會因為配息金額變動而動。'
  + '一期砍掉五成，年化之後就是帳面殖利率直接腰斬，而現價殖利率看不出這件事：'
  + '價格跌得比配息還快的時候，現價殖利率反而會上升，看起來像變便宜了。'
  + '<br><b>行動含義</b>：落差大代表當初的買進理由已經不成立，接著要去看配息來源有沒有變。'
  + '它本身不足以決定賣或不賣，因為它完全不管你現在是賺是賠。'
  + '<br><b>不能告訴你什麼</b>：只比一期對一期，不是全年實領。'
  + '買進當天如果已經公告下一期但還沒除息，程式看不到公告日期，只能用已除息的那一期，'
  + '所以這個基準可能比你當時在網站上看到的低一期。'
  + '買在第一次配息之前的批次沒有基準，整批排除在加權之外，涵蓋不滿的會在數字下面標幾張。</dd>';
var HD_NOTE_BAR = '<dt>數字底下那條橫條</dt><dd>同一欄、同一組之內的相對位置：'
  + '這一組最小的沒有條，最大的滿格。它只表示數值大小，不表示好壞。'
  + '「扣掉基準後」越長越好，「一個月換掉幾成」越長代表經理人動得越兇、'
  + '摩擦成本越高，「離成本幾天波動」的長短只是遠近，沒有方向。'
  + '一組少於三檔不畫條：兩檔的相對位置永遠是一個滿格一個空的，看起來像差很多，其實只是兩個數字。</dd>';
function _hdNote(role) {
  var h = '<div class="detail-note"><dl>' + HD_NOTE_OV;
  if (role === 'swap' || role === 'check' || role === 'cash') h += HD_NOTE_DV;
  if (role === 'swap' || role === 'check') h += HD_NOTE_BAR;
  if (role === 'check') h += HD_NOTE_BUY;
  if (role === 'core') {
    h += '<dt>配息月份</dt><dd>'
      + '<b>定義</b>：近一年實際除息落在哪幾個月，取自除息紀錄，不是用配息頻率推的。'
      + '<br><b>比較基準</b>：跟同一組其他幾檔比。四檔的月份如果互相重疊，少一檔不影響哪個月領得到錢；'
      + '如果有一檔獨佔某幾個月，它就不是可換的標的，不管殖利率怎麼變。'
      + '<br><b>白話</b>：賣掉它，你少的是這幾個月的現金流。'
      + '<br><b>機制</b>：殖利率是一年加總後的比例，把月份的資訊壓掉了。'
      + '兩檔年殖利率都 15%，一檔配在 1、4、7、10 月，一檔配在 2、5、8、11 月，'
      + '對「每個月有沒有錢進來」是完全不同的兩件事，而殖利率這一欄看不出差別。'
      + '<br><b>行動含義</b>：要換掉核心裡的某一檔之前，先看它的月份有沒有別人蓋得住。'
      + '<br><b>不能告訴你什麼</b>：它只標月份，不標金額，所以蓋得住月份不等於蓋得住金額。'
      + '整年每個月實際收多少，在股利估算的月份總覽，這一頁不重做一次。</dd>'
      + '<dt>這一組不放什麼</dt><dd>不放超額報酬與波動。核心的問題不是漲跌，是配息引擎有沒有變。'
      + '配息來源的占比只給原始數字，不評分也不跨檔排名：那一半在比配息頻率，跟風險行為無關。</dd>';
  } else if (role === 'add') {
    h += '<dt>距成本（σ）</dt><dd>'
      + '<b>定義</b>：現價距成本均價的百分比，除以這一檔的日報酬標準差。單位是「幾個日波動」。'
      + '<br><b>比較基準</b>：跟它自己的波動比，不跟別檔比。'
      + '<br><b>白話</b>：要走回成本線，大概是幾天份的正常起伏。'
      + '<br><b>機制</b>：百分比本身比不出難易。同樣是 −3%，日波動 2.5% 的標的一天多就跨過去了，'
      + '日波動 0.5% 的要六天，難易度差五倍，而兩者的 −3% 長得一模一樣。'
      + '除以波動之後才是同一把尺。'
      + '<br><b>行動含義</b>：數字小代表成本線在正常起伏範圍內，加不加碼不會因為「快回本了」而有差別；'
      + '數字大代表要靠一段趨勢才回得去，那是另一個問題。'
      + '<br><b>不能告訴你什麼</b>：它只說距離遠近，不說方向，更不說會不會走過去。'
      + '波動本身也是回看的，未來那段不保證一樣。</dd>'
      + '<dt>金額變化</dt><dd>下一次已公告每股除以上一次。你加碼前最該看的一欄：'
      + '配息如果正在調降，現在的高殖利率是用上一次的金額算的，加碼等於用舊數字買新的配息。'
      + '顯示「—」代表下一次還沒公告。</dd>';
  } else if (role === 'cash') {
    h += '<dt>平盤買到／平盤賣出</dt><dd>'
      + '<b>定義</b>：掛在前一日收盤的平盤價，當天的日內最低有沒有碰到（買得到）、'
      + '日內最高有沒有碰到（賣得掉），兩邊各自的比例。'
      + '<br><b>比較基準</b>：兩個數字要一起看，而且跟 100% 比。'
      + '兩邊都接近 100%，原價來回才是真的做得到。'
      + '<br><b>白話</b>：賣掉它之後，能不能原價買回來。'
      + '<br><b>機制</b>：現金替代這個用法的前提是「獲利後買回，價差不會大幅變動」。'
      + '價差小不等於買得回來：如果賣得掉但買不回平盤，你每一趟都要往上追價，'
      + '那一點點價差就是實際付出去的成本。這一欄量的是「掛得到」而不是「價格穩不穩」。'
      + '<br><b>行動含義</b>：兩邊都高，這個用法成立。有一邊明顯低，換出去的那筆錢要賺到'
      + '足以補追價的幅度才划算。'
      + '<br><b>不能告訴你什麼</b>：它用日內最高最低算，碰到不等於一定成交（同一個價位還有排隊順序）。'
      + '也看不出你要賣的量吃不吃得下，量大的時候真實成本比這一欄高。</dd>'
      + '<dt>匯率 beta</dt><dd>持有的是美元資產，台幣走一趟，價格就跟著走一段，'
      + '而那一段跟債券本身和經理人都無關，會直接進到你來回的價差裡。'
      + '這一欄只有在匯率確實進到迴歸（增量過門檻）時才有數字。</dd>'
      + '<dt>這一組不放什麼</dt><dd>不放超額報酬：解釋力只有 0.41，基準不明，那個數字不可信。'
      + '不放填息率：月配債券的填息跟股票那幾檔不是同一件事。'
      + '週轉率也不放：那個公式的分子只算股票類交易，債券算出來全是 0。</dd>';
  } else {
    h += '<dt>基準、解釋力、beta、超額</dt><dd>'
      + '<b>定義</b>：用週報酬對基準指數迴歸。基準不是按名稱指定的，是把候選指數都跑一遍、'
      + '取解釋力最高的那一個，再測其餘候選在它之上還有沒有增量。'
      + '超額是扣掉 beta 乘基準之後剩下的部分，年化。'
      + '<br><b>比較基準</b>：超額要跟 0 比，不是跟別檔比。基準不同的兩檔（一檔對台股、'
      + '一檔對台股加費半）超額不能直接比大小，那是對不同基準的殘差，'
      + '能比的只有「各自有沒有贏過自己的基準」。'
      + '<br><b>白話</b>：這一檔的漲跌有多少是大盤給的（beta），多少是經理人自己做出來的（超額）。'
      + '<br><b>機制</b>：為什麼一定要先扣 beta。不扣的話，低 beta 的標的在多頭永遠「輸大盤」、'
      + '在空頭永遠「贏大盤」，那是 beta 的算術結果，不是操盤能力。'
      + '實測 00402A 對費半的 beta 只有 0.19，費半漲 6% 它只該漲 1.1%，'
      + '「漲幅有限」正是 0.19 本來就會產生的結果。'
      + '<br>台股那條用的是報酬指數不是電視上的加權指數：加權指數是價格指數，'
      + '成分股除息當天直接扣點，拿它跟含息的基金比，會把市場殖利率整碗算成經理人的功勞。'
      + '<br><b>行動含義</b>：beta 接近而解釋力都很高的幾檔，本質上是同一個東西，'
      + '在它們之間互換動到的只有殘差那一小塊，換股成本可能比換到的差異還大。'
      + '真正改變曝險的是減碼整組，不是組內調換。'
      + '<br><b>不能告訴你什麼</b>：超額是回看的，不預測下一段。'
      + '解釋力低於 0.5 標成基準不明，那時 beta 與超額都不要看。'
      + '期數低於 30 的那幾檔（標黃色）年化是從二十幾週推出來的，放大了雜訊，'
      + '再過三個月可能變一個樣。美股那兩條指數也是價格指數，同樣有低估，'
      + '只是它們只當第二個因子，而且美股殖利率比台股低一個量級。</dd>';
  }
  return h + '</dl></div>';
}

// ── 頁尾：頁面層級的說明，只出現一次 ──
function _hdFoot() {
  return '<div class="detail-note"><dl>'
    + '<dt>這一頁回答什麼</dt><dd>手上這些要不要動、動哪一檔。'
    + '不排名：每一組問的問題不同，排進同一個分數，低波動的現金替代會排在核心持股前面，'
    + '而那一檔根本不打算長抱。要比「現在買進划不划算」請看 ETF 評比，'
    + '要算「賣 A 買 B 之後每月領多少」請看股利估算的換股試算，三頁各做一段。'
    + '組的顯示順序是「要先看哪一組」：檢討中在最前面、核心在最後面，'
    + '不是好壞排名，也不代表核心那幾檔比較不重要。</dd>'
    + '<dt>角色與比較範圍</dt><dd>角色決定這一列顯示哪些欄位，由你自己指定，改了就記住。'
    + '市場組決定超額報酬跟誰比，由迴歸決定。兩者刻意分開：'
    + '檢討中的那幾檔如果是台股主動，它們的替換對象就在汰弱互換那一組裡，'
    + '角色互斥不代表不能互相比較。</dd>'
    + '<dt>清單從哪來</dt><dd>券商庫存，出借中的也算。2380 不列入（它是個股，不是 ETF）。'
    + '不另外維護一份手動清單：手動的一定會跟實際部位脫節，而這一頁問的全部是「我手上這些」。</dd>'
    + '<dt>資料來源</dt><dd>日線與美股指數走 Yahoo（經代理），台股報酬指數來自證交所、'
    + '由本機排程每日更新，週轉率來自投信投顧公會、每月更新，'
    + '配息紀錄與下一期公告與股利估算同一份，成本均價與持股庫存同一個數字，'
    + '成分股名單與持股庫存共用同一份每日快取（抓不到的改用參數設定裡的手動清單）。'
    + '迴歸一天跑一次，結果記在本機，按「重新計算」強制更新。</dd>'
    + '</dl></div>';
}

function renderHoldings() {
  var wrap = document.getElementById('wt-hold-wrap');
  if (!wrap) return;
  var codes = hdHoldings();
  var h = '<div class="wt-bar"><button class="btn-query" onclick="startHoldings(true)"' + (_hdBusy ? ' disabled' : '') + '>↻ 重新計算</button>'
    + '<span class="wt-dim">' + (_hdBusy ? _hdStep
        : (codes.length ? codes.length + ' 檔（券商庫存，2380 不列入）'
            + (typeof fcDataDay === 'function' && fcDataDay() ? '｜迴歸 ' + fcDataDay() + '（每日快取）' : '')
          : '讀不到持股')) + '</span></div>';
  if (!codes.length) {
    wrap.innerHTML = h + '<div class="modal-loading">庫存還沒載入，或目前沒有持股。</div>';
    return;
  }
  var by = {};
  codes.forEach(function (c) { var r = hdRole(c); (by[r] = by[r] || []).push(c); });
  // 同一組之內依市場組排在一起，比較的對象才相鄰
  HD_ROLES.forEach(function (r) {
    var list = (by[r.k] || []).sort(function (a, b) {
      var ga = hdGroup(a), gb = hdGroup(b);
      return ga === gb ? (a < b ? -1 : 1) : (ga < gb ? -1 : 1);
    });
    h += _hdTable(r.k, list);
  });
  h += _hdFoot();
  wrap.innerHTML = h;
  if (typeof wtFitWrap === 'function') wtFitWrap();
}

async function startHoldings(force) {
  try { await hdRoleLoad(); } catch (e) { hush('holdings', e); }
  var codes = hdHoldings();
  if (!codes.length) { renderHoldings(); return; }
  if (_hdBusy) return;
  _hdBusy = true; _hdStep = '載入中…'; renderHoldings();
  try {
    _hdPx = await _wtActPx(codes, _hdPx);
  } catch (e) { hush('holdings', e); }
  try {
    await fcLoad(codes, force, function (i, n, c) {
      _hdStep = '迴歸 ' + i + '／' + n + '（' + c + '）';
      var s = document.querySelector('#wt-hold-wrap .wt-dim');
      if (s) s.textContent = _hdStep;
    });
  } catch (e) { hush('holdings', e); }
  try {
    _hdStep = '成分股清單…';
    var sp = document.querySelector('#wt-hold-wrap .wt-dim');
    if (sp) sp.textContent = _hdStep;
    await hdOvLoad(codes);
  } catch (e) { hush('holdings', e); }
  _hdBusy = false;
  renderHoldings();
  if (typeof esMetricsPrep === 'function') esMetricsPrep('hold', codes, renderHoldings);
}
