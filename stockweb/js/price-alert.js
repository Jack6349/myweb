// 股利總管 Web — 價格警示（頂欄「警示」抽屜）
//
// 為什麼跟「提醒」分開：提醒收六條不同性質的條件（委託、交割、除息、流量、配息來源、
// 夜盤費半），價格門檻混在裡面會被洗掉。價格是唯一需要你當下就看到的那一種，
// 其他六條晚十分鐘看到不會有差別。
//
// 兩區的意思：
//   第一區「現在成立」＝現價還在門檻那一側。一個代號的同一個門檻只有一列，
//     現價每輪覆蓋，不另外新增列：20 到門檻、20.1 還在門檻之上，那是同一件事。
//   第二區「已回落」＝曾經成立、現在不成立了，暗色，只留最近 20 筆。
//     為什麼不多留：價格走勢在線圖那邊查得到，這裡留一長串沒有用。
//
// 收哪些門檻：只收價格。近期關注的買進價與賣出價、停損停利頁的停利價／停損價／買進價。
// 停損停利頁的含息獲利率門檻不在這裡，它跟現價不是同一種東西，
// 一列裡寫「門檻 20、現價 20.1」的格式套不上去，那兩個留在「提醒」。
//
// 解除要退回超過一個最小升降單位（交易所規定的檔位），不是碰到門檻就解除。
// 價格停在門檻上來回跳的時候，一條真實事件會被報成好幾次，兩區之間來回搬。
// 選一檔的理由：價格能做的最小動作就是一檔，只動一檔本來就不該算離開門檻；
// 要再寬就得自己發明一個百分比，那是沒有依據的數字。
// 擋不掉的是真的走了兩檔以上再回頭，那是價格真的離開又回來，算新的一次是對的。
//
// 取不到價不等於跌回去。近期關注那幾檔離開頁籤就退訂、靠自己抓快照，
// 伺服器沒回或當下沒成交時價格是空的。照「現價不在門檻那一側就搬走」寫，
// 會把「不知道」判成「跌回去了」，第一區被清空還順手寫一筆假的歷史。
// 所以取不到價的那一列原樣留在第一區，不搬、不更新現價，那一列標示出來。
//
// 輪詢掛在 remind.js 的 rmTick 同一輪（盤中 30 秒、夜間 60 秒、其餘 5 分鐘），
// 不另開計時器：另開一套會讓近期關注那幾檔的快照每輪被抓兩次。

var PA_ACT_LS = 'price_alert_active_v1';   // { 'code|kind': {code,kind,th,px,at} }
var PA_HIST_LS = 'price_alert_hist_v1';    // [{code,kind,th,px,at,end}] 新的在前
var PA_SEEN_LS = 'price_alert_seen_v1';    // 看過的最新一筆歷史的結束時間（燈號小點用）
var PA_NOTI_LS = 'price_alert_notify_v1';  // '1' ＝使用者按過「開啟通知」
var PA_HIST_MAX = 20;

// 每一種門檻：dir ＝ down（現價低於等於門檻才成立）或 up（高於等於）
var PA_KINDS = {
  'near-buy': { dir: 'down', chip: '關注', label: '買進提醒價', src: '關注股票 → 近期關注' },
  'near-sell': { dir: 'up', chip: '關注', label: '賣出提醒價', src: '關注股票 → 近期關注' },
  'tp': { dir: 'up', chip: '停利', label: '停利價', src: '停損停利' },
  'sl': { dir: 'down', chip: '停損', label: '停損價', src: '停損停利' },
  'buy': { dir: 'down', chip: '買進', label: '買進價', src: '停損停利' }
};

var _paAct = null, _paHist = null, _paOpen = false, _paBusy = false;

// ── 最小升降單位：交易所規定的檔位，不是自訂的數字，而且它本來就隨價位變 ──
function paTickSize(code, px) {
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

// ── 存取 ──
function _paActLoad() {
  if (_paAct) return _paAct;
  try { _paAct = JSON.parse(localStorage.getItem(PA_ACT_LS)) || {}; } catch (e) { _paAct = {}; }
  return _paAct;
}
function _paActSave() { try { localStorage.setItem(PA_ACT_LS, JSON.stringify(_paActLoad())); } catch (e) {} }
function _paHistLoad() {
  if (_paHist) return _paHist;
  try { _paHist = JSON.parse(localStorage.getItem(PA_HIST_LS)) || []; } catch (e) { _paHist = []; }
  return _paHist;
}
function _paHistSave() { try { localStorage.setItem(PA_HIST_LS, JSON.stringify(_paHistLoad())); } catch (e) {} }
function _paHistPush(row) {
  var h = _paHistLoad();
  h.unshift(row);
  if (h.length > PA_HIST_MAX) h.length = PA_HIST_MAX;
}
function _paTw() { return new Date(Date.now() + 8 * 3600000); }
function _paHm() { var d = _paTw(); return ('0' + d.getUTCHours()).slice(-2) + ':' + ('0' + d.getUTCMinutes()).slice(-2); }
function _paNow() {
  var d = _paTw();
  return d.toISOString().slice(0, 10) + ' ' + _paHm();
}

// ── 把所有設了價格門檻的（代號＋門檻種類）配上現價 ──
//
// 近期關注那一份由 watch-near.js 負責取價（有訂閱用訂閱價，沒訂閱自己抓快照），
// 停損停利那一份掃持股，價格來源跟即時持股同一套：即時報價優先，沒有才用券商的 last_price。
async function paQuotes() {
  var out = [];
  if (typeof wnAlertQuotes === 'function') {
    try { out = out.concat(await wnAlertQuotes()); } catch (e) { hush('price-alert', e); }
  }
  if (typeof loadAlerts === 'function') {
    var all = loadAlerts();
    ((typeof _positions !== 'undefined' && _positions) || []).forEach(function (p) {
      var code = String(p.code), a = all[code];
      if (!a) return;
      var r = (typeof _rows === 'object' && _rows) ? _rows[code] : null;
      var px = (r && r.close != null) ? r.close : (p.last_price != null ? p.last_price : null);
      [['tp', 'tpPrice'], ['sl', 'slPrice'], ['buy', 'buyPrice']].forEach(function (m) {
        if (a[m[1]] == null) return;
        out.push({ code: code, kind: m[0], th: a[m[1]], px: px });
      });
    });
  }
  return out;
}

// ── 一輪判斷 ──
async function paTick() {
  if (_paBusy) return;
  _paBusy = true;
  try {
    var qs = await paQuotes();
    var act = _paActLoad(), seen = {}, fresh = [], changed = false;
    qs.forEach(function (q) {
      var d = PA_KINDS[q.kind];
      if (!d || q.th == null) return;
      var k = q.code + '|' + q.kind;
      seen[k] = 1;
      var cur = act[k];
      // 門檻改了就是新的一題：舊的那列直接丟掉，不寫歷史。
      // 20 成立的時候改成 25，拿舊事件去填歷史會對不起來。
      if (cur && cur.th !== q.th) { delete act[k]; cur = null; changed = true; }
      if (!(q.px > 0)) {                       // 取不到價：原樣留著，只標示
        if (cur && !cur.stale) { cur.stale = 1; changed = true; }
        return;
      }
      var tick = paTickSize(q.code, q.th);
      var over = (d.dir === 'down') ? (q.px <= q.th) : (q.px >= q.th);
      var back = (d.dir === 'down') ? (q.px > q.th + tick) : (q.px < q.th - tick);
      if (over || (cur && !back)) {
        if (!cur) {
          act[k] = { code: q.code, kind: q.kind, th: q.th, px: q.px, at: _paNow() };
          fresh.push(act[k]);
        } else {
          cur.px = q.px;                       // 同一列覆蓋現價，不新增
          if (cur.stale) delete cur.stale;
        }
        changed = true;
      } else if (cur) {
        _paHistPush({ code: cur.code, kind: cur.kind, th: cur.th, px: cur.px, at: cur.at, end: _paNow() });
        delete act[k];
        changed = true;
      }
    });
    // 門檻被清掉、那一檔從清單移除、持股賣掉：靜靜移除，不寫歷史。
    // 那不是價格回落，寫進歷史會變成一筆沒發生過的事件。
    Object.keys(act).forEach(function (k) { if (!seen[k]) { delete act[k]; changed = true; } });
    if (changed) { _paActSave(); _paHistSave(); }
    if (fresh.length) paNotify(fresh);
    paRenderBadge();
    if (_paOpen) paRenderPanel();
    if (typeof renderWatchNear === 'function' && typeof _wnTabOn === 'function' && _wnTabOn()) renderWatchNear();
  } finally {
    _paBusy = false;
  }
}

// 近期關注那張表的提醒價格子要知道現在成不成立（亮框／虛線框）。
// 判斷集中在這裡一份：兩邊各留一份狀態就會互相矛盾。
function paIsOn(code, kind) {
  var a = _paActLoad()[String(code) + '|' + kind];
  if (!a) return null;
  var d = PA_KINDS[kind];
  if (!d) return null;
  var over = (d.dir === 'down') ? (a.px <= a.th) : (a.px >= a.th);
  return { th: a.th, px: a.px, latched: !over, stale: !!a.stale };
}

// ── 瀏覽器通知 ──
//
// 只在新的一筆成立時發，不是每輪都發；只在分頁退到背景時發，你正看著畫面就不用再吵。
// tag 帶代號與門檻種類，同一件事不會跳兩次。
// 權限不自動要：自動彈很容易被瀏覽器直接擋掉，擋掉之後要使用者自己去設定裡翻回來。
//
// 做不到的事要先講：瀏覽器整個關掉就沒有通知，手機收不到，
// 作業系統的專注模式會把它壓掉。要手機收得到得走伺服器推播或外部 Bot，那是另一件事。
function paNotiOn() { try { return localStorage.getItem(PA_NOTI_LS) === '1'; } catch (e) { return false; } }
function paNotiState() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted') return paNotiOn() ? 'on' : 'off';
  return 'ask';
}
async function paEnableNoti() {
  if (!('Notification' in window)) { paRenderPanel(); return; }
  try {
    var p = (Notification.permission === 'granted') ? 'granted' : await Notification.requestPermission();
    if (p === 'granted') { try { localStorage.setItem(PA_NOTI_LS, '1'); } catch (e) {} }
  } catch (e) { hush('price-alert', e); }
  paRenderPanel();
}
function paDisableNoti() {
  try { localStorage.removeItem(PA_NOTI_LS); } catch (e) {}
  paRenderPanel();
}
// 測試用：按了之後 5 秒發一則，給你時間切到別的視窗。
// 為什麼需要這顆：真正的警示要等價格到門檻才會發，那可能是好幾天以後的事，
// 等於沒辦法確認「允許」到底有沒有生效。這顆不看分頁在不在前景，直接發，
// 驗的是作業系統那一關會不會出現。
var _paTestTimer = null;
function paTestNoti() {
  if (paNotiState() !== 'on') { paRenderPanel(); return; }
  clearTimeout(_paTestTimer);
  _paTestTimer = setTimeout(function () {
    try {
      new Notification('價格警示　測試', {
        // 內文要短：Windows 的通知只給兩行，長了會從中間斷掉
        body: '收到這則就代表通知可用', tag: 'pa|test'
      });
    } catch (e) { hush('price-alert', e); }
  }, 5000);
  var el = document.getElementById('pa-test-hint');
  if (el) el.textContent = '5 秒後發出，現在切到別的視窗';
}
function paNotify(list) {
  if (paNotiState() !== 'on') return;
  if (!document.hidden) return;
  list.forEach(function (a) {
    try {
      new Notification('價格警示　' + a.code, {
        body: _paText(a), tag: 'pa|' + a.code + '|' + a.kind
      });
    } catch (e) { hush('price-alert', e); }
  });
}

// ── 畫面 ──
function _paText(a) {
  var d = PA_KINDS[a.kind];
  return a.code + (d.dir === 'up' ? ' 漲到' : ' 跌到') + d.label + ' ' + a.th
    + '，現價 ' + (a.px != null ? a.px : '—');
}
function _paUnseen() {
  var h = _paHistLoad();
  if (!h.length) return false;
  var s = '';
  try { s = localStorage.getItem(PA_SEEN_LS) || ''; } catch (e) {}
  return h[0].end > s;
}
function paRenderBadge() {
  var n = Object.keys(_paActLoad()).length;
  var b = document.getElementById('pa-badge');
  if (b) { b.textContent = n ? String(n) : ''; b.style.display = n ? '' : 'none'; }
  var dot = document.getElementById('pa-dot');
  if (dot) dot.style.display = (!n && _paUnseen()) ? '' : 'none';
  var btn = document.getElementById('pa-btn');
  if (btn) btn.classList.toggle('pa-on', n > 0);
}
function paToggle() {
  _paOpen = !_paOpen;
  var p = document.getElementById('pa-pop');
  if (!p) return;
  p.hidden = !_paOpen;
  if (_paOpen) {
    // 一次只開一個，名單在 DW_PANELS
    if (typeof dwCloseOthers === 'function') dwCloseOthers('pa');
    var h = _paHistLoad();
    if (h.length) { try { localStorage.setItem(PA_SEEN_LS, h[0].end); } catch (e) {} }
    paRenderPanel();
    paRenderBadge();
    paTick();
  }
}
function _paRow(a, dim) {
  var d = PA_KINDS[a.kind];
  return '<div class="pa-row' + (dim ? ' pa-dim' : '') + '">'
    + '<span class="pa-k">' + d.chip + '</span>'
    + '<span class="pa-s">' + _paText(a)
    + '<i class="pa-when">' + (dim ? (a.at.slice(5) + ' → ' + a.end.slice(11)) : ('觸發 ' + a.at.slice(11)))
    + '</i>'
    + (a.stale ? '<i class="pa-stale">價格暫時取不到，現價是最後一次取得的</i>' : '')
    + '</span></div>';
}
function paRenderPanel() {
  var p = document.getElementById('pa-pop');
  if (!p) return;
  var act = _paActLoad();
  var keys = Object.keys(act).sort(function (x, y) { return act[y].at < act[x].at ? -1 : 1; });
  var now = keys.map(function (k) { return _paRow(act[k], false); }).join('');
  var hist = _paHistLoad().map(function (r) { return _paRow(r, true); }).join('');
  var st = paNotiState(), noti = '';
  if (st === 'on') noti = '<span class="pa-nt">通知已開啟（分頁在背景時才跳）</span>'
    + '<button class="pa-nb" onclick="paTestNoti()">測試通知</button>'
    + '<button class="pa-nb" onclick="paDisableNoti()">關掉通知</button>'
    + '<span class="pa-nt" id="pa-test-hint"></span>';
  else if (st === 'off' || st === 'ask') noti = '<button class="pa-nb" onclick="paEnableNoti()">開啟通知</button>'
    + '<span class="pa-nt">分頁退到背景時，作業系統會跳出新警示</span>';
  else if (st === 'denied') noti = '<span class="pa-nt">這個網站的通知被瀏覽器封鎖了，要到瀏覽器的網站設定裡解除</span>';
  else noti = '<span class="pa-nt">這個瀏覽器不支援通知</span>';

  p.innerHTML = '<div class="rm-head">警示'
    + '<span class="rm-sub">按鈕數字＝現在成立的筆數</span>'
    + '<button class="rm-x" onclick="paToggle()">✕</button></div>'
    + '<div class="pa-noti">' + noti + '</div>'
    + '<div class="rm-sec">現在成立</div>'
    + (now || '<div class="rm-none">沒有成立的價格門檻</div>')
    + '<div class="rm-sec">已回落（最近 ' + PA_HIST_MAX + ' 筆）</div>'
    + (hist || '<div class="rm-none">還沒有回落的紀錄</div>')
    + '<div class="nb">只收價格門檻：'
    + '<b>關注</b>是「關注股票 → 近期關注」那一頁設的買進與賣出提醒價，掃那一份清單（多半不是持股）；'
    + '<b>停利／停損／買進</b>是「停損停利」那一頁設的價格，掃持股。'
    + '門檻都在那兩頁設定，這裡只讀結果，兩邊都能設會變成不知道該信哪個。'
    + '停損停利頁的含息獲利率門檻不在這裡，它跟現價不是同一種東西，留在「提醒」。'
    + '<b>兩區怎麼分</b>：現價還在門檻那一側的在上面，亮色；跌回來的掉到下面，暗色。'
    + '同一個門檻在上面只會有一列，現價每輪覆蓋，20 到門檻、20.1 還在門檻之上是同一件事。'
    + '<b>解除條件</b>：要退回超過一個最小升降單位才算離開。檔位是交易所的規定，'
    + '不是自訂的數字，而且它隨價位變：ETF 未滿 50 元一檔 0.01、50 元以上 0.05，'
    + '取自證交所的有價證券升降單位規定。'
    + '所以賣出門檻 55 要跌到 54.90 才搬下去（54.95 還算成立）；'
    + '門檻 20 要跌到 19.98 才搬下去（19.99 還算成立）。'
    + '真的走了兩檔以上再回頭，算新的一次。'
    + '<b>取不到價</b>的那一列留在上面不動，並標示出來：取不到價不等於跌回去，'
    + '判成跌回去會清掉正在成立的警示，還寫一筆沒發生過的紀錄。'
    + '<b>下面只留 ' + PA_HIST_MAX + ' 筆</b>：價格走勢在線圖那邊查得到，留一長串沒有用。'
    + '<b>共同限制</b>：這一頁關著就不會判斷。通知只在瀏覽器還開著的時候有效，'
    + '手機收不到，作業系統的專注模式會把它壓掉。</div>';
}
