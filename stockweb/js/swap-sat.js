// 股利總管 Web — 換股試算的績效、風險與配息來源比較
// 接在既有「換手品質」表格之後，資料全部讀 data/sat-rank.json（衛星評比的匯出檔）
// 與 div-mix.js，不自己算指標、不自己抓日線。
//
// 既有的換手品質比的是「這一步換得划不划算」：殖利率差、折溢價差、成交量。
// 那三項是交易面。這裡補的是持有面：換過去之後的報酬、回撤、波動，
// 以及配息是靠什麼撐起來的。
//
// 為什麼期間要取雙方共同的最長
//   00984D 2026-02-04 才上市，沒有 252 日資料。直接用 252 日，它整張表會變空白，
//   而它正是最需要比較的持股之一。拿各自掛牌以來的績效比更糟：一檔算 252 天、
//   一檔算 220 天，期間不同的報酬數字並排，差距有多少來自標的、多少來自期間，
//   分不出來。所以取雙方都有的最長標準期間，並且把起訖日印出來。

var SWS_TIERS = [252, 126, 63];
var _swsData = null, _swsBusy = false, _swsFail = false;

function swsLoad() {
  if (_swsData || _swsBusy || _swsFail) return Promise.resolve(_swsData);
  _swsBusy = true;
  return fetch('data/sat-rank.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      _swsData = j; _swsBusy = false;
      if (!j) _swsFail = true;
      if (document.getElementById('swap-wrap') && typeof renderSwap === 'function') renderSwap();
      return j;
    })
    .catch(function (e) {
      _swsBusy = false; _swsFail = true;
      if (typeof hush === 'function') hush('swap-sat', e);
      return null;
    });
}

// 雙方共同具備的最長標準期間
function swsTier(a, b) {
  if (!_swsData) return null;
  var ra = _swsData.codes[a], rb = _swsData.codes[b];
  if (!ra || !rb) return null;
  for (var i = 0; i < SWS_TIERS.length; i++) {
    var k = String(SWS_TIERS[i]);
    if (ra.tier[k] && rb.tier[k]) return { bars: SWS_TIERS[i], a: ra.tier[k], b: rb.tier[k], ra: ra, rb: rb };
  }
  return null;
}

// 資本利得歸零後的殖利率。回傳 {lo, hi, cover}。
//
// 為什麼要給區間不給單一值
//   00981D 近十二個月有 16.06% 的配息沒有申報組成。模擬「資本利得歸零」時，
//   那塊未知的部分也可能是資本利得。只扣已知的會得到 8.63%，看起來幾乎沒影響；
//   未知部分全是資本利得的話是 7.24%。把上限當成答案，等於默認未知的那塊
//   一定不是資本利得，而那正是不知道的事。
//   涵蓋率 100% 的標的 lo 與 hi 會相等，自然收斂成一個數字。
function swsCapZero(code, px) {
  if (typeof dmAmtMix !== 'function' || !_swsData) return null;
  var rec = _swsData.codes[code];
  if (!rec || !(rec.y12 > 0) || !px) return null;
  var m = dmAmtMix(code, 12, rec.y12, _swsData.asof);
  if (!m) return null;
  var known = m.amt.c || 0;              // 已申報的已實現資本利得
  var unk = m.miss || 0;                 // 未申報組成的金額
  return {
    hi: (m.full - known) / px * 100,          // 未知的都不是資本利得
    lo: (m.full - known - unk) / px * 100,    // 未知的全是資本利得
    cover: m.cover, core: m.amt.d + m.amt.i, full: m.full, mix: m
  };
}

// 共同期間的現金收益與壓力情境。
//
// 近十二個月殖利率回答「這一檔自己配得怎麼樣」，共同期間現金收益回答
// 「同一段日子裡，兩檔各領到多少」。後者才是換股要比的東西。
// 共同期間不年化：126 個交易日年化成一年，等於把半年的表現乘兩倍當成全年，
// 那是推估不是事實。
function swsCommon(code, t, start) {
  if (typeof dmAmtMix !== 'function' || !_swsData || !t || !t.px) return null;
  var paid = t.paid;                       // 這個期間實際配出去的金額（評比匯出檔算好的）
  if (paid === null || paid === undefined) return null;
  var m = dmAmtMix(code, 0, paid, _swsData.asof, start);
  var cash = paid / t.px0 * 100;           // 以期初價為分母，跟期間報酬同一個基準
  if (!m) return { cash: cash, lo: null, hi: null, cover: null, lab: '' };
  var known = m.amt.c || 0, unk = m.miss || 0;
  var pc = function (x) { return (x || 0) / t.px0 * 100; };
  // 期數要用這段期間實際除息的次數（t.n_ex，評比匯出檔算好的），不是
  // dmAmtMix 看到的筆數。沒申報組成的那幾期在那份檔裡沒有金額，
  // 整筆看不到，期數會少算：00981D 共同 126 日實際配 6 次、有組成的只有 4 次，
  // 顯示 4/4 會讓人以為全部都有。
  var nAll = (t.n_ex === null || t.n_ex === undefined) ? m.n : t.n_ex;
  return {
    cash: cash,
    hi: (paid - known) / t.px0 * 100,
    lo: (paid - known - unk) / t.px0 * 100,
    core: pc((m.amt.d || 0) + (m.amt.i || 0)),
    eq: pc(m.amt.e),
    cover: m.cover, lab: '（' + m.nHave + '/' + nAll + ' 期）', paid: paid
  };
}

function _swsHtml(c) {
  if (!c || !c.sellRows || c.sellRows.length !== 1) return '';
  var buys = (c.buyRows || []).filter(function (r) { return r && r.sh > 0; });
  if (buys.length !== 1) return '';
  var sc = c.sellRows[0].code, bc = buys[0].code;

  if (!_swsData) {
    if (!_swsFail) { swsLoad(); return '<div class="detail-note">績效與風險比較載入中…</div>'; }
    return '';
  }
  var t = swsTier(sc, bc);
  if (!t) {
    var miss = [sc, bc].filter(function (x) { return !_swsData.codes[x]; });
    return '<div class="sec-title">績效、風險與配息來源</div><div class="detail-note">' +
      (miss.length
        ? miss.join('、') + ' 沒有行情資料，無法比較。'
        : sc + ' 與 ' + bc + ' 沒有共同的標準觀察期間（最短 63 個交易日），無法比較。') +
      '</div>';
  }

  var rng;
  var num = function (v, dp, suf, sign) {
    if (v === null || v === undefined) return '<span class="swap-dim">—</span>';
    return (sign && v > 0 ? '+' : '') + v.toFixed(dp === undefined ? 2 : dp) + (suf || '');
  };
  // 差異欄沿用既有換手品質的配色規則：對換股有利＝紅，不利＝綠
  var diff = function (a, b, dp, suf, goodIsUp) {
    if (a === null || a === undefined || b === null || b === undefined) return '<span class="swap-dim">—</span>';
    var d = b - a, good = goodIsUp ? d > 0 : d < 0;
    var cls = Math.abs(d) < 1e-9 ? 'flat' : (good ? 'up' : 'down');
    return '<span class="' + cls + '">' + (d > 0 ? '+' : '') + d.toFixed(dp) + (suf || '') + '</span>';
  };
  var nm = function (x) { return (_swsData.codes[x] || {}).name || ''; };
  var esc = function (x) { return String(x).replace(/[&<>"]/g, function (m2) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m2]; }); };

  var h = '<div class="sec-title">績效、風險與配息來源（' + t.bars + ' 個交易日）</div>' +
    '<div class="inv-table-wrap"><table class="inv-table swap-table swap-qual"><thead><tr>' +
    '<th>項目</th><th class="num">' + sc + ' <span class="swap-dim">' + esc(nm(sc)) + '</span>（賣）</th>' +
    '<th class="num">' + bc + ' <span class="swap-dim">' + esc(nm(bc)) + '</span>（買）</th>' +
    '<th class="num">差異</th></tr></thead><tbody>';

  var row = function (label, va, vb, dp, suf, goodIsUp, tip) {
    h += '<tr><td' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + label + '</td>' +
      '<td class="num">' + num(va, dp, suf, true) + '</td>' +
      '<td class="num">' + num(vb, dp, suf, true) + '</td>' +
      '<td class="num">' + diff(va, vb, dp, 'pp', goodIsUp) + '</td></tr>';
  };
  row('期間含息報酬', t.a.ret_rein, t.b.ret_rein, 2, '%', true,
      '配息再投入。整體投資成果，報酬與配息一起算');
  row('期間價格報酬', t.a.pxret, t.b.pxret, 2, '%', true,
      '只看價格，不含配息。領完息之後資產價格的變化');
  row('最大回撤', t.a.mdd, t.b.mdd, 2, '%', true,
      '期間內從任一高點跌下來最深的一次，用含息還原序列算');
  row('目前回撤', t.a.curdd, t.b.curdd, 2, '%', true,
      '現在距離期間內最高點還有多遠，跟最大回撤同一條序列');
  row('年化波動', t.a.vol, t.b.vol, 2, '%', false,
      '日報酬標準差年化。低的那一檔抱起來比較平穩');
  // 近期走勢。整段期間的報酬可能是半年前賺的，近期已經反轉；
  // 20 日與 60 日用來看這件事，不決定該不該換。
  row('近 20 日', t.a.mom, t.b.mom, 2, '%', true, '近 20 個交易日含息報酬');
  row('近 60 日', t.a.d60, t.b.d60, 2, '%', true, '近 60 個交易日含息報酬');

  // 配息來源：股利＋利息占比，分母是全年實際配息
  var za = swsCapZero(sc, t.a.px), zb = swsCapZero(bc, t.b.px);
  var pa = za && za.full ? za.core / za.full * 100 : null;
  var pb = zb && zb.full ? zb.core / zb.full * 100 : null;
  h += '<tr><td title="近十二個月的股利所得＋利息所得占全年實際配息。分母是實際配出去的總額，不是有申報組成的那部分">股利＋利息占比</td>' +
    '<td class="num">' + num(pa, 2, '%') +
    (za ? '<span class="swap-dim"> 涵蓋 ' + num(za.cover, 1, '%') + '</span>' : '') + '</td>' +
    '<td class="num">' + num(pb, 2, '%') +
    (zb ? '<span class="swap-dim"> 涵蓋 ' + num(zb.cover, 1, '%') + '</span>' : '') + '</td>' +
    '<td class="num">' + diff(pa, pb, 2, 'pp', true) + '</td></tr>';

  // 資本利得歸零情境：涵蓋率不足 100% 的給區間
  rng = function (z) {
    if (!z) return '<span class="swap-dim">—</span>';
    if (Math.abs(z.hi - z.lo) < 0.005) return num(z.hi, 2, '%');
    return num(z.lo, 2) + '～' + num(z.hi, 2, '%');
  };
  h += '<tr><td title="近十二個月殖利率扣掉已實現資本利得分配之後剩多少。來源涵蓋率不足 100% 時給區間：下限假設未申報的那部分全是資本利得，上限假設全不是">資本利得歸零情境</td>' +
    '<td class="num">' + rng(za) + '</td><td class="num">' + rng(zb) + '</td>' +
    '<td class="num">' + ((za && zb) ? diff(za.lo, zb.lo, 2, 'pp', true) : '<span class="swap-dim">—</span>') + '</td></tr>';

  // 共同期間的現金收益與壓力情境。上面兩列用各自的近十二個月，是各自的紀錄；
  // 這兩列用同一段日子，才是這一步換股實際會差多少。
  var ka = swsCommon(sc, t.a, t.a.start), kb = swsCommon(bc, t.b, t.b.start);
  if (ka && kb) {
    h += '<tr class="sws-sep"><td title="同一段日子裡兩檔各領到多少。以期初價為分母，不年化">' +
      '共同期間現金收益</td>' +
      '<td class="num">' + num(ka.cash, 2, '%') + '</td>' +
      '<td class="num">' + num(kb.cash, 2, '%') + '</td>' +
      '<td class="num">' + diff(ka.cash, kb.cash, 2, 'pp', true) + '</td></tr>';
    h += '<tr><td title="共同期間的現金收益扣掉已實現資本利得分配。涵蓋率不足時給區間">' +
      '　扣除已實現資本利得</td>' +
      '<td class="num">' + rng(ka) + '</td><td class="num">' + rng(kb) + '</td>' +
      '<td class="num">' + diff(ka.lo, kb.lo, 2, 'pp', true) + '</td></tr>';
    // 現金收益拆開來看。
    //
    // 實測 00984D 共同 126 日現金收益 5.05%、00953B 4.06%，00984D 多 0.99pp。
    // 拆開之後方向相反：股利＋利息 00984D 3.50%、00953B 3.91%，00984D 反而少
    // 0.41pp；差距全部來自平準金 1.55% 對 0.15%（占各自期間配息的 30.79% 與 3.59%）。
    //
    // 這三列能說的只有「配息結構」，不能用來比基金的獲利能力。
    // 公告上的股利＋利息是「分配出去的那部分」，不是基金全部賺到的：
    // 未分配收益、未實現損益、已實現但沒分配的資本利得、匯率、費用都不在裡面。
    // 所以不能從 00984D 的平準金占比高，推論它的經理人賺得比較少，
    // 也不能推論那筆錢來自投資人本金，更不能推論它未來會減配。
    // 能說的是：它這段期間的配息對平準金的依賴程度比較高。
    h += '<tr><td title="股利所得＋利息所得占期初價的比率。這是分配出去的那部分，不是基金全部的獲利：未分配收益、未實現損益、匯率與費用都不在裡面">' +
      '　其中：股利＋利息</td>' +
      '<td class="num">' + num(ka.core, 2, '%') + '</td>' +
      '<td class="num">' + num(kb.core, 2, '%') + '</td>' +
      '<td class="num">' + diff(ka.core, kb.core, 2, 'pp', true) + '</td></tr>';
    h += '<tr><td title="收益平準金占期初價的比率。避免新申購資金稀釋原有受益人可分配收益的會計機制。占比高代表這段期間的配息對它的依賴程度高，不等於基金賺得少">' +
      '　其中：收益平準金</td>' +
      '<td class="num">' + num(ka.eq, 2, '%') + '</td>' +
      '<td class="num">' + num(kb.eq, 2, '%') + '</td>' +
      '<td class="num"><span class="swap-dim">—</span></td></tr>';
    h += '<tr><td title="有申報來源組成的配息金額占期間實際配息的比率">' +
      '　來源涵蓋率</td>' +
      '<td class="num">' + num(ka.cover, 1, '%') + '<span class="swap-dim"> ' + ka.lab + '</span></td>' +
      '<td class="num">' + num(kb.cover, 1, '%') + '<span class="swap-dim"> ' + kb.lab + '</span></td>' +
      '<td class="num"><span class="swap-dim">—</span></td></tr>';
  }

  h += '</tbody></table></div>';

  // 日期與價格要分開標：換股試算用即時報價，這些指標用評比基準日的收盤
  h += '<div class="detail-note">期間 ' + esc(t.a.start) + ' ～ ' + esc(t.a.end) +
    '（' + sc + '）、' + esc(t.b.start) + ' ～ ' + esc(t.b.end) + '（' + bc + '），' +
    '共同的最長標準期間是 ' + t.bars + ' 個交易日。' +
    '這張表的價格是評比基準日 ' + esc(_swsData.asof) + ' 的收盤（' + sc + ' ' +
    num(t.a.px) + '、' + bc + ' ' + num(t.b.px) + '），' +
    '上面的資金試算用的是即時報價，兩者日期不同。' +
    '</div>';
  h += '<div class="detail-note"><dl>' +
    '<dt>為什麼期間要取共同的最長</dt><dd>一檔算 252 天、一檔算 220 天，' +
    '期間不同的報酬並排，差距有多少來自標的、多少來自期間，分不出來。</dd>' +
    '<dt>含息報酬與價格報酬</dt><dd>兩個要一起看。現金收益高但價格一路走低，' +
    '含息報酬可以是正的，資產價格卻在縮水。</dd>' +
    '<dt>資本利得歸零情境</dt><dd>固定刻度，不是預測也沒有機率。它只回答一句：' +
    '那一塊錢沒了的話，配息剩多少。涵蓋率不足 100% 的給區間，' +
    '因為未申報的那部分也可能是資本利得。</dd>' +
    '<dt>配息來源不評分</dt><dd>公告上的是預估組成，最終以收益分配通知書為準。</dd>' +
    '<dt>來源拆解能說什麼</dt><dd>它衡量的是配息結構，不是基金的獲利能力。' +
    '公告上的股利＋利息是分配出去的那部分，未分配收益、未實現損益、匯率與費用都不在裡面。' +
    '平準金占比高，代表這段期間的配息對它依賴較深，不等於基金賺得少，' +
    '也不足以推論未來會減配。</dd>' +
    '</dl></div>';
  return h;
}

// ── 從衛星評比帶代號過來 ──
//
// 評比頁排出候選之後，原本要自己記住代號、切到股利估算頁、再手動輸入。
// 這裡接上既有的 swapAddCode 流程（_swapEnsureCode 會補抓行情與配息），
// 不自己做一套加入邏輯。
//
// 只加買入候選，不動賣出。賣出哪一檔是使用者的決定，程式替他決定賣什麼
// 是另一回事；而且評比頁排名靠前的是「可以買什麼」，不是「該賣什麼」。
async function swsSendToSwap(code) {
  code = String(code || '').trim().toUpperCase();
  if (!code) return;
  if (typeof divShowTab !== 'function' || typeof renderSwap !== 'function') return;

  // 一　先把畫面真的切過去
  //
  // 評比表在 watch-view 裡，換股試算在 divest-view 裡，兩個是並列的頁。
  // 原本只呼叫 dvGo('swap')，那只切 divest-view 內部的左側選單，
  // watch-view 還蓋在上面，所以按了完全沒反應：頁沒換、也沒有任何訊息。
  //
  // 這裡不呼叫 openDividendEst，因為它會直接發動 startDividendEst，
  // 而接著的 startSwap 看到配息資料還沒好也會 await 一次，變成同時打兩次
  // 券商 API。只切頁與建選單，載入交給 startSwap 那一條路走。
  if (typeof showView === 'function') showView('divest');
  if (typeof dvBuild === 'function') dvBuild();
  if (typeof dvGo === 'function') dvGo('swap'); else divShowTab('swap');

  // 二　等 startSwap 跑完，不是等它開始
  //
  // startSwap 是 async，中途會 _swapState = _swapLoad() 重讀 localStorage，
  // 所以不能只等 _swapState 非空就加，那樣會被它後面那一步蓋掉。
  // 第一次進這一頁要載持股與配息，實測可能超過十秒，所以等到三十秒。
  var waited = 0;
  while (_swapBusy && waited < 30000) {
    await new Promise(function (r) { setTimeout(r, 120); });
    waited += 120;
  }
  if (!_swapState) {
    // 它跑完了卻沒有狀態，代表載入失敗，不必再等滿三十秒。
    // 靜默放棄最糟：使用者點了按鈕、頁面跳過來了、什麼都沒發生，
    // 會以為是自己點錯。載不出來多半是還沒登入，或配息資料沒載成功。
    var w = document.getElementById('swap-wrap');
    if (w) {
      w.innerHTML = '<div class="modal-loading">換股試算的資料還沒載好，無法加入 ' +
        code + '。<br>先到「股利估算」確認持股與配息載入成功，再回評比表重試。</div>';
    }
    return;
  }
  if (_swapState.buyCodes.indexOf(code) >= 0 || _swapState.buyExist.indexOf(code) >= 0) {
    _swapNote = code + ' 已在買入清單中';
    renderSwap();
    return;
  }
  _swapNote = code + ' 載入中…';
  renderSwap();
  var ok = await _swapEnsureCode(code);
  if (!ok) {
    // 加不進去有兩個完全不同的原因，訊息要分得開。
    // 一是伺服器端還沒登入券商，合約表整個沒載，任何代號都會失敗；
    // 二是這個代號真的查不到。原本一律寫「查無代碼」，第一種情況會讓人
    // 去懷疑代號打錯，實際上要去的是重新連線。
    _swapNote = (await swsWhyNoCode(code)) || ('查無代碼 ' + code);
    renderSwap();
    return;
  }
  _swapState.buyCodes.push(code);
  _swapClearBuyLots();
  _swapNote = code + '（' + (_swapName(code) || '—') + '）已加入買入候選，在上方輸入張數';
  _swapSave();
  renderSwap();
}


// 保留賣出、換掉買入候選。
//
// 固定賣 00984D，依序試 00981D、00953B、00981B、00988B，比重新輸入四次方便。
// 只清買入那一側，賣出張數與其他設定原封不動，否則每換一次候選都要重打。
async function swsSwapBuy(code) {
  code = String(code || '').trim().toUpperCase();
  if (!_swapState || !code) return;
  // 只清掉手動加的候選，不動 buyExist（那是現有持股，使用者自己勾的）
  _swapState.buyCodes = [];
  _swapClearBuyLots();
  var ok = await _swapEnsureCode(code);
  if (!ok) {
    // 加不進去有兩個完全不同的原因，訊息要分得開。
    // 一是伺服器端還沒登入券商，合約表整個沒載，任何代號都會失敗；
    // 二是這個代號真的查不到。原本一律寫「查無代碼」，第一種情況會讓人
    // 去懷疑代號打錯，實際上要去的是重新連線。
    _swapNote = (await swsWhyNoCode(code)) || ('查無代碼 ' + code);
    renderSwap();
    return;
  }
  _swapState.buyCodes.push(code);
  _swapNote = '已換成 ' + code + '（' + (_swapName(code) || '—') + '），賣出設定保留';
  _swapSave();
  renderSwap();
}


// 加不進買入候選時，問伺服器為什麼。回傳要給使用者看的那一句，問不出來就回 null。
async function swsWhyNoCode(code) {
  try {
    // 要用 stream.js 的 API 常數。寫成相對路徑會打到靜態伺服器，
    // 變成 /apps/stockweb/api/... 回 404，然後被當成「查無代碼」。
    if (typeof API === 'undefined') return null;
    var r = await fetch(API + '/api/v1/data/contracts/' +
                        encodeURIComponent(code) + '?security_type=STK');
    if (r.ok) {
      return '合約讀得到，但報價或配息載入失敗，' + code + ' 暫時加不進來，稍後重試';
    }
    var m = '';
    try { var j = await r.json(); m = (j && j.message) || ''; } catch (e) {}
    if (/not loaded/i.test(m)) {
      return '券商合約表尚未載入，任何代號都加不進來。' +
             '先確認行情伺服器已登入券商，再回評比表重試';
    }
    if (r.status === 404) return '查無代碼 ' + code;
    return '讀取 ' + code + ' 的合約失敗（HTTP ' + r.status + (m ? '：' + m : '') + '）';
  } catch (e) { return null; }
}
