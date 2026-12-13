// 股利總管 Web — 股利估算（TWSE e添富配息資料；當年 1–12 月已領＋預估）
// 單頁：上「月份總覽」（每月：橫條＋月總額＋該月各檔代號/金額）＋橫線＋下「個股明細」（可折疊）
// 資料源：e添富 dividendList（伺服器渲染 HTML）→ GAS ?urltext= 原文代理 → 前端解析
// 持股/股數：沿用 ensureFeed 的 _sharesMap（含出借補償與 Firestore 後備）

var _divEstRows = null;    // e添富 解析後全 ETF 配息列（每日快取）
var _divEstResult = null;  // 計算結果，供折疊重繪
var _divEstOpen = {};      // code -> 是否展開
var _divLentOpen = {};     // 'code|除息日' -> 借券拆分是否展開（個股明細、本月除息個股共用）
var _divByCode = {};       // code -> e添富配息列（本次載入）
var _divRecMap = {};       // code -> 已取得的配息紀錄（e添富 或 Yahoo 後備）；換股試算共用

function _divTwDate() {
  var tw = new Date(Date.now() + 8 * 3600000);
  return { y: tw.getUTCFullYear(), iso: tw.toISOString().slice(0, 10) };
}

// e添富 HTML → [{code,name,exDate(ISO),payDate,amount(number|null)}]
function parseEtfDividendHtml(html) {
  var doc = new DOMParser().parseFromString(html, 'text/html');
  var rocToISO = function (s) {
    var m = (s || '').match(/(\d+)年(\d+)月(\d+)日/);
    return m ? (+m[1] + 1911) + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : null;
  };
  var best = null, bestN = 0;
  doc.querySelectorAll('table').forEach(function (t) {
    var n = t.querySelectorAll('tbody tr').length; if (n > bestN) { bestN = n; best = t; }
  });
  if (!best) return [];
  var out = [];
  best.querySelectorAll('tbody tr').forEach(function (tr) {
    var td = tr.querySelectorAll('td'); if (td.length < 7) return;
    var t = function (i) { return (td[i].textContent || '').trim(); };
    var a = parseFloat(t(5));
    var ex = rocToISO(t(2));
    if (!ex) return;
    out.push({ code: t(0), name: t(1), exDate: ex, payDate: rocToISO(t(4)), amount: isNaN(a) ? null : a });
  });
  return out;
}

// ── 記錄失敗時一併寫出來源 ──
//
// 這一頁同時向四個地方要資料：CMoney（主要配息）、Yahoo（上櫃與債券 ETF 的後備）、
// e添富（上市全市場）、官方除權息歷史（TPEx 與 TWSE）。網路層斷掉時瀏覽器一律
// 只給一句 Failed to fetch，沒有網址也沒有代號，所以燈上那一行指不出是哪一條路。
// 2026-12-09 10:41 實例：燈上只有「Failed to fetch」，要逐條試才知道斷在哪裡。
//
// hush 只讀 name 與 message 兩個欄位，所以回一個普通物件就夠，不必造 Error。
// 同一種訊息在面板上只佔一列、重複只加次數，而來源與代號接在訊息裡，
// 等於每一檔各自一列，一眼看得出是單一檔的問題還是整條路斷了。
function _divSrcTag(src, e) {
  return { name: (e && e.name) || 'Error',
           message: src + '：' + ((e && e.message) ? e.message : String(e)) };
}
function _divHostOf(u) {
  var m = /^https?:\/\/([^/]+)/.exec(String(u || ''));
  return m ? m[1] : String(u || '').slice(0, 40);
}

async function fetchEtfDividendList(force) {
  var day = _divTwDate().iso;
  var lsKey = 'etf_div_list_v1';
  if (!force) {
    if (_divEstRows && _divEstRows.day === day) return _divEstRows.rows;
    try { var c = JSON.parse(localStorage.getItem(lsKey) || 'null'); if (c && c.day === day) { _divEstRows = c; return c.rows; } } catch (e) {}
  }
  var yr = _divTwDate().y;
  var qs = '?stkNo=&startDate=' + (yr - 1) + '&endDate=' + yr;
  // 先直連，代抓留作後路。
  //
  // 2026-12-13 安燈：這份清單連三次抓不到，訊息寫「回應無資料」。實際回來的是
  //   「因為安全性考量，您所執行的頁面無法呈現 ... 錯誤代碼：7692643790666366487」
  // 證交所的防護擋掉了代抓用的 Google 伺服器 IP，是間歇性的（同一天稍早抓得到）。
  // 從使用者自己的瀏覽器直連 /rwd/ 這支拿得到完整 894 筆，證交所這支帶 CORS 標頭。
  // 把 Google 從路徑上拿掉，失敗率才不是別人說了算。
  var directUrl = 'https://www.twse.com.tw/rwd/zh/ETFortune/dividendList' + qs;
  var proxyUrl = 'https://www.twse.com.tw/zh/ETFortune/dividendList' + qs;
  var rows = [], text = '', viaProxy = false;
  try {
    var dr = await _divFetchT(directUrl, 40000);
    if (!dr.ok) throw new Error('direct HTTP ' + dr.status);
    text = await dr.text();
    rows = parseEtfDividendHtml(text);
    if (!rows.length) throw new Error('direct 無表格');
  } catch (de) {
    viaProxy = true;
    var r = await _divFetchT(NEWS_GAS_URL + '?urltext=' + encodeURIComponent(proxyUrl), 40000);
    if (!r.ok) throw new Error('e添富 HTTP ' + r.status);
    text = await r.text();
    // GAS 端錯誤（如 urlfetch 配額爆掉）會回 JSON {"error":...} → 丟出可讀訊息，不要當 HTML 解析
    if (text.charAt(0) === '{') {
      var je = null;
      try { je = JSON.parse(text); } catch (pe) { hush('dividend-est', pe); }
      if (je && je.error) throw new Error(je.error);
    }
    rows = parseEtfDividendHtml(text);
  }
  // 空結果不可快取成當日資料。訊息要分得出「被擋」與「真的沒有」：
  // 寫成「無資料」會讓人去查資料對不對，但該查的是這條路通不通。
  if (!rows.length) {
    if (/安全性考量|SECURITY REASONS/.test(text)) {
      var ec = (text.match(/錯誤代碼：(\d+)/) || [])[1];
      throw new Error('證交所擋下' + (viaProxy ? '代抓的伺服器' : '這次連線')
        + '（來源端防護，非資料問題，稍後再試）' + (ec ? '，錯誤代碼 ' + ec : ''));
    }
    throw new Error('e添富回應沒有表格（' + (viaProxy ? '經代抓' : '直連')
      + '，收到 ' + text.length + ' 位元組，來源異常，稍後再試）');
  }
  _divEstRows = { day: day, rows: rows };
  try { localStorage.setItem(lsKey, JSON.stringify(_divEstRows)); } catch (e) {}
  return rows;
}

// Yahoo 配息後備（GAS ?code=）：e添富（上市）沒有的持股（上櫃/債券 ETF）用此補；每日快取
// fetch 加逾時：GAS 偶發卡住不回應；但正常回應也可能慢到 28 秒（實測 2026-09-13），逾時取 40 秒。
// 各檔並行抓取，所以最壞情況是整頁多等 40 秒，不是每檔累加。
// 沒有逾時的 await 會讓整個股利估算頁停在「讀取中」；逾時即丟錯，由呼叫端的 try/catch 當作抓取失敗。
function _divFetchT(url, ms) {
  var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms) : null;
  return fetch(url, ctl ? { signal: ctl.signal } : undefined)
    .finally(function () { if (timer) clearTimeout(timer); });
}

// ── 外部資料來源：直連優先，失敗退回 GAS 代理 ──
//
// 為什麼要直連：2026-11-09 安燈抓到兩筆失敗，配息資料 ×19（TWSE ETF/productContent）、
// ETF 篩選 ×17（TWSE exRight/TWT49U），錯誤都是
//   Unexpected token '<', "<html><hea"... is not valid JSON
// 也就是 TWSE 回了 HTML 給 Google 的伺服器。同一時刻從本機直連同一個網址拿到的是
// 完整 JSON（86 筆）。所以壞的不是我們的程式、也不是資料，是中間多出來的那一層。
//
// 哪些能直連：實測只有 www.twse.com.tw 的回應帶 Access-Control-Allow-Origin: *。
// TPEx、mis.twse、openapi.twse、Yahoo 都沒有，瀏覽器直連必定失敗 —— 那些就不試，
// 不浪費一次請求。
//
// 為什麼仍保留代理當後路：TWSE 哪天拿掉 CORS 標頭，這幾支會整個斷掉。
// 兩段式的話只是退回現在的行為。
//
// 直連回 200 但內容是 HTML 也算失敗：那正是這次遇到的樣子，只看 HTTP 狀態碼攔不到。
var DIV_DIRECT_HOSTS = ['https://www.twse.com.tw/'];
function _divRespOf(txt, status) {
  return {
    ok: status >= 200 && status < 300, status: status,
    text: function () { return Promise.resolve(txt); },
    json: function () { try { return Promise.resolve(JSON.parse(txt)); } catch (e) { return Promise.reject(e); } }
  };
}
function _divViaFetch(u, ms) {
  var t = ms || 40000;
  var proxy = function () { return _divFetchT(NEWS_GAS_URL + '?url=' + encodeURIComponent(u), t); };
  var direct = DIV_DIRECT_HOSTS.some(function (h) { return String(u).indexOf(h) === 0; });
  if (!direct) return proxy();
  return _divFetchT(u, t).then(function (r) {
    if (!r.ok) throw new Error('direct HTTP ' + r.status);
    return r.text();
  }).then(function (txt) {
    // 退回代理的情況不點安燈：那是已經復原的失敗，亮燈只會讓燈失去意義。
    // 兩邊都失敗時，呼叫端原本的 catch 會記。
    if (/^\s*</.test(txt)) throw new Error('direct returned HTML');
    return _divRespOf(txt, 200);
  }).catch(function () { return proxy(); });
}

async function fetchYahooDiv(code, force) {
  var day = _divTwDate().iso, lsKey = 'divest_yf_v1', cache = { day: day, map: {} };
  try { var c = JSON.parse(localStorage.getItem(lsKey) || 'null'); if (c && c.day === day) cache = c; } catch (e) {}
  // 空陣列在 JS 為 truthy → 需明確檢查長度，否則一次抓取失敗會讓該檔整天都讀到空快取
  if (!force && cache.map[code] && cache.map[code].length) return cache.map[code];
  var recs = [];
  try {
    var r = await _divFetchT(NEWS_GAS_URL + '?code=' + encodeURIComponent(code), 40000);
    var j = await r.json();
    if (j.stat === 'OK') {
      (j.dividends || []).forEach(function (d) {
        if (!(d.amount > 0)) return;
        var ex = new Date(d.date * 1000 + 8 * 3600000).toISOString().slice(0, 10);
        var pay = d.payDate ? new Date(d.payDate * 1000 + 8 * 3600000).toISOString().slice(0, 10) : null;
        recs.push({ code: code, name: (_contracts[code] && _contracts[code].name) || '', exDate: ex, payDate: pay, amount: d.amount });
      });
    }
  } catch (e) { hush('dividend-est', _divSrcTag('Yahoo 配息 ' + code, e)); }
  // 只快取有內容的結果；抓取失敗（空）不寫入，下次進頁面會自動重試
  if (recs.length) {
    cache.map[code] = recs;
    try { localStorage.setItem(lsKey, JSON.stringify(cache)); } catch (e) {}
  }
  return recs;
}

// 依除息日間隔中位數推頻率（月數）：月配1/季配3/半年6/年配12
// 紀錄不足 2 筆時無從推算：債券 ETF（代號末碼 B）新上市幾乎都是月配 → 回月配，
// 否則沿用年配保守值。避免新上市月配債 ETF 的年殖利率被低估 12 倍。
function _divInferStepFallback(recs) {
  var code = (recs && recs[0] && recs[0].code) || '';
  return /^00\d+B$/.test(String(code)) ? 1 : 12;
}
function _divInferStep(recs) {
  var ov = _divFreqOverride(recs && recs[0] && recs[0].code);
  if (ov) return ov;
  if (recs.length < 2) return _divInferStepFallback(recs);
  var gaps = [];
  for (var i = 1; i < recs.length; i++) {
    var a = recs[i - 1].exDate, b = recs[i].exDate;
    var g = (+b.slice(0, 4) * 12 + +b.slice(5, 7)) - (+a.slice(0, 4) * 12 + +a.slice(5, 7));
    if (g > 0) gaps.push(g);
  }
  if (!gaps.length) return _divInferStepFallback(recs);   // 有多筆但同月除息等情況，同樣無從推算
  gaps.sort(function (x, y) { return x - y; });
  var n = gaps.length;
  var med = n % 2 ? gaps[(n - 1) / 2] : (gaps[n / 2 - 1] + gaps[n / 2]) / 2;
  // 放寬分界：季配 gap≈3(2–4)、半年配≈6(5–9)、避免把半年配誤判成年配
  // 雙月配（間隔 2 個月）原本被歸成季配 → 年配息次數少算（6 次算成 4 次）
  return med <= 1.4 ? 1 : (med <= 2.4 ? 2 : (med <= 4.5 ? 3 : (med <= 9 ? 6 : 12)));
}

// 缺發放日時的推算值：除息日 ＋ 28 天。
// 實際間隔多為 27–30 天（例：00988B 9/15→10/15、00918 9/18→10/15、00404A 9/16→10/13）。
// 原本用「＋1 個月」：月初除息會被推到下個月（00981B 3/3 除息被算成 4 月發放，並與 3/19 那次撞在同月），
// 月底除息還會產生 2026-02-31 這種不存在的日期。
// 辦公日曆（行政院人事行政總處／政府資料開放平臺 14718，由 workday.py 每年抓一次）。
// 同時涵蓋國定假日、彈性放假，以及「補班的星期六」——只看星期幾這兩種都會算錯。
var _wdOff = null, _wdYears = null;
var _wdReady = fetch('data/workday.json', { cache: 'no-cache' })
  .then(function (r) { return r.ok ? r.json() : null; })
  .then(function (j) {
    if (!j || !j.off) return;
    _wdOff = {}; j.off.forEach(function (d) { _wdOff[d] = 1; });
    _wdYears = j.years || null;
  })
  .catch(function (e) { hush('dividend-est', e); });

// 這一天放不放假。辦公日曆沒涵蓋到的年份回 null，由呼叫端退回只看週六日。
function _divIsOff(iso) {
  if (!_wdOff || !_wdYears) return null;
  var y = +iso.slice(0, 4);
  if (_wdYears.indexOf(y) < 0) return null;
  return !!_wdOff[iso];
}

// 公告發放日落在非上班日時，銀行實際入庫順延到下一個上班日。
// 實測兩筆：00981B 公告 10/17（週六）實際 10/19 入帳、00988B 公告 10/10（週六）實際 10/12。
// 有辦公日曆就逐日往後找上班日（含國定假日與補班）；沒有涵蓋到的年份退回只跳過週六日。
// 全部走 UTC，避免時區讓日期跑掉。
function _divPayRoll(iso) {
  if (!iso) return iso;
  var d = new Date(iso + 'T00:00:00Z');
  for (var i = 0; i < 14; i++) {
    var cur = d.toISOString().slice(0, 10), off = _divIsOff(cur);
    if (off === null) { var g = d.getUTCDay(); off = (g === 0 || g === 6); }
    if (!off) return cur;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return iso;                                  // 連 14 天都放假＝資料有問題，原值回去
}

function _divDerivePay(exIso) {
  if (!exIso) return null;
  return new Date(Date.parse(exIso) + 28 * 86400000).toISOString().slice(0, 10);
}
// 2026-02-31 這類不存在的日期 → 收到該月最後一天
function _divClampIso(iso) {
  var y = +iso.slice(0, 4), m = +iso.slice(5, 7), d = +iso.slice(8, 10);
  var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return iso.slice(0, 8) + ('0' + Math.min(d, last)).slice(-2);
}
function _addMonths(iso, n) {
  var y = +iso.slice(0, 4), m = +iso.slice(5, 7) - 1, d = iso.slice(8, 10);
  var t = y * 12 + m + n;
  return Math.floor(t / 12) + '-' + ('0' + (t % 12 + 1)).slice(-2) + '-' + d;
}

// 單檔當年 1–12 月，依「發放月」分組（跨年：去年12月除息→今年1月發放算今年）
// 已過發放日=已領(actual)、未來=預估(est)。發放日：有則用，無則「除息月＋1」推導。
// 某次除息可領股數＝除息日當時實際持有的股數，由兩部分組成：
//   1) 目前仍持有的批次（建倉明細 _lotsMap）：建倉日早於除息日才算
//      （除息日當天（含）之後才買進的領不到，例：9/1 除息、9/1 買進 → 不計）
//   2) 已賣出的批次（已實現損益明細 _soldLotsMap）：建倉日早於除息日、且賣出日在除息日當天（含）之後才算
//      （除息日當天賣出仍可領；除息日前就賣掉的領不到）
// 少了第 2 部分時，除息後才賣掉的張數會被漏算（00981B：7/21 除息時持有 322 張，8/25、9/1 各賣 50 張，
// 原本只算到現存 222 張，8 月發放估 $13,986，實際 $20,286）。
// 無建倉明細（Firestore 後備、或該檔查不到）時退回總股數，行為與加這段之前相同。
function _divSharesAsOf(code, exDate, fallback) {
  var lots = ((typeof _lotsMap !== 'undefined') && _lotsMap[String(code)]) || [];
  var sold = _soldLotsMap[String(code)] || [];
  // 已出清的檔（例 00900）沒有建倉明細，只有已賣出批次 → 也要走下面的重建，不能直接回 fallback(0)
  if ((!lots.length && !sold.length) || !exDate) return fallback;
  var s = 0;
  lots.forEach(function (l) { if (l.date < exDate) s += l.shares; });
  (_soldLotsMap[String(code)] || []).forEach(function (l) {
    if (l.buy < exDate && l.sell >= exDate) s += l.shares;
  });
  return s;
}

// 券商實領核對：每個已賣出批次，券商有「持有期間實領股利」；拿我們的除息紀錄重算同一段期間應領金額比對。
// 不符代表除息紀錄缺漏或金額錯（例：少一次除息 → 每股差額剛好是那次的金額）。只能發現「有缺」，不知道缺哪天。
// 建倉早於我們最早一筆除息紀錄的批次無從比對（資料不足），略過不計。
function _divBrokerCheck(code) {
  var lots = (_soldLotsMap[String(code)] || []).filter(function (l) { return l.exdiv != null; });
  var recs = ((typeof _divRecMap !== 'undefined' && _divRecMap[code]) || []).filter(function (r) { return r.exDate && r.amount > 0; });
  if (!lots.length || !recs.length) return null;
  var first = recs.reduce(function (m, r) { return r.exDate < m ? r.exDate : m; }, recs[0].exDate);
  var bad = [], n = 0;
  lots.forEach(function (l) {
    if (l.buy < _addMonths(first, -1)) return;                // 資料涵蓋不到該批的全部持有期間
    n++;
    var ps = recs.filter(function (r) { return r.exDate > l.buy && r.exDate <= l.sell; })
      .reduce(function (a, r) { return a + r.amount; }, 0);
    var diff = l.exdiv - ps * l.shares;
    if (Math.abs(diff) > Math.max(2, l.shares * 0.0005)) bad.push({ buy: l.buy, sell: l.sell, shares: l.shares, broker: l.exdiv, ours: Math.round(ps * l.shares), perShare: diff / l.shares });
  });
  return n ? { n: n, bad: bad } : null;
}

// 已賣出批次：券商已實現損益（近 12 個月，API 查詢區間上限即 12 個月）逐筆展開明細，
// 明細列出該次賣出所沖銷的各買進批次（買進日、股數）。
// 12 個月足夠：今年度估算最早的除息在 1 月，更早賣掉的批次不可能在今年除息日還持有。
// 結果 → _soldLotsMap[code] = [{ buy, sell, shares }]；查詢失敗時維持空表（退回只算現存批次）。
var _soldLotsMap = {}, _soldLotsDay = null;
async function _divLoadSoldLots(force) {
  var today = _divTwDate().iso;
  if (!force && _soldLotsDay === today) return;
  // 當日快取（localStorage）：每筆賣出都要查一次明細（近 12 個月可達數十支），每次重新整理都重打會撞到券商流量上限
  if (!force) {
    try {
      var c0 = JSON.parse(localStorage.getItem('divest_soldlots_v1') || 'null');
      if (c0 && c0.day === today && c0.map) { _soldLotsMap = c0.map; _soldLotsDay = today; return; }
    } catch (e) {}
  }
  var begin = new Date(Date.parse(today) - 364 * 86400000).toISOString().slice(0, 10);
  try {
    var pl = await brokerPost('profit_loss', { begin_date: begin, end_date: today, unit: 'Share' });
    var sells = (pl || []).filter(function (x) { return x && x.quantity > 0 && isEtfCode(String(x.code)); });
    var map = {};
    await Promise.all(sells.map(async function (x) {
      try {
        var det = await brokerPost('profit_loss_detail', { detail_id: x.id, unit: 'Share' });
        (det || []).forEach(function (d) {
          if (!(d.quantity > 0) || !d.date) return;
          var code = String(x.code);
          (map[code] = map[code] || []).push({ buy: d.date, sell: x.date, shares: d.quantity,
            exdiv: d.ex_dividend_amt != null ? +d.ex_dividend_amt : null });   // 券商記錄該批持有期間實領股利
        });
      } catch (e) { console.warn('[已實現損益明細] ' + x.code + ' ' + x.date, e); }
    }));
    _soldLotsMap = map;
    _soldLotsDay = today;
    try { localStorage.setItem('divest_soldlots_v1', JSON.stringify({ day: today, map: map })); } catch (e) {}
  } catch (e) { console.warn('[已實現損益] 讀取失敗，過去月份僅以現存批次計算', e); }
}

function computeEtfYear(recs, shares, todayIso, year, code, forceStep) {
  recs = recs.filter(function (r) { return r.exDate; }).sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  if (!recs.length) return null;
  // 一筆金額都沒有（例：剛掛牌、只有一筆已公告除息日但金額待公告）→ 沒有可推估的基準。
  // 不擋的話 lastAmt 會是 0，整年估算顯示 0 元，看起來像「確定不配」，比不列更誤導。
  // 除息日曆不受影響，那裡本來就會把 amount=null 顯示成「待公告」。
  if (!recs.some(function (r) { return r.amount != null; })) return null;
  var lastAmt = 0;
  for (var i = recs.length - 1; i >= 0; i--) { if (recs[i].amount != null) { lastAmt = recs[i].amount; break; } }
  // 缺發放日：沿用該檔最近一次有公告發放日的間隔（各投信天數不同，00984D 約 22 天、00981B 約 28 天），
  // 沒有可參考的紀錄才用 _divDerivePay 的 28 天。手動只填除息日（例 00984D 10/05）時發放月才不會被推錯。
  var gapDays = null;
  for (var gi = recs.length - 1; gi >= 0; gi--) {
    if (recs[gi].payDate) {
      var gd = Math.round((Date.parse(recs[gi].payDate) - Date.parse(recs[gi].exDate)) / 86400000);
      if (gd >= 7 && gd <= 60) { gapDays = gd; break; }
    }
  }
  // 唯一的發放日出口：順延在這裡做一次，月份總覽／本月發放／發放日曆／現金流才會一致
  var payOf = function (r) {
    if (r.payDate) return _divPayRoll(r.payDate);
    if (gapDays == null || !r.exDate) return _divPayRoll(_divDerivePay(r.exDate));
    return _divPayRoll(new Date(Date.parse(r.exDate) + gapDays * 86400000).toISOString().slice(0, 10));
  };

  // 一個發放月可能有兩次除息（00981B：3/3、3/19 兩次除息分別在 3、4 月發放；推算發放日若撞月不能互相覆蓋）
  // → 一律以「發放月｜除息日」為鍵，真實紀錄與預估都是。
  //
  // 原本預估那兩段另外用一個「這個月有沒有東西」的旗標，撞月就跳過，等於整筆丟掉。
  // 2026-12-04 實測：全市場 217 檔裡有 10 檔月配因此少算，00406A 2027 年只排得出 11 筆
  // （2/02 除息、加上這檔實際的 27 天落差變成 3/01 發放，又碰上二二八補假順延到 3/02，
  // 撞上三月自己那一筆就被丟掉），全年少 13,800。00946、00950B、00953B、00985B 各少兩個月。
  // 一個月發兩次本來就會發生：這檔 2026 年 10 月真的沒發、11 月真的發了兩次。
  var byMonth = {};
  // ── 除息結構：與年度結構分開 ──
  //
  // byMonth 是以發放月編排的，年度總額、月份總覽、現金流都靠它，所以它只能收
  // 發放年是今年的，而且已經領完的月份不再往回補。這兩道篩選是為了「今年收到多少錢」
  // 而設的，可是「本月除息個股」問的是「這個月誰除息」，錢哪一年入帳是另一回事。
  // 過去它從 byMonth 挑除息日落在本月的，於是連帶吃到那兩道篩選，每年十二月都會漏：
  //
  //   2026-12-09 實例：除息日曆列出 12/16 的 00404A、00934、00981A、00999A 與
  //   12/18 的 00918（發放日都在 2027 年 1 月），本月除息個股一檔都沒有，
  //   只剩發放日同樣落在十二月的 00984D 與 00406A。
  //
  //   2026-12-10 實測（假資料）：月配檔 11/20 除息、12/07 發放已入帳，接下來 12/18
  //   還有一輪，投影出來的發放月同樣是 12 月，被「已經領完的月份不補」丟掉，整輪不見。
  //   另一檔除息到發放約 25 天的月配，12/16 那一輪發放跨到明年一月，byMonth 根本不收。
  //
  // 所以除息自己一份 byEx，收「除息年是今年」的每一輪，不管錢哪一年入帳；
  // 刻意不併進 byMonth，併進去會讓今年的年度總額多算明年才入帳的錢。
  var byEx = {};
  var lastRealEx = recs[recs.length - 1].exDate;
  recs.forEach(function (r) {
    var pay = payOf(r); if (!pay) return;
    var py = +pay.slice(0, 4);
    if (r.exDate && +r.exDate.slice(0, 4) === year) {
      byEx[r.exDate] = { month: +pay.slice(5, 7), exDate: r.exDate, payDate: pay,
        derivedPay: !r.payDate, perShare: r.amount != null ? r.amount : lastAmt,
        status: pay <= todayIso ? 'actual' : 'est' };
    }
    if (py !== year) return;   // 只算發放年為今年者
    var pm = +pay.slice(5, 7);
    byMonth[pm + '|' + r.exDate] = {
      month: pm, exDate: r.exDate, payDate: pay, derivedPay: !r.payDate,
      perShare: r.amount != null ? r.amount : lastAmt,
      status: pay <= todayIso ? 'actual' : 'est'
    };
  });
  // 預估（僅補未填、晚於最後已領月的發放月）
  var lastActualM = 0;
  Object.keys(byMonth).forEach(function (k) { var e = byMonth[k]; if (e.status === 'actual' && e.month > lastActualM) lastActualM = e.month; });
  var hasPrior = recs.some(function (r) { var p = payOf(r); return p && +p.slice(0, 4) === year - 1; });
  if (hasPrior && !forceStep) {
    // 有去年同期：以「去年發放月 ＋12」投影（自然吻合不規則配息的實際月份）
    //
    // 哪幾筆還要投影，照順序對應，不看月份：去年第 1 筆對今年第 1 筆、第 2 筆對第 2 筆。
    // 今年已經有幾筆真實紀錄，就從去年的第幾筆之後開始投影。
    // 原本用「這個月有沒有東西」判斷，去年同一個月發兩次時第二次會被當成重複而丟掉；
    // 公告是照先後順序出來的，所以順序對應既不會重複算已公告的，也不會因為撞月少一筆。
    var priorPays = recs.map(function (r) { return { r: r, pay: payOf(r) }; })
      .filter(function (x) { return x.pay && +x.pay.slice(0, 4) === year - 1; })
      .sort(function (a, b) { return a.pay < b.pay ? -1 : 1; });
    // ── 換配息週期的那一年：退場的舊週期不要再投影 ──
    //
    // 00770 原本連續七年一月除息，2026 年改制，多出 9/16 那一次。
    // 去年有兩筆，照順序對應就投影成明年兩筆，但一月那一輪已經不存在了。
    //
    // 判斷依據是「這一檔一年該配幾次」，而且只採信可靠來源（手動登錄／MoneyDJ／
    // 交易所官方規格）。從除息紀錄推出來的頻率不能拿來當上限：換週期那一年的紀錄
    // 本來就不規則，推出來的頻率是錯的，用錯的數字去砍會砍掉真的會配的。
    //
    // 只套用在季配以上。月配與雙月配的發放日往後挪個幾天就可能讓某一個年度多出一筆
    // （二月只有 28 天，月初除息的常被擠到三月），那筆錢是真的領得到的，不能砍。
    // 季配間隔三個月，一個年度最多排得下四次，多出來的一定是換週期，不是日期位移。
    var ovStep = (typeof _divFreqOverride === 'function') ? _divFreqOverride(code) : null;
    var pend = priorPays.slice(Object.keys(byMonth).length);
    if (ovStep && ovStep >= 3) {
      var room = Math.round(12 / ovStep) - Object.keys(byMonth).length;
      if (room < 0) room = 0;
      if (pend.length > room) pend = pend.slice(pend.length - room);   // 留新的那一輪
    }
    // ── 除息結構自己的投影 ──
    //
    // 不能共用上面那一條。上面是以「去年的發放」為錨點照順序對應的，
    // 去年十二月除息、今年一月發放的那一輪，發放年算今年，所以不在去年的發放序列裡，
    // 於是它 ＋12 之後的「今年十二月除息」也推不出來（上面第二個實測案例就是這個形狀）。
    // 除息結構要問的是「今年誰除息」，錨點就得換成去年的除息。
    //
    // 投影規則與上面完全相同（去年那一筆 ＋12 個月），所以同一輪在兩邊算出來的
    // 除息日與發放日一致，不會各推各的。差別只在列舉哪些錨點、以及留下哪些。
    // 換配息週期砍掉退場輪次那一道照樣套用：那一輪是真的不存在了，除息也一樣不會發生。
    var priorEx = recs.filter(function (r) { return r.exDate && +r.exDate.slice(0, 4) === year - 1; });
    var doneEx = recs.filter(function (r) { return r.exDate && +r.exDate.slice(0, 4) === year; }).length;
    var pendEx = priorEx.slice(doneEx);
    if (ovStep && ovStep >= 3) {
      var roomEx = Math.round(12 / ovStep) - doneEx;
      if (roomEx < 0) roomEx = 0;
      if (pendEx.length > roomEx) pendEx = pendEx.slice(pendEx.length - roomEx);
    }
    pendEx.forEach(function (r) {
      var pex = _divClampIso(_addMonths(r.exDate, 12));
      // 沒有「已經領完的月份不補」這一道：那是發放年的事。只擋已經發生過的除息，
      // 否則會把今年已公告的那幾輪再投影一次。
      if (+pex.slice(0, 4) !== year || pex <= lastRealEx || byEx[pex]) return;
      var ppay2 = _divPayRoll(_addMonths(payOf(r), 12));
      byEx[pex] = { month: +ppay2.slice(5, 7), exDate: pex, payDate: ppay2,
        derivedPay: true, perShare: lastAmt, status: 'est' };
    });
    pend.forEach(function (x) {
      var projPay = _divPayRoll(_addMonths(x.pay, 12)), pm = +projPay.slice(5, 7);
      if (pm <= lastActualM) return;     // 已經領完的月份不補，那是過去的事
      // derivedPay 一律 true：這一筆的發放日是「去年那一筆 ＋12 個月」投影出來的，
      // 不管去年那一筆當初有沒有公告過。原本寫 !r.payDate 等於把去年的公告狀態
      // 當成明年的，2026-11-20 實測有 29 格被標成已公告，裡面包含 2027 年的投影。
      byMonth[pm + '|proj|' + x.r.exDate] = { month: pm, exDate: x.r.exDate ? _divClampIso(_addMonths(x.r.exDate, 12)) : null, payDate: projPay, derivedPay: true, perShare: lastAmt, status: 'est' };
    });
  } else {
    // 新配息檔（無去年資料）：依頻率自最近一次發放往後推
    // 預估除息日＝最近一次除息日＋頻率月數（同日；月底不存在的日期往前收）；
    // 預估發放日＝預估除息日＋最近一次「除息→發放」天數（無公告發放日時即 28 天）。
    // 原本只推發放月、固定 15 日且無除息日：00984D 9/1 除息後的下一次（約 10/1 除息、10/23 發放）
    // 會出現在 10 月發放，卻因沒有除息日而不在「本月除息個股」，兩表 10 月合計對不起來。
    var step = _divInferStep(recs);
    var last = recs[recs.length - 1];
    var gap = Math.round((Date.parse(payOf(last)) - Date.parse(last.exDate)) / 86400000);
    for (var k = 1; k <= 24; k++) {
      var pex = _divClampIso(_addMonths(last.exDate, step * k));
      var ppay = _divPayRoll(new Date(Date.parse(pex) + gap * 86400000).toISOString().slice(0, 10));
      var yy = +ppay.slice(0, 4), mm = +ppay.slice(5, 7);
      if (yy > year + 1) break;
      // 除息年是今年就進除息結構，不管錢哪一年入帳
      if (+pex.slice(0, 4) === year && !byEx[pex]) {
        byEx[pex] = { month: mm, exDate: pex, payDate: ppay, derivedPay: true, perShare: lastAmt, status: 'est' };
      }
      if (yy === year + 1) continue;   // 跨年發放的不進 months
      // 撞到同一個發放月照放，鍵帶除息日所以不會互相覆蓋：每一次除息都是真的會配，
      // 只是落在哪個月由發放日決定。二月只有 28 天，月配的那一筆很容易被擠到三月。
      if (yy === year && mm > lastActualM) {
        byMonth[mm + '|proj|' + pex] = { month: mm, exDate: pex, payDate: ppay, derivedPay: true, perShare: lastAmt, status: 'est' };
      }
    }
  }

  // 年度結構與除息結構的每一列長得一樣，差別只在收進來的條件。走同一條組裝，
  // 兩邊的可領股數與借出拆分才不會有一天漂開。
  var mkRow = function (e) {
    var sh = _divSharesAsOf(code, e.exDate, shares);   // 逐次除息各自判定可領股數
    // 可領股數裡有幾股在除息日是借出狀態：那部分由借券人另付權益補償，與直接入帳分開到帳（見 lent-log.js）。
    // 查不到就是 null，畫面不拆。借出不會多於可領股數（除息後才買進又借出的那部分本來就領不到）。
    var ln = (typeof lentAt === 'function') ? lentAt(code, e.exDate, todayIso) : null;
    var lent = ln ? Math.min(ln.shares, sh) : 0;
    return { month: e.month, exDate: e.exDate, payDate: e.payDate, derivedPay: e.derivedPay,
      perShare: e.perShare, shares: sh, partial: sh !== shares, total: e.perShare * sh, status: e.status,
      lentShares: lent, lentTotal: e.perShare * lent, lentSrc: ln ? ln.src : null, lentDate: ln ? ln.date : null };
  };
  var months = Object.keys(byMonth).map(function (mk) { return mkRow(byMonth[mk]); });
  months.sort(function (a, b) { return (a.month - b.month) || ((a.exDate || '') < (b.exDate || '') ? -1 : 1); });
  // 除息結構：今年除息的每一輪，依除息日排序。不進年度總額，那是發放年的事。
  var exRows = Object.keys(byEx).map(function (mk) { return mkRow(byEx[mk]); });
  exRows.sort(function (a, b) { return (a.exDate || '') < (b.exDate || '') ? -1 : 1; });
  var actualTotal = 0, estTotal = 0;
  months.forEach(function (mo) { if (mo.status === 'actual') actualTotal += mo.total; else estTotal += mo.total; });
  return { months: months, exRows: exRows, actualTotal: actualTotal, estTotal: estTotal };
}


// ══════════════════════════════════════════════════════════════
// CMoney 配息頁：主要來源
// ══════════════════════════════════════════════════════════════
//
// 為什麼不是 e添富。e添富 是 TWSE 自己的頁，資料正確，但公告之後通常慢一到兩週
// 才進得去；CMoney 那一頁公告當天就有。發放日晚兩週才出現，代表月份總覽有兩週
// 會把「其實已經公告」的那筆畫成推算的，到帳月份可能差一個月。
//
// 用哪一頁。`forum/stock/<代號>?s=dividend` 是伺服器直出的，日期就在原始碼裡，
// 純 GET、不需權杖，現有的 GAS ?urltext= 代理就抓得到。
// 另一頁 `etf/tw/<代號>/cashdividend` 不要用：那張表是前端另打
// POST /api/customReport/.../JsonCsv 取的，要 Authorization: Bearer，直接呼叫回 401。
//
// 代價：CMoney 是一檔一個請求（e添富 是一次全市場）。實測一檔 2.4 秒、980KB，
// 解析 1 毫秒。所以存當日快取、併發上限 4，而且失敗不擋畫面——
// 擋不到的那幾檔自動退回 e添富，並把代號丟進提醒。
var CM_DIV_LS = 'cm_div_v1';
var CM_DIV_CONC = 4;          // 同時幾個請求。再高只是讓 GAS 排隊，不會更快
var _cmDiv = null;            // { day, by: { code: rows } }
var _divSrcErr = {};          // code -> 失敗原因；提醒那一頁會讀（_rmCondDivSrc）
var _cmDivBusy = false;       // 背景抓取中（避免重入時又開一輪）

function _cmDivLoad() {
  if (_cmDiv && _cmDiv.day === _divTwDate().iso) return _cmDiv;
  try {
    var c = JSON.parse(localStorage.getItem(CM_DIV_LS) || 'null');
    if (c && c.day === _divTwDate().iso) { _cmDiv = c; return c; }
  } catch (e) { hush('dividend-est', e); }
  _cmDiv = { day: _divTwDate().iso, by: {} };
  return _cmDiv;
}
function _cmDivSave() {
  try { localStorage.setItem(CM_DIV_LS, JSON.stringify(_cmDiv)); } catch (e) { hush('dividend-est', e); }
}

// ── 解析 ──
//
// 資料在 window.__NUXT__ 的 tableData 裡：
//   {formattedDate:"2026 M10", cashDividend:"0.500",
//    cashDividendExDate:"2026\u002F11\u002F17", cashDividendPaymentDate:"2026\u002F12\u002F11"}
//
// 日期一律是字面值，金額常被壓成變數別名（cashDividend:uV）。__NUXT__ 整包是
// 一個立即呼叫的函式，參數名就是那些別名、引數就是值，所以把兩邊對起來就解得開。
// 實測 3887 個參數對 3887 個引數，拆解耗時 1 毫秒。
// 對不起來（CMoney 改版）就只取日期，金額留空讓後備來補，不要猜。
function _cmDivParse(text) {
  var i = text.indexOf('window.__NUXT__=(function(');
  if (i < 0) return null;                       // 連 __NUXT__ 都沒有＝不是預期的頁
  var end = text.indexOf('<' + '/script>', i);
  var seg = text.slice(i, end < 0 ? text.length : end);
  if (seg.indexOf('cashDividendExDate') < 0) return [];   // 是那一頁，但這一檔沒有配息紀錄
  var map = null;
  try {
    var pm = seg.match(/^window\.__NUXT__=\(function\(([^)]*)\)/);
    var params = pm ? pm[1].split(',') : [];
    var j = seg.lastIndexOf('}('), k2 = seg.lastIndexOf('))');
    var args = (j >= 0 && k2 > j) ? seg.slice(j + 2, k2) : '';
    var out = [], depth = 0, q = null, cur = '', BS = String.fromCharCode(92);
    for (var k = 0; k < args.length; k++) {
      var ch = args.charAt(k);
      if (q) { cur += ch; if (ch === BS) { cur += args.charAt(++k); } else if (ch === q) q = null; continue; }
      if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
      if ('([{'.indexOf(ch) >= 0) depth++;
      if (')]}'.indexOf(ch) >= 0) depth--;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    if (params.length === out.length) {
      map = {};
      for (var p = 0; p < params.length; p++) map[params[p]] = out[p];
    }
  } catch (e) { hush('dividend-est', e); }

  var slash = String.fromCharCode(92) + 'u002F';
  var dt = function (v) { return v.split(slash).join('-').split('/').join('-'); };
  var re = /cashDividend:([^,]+),cashDividendExDate:"([^"]*)",cashDividendPaymentDate:"([^"]*)"/g;
  var rows = [], m;
  while ((m = re.exec(seg))) {
    var raw = m[1];
    if (raw.charAt(0) !== '"' && map && map[raw] !== undefined) raw = map[raw];
    var a = parseFloat(String(raw).replace(/"/g, ''));
    var ex = dt(m[2]), pay = dt(m[3]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ex)) continue;
    rows.push({ exDate: ex, payDate: /^\d{4}-\d{2}-\d{2}$/.test(pay) ? pay : null,
                amount: isNaN(a) ? null : a });
  }
  return rows;
}

async function fetchCmDiv(code, force) {
  code = String(code);
  var c = _cmDivLoad();
  if (!force && c.by[code]) return c.by[code];
  var url = 'https://www.cmoney.tw/forum/stock/' + encodeURIComponent(code) + '?s=dividend';
  var r = await fetch(NEWS_GAS_URL + '?urltext=' + encodeURIComponent(url));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  var t = await r.text();
  if (t.charAt(0) === '{') {                    // GAS 端自己的錯誤（配額等）回 JSON
    var je = null;
    try { je = JSON.parse(t); } catch (pe) { hush('dividend-est', pe); }
    if (je && je.error) throw new Error(je.error);
  }
  var rows = _cmDivParse(t);
  if (rows == null) throw new Error('頁面格式不符（找不到 __NUXT__）');
  rows.forEach(function (x) { x.code = code; });
  c.by[code] = rows;
  _cmDivSave();
  return rows;
}

// 同一個除息日兩邊都有時，CMoney 說了算；它沒有的那幾筆留著後備的。
// 金額 CMoney 解不出來（別名對不起來）就沿用後備的，不要把有的值蓋成空的。
function _divMergeCmRows(cm, base) {
  var byEx = {};
  (base || []).forEach(function (r) { if (r && r.exDate) byEx[r.exDate] = r; });
  (cm || []).forEach(function (r) {
    if (!r || !r.exDate) return;
    var b = byEx[r.exDate] || {};
    byEx[r.exDate] = {
      code: r.code || b.code, name: b.name || '',
      exDate: r.exDate,
      payDate: r.payDate || b.payDate || null,
      amount: (r.amount != null) ? r.amount : (b.amount != null ? b.amount : null)
    };
  });
  return Object.keys(byEx).sort().reverse().map(function (k) { return byEx[k]; });
}

// 當日快取裡已經有的那幾檔，直接併，不發請求。
function _cmDivHave(codes) {
  var c = _cmDivLoad();
  return codes.every(function (x) { return c.by[String(x)] !== undefined; });
}
function _divMergeCmCached(recMap, codes) {
  var c = _cmDivLoad();
  codes.forEach(function (code) {
    var rows = c.by[String(code)];
    if (rows && rows.length) recMap[code] = _divMergeCmRows(rows, recMap[code]);
  });
}

// 併發上限跑一輪，失敗的記進 _divSrcErr 供提醒讀，不擋畫面
async function _divMergeCm(recMap, codes, force) {
  var list = codes.slice(), idx = 0;
  var worker = async function () {
    while (idx < list.length) {
      var code = list[idx++];
      try {
        var rows = await fetchCmDiv(code, force);
        if (rows && rows.length) {
          recMap[code] = _divMergeCmRows(rows, recMap[code]);
          delete _divSrcErr[code];
        } else if (rows && !rows.length) {
          delete _divSrcErr[code];            // 那一頁在，只是這一檔沒有配息紀錄
        }
      } catch (e) {
        _divSrcErr[code] = String((e && e.message) || e);
        hush('dividend-est', _divSrcTag('CMoney ' + code, e));
      }
    }
  };
  var n = Math.min(CM_DIV_CONC, list.length);
  var ws = []; for (var i = 0; i < n; i++) ws.push(worker());
  await Promise.all(ws);
}

// ── 載入進度（股利估算整頁）──
//
// 原本整段 17 秒只有一行「讀取持股與配息資料…」，卡住與正常等待長得一模一樣。
//
// 階段權重取自實測，不平均分配：2026-12-13 以 17 檔持股連跑兩次，
//   券商庫存與行情 15519／15416 ms，佔整段 91%；
//   Yahoo 配息後備與官方規格 1529 ms（四檔併發）；
//   已賣出批次、e添富清單、TPEx 預告、除息日曆、借券張數每段都在 1 ms 以內（當日快取）。
// 平均分成八段的話，進度條會在第一格停 15 秒不動，等於沒有進度條。
//
// 條子走法：時間推進與階段下限取大的那個。
//   同一階段內沒有細部進度可報，所以照實測時間推進，但最多推到這一階段的上限；
//   階段跑完就把下限抬到該階段結束的位置。這樣早完成不會倒退，卡住也不會假裝前進。
var DIV_LOAD_T = [
  { lb: '讀取券商庫存與行情', ms: 15500 },
  { lb: '讀取配息紀錄與官方規格', ms: 1550 },
  { lb: '試算與繪製', ms: 50 }
];
var DIV_LOAD_TOT = DIV_LOAD_T.reduce(function (a, x) { return a + x.ms; }, 0);
var DIV_LOAD_STALL = DIV_LOAD_TOT * 2;
var _divLoadT0 = 0, _divLoadStage = 0, _divLoadTimer = null;

// 進度條的 HTML 由這裡出，配息變化那一頁的 _dtBar 也呼叫這支：同一個東西不畫兩套
function divProgBar(pct, warn) {
  return '<div class="dt-prog' + (warn ? ' dt-prog-warn' : '') + '">'
    + '<i style="width:' + Math.max(0, Math.min(100, pct)) + '%"></i></div>';
}

function _divLoadHtml() {
  var el = Date.now() - _divLoadT0, sec = Math.floor(el / 1000);
  var stall = el >= DIV_LOAD_STALL;
  var done = 0;
  for (var i = 0; i < _divLoadStage; i++) done += DIV_LOAD_T[i].ms;
  var cur = DIV_LOAD_T[Math.min(_divLoadStage, DIV_LOAD_T.length - 1)];
  var lo = done / DIV_LOAD_TOT, hi = (done + cur.ms) / DIV_LOAD_TOT;
  var pct = Math.min(hi, Math.max(lo, el / DIV_LOAD_TOT)) * 100;
  return '<div class="dt-wait">'
    + '<div>' + (stall
        ? '超過 ' + Math.round(DIV_LOAD_STALL / 1000) + ' 秒沒有回應，按頁首「重新載入整頁」。'
        : cur.lb + '…') + '</div>'
    + divProgBar(stall ? 100 : pct, stall)
    + '<div class="dt-wait-t">已等 ' + sec + ' 秒（一般約 '
      + Math.round(DIV_LOAD_TOT / 1000) + ' 秒）・第 ' + (Math.min(_divLoadStage, 2) + 1)
      + '／' + DIV_LOAD_T.length + ' 段</div></div>';
}
function _divLoadPaint() {
  var box = document.getElementById('divest-load-box');
  if (!box) { _divLoadStop(); return; }
  box.innerHTML = _divLoadHtml();
}
function _divLoadStop() {
  if (_divLoadTimer) { clearInterval(_divLoadTimer); _divLoadTimer = null; }
}
function _divLoadStart(wrap) {
  _divLoadT0 = Date.now(); _divLoadStage = 0;
  wrap.innerHTML = '<div id="divest-load-box">' + _divLoadHtml() + '</div>';
  _divLoadStop();
  _divLoadTimer = setInterval(_divLoadPaint, 1000);
}
function _divLoadNext(stage) { _divLoadStage = stage; _divLoadPaint(); }

async function startDividendEst(force) {
  var errEl = document.getElementById('divest-error');
  var wrap = document.getElementById('divest-wrap');
  var info = document.getElementById('divest-info');
  errEl.style.display = 'none';
  _divLoadStart(wrap);

  // 辦公日曆要在算發放日之前載好，否則第一次算出來的還是「只跳過週六日」的舊規則
  if (typeof _wdReady !== 'undefined') { try { await _wdReady; } catch (e) { hush('dividend-est', e); } }
  // 持股/股數（沿用行情引擎的 _sharesMap；失敗容忍）
  try { await ensureFeed(function (m) { info.textContent = m; }); } catch (e) { hush('dividend-est', e); }
  // ensureFeed 只在首次建立時讀庫存，之後直接沿用 → 盤中成交後張數會停在開頁時的值。
  // 按「重新整理」時強制重抓一次券商庫存（含建倉明細），可領張數才會跟上今日買賣。
  if (force && typeof refreshPositions === 'function') {
    info.textContent = '重抓券商庫存…';
    try { await refreshPositions(); } catch (e) { hush('dividend-est', e); }
  }
  _divLoadNext(1);                                   // 券商庫存與行情到此結束
  var shareMap = (typeof _sharesMap !== 'undefined' && _sharesMap) ? _sharesMap : {};
  var codes = Object.keys(shareMap).filter(isEtfCode);
  if (!codes.length) { _divLoadStop(); wrap.innerHTML = '<div class="modal-loading">無持有 ETF</div>'; return; }
  // 已賣出批次先載入（當日快取，通常瞬間完成）：需要它才知道哪些檔今年持有過、現在已出清
  await _divLoadSoldLots(force);
  var soldOut = Object.keys(_soldLotsMap).filter(function (c) {
    return isEtfCode(c) && !(shareMap[c] > 0) && _soldLotsMap[c].some(function (l) { return l.sell >= _divTwDate().y + '-01-01'; });
  });
  var allCodes = codes.concat(soldOut);

  var rows;
  try { rows = await fetchEtfDividendList(force); }
  catch (e) { _divLoadStop(); errEl.style.display = 'block'; errEl.textContent = 'e添富配息資料讀取失敗：' + e.message; wrap.innerHTML = ''; return; }

  // 依代號分組（e添富＝上市）
  var byCode = {};
  rows.forEach(function (r) { (byCode[r.code] = byCode[r.code] || []).push(r); });
  _divByCode = byCode;

  // e添富 沒有的持股（上櫃/債券 ETF）用 Yahoo 後備補
  var recMap = {}, missing = [];
  allCodes.forEach(function (code) {
    if (byCode[code] && byCode[code].length) recMap[code] = byCode[code];
    else missing.push(code);
  });
  await Promise.all(missing.map(async function (code) {
    try { var yr = await fetchYahooDiv(code, force); if (yr && yr.length) recMap[code] = yr; } catch (e) { hush('dividend-est', e); }
  }).concat([
    divMetaLoad(codes).catch(function (e) { hush('dividend-est', e); }),        // 官方 ETF 規格＋手動輸入（配息頻率估算要用，須在 computeEtfYear 前就緒；見 div-meta.js）
  ]));
  // 官方除權息歷史（補 e添富／Yahoo 漏掉的除息）：GAS 慢時 8 段要抓到一分鐘，不擋畫面——
  // 今日快取就緒 → 同步併入；否則先用現有資料顯示，背景抓完（完整）再重算一次，第二次即命中快取。
  if (!force && _divOffHistReady(codes)) {
    _divMergeOfficialHist(recMap, codes);
  } else if (!_divOffHistBusy) {
    _divOffHistBusy = true;
    if (_divOffHistStored()) _divMergeOfficialHist(recMap, codes);   // 前次完整資料先頂著（過去的除息不會變）
    _divLoadOfficialHist(codes, true).catch(function (e) { hush('dividend-est', e); }).then(function () {
      _divOffHistBusy = false;
      if (_divOffHistReady(codes)) startDividendEst(false);
    });
  }
  _divLoadNext(2);                                   // 配息紀錄與官方規格到此結束
  // 上櫃 ETF 的未來除息只有 TPEx 有；先確保當日快取存在（每日 1 次全市場），股利估算不再相依填息追蹤頁
  try { await fetchTpexExright(); } catch (e) { hush('dividend-est', e); }
  // Yahoo 下一期金額（div-mix.js 非同步載入）：沒等它就併，第一次進頁會少一筆金額
  if (typeof _dmReady !== 'undefined') { try { await _dmReady; } catch (e) { hush('dividend-est', e); } }
  // ── 主要來源：CMoney ──
  //
  // 公告當天就有，e添富 慢一到兩週，所以 CMoney 覆蓋在上面。
  // 但它是一檔一個請求：2026-11-20 實測 20 檔第一次要 117 秒，等它等不得。
  // 所以照官方除權息歷史那一套：當日快取有的先併上去頂著，缺的在背景抓，
  // 抓完再跑一次 startDividendEst（那時全部命中快取，瞬間完成）。
  // 抓不到的那幾檔自動留用 e添富／Yahoo 的結果，代號進提醒。
  _divMergeCmCached(recMap, allCodes);
  if (!_cmDivHave(allCodes) && !_cmDivBusy) {
    _cmDivBusy = true;
    _divMergeCm({}, allCodes, force).catch(function (e) { hush('dividend-est', e); })
      .then(function () { _cmDivBusy = false; startDividendEst(false); });
  }
  _divMergeAnnounced(recMap, allCodes);   // 併入已公告除息（TPEx 預告表／Yahoo／手動補登），估算改採實際公告值
  _divRecMap = recMap;   // 供換股試算與填息追蹤共用

  // 除息日曆（未來已公告）：本頁顯示，所以在本頁建。_rfBuildCalendar 的 TPEx 走當日快取，不會多打一次
  try {
    _rfCal = await _rfBuildCalendar(
      codes.filter(function (c) { return shareMap[c] > 0; }), _divTwDate().iso);
  } catch (e) { console.warn('[divest calendar]', e); _rfCal = _rfCal || []; }

  // 除息日借出張數（拆直接入帳／借券補償用）：computeEtfYear 是同步的，先載好
  if (typeof lentLoad === 'function') { try { await lentLoad(); } catch (e) { hush('dividend-est', e); } }

  var tw = _divTwDate();
  var stocks = [];
  allCodes.forEach(function (code) {
    var recs = recMap[code];
    if (!recs || !recs.length) return; // 不配息／未開始配息 → 不列
    var out = soldOut.indexOf(code) >= 0;
    var res = computeEtfYear(recs, shareMap[code] || 0, tw.iso, tw.y, code);
    if (!res || (!res.months.length)) return;
    if (out) {
      // 已出清：只留已有持股的那幾次（未來月份股數 0），今年一毛都沒領到就不列
      res.months = res.months.filter(function (m) { return m.shares > 0; });
      if (!res.months.length) return;
    }
    var name = (recs[0].name) || (_contracts[code] && _contracts[code].name) || '';
    var resNext = null;
    if (!out) {
      try { resNext = computeEtfNextYear(recs, res, shareMap[code], tw.iso, tw.y, code); } catch (e) { console.warn('[明年預估] ' + code, e); }
    }
    stocks.push({ code: code, name: name, res: res, resNext: resNext, soldOut: out, src: (byCode[code] && byCode[code].length) ? 'e添富' : 'Yahoo' });
  });
  if (!stocks.length) { _divLoadStop(); wrap.innerHTML = '<div class="modal-loading">持有 ETF 皆無配息紀錄</div>'; return; }
  stocks.sort(function (a, b) { return String(a.code).localeCompare(String(b.code), undefined, { numeric: true }); });

  _divLoadStop();
  _divEstResult = { stocks: stocks, year: tw.y };
  info.textContent = tw.y + ' 年・' + stocks.length + ' 檔配息 ETF';
  renderDividendEst();
  // 展開明細要用的整檔統計（與 ETF 評比同源），背景補，不擋畫面
  if (force) { _divEsDone = false; }
  _divEsPrep(stocks.map(function (x) { return x.code; }));
}

// ── 本月起 12 個月：把今年（res）與明年（resNext）的月份依「發放年月」接起來 ──
// 回傳的 month 改為欄位序號 1–12（第 1 欄＝本月），供 _divStatTableHtml 共用；labels 為各欄標題。
function _divRoll12(stocks) {
  var tw = _divTwDate(), y = tw.y, m0 = +tw.iso.slice(5, 7);
  var base = y * 12 + (m0 - 1);
  var labels = [], cal = [];
  for (var i = 0; i < 12; i++) {
    var t = base + i, yy = Math.floor(t / 12), mm = t % 12 + 1;
    labels.push((i === 0 || mm === 1) ? (yy % 100) + '/' + mm + '月' : mm + '月');   // 第一欄與跨年處標年份
    cal.push(mm);                                   // 日曆月（1–12），退休現金流的支出覆寫以此對應
  }
  var out = [];
  stocks.forEach(function (s) {
    var months = [];
    var add = function (res, yr) {
      (res && res.months || []).forEach(function (mo) {
        var idx = yr * 12 + (mo.month - 1) - base;
        if (idx < 0 || idx > 11) return;
        months.push(Object.assign({}, mo, { month: idx + 1 }));
      });
    };
    add(s.res, y);
    add(s.resNext, y + 1);
    if (months.length) out.push({ code: s.code, soldOut: s.soldOut, res: { months: months } });
  });
  return { stocks: out, labels: labels, cal: cal };
}

// 月份總覽的逐月合計，供退休現金流設定對照支出。
// 只有股利估算渲染過才有值（_divRoll 在 renderDividendEst 裡存下），沒有就回 null，
// 由呼叫端顯示「請先開啟股利估算頁」，不自己偷跑一次完整估算。
var _divRoll = null;
function divMonthlyTotals() {
  if (!_divRoll) return null;
  var rows = _divStatRows(_divRoll.stocks);
  var out = [];
  for (var i = 1; i <= 12; i++) {
    var amt = 0;
    rows.forEach(function (r) { amt += (r.m[i] || 0); });
    out.push({ i: i, label: _divRoll.labels[i - 1], m: _divRoll.cal[i - 1], amt: Math.round(amt) });
  }
  return out;
}

// ── 明年預估（依發放月）──
// 估算方式與今年相同（computeEtfYear）：
//   把今年各次配息（已發放＋預估，預估的金額＝最近一次已知金額）當作紀錄，年份改成明年再算一次 →
//   有完整一輪的檔以「今年發放月＋12」投影；今年還不滿一輪的新檔（例 00404A 9 月才首次除息）改依配息頻率往後推。
// 可領張數：明年除息日都在未來 → 等於目前持股（_divSharesAsOf 對未來日期即現存全部批次）。
function computeEtfNextYear(recs, res, shares, todayIso, year, code) {
  if (!res || !res.months.length) return null;
  var real = recs.filter(function (r) { return r.exDate; });
  var have = {};
  real.forEach(function (r) { have[r.exDate] = true; });
  var aug = real.map(function (r) { return Object.assign({ code: code }, r); });
  res.months.forEach(function (m) {
    if (!m.exDate || have[m.exDate]) return;           // 已是實際紀錄者不重複加
    aug.push({ code: code, exDate: m.exDate, payDate: m.payDate, amount: m.perShare, _proj: true });
  });
  aug.sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  var step = _divInferStep(real.map(function (r) { return Object.assign({ code: code }, r); }));
  var thisYearN = res.months.length;
  var forceStep = step && thisYearN < 12 / step;       // 今年不滿一輪 → 依頻率推
  return computeEtfYear(aug, shares, todayIso, year + 1, code, forceStep);
}

// ── 個股明細的排序 ──
// 與下方「月份總覽」同一套互動：點標題排序，再點一次換升降，選擇記在 localStorage。
// 預設 codeAsc：原本就是代碼順，預設不改既有行為；使用者點過之後記住他的選擇。
// 可排序的只有四欄（代碼、配息頻率、預估年殖利率、成本殖利率），其餘欄位排了沒有意義。
var DIV_EST_SORT_LS = 'divest_stock_sort_v1';
var _divEstSort = (function () {
  try { var v = localStorage.getItem(DIV_EST_SORT_LS); if (/^(code|yld|cyld|freq|trend|dir|yr12)(Asc|Desc)$/.test(v || '')) return v; } catch (e) {}
  return 'codeAsc';
})();
function divEstSort(key) {
  // 代碼預設升冪（小的在上）；頻率與殖利率預設降冪（配得密的、殖利率高的在上）：
  // 兩類欄位想先看到的那一端相反
  var first = (key === 'code') ? 'Asc' : 'Desc';
  _divEstSort = (_divEstSort === key + first) ? key + (first === 'Asc' ? 'Desc' : 'Asc') : key + first;
  try { localStorage.setItem(DIV_EST_SORT_LS, _divEstSort); } catch (e) { hush('dividend-est', e); }
  renderDividendEst();
}

// ── 配息月份（配息頻率欄的括號內容）──
// 來源是實際除息紀錄的「除息月」，不是官方規格的文字：官方寫法有十幾種格式，
// 而這一欄的頻率本來就是用除息間隔推出來的，月份跟著同一份資料才不會自相矛盾。
// 月配不列：十二個月全列等於沒講。
// 期數比應有的多（頻率剛改過、或有特別配息）時，取出現次數最多的那幾個月。
function _divFreqMonths(code, step) {
  if (!step || step < 2) return null;
  // 排序自己做：_divRecMap 給的是新到舊，不排就會算出負的間隔，
  // 下面「間隔是否等於頻率」的判定會整個相反
  var all = ((typeof _divRecMap !== 'undefined' && _divRecMap[code]) || [])
    .filter(function (r) { return r.exDate; })
    .slice().sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  if (!all.length) return null;
  var cut = _esIso(Date.parse(_divTwDate().iso) - 730 * 86400000);
  var recs = all.filter(function (r) { return r.exDate >= cut; });
  if (!recs.length) recs = all;                      // 近兩年沒有紀錄就用全部，不留空白
  var cnt = {};
  recs.forEach(function (r) { var mm = +r.exDate.slice(5, 7); cnt[mm] = (cnt[mm] || 0) + 1; });
  var ms = Object.keys(cnt).map(Number);
  var want = Math.round(12 / step);
  if (ms.length > want) {
    ms.sort(function (a, b) { return cnt[b] - cnt[a] || a - b; });
    ms = ms.slice(0, want);
  }
  ms.sort(function (a, b) { return a - b; });

  // ── 還沒走完一輪的補齊 ──
  // 章程訂的是「哪幾個月」，不是「每隔幾個月」，所以不能無條件照頻率往後推。
  // 00922 的條文是「每年 3 月、10 月起第 45 個營業日前進行分配」，
  // 三年七次除息的間隔是 5,7,5,7,5,7：半年配只代表一年兩次，不保證等距。
  // 反過來，季配與月配幾乎只有一種等距排法，實測也站得住腳
  // （00918 十四個間隔全是 3、00927 十三個全是 3、00981A 三個全是 3）。
  // 所以判斷依據取這一檔自己量到的間隔，不看頻率的名稱：
  //   量到的間隔全部等於頻率 → 往後推補齊，推出來的標「*」。
  //   量到的間隔有一個不等於頻率 → 不推，列已發生的並標「…」。
  var gaps = [];
  for (var i = 1; i < all.length; i++) {
    var a = all[i - 1].exDate, b = all[i].exDate;
    gaps.push((+b.slice(0, 4) * 12 + +b.slice(5, 7)) - (+a.slice(0, 4) * 12 + +a.slice(5, 7)));
  }
  var even = gaps.length ? gaps.every(function (g) { return g === step; }) : null;
  var derived = [];
  if (ms.length < want && even !== false) {
    var set = {};
    ms.forEach(function (m) { set[m] = 1; });
    var cur = ms[ms.length - 1], guard = 0;
    while (Object.keys(set).length < want && guard++ < 12) {
      cur = ((cur - 1 + step) % 12) + 1;
      if (set[cur]) break;                           // 繞回已有的月份：不再往下推
      set[cur] = 1; derived.push(cur);
    }
    ms = Object.keys(set).map(Number).sort(function (x, y) { return x - y; });
  }
  return ms.length ? { ms: ms, derived: derived, partial: ms.length < want,
                       measured: !!even } : null;
}

// 日期加月份（推算下次除息日用）。落到不存在的日期時退回該月最後一天。
function _divAddMonths(iso, n) {
  var y = +iso.slice(0, 4), m = +iso.slice(5, 7), d = +iso.slice(8, 10);
  var t = y * 12 + (m - 1) + n;
  var ny = Math.floor(t / 12), nm = t % 12 + 1;
  var lastDay = new Date(ny, nm, 0).getDate();
  if (d > lastDay) d = lastDay;
  return ny + '-' + ('0' + nm).slice(-2) + '-' + ('0' + d).slice(-2);
}

// ── 近期除息（原本只看本月）──
// 三層，優先序由確定到推算：
//   本月已公告 → 下一次已公告（除息日在今天之後）→ 用前次除息日加一個配息間隔推算。
// 只看本月的話，月份一過就整欄空白，看起來像沒有配息，實際是下一次還沒進到這個月。
function _divNearEx(s, step) {
  if (s.soldOut) return null;                        // 已出清：這次領不到，標了像有錢要進來
  var today = _divTwDate().iso, ym = today.slice(0, 7);
  var recs = ((typeof _divRecMap !== 'undefined' && _divRecMap[s.code]) || [])
    .filter(function (r) { return r.exDate; })
    .slice().sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
  var cur = recs.filter(function (r) { return r.exDate.slice(0, 7) === ym; })[0];
  if (cur) return { exDate: cur.exDate, amount: cur.amount, kind: 'cur' };
  var nxt = recs.filter(function (r) { return r.exDate > today; })[0];
  if (nxt) return { exDate: nxt.exDate, amount: nxt.amount, kind: 'next' };
  var last = recs[recs.length - 1];
  if (!last || !step) return null;
  return { exDate: _divAddMonths(last.exDate, step), amount: last.amount, kind: 'proj',
           fromDate: last.exDate };
}

// ── 年估算：本月起往後 12 個月的該檔總額 ──
// 起點與欄位範圍跟下方月份總覽完全一樣（同一個基準月、同樣只收 0 到 11 格），
// 所以這個數字等於該檔在月份總覽那一列的橫向合計。兩邊對不起來就是有一邊算錯。
// 含本月已入帳的那一筆：月份總覽第一格本來就是本月發放。
function _divYr12(s) {
  var tw = _divTwDate(), base = tw.y * 12 + (+tw.iso.slice(5, 7) - 1);
  var tot = 0, any = false;
  var add = function (res, yr) {
    (res && res.months || []).forEach(function (mo) {
      var idx = yr * 12 + (mo.month - 1) - base;
      if (idx < 0 || idx > 11) return;
      tot += mo.total; any = true;
    });
  };
  add(s.res, tw.y);
  add(s.resNext, tw.y + 1);
  return any ? tot : null;
}

// 每檔表頭的三個數字。抽出來是因為排序要先有值才排得了，
// 不能邊畫邊算 —— 原本是在渲染迴圈裡現算的。
function _divStockMetrics(s) {
  var _r = (typeof _rows !== 'undefined') && _rows[s.code];
  var price = (_r && _r.close != null) ? _r.close : ((typeof _contracts !== 'undefined' && _contracts[s.code] && _contracts[s.code].reference) || null);
  var _mos = s.res.months || [];
  // 代表性單次配息（每股）：優先用「下一次預估」，否則用最近一次已領
  var _rep = _mos.filter(function (m) { return m.status === 'est'; })[0] ||
    _mos.filter(function (m) { return m.status === 'actual'; }).slice(-1)[0];
  var repPS = _rep ? _rep.perShare : 0;
  // 配息頻率：與估算、換股試算共用 _divInferStep（含頻率覆寫與「紀錄不足」規則）
  var _recsAsc = ((typeof _divRecMap !== 'undefined' && _divRecMap[s.code]) || [{ code: s.code }])
    .slice().sort(function (a, b) { return (a.exDate || '') < (b.exDate || '') ? -1 : 1; });
  if (!_recsAsc[0].code) _recsAsc[0] = Object.assign({ code: s.code }, _recsAsc[0]);
  // step＝除息間隔月數（月配 1／雙月 2／季 3／半年 6／年 12），與配息資料頁的手動覆寫同一個來源
  var step = _divInferStep(_recsAsc);
  var annPerShare = repPS * (12 / step);
  // 預估年殖利率＝單次配息(每股) × 配息頻率 ÷ 現價（例：00988B 月配、0.157、現價 20 → 9.42%）
  var yld = (price && annPerShare) ? annPerShare / price * 100 : null;
  // 成本殖利率：分母換成持股成本均價（同持股庫存、同「本月除息個股」那張表）。
  // 預估年殖利率回答「現在進場能領多少」，成本殖利率回答「手上這批能領多少」。
  // 已出清的沒有成本基準。
  var _pos = (typeof _positions !== 'undefined' && _positions || [])
    .filter(function (p) { return String(p.code) === s.code; })[0];
  var costPx = (!s.soldOut && _pos && _pos.price > 0) ? _pos.price : null;
  var cyld = (costPx && annPerShare) ? annPerShare / costPx * 100 : null;
  // 當月已公告除息（含 TPEx 預告與手動補登）。已出清的不顯示：這次領不到，
  // 標在旁邊只會看起來像有錢要進來。
  var _ym = _divTwDate().iso.slice(0, 7);
  var ex = s.soldOut ? null : ((typeof _divRecMap !== 'undefined' && _divRecMap[s.code]) || [])
    .filter(function (r) { return r.exDate && r.exDate.slice(0, 7) === _ym; })
    .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; })[0];
  // 趨勢與走向取配息變化那一頁的判定，不自己再寫一套：同一檔在兩頁必須同一個說法
  var tnd = (typeof dtTrendOf === 'function') ? dtTrendOf(s.code) : null;
  return { price: price, yld: yld, cyld: cyld, ex: ex, step: step,
           fmo: _divFreqMonths(s.code, step),
           tnd: tnd, nearEx: _divNearEx(s, step), yr12: _divYr12(s) };
}

function renderDividendEst() {
  var wrap = document.getElementById('divest-wrap');
  if (!_divEstResult) return;
  var stocks = _divEstResult.stocks, year = _divEstResult.year;

  // 各月彙總
  var grandActual = 0, grandEst = 0;
  stocks.forEach(function (s) { grandActual += s.res.actualTotal; grandEst += s.res.estTotal; });
  var grand = grandActual + grandEst;

  var money = function (v) { return '$' + Math.round(v).toLocaleString('zh-TW'); };
  var md = function (iso) { return iso ? iso.slice(5).replace('-', '/') : '—'; };

  // ── 合計（頂部帶狀，nav-bar 式一行） ──
  var sp = function (lb, v, c) {
    return '<span class="divest-sp"><span class="divest-sp-lb">' + lb + '</span>' +
      '<span class="divest-sp-v" style="color:' + c + '">' + v + '</span></span>';
  };
  var sumEl = document.getElementById('divest-sumline');
  // 拿掉原本的「已入帳」：它只是「發放日已過」的那幾筆，金額仍是
  //   每股配息（缺公告時沿用上一次）× 重建的可領股數，未扣二代健保與稅，
  // 不是帳上實收。名稱讀起來像帳戶事實，數字卻是估的，留著只會誤導。
  // 券商有實收數（建倉明細的 ex_dividends、已實現損益的 ex_dividend_amt），
  // 但兩者都是「該批持有期間累計」、沒有日期拆分，湊不出「今年實收」。
  if (sumEl) sumEl.innerHTML = sp('年估總額', money(grand), 'var(--accent)') +
    sp('月均', money(grand / 12), 'var(--accent2)');

  // ── 本月除息個股（按除息日由近至遠）──
  // ── 本月發放（原在填息追蹤，移到最上方）──
  // 在這裡建 _rfPay：它的可領張數取自 computeEtfYear 的結果（_divEstResult），
  // 必須等估算算完才有，而填息追蹤是另一條載入線、不保證跑過。
  var html = '';
  if (typeof _rfBuildMonthPay === 'function' && typeof _rfMonthPayHtml === 'function') {
    try {
      _rfPay = _rfBuildMonthPay(stocks.map(function (s) { return s.code; }), _divTwDate().iso);
      html += _rfMonthPayHtml();
      // 發放日曆接在本月發放底下：同一組資料，清單看金額、日曆看間隔
      if (typeof rfPayCalHtml === 'function') html += rfPayCalHtml();
      html += '<div class="divest-divider"></div>';
    } catch (e) { console.warn('[本月發放]', e); }
  }

  html += _divExMonthHtml(stocks, money, md);

  // ── 除息日曆（未來已公告）── 原本在填息追蹤頁；這裡才是看「接下來要領什麼」的位置
  html += '<div class="divest-divider"></div>' + _rfCalHtml();

  // ── 個股明細（可折疊）──
  var _stkTitle = '<div class="divest-divider"></div><div class="sec-title">個股明細</div>';
  // 先把表頭的三個數字算出來，排序才有東西可排；渲染迴圈改成讀這份結果。
  var met = {};
  stocks.forEach(function (s) { met[s.code] = _divStockMetrics(s); });
  var sAsc = /Asc$/.test(_divEstSort), sKey = _divEstSort.replace(/(Asc|Desc)$/, '');
  var sorted = stocks.slice().sort(function (a, b) {
    var byCode = String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
    if (sKey === 'code') return sAsc ? byCode : -byCode;
    // 沒有值的一律墊底（升冪降冪都是）：把「讀不到成本」的檔排到最前面沒有意義，
    // 同值時以代碼固定次序，每次重繪的順序才一樣。
    // 頻率用「年配息次數」（12 ÷ 間隔月數）比大小：降冪＝月配在上，升冪＝年配在上
    // 趨勢比的是七級的級別，同為下降時再比降幅，與配息變化那一頁同一套次序：
    // 降冪＝降最多的在上，一路排到連升；還沒配過的沒有級別，墊底。
    var get = function (c) {
      var m = met[c];
      if (sKey === 'freq') return 12 / m.step;
      // 走向比的是帶正負號的變動幅度：降冪＝升最多的在上、降最多的在下。
      // 與趨勢那一欄排出來不一樣：趨勢先分級，同級再比幅度，所以升幅大小在趨勢裡排不出來。
      if (sKey === 'dir') return m.tnd ? m.tnd.pct : null;
      if (sKey === 'trend') {
        var b = m.tnd && m.tnd.bucket && (typeof DT_BUCKET !== 'undefined') ? DT_BUCKET[m.tnd.bucket] : null;
        if (!b) return null;
        return b.s * 1000 + (m.tnd.bucket === '下降' ? Math.abs(m.tnd.pct || 0) : 0);
      }
      return m[sKey];
    };
    var va = get(a.code), vb = get(b.code);
    if (va == null && vb == null) return byCode;
    if (va == null) return 1;
    if (vb == null) return -1;
    return va === vb ? byCode : (sAsc ? va - vb : vb - va);
  });
  // 已出清且沒有待收息的→不列。
  //
  // 不能只看「現在持股為 0」就刪：除息日當天持有就有領息權，
  // 實際入帳是 20 到 40 天後，所以賣掉之後還有一筆在路上是常態。
  // 00989B 就踩在這條線上：2026-11-06 到 11-10 賣光、月配，
  // 11 月那筆發放日在月底。那筆刪掉使用者會以為錢不存在。
  //
  // 刪的範圍只限這一區：已領到的是今年實際的配息收入，
  // 所以月份總覽與年估總額用的仍是未過濾的 stocks，
  // 連那邊一起清掉的話，今年的總額會憑空變小，跟銀行餘額對不起來。
  var _todayIso = _divTwDate().iso;
  var _pendingPay = function (st) {
    return (st.res.months || []).some(function (mo) {
      // 沒公告發放日時退回狀態（發放日已過＝已領，未來＝預估）
      return mo.payDate ? mo.payDate >= _todayIso : mo.status === 'est';
    });
  };
  var _dropped = 0;
  sorted = sorted.filter(function (st) {
    if (!st.soldOut || _pendingPay(st)) return true;
    _dropped++;
    return false;
  });
  var sArrow = function (k) { return _divEstSort === k + 'Asc' ? '▲' : (_divEstSort === k + 'Desc' ? '▼' : '↕'); };
  var sOn = function (k) { return sKey === k ? ' sorted' : ''; };
  // 表頭列：欄位名只出現一次。原本每一列自己寫「預估年殖利率」「成本殖利率」，
  // 每列字數不同，所以上下永遠對不齊。說明搬到表頭的 title。
  html += _stkTitle + (_dropped
    ? '<div class="divest-dropnote">已出清且配息全數入帳的 ' + _dropped
        + ' 檔不再列。已領金額仍計入下方月份總覽與年估總額。</div>'
    : '');
  html += '<div class="divest-stocks"><div class="divest-hrow">' +
    '<span class="sort-th' + sOn('code') + '" onclick="divEstSort(\'code\')" title="點擊排序">代碼<span class="sort-ind">' + sArrow('code') + '</span></span>' +
    '<span>名稱</span>' +
    '<span class="sort-th' + sOn('trend') + '" onclick="divEstSort(\'trend\')" title="近兩年每股配息的走向，與配息變化那一頁同一個判定。降冪＝降最多的在上。點擊排序">趨勢<span class="sort-ind">' + sArrow('trend') + '</span></span>' +
    '<span class="num sort-th' + sOn('dir') + '" onclick="divEstSort(\'dir\')" title="最近一期與前一期的每股配息變動幅度，帶正負號。降冪＝升最多的在上。點擊排序">走向<span class="sort-ind">' + sArrow('dir') + '</span></span>' +
    '<span class="sort-th' + sOn('freq') + '" onclick="divEstSort(\'freq\')" title="依除息日間隔的中位數推算；配息資料頁手動覆寫過的以覆寫為準。括號內是近兩年實際的除息月。點擊排序">配息頻率<span class="sort-ind">' + sArrow('freq') + '</span></span>' +
    '<span class="num">現價</span>' +
    '<span class="num sort-th' + sOn('yld') + '" onclick="divEstSort(\'yld\')" title="每股配息 × 年配息次數 ÷ 現價：現在買進的預估年報酬。點擊排序">預估年殖利率<span class="sort-ind">' + sArrow('yld') + '</span></span>' +
    '<span class="num sort-th' + sOn('cyld') + '" onclick="divEstSort(\'cyld\')" title="每股配息 × 年配息次數 ÷ 持股成本均價：手上這批持股的配息報酬。點擊排序">平均成本殖利率<span class="sort-ind">' + sArrow('cyld') + '</span></span>' +
    '<span>近期除息</span>' +
    '<span class="num">已領</span>' +
    '<span class="num">估算</span>' +
    '<span class="num sort-th' + sOn('yr12') + '" onclick="divEstSort(\'yr12\')" title="本月起往後 12 個月的該檔配息總額，與下方月份總覽同一份資料。點擊排序">年估算<span class="sort-ind">' + sArrow('yr12') + '</span></span>' +
    '<span></span></div>';
  sorted.forEach(function (s) {
    var open = !!_divEstOpen[s.code];
    var det = '<div class="divest-drow divest-dhead">' +
        '<span class="divest-dm">發放月</span><span class="divest-dex">除息</span>' +
        '<span class="divest-dpay">發放</span><span class="divest-dps">每股</span>' +
        '<span class="divest-dtot">金額</span><span class="divest-dst">狀態</span></div>' +
      // 顯示順序由近到遠（最新發放月在上）；下方 _rep 取「下一次預估／最近一次已領」仍依賴
      // months 本身的由遠到近順序，所以只在這裡 slice 後反轉，不動原陣列。
      s.res.months.slice().reverse().map(function (mo) {
      // 除息日後才買進的批次領不到 → 金額會小於「全部持股×每股」，於狀態註明實際計入張數。
      // 要寫出除息日，不能只寫「計 165 張」：2026-12-02 踩到過，除息隔天買進 15 張，
      // 庫存已經是 180 張而這一列還是 165 張，光看「計 165 張」看不出那是規則還是漏算，
      // 把除息日放進去，原因自己就講完了，不必去比對庫存與除息日。
      var stTxt = mo.status === 'actual' ? '已領' : '預估';
      if (mo.partial) {
        // 完全沒領到就不能寫「已領」；只領到一部分則註明除息日與實際計入張數
        if (mo.shares > 0) stTxt += '（' + md(mo.exDate) + ' 除息前持有 ' + (mo.shares / 1000) + ' 張）';
        else stTxt = '除息後才買進，未持有';
      }
      var hasLent = mo.lentShares > 0;
      return '<div class="divest-drow ' + (mo.status === 'actual' ? 'dv-act' : 'dv-est') + '">' +
        '<span class="divest-dm">' + mo.month + '月</span>' +
        '<span class="divest-dex">' + md(mo.exDate) + '</span>' +
        '<span class="divest-dpay">' + md(mo.payDate) + '</span>' +
        '<span class="divest-dps">' + mo.perShare.toFixed(3) + '</span>' +
        '<span class="divest-dtot">' + money(mo.total) + '</span>' +
        '<span class="divest-dst">' + stTxt + (hasLent ? _divLentBtn(s.code, mo) : '') + '</span>' +
      '</div>' +
      (hasLent && _divLentOpen[s.code + '|' + mo.exDate] ? '<div class="divest-lentx">' + _divLentLine(mo, money) + '</div>' : '');
    }).join('');
    var m = met[s.code], price = m.price, yld = m.yld, cyld = m.cyld;
    // 顏色與「本月除息個股」同一套：成本殖利率高於現價殖利率→紅（成本比現價低，手上這批划算），
    // 低→綠，畫面顯示的兩位小數一樣就算相同→白。
    var cyldCol = (cyld == null || yld == null) ? 'var(--text3)'
      : (+cyld.toFixed(2) > +yld.toFixed(2) ? 'var(--up)'
        : (+cyld.toFixed(2) < +yld.toFixed(2) ? 'var(--down)' : 'var(--text)'));
    // 頻率的中文名取自配息資料頁的 DIV_FREQ_NAME，兩頁用同一組字；
    // 推不出間隔時退回「次/年」的數字，不留空白
    var freqTxt = (typeof DIV_FREQ_NAME !== 'undefined' && DIV_FREQ_NAME[m.step]) ||
      (m.step ? (12 / m.step) + ' 次/年' : '—');
    if (m.fmo) {
      var fo = m.fmo, dv = {};
      fo.derived.forEach(function (x) { dv[x] = 1; });
      // 推出來的月份標「*」，不用調暗：近期除息那一欄的暗色是「尚未公告」的意思，
      // 同一列並排兩種暗色，兩個意義會混在一起。
      var mtxt = fo.ms.map(function (x) {
        return dv[x] ? '<span class="divest-fmo-d">' + x + '*</span>' : x;
      }).join(',');
      var ftip = fo.derived.length
        ? '標 * 的月份還沒實際除息過，是依' + (fo.measured ? '這一檔實測的間隔' : '宣告的頻率')
          + '（' + m.step + ' 個月）往後推的'
          + (fo.measured ? '' : '；這一檔自己的間隔還沒量到，只有一期紀錄')
        : fo.partial
          ? '這一檔實測的除息間隔不等於宣告的頻率，不照間隔往後推：推出來會錯月份。列出的是已經發生的'
          : '近兩年實際的除息月';
      freqTxt += '<span class="divest-fmo" title="' + ftip + '">('
        + mtxt + (fo.partial ? '…' : '') + ')</span>';
    }
    // 趨勢與走向
    var tn = m.tnd, tb = tn && tn.bucket, tbd = (tb && typeof DT_BUCKET !== 'undefined') ? DT_BUCKET[tb] : null;
    var trHtml = tb ? '<span class="dt-dir dt-dir-' + tbd.cls + '" title="近兩年 ' + tn.seqN + ' 期">'
        + tb + '</span>'
      : '<span class="dt-dir dt-dir-na" title="近兩年沒有已公布金額的除息紀錄">—</span>';
    // 走向：下降配警示圖標、上升配黃字、平一律 0%（降轉平與升轉平的最近一期確實沒有動，
    // 往哪邊走過由趨勢那一欄講）
    var dirHtml = '<span class="flat">—</span>';
    if (tb && tn.pct != null) {
      var pv = +tn.pct.toFixed(2);
      if (pv < 0) {
        // 紅黃之分與配息變化同義：紅＝降息已公告但還沒除息，黃＝已經發生
        var fut = tn.recs.length && tn.recs[tn.recs.length - 1].exDate > _divTwDate().iso;
        dirHtml = '<span class="dt-cut dt-cut-' + (fut ? 'red' : 'yellow') + '">⚠</span>'
          + '<span class="divest-dirp divest-dirp-dn">' + Math.abs(pv).toFixed(2) + '%</span>';
      } else if (pv > 0) {
        dirHtml = '<span class="divest-dirp divest-dirp-up">+' + pv.toFixed(2) + '%</span>';
      } else {
        dirHtml = '<span class="divest-dirp divest-dirp-flat">0%</span>';
      }
    }
    // 近期除息：本月的維持原字體；已取得金額加底線；下次已公告或推算出來的調暗一階
    var nx = m.nearEx, exHtml = '';
    if (nx) {
      var hasAmt = nx.kind !== 'proj' && nx.amount != null;
      var cls = 'divest-exv' + (hasAmt ? ' divest-exv-fix' : '');
      var tip = nx.kind === 'cur' ? '本月除息'
        : nx.kind === 'next' ? '下一次除息日已公告'
        : '尚未公告，依前次除息日 ' + md(nx.fromDate) + ' 加一個配息間隔推算，每股金額沿用前期';
      exHtml = '<span class="' + (nx.kind === 'cur' ? '' : 'divest-exdim') + '" title="' + tip + '">'
        + md(nx.exDate) + ' 每股 <span class="' + cls + '">'
        + (nx.amount != null ? nx.amount.toFixed(3) : '待公告') + '</span></span>';
    }
    html += '<div class="divest-stock">' +
      '<div class="divest-shead" onclick="toggleDivStock(\'' + s.code + '\')">' +
        '<span class="divest-scode">' + s.code + '</span>' +
        '<span class="divest-sname">' + s.name +
          (s.soldOut ? ' <span class="dexm-lent">(已出清)</span>' : '') + '</span>' +
        '<span class="divest-trend">' + trHtml + '</span>' +
        '<span class="num divest-dir">' + dirHtml + '</span>' +
        '<span class="divest-freq">' + freqTxt + '</span>' +
        '<span class="num divest-px">' + (price != null ? price.toFixed(2) : '—') + '</span>' +
        '<span class="num divest-y">' + (yld != null ? yld.toFixed(2) + '%' : '—') + '</span>' +
        '<span class="num divest-y" style="color:' + cyldCol + '">' +
          (s.soldOut ? '' : (cyld != null ? cyld.toFixed(2) + '%' : '—')) + '</span>' +
        '<span class="divest-exnow">' + exHtml + '</span>' +
        '<span class="num divest-got">' + money(s.res.actualTotal) + '</span>' +
        '<span class="num divest-est">' + money(s.res.estTotal) + '</span>' +
        '<span class="num divest-yr12">' + (m.yr12 != null ? money(m.yr12) : '—') + '</span>' +
        '<span class="divest-chev">' + (open ? '▼' : '▶') + '</span>' +
      '</div>' +
      (open ? '<div class="divest-detail">' + _divEsStatHtml(s.code) + det +
        '<div class="divest-hist" data-code="' + s.code + '"></div>' +
        '</div>' : '') +
    '</div>';
  });
  html += '</div>';
  // ── 月份總覽：本月起 12 個月（依發放月）──
  // 原本分「今年 1–12 月」與「明年預估」兩張：今年已過的月份受買賣、出清影響不易核對，實用性低
  // → 合併成一張：第一欄＝本月發放（多為上月除息），往後共 12 個月，跨年接明年預估。
  var roll = _divRoll12(stocks);
  _divRoll = roll;                                   // 供 retire.js 的現金流對照取用
  html += _divStatTableHtml(roll.stocks, money, '月份總覽（本月起 12 個月，依發放月）', roll.labels);

  html += '<div class="detail-note"><dl>' +
    '<dt>歸月方式</dt><dd>依<b>發放月</b>歸戶當月收入，缺發放日時以「除息月＋1」推導。' +
    '<span style="color:var(--down)">綠＝已發放</span>、<span style="color:var(--accent2)">黃＝預估</span>（看發放日是否已過）。</dd>' +
    '<dt>可領張數</dt><dd><code>除息日當天（含）之後買進的批次不計</code>，依建倉明細判定。' +
    '近 12 個月內已賣出、但除息日當時仍持有的批次照算（依券商已實現損益明細）。</dd>' +
    '<dt>月份總覽的三種字色</dt><dd>綠色＝已領到的；金色＝還沒領的；'
    + '金色<span class="dv-fix">加底線</span>＝還沒領，但發放日已經公告，到帳的月份不會再變'
    + '（底線只保證月份，金額仍可能由投信調整；滑鼠移上去看公告的發放日）。'
    + '沒有底線的金色，月份是依這一檔過去「除息到發放」的間隔推算的，公告出來可能落到前後一個月。'
    + '一格裝兩次除息時，只有兩次都公告了才加底線。</dd>'
    + '<dt>月份總覽</dt><dd>本月（上月除息、本月發放）起 12 個月。跨到明年的月份以今年各次配息投影，' +
    '每股金額取最近一次已知值、張數用目前持股。</dd>' +
    '<dt>月配為什麼會有空月份</dt><dd>歸月看的是<b>發放日</b>，不是除息日。' +
    '除息到發放隔約四週，二月只有 28 天，月初除息的那一筆常常被擠到三月發放，' +
    '於是二月空著、三月領兩次。這不是少配一次，那個月的錢在下一格。' +
    '把連續兩格加起來才是這兩個月的實際進帳。' +
    '真實紀錄也會這樣：00406A 2026 年 10 月沒有進帳，11 月進帳兩次。</dd>' +
    '<dt>空格的兩種意思</dt><dd><span class="na-gap">✕</span> 是<b>資料源沒給</b>，' +
      '按「重新整理」有機會會有；<span class="dm-dim">—</span> 是<b>資料拿到了但算不出來</b>' +
      '（樣本不足、不適用），重抓也不會變。滑過去會說是哪一種。</dd>' +
    '<dt>已出清的檔</dt><dd>個股明細只留「還有錢沒入帳」的：' +
      '<code>現在持股為 0</code>且<code>今年每一筆有領息權的配息發放日都已經過了</code>，' +
      '兩者同時成立才不列。除息日當天持有就有領息權，而入帳是 20 到 40 天後，' +
      '所以賣掉之後還有一筆在路上是常態，那種會留著。' +
      '不列的檔其已領金額仍計入月份總覽與年估總額——那是今年實際的收入。</dd>' +
    '<dt>趨勢與走向</dt><dd><b>趨勢</b>是近兩年每股配息的級別，七級：' +
      '下降、降轉平、固定、升轉平、平轉升、上升、連升，與配息變化那一頁同一個判定，' +
      '所以同一檔在兩頁不會有兩種說法。<b>走向</b>只講最近一期與前一期差多少：' +
      '降配警示圖標（紅＝降息已公告但還沒除息，黃＝已經除息過），升配黃字，' +
      '沒動就是 0%。降轉平與升轉平的最近一期確實沒有動，所以走向是 0%，' +
      '兩欄都能排序，排出來不一樣：趨勢先分級、同級再比降幅；走向直接比帶正負號的幅度，' +
      '升最多的在最上面。' +
      '往哪邊走過看趨勢那一欄。' +
      '這兩欄<b>不能告訴你</b>金額變化的原因：收益平準金用掉多少、資本利得多寡、' +
      '成分股換股，都會讓配息變動，這裡只看得到結果。' +
      '只有一期紀錄的併入固定，走向寫「—」：沒有前一期可以比；一期都沒有的兩欄都是「—」。</dd>' +
    '<dt>配息頻率的括號</dt><dd>實際的<b>除息月</b>，不是發放月，也不是官方規格的文字。' +
      '月配不列月份。新上市、還沒走完一輪的檔會補齊，' +
      '補出來的月份標<span class="divest-fmo-d">*</span>（滑過去看依據），' +
      '實際除息過之後自己就會變成實測值。' +
      '<br>補不補看這一檔<b>自己量到的間隔</b>，不看頻率的名稱：' +
      '全部等於頻率才補，有一個不等於就不補、改標「…」只列已發生的。' +
      '原因是章程訂的是「哪幾個月」而不是「每隔幾個月」：' +
      '00922 的條文寫「每年 3 月、10 月起第 45 個營業日前進行分配」，' +
      '三年七次除息的間隔是 5、7、5、7、5、7，半年配只代表一年兩次，不保證等距。' +
      '季配與月配一年裡幾乎只有一種等距排法，實測也站得住腳' +
      '（00918 十四個間隔全是 3、00927 十三個全是 3），所以推得過去。</dd>' +
    '<dt>近期除息</dt><dd>三層，由確定到推算：本月已公告 → 下一次已公告 → ' +
      '用前次除息日加一個配息間隔推算、每股金額沿用前期。' +
      '本月的用正常字體，下次與推算的<span class="divest-exdim">調暗一階</span>；' +
      '每股金額<span class="divest-exv-fix">加底線</span>代表金額已公告，' +
      '推算出來的不會有底線。</dd>' +
    '<dt>年估算</dt><dd>本月起往後 12 個月的該檔總額，與下方月份總覽同一份資料，' +
      '所以它等於該檔在月份總覽那一列的橫向合計。含本月已入帳的那一筆：' +
      '月份總覽第一格本來就是本月發放。跟「估算」不同，' +
      '「估算」是今年度還沒領的部分。</dd>' +
    '<dt>資料來源</dt><dd>上市 ETF＝TWSE e添富；上櫃／債券 ETF＝Yahoo 歷史推估。</dd>' +
    '</dl></div>';
  wrap.innerHTML = html;
  _divHistDrawAll();   // 圖要量容器實際寬度，必須在插入 DOM 之後畫
}

// ── 展開明細頂端的整檔統計列（與 ETF 評比同源）──
//
// 月份清單的每一列是一次除息，這五個是整檔的統計值，
// 混進去會變成每列重複同一個數字，所以單獨一區放在清單之前：
// 展開一檔的動線是「先看這檔整體值不值得，再看逍月細節」。
//
// 兩行分組：第一行問「配多少、穩不穩」，第二行問「配完還不還得回來」。
// 填息跟配多少無關：配 10% 但填不回來等於左手換右手，
// 所以不能混在同一行讓人誤讀成同一組數字。
//
// 單次配只印金額：標頭列已經有「預估年殖利率」，月配且每期固定的檔
// （如 00984D）兩者數字會一模一樣卻定義不同，印兩次只會讓人找差異。
var _divEsBusy = false, _divEsDone = false;

async function _divEsPrep(codes) {
  if (_divEsBusy || _divEsDone) return;
  if (typeof _esGetBase !== 'function' || typeof esMetricsFor !== 'function') return;
  _divEsBusy = true;
  try {
    // 保守年配與配息走向要配息頻率與歷次金額那幾份資料檔，
    // 它們本來只在 ETF 評比頁載。沒載的話這兩欄永遠是「—」（實測 00984D）。
    if (typeof _esLoadFreq === 'function') { try { await _esLoadFreq(); } catch (e) { hush('dividend-est', e); } }
    await _esGetBase(false);
    renderDividendEst();                       // 基礎指標先上，填息慢慢算
    var rs = (codes || []).map(esMetricsFor).filter(Boolean);
    // 填息率原本只算同類前 30 名，持股不在前 30 名就是空的。
    // 這裡按持股清單逐檔補算（Yahoo 日線，當日快取，與評比頁共用同一份）。
    if (rs.length && typeof _esEnsureFill === 'function') await _esEnsureFill(rs);
    _divEsDone = true;
  } catch (e) { hush('dividend-est', e); }
  _divEsBusy = false;
  renderDividendEst();
}

function _divEsStatHtml(code) {
  if (typeof esMetricsFor !== 'function') return '';
  var r = esMetricsFor(code);
  var dim = function (t) { return '<span class="dm-dim">' + t + '</span>'; };
  var wait = '<span class="const-spin"></span>';
  var cell = function (lb, v, tip) {
    return '<span class="dvs-i"' + (tip ? ' title="' + tip + '"' : '') + '>'
      + '<span class="dvs-lb">' + lb + '</span><span class="dvs-v">' + v + '</span></span>';
  };
  // 整檔都沒指標：評比資料裡沒這檔，是抽不到（X）不是算不出來
  var gap = function (t) { return (typeof esGap === 'function') ? esGap(t) : dim('✕'); };
  if (!r) {
    var g = _divEsBusy ? wait : gap('評比資料沒收錄這檔，按「重新整理」再試');
    return '<div class="dvs-row">' + cell('單次配', g)
      + cell('保守年配', g) + cell('配息走向', g) + '</div>';
  }
  var seqNA = function (two) {
    return (typeof esSeqNA === 'function') ? esSeqNA(r, two) : dim('—');
  };
  var amt = r.y1Amt == null ? gap('查無配息紀錄')
    : '<span class="dvs-amt' + (r.y1Ann ? ' es-amt-ann' : '') + '"'
      + (r.y1Ann ? ' title="已公告、還沒除息"' : '') + '>' + r.y1Amt.toFixed(3) + '</span>';
  // 只配過一期的推不出走向（實測 00404A、00999A）——那是算不出來（—），
  // 跟「頻率資料檔沒這檔」（X）是兩回事，esSeqNA 替兩者分流。
  // 走向與波動的寫法與 ETF 評比、關注清單共用，不在這裡再寫一份
  var trend = r.trend == null ? seqNA(true)
    : ((typeof esTrendHtml === 'function') ? esTrendHtml(r) : r.trend);
  var fillBusy = (typeof _esFillBusy !== 'undefined' && _esFillBusy[code]) || _divEsBusy;
  var fill = r.fill == null
    ? (fillBusy ? wait : ((typeof esFillNA === 'function') ? esFillNA(r) : dim('—')))
    : '<span class="dm-dim">(' + r.fillN + ')</span><span class="es-fpct">' + r.fill.toFixed(0) + '%</span>';
  var fd = r.fillDays == null
    ? (fillBusy ? wait : ((typeof esFillDaysNA === 'function') ? esFillDaysNA(r) : dim('—')))
    : r.fillDays.toFixed(1) + ' 天';
  return '<div class="dvs-row">'
    + cell('單次配', amt, '最近一期每股配息金額（含已公告未除息）。黃色＝已公告、還沒除息')
    // 亮度與關注股票、ETF 評比同一把尺（評比那邊的 esYbWrap）：
    // 同一個數字在兩頁兩種亮度，切頁就讀不下去了。
    // 不給箭頭：這張卡片沒有預估年配可以對照，標了也看不出是跟什麼比。
    + cell('保守年配', r.yCons == null ? seqNA(false)
        : ((typeof esYbWrap === 'function') ? esYbWrap(r.yCons) : r.yCons.toFixed(2) + '%'),
        '取樣區間內最低一期 × 一年期數 ÷ 現價：每一期都像最差那一期時的水準。'
        + '&#10;字越亮級距越高，與關注股票、ETF 評比同一把尺：'
        + '10% 以下／10～15／15～20／20～25／25% 以上')
    + cell('配息走向', trend, '連升＝最近兩次以上調整都是升、轉升＝只最近一次是升、升後平＝升過但同一個金額已配 3 期以上、固定＝每期同一個數字、降後平、轉降、連降同理。小字是「現在這個金額已配幾期／取樣區間共幾期」。後面的符號是波動度：· 從未調整、～ 小、※ 大、— 期數不足')
    + '</div><div class="dvs-row">'
    + cell('填息率', fill, '近 12 個月：已填息次數 ÷ 除息次數（除息後收盤回到除息前收盤即算填息）')
    + cell('平均填息', fd, '已填息者平均花幾個交易日')
    + '</div>';
}

// ── 歷年配息圖（個股明細展開後顯示）──
// 直條＝每股除息金額（頂端標數字）；折線＝當次年化殖利率＝每股 × 年配息次數 ÷ 除息前一交易日收盤。
// 區間＝當月往前兩年；上市不足兩年則從第一次除息開始（直接取區間內有的紀錄即可）。
// 資料：除息紀錄沿用 _divRecMap（已併 TPEx 預告／手動補登）；收盤價由 Yahoo 2 年日 K（經 GAS，每檔每日 1 次）。
// 價格抓不到時仍畫直條，只是不畫折線。
var DIV_PX_LS = 'divest_px_v1';
var _divPx = {}, _divPxBusy = {};
function _divHistPrices(code) {
  var day = _divTwDate().iso;
  var mem = _divPx[code];
  if (mem && mem.day === day && (mem.bars.length || Date.now() - mem.failTs < 60000)) return mem.bars;
  try {
    var c = JSON.parse(localStorage.getItem(DIV_PX_LS) || 'null');
    if (c && c.day === day && c.map && c.map[code]) { _divPx[code] = { day: day, bars: c.map[code] }; return c.map[code]; }
  } catch (e) {}
  if (_divPxBusy[code]) return null;
  _divPxBusy[code] = true;
  (async function () {
    var ex = (_contracts[code] && _contracts[code].exchange) || '';
    var syms = ex === 'OTC' ? [code + '.TWO', code + '.TW'] : [code + '.TW', code + '.TWO'];
    var bars = [];
    for (var i = 0; i < syms.length && !bars.length; i++) {
      try {
        var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + syms[i] + '?interval=1d&range=2y';
        var r = await _divViaFetch(url, 40000);   // Yahoo 無 CORS，實際仍走代理
        var j = await r.json();   // GAS 偶發回 HTML 錯誤頁 → 這裡丟錯，換下一個代號或放棄
        var res = j.chart && j.chart.result && j.chart.result[0];
        var ts = (res && res.timestamp) || [], cl = (res && res.indicators.quote[0].close) || [];
        for (var k = 0; k < ts.length; k++) {
          if (cl[k] != null) bars.push([new Date(ts[k] * 1000 + 8 * 3600000).toISOString().slice(0, 10), cl[k]]);
        }
      } catch (e) { hush('dividend-est', e); }
    }
    _divPxBusy[code] = false;
    // 失敗記空陣列＋時間：60 秒內重繪不重打 GAS，之後再開明細會重試（GAS 是偶發失敗，不能整天放棄）
    _divPx[code] = { day: day, bars: bars, failTs: bars.length ? 0 : Date.now() };
    if (bars.length) {
      try {
        var c = JSON.parse(localStorage.getItem(DIV_PX_LS) || 'null');
        if (!c || c.day !== day) c = { day: day, map: {} };
        c.map[code] = bars;
        localStorage.setItem(DIV_PX_LS, JSON.stringify(c));
      } catch (e) {}
    }
    if (_divEstOpen[code]) _divHistDrawAll();
  })();
  return null;
}

function _divHistDrawAll() {
  document.querySelectorAll('#divest-wrap .divest-hist[data-code]').forEach(function (el) {
    _divHistDraw(el, el.getAttribute('data-code'));
  });
}
window.addEventListener('resize', function () {
  if (document.querySelector('#divest-wrap .divest-hist')) _divHistDrawAll();
});

// 除息紀錄（圖用）：_divRecMap 為主。上市 ETF 的主來源 e添富 只保留約 2025/01 之後的資料，
// 畫兩年區間會缺前面幾次 → 以 Yahoo 歷史（fetchYahooDiv，當日快取）補「早於 e添富 第一筆」的部分。
// 只補更早的日期，不覆蓋重疊區間（兩邊金額在重疊期間實測一致，e添富 另含發放日，以它為準）。
var _divHistYf = {}, _divHistYfBusy = {};
function _divHistRecs(code) {
  var base = ((typeof _divRecMap !== 'undefined' && _divRecMap[code]) || []).filter(function (r) { return r.exDate; });
  var fromEtf = (typeof _divByCode !== 'undefined') && _divByCode && _divByCode[code] && _divByCode[code].length;
  if (fromEtf && base.length) {
    if (_divHistYf[code]) {
      var first = base.reduce(function (m, r) { return r.exDate < m ? r.exDate : m; }, base[0].exDate);
      base = base.concat(_divHistYf[code].filter(function (r) { return r.exDate < first; }));
    } else if (!_divHistYfBusy[code]) {
      _divHistYfBusy[code] = true;
      fetchYahooDiv(code, false).then(function (recs) { _divHistYf[code] = recs || []; })
        .catch(function () { _divHistYf[code] = []; })
        .then(function () { _divHistYfBusy[code] = false; if (_divEstOpen[code]) _divHistDrawAll(); });
    }
  }
  return base.slice().sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
}

function _divHistDraw(el, code) {
  var W = el.clientWidth;
  if (!W) return;
  var tw = _divTwDate(), today = tw.iso;
  var y = +today.slice(0, 4), m = +today.slice(5, 7);
  var startIso = (y - 2) + '-' + ('0' + m).slice(-2) + '-01';
  var endIso = y + '-' + ('0' + m).slice(-2) + '-31';
  var all = _divHistRecs(code);
  var ev = all.filter(function (r) { return r.exDate >= startIso && r.exDate <= endIso && r.amount > 0; });
  if (!ev.length) { el.innerHTML = '<div class="detail-note nb-keep">兩年內尚無已公布金額的除息紀錄</div>'; return; }

  // 月配兩年有 24 根，圖面寬 542px 時每格只剩 22.6px，連「100%」需要的 29px 都放不下（量過），
  // 下方的占比對照表會糊成一片。預設只畫近 12 期，標題列給一顆鈕切回滿兩年。
  var evAll = ev.length, trunc = false;
  if (evAll > DH_MAX && !_divHistFull[code]) { ev = ev.slice(-DH_MAX); trunc = true; }

  // 上市 ETF 要等 Yahoo 補完早期紀錄，才能判斷「區間前真的沒有紀錄」；補抓中或補抓失敗時不下「未滿兩年」的結論
  var fromEtf = (typeof _divByCode !== 'undefined') && _divByCode && _divByCode[code] && _divByCode[code].length;
  var histComplete = !fromEtf || (_divHistYf[code] && _divHistYf[code].length);
  var bars = _divHistPrices(code);          // null＝抓取中；[]＝抓不到
  var step = _divInferStep(all), perYear = 12 / step;
  var closeBefore = function (iso) {
    if (!bars || !bars.length) return null;
    var px = null;
    for (var i = 0; i < bars.length && bars[i][0] < iso; i++) px = bars[i][1];
    return px;
  };
  var pts = ev.map(function (r) {
    var px = closeBefore(r.exDate);
    return { ex: r.exDate, amt: r.amount, future: r.exDate > today, px: px,
      yld: px ? r.amount * perYear / px * 100 : null };
  });

  // 版面
  // 高度跟著容器走。三欄版的明細由最高的那一欄（掛單參考）決定列高，
  // 圖固定 220 的話旁邊會空一大塊。容器沒有明確高度時退回 220。
  //
  // 三欄版要再扣掉容器裡那些不是圖的東西（「歷年配息」那一行標題、底下的附註）。
  // 直接拿容器高當圖高的話，圖會比容器高出標題那一截，而且容器高度本來是跟著內容走的，
  // 每畫一次就長高一次，兩者互相追。容器那一邊改成不看內容（CSS 的 flex-basis 給 0），
  // 這一邊負責把圖縮到剩下的空間，兩邊才收斂。
  // 其他地方（股利估算那一頁）的容器是隨內容長的，扣了會愈畫愈矮，所以只有三欄版走這一條。
  var fit = !!(el.closest && el.closest('.es-detail.es-d3'));
  // 占比數字只加在展開明細裡（關注股票與 ETF 評比共用那一塊），股利估算那一頁不動。
  var inDetail = !!(el.closest && el.closest('.es-detail'));
  var box = Math.round(el.clientHeight || 0);
  // 有數字表時高度也要扣掉它，否則容器被撐高、下一次重畫又照新高度畫，會一次比一次高。
  var H = (fit || inDetail) ? Math.max(180, box - _divHistChrome(el)) : Math.max(220, box);
  var ml = 46, mr = 52, mb = 26;
  // 圖例六個項目在窄版面要折成兩行，上緣就得多留 16px；折不折行取決於寬度，所以先算寬再定 mt。
  var pw = W - ml - mr;
  var mt = (pw < DH_LG1) ? 50 : 34;
  var ph = H - mt - mb, n = pts.length;
  var slot = pw / n, bw = Math.min(38, slot * 0.6);
  // 左軸取「整齊刻度」：四等分的每格取 1/2/2.5/5×10^k，否則 0.0864 會標成 0.00/0.02/0.04/0.06/0.09 看起來不等距
  var rawMax = Math.max.apply(null, pts.map(function (p) { return p.amt; })) * 1.15;
  var mag = Math.pow(10, Math.floor(Math.log10(rawMax / 4)));
  var stepA = [1, 2, 2.5, 5, 10].map(function (k) { return k * mag; }).filter(function (v) { return v * 4 >= rawMax; })[0];
  var maxAmt = stepA * 4;
  var axDp = Math.max(0, -Math.floor(Math.log10(stepA) + 1e-9)) + (String(stepA / mag).indexOf('.') >= 0 ? 1 : 0);
  var yA = function (v) { return mt + ph - v / maxAmt * ph; };
  var ys = pts.filter(function (p) { return p.yld != null; }).map(function (p) { return p.yld; });
  var yMin = ys.length ? Math.min.apply(null, ys) : 0, yMax = ys.length ? Math.max.apply(null, ys) : 1;
  var pad = Math.max(0.5, (yMax - yMin) * 0.25); yMin = Math.max(0, yMin - pad); yMax = yMax + pad;
  var yY = function (v) { return mt + ph - (v - yMin) / (yMax - yMin) * ph; };
  var cx = function (i) { return ml + slot * (i + 0.5); };
  var f3 = function (v) { return v.toFixed(3); };
  var LINE = '#5aa9ff';

  var g = '';
  // 左軸（每股金額）格線 4 等分
  for (var t = 0; t <= 4; t++) {
    var v = maxAmt / 4 * t, yy = yA(v);
    g += '<line x1="' + ml + '" x2="' + (W - mr) + '" y1="' + yy + '" y2="' + yy + '" stroke="var(--border)" stroke-opacity=".45" stroke-width="1"/>' +
      '<text x="' + (ml - 6) + '" y="' + (yy + 4) + '" text-anchor="end" class="dh-ax">' + v.toFixed(axDp) + '</text>';
  }
  // 右軸（殖利率 %）
  if (ys.length) {
    for (var t2 = 0; t2 <= 4; t2++) {
      var v2 = yMin + (yMax - yMin) / 4 * t2;
      g += '<text x="' + (W - mr + 6) + '" y="' + (yY(v2) + 4) + '" class="dh-ax" fill="' + LINE + '">' + v2.toFixed(1) + '%</text>';
    }
  }
  // 直條＋頂端金額＋X 軸月份。
  // 有配息來源占比的那幾期改畫堆疊：整根高度仍然是每股除息金額，裡面依四類切成色塊。
  // 沒有占比的（尚未公告、已公告未除息、來源無資料）維持單色，不假裝有分類。
  pts.forEach(function (p, i) {
    var x = cx(i) - bw / 2, top = yA(p.amt);
    var m = (!p.future && typeof dmAt === 'function') ? dmAt(code, p.ex) : null;
    var col = p.future ? 'var(--accent2)' : 'var(--down)';
    var tip = p.ex + (p.future ? '（已公告）' : '') + '　除息 ' + f3(p.amt) +
      (p.yld != null ? '　年化殖利率 ' + p.yld.toFixed(2) + '%（除息前收盤 ' + p.px.toFixed(2) + '）' : '');
    var body;
    if (m) {
      body = '';
      var acc = 0;
      DH_MIX.forEach(function (q) {
        var v = p.amt * (m[q[0]] || 0) / 100;
        if (!(v > 0)) return;
        var y1 = yA(acc + v), y0 = yA(acc);
        body += '<rect x="' + x + '" y="' + y1.toFixed(1) + '" width="' + bw + '" height="' + Math.max(0.5, y0 - y1).toFixed(1) + '" fill="' + q[2] + '"/>';
        acc += v;
      });
      tip += String.fromCharCode(10) + DH_MIX.map(function (q) {
        return q[1] + ' ' + (m[q[0]] || 0).toFixed(1) + '%';
      }).join('　');
      if (m.cc > 0) tip += String.fromCharCode(10) + '（其他之中：利息 ' + m.i.toFixed(1) + '%　權利金 ' + m.cc.toFixed(1) + '%　其他所得 ' + m.oo.toFixed(1) + '%）';
      else if (m.o > 0) tip += String.fromCharCode(10) + '（其他之中：利息 ' + m.i.toFixed(1) + '%　其他所得 ' + m.oo.toFixed(1) + '%）';
    } else {
      body = '<rect x="' + x + '" y="' + top + '" width="' + bw + '" height="' + (mt + ph - top) + '" rx="2" fill="' + col + '" fill-opacity="' + (p.future ? '.55' : '.8') + '"/>';
      if (!p.future) tip += String.fromCharCode(10) + '配息來源尚未公告，或來源沒有這檔的分配資料';
    }
    g += '<g><title>' + tip + '</title>' + body +
      '<text x="' + cx(i) + '" y="' + (top - 5) + '" text-anchor="middle" class="dh-val" fill="' + (p.future ? 'var(--accent2)' : 'var(--text2)') + '">' + f3(p.amt) + '</text>' +
      '<text x="' + cx(i) + '" y="' + (H - 8) + '" text-anchor="middle" class="dh-ax">' + p.ex.slice(2, 4) + '/' + p.ex.slice(5, 7) + '</text></g>';
  });
  // 折線＋點
  var lp = pts.map(function (p, i) { return p.yld != null ? [cx(i), yY(p.yld)] : null; }).filter(Boolean);
  if (lp.length >= 2) {
    g += '<polyline points="' + lp.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1); }).join(' ') +
      '" fill="none" stroke="' + LINE + '" stroke-width="2" stroke-linejoin="round"/>';
  }
  lp.forEach(function (q) {
    g += '<circle cx="' + q[0] + '" cy="' + q[1] + '" r="3" fill="var(--bg2)" stroke="' + LINE + '" stroke-width="2"/>';
  });
  // 圖例。項目從三個變成六個，固定座標會在窄版面撞到右軸，所以改成量過再排，
  // 一行放不下就折成兩行（上面已經把 mt 加高）。中文字寬以 11px 字估一字 11px。
  var lgItems = DH_MIX.map(function (q) { return { c: q[2], t: q[1], op: 1 }; });
  lgItems.push({ c: 'var(--accent2)', t: '已公告未除息', op: .55 });
  var wOf = function (t) { return t.replace(/[^ -~]/g, '').length * 6 + (t.length - t.replace(/[^ -~]/g, '').length) * 11; };
  var lineW = 20 + 6 + wOf('年化殖利率（右軸）');
  var total = lgItems.reduce(function (a, it) { return a + 10 + 4 + wOf(it.t) + 14; }, 0) + lineW;
  var two = total > pw;
  var lg = '', lx = ml, ly = two ? 10 : 13;
  lgItems.forEach(function (it, i) {
    if (two && i === 3) { lx = ml; ly = 26; }
    lg += '<rect x="' + lx + '" y="' + (ly - 5) + '" width="10" height="10" rx="2" fill="' + it.c + '" fill-opacity="' + it.op + '"/>' +
      '<text x="' + (lx + 14) + '" y="' + (ly + 4) + '" class="dh-lg">' + it.t + '</text>';
    lx += 10 + 4 + wOf(it.t) + 14;
  });
  lg += '<line x1="' + lx + '" x2="' + (lx + 20) + '" y1="' + ly + '" y2="' + ly + '" stroke="' + LINE + '" stroke-width="2"/>' +
    '<circle cx="' + (lx + 10) + '" cy="' + ly + '" r="3" fill="var(--bg2)" stroke="' + LINE + '" stroke-width="2"/>' +
    '<text x="' + (lx + 26) + '" y="' + (ly + 4) + '" class="dh-lg">年化殖利率（右軸）</text>';

  var note = bars === null ? '收盤價載入中，殖利率折線稍後出現…'
    : (!bars.length ? '收盤價暫時抓不到（Yahoo／GAS），僅顯示除息金額。' : '');
  if (_divHistYfBusy[code]) note = (note ? note + '　' : '') + '較早的除息紀錄補抓中…';
  var span = ev[0].exDate.slice(0, 7).replace('-', '/') + '–' + ev[ev.length - 1].exDate.slice(0, 7).replace('-', '/');
  var btn = (evAll > DH_MAX)
    ? '<button type="button" class="dh-span" data-code="' + code + '">'
      + (trunc ? '看滿兩年（' + evAll + ' 次）' : '只看近 ' + DH_MAX + ' 期') + '</button>' : '';
  el.innerHTML = '<div class="sub-title">歷年配息　<span>' + span + '・' + n + ' 次' +
      (histComplete && !trunc && all[0].exDate >= startIso ? '（上市未滿兩年，自首次除息起）' : '') + '</span>' + btn + '</div>' +   // 區間前完全沒有紀錄才算；半年配剛好落在區間外不算
    '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" class="divest-hist-svg">' + lg + g + '</svg>' +
    (inDetail ? _divMixRows(code, pts, ml, mr) : '') +
    (note ? '<div class="detail-note nb-keep">' + note + '</div>' : '');

  // 標題與附註要畫出來才量得到實際高度，所以量完再補畫一次。
  // 容器高度不隨內容變，所以第二次一定對得上，不會一直補下去；旗標再保一層。
  // 列高是最高的那一欄（掛單參考）定下來的，而那一欄要抓兩年日線，幾秒後才算完。
  // 圖畫的時候容器還是最小高度，之後才被撐開，所以要盯著容器、變高了就重畫。
  // 容器高度不看圖的內容（CSS 的 flex-basis 給 0），所以重畫不會再把容器頂高，不會互相追。
  if (fit && !el._dhRo && typeof ResizeObserver === 'function') {
    el._dhRo = new ResizeObserver(function () {
      if (!el.isConnected) return;
      var sv = el.querySelector('svg.divest-hist-svg');
      if (!sv) return;
      var w2 = Math.max(180, Math.round(el.clientHeight || 0) - _divHistChrome(el));
      if (Math.abs(w2 - (+sv.getAttribute('height') || 0)) > 2) _divHistDraw(el, code);
    });
    el._dhRo.observe(el);
  }
  if (fit && !_divHistFitting) {
    _divHistFitting = 1;
    try {
      var want = Math.max(180, Math.round(el.clientHeight || 0) - _divHistChrome(el));
      if (Math.abs(want - H) > 2) _divHistDraw(el, code);
    } finally { _divHistFitting = 0; }
  }
}
// 長條裡的配息來源色塊。順序＝由下往上堆疊，也是圖例的順序。
// 顏色避開紅綠：這些頁面的紅綠一律是漲跌，拿來分類會誤讀。
// 也避開右軸折線的藍與「已公告未除息」的琥珀，六個項目要一眼分得開。
// 第四欄是表格左欄用的短標：那一欄只有 46px（對齊左軸），放不下「資本利得」四個字。
var DH_MIX = [
  ['d', '股利', '#4f9d8f', '股利', '股利所得：成分股配發的股息'],
  ['e', '平準金', '#c9a227', '平準', '收益平準金：把新申購者的本金撥一部分當配息發，會稀釋淨值'],
  ['c', '資本利得', '#a46fc4', '利得', '資本利得：基金賣出持股實現的價差，行情反轉就沒有'],
  ['o', '其他', '#6b7f94', '其他', '其他：利息所得、賣出選擇權權利金、其他所得三項合計']
];
// 圖例六個項目排成一行所需的寬度（量過的估值）。圖面比這窄就折成兩行。
var DH_LG1 = 460;

// 圖下方的占比數字。色塊看得出比例，但看不出精確值，移游標才看得到太費事，所以兩個都留。
// 欄位直接對齊長條：長條中心在 ml + slot x (i+0.5)，表格用 grid 切成「左軸寬 + n 等分 + 右軸寬」，
// 第 i 格的中心剛好也是 ml + slot x (i+0.5)，兩者重合，不需要另外算座標。
// 用 grid 不用 table：table 的欄寬會被內容撐開，對不準長條。
function _divMixRows(code, pts, ml, mr) {
  if (typeof dmAt !== 'function' || !pts.length) return '';
  var ms = pts.map(function (p) { return dmAt(code, p.ex); });
  if (!ms.some(function (m) { return m; })) return '';
  // 四捨五入到整數，但大於 0 卻進位成 0 的顯示「<1」：那是「很小」不是「沒有」。
  var fmt = function (v) {
    if (v == null) return '—';
    if (v <= 0) return '0';
    if (v < 0.5) return '<1';
    return String(Math.round(v));
  };
  var h = '<div class="dh-mix" style="grid-template-columns:' + ml + 'px repeat(' + pts.length + ',1fr) ' + mr + 'px">';
  DH_MIX.forEach(function (q) {
    h += '<div class="dh-mx-l" title="' + q[4] + '"><i style="background:' + q[2] + '"></i>' + q[3] + '</div>';
    pts.forEach(function (p, i) {
      var m = ms[i], v = m ? m[q[0]] : null;
      var tip = m ? p.ex + '　' + q[4] + '　' + v.toFixed(1) + '%'
                  : p.ex + '　尚未公告占比，或來源沒有這檔的分配資料';
      if (m && q[0] === 'o') tip = p.ex + '　利息 ' + m.i.toFixed(1) + '%　權利金 ' + m.cc.toFixed(1) + '%　其他所得 ' + m.oo.toFixed(1) + '%';
      h += '<div class="dh-mx-c' + (v ? '' : ' dh-mx-z') + '" title="' + tip + '">' + fmt(v) + '</div>';
    });
    h += '<div></div>';
  });
  return h + '</div><div class="dh-mix-cap">配息來源占比（%，公開資訊觀測站）　—＝尚未公告或來源無資料</div>';
}

// 圖預設只畫近 12 期（見 _divHistDraw 裡的 DH_MAX），這顆鈕切換成滿兩年。
// 狀態存在代碼上而不是元素上：同一檔可能同時展開在兩個地方，要一起切。
var DH_MAX = 12;
var _divHistFull = {};
function divHistSpan(code) {
  _divHistFull[code] = !_divHistFull[code];
  [].forEach.call(document.querySelectorAll('.divest-hist[data-code="' + code + '"]'), function (el) {
    if (el.isConnected) _divHistDraw(el, code);
  });
}
// 用委派而不是 onclick 屬性：按鈕是字串拼出來的，內嵌引號容易出錯。
// 要擋冒泡：這顆鈕在展開列裡面，點下去會被外層當成「收合這一列」。
document.addEventListener('click', function (e) {
  var b = e.target && e.target.closest && e.target.closest('.dh-span');
  if (!b) return;
  e.stopPropagation();
  e.preventDefault();
  divHistSpan(b.getAttribute('data-code'));
});

// 容器裡不是圖的那些東西佔掉多少高（標題、附註），含上下外距。
// 「讀取中」那一行不算：它等一下就被換掉，算進去會讓第一次畫的圖偏矮。
var _divHistFitting = 0;
function _divHistChrome(el) {
  var used = 0;
  [].forEach.call(el.children, function (c) {
    if (c.tagName.toLowerCase() === 'svg') return;
    if (c.classList && c.classList.contains('modal-loading')) return;
    var cs = getComputedStyle(c);
    used += c.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
  });
  return used;
}

// 出借中股數（股）：從 _positions 的 lentShares 取（與持股庫存「借出」欄同一來源）。
// 借券期間仍可由券商補償股利，所以借出張數本來就包含在持有張數內，此處只是標註。
function _divLentShares(code) {
  if (typeof _positions === 'undefined' || !_positions) return 0;
  var n = 0;
  _positions.forEach(function (p) {
    if (String(p.code) !== String(code) || !p.lent) return;
    n += (p.lentShares != null ? p.lentShares : p.quantity);
  });
  return n;
}

// ── 本月除息個股 ──
// 來源：各檔 computeEtfYear 的除息結構（已含 TPEx 預告與手動補登），取「除息日落在本月」者。
// 那份結構只收除息年份，與年度估算的發放月編排分開，所以不會被「已領完的月份不補」
// 和「發放年不是今年不收」這兩道年度用的篩選連帶刪掉（見 computeEtfYear 的 byEx）。
// 排序：除息日由近至遠（月初→月底）。持有張數＝該次除息實際可領股數（除息日當天之後買進的批次已排除）。
function _divExMonthHtml(stocks, money, md) {
  var ym = _divTwDate().iso.slice(0, 7);
  var list = [];
  stocks.forEach(function (s) {
    (s.res.exRows || []).forEach(function (mo) {
      if (!mo.exDate || mo.exDate.slice(0, 7) !== ym) return;
      // 早就賣光的不列。估算的標的清單含「今年曾經持有、現在是零」的代號，
      // 年度總覽需要它們（今年確實領過），這張表不需要：手上沒有、這次也領不到，
      // 列出來就是一整列 0 與「—」，佔位置又讓合計那一行看起來像漏算。
      // 除息日曆早就只收持股，這裡跟它一致。
      // 除息日當天之後才買進的要留著：可領 0 但手上有，那一列在回答「這次領不到」。
      var _held = (typeof _sharesMap !== 'undefined' && _sharesMap && _sharesMap[s.code]) || 0;
      if (!(mo.shares > 0) && !(_held > 0)) return;
      var _r = (typeof _rows !== 'undefined') && _rows[s.code];
      var price = (_r && _r.close != null) ? _r.close
        : ((typeof _contracts !== 'undefined' && _contracts[s.code] && _contracts[s.code].reference) || null);
      // 持股成本（每股成本均價，同持股庫存「成本均價」）；預估年殖利率＝每股配息 × 年配息次數 ÷ 現價（同個股明細標頭）
      var pos = (typeof _positions !== 'undefined' && _positions || []).filter(function (p) { return String(p.code) === s.code; })[0];
      var recsAsc = ((typeof _divRecMap !== 'undefined' && _divRecMap[s.code]) || [])
        .filter(function (x) { return x.exDate; }).slice()
        .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; })
        .map(function (x) { return Object.assign({ code: s.code }, x); });
      var known = recsAsc.filter(function (x) { return x.amount > 0; }).slice(-1)[0];
      var ps = mo.perShare > 0 ? mo.perShare : (known ? known.amount : 0);   // 本次待公告 → 用最近一次已知金額
      var annPs = (ps && recsAsc.length) ? ps * (12 / _divInferStep(recsAsc)) : null;   // 年化每股配息
      var yld = (price && annPs) ? annPs / price * 100 : null;                              // 現價殖利率
      var costPx = pos && pos.price > 0 ? pos.price : null;
      var cyld = (costPx && annPs) ? annPs / costPx * 100 : null;                          // 成本殖利率（持有這批的實際配息報酬）
      // 這個除息日官方是否公告過：_divRecMap 有同一天的紀錄才算。沒有的話，
      // 除息日與發放日都是 computeEtfYear 依歷史配息節奏推出來的，日期本身還會變。
      var announced = recsAsc.some(function (x) { return x.exDate === mo.exDate; });
      list.push({ code: s.code, price: price, exDate: mo.exDate, payDate: mo.payDate, announced: announced,
        cost: costPx, yld: yld, cyld: cyld, yldGuess: !(mo.perShare > 0),
        shares: mo.shares, lent: _divLentShares(s.code),
        held: (typeof _sharesMap !== 'undefined' && _sharesMap && _sharesMap[s.code]) || 0,   // 目前實際持有（股）
        after: !!(mo.partial && !mo.shares),   // 除息日當天（含）之後才買進 → 領不到這次配息
        perShare: mo.perShare, total: mo.total, status: mo.status, mo: mo });
    });
  });
  list.sort(function (a, b) { return a.exDate < b.exDate ? -1 : (a.exDate > b.exDate ? 1 : 0); });
  // 跨年發放的那幾列：本月確實除息，但錢明年才入帳，所以月份總覽與年度總額不收。
  // 兩張表的合計因此本來就對不起來，不註明會看起來像其中一邊算錯。
  var crossY = list.filter(function (it) {
    return it.payDate && it.exDate && it.payDate.slice(0, 4) !== it.exDate.slice(0, 4);
  }).length;

  var h = '<div class="sec-title">本月除息個股</div>';
  if (!list.length) return h + '<div class="detail-note nb-keep">本月無除息個股。</div>';

  h += '<div class="dstat-wrap dexm-wrap"><table class="dstat dexm"><thead><tr>' +
    '<th class="dstat-code">代號</th><th class="num">現價</th>' +
    '<th class="num" title="標「推」者官方尚未公告，除息日與發放日皆依歷史配息節奏推估">除息日</th><th class="num">發放日</th>' +
    '<th class="num" title="每股成本均價（同持股庫存）">持股成本</th>' +
    '<th class="num" title="每股配息 × 年配息次數 ÷ 現價：現在買進的預估年報酬">預估年殖利率</th>' +
    '<th class="num" title="每股配息 × 年配息次數 ÷ 持股成本：手上這批持股的配息報酬">成本殖利率</th>' +
    '<th class="num" title="該次除息可領的張數：除息日前一天（含）已持有者；除息日當天之後才買進的不計">除息張數</th>' +
    '<th class="num" title="目前實際持有張數（含出借中）">持有張數</th>' +
    '<th class="num">除息金額</th><th class="num dstat-tot">總金額</th></tr></thead><tbody>';
  var sum = 0;
  list.forEach(function (it) {
    sum += it.total;
    var c = it.status === 'actual' ? ' dv-act' : ' dv-est';
    h += '<tr><td class="dstat-code">' + it.code + '</td>' +
      '<td class="num">' + (it.price != null ? it.price.toFixed(2) : '—') + '</td>' +
      '<td class="num' + c + '">' + md(it.exDate) +
        (it.announced ? '' : ' <span class="dexm-lent" title="官方尚未公告，除息日與發放日皆依歷史配息節奏推估，日期可能變動">推</span>') + '</td>' +
      '<td class="num">' + md(it.payDate) + '</td>' +
      '<td class="num">' + (it.cost != null ? it.cost.toFixed(2) : '<span style="color:var(--text3)">—</span>') + '</td>' +
      '<td class="num dexm-yld"' + (it.yldGuess && it.yld != null ? ' title="本次金額待公告，以最近一次已知配息估算"' : '') + '>' +
        (it.yld != null ? it.yld.toFixed(2) + '%' + (it.yldGuess ? '<span class="dexm-lent">*</span>' : '') : '<span style="color:var(--text3)">—</span>') + '</td>' +
      // 成本殖利率相對預估年殖利率：高→紅、低→綠、相同→白（依畫面顯示的兩位小數比較，看起來一樣就算相同）
      '<td class="num dexm-cyld" style="color:' + (function () {
        if (it.cyld == null || it.yld == null) return 'var(--text3)';
        var d = +it.cyld.toFixed(2) - +it.yld.toFixed(2);
        return d > 0 ? 'var(--up)' : (d < 0 ? 'var(--down)' : 'var(--text)');
      })() + '"' + (it.yldGuess && it.cyld != null ? ' title="本次金額待公告，以最近一次已知配息估算"' : '') + '>' +
        (it.cyld != null ? it.cyld.toFixed(2) + '%' + (it.yldGuess ? '<span class="dexm-lent">*</span>' : '') : '<span style="color:var(--text3)">—</span>') + '</td>' +
      '<td class="num">' + (it.shares / 1000).toLocaleString('zh-TW') +
        (it.after ? ' <span class="dexm-lent">(除息後買進)</span>' : '') +
        (it.mo.lentShares > 0 ? _divLentBtn(it.code, it.mo) : '') + '</td>' +
      // 持有張數：目前庫存；與除息張數不同時（除息後有買賣）變色提示；出借註記跟著目前持有走
      '<td class="num' + (it.held !== it.shares ? ' dexm-diff' : '') + '">' + (it.held / 1000).toLocaleString('zh-TW') +
        (it.lent ? ' <span class="dexm-lent">(借出 ' + (it.lent / 1000).toLocaleString('zh-TW') + ' 張)</span>' : '') + '</td>' +
      '<td class="num">' + (it.perShare ? it.perShare.toFixed(3) : '<span style="color:var(--text3)">待公告</span>') + '</td>' +
      '<td class="num dstat-tot">' + (it.perShare ? money(it.total) : '<span style="color:var(--text3)">—</span>') + '</td></tr>';
    if (it.mo.lentShares > 0 && _divLentOpen[it.code + '|' + it.exDate]) {
      h += '<tr class="dexm-lentx"><td class="dstat-code"></td><td colspan="10">' + _divLentLine(it.mo, money) + '</td></tr>';
    }
  });
  // 合計列的兩個平均殖利率：用持有金額加權，不取各列百分比的算術平均。
  // 算術平均會讓 1 張和 50 張的那檔一樣重，算出來的數字不對應任何一筆實際報酬。
  //   平均預估年殖利率 ＝ Σ(年化每股配息 × 持有股數) ÷ Σ(現價 × 持有股數)
  //   平均成本殖利率   ＝ Σ(年化每股配息 × 持有股數) ÷ Σ(持股成本 × 持有股數)
  // 權重用「持有張數」（目前庫存，含出借中），不是除息張數：殖利率講的是手上這些股的未來年報酬。
  // 兩個平均各自累加，缺現價或缺成本的那檔只從對應的那一個平均裡剔除，分子分母一起剔，比例才不會被拉歪。
  var wd = { ann: 0, val: 0 }, wc = { ann: 0, val: 0 };
  list.forEach(function (it) {
    var sh = it.held || 0;
    if (!sh || it.yld == null && it.cyld == null) return;
    if (it.yld != null && it.price > 0) { wd.ann += it.yld / 100 * it.price * sh; wd.val += it.price * sh; }
    if (it.cyld != null && it.cost > 0) { wc.ann += it.cyld / 100 * it.cost * sh; wc.val += it.cost * sh; }
  });
  var avgY = wd.val > 0 ? wd.ann / wd.val * 100 : null;
  var avgC = wc.val > 0 ? wc.ann / wc.val * 100 : null;
  var pct = function (v) { return v != null ? v.toFixed(2) + '%' : '<span style="color:var(--text3)">—</span>'; };
  h += '</tbody><tfoot><tr><td class="dstat-code">合計</td><td class="num"></td><td class="num"></td>' +
    '<td class="num"></td><td class="num"></td>' +
    '<td class="num dexm-yld" title="持有金額加權：Σ(年化每股配息 × 持有股數) ÷ Σ(現價 × 持有股數)">' + pct(avgY) + '</td>' +
    '<td class="num dexm-cyld" style="color:' + (function () {
      if (avgC == null || avgY == null) return 'var(--text3)';
      var d = +avgC.toFixed(2) - +avgY.toFixed(2);
      return d > 0 ? 'var(--up)' : (d < 0 ? 'var(--down)' : 'var(--text)');
    })() + '" title="持有成本加權：Σ(年化每股配息 × 持有股數) ÷ Σ(持股成本 × 持有股數)">' + pct(avgC) + '</td>' +
    '<td class="num"></td><td class="num"></td><td class="num"></td>' +
    '<td class="num dstat-tot">' + money(sum) + '</td></tr></tfoot></table></div>';

  if (crossY) h += '<div class="detail-note nb-keep">其中 ' + crossY +
    ' 檔的發放日跨到明年，月份總覽與年度總額不會計入，那筆錢明年才入帳。這張表與那兩處的合計因此不相等。</div>';
  return h;
}

// ── 月份總覽（依發放月）──
// 縱向＝個股（依總計高→低，可點代號改排序）、橫向＝1–12 月＋總計。
// 綠＝已發放、黃＝預估；空月留白不填 0；全年為 0 的個股不列入。
// 排序狀態存本機，重新整理後維持（代號／總計兩種；不合法的值回預設「總計 ▼」）
var DIV_STAT_SORT_LS = 'divest_stat_sort_v1';
var _divStatSort = (function () {
  try { var v = localStorage.getItem(DIV_STAT_SORT_LS); if (/^(code|tot)(Asc|Desc)$/.test(v || '')) return v; } catch (e) {}
  return 'totDesc';
})();
function divStatSort(key) {
  _divStatSort = (_divStatSort === key + 'Desc') ? key + 'Asc' : key + 'Desc';
  try { localStorage.setItem(DIV_STAT_SORT_LS, _divStatSort); } catch (e) {}
  renderDividendEst();
}
function _divStatRows(stocks) {
  var rows = [];
  stocks.forEach(function (s) {
    // m／tot 為合計（排序與欄合計用）；lent／lentTot 為其中借券補償的部分，畫面另拆一列
    // fix／unk：還沒領的那幾筆，發放日是公告的（fix）還是推算的（unk）。
    // 一格可能裝兩次除息（00981B 的 3/3 與 3/19 分別在 3、4 月發放），
    // 只有整格都公告了才算公告；混著的時候照推算處理，不把不確定的部分說成確定。
    var r = { code: s.code, out: !!s.soldOut, m: {}, act: {}, fix: {}, fixD: {}, unk: {},
              tot: 0, lent: {}, lentTot: 0 };
    (s.res.months || []).forEach(function (m) {
      r.m[m.month] = (r.m[m.month] || 0) + m.total;
      if (m.status === 'actual') r.act[m.month] = true;
      else if (m.derivedPay) r.unk[m.month] = true;
      else { r.fix[m.month] = true; r.fixD[m.month] = m; }
      r.tot += m.total;
      if (m.lentTotal > 0) { r.lent[m.month] = (r.lent[m.month] || 0) + m.lentTotal; r.lentTot += m.lentTotal; }
    });
    if (r.tot > 0) rows.push(r);          // 全年 0 元（今年尚未配息）不列入
  });
  var asc = /Asc$/.test(_divStatSort);
  rows.sort(function (a, b) {
    if (/^code/.test(_divStatSort)) {
      var c = String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
      return asc ? c : -c;
    }
    return asc ? a.tot - b.tot : b.tot - a.tot;
  });
  return rows;
}
function _divStatTableHtml(stocks, money, title, labels) {
  var rows = _divStatRows(stocks);
  if (!rows.length) return '';
  var arrow = function (key) {
    return _divStatSort === key + 'Asc' ? '▲' : (_divStatSort === key + 'Desc' ? '▼' : '↕');
  };
  var sorted = function (key) { return _divStatSort.indexOf(key) === 0 ? ' sorted' : ''; };
  var h = '<div class="divest-divider"></div><div class="sec-title">' + (title || '月份總覽（依發放月）') + '</div>' +
    '<div class="dstat-wrap"><table class="dstat">' +
    '<thead><tr><th class="dstat-code sort-th' + sorted('code') + '" onclick="divStatSort(\'code\')" title="點擊排序">代號<span class="sort-ind">' + arrow('code') + '</span></th>';
  for (var mo = 1; mo <= 12; mo++) h += '<th class="num">' + (labels ? labels[mo - 1] : mo + '月') + '</th>';
  h += '<th class="num dstat-tot sort-th' + sorted('tot') + '" onclick="divStatSort(\'tot\')" title="點擊排序">總計<span class="sort-ind">' + arrow('tot') + '</span></th></tr></thead><tbody>';

  var colT = {}, grand = 0;
  rows.forEach(function (r) {
    // 有借出的檔拆兩列：主列＝直接入帳（發行公司匯入），子列＝借券補償（借券人另付）。兩列相加＝合計，欄合計不變。
    // 三種狀態：已領（綠）、未領但發放日已公告（金＋底線）、未領且發放日是推算的（金）。
    // 底線不換顏色：換第三個顏色會跟「已領／未領」這一組對立混在一起，
    // 而公告與否是未領裡面的細分，不是另一類。
    var cell = function (v, mo) {
      if (!v) return '<td class="num"></td>';
      var done = r.act[mo], fixed = !done && r.fix[mo] && !r.unk[mo];
      // 底線講的是「到帳月份確定」，不是「金額確定」。
      // 2026-11-20 實測 00984D 12/23 那筆：發放日已公告，但 e添富 的金額欄是空的，
      // 畫面上的錢是沿用上期算的。把日期寫出來，使用者才查得動。
      var fd = r.fixD[mo];
      var tip = done ? '已領'
        : (fixed ? ('發放日 ' + (fd && fd.payDate ? fd.payDate : '—') + ' 已公告'
                    + (fd && fd.exDate ? '（除息 ' + fd.exDate + '）' : '')
                    + '，到帳月份確定。金額仍可能由投信調整')
                 : '發放日尚未公告，月份是依這一檔過去「除息到發放」的間隔推算的');
      return '<td class="num ' + (done ? 'dv-act' : 'dv-est') + '" title="' + tip + '">'
        + (fixed ? '<span class="dv-fix">' + money(v) + '</span>' : money(v)) + '</td>';
    };
    h += '<tr><td class="dstat-code"' + (r.out ? ' title="已全數賣出；只計持有期間已領的配息"' : '') + '>' + r.code +
      (r.out ? '<span class="dexm-lent"> (已出清)</span>' : '') + '</td>';
    for (var mo = 1; mo <= 12; mo++) {
      var v = r.m[mo];
      if (v) { colT[mo] = (colT[mo] || 0) + v; grand += v; }
      h += cell(v ? v - (r.lent[mo] || 0) : 0, mo);
    }
    h += '<td class="num dstat-tot">' + money(r.tot - r.lentTot) + '</td></tr>';
    if (r.lentTot > 0) {
      h += '<tr class="dstat-lent"><td class="dstat-code" title="除息日借出中的股數：配息由借券人另付權益補償，與直接入帳分開到帳">└ 借券補償</td>';
      for (var lm = 1; lm <= 12; lm++) h += cell(r.lent[lm] || 0, lm);
      h += '<td class="num dstat-tot">' + money(r.lentTot) + '</td></tr>';
    }
  });
  h += '</tbody><tfoot><tr><td class="dstat-code">合計</td>';
  for (var k = 1; k <= 12; k++) h += '<td class="num">' + (colT[k] ? money(colT[k]) : '') + '</td>';
  h += '<td class="num dstat-tot">' + money(grand) + '</td></tr></tfoot></table></div>';
  return h;
}

// 借券拆分：放不進原本一列，改成點開才顯示的下拉列（個股明細、本月除息個股共用）
function divLentToggle(key) {
  _divLentOpen[key] = !_divLentOpen[key];
  renderDividendEst();
}
function _divLentBtn(code, mo) {
  var key = code + '|' + mo.exDate;
  return ' <span class="divest-lent-tg" onclick="divLentToggle(\'' + key + '\')" title="拆分直接入帳與借券補償">含借出' +
    (_divLentOpen[key] ? ' ▾' : ' ▸') + '</span>';
}
function _divLentLine(mo, money) {
  var lots = function (sh) { return (sh / 1000).toLocaleString('zh-TW'); };
  var direct = mo.shares - mo.lentShares;
  return '直接入帳 <b>' + lots(direct) + '</b> 張 <b>' + money(mo.total - mo.lentTotal) + '</b>' +
    '　借券補償 <b>' + lots(mo.lentShares) + '</b> 張 <b>' + money(mo.lentTotal) + '</b>' +
    '<span class="divest-lent-src">' + (typeof lentSrcText === 'function' ? lentSrcText(mo) : '') + '</span>';
}

function toggleDivStock(code) {
  _divEstOpen[code] = !_divEstOpen[code];
  renderDividendEst();
}

// ── 上櫃除權息預告表（TPEx OpenAPI，官方 JSON；每日 1 次即涵蓋全市場，零額外成本）──
// 供股利估算與填息追蹤共用：任一頁先用到就抓並快取，不再互相相依
var TPEX_CAL_LS = 'refill_cal_v2';   // v2：併入上市 TWSE 預告表
function _tpexCached() {
  try { var c = JSON.parse(localStorage.getItem(TPEX_CAL_LS) || 'null'); if (c && c.day === _divTwDate().iso) return c.rows; } catch (e) {}
  return null;
}
async function fetchTpexExright() {
  var hit = _tpexCached();
  if (hit) return hit;
  var rows = [];
  try {
    var url = 'https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost';
    var r = await fetch(NEWS_GAS_URL + '?url=' + encodeURIComponent(url));
    var j = await r.json();
    (Array.isArray(j) ? j : []).forEach(function (x) {
      var d = String(x.ExRrightsExDividendDate || '');
      if (d.length !== 7) return;                                    // 民國 yyyMMdd
      var iso = (+d.slice(0, 3) + 1911) + '-' + d.slice(3, 5) + '-' + d.slice(5, 7);
      var amt = parseFloat(x.CashDividend);                          // 可能是「尚未公告」
      rows.push({ code: String(x.SecuritiesCompanyCode), name: x.CompanyName || '',
        exDate: iso, amount: isNaN(amt) ? null : amt, payDate: null, src: 'TPEx' });
    });
  } catch (e) { console.warn('[tpex exright]', e); }
  // 上市：TWSE 除權除息預告表（OpenAPI TWT48U_ALL，約涵蓋未來兩週）；只取有除息者
  try {
    // openapi.twse 與 www.twse 是不同主機，實測沒有 CORS，所以仍走代理
    var r2 = await _divViaFetch('https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL', 40000);
    var j2 = await r2.json();
    (Array.isArray(j2) ? j2 : []).forEach(function (x) {
      var d = String(x.Date || '');
      if (d.length !== 7 || String(x.Exdividend || '').indexOf('息') < 0) return;
      var amt = parseFloat(x.CashDividend);
      rows.push({ code: String(x.Code), name: x.Name || '',
        exDate: (+d.slice(0, 3) + 1911) + '-' + d.slice(3, 5) + '-' + d.slice(5, 7),
        amount: isNaN(amt) || amt <= 0 ? null : amt, payDate: null, src: 'TWSE' });
    });
  } catch (e) { console.warn('[twse exright]', e); }
  if (rows.length) { try { localStorage.setItem(TPEX_CAL_LS, JSON.stringify({ day: _divTwDate().iso, rows: rows })); } catch (e) {} }
  return rows;
}

// 併入「已公告但資料源尚未收錄」的除息：TPEx 除權息預告表（填息追蹤頁快取）＋使用者手動補登
// 目的：剛公告、e添富/Yahoo 還沒更新時，估算即可改採實際除息日與金額，而非以往年推估
// 只讀 localStorage 既有快取，不額外發網路請求；同除息日「已有值優先、缺漏才補」
// ── 官方除權息歷史（第二資料源）──
// e添富只到約 2025/01、Yahoo 會漏筆（00981B 漏掉 2026-03-03 每股 0.062，券商實領金額證實確有此次）。
// 上櫃：TPEx「除權除息計算結果表」exDailyQ；上市：TWSE「除權除息計算結果表」TWT49U。兩者皆可指定日期區間。
// 抓近兩年（歷年配息圖要用），每半年一段、上市上櫃並行共 8 次；只留持有代號，當日快取。
// 不用一年一段：TPEx 一年約 1,300 筆，GAS 端常逾時（回 {"error":"逾時…"}），半年一段並各重試一次。
var DIV_OFFHIST_LS = 'divest_offhist_v2';
// { day: 最後一次完整更新日, codes: 持股代號組合, map: { code: [{ exDate, amount, src }] } }
// 過去的除權息結果不會再變 → 保留上次完整資料（不限當天），每日只補抓「上次更新日前 7 天～今天」這段。
// GAS 壅塞時全部 8 段常逾時；增量只需 2 段，且抓不到時仍可用前次資料，不致漏掉已知的除息。
var _divOffHist = null;
function _divOffHistStored() {
  if (!_divOffHist) { try { _divOffHist = JSON.parse(localStorage.getItem(DIV_OFFHIST_LS) || 'null'); } catch (e) {} }
  return _divOffHist;
}
function _divOffHistReady(codes) {
  var c = _divOffHistStored();
  return !!(c && c.day === _divTwDate().iso && c.codes === codes.slice().sort().join(','));
}
var _divOffHistBusy = false;
async function _divLoadOfficialHist(codes, force) {
  var today = _divTwDate().iso, key = codes.slice().sort().join(',');
  if (!force && _divOffHistReady(codes)) return;
  var prev = _divOffHistStored();
  var t = Date.parse(today), DAY = 86400000, horizon = t - 730 * DAY;   // 歷年配息圖要兩年
  // 增量：同一組持股且有前次完整資料 → 從前次更新日前 7 天抓起（重疊一週，避免邊界漏筆）；否則抓滿兩年
  var from = (prev && prev.codes === key && prev.day) ? Math.max(horizon, Date.parse(prev.day) - 7 * DAY) : horizon;
  var spans = [];
  for (var end = t; end > from; end -= 183 * DAY) spans.push([new Date(Math.max(from, end - 182 * DAY)), new Date(end)]);

  var want = {}; codes.forEach(function (c) { want[c] = true; });
  var fresh = {}, okCount = 0;
  var add = function (code, iso, amt, src) {
    code = String(code).trim();
    if (!want[code] || !iso || !(amt > 0)) return;
    (fresh[code] = fresh[code] || []).push({ exDate: iso, amount: amt, src: src });
  };
  var via = async function (u) {           // GAS 逾時會回 {error}（HTTP 200），當作失敗重試一次
    for (var a = 0; a < 2; a++) {
      try {
        var j = await _divViaFetch(u, 40000).then(function (r) { return r.json(); });
        if (j && !j.error) return j;
      } catch (e) { hush('dividend-est', _divSrcTag('官方配息歷史 ' + _divHostOf(u), e)); }
    }
    throw new Error('GAS 抓取失敗：' + u);
  };
  var roc = function (d) { return (d.getUTCFullYear() - 1911) + '/' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '/' + ('0' + d.getUTCDate()).slice(-2); };
  var ymd = function (d) { return d.toISOString().slice(0, 10).replace(/-/g, ''); };
  var rocToIso = function (txt) {   // 「115/03/03」或「115年03月03日」
    var m = String(txt || '').match(/(\d{2,3})\D(\d{1,2})\D(\d{1,2})/);
    return m ? (+m[1] + 1911) + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : null;
  };
  await Promise.all(spans.map(async function (sp) {
    try {       // TPEx：欄位 0 除權息日期、1 代號、6 息值
      var j = await via('https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=' + roc(sp[0]) + '&endDate=' + roc(sp[1]) + '&response=json');
      var tb = j && j.tables && j.tables[0];
      if (j && j.stat === 'ok' && tb) { okCount++; (tb.data || []).forEach(function (x) { add(x[1], rocToIso(x[0]), parseFloat(x[6]), 'TPEx'); }); }
    } catch (e) { console.warn('[TPEx 除權息歷史]', e); }
  }).concat(spans.map(async function (sp) {
    try {       // TWSE：欄位 0 資料日期、1 代號、5 權值＋息值、6 權/息（ETF 只取「息」）
      var j = await via('https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=' + ymd(sp[0]) + '&endDate=' + ymd(sp[1]) + '&response=json');
      var tb = j && (j.tables ? j.tables[0] : j);
      if (j && /ok/i.test(j.stat || '') && tb) {
        okCount++;
        (tb.data || []).forEach(function (x) { if (/息/.test(x[6]) && !/權/.test(x[6])) add(x[1], rocToIso(x[0]), parseFloat(x[5]), 'TWSE'); });
      }
    } catch (e) { console.warn('[TWSE 除權息歷史]', e); }
  })));
  if (okCount < spans.length * 2) return;          // 有任一段失敗 → 不更新（沿用前次完整資料），下次再試

  // 組合：前次資料中早於本次抓取起點的保留，其餘以本次結果為準；超過兩年的丟掉
  var fromIso = new Date(from).toISOString().slice(0, 10), horizonIso = new Date(horizon).toISOString().slice(0, 10);
  var map = {};
  codes.forEach(function (c) {
    var keep = ((prev && prev.codes === key && prev.map[c]) || []).filter(function (r) { return r.exDate < fromIso && r.exDate >= horizonIso; });
    var list = keep.concat(fresh[c] || []);
    if (list.length) map[c] = list;
  });
  _divOffHist = { day: today, codes: key, map: map };
  try { localStorage.setItem(DIV_OFFHIST_LS, JSON.stringify(_divOffHist)); } catch (e) {}
}
// 併入：同一檔、除息日相差 3 天內視為同一次（各來源時區／登錄日可能差一天）→ 以官方金額為準、保留原發放日；
// 找不到對應的 → 新增一筆（發放日未知，由 _divDerivePay 推算）。
function _divMergeOfficialHist(recMap, codes) {
  var hist = _divOffHist && _divOffHist.map;
  if (!hist) return;
  var near = function (a, b) { return Math.abs(Date.parse(a) - Date.parse(b)) <= 3 * 86400000; };
  codes.forEach(function (code) {
    var off = hist[code];
    if (!off || !off.length) return;
    var list = (recMap[code] || []).map(function (x) { return Object.assign({}, x); });   // 複製，避免污染 e添富 快取物件
    off.forEach(function (o) {
      var cur = list.filter(function (x) { return x.exDate && near(x.exDate, o.exDate); })[0];
      if (cur) {
        if (cur.amount == null || Math.abs(cur.amount - o.amount) > 1e-6) { cur.amount = o.amount; cur._src = (cur._src ? cur._src + '＋' : '') + o.src; }
      } else {
        list.push({ code: code, name: (_contracts[code] && _contracts[code].name) || '', exDate: o.exDate, payDate: null, amount: o.amount, _src: o.src + '歷史' });
      }
    });
    recMap[code] = list;
  });
}

// allCodes＝本次估算的代號範圍（持股／指定查詢）。
// 沒有它的話只能處理「本來就有歷史配息紀錄」的代號，剛掛牌、還沒配過息的 ETF
// 就算 Yahoo 已公告第一次除息也會被擋掉，除息日曆與估算都看不到。
function _divMergeAnnounced(recMap, allCodes) {
  var allow = {};
  (allCodes || []).forEach(function (c) { allow[String(c)] = true; });
  var add = {};
  var push = function (code, exDate, payDate, amount, src) {
    if (!exDate) return;
    if (!recMap[code] && !allow[code]) return;     // 範圍外的代號不收，避免全市場湧進來
    (add[code] = add[code] || []).push({ exDate: exDate, payDate: payDate || null, amount: amount, src: src });
  };
  try {                                            // TPEx 除權息預告（全市場快取，取持股者）
    var cal = JSON.parse(localStorage.getItem(TPEX_CAL_LS) || 'null');
    if (cal && cal.rows) cal.rows.forEach(function (r) { push(String(r.code), r.exDate, r.payDate, r.amount, r.src || 'TPEx'); });
  } catch (e) {}
  try {                                            // Yahoo 下一期（etf-divnext.py 每日）：官方只申報日期、金額還 pending 時由它補
    if (typeof dmNextRaw === 'function') {
      // 掃 recMap ∪ allCodes：只掃 recMap 的話，沒有歷史紀錄的新 ETF 連問都不會問 Yahoo
      var seen = {};
      Object.keys(recMap).concat(Object.keys(allow)).forEach(function (code) {
        if (seen[code]) return;
        seen[code] = 1;
        var y = dmNextRaw(code);
        if (y) push(code, y.ex, y.pay, y.amt, 'Yahoo預告');
      });
    }
  } catch (e) { hush('dividend-est', e); }
  try {                                            // 手動補登（後併入，可補上 TPEx 缺的金額/發放日）
    var man = JSON.parse(localStorage.getItem('refill_manual_v1') || '{}');
    Object.keys(man).forEach(function (code) {
      var m = man[code]; if (m) push(String(code), m.exDate, m.payDate, m.amount, '手動');
    });
  } catch (e) {}

  Object.keys(add).forEach(function (code) {
    var list = (recMap[code] || []).map(function (x) { return Object.assign({}, x); }); // 複製，避免污染 e添富 快取物件
    var byEx = {};
    list.forEach(function (x) { if (x.exDate) byEx[x.exDate] = x; });
    add[code].forEach(function (n) {
      var cur = byEx[n.exDate];
      if (cur) {                                   // 已有同除息日 → 只補缺漏欄位
        var used = false;
        // 核對：財經網站先給的金額，等官方公告後對一次。官方值一律為準（不覆蓋），
        // 但兩邊不同就記下來，否則先看到的那個數字被默默換掉，不會知道它曾經錯過。
        if (cur.amount != null && n.amount != null &&
            +cur.amount.toFixed(3) !== +n.amount.toFixed(3)) {
          cur._diff = { src: n.src, amount: n.amount };
        }
        if (cur.amount == null && n.amount != null) { cur.amount = n.amount; used = true; }
        if (!cur.payDate && n.payDate) { cur.payDate = n.payDate; used = true; }
        // 記下是誰補的：除息日曆「來源」欄要看得出金額其實來自 Yahoo 而不是官方
        if (used && n.src && String(cur._fill || '').indexOf(n.src) < 0) {
          cur._fill = cur._fill ? cur._fill + '＋' + n.src : n.src;
        }
      } else {                                   // 新除息日 → 加入（金額未公告時由估算沿用最近一次）
        var rec = { code: code, name: '', exDate: n.exDate, payDate: n.payDate, amount: n.amount, _src: n.src };
        list.push(rec); byEx[n.exDate] = rec;
      }
    });
    recMap[code] = list;
  });
}

// 取單檔配息紀錄（e添富 優先、Yahoo 後備），結果併入 _divRecMap 快取；供換股試算查「指定代碼」
// 併入「已公告但還沒除息」的那一次。
//
// 為什麼放在這裡而不是各呼叫端：兩個來源都只給已經除完息的紀錄 ——
// e添富只涵蓋上市 ETF，上櫃的退回 Yahoo，而 Yahoo 的配息只有歷史。
// 下一次的除息日要另外從 TPEx 預告表／Yahoo 下一期（etf-divnext.py 每日）／手動補登來。
// 股利估算自己有做這個合併，關注股票沒有，所以同一檔在兩頁看到的最後一次除息不一樣：
// 2026-11-09 實測 00989B（上櫃債券 ETF），關注股票停在 10/16，
// 但 data/etf-div-next.json 早就有 {ex:2026-11-16, pay:2026-12-04, amt:0.066}。
// 併進 _divGetRecs 之後每個呼叫端都拿得到，不必各自記得補一次。
//
// 合併本身冪等（依除息日去重、只補缺漏欄位），股利估算後面再併一次不會重複。
async function _divMergeNext(code) {
  // dmNextRaw 讀的是非同步載入的 JSON，不等它會在剛進頁時靜靜地什麼都沒併到
  if (typeof _dmReady !== 'undefined') { try { await _dmReady; } catch (e) { hush('dividend-est', e); } }
  if (typeof _divMergeAnnounced !== 'function') return;
  var m = {};
  m[code] = _divRecMap[code] || [];
  try {
    _divMergeAnnounced(m, [code]);
    if (m[code]) _divRecMap[code] = m[code];     // 合併會回傳新陣列，不會污染 e添富 的共用快取
  } catch (e) { hush('dividend-est', e); }
}
async function _divGetRecs(code, force) {
  code = String(code);
  if (!force && _divRecMap[code] && _divRecMap[code].length) return _divRecMap[code];
  if (!Object.keys(_divByCode).length) {
    try {
      var rows = await fetchEtfDividendList(force);
      var bc = {};
      rows.forEach(function (r) { (bc[r.code] = bc[r.code] || []).push(r); });
      _divByCode = bc;
    } catch (e) { hush('dividend-est', _divSrcTag('e添富 配息清單', e)); }
  }
  if (_divByCode[code] && _divByCode[code].length) {
    _divRecMap[code] = _divByCode[code];
    await _divMergeCmOne(code, force);
    await _divMergeNext(code);
    return _divRecMap[code];
  }
  var yr = [];
  try { yr = await fetchYahooDiv(code, force); } catch (e) { hush('dividend-est', e); }
  _divRecMap[code] = yr || [];
  await _divMergeCmOne(code, force);
  await _divMergeNext(code);
  return _divRecMap[code];
}
async function _divMergeCmOne(code, force) {
  var m = {};
  m[code] = _divRecMap[code] || [];
  try { await _divMergeCm(m, [code], force); } catch (e) { hush('dividend-est', e); }
  if (m[code] && m[code].length) _divRecMap[code] = m[code];
}

// 只刷新現價快照（重抓持股 ETF 快照後重繪，不重抓配息資料、不動 GAS）
async function refreshDivPrices() {
  var btn = document.getElementById('divest-refpx');
  if (btn) btn.textContent = '刷新中…';
  try {
    var cons = Object.keys((typeof _sharesMap !== 'undefined' && _sharesMap) || {}).filter(isEtfCode)
      .map(function (c) { return _contracts[c]; }).filter(Boolean);
    if (cons.length) {
      var snaps = await fetchSnapshots(cons);
      snaps.forEach(function (s) { _rows[s.code] = { close: s.close, total_volume: s.total_volume, time: (s.datetime || '').slice(11, 19) }; });
    }
  } catch (e) { console.warn('[divest refresh px]', e); }
  if (btn) btn.textContent = '↻ 刷新現價';
  if (typeof _divEstResult !== 'undefined' && _divEstResult) renderDividendEst();
}
