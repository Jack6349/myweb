// 股利總管 Web — 主動式 ETF 策略檢視（成分股曝險 → 策略檢視頁籤）
// 原名「風格漂移」，2026-10-02 改名：00405A 的公開說明書寫明聚焦龍頭、依市況動態調整，
// 集中是它的策略不是走樣，用「漂移」當頁名等於預設它做錯了。
// 資料檔 data/etf-style.json 由 shioaji-server/etf-style.py 每日排程產生並上傳。
// 網頁只讀不抓：富邦投信的揭露頁回 HTML，GAS 代理只收 JSON，瀏覽器端抓不到。
//
// 這一頁要回答的問題只有一個：持有這檔主動式 ETF 的理由還在不在。
// 主動式 ETF 買的是風格，不是某幾檔個股。風格變了，持有理由就沒了，而價格看不出來——
// 漂移中的基金可以繼續漲一段時間，等績效反映時已經晚了。
//
// 集中度一律用「佔股票部位」的佔比（前五大 ÷ 股票合計），不是佔總資產。
// 原因（2026-10-02 用 85 天實測修正）：主動式 ETF 走現金申購買回，贖回從現金部位付錢、
// 不必動到任何一檔股票——2026-09-18 在外單位數少了 1,300 萬，47 檔持股的股數一股沒變。
// 淨資產縮小而股票部位不變，每一檔的權重就會一起上升，不除掉的話單純贖回會被讀成變集中。
// 申購買回流量不用從股數推測，揭露頁有「基金在外流通單位數」，直接讀。
//   檔數        分散到幾檔
//   前五大      集中在前幾名的程度（佔股票部位）
//   最大單一     單一個股的曝險上限實際走到哪（佔股票部位）
//   台積電      有沒有往大型權值股靠攏（往上＝越來越像市值型，持有它的理由變薄）
//   股票水位     股票合計佔總資產，其餘為現金
//   在外單位數   申購買回流量本身：規模縮水會逼著經理人賣，與主動調整是兩回事
//
// 判讀門檻一律取自該檔自己的歷史分位數（P25／P50／P75），不自訂數字：
// 這檔基金 2026 年 6 月才成立，沒有跨市場可比的基準，唯一有意義的對照是它自己。

var SD_METRICS = [
  { k: 'n',     t: '持股檔數',   u: '',  dp: 0, hint: '分散到幾檔。往下＝集中' },
  { k: 'top5',  t: '前五大',     u: '%', dp: 2, hint: '前五名佔股票部位。往上＝集中' },
  { k: 'max1',  t: '最大單一',   u: '%', dp: 2, hint: '最大一檔佔股票部位。往上＝單一個股曝險變重' },
  { k: 'bench', t: '台積電',     u: '%', dp: 2, hint: '佔股票部位。往上＝向市值型靠攏' },
  { k: 'stock', t: '股票水位',   u: '%', dp: 2, hint: '股票合計佔總資產，其餘為現金' },
  { k: 'units', t: '在外單位數', u: '億', dp: 2, sc: 1e8,
    hint: '申購買回流量。折價時券商買進憑證向基金贖回套利，單位數因此減少；' +
          '贖回金額超過現金部位時，基金必須賣股換現金' },
  { k: 'tail5', t: '尾部5檔',    u: '%', dp: 3,
    hint: '權重最小的 5 檔合計佔股票部位。用來判斷檔數增減值不值得在意' },
  { k: 'prem',  t: '折溢價',     u: '%', dp: 2,
    hint: '市價相對淨值。負值＝折價，是券商贖回套利的誘因，也是單位數減少的起點' }
];
var _sdData = null, _sdFund = null, _sdPick = 'top5';
// 兩種讀者是兩個輸出，不是同一份輸出的兩種展開密度。
// 決策視圖＝結論先行，只有燈號與一句為什麼在意；分析視圖＝六欄推理鏈與驗證過程。
var SD_VIEW_LS = 'sd_view_v1';
var _sdView = (function () {
  try { var v = localStorage.getItem(SD_VIEW_LS); if (v === 'exec' || v === 'ana') return v; } catch (e) {}
  return 'exec';
})();
function sdSetView(v) {
  _sdView = v;
  try { localStorage.setItem(SD_VIEW_LS, v); } catch (e) {}
  renderStyleDrift();
}

async function startStyleDrift(force) {
  var wrap = document.getElementById('sd-wrap');
  if (!wrap) return;
  // 前五大的類股分佈要用換股評估那份資料（data/sector-hist.json）。
  // 六欄說明原本把族群寫死成「全在電子供應鏈」，改成實際查分類之後就需要它。
  // 載不到不擋頁：說明會改寫成「類股資料未載入，判斷不了」。
  if (typeof swevLoad === 'function' && typeof _swevData !== 'undefined' && !_swevData) {
    try { await swevLoad(); } catch (e) { hush('style-drift', e); }
  }
  if (!_sdData || force) {
    waitBegin(wrap, { key: 'style-drift', normalMs: 10000, label: '讀取策略檢視資料' });
    try {
      var r = await fetch('data/etf-style.json', { cache: force ? 'reload' : 'no-cache' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      _sdData = await r.json();
    } catch (e) {
      wrap.innerHTML = '<div class="rf-cal-empty">讀不到 data/etf-style.json（' + e.message +
        '）。這份資料由 shioaji-server/etf-style.py 每日產生。</div>';
      return;
    }
  }
  var codes = Object.keys((_sdData && _sdData.funds) || {});
  if (!codes.length) { wrap.innerHTML = '<div class="rf-cal-empty">目前沒有任何主動式 ETF 的持股揭露資料。</div>'; return; }
  if (!_sdFund || codes.indexOf(_sdFund) < 0) _sdFund = codes[0];
  renderStyleDrift();
  // 建倉明細（_lotsMap）由持股庫存的 loadBrokerPositionsFull 填。這一頁不一定在那之後才開，
  // 沒有就自己叫一次，不要求使用者先繞去別的頁。抓完重畫，把「用你的建倉成本算」那張表補上。
  // 判斷「載過了沒」不能只看 _lotsMap 是不是空的：它是逐檔填進去的，
  // 中途進來會看到一半——2026-10-02 實測 00999A 還沒填完就重畫，整列從表上消失。
  // 改成本頁要用的那幾檔有沒有到齊。
  var _need = ((_sdData.active && _sdData.active.rows) || []).map(function (r) { return r.code; });
  var _miss = typeof _lotsMap === 'undefined' ? _need
    : _need.filter(function (c) { return !(_lotsMap || {})[c]; });
  if (typeof _lotsMap !== 'undefined' && typeof loadBrokerPositionsFull === 'function' && _miss.length) {
    try {
      await loadBrokerPositionsFull(function () {});
      if (document.getElementById('sd-wrap')) renderStyleDrift();
    } catch (e) { console.warn('[策略檢視 建倉明細]', e); }
  }
}

// 建倉明細到齊時由 stream.js 呼叫：這一頁可能在它載完之前就畫好了。
function sdOnLots() {
  if (_sdData && _sdFund && document.getElementById('sd-wrap')) renderStyleDrift();
}
// 自己補一層重試：_lotsMap 是別人逐檔填的，誰先誰後不穩定，單靠一個通知不夠可靠
// （2026-10-02 實測 00999A 仍被標成未持有，手動重畫就正確）。
// 每 3 秒檢查一次本頁要用的代號到齊沒有，最多 5 次，到齊或放棄都停。
var _sdLotTries = 0, _sdLotTimer = null;
function _sdLotWatch() {
  clearTimeout(_sdLotTimer);
  if (!_sdData || typeof _lotsMap === 'undefined') return;
  var need = ((_sdData.active && _sdData.active.rows) || []).map(function (r) { return r.code; });
  var miss = need.filter(function (c) { return !(_lotsMap || {})[c]; });
  if (!miss.length || _sdLotTries >= 5) { _sdLotTries = 0; return; }
  _sdLotTries++;
  _sdLotTimer = setTimeout(function () {
    var still = need.filter(function (c) { return !(_lotsMap || {})[c]; });
    if (still.length < miss.length && document.getElementById('sd-wrap')) renderStyleDrift();
    _sdLotWatch();
  }, 3000);
}
function sdPickFund(code) { _sdFund = code; renderStyleDrift(); }
function sdPickMetric(k) { _sdPick = k; renderStyleDrift(); }

// 分位數：線性插值，與 risk-score 的作法一致
function _sdPct(sorted, p) {
  if (!sorted.length) return null;
  var i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
// 某個值在這串歷史裡的百分位（0–100）：比它小的佔幾成
function _sdRank(arr, v) {
  if (!arr.length) return null;
  var n = 0;
  arr.forEach(function (x) { if (x < v) n++; });
  return n / arr.length * 100;
}

function _sdVal(v, m) { return v == null ? null : (m.sc ? v / m.sc : v); }
function _sdFmt(v, m) { var x = _sdVal(v, m); return x == null ? '—' : x.toFixed(m.dp) + m.u; }

function renderStyleDrift() {
  var wrap = document.getElementById('sd-wrap');
  if (!wrap) return;
  var f = _sdData.funds[_sdFund], codes = Object.keys(_sdData.funds);
  var dates = f.dates, last = dates.length - 1;
  var info = document.getElementById('sd-info');
  if (info) info.textContent = f.issuer + '揭露・' + dates[0] + ' ~ ' + dates[last] + '・' + dates.length + ' 個交易日';

  var h = '';
  if (codes.length > 1) {
    h += '<div class="sd-funds">' + codes.map(function (c) {
      return '<button class="sd-fbtn' + (c === _sdFund ? ' on' : '') + '" onclick="sdPickFund(\'' + c + '\')">' +
        c + ' ' + _sdData.funds[c].name + '</button>';
    }).join('') + '</div>';
  }
  h += '<div class="sec-title">' + _sdFund + '　' + f.name +
    '<span class="sd-views">' +
      '<button class="sd-vbtn' + (_sdView === 'exec' ? ' on' : '') + '" onclick="sdSetView(\'exec\')">決策</button>' +
      '<button class="sd-vbtn' + (_sdView === 'ana' ? ' on' : '') + '" onclick="sdSetView(\'ana\')">分析</button>' +
    '</span></div>';

  if (_sdView === 'exec') {
    // 結論先行：先兩個問題的答案與選項，指標狀態列放後面當佐證
    if (typeof sdOptionsHtml === 'function') h += sdOptionsHtml(f);
    h += sdExecHtml(f);
    h += _sdPageNote(f);
    wrap.innerHTML = h;
    _sdLotWatch();
    return;
  }

  // ── 指標卡：現值、成立以來變化、在自身歷史的百分位 ──
  h += '<div class="sd-cards">';
  SD_METRICS.forEach(function (m) {
    var ser = f[m.k] || [];
    var firstI = -1;
    for (var i = 0; i < ser.length; i++) { if (ser[i] != null) { firstI = i; break; } }
    if (firstI < 0) return;
    var arr = ser.filter(function (x) { return x != null; }).map(function (x) { return _sdVal(x, m); });
    // 最後一筆可能是空的（折溢價來源只回近 30 個交易日，比持股揭露短）→ 取最後一個有值的
    var lastV = null;
    for (var j = ser.length - 1; j >= 0; j--) { if (ser[j] != null) { lastV = ser[j]; break; } }
    var now = _sdVal(lastV, m), first = arr[0], d = now - first;
    // 不是從第一天就有資料的，標出起算日，否則「成立以來」會是假的
    var since = firstI === 0 ? '成立以來' : (f.dates[firstI].slice(5) + ' 起');
    var rank = _sdRank(arr, now);
    var sign = d > 0 ? '+' : (d < 0 ? '−' : '');
    // 百分比的差值單位是百分點，不是 %：35.48% − 23.57% 是 11.91 個百分點，
    // 寫成 +11.91% 會被讀成成長 11.91%（那是 +50.5%），兩者差很多。
    var du = m.u === '%' ? ' 個百分點' : m.u;
    h += '<div class="sd-card' + (m.k === _sdPick ? ' on' : '') + '" onclick="sdPickMetric(\'' + m.k + '\')" title="' + m.hint + '">' +
      '<div class="sd-cv">' + now.toFixed(m.dp) + m.u + '</div>' +
      '<div class="sd-ct">' + m.t + '</div>' +
      '<div class="sd-cd">' + since + ' ' + sign + Math.abs(d).toFixed(m.dp) + du +
        '（' + first.toFixed(m.dp) + m.u + ' → ' + now.toFixed(m.dp) + m.u + '）</div>' +
      '<div class="sd-cr">自身歷史第 ' + (rank == null ? '—' : rank.toFixed(0)) + ' 百分位</div>' +
      '</div>';
  });
  h += '</div>';

  h += _sdChart(f, _sdPick);
  // 選中指標的六欄說明：統計輸出只是起點，走完
  // 定義→比較基準→白話→機制→行動→侷限 才算交付
  if (typeof sdDocHtml === 'function') h += sdDocHtml(f, _sdPick);
  h += _sdTopHtml(f);
  h += _sdAudit(f);
  h += _sdPageNote(f);
  wrap.innerHTML = h;
}

// ── 單一指標的走勢圖：折線＋該指標自身的 P25／P50／P75 參考線 ──
function _sdChart(f, key) {
  var m = SD_METRICS.filter(function (x) { return x.k === key; })[0] || SD_METRICS[1];
  var dates = f.dates;
  var ys = (f[key] || []).map(function (x) { return _sdVal(x, m); });
  var vals = ys.filter(function (x) { return x != null; });
  if (vals.length < 2) return '<div class="rf-cal-empty">' + m.t + ' 資料不足，畫不出走勢。</div>';
  var sorted = vals.slice().sort(function (a, b) { return a - b; });
  var p25 = _sdPct(sorted, 0.25), p50 = _sdPct(sorted, 0.5), p75 = _sdPct(sorted, 0.75);

  var W = 900, H = 260, ml = 52, mr = 16, mt = 18, mb = 30;
  var pw = W - ml - mr, ph = H - mt - mb;
  var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  var pad = (hi - lo) * 0.12 || 1; lo -= pad; hi += pad;
  var X = function (i) { return ml + (dates.length === 1 ? pw / 2 : pw * i / (dates.length - 1)); };
  var Y = function (v) { return mt + ph - (v - lo) / (hi - lo) * ph; };

  var g = '';
  for (var t = 0; t <= 4; t++) {                       // 格線與左軸
    var v = lo + (hi - lo) / 4 * t, yy = Y(v);
    g += '<line x1="' + ml + '" x2="' + (W - mr) + '" y1="' + yy + '" y2="' + yy +
      '" stroke="var(--border)" stroke-opacity=".45"/>' +
      '<text x="' + (ml - 6) + '" y="' + (yy + 4) + '" text-anchor="end" class="dh-ax">' + v.toFixed(m.dp) + '</text>';
  }
  // 分位數參考線：判讀門檻取自這檔自己的歷史，不自訂數字
  [[p25, 'P25'], [p50, 'P50'], [p75, 'P75']].forEach(function (q) {
    if (q[0] == null) return;
    g += '<line x1="' + ml + '" x2="' + (W - mr) + '" y1="' + Y(q[0]) + '" y2="' + Y(q[0]) +
      '" stroke="var(--accent2)" stroke-opacity=".55" stroke-width="1" stroke-dasharray="4 4"/>' +
      '<text x="' + (W - mr - 2) + '" y="' + (Y(q[0]) - 3) + '" text-anchor="end" class="dh-lg" ' +
      'fill="var(--accent2)">' + q[1] + ' ' + q[0].toFixed(m.dp) + '</text>';
  });
  // 缺值處斷線，不把空白兩端接起來（折溢價只有近 30 個交易日有來源）
  var seg = [], segs = [];
  ys.forEach(function (v, i) {
    if (v == null) { if (seg.length > 1) segs.push(seg); seg = []; return; }
    seg.push([X(i), Y(v)]);
  });
  if (seg.length > 1) segs.push(seg);
  segs.forEach(function (sg) {
    g += '<polyline points="' + sg.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1); }).join(' ') +
      '" fill="none" stroke="var(--down)" stroke-width="2" stroke-linejoin="round"/>';
  });
  var lastI = -1;
  for (var li = ys.length - 1; li >= 0; li--) { if (ys[li] != null) { lastI = li; break; } }
  g += '<circle cx="' + X(lastI) + '" cy="' + Y(ys[lastI]) + '" r="3.5" fill="var(--bg2)" stroke="var(--down)" stroke-width="2"/>';
  if (vals.length < ys.length) {
    g += '<text x="' + ml + '" y="' + (mt - 5) + '" class="dh-lg">僅 ' + vals.length + ' / ' + ys.length +
      ' 日有資料，缺的日子不連線</text>';
  }
  // X 軸：首、中、尾三個日期
  [0, Math.floor((dates.length - 1) / 2), dates.length - 1].forEach(function (i, k) {
    g += '<text x="' + X(i) + '" y="' + (H - 8) + '" text-anchor="' +
      (k === 0 ? 'start' : (k === 2 ? 'end' : 'middle')) + '" class="dh-ax">' + dates[i].slice(5) + '</text>';
  });
  // 整張圖加一個 title，滑鼠移上去看頭尾值（取頭尾「有值」的那兩天）
  var firstI = 0;
  while (firstI < ys.length && ys[firstI] == null) firstI++;
  g = '<title>' + m.t + '　' + dates[firstI] + ' ' + ys[firstI].toFixed(m.dp) + m.u + ' → ' +
      dates[lastI] + ' ' + ys[lastI].toFixed(m.dp) + m.u + '</title>' + g;

  return '<div class="sd-chart"><div class="sub-title">' + m.t +
    '<span class="sd-chint">' + m.hint + '；虛線為這檔自己歷史的 P25／P50／P75</span></div>' +
    '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" class="divest-hist-svg">' + g + '</svg></div>';
}

// ── 最新一日的前 10 大：風格講的是「集中在哪些名字」，光看數字看不出來 ──
function _sdTopHtml(f) {
  if (!f.top || !f.top.length) return '';
  var sum = 0;
  f.top.forEach(function (x) { sum += x.w; });
  var h = '<div class="sub-title">最新前 ' + f.top.length + ' 大持股　<span class="sd-chint">' +
    f.dates[f.dates.length - 1] + '　合計 ' + sum.toFixed(2) + '%</span></div>';
  h += '<div class="inv-table-wrap"><table class="inv-table swap-table"><thead><tr>' +
    '<th>#</th><th>代號</th><th>名稱</th><th class="num">權重</th></tr></thead><tbody>';
  f.top.forEach(function (x, i) {
    h += '<tr><td>' + (i + 1) + '</td>' +
      '<td class="inv-code"><span class="code-link" title="看線圖" onclick="openChartPop(\'' + x.c + '\')">' + x.c + '</span></td>' +
      '<td class="inv-name">' + x.n + '</td>' +
      '<td class="num">' + x.w.toFixed(2) + '%</td></tr>';
  });
  return h + '</tbody></table></div>';
}

function _sdPageNote(f) {
  var last = f.dates.length - 1;
  return '<div class="detail-note"><dl>' +
    '<dt>這一頁要回答兩個問題</dt><dd>一、它有沒有照公開說明書做；二、它在你的組合裡扮演的角色還成不成立。' +
    '兩件事要分開：集中、換股是它寫明的策略，不是走樣；' +
    '你的配置假設成不成立，是你這邊的問題，跟它做得對不對無關。</dd>' +
    (f.mandate ? '<dt>它自己怎麼說</dt><dd>' + f.mandate + '</dd>' : '') +
    '<dt>不做什麼</dt><dd>不從單日的進出推測經理人的用意。揭露只給結果，不給理由，' +
    '一天的差異可能是調倉、也可能是應付贖回。</dd>' +
    '<dt>資料</dt><dd>' + (_sdData.source || '') + '，更新於 ' + (_sdData.updated || '—') +
    '；最後一筆揭露 ' + f.dates[last] + '。非投資建議。</dd>' +
    '</dl></div>';
}

// 方法論的驗證過程：證明算法站得住腳，但不是看指標時要讀的東西，預設收起。
function _sdAudit(f) {
  return '<details class="sd-audit"><summary>驗證過程</summary><dl>' +
    '<dt>為什麼集中度要除以股票合計</dt><dd>原本以為贖回會讓所有持股按比例減少、權重不變，' +
    '85 天實測是錯的：84 個比較日沒有一天出現按比例縮減，29 天完全沒動。' +
    '主動式 ETF 走現金申購買回，2026-09-18 在外單位數少了 1,300 萬，47 檔持股的股數一股沒變。' +
    '所以股數的型態認不出贖回，權重也不免疫——贖回付現金讓淨資產縮小，每一檔權重會一起上升。' +
    '兩種算法實測差 0.06 個百分點，這段集中是真的。</dd>' +
    '<dt>資料日期不等於查詢日期</dt><dd>揭露收盤後才更新，盤前查今天會拿到昨天的內容，' +
    '非交易日查會拿到前一個交易日的內容。85 個查詢日裡有 5 天是重複的假樣本，' +
    '改讀頁面自己的「資料日期：」後剩 ' + f.dates.length + ' 天。</dd>' +
    '<dt>折溢價不自己算</dt><dd>自算要仰賴 Yahoo 日 K 而它有缺漏，改抓 MoneyDJ，' +
    '與自算值逐筆相符（2026-09-24 淨值 9.46、市價 9.39、−0.74%）。' +
    '它固定只回最近 30 個交易日，更早的沒有來源就留空。</dd>' +
    '</dl></details>';
}

// ── 成分股曝險頁的子頁籤切換（成分股曝險／策略檢視）──
// 記住選擇：曝險是盤中看的、漂移是幾天看一次的，兩者使用節奏不同，
// 每次進頁都跳回第一個頁籤會一直要重點。
var CS_TAB_LS = 'cs_tab_v1';
var _csTab = (function () {
  try { var v = localStorage.getItem(CS_TAB_LS); if (v === 'expo' || v === 'drift') return v; } catch (e) {}
  return 'expo';
})();
function csShowTab(tab) {
  _csTab = tab;
  try { localStorage.setItem(CS_TAB_LS, tab); } catch (e) {}
  ['expo', 'drift'].forEach(function (t) {
    var b = document.getElementById('cs-subtab-' + t);
    if (b) b.classList.toggle('active', t === tab);
    var p = document.getElementById('cs-' + t + '-pane');
    if (p) p.style.display = (t === tab) ? '' : 'none';
  });
  if (tab === 'drift') startStyleDrift(false);
}
