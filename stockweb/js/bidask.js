// 股利總管 Web — 買賣掛單（BidAsk）訂閱共用層
//
// 為什麼要這一層：持股庫存要的是「每一檔的買一、賣一」，線圖的五檔頁籤要的是
// 「單一檔的完整五檔」，兩邊訂的是同一種推送。各訂各的會出兩個問題：
//   一、同一個端點開兩條 EventSource，等於多占一條瀏覽器連線。同一個網站最多 6 條，
//       這一頁長期已經占住兩條（逐筆行情、委託事件）。連線占滿的後果見 broker.js
//       開頭那段：訂閱送不出去，整頁看起來像當掉。
//   二、線圖離開五檔頁籤時會退訂那一檔。庫存頁同一檔的買賣價會跟著停住，
//       畫面上看不出原因，像是壞了。
// 所以訂閱改成記次數：誰要誰登記，沒有人要了才真的送退訂。

var _baMap = {};        // code → { b, a, ts }：買一、賣一與收到的時間
var _baWant = {};       // owner → { code: 1 }：各自要哪幾檔
var _baRef = {};        // code → 幾個人要
var _baCb = {};         // owner → 收到推送時要重畫什麼
var _baEs = null;

function baGet(code) { return _baMap[String(code)] || null; }

// 註冊重畫函式。推送進來時逐一呼叫，各自決定要畫哪裡。
function baOn(owner, fn) { _baCb[owner] = fn; }

function _baEx(code) { return ((typeof _contracts !== 'undefined' && _contracts[code]) || {}).exchange || 'TSE'; }

function _baSend(path, code) {
  return fetch(API + '/api/v1/stream/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ security_type: 'STK', exchange: _baEx(code), code: code, quote_type: 'BidAsk' })
  }).catch(function (e) { if (typeof hush === 'function') hush('bidask', e); });
}

function _baOpen() {
  if (_baEs) return;
  _baEs = new EventSource(API + '/api/v1/stream/data/bidask_stk');
  _baEs.addEventListener('bidask_stk', function (ev) {
    try {
      var d = JSON.parse(ev.data);
      if (d.simtrade || d.intraday_odd) return;        // 試撮與零股不是真的掛單
      var bp = d.bid_price || [], ap = d.ask_price || [];
      // 買一、賣一取第一檔。漲跌停鎖住時那一檔可能是 0（市價單排隊或根本沒單），
      // 0 不是價格，當成沒有。判斷寫在這裡，畫面那邊只管有沒有值。
      var b = parseFloat(bp[0]), a = parseFloat(ap[0]);
      _baMap[d.code] = { b: (b > 0 ? b : null), a: (a > 0 ? a : null), ts: Date.now(), raw: d };
      Object.keys(_baCb).forEach(function (k) { try { _baCb[k](d.code, d); } catch (e) { if (typeof hush === 'function') hush('bidask', e, 2); } });
    } catch (e) { if (typeof hush === 'function') hush('bidask', e, 2); }
  });
}

function _baClose() { if (_baEs) { _baEs.close(); _baEs = null; } }

// 先用快照把值填進去：推送要等下一筆掛單異動才會來，收盤後更是整天都不會來。
// 快照裡本來就有買一、賣一，不另外多打一支 API。
async function _baSeed(codes) {
  if (!codes.length || typeof fetchSnapshots !== 'function') return;
  try {
    var cs = codes.map(function (c) { return (typeof _contracts !== 'undefined' && _contracts[c]) || { exchange: 'TSE', code: c }; });
    var sn = await fetchSnapshots(cs);
    (sn || []).forEach(function (s) {
      var old = _baMap[s.code];
      if (old && old.ts) return;                       // 已經有推送來過就不要用快照蓋掉
      var b = parseFloat(s.buy_price), a = parseFloat(s.sell_price);
      _baMap[s.code] = { b: (b > 0 ? b : null), a: (a > 0 ? a : null), ts: 0 };
    });
    Object.keys(_baCb).forEach(function (k) {
      codes.forEach(function (c) { try { _baCb[k](c, null); } catch (e) {} });
    });
  } catch (e) { if (typeof hush === 'function') hush('bidask', e); }
}

// 某一方要哪幾檔。傳空陣列等於這一方不要了。
function baWant(owner, codes) {
  var next = {};
  (codes || []).forEach(function (c) { next[String(c)] = 1; });
  var prev = _baWant[owner] || {};
  var add = [], del = [];
  Object.keys(next).forEach(function (c) {
    if (prev[c]) return;
    _baRef[c] = (_baRef[c] || 0) + 1;
    if (_baRef[c] === 1) add.push(c);                  // 本來沒人要，現在才真的去訂
  });
  Object.keys(prev).forEach(function (c) {
    if (next[c]) return;
    _baRef[c] = (_baRef[c] || 1) - 1;
    if (_baRef[c] <= 0) { delete _baRef[c]; del.push(c); }
  });
  _baWant[owner] = next;
  if (Object.keys(_baRef).length) _baOpen();
  add.forEach(function (c) { _baSend('subscribe', c); });
  del.forEach(function (c) { _baSend('unsubscribe', c); });
  if (add.length) _baSeed(add);
  if (!Object.keys(_baRef).length) _baClose();         // 一檔都沒人要了，連線也收起來
}

// 目前訂了幾檔。行情訂閱額度上限 200 檔，逐筆那邊已經用掉持股檔數，這裡要再加一份。
function baCount() { return Object.keys(_baRef).length; }
