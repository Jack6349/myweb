// 股利總管 Web — ETF 收益分配組成占比（公開資訊觀測站 MOPS）
// 資料檔 data/etf-div-mix.json 由 shioaji-server/etf-divmix.py 每日 19:00 排程產生並上傳。
// 網頁只讀不抓：MOPS 明細需逐筆 POST 且回 HTML，GAS 代理只收 JSON，瀏覽器端抓不到。
//
// 另讀 data/etf-div-next.json（etf-divnext.py 每日，來源 Yahoo 台股）補「下一期已公告金額」。
// 為什麼要補：投信公告金額的時間比 MOPS 申報早很多。實測 00984D 的 10/05 除息，
// 券商 9/20 公告、當天有新聞，MOPS 到 9/28 仍是未公告，TWSE 預告表金額欄空白。
// 可靠度已驗：三檔已除息者與 MOPS 逐筆相符，不是沿用前期的推估。
// 分工：占比與歷史一律以 MOPS 為準，本檔只在 MOPS 該筆尚未有金額時填補。
//
// 五項占比（MOPS 原始欄位）：
//   d  股利所得      ┐ 本業：成分股配息與債息，可重複發生
//   i  利息所得      ┘
//   e  收益平準金      把新申購者的本金撥一部分當配息發，會稀釋淨值
//   c  已實現資本利得  基金賣股賺的價差，行情反轉就沒有
//   cc 賣出選擇權權利金 掩護性買權策略收入（主動式 ETF 才有），會持續產生
//   o  其他所得
// c／cc 分開存的理由：00918 的 100% 是賣股價差（一次性），00404A 的 68% 是 covered call
// 權利金（策略性、可重複），兩者品質不同，不能併成一個「資本利得」看。

var DM_STALE_DAYS = 5;       // 每日 19:00 更新；超過 5 天＝排程連續數日未成功
var DM_MONTHS = 12;          // 統計區間。用「近 12 個月」而非固定期數，月配與季配的時間長度才一致
// 原本有 DM_TREND_PP = 5，差距超過 5 個百分點才標箭頭，註解寫「避免小幅波動一直跳」。
// 那個 5 是憑感覺訂的，沒有依據，而且它把連續量硬切成改善／持平／惡化三格，
// 4.9pp 和 5.1pp 會落在不同格子。改成直接顯示差值，由看的人自己判斷大小。

var _dmMap = null, _dmDay = null, _dmLoaded = false, _dmNext = null, _dmNextDay = null;

// 兩份 JSON 都載完才 resolve。股利估算要在併入「已公告除息」之前 await 它，
// 否則第一次進頁時 Yahoo 還沒到，除息日曆會少掉那一筆金額。
var _dmReady = (function () {
  var a = fetch('data/etf-div-mix.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { if (j && j.map) { _dmMap = j.map; _dmDay = j.updated || null; } })
    .catch(function (e) { hush('div-mix', e); });
  // 下一期已公告金額，失敗不影響主資料
  var b = fetch('data/etf-div-next.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { if (j && j.map) { _dmNext = j.map; _dmNextDay = j.updated || null; } })
    .catch(function (e) { hush('div-mix', e); });
  return Promise.all([a, b]).then(function () {
    _dmLoaded = true;
    if (typeof dmOnLoad === 'function') dmOnLoad();
  });
})();

function _dmTodayIso() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}
// 從今天往前推 n 個月的 ISO 日期
// 從指定日期往前推 n 個月
function _dmBackMonthsFrom(iso, n) {
  var d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
}
function _dmBackIso(n) {
  var d = new Date(Date.now() + 8 * 3600000);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
}

// 近 months 個月內、已公告占比的期數（新→舊）。pending（只發了評價結果公告）不列入計算。
function dmRecs(code, months) {
  var list = _dmMap && _dmMap[String(code)];
  if (!list || !list.length) return [];
  var from = _dmBackIso(months == null ? DM_MONTHS : months);
  return list.filter(function (x) { return x.pct && x.ex >= from; });
}

// 上一次除息日（含 pending，因為計息區間是以除息日界定，跟占比公告了沒無關）。
// 用 dmRecs 反推會出錯：00988B 的 2026-07-16 那期還在待公告，被濾掉後
// 2026-08-18 的上一次會變成 2026-06-15，區間從 33 天膨脹成 64 天。
function dmPrevEx(code, ex) {
  var list = _dmMap && _dmMap[String(code)];
  if (!list || !list.length) return null;
  var best = null;
  for (var i = 0; i < list.length; i++) {
    var e = list[i].ex;
    if (e && e < ex && (best == null || e > best)) best = e;
  }
  return best;
}

// 下一期「已公告但 MOPS 尚未申報」的配息金額（來源 Yahoo，見檔頭）。
// 只在該除息日於 MOPS 完全沒有金額時回傳；MOPS 一旦有值就以 MOPS 為準，本函式回 null。
function dmNext(code) {
  var y = _dmNext && _dmNext[String(code)];
  if (!y || !(y.amt > 0) || !y.ex) return null;
  var list = (_dmMap && _dmMap[String(code)]) || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].ex === y.ex && list[i].amt > 0) return null;   // MOPS 已有，不用補
  }
  return { ex: y.ex, pay: y.pay || null, amt: y.amt, period: y.period || null, src: 'Yahoo' };
}

// Yahoo 的下一期除息原始值，不看 MOPS 有沒有（dmNext 會擋，那是給健康度用的）。
// 除息日曆與股利估算用：官方（e添富／TPEx）給除息日與發放日，Yahoo 常常先有金額——
// 2026-10-05 那批九檔，MOPS 都還是 pending（只有日期、沒有金額），Yahoo 已經有 0.042～0.085。
// 合併端只補缺漏欄位，所以官方一公告就自動改用官方值。
function dmNextRaw(code) {
  var y = _dmNext && _dmNext[String(code)];
  if (!y || !y.ex) return null;
  return { ex: y.ex, pay: y.pay || null, amt: (y.amt > 0 ? y.amt : null) };
}

// 尚未公告占比的最近一次除息（表二標「下期待公告」用）
function dmPending(code) {
  var list = _dmMap && _dmMap[String(code)];
  if (!list || !list.length) return null;
  var from = _dmBackIso(2);
  for (var i = 0; i < list.length; i++) {
    if (list[i].pending && list[i].ex >= from) return list[i];
  }
  return null;
}

// 線性遞減加權的組成占比：最新一期權重 n、最舊一期權重 1。
// 用加權而非單純平均，是因為平均會把趨勢抹掉——00984D 平準金 11.8→40→35.3→57.6，
// 平均 36% 看起來只是偏高，實際最新一期已經到 57.6%。
function dmMix(code, months) {
  var rs = dmRecs(code, months);
  if (!rs.length) return null;
  var n = rs.length, tot = n * (n + 1) / 2, out = { d: 0, i: 0, e: 0, c: 0, cc: 0, o: 0 };
  rs.forEach(function (r, idx) {
    var w = (n - idx) / tot;                  // rs 是新→舊，idx 0 權重最高
    ['d', 'i', 'e', 'c', 'cc', 'o'].forEach(function (k) { out[k] += (r.pct[k] || 0) * w; });
  });
  out.n = n;
  out.core = out.d + out.i;                   // 本業（股利＋利息）
  out.cap = out.c + out.cc;                   // 資本利得合計（賣股價差＋權利金）
  return out;
}

// 金額加權的組成占比與金額，給衛星評比的配息來源與壓力試算用。
//
// 跟 dmMix 的線性遞減加權是兩個問題，不能互相取代：
//   dmMix　　 「組成的趨勢往哪走」。最新一期權重最高，用來看平準金比重是不是
//   　　　　　 在升高。00984D 平準金 11.8→40→35.3→57.6，平均 36% 看不出變化。
//   dmAmtMix　「我這一年實際領到的錢，有多少來自哪裡」。權重是該期配息金額，
//   　　　　　 因為壓力試算要算的是金額，不是比例。00934 十二期直接平均資本利得
//   　　　　　 是 79.28%，金額加權是 89.93%，差 10.65 個百分點，因為金額最大的
//   　　　　　 那幾期剛好都是 100% 資本利得。用平均會低估風險。
//
// cc 不併進 c。00918 的 100% 是賣股價差，一次性；00406A 的 100% 是 covered call
// 權利金，策略性、可重複。兩者在壓力試算裡的意義相反：賣股價差行情反轉就沒有，
// 權利金只要還在賣買權就會持續產生。
//
// fullAmt 是這檔在同一區間實際配出去的總金額，由呼叫端給（評比頁用合併後的
// 官方＋Yahoo 配息，那是權威值）。占比一律以它為分母，沒申報組成的部分
// 獨立成一列「尚未申報組成」，不消失也不被攤進其他來源。
// 不給 fullAmt 時退回用這份檔自己的金額合計，涵蓋率就無從判斷。
function dmAmtMix(code, months, fullAmt, asof, fromIso) {
  var list = (_dmMap && _dmMap[String(code)]) || [];
  // 區間起點要跟歷史殖利率用同一個基準日往回推，不是從今天推。
  // 評比基準日可能落後今天好幾天（最新交易日涵蓋率不足八成時會退回），
  // 兩邊用不同起點，邊界上的那一次除息就會一邊算進去、一邊沒有。
  // fromIso 直接指定區間起點，給「共同期間」用：兩檔比較時要用同一段日子，
  // 各自的近十二個月是不同長度的東西。00984D 2026-02 才上市，近十二個月
  // 只有 8 期配息；00981D 有 12 期。拿 8 期的累計跟 12 期的累計比殖利率，
  // 新上市的那一檔天生吃虧，而那是期間不同造成的，不是標的差。
  var from = fromIso || (asof ? _dmBackMonthsFrom(asof, months || DM_MONTHS)
                              : _dmBackIso(months || DM_MONTHS));
  var to = asof || '9999-99-99';
  var keys = ['d', 'i', 'e', 'c', 'cc', 'o'];
  var amt = { d: 0, i: 0, e: 0, c: 0, cc: 0, o: 0 };
  var tot = 0, have = 0, n = 0, nHave = 0, odd = [];
  list.forEach(function (r) {
    if (!r.ex || r.ex <= from || r.ex > to || !r.amt) return;
    n++; tot += r.amt;
    var p = r.pct;
    if (!p) return;
    var sum = 0;
    keys.forEach(function (k) { sum += (+p[k] || 0); });
    if (sum <= 0) return;
    if (Math.abs(sum - 100) > 0.5) odd.push([r.ex, Math.round(sum * 100) / 100]);
    nHave++; have += r.amt;
    keys.forEach(function (k) { amt[k] += r.amt * (+p[k] || 0) / 100; });
  });
  // 整個區間都沒有組成資料，但這檔確實配了錢（009801 近12月配 1.0 元、
  // 組成資料是 0 筆）。這時不能回 null 讓卡片整個消失，要回一筆全額未申報的，
  // 使用者才知道「有配息、但不知道從哪來」，而不是以為沒配息。
  if (!n && !nHave && !(fullAmt > 0)) return null;
  // 占比的分母用 full（這檔實際配出去的總額，由呼叫端給），不是 have。
  //
  // 為什麼不能用 have：MOPS 的組成申報會落後，有些期數掛 pending 好幾個月。
  // 00981D 的 2026-07-16 與 08-18 各配 0.070 元，到十二月仍未申報組成。
  // 用 have 當分母，占比會加總到 100%，看起來完整，實際上少了 0.140 元，
  // 殖利率貢獻就從 8.70% 變成 7.31%。候選池 63 檔裡有 10 檔這樣，
  // 009801 配了 1.0 元但組成資料是 0，整張卡片會變空白。
  //
  // 把已知來源正規化成全部配息的 100% 更糟：那等於宣稱沒申報的那幾期
  // 組成跟已申報的一樣，而那正是不知道的事。
  var full = (fullAmt && fullAmt > 0) ? fullAmt : tot;
  var pct = {}, known = 0;
  keys.forEach(function (k) { pct[k] = full ? amt[k] / full * 100 : null; known += amt[k]; });
  return { amt: amt, pct: pct, tot: tot, have: have, full: full,
           miss: Math.max(0, full - have), missPct: full ? Math.max(0, full - have) / full * 100 : 0,
           cover: full ? have / full * 100 : null,
           n: n, nHave: nHave, nMiss: Math.max(0, n - nHave), odd: odd };
}

// 單期的四分類占比，給配息走勢圖下方的對照表用。
// 四類：股利所得／收益平準金／資本利得／其他（利息＋權利金＋其他所得）。
//
// 為什麼利息與權利金併進「其他」：
//   那張表的位置只放得下四列。實測 219 檔裡權利金占比超過 5% 的只有三檔
//   （00406A 100%、00404A 68%、00985D 16%），利息則是 103 檔的最大宗（債券型）。
//   利息獨立成列，會讓其餘 112 檔多一列永遠是 0 的欄位；併進「其他」則是
//   那 103 檔的「其他」顯示 100，游標移上去才展開是利息。選後者是因為
//   它不會讓多數檔案多出一列空白。c 與 cc 在資料裡仍然分開存，沒有合併。
//
// 回 null 的兩種情形都顯示「—」，不顯示 0：
//   一是那一期還沒申報占比，二是來源本來就沒有這檔的分配資料（六項全為 0，
//   實測 009801、00955、00980T、00992B 四檔）。顯示 0 會讓人以為「這一項真的是零」，
//   跟「不知道」是兩回事。
function dmAt(code, ex) {
  var list = _dmMap && _dmMap[String(code)];
  if (!list) return null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].ex !== ex || !list[i].pct) continue;
    var p = list[i].pct;
    var d = +p.d || 0, e = +p.e || 0, c = +p.c || 0;
    var vi = +p.i || 0, vcc = +p.cc || 0, vo = +p.o || 0;
    var o = vi + vcc + vo;
    if (d + e + c + o <= 0) return null;
    return { d: d, e: e, c: c, o: o, i: vi, cc: vcc, oo: vo };
  }
  return null;
}

// 本業占比（0–1）：真實配息率＝年化配息率 × 這個值
function dmCoreRatio(code, months) {
  var m = dmMix(code, months);
  return m ? Math.max(0, Math.min(1, m.core / 100)) : null;
}

// 趨勢：近半年平均 vs 前半年平均（pick 決定看哪一項）。
// 回傳 {now, prev, diff, dir}；dir: 1 上升、-1 下降、0 持平；資料不足回 null。
function dmTrend(code, pick) {
  var list = _dmMap && _dmMap[String(code)];
  if (!list || !list.length) return null;
  var a6 = _dmBackIso(6), a12 = _dmBackIso(12);
  var recent = [], older = [];
  list.forEach(function (x) {
    if (!x.pct) return;
    if (x.ex >= a6) recent.push(pick(x.pct));
    else if (x.ex >= a12) older.push(pick(x.pct));
  });
  if (!recent.length || !older.length) return null;
  var avg = function (a) { return a.reduce(function (s, v) { return s + v; }, 0) / a.length; };
  var now = avg(recent), prev = avg(older), diff = now - prev;
  return { now: now, prev: prev, diff: diff, nNow: recent.length, nPrev: older.length };
}

// 逐期原始序列（舊→新）。半年對半年算不出來時（新上市的檔前半年沒有期數）
// 用它取代空白：五個數字比一個箭頭清楚，而且沒有任何門檻。
function dmSeq(code, pick, months) {
  return dmRecs(code, months).map(function (r) {
    return { ex: r.ex, v: pick(r.pct) };
  }).reverse();
}

// 最新一期的占比（未經加權平滑）。加權平均對只有 3~5 期的新檔會抹掉性質變化：
// 00984D 各期平準金 11.8→40→35.3→50.6→57.6，加權後 45.9%，最新一期已是 57.6%。
function dmLatest(code) {
  var rs = dmRecs(code, DM_MONTHS);
  if (!rs.length) return null;
  var p = rs[0].pct;
  return {
    ex: rs[0].ex, amt: rs[0].amt,
    d: p.d || 0, i: p.i || 0, e: p.e || 0, c: p.c || 0, cc: p.cc || 0, o: p.o || 0,
    core: (p.d || 0) + (p.i || 0), cap: (p.c || 0) + (p.cc || 0)
  };
}
function dmPickE(p) { return p.e || 0; }                                  // 平準金
function dmPickCore(p) { return (p.d || 0) + (p.i || 0); }                // 本業
function dmPickCap(p) { return (p.c || 0) + (p.cc || 0); }                // 資本利得合計

// 趨勢顯示：箭頭看數值方向，文字看「對持有人好不好」（goodIsUp 決定）
// 有半年對半年可比就顯示差值（不做門檻判定），否則顯示逐期原始序列。
// code/pick 是序列 fallback 需要的；舊呼叫只傳 (t, goodIsUp) 時退回顯示「—」。
function dmTrendHtml(t, goodIsUp, code, pick) {
  if (t) {
    var d = t.diff, good = (d > 0) === !!goodIsUp;
    var cls = Math.abs(d) < 0.05 ? 'dm-dim' : (good ? 'down' : 'up');
    return '<span class="' + cls + '" title="近半年 ' + t.nNow + ' 期平均 ' + t.now.toFixed(1) +
      '%　前半年 ' + t.nPrev + ' 期平均 ' + t.prev.toFixed(1) + '%">' +
      (d > 0 ? '+' : '') + d.toFixed(1) + ' pp</span>' +
      '<span class="dm-dim"> ' + t.prev.toFixed(0) + '→' + t.now.toFixed(0) + '%</span>';
  }
  if (code && pick) {
    var s = dmSeq(code, pick, DM_MONTHS);
    if (s.length) {
      return '<span class="dm-seq" title="逐期原始值（舊→新）：&#10;' +
        s.map(function (x) { return x.ex + '　' + x.v.toFixed(1) + '%'; }).join('&#10;') +
        '&#10;&#10;期數不足半年對半年，不做平均，直接列出原始序列">' +
        s.map(function (x) { return x.v.toFixed(0); }).join('→') + '%</span>';
    }
  }
  return '<span class="dm-dim">—</span>';
}

// 資料日期提示：正常＝綠、超過 40 天或讀不到＝黃字提醒手動執行（比照 div-meta.js 的 _divMdjPill）
function dmPill() {
  if (!_dmLoaded) return '';
  var fix = '請在電腦上執行 shioaji-server\etf-divmix.cmd（增量更新約 2–3 分鐘，完成後重新整理本頁）；執行紀錄見 etf-divmix.log';
  if (!_dmDay) return '<span class="st-pill st-part" title="' + fix + '">讀不到配息組成資料（data/etf-div-mix.json），請執行 etf-divmix.cmd</span>';
  var age = Math.floor((Date.parse(_dmTodayIso()) - Date.parse(_dmDay)) / 86400000);
  var d = _dmDay.slice(5).replace('-', '/');
  if (age > DM_STALE_DAYS) return '<span class="st-pill st-part" title="' + fix + '">配息組成資料 ' + d + '（已 ' + age + ' 天未更新），請執行 etf-divmix.cmd</span>';
  return '<span class="st-pill st-ok" title="每月 1 號 08:20 自動更新（Windows 排程）；資料來源：公開資訊觀測站">配息組成資料 ' + d + '</span>';
}
