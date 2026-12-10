// 股利總管 Web — 被吞掉的錯誤：集中記錄，出口是頂欄那顆燈
//
// 為什麼需要這個：
//   全站有兩百多處 catch 把錯誤整個吞掉，畫面與 console 都沒有任何痕跡。
//   2026-11-06 查到的五檔 bug 就是這樣藏了兩週：推送一到就丟 ReferenceError，
//   被空 catch 接走，畫面永遠停在「等待五檔推送…」，看起來像還沒來而不是壞了。
//
// 為什麼出口是燈不是 console：
//   這是每天在用的工具，不會開著開發者工具。訊息要出現在看得到的地方才有用。
//
// 燈號語意（安燈）：
//   不亮 — 這次開頁沒有任何東西被吞掉
//   黃   — 有東西失敗，但畫面還能用（某個數字少一塊，表格照常顯示）
//   紅   — 有東西失敗到畫面是錯的或會停住
//
// 刻意不記的：localStorage／sessionStorage 的存取失敗。隱私視窗、配額滿、
//   被封鎖時必然丟錯，而程式本來就設計成「沒有儲存也照常跑」，那是支援的狀態
//   不是錯誤。記了只會讓燈一直黃，真有事反而被淹掉。

var HUSH_MAX = 200;          // 最多保留幾種錯誤（同一種只佔一列，重複只加次數）
var _hushLog = [];           // { key, seq, ts, tag, msg, lv, n }
var _hushSeq = 0;            // 面板排序用。同一秒內好幾筆時 ts 分不出先後，要靠序號
var _hushOpen = false;

// tag → 畫面上的功能名。使用者認得的是導覽列那些字，不是檔名。
var HUSH_NAME = {
  stream: '即時行情', live: '即時持股', inventory: '持股庫存', 'cost-override': '持股庫存',
  'dividend-est': '股利估算', 'div-meta': '配息資料', 'div-mix': '配息資料',
  divnav: '配息資料', refill: '配息資料', txinfo: '交易資訊', trades: '交易資訊',
  trend: '趨勢評估', signals: '籌碼淨值', 'nav-premium': '籌碼淨值', 'nav-usage': '籌碼淨值',
  alerts: '停損停利', news: '新聞情勢', digest: '新聞情勢',
  'risk-score': '加減碼報告', 'swap-scan': '加減碼報告', swap: '加減碼報告',
  topconst: '成分股曝險', constituents: '成分股曝險', watch: '關注股票',
  params: '參數設定', settings: '參數設定', chart: '線圖', pvhist: '總現值走勢',
  'etf-screen': 'ETF 篩選', 'style-drift': '風格漂移', 'lent-log': '出借紀錄',
  'fill-toast': '委託提示', sbl: '借券', order: '下單', retire: '退休現金流',
  rebound: '進場訊號板', 'us-hours': '美股時段'
};

// ── 行情源有沒有開始供應美股夜盤 ──
// 2026-12-06 起那斯達克與紐交所 Arca 改成每天 23 小時，台北 10:00～17:00 多出一段夜盤。
// 2026-12-10 16:35（那段夜盤正在交易中）實測：行情源的時段表只有 pre／regular／post 三段，
// 連把盤前盤後都打開去問個股，最後一根也停在台北 09:00，整段夜盤不在回應裡。
// 所以目前所有美股輸入都跟以前一樣，什麼都不必改。
//
// 為什麼還是要盯：正常盤的收盤競價沒有移動，官方收盤價仍在台北 05:00 定案，
// 夜推的係數是用「收盤對收盤」迴歸出來的。行情源哪天把夜盤併進日線，
// 那個收盤就不再是收盤競價那一筆，模型會算錯，而且不會有任何徵兆。
// 這裡只偵測不處理：發現就報到燈上，怎麼辦由人決定。
//
// 兩道檢查：
//   一、時段表出現 pre／regular／post 以外的名字。
//   二、最後一根分時落在「當天盤前到盤後」之外。窗口要往前後各推幾天再比，
//       因為收盤後行情源會把「目前時段」換成下一盤，直接比會把昨天的根判成異常。
// 2026-12-10 用七個標的 × 日線與分時共 14 個真實回應測過，零誤報；
// 另外塞一根台北 12:00 的假資料與一段假的 overnight 時段，兩道都抓得到。
var _usxSeen = {};
function usxWatch(sym, res) {
  try {
    if (!res || !res.meta || _usxSeen[sym]) return;
    if (/\.TWO?$/.test(sym) || sym.indexOf('TWII') >= 0) return;   // 台股標的不在此列
    var m = res.meta, tp = m.tradingPeriods, hit = '';
    if (tp && !(tp instanceof Array)) {
      for (var k in tp) {
        if (k !== 'pre' && k !== 'regular' && k !== 'post') { hit = '時段表多出「' + k + '」'; break; }
      }
    }
    if (!hit) {
      var w = _usxWin(m), t = _usxLast(res);
      if (w && t != null) {
        var day = 86400, ok = false;
        for (var d = -3; d <= 1; d++) {
          if (t >= w[0] + d * day - 60 && t <= w[1] + d * day + 60) { ok = true; break; }
        }
        if (!ok) hit = '出現 ' + new Date((t + 8 * 3600) * 1000).toISOString().slice(5, 16).replace('T', ' ')
          + ' 的分時，落在當天盤前到盤後之外';
      }
    }
    if (!hit) return;
    _usxSeen[sym] = 1;
    hush('us-hours', new Error(sym + '：' + hit + '。行情源開始供應美股夜盤，夜推與加減碼的美股輸入要重新確認'));
  } catch (e) {
    // 偵測本身不能影響主流程，也不能回頭呼叫 hush（會變成自己報自己）
  }
}
// 盤前到盤後的窗口。時段表有給就用給的；只給正常盤時，用美股既有的時距往外推
// （盤前比正常盤早 5.5 小時開、盤後比正常盤晚 4 小時收）。
function _usxWin(m) {
  var rg = m.currentTradingPeriod && m.currentTradingPeriod.regular;
  if (!rg || !rg.start || !rg.end) return null;
  var s = rg.start - 5.5 * 3600, e = rg.end + 4 * 3600, tp = m.tradingPeriods;
  if (tp && !(tp instanceof Array)) {
    var f = function (k) {
      var v = tp[k];
      if (!v || !v.length) return null;
      return (v[0] instanceof Array) ? v[0][0] : v[0];
    };
    var a = f('pre'), b = f('post');
    if (a && a.start) s = a.start;
    if (b && b.end) e = b.end;
  }
  return [s, e];
}
function _usxLast(res) {
  var ts = res.timestamp || [];
  var q = res.indicators && res.indicators.quote && res.indicators.quote[0];
  var cl = (q && q.close) || [];
  for (var i = cl.length - 1; i >= 0; i--) if (cl[i] != null && ts[i] != null) return ts[i];
  return null;
}

// 記一筆。lv 預設 1（黃）；畫面會停住或顯示錯誤內容的傳 2（紅）。
// 呼叫端一律是已經空掉的 catch，所以這裡不能再丟錯，也不能改變控制流。
function hush(tag, e, lv) {
  try {
    lv = (lv === 2) ? 2 : 1;
    var msg;
    if (e && e.message) msg = (e.name ? e.name + ': ' : '') + e.message;
    else if (e && e.type) msg = '事件錯誤 ' + e.type;     // SSE／fetch 的 ErrorEvent 沒有 message
    else msg = String(e);
    if (msg.length > 160) msg = msg.slice(0, 160) + '…';
    var key = tag + '|' + msg, hit = null;
    for (var i = 0; i < _hushLog.length; i++) { if (_hushLog[i].key === key) { hit = _hushLog[i]; break; } }
    if (hit) { hit.n++; hit.ts = Date.now(); hit.seq = ++_hushSeq; if (lv > hit.lv) hit.lv = lv; }
    else {
      _hushLog.push({ key: key, seq: ++_hushSeq, ts: Date.now(), tag: tag, msg: msg, lv: lv, n: 1 });
      if (_hushLog.length > HUSH_MAX) _hushLog.shift();
    }
    hushPaint();
    if (_hushOpen) hushPanel();
  } catch (_) {
    // 記錄自己丟錯就真的只能吞：在這裡再呼叫 hush 會無窮遞迴。
    // 全站唯一一個該留空的 catch。
  }
}

function _hushWorst() {
  var w = 0;
  _hushLog.forEach(function (r) { if (r.lv > w) w = r.lv; });
  return _hushLog.length ? w : 0;
}
function _hushCount() {
  var n = 0;
  _hushLog.forEach(function (r) { n += r.n; });
  return n;
}
function _hushName(tag) { return HUSH_NAME[tag] || tag; }
function _hushTime(ts) { return new Date(ts + 8 * 3600000).toISOString().slice(11, 19); }

// 頂欄那顆燈。沒事就整個不顯示：常駐一顆綠燈只會變成背景，有事也看不出來。
function hushPaint() {
  var el = document.getElementById('hush-lamp');
  if (!el) return;
  var lv = _hushWorst();
  if (!lv) { el.hidden = true; el.className = 'hush-lamp'; el.innerHTML = ''; return; }
  el.hidden = false;
  el.className = 'hush-lamp lv' + lv + (_hushOpen ? ' on' : '');
  el.innerHTML = '<span class="hush-dot"></span>' + _hushCount();
  el.title = (lv === 2 ? '有功能失敗，畫面可能不正確' : '有資料沒抓到，畫面少一塊')
    + '　共 ' + _hushCount() + ' 次，點一下看清單';
}

function hushToggle() {
  _hushOpen = !_hushOpen;
  // 一次只開一個，名單在 stream.js 的 DW_PANELS
  if (_hushOpen && typeof dwCloseOthers === 'function') dwCloseOthers('hush');
  hushPaint();
  hushPanel();
}
// 只收起面板，不動紀錄。清除是另一顆按鈕的事。
function hushClose() {
  _hushOpen = false;
  hushPaint();
  hushPanel();
}

function hushClear() {
  _hushLog = [];
  _hushSeq = 0;
  _hushOpen = false;
  hushPaint();
  hushPanel();
}

function hushPanel() {
  var p = document.getElementById('hush-panel');
  if (!p) {
    p = document.createElement('div');
    p.id = 'hush-panel';
    p.className = 'hush-panel';
    document.body.appendChild(p);
  }
  if (!_hushOpen || !_hushLog.length) { p.hidden = true; p.innerHTML = ''; return; }
  p.hidden = false;
  // 新的在上面：剛發生的才是你現在想知道的
  var rows = _hushLog.slice().sort(function (a, b) { return b.seq - a.seq; });
  var h = '<div class="hush-head">沒有顯示出來的失敗' +
    '<span class="hush-sub">這一頁從開啟到現在被吞掉的錯誤。重新整理後歸零。</span>' +
    '<button class="hush-x" onclick="hushClear()">清除</button></div>' +
    '<table class="hush-table"><thead><tr><th>時間</th><th>功能</th><th>狀況</th><th class="num">次數</th></tr></thead><tbody>';
  rows.forEach(function (r) {
    h += '<tr class="hush-lv' + r.lv + '">' +
      '<td class="hush-t">' + _hushTime(r.ts) + '</td>' +
      '<td>' + _hushName(r.tag) + '</td>' +
      '<td class="hush-msg">' + String(r.msg).replace(/</g, '&lt;') + '</td>' +
      '<td class="num">' + r.n + '</td></tr>';
  });
  p.innerHTML = h + '</tbody></table>' +
    '<div class="hush-foot">黃＝資料少一塊，畫面其餘照常；紅＝該功能停住或顯示的內容不正確。</div>';
}

// 點面板以外的地方就收起來：改由 stream.js 的 DW_PANELS 統一處理，
// 六個面板共用同一份判斷，這裡不再自己留一份。

// ── 全域哨兵：沒有被 catch 接住、直接逃到瀏覽器最外層的錯誤 ──
// 上面那個 hush() 收的是「程式寫了 catch 然後吞掉」的失敗，寫的人至少預期過它會壞。
// 這裡收的是連寫的人都沒想到的：某個函式中途丟錯，一路往上逃掉。
// 少了這一段，燈不亮就只代表「不是被吞掉的那一類」，推論不出「一切正常」，
// 而安燈最重要的語意就是後者。所以兩邊要接到同一顆燈上。
// 一律紅燈：沒人接的錯誤代表當下那段流程是中斷的，不是少一塊資料而已。

// 從檔名或堆疊認出是哪一支，面板才顯示得出功能名而不是一句「全域」。
function _hushFrom(s) {
  var m = /\/js\/([a-z0-9-]+)\.js/i.exec(String(s || ''));
  return m ? m[1] : 'global';
}

window.addEventListener('error', function (ev) {
  // 兩種要濾掉的雜訊：
  //   擴充套件（chrome-extension:// 等）與本站無關，會把燈點亮成假警報。
  //   跨來源腳本瀏覽器只給 "Script error."，沒有檔名、沒有行號、error 也是 null，
  //     記了也查不出任何東西。
  // 判準不能只看檔名：動態建立的 inline script 檔名是空字串，但 error 物件與堆疊都在，
  // 那是有用的資訊，不該跟著被丟掉。所以「檔名是本站」或「有真正的 error 物件」就收。
  var f = (ev && ev.filename) || '';
  if (/^[a-z-]+-extension:\/\//i.test(f)) return;
  var own = f.indexOf(location.origin) === 0;
  var e = ev && ev.error;
  if (!own && !(e && e.stack)) return;
  if (!e) e = new Error(ev.message || '未知錯誤');
  var line = (ev.lineno ? ' @' + ev.lineno : '');
  hush(_hushFrom(f || (e && e.stack)), { name: e.name || 'Error', message: (e.message || ev.message) + line }, 2);
});

window.addEventListener('unhandledrejection', function (ev) {
  var r = ev && ev.reason;
  var stack = (r && r.stack) || '';
  // 非同步的錯誤沒有 filename，只能從堆疊找。找不到本站檔案時仍然記：
  // 這一類幾乎都是自己的 async 函式沒人接，漏掉比誤報的代價大。
  var src = _hushFrom(stack);
  var msg = (r && r.message) ? r.message : String(r);
  hush(src, { name: (r && r.name) || 'UnhandledRejection', message: msg }, 2);
});

// ── 資源載入失敗：某支 js／css／圖片根本沒載進來 ──
// 與上面兩個哨兵不同構，所以另外掛一個：
//   這類事件不會冒泡到 window，只在捕獲階段發得出來，而且 ev.target 是元素不是 window。
// 為什麼要抓：一支 js 沒載到，它提供的功能整個不存在 —— 按鈕沒反應、頁面空白，
//   但不會丟任何 JS 錯誤，上面兩個哨兵一律沉默。
//   這正是部署出錯最典型的樣態（版號改了、檔案沒上去），而燈的沉默會把人帶往錯的方向找。
window.addEventListener('error', function (ev) {
  var t = ev && ev.target;
  if (!t || t === window || !t.tagName) return;        // 這裡只處理元素，腳本錯誤由上面那個收
  var tag = t.tagName.toUpperCase();
  var url = t.src || t.href || '';
  if (!url) return;
  if (/^[a-z-]+-extension:\/\//i.test(url)) return;    // 擴充套件插進頁面的資源，與本站無關
  var kind = { SCRIPT: '程式檔', LINK: '樣式檔', IMG: '圖片', AUDIO: '音效', VIDEO: '影片' }[tag];
  if (!kind) return;
  // 短網址就好：面板那一欄放得下，認得出是哪一支才是重點
  var sh = url.replace(location.origin, '').replace(/\?.*$/, '');
  // 圖片載不到只是少一張圖，畫面其餘照常 → 黃燈；程式檔與樣式檔會讓功能整個不存在 → 紅燈
  var lv = (tag === 'SCRIPT' || tag === 'LINK') ? 2 : 1;
  hush(_hushFrom(url), { name: kind + '載入失敗', message: sh }, lv);
}, true);
