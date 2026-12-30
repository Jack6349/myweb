// 股利總管 Web — 行情引擎 + 即時行情畫面（永豐金 Shioaji 本機服務，同源 /api/v1）
// 資料源：券商庫存（position_unit）為準；Firestore 僅作備援並由 broker.js 反向同步給手機版。
// ensureFeed() 為共用引擎：庫存→合約→快照→訂閱→SSE，即時行情/持股庫存兩畫面共用。

var API = ''; // 同源（由 shioaji server 的 /apps/stockweb/ 提供頁面）
var _contracts = {};   // code → {exchange, name, reference}
var _rows = {};        // code → 最新 {close, total_volume, time}
var _es = null;        // EventSource
var _positions = [];   // 券商庫存原始列（含 id/quantity/price/pnl）
var _sharesMap = {};   // code → 股數
var _lotsMap = {};     // code → [{date, shares}] 建倉批次（供股利估算判斷除息日前的持有量）
var _totalCost = 0;    // 原始成本（元）＝實際付出的錢，券商成本已扣配息故逐筆還原
var _feedReady = null; // ensureFeed 的 Promise（避免重複初始化）
var STREAM_OTHER_N = 15; // 即時行情下段「其他主要成分股」檔數（依曝險）

// 券商端成本=0的入帳（銀行／發行商認購後匯撥，非本券商成交）由「參數設定 → 認購成本補正」維護，
// 查詢走 cost-override.js 的 coGet(code, 入帳日)，回每股認購價。

// ── 檢視切換 ──
var VIEW_TITLES = { stream: '即時行情', inv: '持股庫存', divest: '股利估算', divmeta: '配息資料', txinfo: '交易資訊', live: '即時持股', news: '新聞情勢', trend: '趨勢評估', signals: '籌碼淨值', alerts: '停損停利', risk: '加減碼報告', rebound: '進場訊號板', params: '參數設定', topconst: '成分股曝險', asset: '資產統計', watch: '關注股票' };
var _curView = 'home';
function showView(name) {
  // 離開成分股曝險卡片 → 退訂該卡片新訂閱的 tick
  if (_curView === 'topconst' && name !== 'topconst' && typeof stopTopConst === 'function') stopTopConst();
  // 離開即時行情 → 退訂下段成分股的 tick
  if (_curView === 'stream' && name !== 'stream' && typeof stopStreamOthers === 'function') stopStreamOthers();
  // 離開持股庫存 → 把買賣掛單的訂閱還回去（只有那一頁在看，長期占著沒有意義）
  if (_curView === 'inv' && name !== 'inv' && typeof invStopBidAsk === 'function') invStopBidAsk();
  // 離開關注股票 → 退訂該頁新訂閱的 tick
  if (_curView === 'watch' && name !== 'watch' && typeof stopWatch === 'function') stopWatch();
  // 離開股利估算 → 換股比歷程停止累積，退訂它為買入腳補訂的 tick
  if (_curView === 'divest' && name !== 'divest' && typeof stopSwapLog === 'function') stopSwapLog();
  _curView = name;
  document.getElementById('home-cards').style.display = name === 'home' ? 'grid' : 'none';
  ['stream', 'inv', 'divest', 'divmeta', 'txinfo', 'live', 'news', 'trend', 'signals', 'alerts', 'risk', 'rebound', 'params', 'topconst', 'watch', 'asset'].forEach(function (v) {
    document.getElementById(v + '-view').style.display = v === name ? 'block' : 'none';
  });
  document.getElementById('crumb').textContent = VIEW_TITLES[name] || '';
  document.getElementById('btn-back').style.display = name === 'home' ? 'none' : '';
  if (name === 'home') document.getElementById('stream-info').textContent = '';
  var nav = document.getElementById('nav-bar');
  if (nav) {
    nav.style.display = name === 'home' ? 'none' : 'flex';
    Array.prototype.forEach.call(nav.querySelectorAll('button'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === name);
    });
  }
  if (typeof renderTopbarTotals === 'function') renderTopbarTotals(); // 切頁時刷新頂欄常駐總計
  // 加減碼報告頁：標題後方顯示台指期即時指數；離開則移除
  if (name === 'risk') { if (typeof startTxfBadge === 'function') startTxfBadge(); }
  else { if (typeof stopTxfBadge === 'function') stopTxfBadge(); }
}
function goHome() { showView('home'); }
function openStream() { showView('stream'); startStream(); }
function openInventory() { showView('inv'); if (typeof startInventory === 'function') startInventory(); }
function openTxinfo() {
  showView('txinfo');
  if (typeof startTxinfo === 'function') startTxinfo();
  if (typeof txRestoreTab === 'function') txRestoreTab();          // 回到上次的子頁籤
}
function openDividendEst() {
  showView('divest');
  if (typeof startDividendEst === 'function') startDividendEst();   // 股利估算照常載入（其他子頁籤共用它的配息資料）
  if (typeof dvBuild === 'function') dvBuild();                     // 左側選單（取代原本的子頁籤）
}
function openDivMeta() { showView('divmeta'); if (typeof startDivMeta === 'function') startDivMeta(); }
function openRiskReport() { showView('risk'); if (typeof startRiskReport === 'function') startRiskReport(); }
function openLive() { showView('live'); if (typeof startLive === 'function') startLive(); }
function openNews() { showView('news'); if (typeof startNews === 'function') startNews(); }
function openTrend() { showView('trend'); if (typeof startTrend === 'function') startTrend(); }
function openSignals() { showView('signals'); if (typeof startSignals === 'function') startSignals(); }
function openAlerts() { showView('alerts'); if (typeof startAlerts === 'function') startAlerts(); }
function openRebound() { showView('rebound'); if (typeof startRebound === 'function') startRebound(); }
function openParams() { showView('params'); if (typeof startParams === 'function') startParams(); }
function openTopConst() {
  showView('topconst');
  if (typeof startTopConst === 'function') startTopConst();     // 曝險表盤中要即時，一律重抓
  if (typeof csShowTab === 'function') csShowTab(_csTab);        // 回到上次看的子頁籤
}
function openWatch() {
  showView('watch');
  if (typeof startWatch === 'function') startWatch();          // 關注清單照常載入（報價訂閱、指標）
  if (typeof wtRestoreTab === 'function') wtRestoreTab();      // 回到上次的子頁籤
}
function closeStream() { goHome(); } // 相容頂欄返回鈕/標題連結

// ── 服務健康檢查 ──
// /health 只回報 server 本身（token、合約數），不含與永豐的 Solace 連線；
// 實際發生過 health 顯示 healthy、但所有 API 都回 SessionNotEstablished（2026-09-16）。
// → 另打一支真正要走券商連線的 API（snapshots）當探測，兩者分開顯示。
var _srvState = 'unknown';   // up / session / down
async function checkServer() {
  var el = document.getElementById('conn-status');
  var alive = false;
  try {
    var r = await fetch(API + '/api/v1/health', { cache: 'no-store' });
    alive = r.ok;
  } catch (e) { hush('stream', e); }
  if (!alive) {
    _srvState = 'down';
    el.textContent = '● 行情服務未啟動';
    el.className = 'conn-status off';
    el.title = '';
    return false;
  }
  var probe = await probeSession();
  if (probe.ok) {
    _srvState = 'up';
    el.textContent = '● 行情服務連線中';
    el.className = 'conn-status ok';
    el.title = '';
    return true;
  }
  _srvState = 'session';
  el.textContent = '● 券商連線中斷';
  el.className = 'conn-status off';
  el.title = probe.msg || '';
  return false;
}
// 探測：打一支一定要經過券商連線的 API（任一檔快照），只看有沒有回資料
async function probeSession() {
  try {
    var r = await fetch(API + '/api/v1/data/snapshots', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ contracts: [{ security_type: 'STK', exchange: 'TSE', code: '2330' }] })
    });
    var j = await r.json();
    if (r.ok && Array.isArray(j) && j.length) return { ok: true };
    return { ok: false, msg: (j && j.message) || ('HTTP ' + r.status) };
  } catch (e) { return { ok: false, msg: String(e) }; }
}
function serverDownHtml() {
  var FIX = '<code>C:\\Users\\jack6\\shioaji-server\\fix-server.cmd</code>';
  if (_srvState === 'session') {
    return '本機行情服務有在跑，但<b>與永豐的連線已中斷</b>（API 回 SessionNotEstablished），重新整理網頁無效。\n' +
      '請在電腦上執行一鍵修復（會自動判斷該啟動或重啟）：\n' + FIX +
      '\n跑完約 15 秒後重新整理本頁。';
  }
  return '本機行情服務未啟動。請在電腦上執行：\n' + FIX + '\n啟動後重新整理本頁。';
}

// ── Firestore 持股（備援：券商查詢失敗時使用） ──
async function loadPortfolioFallback() {
  if (!window.FB || !window.OWNER_UID) return [];
  try {
    var snap = await window.FB.getDoc(window.FB.doc(window.FB.db, 'stock_portfolio', window.OWNER_UID));
    if (snap.exists()) return snap.data().portfolio || [];
  } catch (e) { console.warn('[loadPortfolioFallback]', e); }
  return [];
}

// ── 合約 / 快照 / 訂閱 ──
async function fetchContract(code) {
  var r = await fetch(API + '/api/v1/data/contracts/' + encodeURIComponent(code) + '?security_type=STK');
  if (!r.ok) throw new Error('contract ' + code + ' HTTP ' + r.status);
  return r.json();
}
async function fetchSnapshots(contracts) {
  var body = { contracts: contracts.map(function (c) { return { security_type: 'STK', exchange: c.exchange, code: c.code }; }) };
  var r = await fetch(API + '/api/v1/data/snapshots', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('snapshots HTTP ' + r.status);
  return r.json();
}
async function subscribeTick(c) {
  var r = await fetch(API + '/api/v1/stream/subscribe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ security_type: 'STK', exchange: c.exchange, code: c.code, quote_type: 'Tick' })
  });
  if (!r.ok) console.warn('[subscribe]', c.code, r.status);
}

// ── 券商庫存載入（含出借/匯撥補償、成本補正、_sharesMap 重建） ──
// ensureFeed 首載與 refreshPositions 盤中成交重抓共用；失敗會 throw，呼叫端自行決定回復策略
async function loadBrokerPositionsFull(say) {
  say = say || function () {};

    say('讀取券商庫存…');
    try {
      _positions = await fetchBrokerPositions();
    } catch (e) {
      // 這裡以前失敗就直接當成「沒有持股」往下跑，不重試也不留紀錄。
      // 券商連線短暫不通的時候，整頁會以空的持股起步，看起來像登入沒生效，
      // 而且畫面上沒有任何訊息說發生過什麼事。
      // 改成：還在冷卻就等冷卻過去再試一次；兩次都不行才放棄，而且一定留下紀錄。
      var wait = (typeof brokerCoolLeft === 'function') ? brokerCoolLeft() : 0;
      if (wait > 0) {
        say('券商連線沒有回應，' + Math.ceil(wait / 1000) + ' 秒後重試…');
        await new Promise(function (r) { setTimeout(r, wait + 500); });
        try {
          _positions = await fetchBrokerPositions();
        } catch (e2) {
          hush('stream', e2);
          _positions = [];
        }
      } else {
        hush('stream', e);
        _positions = [];
      }
    }

    // 出借/匯撥補償：出借中股數不在彙總 quantity（全數出借＝歸零、部分出借＝只剩未借出部分），
    // 但建倉明細仍有未平倉 → 每檔比對明細，明細股數 > 彙總就以明細重建股數/均價/損益，
    // 差額記在 lentShares（總覽「借出」欄用）；彙總與明細皆 0 才是真出清、剔除該列
    await Promise.all(_positions.map(async function (pz) {
      if (pz.id == null) return;
      try {
        var det = await fetchPositionDetail(pz.id);
        var dq = 0, dcost = 0, dpnl = 0;
        // 順手記下建倉批次（日期＋股數）：股利估算要判斷「除息日前是否已持有」，
        // 除息日當天才買進的部位領不到該次配息。此處已抓過明細，不必另外呼叫 API。
        // cost／pnl／div 供表三「持有報酬」用（＝(未實現損益＋已領配息) ÷ 成本），同樣不必另呼叫 API。
        // 認購成本補正與庫存明細同一套：券商端 price=0 的筆用「每股認購價 × 股數」還原，損益同步扣回。
        _lotsMap[String(pz.code)] = (det || []).filter(function (d) { return d.quantity > 0 && d.date; })
          .map(function (d) {
            var cpx = (d.price === 0 && typeof coGet === 'function') ? coGet(pz.code, d.date) : null;
            var adj = cpx != null ? cpx * d.quantity * 1000 : 0;
            // sub：券商端有記成本的筆，它的 cost 已被扣掉該筆累積配息（原始成本要加回）；
            // price=0 由認購價還原的筆沒有被扣過，加回去會重複。
            // fee：資產統計「建倉明細」那一欄要用。明細這裡已經有了，
            // 不記的話那一頁得為了一個欄位把每一檔的明細再打一次券商。
            return { date: d.date, shares: d.quantity * 1000, sub: d.price > 0,
                     cost: (d.price || 0) + adj, pnl: (d.pnl || 0) - adj,
                     div: d.ex_dividends || 0, fee: d.fee || 0 };
          })
          .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
        (det || []).forEach(function (d) {
          if (d.quantity > 0) { dq += d.quantity; dcost += (d.price || 0); dpnl += (d.pnl || 0); }
        });
        var detShares = dq * 1000;               // 明細以「張」計 → 股
        if (detShares > pz.quantity) {
          pz.lentShares = detShares - pz.quantity; // 出借/匯撥中股數
          pz.quantity = detShares;
          pz.price = dcost / detShares;          // 每股均價 = 總成本 ÷ 股數
          pz.pnl = dpnl;
          pz.direction = 'Buy';
          pz.lent = true;                        // 出借中（總覽的「借出」欄用）
          console.log('[positions] ' + pz.code + ' 依建倉明細補回出借/匯撥中 ' + (pz.lentShares / 1000) + ' 張（共 ' + dq + ' 張）');
        } else if (detShares > 0 && pz.quantity > detShares) {
          // 零股：建倉明細的股數被截成整張。實測 2380，餘額 9,680 股、明細只回 9 張，
          // 而那一筆的成本 307,122 是全部 9,680 股的，所以被截掉的只有股數欄。
          // 餘額比明細多出來的那一段就是那些零股。
          //
          // 不補的話，凡是拿建倉明細逐日重算的地方都會少算這幾百股：
          // 總現值走勢整條線偏低（實測 2026-12-30 偏低 9,792 元，正好是 680 股 × 14.40），
          // 配息估算也會把這些零股當成不存在。頭欄的總計取的是幫商餘額，沒有這個問題，
          // 兩邊因此對不起來。
          //
          // 按各批股數比例分摊：零股真正的買進日券商沒給，只能假設它跟整張一起買。
          // 只有一批建倉的檔（目前唯一一檔）沒有誤差；將來出現多批建倉又有零股的檔，
          // 歷史那一段會有小幅偏差。最後一批吃掉餘數，相加才會剛好等於餘額。
          var odd = pz.quantity - detShares, ls = _lotsMap[String(pz.code)] || [], acc = 0;
          ls.forEach(function (l, i) {
            var add = (i === ls.length - 1) ? (odd - acc) : Math.round(odd * l.shares / detShares);
            acc += add;
            l.shares += add;
          });
          if (ls.length) console.log('[positions] ' + pz.code + ' 明細只到整張，補回零股 ' + odd + ' 股');
        }
      } catch (e) { console.warn('[positions] ' + pz.code + ' 明細補償失敗', e); }
    }));
    _positions = _positions.filter(function (p) { return p.quantity > 0; });

    // 銀行認購成本補正：券商端該筆 price=0（成本沒登錄），把實際付出成本加回總成本並修正均價/損益
    for (var y = 0; y < _positions.length; y++) {
      var py = _positions[y];
      if (py.id == null || typeof coGet !== 'function') continue;
      try {
        var dets = await fetchPositionDetail(py.id);
        var add = 0, sumCost = 0;
        (dets || []).forEach(function (d) {
          if (d.quantity > 0) {
            sumCost += (d.price || 0);
            var cpx = d.price === 0 ? coGet(py.code, d.date) : null;
            if (cpx != null) add += cpx * d.quantity * 1000;
          }
        });
        if (add > 0) {
          py.price = (sumCost + add) / py.quantity; // 均價 = (明細總成本＋補正) ÷ 股數（明細比彙總四捨五入精確）
          if (py.pnl != null) py.pnl -= add;        // 原 pnl 把 0 成本筆的現值全額當獲利，扣回實際成本
          console.log('[positions] ' + py.code + ' 補正銀行認購成本 +' + add.toLocaleString('zh-TW') + ' 元');
        }
      } catch (e) { console.warn('[positions] ' + py.code + ' 成本補正失敗', e); }
    }

    // 建倉明細（_lotsMap）到齊了：通知有在用它的頁面重畫。
    // 沒有這個通知的話，先開畫面的那一頁會停在「未持有」——
    // 2026-10-02 實測策略檢視的 00999A 就是這樣被標成未持有。
    if (typeof sdOnLots === 'function') { try { sdOnLots(); } catch (e) { hush('stream', e); } }
    // 關注清單的「持」要等這裡才畫得出來：它比庫存早畫好，而且不會自己再畫一次
    if (typeof wtOnShares === 'function') { try { wtOnShares(); } catch (e) { hush('stream', e); } }
    // 配息變化那一頁可能比庫存先開，開的時候一檔都列不出來（見 divtrend.js dtOnShares）
    if (typeof dtOnShares === 'function') { try { dtOnShares(); } catch (e) { hush('stream', e); } }
    // 順手記下今天各檔借出幾張：股利估算拆「直接入帳／借券補償」要知道除息日當天的借出量，
    // 券商 API 沒有歷史，只能自己逐日記（見 lent-log.js）。不等寫入完成，失敗不影響庫存載入。
    if (typeof lentLogRecord === 'function') { lentLogRecord().catch(function (e) { console.warn('[lent log]', e); }); }

    if (_positions.length) {
      _sharesMap = {}; _totalCost = 0;
      _positions.forEach(function (p) {
        _sharesMap[String(p.code)] = p.quantity; // quantity 已是「股」（含零股）
        // 原始成本：券商的成本已扣掉累積配息，加回才是實際付出（見 inventory.js invOrigCost）
        var oc = (typeof invOrigCost === 'function') ? invOrigCost(p).cost : p.price * p.quantity;
        _totalCost += Math.round(oc);
      });
    } else {
      // 備援：Firestore（shares 為張、cost 為總成本元）
      say('券商庫存無資料，改用雲端持股…');
      var pf = await loadPortfolioFallback();
      _sharesMap = {}; _totalCost = 0;
      pf.forEach(function (s) {
        var sh = parseFloat(s.shares), c = parseFloat(s.cost);
        if (!isNaN(sh) && sh > 0) _sharesMap[String(s.code)] = sh * 1000;
        if (!isNaN(c)) _totalCost += c;
      });
      _totalCost = Math.round(_totalCost);
      _positions = pf.map(function (s, i) {
        var sh = (parseFloat(s.shares) || 0) * 1000;     // Firestore 存「張」→ 與券商來源一致改存「股」
        return { id: null, code: String(s.code), quantity: sh,
                 price: (parseFloat(s.cost) || 0) / (sh || 1), pnl: null };
      });
    }
    if (!_positions.length) throw new Error('讀不到持股資料（券商與雲端皆空）');
}

// ── 共用行情引擎：庫存→合約→快照→訂閱→SSE（只跑一次） ──
function ensureFeed(statusCb) {
  if (_feedReady) return _feedReady;
  _feedReady = (async function () {
    var say = statusCb || function () {};

    await loadBrokerPositionsFull(say);

    say('查詢合約…');
    for (var i = 0; i < _positions.length; i++) {
      var code = String(_positions[i].code);
      try {
        _contracts[code] = await fetchContract(code);
        _rows[code] = { close: null, total_volume: null, time: '' };
      } catch (e) { console.warn('[contract]', code, e); }
    }

    say('取得快照…');
    try {
      var snaps = await fetchSnapshots(Object.values(_contracts));
      snaps.forEach(function (s) {
        _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) };
      });
    } catch (e) { console.warn('[snapshots]', e); }

    say('訂閱行情…');
    var list = Object.values(_contracts);
    for (var j = 0; j < list.length; j++) await subscribeTick(list[j]);

    openSSE();
    await subscribeTradeEvents();   // 必須先訂閱，order_event 才會推送（見下方說明）
    _tickWatchStart();              // tick 漏推的檔改用快照補價（見下方說明）
    if (typeof fillToastStart === 'function') fillToastStart();   // 成交提示（fill-toast.js）
    if (typeof loadInvSettle === 'function') loadInvSettle();     // 頂欄「合計待交割」
    openOrderEvents(); // 盤中成交自動更新庫存
    _posPollStart();   // 保險：定期比對券商庫存，事件漏接時仍會更新

    // 背景：券商持倉回寫 Firestore（手機版共用），不阻塞畫面
    if (_positions[0] && _positions[0].id !== null) {
      syncPositionsToFirestore(_positions);
    }
  })();
  _feedReady.catch(function () { _feedReady = null; }); // 失敗允許重試
  return _feedReady;
}

// ── 盤中成交自動更新：訂閱委託/成交事件（SSE），事件後重抓庫存並重繪 ──
// 修正「今日買入成交但持股庫存/即時持股數量沒變」：_positions 原本只在首載抓一次
var _orderEs = null, _posRefreshTimer = null, _posRefreshing = false;
// 委託／成交事件必須先向 server 訂閱（對應 Python api.subscribe_trade），
// 否則 relay 不會轉發 SORDER/SDEAL，order_event 這條 SSE 一直收不到東西，
// 成交後庫存也就不會自動重抓（2026-09-16 發現：賣出成交後餘額仍停在舊值）。
var _tradeSubbed = false;
async function subscribeTradeEvents() {
  if (_tradeSubbed) return true;
  try {
    var r = await fetch(API + '/api/v1/auth/subscribe_trade', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    var j = r.ok ? await r.json() : null;
    _tradeSubbed = !!(j && j.subscribe_trade);
    if (!_tradeSubbed) console.warn('[subscribe_trade] 未訂閱成功', j);
  } catch (e) { console.warn('[subscribe_trade]', e); }
  return _tradeSubbed;
}

// 庫存輪詢（保險機制）：事件漏接、SSE 斷線或訂閱失敗時，仍能在一分鐘內反映成交。
// 只打一支 position_unit 比對「代號:股數」簽章，有變動才做完整重抓（完整重抓要逐檔查建倉明細，較重）。
var _posPollTimer = null, _posRawSig = null;
function _posSig(list) {
  return (list || []).map(function (p) { return p.code + ':' + p.quantity; }).sort().join('|');
}
async function _posPollOnce(force) {
  if (!_feedReady || _posRefreshing || (document.hidden && !force)) return;
  try {
    var raw = await fetchBrokerPositions();
    var sig = _posSig(raw);
    if (_posRawSig == null) { _posRawSig = sig; return; }   // 首次僅記錄基準
    if (sig === _posRawSig) return;
    _posRawSig = sig;
    console.log('[positions] 輪詢發現庫存變動 → 重抓');
    await refreshPositions();
  } catch (e) { /* 券商暫時查不到 → 下次再比 */ }
}
function _posPollStart() {
  if (_posPollTimer) return;
  _posPollTimer = setInterval(function () { _posPollOnce(); }, 60000);
  // 分頁切回前台時立刻比對一次（背景分頁不輪詢，回來才補）
  document.addEventListener('visibilitychange', function () { if (!document.hidden) _posPollOnce(); });
  _posPollOnce(true);
}

// 整個分頁只開這一條委託事件連線，所有要用的人掛在這裡。
// 持股庫存以前自己再開一條，細節寫在 inventory.js 的 startInvOrderStream 上面。
function _orderEvent() {
  if (typeof fillToastOnEvent === 'function') fillToastOnEvent();   // 成交提示
  if (typeof invOrdBump === 'function') invOrdBump();               // 持股庫存的交易欄重抓
  // 任何委託/成交/取消事件都可能改變庫存 → 去抖 3 秒後重抓一次（連續多筆成交只抓一次）
  clearTimeout(_posRefreshTimer);
  _posRefreshTimer = setTimeout(function () { refreshPositions(); }, 3000);
}
function openOrderEvents() {
  if (_orderEs) return;
  try {
    _orderEs = new EventSource(API + '/api/v1/stream/data/order_event');
    // 兩種都接：伺服器送具名事件時 onmessage 不會觸發，只接 onmessage 會整條收不到。
    // 兩邊都觸發也沒關係，底下每一個動作本來就有去抖。
    _orderEs.addEventListener('order_event', _orderEvent);
    _orderEs.onmessage = _orderEvent;
    // 斷線期間可能漏事件，瀏覽器自己重連，重連後補抓一次
    _orderEs.onerror = function () { if (typeof invOrdBump === 'function') invOrdBump(); };
  } catch (e) { console.warn('[order events]', e); }
}
async function refreshPositions() {
  if (_posRefreshing || !_feedReady) return;
  _posRefreshing = true;
  var bakPos = _positions, bakShares = _sharesMap, bakCost = _totalCost;
  try {
    await loadBrokerPositionsFull();
    // 新買進的檔（首次建倉）：補合約/快照/訂閱；既有檔已訂閱，略過
    for (var i = 0; i < _positions.length; i++) {
      var code = String(_positions[i].code);
      if (_contracts[code]) continue;
      try {
        _contracts[code] = await fetchContract(code);
        _rows[code] = { close: null, total_volume: null, time: '' };
        var snaps = await fetchSnapshots([_contracts[code]]);
        snaps.forEach(function (s) {
          _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) };
        });
        await subscribeTick(_contracts[code]);
      } catch (e) { console.warn('[refresh contract]', code, e); }
    }
    // 重繪目前畫面（各 render 內部自己讀 _positions/_sharesMap）
    if (typeof renderInvTable === 'function' && document.getElementById('inv-tbody') && document.getElementById('inv-tbody').children.length) renderInvTable();
    if (typeof renderLiveTables === 'function' && document.getElementById('live-cols') && document.getElementById('live-cols').children.length) renderLiveTables();
    if (typeof renderSummaries === 'function') renderSummaries();
    if (typeof renderTopbarTotals === 'function') renderTopbarTotals();
    if (_positions[0] && _positions[0].id !== null) syncPositionsToFirestore(_positions);
    try { _posRawSig = _posSig(await fetchBrokerPositions()); } catch (e) { hush('stream', e); }   // 更新輪詢基準
    // 股利估算的可領張數依建倉明細計算 → 持股一變就重算（已載入過才做；用快取不重打外部來源）
    if (typeof _divEstResult !== 'undefined' && _divEstResult && typeof startDividendEst === 'function') {
      startDividendEst(false).catch(function (e) { hush('stream', e); });
    }
    if (typeof loadInvSettle === 'function') loadInvSettle();   // 成交後待交割金額跟著變
    // 交易資訊的台幣交割同理，而且要等到這一拍才抓得到正確數字（券商記帳有延遲）。
    // 只有人在那一頁時才抓，不在就省下一次限流名額，進頁時本來就會重抓。
    if (_curView === 'txinfo' && typeof loadSettleBox === 'function') loadSettleBox();
    console.log('[positions] 委託事件重抓完成：' + _positions.length + ' 檔');
  } catch (e) {
    // 重抓失敗（如券商暫時查無資料）→ 還原原快取，等下次事件再試
    _positions = bakPos; _sharesMap = bakShares; _totalCost = bakCost;
    console.warn('[refresh positions]', e);
  }
  _posRefreshing = false;
}

// ── 格式工具 ──
function fmtPct(v) { return (v > 0 ? '▲' : (v < 0 ? '▼' : '')) + Math.abs(v).toFixed(2) + '%'; }
function fmtChg(v) { return (v > 0 ? '▲' : (v < 0 ? '▼' : '')) + Math.abs(v).toFixed(2); } // 漲跌金額（▲漲/▼跌，色由外層 up/down 決定）
// 漲跌停判定：現價等於漲停價→'up'（漲停）、等於跌停價→'down'（跌停）、否則 ''
function limitState(code, price) {
  var c = _contracts[String(code)];
  if (!c || price == null) return '';
  if (c.limit_up != null && Math.abs(price - c.limit_up) < 0.005) return 'up';
  if (c.limit_down != null && Math.abs(price - c.limit_down) < 0.005) return 'down';
  return '';
}
function colorClass(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }

// ── 漲跌幅超過門檻就在數字底下加一條線 ──
//
// 為什麼不是換顏色：顏色在這一站已經代表方向（紅漲綠跌），再拿顏色講幅度等於
// 把兩個意思疊在同一個維度上，掃整欄的時候分不出哪個是方向、哪個是超標。
// 底線是另一個維度，而且不佔高度，數字欄的右對齊不會因此跑掉。
//
// 線的顏色不指定，直接吃數字自己的顏色，所以漲是紅線、跌是綠線。
// 寫死紅綠的話，哪天字色改了線會跟字對不起來。
//
// 門檻存本機，與借券門檻、日圓門檻同一種作法。沒設定過＝預設 2%，清空＝關掉那一邊。
// 一律取絕對值再補方向：跌幅那格填 2 或 −2 都是 −2%，少打一個負號不會讓整欄亮起來。
var CHG_MK_HI_LS = 'chg_mark_hi', CHG_MK_LO_LS = 'chg_mark_lo';
function _chgThr1(k) {
  var raw = null;
  try { raw = localStorage.getItem(k); } catch (e) {}
  if (raw === null) return 2;                 // 沒設定過
  if (raw === '') return null;                // 清空＝這一邊不標
  var v = parseFloat(raw);
  return isNaN(v) ? null : Math.abs(v);
}
function chgMarkThr() { return { hi: _chgThr1(CHG_MK_HI_LS), lo: _chgThr1(CHG_MK_LO_LS) }; }
// 回傳要接在 class 後面的字串（前面帶一個空格），沒超過就是空字串
function chgMark(pct) {
  if (pct == null || !isFinite(pct)) return '';
  var t = chgMarkThr();
  if (t.hi != null && pct >= t.hi) return ' chg-mk';
  if (t.lo != null && pct <= -t.lo) return ' chg-mk';
  return '';
}
// 一格裡放了兩個數字（金額與幅度）時用這個。整格畫線會把中間那個全形空白也畫進去，
// 變成一條橫跨兩個數字的長線，看起來像底線畫錯位置。分開包才是兩段各自的線。
function chgMarkSpan(txt, pct) {
  var m = chgMark(pct);
  return m ? '<span class="' + m.slice(1) + '">' + txt + '</span>' : txt;
}
function chgMarkChanged() {
  var g = function (id) { var e = document.getElementById(id); return e ? String(e.value).trim() : null; };
  var set = function (k, v) {
    if (v == null) return;
    try {
      if (v === '') { localStorage.setItem(k, ''); return; }
      var n = parseFloat(v);
      if (!isNaN(n)) localStorage.setItem(k, String(Math.abs(n)));
    } catch (e) {}
  };
  set(CHG_MK_HI_LS, g('chg-mk-hi'));
  set(CHG_MK_LO_LS, g('chg-mk-lo'));
  // 四張表各自重畫。沒進過那一頁的會丟錯，各自包起來，不要讓一張表拖垮其他三張
  ['renderInvTable', 'renderLiveTables', 'renderWatch', 'renderTopConstTable'].forEach(function (f) {
    if (typeof window[f] === 'function') { try { window[f](); } catch (e) { hush('chgmark', e); } }
  });
}
// 成本均價色：成本高於現價＝套牢（綠）、低於現價＝獲利（紅）、打平＝黃、無報價＝不上色
// 台股慣例紅漲綠跌；此處以「現價相對成本」的方向著色，與損益欄同向
//
// 「相等」的判準取畫面上看得到的兩位小數，不是浮點數相等。
// 2026-11-13 實例：00402A 成本 9.0368、現價 9.04，兩欄都顯示 9.04，
// 卻因為差了第三位小數的 0.0032 被判成「低於成本」而上紅條。
// 那 0.0032 不是方向，是四捨五入——畫面寫一樣就該是一樣。
function costLineClass(avg, price) {
  if (avg == null || price == null) return '';
  if (avg.toFixed(2) === price.toFixed(2)) return ' cost-even';   // 打平 → 黃
  return avg > price ? ' cost-under' : ' cost-over';              // 綠 / 紅
}

// 成本均價儲存格：左緣垂直色條，高度依「現價相對成本的落差%」填色
// 為何用對數刻度：實際落差橫跨 0%～280%（三個數量級），但半數持股集中在 4% 以內，
// 線性刻度會讓多數持股只剩看不見的細絲。滿格基準固定 300%，刻度才不會隨當日最大值浮動。
var COST_BAR_CAP = 300;
function costBarFill(avg, price) {
  if (avg == null || price == null || !avg) return null;
  var gap = Math.abs((price - avg) / avg * 100);
  var norm = Math.log1p(gap) / Math.log1p(COST_BAR_CAP);   // 0～1
  return Math.round((8 + Math.min(1, norm) * 80) * 10) / 10;  // 8%～88%，小落差也留可見短柱
}
function costCellHtml(avg, price, extraClass) {
  var cls = costLineClass(avg, price);
  var txt = (avg != null) ? avg.toFixed(2) : '—';
  if (!cls) return '<td class="num' + (extraClass || '') + '">' + txt + '</td>';
  var fill = costBarFill(avg, price);
  var gap = (price - avg) / avg * 100;
  var tip = '成本 ' + avg.toFixed(2) + '　現價 ' + price.toFixed(2) +
    '　落差 ' + (gap > 0 ? '+' : '') + gap.toFixed(2) + '%';
  return '<td class="num cost-bar' + cls + (extraClass || '') + '"' +
    (fill != null ? ' style="--fill:' + fill + '%"' : '') +
    ' title="' + tip + '">' + txt + '</td>';
}
function fmtMoney(v) { return '$' + Math.round(v).toLocaleString('zh-TW'); }

// ── 總覽合計（即時行情 / 持股庫存共用；每筆 tick 即時重算） ──
// 欄位：[含稅費/不含稅費 切換]（＋即時行情頁的 明細）| 總庫存 | 現值 | 原始成本 | 損益 | 今日
// true=含稅費（淨額）, false=不含稅費（毛額）；切換結果存本機，重新整理後維持
var TAX_MODE_LS = 'tax_mode_v1';
var _taxMode = (function () { try { return localStorage.getItem(TAX_MODE_LS) !== '0'; } catch (e) { return true; } })();
function toggleTaxMode() {
  _taxMode = !_taxMode;
  try { localStorage.setItem(TAX_MODE_LS, _taxMode ? '1' : '0'); } catch (e) {}
  renderSummaries();
  if (typeof renderInvTable === 'function' && document.getElementById('inv-tbody') && document.getElementById('inv-tbody').children.length) renderInvTable();
  if (typeof renderLiveTables === 'function' && document.getElementById('live-cols') && document.getElementById('live-cols').children.length) renderLiveTables();
}
// ── 盤中大盤指數（合計列最前面）──
// Shioaji 的指數合約：security_type IND、exchange TSE、code 001（發行量加權股價指數）。
// 合計列會跟著每筆報價重繪，不能每次都打 API → 快取 20 秒，過期才在背景重抓，
// 畫面一律讀快取，抓回來再觸發一次重繪。
var _twIdx = null, _twIdxAt = 0, _twIdxBusy = false;
var TW_IDX_TTL = 20000;
function _twseIdxFetch() {
  if (_twIdxBusy || Date.now() - _twIdxAt < TW_IDX_TTL) return;
  _twIdxBusy = true;
  fetch(API + '/api/v1/data/snapshots', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contracts: [{ security_type: 'IND', exchange: 'TSE', code: '001' }] })
  }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    var o = j && j[0];
    if (o && o.close) { _twIdx = { v: o.close, pct: o.change_rate, chg: o.change_price }; _twIdxAt = Date.now(); }
    _twIdxBusy = false;
    if (typeof renderSummaries === 'function') renderSummaries();
  }).catch(function () { _twIdxBusy = false; _twIdxAt = Date.now(); });
}
function _twseIdxHtml() {
  _twseIdxFetch();
  if (!_twIdx) return '';
  var cls = _twIdx.pct > 0 ? 'var(--up)' : (_twIdx.pct < 0 ? 'var(--down)' : 'var(--text3)');
  var arrow = _twIdx.pct > 0 ? '▲' : (_twIdx.pct < 0 ? '▼' : '');
  return sumPair('加權指數',
    _twIdx.v.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
    ' <span style="font-size:.9em">' + arrow + Math.abs(_twIdx.pct).toFixed(2) + '%</span>', cls);
}

// 全站共用的持股總計。頂欄、各頁合計列、抽屜「部位」都從這裡取。
// 以前頂欄的 _sumGross() 與 renderSummary() 裡是兩份幾乎一樣的程式碼，
// 改了一邊忘另一邊就會對不起來（2026-10-02 總現值少 1,405,500 就是這樣來的），
// 所以合成一份。
// 價格順序：即時報價 → 券商部位的 last_price → 不計入並回報檔數。
// 少一整筆的總額比沒有總額更糟，所以寧可用稍舊的價格，真的都沒有才標出來。
function portfolioTotals() {
  var grandTotal = 0, wsum = 0, wtotal = 0, totalShares = 0, noPx = 0, dayChg = 0, dayN = 0;
  var px = {};
  (_positions || []).forEach(function (p) { if (p.last_price != null) px[String(p.code)] = p.last_price; });
  Object.keys(_sharesMap || {}).forEach(function (code) {
    var sh = _sharesMap[code];
    if (!sh) return;
    totalShares += sh;
    var r = _rows[code], c = _contracts[code];
    var v = (r && r.close != null) ? r.close : (px[code] != null ? px[code] : null);
    if (v == null) { noPx++; return; }
    var val = v * sh;
    grandTotal += val;
    if (c && c.reference) {
      wsum += val * ((v - c.reference) / c.reference * 100);
      wtotal += val;
      // 今日變動金額＝（現價 － 昨收參考價）× 股數。除息當天參考價已是除息後價格，
      // 蒸發掉的息值不會被算成下跌。不套稅費：這是帳面變動，沒有賣出就沒有手續費與交易稅。
      dayChg += (v - c.reference) * sh;
      dayN++;
    }
  });
  // 出借股數與其現值（帳面現值＝總現值扣除出借部分，與券商帳面一致）。
  // 部分出借時只算 lentShares，不能把整檔 quantity 都當成借出。
  var lentShares = 0, lentGross = 0;
  (_positions || []).forEach(function (p) {
    if (!p.lent) return;
    var ls = p.lentShares != null ? p.lentShares : p.quantity;
    lentShares += ls;
    var r = _rows[String(p.code)];
    var lpx = (r && r.close != null) ? r.close : (p.last_price != null ? p.last_price : null);
    if (lpx != null) lentGross += lpx * ls;   // 與總現值同一套價格來源，否則帳面現值會被灌水
  });
  var curVal = Math.round(_taxMode ? grandTotal * 0.997735 : grandTotal);   // 含稅費淨額／毛額
  var lentVal = Math.round(_taxMode ? lentGross * 0.997735 : lentGross);
  var profit = _totalCost ? curVal - _totalCost : null;        // 資本損益＝現值 － 原始成本
  // 已領配息合計（僅目前仍持有的批次）。含息損益＝資本損益 ＋ 已領配息，
  // 頂欄的損益表以它為結論數字：投入、現值、已領配息三項相加得到的就是這個。
  var divSum = null;
  (_positions || []).forEach(function (p) {
    var d = (typeof invDivSum === 'function') ? invDivSum(String(p.code)) : null;
    if (d != null) divSum = (divSum || 0) + d;
  });
  var withDiv = (profit != null && divSum != null) ? profit + divSum : null;
  return {
    grandTotal: grandTotal, curVal: curVal, noPx: noPx, totalShares: totalShares,
    wpct: wtotal > 0 ? wsum / wtotal : null,
    dayChg: dayN ? Math.round(dayChg) : null, dayN: dayN,
    profit: profit,
    prate: (profit != null && _totalCost) ? profit / _totalCost * 100 : null,
    div: divSum, withDiv: withDiv,
    wrate: (withDiv != null && _totalCost) ? withDiv / _totalCost * 100 : null,
    lentShares: lentShares, lentVal: lentVal, bookVal: curVal - lentVal
  };
}

// 各頁合計列：只留「含稅費」切換、「明細」與點選四項。
// 損益表四項（原始成本／現值／已領配息／損益）＋今日 在頂欄常駐，
// 總庫存／借出／帳面現值／資本損益 在抽屜「部位」。
function renderSummary(targetId) {
  var el = document.getElementById(targetId);
  if (!el) return;
  var t = portfolioTotals();
  if (!t.grandTotal) { el.style.display = 'none'; return; }
  var toggleBtn = '<button class="btn-toggle" onclick="toggleTaxMode()">' + (_taxMode ? '含稅費' : '不含稅費') + '</button>';
  var detailBtn = (targetId === 'inv-summary') ? '' : '<button class="btn-detail" onclick="openInventory()">明細</button>';
  var cls2var = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--text3)' };
  // 點選損益加總：代號前圓點已標記（注意股，live_watch_v1）者的未實現損益合計。
  // 沿用 invMetrics 計算，與庫存表的「未實現損益」欄同基準（含/不含稅費隨切換）。
  // 點選現值比加總的分母沿用 _invTotalVal()（全部持股今日總現值，未扣稅費），
  // 與庫存表「現值比」欄同一基準，各列相加才等於這個合計。
  var pickSum = null, pickN = 0, pickCost = null, pickVal = null, pickWsum = 0, pickWtot = 0;
  var totValAll = (typeof _invTotalVal === 'function') ? _invTotalVal() : 0;
  if (typeof loadWatch === 'function' && typeof invMetrics === 'function') {
    var marked = loadWatch();
    (_positions || []).forEach(function (p) {
      if (!marked.has(String(p.code))) return;
      // 原始成本（與庫存表「原始成本」欄同基準）：券商均價只到小數第二位，
      // 乘回股數會有尾差，invOrigCost 逐筆加總且已還原配息
      pickCost = (pickCost || 0) + ((typeof invOrigCost === 'function') ? invOrigCost(p).cost : p.price * p.quantity);
      pickN++;
      var _r2 = _rows[String(p.code)];
      var _px2 = (_r2 && _r2.close != null) ? _r2.close : (p.last_price != null ? p.last_price : null);
      if (_px2 != null) pickVal = (pickVal || 0) + _px2 * p.quantity;   // 現值（同 _invTotalVal 基準）
      // 點選加權漲跌：與頂欄「漲跌幅％」同一套——以現值加權，不是各檔漲跌幅取平均。
      // 取平均會讓 1 張的那檔和 230 張的那檔一樣重，算出來的百分比不對應任何金額。
      var _c2 = _contracts[String(p.code)];
      if (_px2 != null && _c2 && _c2.reference) {
        var _v2 = _px2 * p.quantity;
        pickWsum += _v2 * ((_px2 - _c2.reference) / _c2.reference * 100);
        pickWtot += _v2;
      }
      var m = invMetrics(p);
      if (m.profit == null) return;
      pickSum = (pickSum || 0) + m.profit;
    });
  }
  el.style.display = '';
  // 今日變動只掛在持股庫存頁：即時行情頁每一列本來就有自己的今日漲跌，不再疊一個合計。
  // 名稱不用「今日損益」：交易帳務那個「今日損益」指的是今天成交的那幾筆，不是全持股的市值變動。
  var dayPair = (targetId !== 'inv-summary' || t.dayChg == null) ? '' :
    sumPair('今日變動',
      (t.dayChg >= 0 ? '+' : '') + t.dayChg.toLocaleString('zh-TW'),
      cls2var[colorClass(t.dayChg)],
      '全部持股（含借出）的當日市值變動＝Σ（現價 － 昨收參考價）× 股數' +
      (t.dayN ? '，計入 ' + t.dayN + ' 檔' : '') +
      '。除息日的參考價已除息，不會算成下跌。帳面變動不扣稅費。' +
      '與頂欄「今日」百分比分母不同（那個以現值加權），兩者相乘不會剛好相等。');
  el.innerHTML = '<div class="sum-line">' + toggleBtn + detailBtn + dayPair + _twseIdxHtml() +
    sumPair('點選成本加總' + (pickN ? '(' + pickN + ')' : ''),
      pickCost == null ? '—' : Math.round(pickCost).toLocaleString('zh-TW'),
      pickCost == null ? 'var(--text3)' : 'var(--accent2)') +   // 與頂欄「總現值」同色
    sumPair('點選損益加總' + (pickN ? '(' + pickN + ')' : ''),
      pickSum == null ? '—' : (pickSum >= 0 ? '+' : '') + Math.round(pickSum).toLocaleString('zh-TW'),
      pickSum == null ? 'var(--text3)' : cls2var[colorClass(pickSum)]) +
    sumPair('點選現值比加總' + (pickN ? '(' + pickN + ')' : ''),
      (pickVal == null || !totValAll) ? '—' : (pickVal / totValAll * 100).toFixed(2) + '%',
      (pickVal == null || !totValAll) ? 'var(--text3)' : 'var(--accent2)') +
    sumPair('點選加權漲跌' + (pickN ? '(' + pickN + ')' : ''),
      pickWtot > 0 ? fmtPct(pickWsum / pickWtot) : '—',
      pickWtot > 0 ? cls2var[colorClass(pickWsum / pickWtot)] : 'var(--text3)') +
    fxJpyPairHtml() +
    '</div>';
}

// 標籤＋數值一組，合計列與抽屜「部位」共用
function sumPair(label, val, colorStyle, tip) {
  return '<span class="sum-pair"' + (tip ? ' title="' + tip.replace(/"/g, '&quot;') + '"' : '') +
    '><span class="sum-plabel">' + label + '</span>' +
    '<span class="sum-pval"' + (colorStyle ? ' style="color:' + colorStyle + '"' : '') + '>' + val + '</span></span>';
}

// 頂欄常駐損益表：原始成本／現值／已領配息／損益（＝前三項相加）＋今日漲跌，全站可見。
// 其餘部位數字（資本損益、總庫存、借出、帳面現值、合計待交割）在抽屜「部位」，
// 那些盤中不跳，不需要一直佔著版面。
function renderTopbarTotals() {
  var el = document.getElementById('topbar-totals');
  var btn = document.getElementById('dw-btn');
  var pbtn = document.getElementById('pv-btn');
  if (!el) return;
  var hide = function (keepBtns) {
    el.innerHTML = '';
    if (keepBtns) return;                        // 只收損益表，按鈕留著
    if (btn) btn.hidden = true;
    if (pbtn) pbtn.hidden = true;
    if (_dwOpen) { _dwOpen = false; renderDrawer(); }
    if (typeof _pvOpen !== 'undefined' && _pvOpen) { _pvOpen = false; if (typeof pvRender === 'function') pvRender(); }
  };
  // 加減碼報告頁：損益表讓位給台指期徽章，但三顆按鈕留著——
  // 只剩「記事」一顆會讓人以為別的功能壞了。
  if (_curView === 'risk' && _sharesMap && Object.keys(_sharesMap).length) {
    hide(true);
    if (btn) { btn.hidden = false; btn.textContent = (_dwOpen ? '▴' : '▾') + ' 總覽'; btn.className = 'dw-btn' + (_dwOpen ? ' on' : ''); }
    if (pbtn) { pbtn.hidden = false; pbtn.textContent = ((typeof _pvOpen !== 'undefined' && _pvOpen) ? '▴' : '▾') + ' 走勢'; pbtn.className = 'dw-btn' + ((typeof _pvOpen !== 'undefined' && _pvOpen) ? ' on' : ''); }
    renderDrawer();
    return;
  }
  if (_curView === 'risk') { hide(); return; }
  if (!_sharesMap || !Object.keys(_sharesMap).length) { hide(); return; }
  var t = portfolioTotals();
  if (!t.grandTotal) { hide(); return; }
  var noPxTag = t.noPx ? '<span class="sum-nopx" title="這幾檔連券商的參考價都沒有，未計入總現值">' +
    '（' + t.noPx + ' 檔無報價）</span>' : '';
  var cvar = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--text3)' };
  var pcls = t.withDiv == null ? 'flat' : colorClass(t.withDiv);
  var wcls = t.wpct == null ? 'flat' : colorClass(t.wpct);
  var tt = function (lb, v, c, cls) {
    return '<span class="tt' + (cls ? ' ' + cls : '') + '"><span class="tt-lb">' + lb + '</span><span class="tt-v" style="color:' + c + '">' + v + '</span></span>';
  };
  // 損益表四項：投入、現值、已領配息、損益（前三項加得起來就是第四項）。
  // 第五項「今日」是當日漲跌，與前面的累計不同期間，標籤寫明以免混讀。
  var pl = t.withDiv == null ? '—'
    : (t.withDiv >= 0 ? '+' : '') + t.withDiv.toLocaleString('zh-TW') +
      (t.wrate == null ? '' : '<span class="tt-sub">(' + (t.wrate > 0 ? '+' : '') + t.wrate.toFixed(2) + '%)</span>');
  el.innerHTML =
    tt('原始成本', _totalCost ? _totalCost.toLocaleString('zh-TW') : '—', 'var(--text2)', 'tt-cost') +
    tt('現值(含借)', t.curVal.toLocaleString('zh-TW') + noPxTag, 'var(--accent2)') +
    // 窄視窗時收起來：它是累計值、盤中不跳，是這五項裡最不急著看的
    tt('已領息', t.div == null ? '—' : t.div.toLocaleString('zh-TW'), 'var(--text2)', 'tt-div') +
    tt('損益', pl, cvar[pcls]) +
    tt('今日', t.wpct == null ? '—' : fmtPct(t.wpct), cvar[wcls]);
  if (btn) {
    btn.hidden = false;
    btn.textContent = (_dwOpen ? '▴' : '▾') + ' 總覽';
    btn.className = 'dw-btn' + (_dwOpen ? ' on' : '');
  }
  if (pbtn) {
    pbtn.hidden = false;
    pbtn.textContent = ((typeof _pvOpen !== 'undefined' && _pvOpen) ? '▴' : '▾') + ' 走勢';
    pbtn.className = 'dw-btn' + ((typeof _pvOpen !== 'undefined' && _pvOpen) ? ' on' : '');
  }
  renderDrawer();
}

// ── 頂欄抽屜：部位與配置 ──
// 刻意不記狀態：每次進頁都是收起，抽屜是臨時查看，不是常駐資訊。
var _dwOpen = false;

// ── 頂欄六個浮動面板的共同行為 ──
//
// 總覽、走勢、記事、警示、提醒、安燈。兩件事以前都只做了一半：
//   點外面關掉：只認得總覽與走勢（寫死的名單），記事、警示、提醒從來沒接上去，
//     安燈又自己另寫了一份一樣的。2026-12-08 逐個實測確認過。
//   一次只開一個：記事打開會關掉總覽與走勢，反過來不會；警示與提醒只互相關，
//     跟另外四個不相干。最多同時疊三層。
// 改成一張表，兩件事都從這裡走。將來新增面板只要加一列。
var DW_PANELS = [
  { k: 'dw', box: '#dw', btn: '#dw-btn',
    open: function () { return !!_dwOpen; },
    close: function () { _dwOpen = false; renderTopbarTotals(); } },
  { k: 'pv', box: '#pv', btn: '#pv-btn',
    open: function () { return typeof _pvOpen !== 'undefined' && !!_pvOpen; },
    close: function () { if (typeof pvClose === 'function') pvClose(); } },
  { k: 'nt', box: '#nt', btn: '#nt-btn',
    open: function () { return typeof _ntOpen !== 'undefined' && !!_ntOpen; },
    close: function () { if (typeof ntClose === 'function') ntClose(); } },
  { k: 'pa', box: '#pa-pop', btn: '#pa-btn',
    open: function () { return typeof _paOpen !== 'undefined' && !!_paOpen; },
    close: function () { if (typeof paToggle === 'function') paToggle(); } },
  { k: 'rm', box: '#rm-pop', btn: '#rm-btn',
    open: function () { return typeof _rmOpen !== 'undefined' && !!_rmOpen; },
    close: function () { if (typeof rmToggle === 'function') rmToggle(); } },
  { k: 'hush', box: '#hush-panel', btn: '#hush-lamp',
    open: function () { return typeof _hushOpen !== 'undefined' && !!_hushOpen; },
    close: function () { if (typeof hushClose === 'function') hushClose(); } }
];
function _dwIsOpen(p) { try { return !!p.open(); } catch (e) { return false; } }
function _dwDoClose(p) { try { p.close(); } catch (e) { hush('stream', e); } }
// 一次只開一個：某一個要打開時，先把其餘五個關掉。
// 關的那幾個走各自的 close，所以該重畫的、該取消訂閱的都照原本的路跑。
function dwCloseOthers(k) {
  DW_PANELS.forEach(function (p) { if (p.k !== k && _dwIsOpen(p)) _dwDoClose(p); });
}
// 點面板以外的地方就關掉。面板是浮在內容上的臨時視窗，
// 看完要回去操作下面的表格，本來就得先關掉它。
//
// 用捕獲階段（第三個參數 true），不是冒泡：
//   頁籤（走勢／管制圖）、重算鈕這些 inline onclick 會就地重畫整個面板，
//   等冒泡上來時 event.target 已經從 DOM 拆掉，closest('#pv') 一律回 null，
//   會被誤判成「點在面板外」而關掉。捕獲階段跑在 inline onclick 之前，節點還在。
//
// 自己那顆開關按鈕要排除：交給按鈕自己的 toggle 處理，
// 這裡先關掉的話會一開一關互相抵消，按鈕等於失效。
document.addEventListener('click', function (ev) {
  var t = ev.target;
  if (!t || !t.closest) return;
  DW_PANELS.forEach(function (p) {
    if (!_dwIsOpen(p)) return;
    if (t.closest(p.box) || t.closest(p.btn)) return;
    _dwDoClose(p);
  });
}, true);
function toggleDrawer() {
  _dwOpen = !_dwOpen;
  if (_dwOpen) dwCloseOthers('dw');          // 一次只開一個，名單在 DW_PANELS
  renderTopbarTotals();
  // 盤勢是展開時才抓（11 個請求，10 分鐘快取），不在每頁載入時先打一輪
  if (_dwOpen && typeof ensureMacro === 'function') {
    ensureMacro().then(renderDrawerMacro).catch(function (e) { console.warn('[盤勢]', e); });
  }
}
// 只換盤勢那一列：抽屜其他部分跟著行情 tick 重繪，盤勢不該跟著跑
function renderDrawerMacro() {
  if (typeof _dwTab !== 'undefined' && _dwTab === 'pos') return;   // 部位頁沒有盤勢容器
  var m = document.getElementById('dw-macro');
  if (m && typeof macroDrawerHtml === 'function') m.innerHTML = macroDrawerHtml();
  var a = document.getElementById('dw-macro-at');
  if (a && typeof macroFetchHtml === 'function') a.innerHTML = macroFetchHtml();
}
var _dwTab = (function () {
  try { var v = localStorage.getItem('dw_tab_v1'); return v === 'pos' ? 'pos' : 'mkt'; } catch (e) { return 'mkt'; }
})();
function dwTab(k) {
  _dwTab = (k === 'pos') ? 'pos' : 'mkt';
  try { localStorage.setItem('dw_tab_v1', _dwTab); } catch (e) {}
  renderDrawer();
}
function renderDrawer() {
  var d = document.getElementById('dw');
  if (!d) return;
  // 盤中每一筆 tick 都會重畫這個抽屜。原本這裡要先檢查帳戶餘額輸入框有沒有焦點，
  // 有就整張不重畫，否則 innerHTML 一換就把游標丟了，一個字都打不進去。
  // 那一格搬走之後抽屜裡沒有任何能打字的欄位，檢查可以省掉。
  // 之後要在抽屜裡放輸入框的話，這個坑要重新擋一次。
  d.hidden = !_dwOpen;
  if (!_dwOpen) { d.innerHTML = ''; return; }   // 收起時不留 DOM，盤中不跟著重繪
  var t = portfolioTotals();
  var cvar = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--text3)' };
  // 兩個頁籤而不是上下三段：盤勢格全擠在一排時每格的圖只有 26px 高，
  // 橫軸改成時間刻度之後更需要寬度才看得出「還剩多少」。
  // 部位與配置移到第二頁，第一頁的格子就放得下。
  var h = '<button class="dw-close" onclick="toggleDrawer()" title="收起">✕</button>';
  h += '<div class="dw-tabs">' +
    '<button class="dw-tab' + (_dwTab === 'pos' ? '' : ' on') + '" onclick="dwTab(\'mkt\')">盤勢</button>' +
    '<button class="dw-tab' + (_dwTab === 'pos' ? ' on' : '') + '" onclick="dwTab(\'pos\')">部位與配置</button>' +
    '<span id="dw-macro-at">' + (typeof macroFetchHtml === 'function' ? macroFetchHtml() : '') + '</span></div>';
  if (_dwTab !== 'pos') {
    h += '<div id="dw-macro" class="macro-row">' +
      (typeof macroDrawerHtml === 'function' ? macroDrawerHtml() : '') + '</div>';
    d.innerHTML = h;
    return;
  }
  h += '<div class="dw-sec">部位</div><div class="dw-row">' +
    sumPair('資本損益(不含配息)', t.profit == null ? '—'
      : (t.profit >= 0 ? '+' : '') + t.profit.toLocaleString('zh-TW') +
        (t.prate == null ? '' : '（' + (t.prate > 0 ? '+' : '') + t.prate.toFixed(2) + '%）'),
      t.profit == null ? 'var(--text3)' : (t.profit >= 0 ? 'var(--up)' : 'var(--down)')) +
    sumPair('總庫存(含借出)', t.totalShares.toLocaleString('zh-TW'), '') +
    sumPair('借出', t.lentShares.toLocaleString('zh-TW') + ' 股', 'var(--text2)') +
    sumPair('帳面現值', t.bookVal.toLocaleString('zh-TW'), 'var(--text2)') +
    // 合計待交割（T／T+1／T+2 應收付合計；正＝應收紅、負＝應付綠）。
    // 過了交割日當天 10:00 那筆已扣款，不計入；10:00 前仍計入。
    // 各日明細見交易資訊「台幣交割」。
    (typeof _settleTot !== 'undefined' && _settleTot != null
      ? sumPair('合計待交割', (_settleTot > 0 ? '+' : '') + _settleTot.toLocaleString('zh-TW'),
                cvar[colorClass(_settleTot)])
      : '') +
    // 帳戶餘額與交割後餘額不放這裡。2026-11-24 整格搬到交易資訊「台幣交割」：
    // 那邊第一列本來就有同一個數字，旁邊寫著它是哪一天的、是對過銀行的還是系統推的，
    // 改完底下整條推算線立刻跟著重算。這裡只有一格，填完看不出填到哪一天去，
    // 而且這裡的「交割後餘額」沒算預計進出，跟那條線的尾數是兩個數字。
    // 這一頁的定位是掃一眼，不是維護資料。
    '</div>';
  h += '<div class="dw-sec">配置</div><div id="dw-cats"></div>';
  d.innerHTML = h;
  var cat = document.getElementById('dw-cats');
  if (cat && typeof renderInvCats === 'function') renderInvCats(cat, true);
}

function renderSummaries() {
  renderSummary('stream-summary');
  renderSummary('inv-summary');
  renderSummary('live-summary');
  renderTopbarTotals();
}

// ── 即時行情卡片 ──
function renderCard(code) {
  var r = _rows[code], c = _contracts[code];
  var el = document.getElementById('scard-' + code);
  if (!el || !r || !c) return;
  var chg = (r.close != null && c.reference) ? r.close - c.reference : null;
  var pct = (chg != null && c.reference) ? chg / c.reference * 100 : null;
  var cls = chg == null ? 'flat' : colorClass(chg);
  var lim = limitState(code, r.close);            // 漲跌停：卡片下半部變紅/綠
  el.classList.toggle('lim-up', lim === 'up');
  el.classList.toggle('lim-down', lim === 'down');
  el.innerHTML =
    '<div class="scard-head"><span class="scard-code">' + code + '</span>' +
      '<span class="scard-name">' + (c.name || '') + '</span></div>' +
    '<div class="scard-priceline">' +
      '<span class="scard-price ' + cls + '">' + (r.close != null ? r.close.toFixed(2) : '—') + '</span>' +
      '<span class="scard-chg ' + cls + '">' +
        (chg == null ? '—' : ((chg > 0 ? '+' : '') + chg.toFixed(2) + '　' + fmtPct(pct))) + '</span>' +
    '</div>' +
    '<div class="scard-sub">' +
      '<span>總量 ' + (r.total_volume != null ? r.total_volume.toLocaleString() : '—') + '</span>' +
      '<span>昨收 ' + (c.reference != null ? c.reference : '—') + '</span>' +
      '<span>' + (r.time || '—') + '</span>' +
    '</div>';
}

function flashCard(code, dir) {
  var el = document.getElementById('scard-' + code);
  if (!el) return;
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth; // 重觸發動畫
  el.classList.add(dir > 0 ? 'flash-up' : 'flash-down');
}

// ── SSE 接收（全畫面共用一條連線） ──
// ── tick 補價（watchdog）──
// 實測：server 重啟後，個別代號的 tick 不再推送（重新訂閱回 success、重開 SSE 也沒用），
// 其他代號正常，快照卻查得到成交量持續增加（2026-09-16：00984D 停在 11:03，快照已到 11:22）。
// 推送端的問題客戶端修不了 → 盤中每 30 秒檢查，超過 90 秒沒 tick 的檔以快照補價，
// 價格就不會整段時間停在舊值。快照一次可帶多檔，成本低。
var _tickWatchTimer = null;
var TICK_STALE_MS = 90000;
function _twOpen() {           // 台股盤中（週一~五 09:00–13:35 台灣時間）
  var d = new Date(Date.now() + 8 * 3600000);
  var wd = d.getUTCDay(); if (wd === 0 || wd === 6) return false;
  var m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return m >= 9 * 60 && m <= 13 * 60 + 35;
}
function _tickAgeMs(code) {
  var t = _rows[code] && _rows[code].time;                 // 'HH:MM:SS'（台北）
  if (!t) return Infinity;
  var d = new Date(Date.now() + 8 * 3600000);
  var nowSec = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  var p = t.split(':');
  var tickSec = (+p[0]) * 3600 + (+p[1]) * 60 + (+p[2] || 0);
  return Math.max(0, nowSec - tickSec) * 1000;
}
async function _tickWatchOnce(force) {
  if (!_twOpen() || (document.hidden && !force)) return;
  var stale = Object.keys(_contracts).filter(function (c) { return _tickAgeMs(c) > TICK_STALE_MS; });
  if (!stale.length) return;
  try {
    var snaps = await fetchSnapshots(stale.map(function (c) { return _contracts[c]; }));
    var changed = [];
    (snaps || []).forEach(function (sn) {
      var code = sn.code, cur = _rows[code];
      var t = (sn.datetime || '').slice(11, 19);
      if (!cur || (cur.close === sn.close && cur.total_volume === sn.total_volume)) return;
      _rows[code] = { close: sn.close, total_volume: sn.total_volume, time: t };
      changed.push(code);
    });
    if (!changed.length) return;
    console.log('[tick watchdog] 快照補價：' + changed.join('、'));
    changed.forEach(function (code) {
      if (typeof renderCard === 'function') renderCard(code);
      if (typeof renderInvRow === 'function') renderInvRow(code);
      if (typeof renderLiveRow === 'function') renderLiveRow(code);
      if (typeof renderTopConstRow === 'function') renderTopConstRow(code);
      if (typeof renderWatchRow === 'function') renderWatchRow(code);
      if (typeof ovPxRow === 'function') ovPxRow(code);
      if (typeof ltOnTick === 'function') ltOnTick();
      if (typeof swlOnTick === 'function') swlOnTick(code);
    });
    renderSummaries();
  } catch (e) { console.warn('[tick watchdog]', e); }
}
function _tickWatchStart() {
  if (_tickWatchTimer) return;
  _tickWatchTimer = setInterval(function () { _tickWatchOnce(); }, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) _tickWatchOnce(); });
  _tickWatchOnce(true);
}


// ── 背景分頁放掉推送連線 ＆ 分頁數看板 ──
//
// 瀏覽器對同一個網站最多只開 6 條連線。這個頁面每個分頁長期占住 2 條在接收推送
// （逐筆行情、委託事件），開線圖的五檔再加 1 條。開到第 3 個分頁，6 條就被推送吃光，
// 之後任何查詢都排不到連線，會一直等到逾時為止，看起來像整頁壞掉。
// 2026-12-09 13:41 伺服器紀錄實證：重啟後瞬間建立 6 條推送連線
// （4 條委託事件、2 條逐筆行情），等於當時開著 4 個分頁，名額 100% 被占滿。
//
// 兩道處理：
// 一、分頁切到背景超過 30 秒就關掉它的兩條推送，切回來再接，順手補一次快照。
//     看不到的分頁不需要即時價格，名額讓給正在看的那一個。
// 二、分頁數超過 2 個就在頂欄標出來。第一道能回收背景分頁，但同時攤開兩個視窗
//     並排看的時候兩邊都是前景，收不回來，那時要讓人知道為什麼會慢。
//
// 線圖的五檔不在這裡回收：它只在你打開那個面板時存在，而面板打開就表示你正在看。
var SSE_IDLE_MS = 30000;
var TAB_SOFT_MAX = 2;
var _sseIdleTimer = null, _sseParked = false, _sseParkTick = false, _sseParkOrder = false;
function _ssePark() {
  if (_sseParked) return;
  _sseParkTick = !!_es;
  _sseParkOrder = !!_orderEs;
  if (!_sseParkTick && !_sseParkOrder) return;
  if (_es) { _es.close(); _es = null; }
  if (_orderEs) { _orderEs.close(); _orderEs = null; }
  _sseParked = true;
  var info = document.getElementById('stream-info');
  if (info) info.textContent = '分頁在背景，已放開行情連線';
}
function _sseResume() {
  if (!_sseParked) return;
  _sseParked = false;
  if (_sseParkTick && typeof openSSE === 'function') openSSE();
  if (_sseParkOrder && typeof openOrderEvents === 'function') openOrderEvents();
  // 暫停期間漏掉的價格用快照補回來，不然畫面會停在離開前那一刻
  if (typeof _tickWatchOnce === 'function') _tickWatchOnce(true);
}
function sseIdleStart() {
  document.addEventListener('visibilitychange', function () {
    clearTimeout(_sseIdleTimer);
    if (document.hidden) _sseIdleTimer = setTimeout(_ssePark, SSE_IDLE_MS);
    else _sseResume();
  });
}

var _tabId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);
var _tabSeen = {}, _tabCh = null;
function tabCount() { return 1 + Object.keys(_tabSeen).length; }
function _tabPaint() {
  var el = document.getElementById('tab-warn');
  if (!el) return;
  var n = tabCount();
  if (n <= TAB_SOFT_MAX) { el.hidden = true; el.textContent = ''; el.removeAttribute('title'); return; }
  el.hidden = false;
  el.textContent = '▲ 分頁 ' + n + ' 個';
  el.setAttribute('title',
    '同時開著 ' + n + ' 個本站分頁。' + String.fromCharCode(10) +
    '瀏覽器對同一個網站最多開 6 條連線，每個分頁的即時行情固定占 2 條，' + String.fromCharCode(10) +
    '開到第 3 個就把名額用完，之後查詢排不到連線，會一直等到逾時。' + String.fromCharCode(10) +
    '切到背景超過 30 秒的分頁會自動放開連線；兩個視窗並排同時看的時候收不回來。' + String.fromCharCode(10) +
    '建議只留 1 個分頁。');
}
function tabWatchStart() {
  if (_tabCh || typeof BroadcastChannel !== 'function') { _tabPaint(); return; }
  try { _tabCh = new BroadcastChannel('stockweb-tabs'); } catch (e) { return; }
  _tabCh.onmessage = function (ev) {
    var d = ev.data || {};
    if (!d.id || d.id === _tabId) return;
    if (d.t === 'bye') { delete _tabSeen[d.id]; }
    else {
      _tabSeen[d.id] = Date.now();
      if (d.t === 'hello') { try { _tabCh.postMessage({ t: 'here', id: _tabId }); } catch (e) {} }
    }
    _tabPaint();
  };
  window.addEventListener('pagehide', function () {
    try { _tabCh.postMessage({ t: 'bye', id: _tabId }); } catch (e) {}
  });
  // 每 10 秒點名一次：關掉的分頁 25 秒內自然從名單消失，不必靠它自己道別
  setInterval(function () {
    var now = Date.now();
    Object.keys(_tabSeen).forEach(function (k) { if (now - _tabSeen[k] > 25000) delete _tabSeen[k]; });
    try { _tabCh.postMessage({ t: 'hello', id: _tabId }); } catch (e) {}
    _tabPaint();
  }, 10000);
  try { _tabCh.postMessage({ t: 'hello', id: _tabId }); } catch (e) {}
  _tabPaint();
}
window.addEventListener('load', function () { sseIdleStart(); tabWatchStart(); });

function openSSE() {
  if (_es) { _es.close(); _es = null; }
  _es = new EventSource(API + '/api/v1/stream/data/tick_stk');
  _es.addEventListener('tick_stk', function (ev) {
    try {
      var t = JSON.parse(ev.data);
      if (t.simtrade || t.intraday_odd) return; // 排除試撮與零股
      var code = t.code;
      var prev = _rows[code] ? _rows[code].close : null;
      var close = parseFloat(t.close);
      _rows[code] = { close: close, total_volume: t.total_volume, time: (t.time || '').slice(0, 8) };
      renderCard(code);
      renderSummaries();
      if (typeof renderInvRow === 'function') renderInvRow(code);
      if (typeof renderLiveRow === 'function') renderLiveRow(code);
      if (typeof renderTopConstRow === 'function') renderTopConstRow(code);
      if (typeof renderWatchRow === 'function') renderWatchRow(code);
      if (typeof ovPxRow === 'function') ovPxRow(code);
      if (typeof ltOnTick === 'function') ltOnTick();
      if (typeof swlOnTick === 'function') swlOnTick(code);
      if (prev != null && close !== prev) flashCard(code, close > prev ? 1 : -1);
    } catch (e) { hush('stream', e, 2); }
  });
  _es.onerror = function () {
    var info = document.getElementById('stream-info');
    if (info) info.textContent = '串流中斷，自動重連中…';
  };
  _es.onopen = function () {
    var info = document.getElementById('stream-info');
    if (info) info.textContent = '已連線｜' + Object.keys(_contracts).length + ' 檔訂閱中';
  };
}

// ── 即時行情畫面 ──
async function startStream() {
  var errEl = document.getElementById('stream-error');
  var grid = document.getElementById('stream-grid');
  var info = document.getElementById('stream-info');
  errEl.style.display = 'none';

  if (!(await checkServer())) {
    errEl.style.display = 'block';
    errEl.innerHTML = serverDownHtml();
    return;
  }
  try {
    await ensureFeed(function (msg) { info.textContent = msg; });
  } catch (e) {
    errEl.style.display = 'block';
    errEl.textContent = e.message;
    return;
  }
  // 其他主要成分股：持股 ETF 台股成分股中曝險前 N（排除已持有），另行訂閱、離開退訂
  var others = [];
  try {
    if (typeof initConstituents === 'function') await initConstituents();
    if (typeof computeTopConst === 'function') {
      var own = {}; (_positions || []).forEach(function (p) { own[String(p.code)] = true; });
      others = computeTopConst(STREAM_OTHER_N).filter(function (r) { return !own[r.code]; }).map(function (r) { return r.code; });
    }
  } catch (e) { console.warn('[stream others]', e); }
  // 補合約/快照/訂閱
  for (var i = 0; i < others.length; i++) {
    var oc = others[i];
    if (!_contracts[oc]) { try { _contracts[oc] = await fetchContract(oc); } catch (e) { hush('stream', e); } }
    if (!_rows[oc]) _rows[oc] = { close: null, total_volume: null, time: '' };
  }
  try {
    var snaps = await fetchSnapshots(others.map(function (c) { return _contracts[c]; }).filter(Boolean));
    snaps.forEach(function (s) { _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) }; });
  } catch (e) { hush('stream', e); }
  _streamOtherSubbed = [];
  for (var k = 0; k < others.length; k++) {
    var c2 = _contracts[others[k]];
    if (c2) { try { await subscribeTick(c2); _streamOtherSubbed.push(others[k]); } catch (e) { hush('stream', e); } }
  }

  // 兩段結構：上＝現有持股、下＝其他主要成分股，各依代碼排序
  var byCode = function (a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true }); };
  var holdCodes = (_positions || []).map(function (p) { return String(p.code); }).sort(byCode);
  others.sort(byCode);
  var card = function (code) { return '<div class="scard" id="scard-' + code + '" title="點看線圖" onclick="openChartPop(\'' + code + '\')"></div>'; };
  var html = '<div class="sub-title">現有持股（' + holdCodes.length + '）</div>' +
    '<div class="scard-grid">' + holdCodes.map(card).join('') + '</div>';
  if (others.length) {
    html += '<div class="scard-divider"></div>' +
      '<div class="sub-title">其他主要成分股（' + others.length + '，依曝險）</div>' +
      '<div class="scard-grid">' + others.map(card).join('') + '</div>';
  }
  grid.innerHTML = html;
  holdCodes.concat(others).forEach(function (code) { renderCard(code); });
  renderSummaries();
  info.textContent = '已連線｜持股 ' + holdCodes.length + ' 檔' + (others.length ? '＋成分 ' + others.length + ' 檔' : '');
}

// 離開即時行情：退訂本畫面新訂閱的成分股（歸還 200 檔訂閱額度）
var _streamOtherSubbed = [];
function stopStreamOthers() {
  (_streamOtherSubbed || []).forEach(function (code) {
    var c = _contracts[code]; if (!c) return;
    fetch(API + '/api/v1/stream/unsubscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ security_type: 'STK', exchange: c.exchange, code: code, quote_type: 'Tick' })
    }).catch(function (e) { hush('stream', e); });
  });
  _streamOtherSubbed = [];
}

// 開機：檢查服務狀態；由使用者點卡片進入功能
checkServer();
