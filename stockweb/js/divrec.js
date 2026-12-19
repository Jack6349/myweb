// 股利總管 Web — 除息紀錄合併表
//
// 問題：同一檔 ETF 的除息紀錄，網頁裡有三個獨立來源，各頁讀不同的那一份，
// 同一檔在不同頁會看到不同的月份。2026-12-14 的 00996A：股利估算列 1,4,7,10，
// 評比表只寫「(季配)」還宣稱「近三年沒有實際除息紀錄」，持股評比的配息月份是「—」。
//
// 這一支把其中兩個全市場來源合併成一張表，各頁從同一張表推自己要的那一欄。
//
//   A 主管機關的收益分配公告（每日排程產生的配息組成檔，約三年）
//     只有它有配息來源占比；前緣領先，公告比結果表早出來。
//   B 官方除權息結果表（開頁時抓，近 12 個月）
//     只有它有除息前收盤，那是填息的基準；名單完整。
//
// 為什麼敢直接合併，不訂誰說了算：2026-12-14 實測近 12 個月，兩邊都有的
// 1066 筆除息，金額完全相同，一筆都沒有不一樣。缺的方向也是固定的：
// 只有 B 有的 82 筆（41 檔）是 A 的名單漏掉或還沒公告；只有 A 有的 60 筆
// 全部落在當月，那是公告領先，不是 B 漏掉。所以合併是加法，不是二選一。
//
// 金額真的對不上的那天不選邊，在那一筆標 clash，讓它浮出來。
// 現在訂一個優先順序等於憑空發明一個沒有資料支持的規則。
//
//   C 個股配息頁（股利估算逐檔抓的那條線，只有抓過的檔才有）
//     期間最長，到 2022 年，比另外兩份往前多一年多。「這一檔自己的除息間隔」
//     要靠它才量得準。它是按需求抓的，沒抓過的檔就沒有，所以當不了全市場的底，
//     但有的時候要算進來。
//
// C 的金額不讓它覆蓋前兩份：2026-12-14 實測已抓過的 23 檔、207 筆重疊的除息，
// 206 筆金額相同，唯一不同的是 00981A 的 2026-12-16，主管機關公告與投信公告
// 都是 0.16，只有 C 是 0.47。所以 C 排在最後，衝突只標記不改寫。
//
// 不含在這張表裡的：
//   已公告未除息（另一個檔案）。那是「還沒發生」，與「已經發生的紀錄」是兩回事，
//     要用的頁自己去取，不混進來。
//
// ── 各頁要的月份都從這張表推，不各寫各的 ──
// 月份有兩種意思，不是同一個數字的兩種排版：
//   drMonthsActual   已經發生的除息月，不推估。持股評比的「配息月份」用這個。
//   drMonthsDeclared 章程訂的配息月份，缺的依這一檔實測的間隔往後補。
//                    股利估算、配息變化、ETF 評比括號用這個。
// 配息頻率本身不在這裡：各頁的頻率來源不同（評比用 MoneyDJ，股利估算用官方規格
// 或手動設定），那是另一件事，這裡只負責「月份怎麼從紀錄推出來」。

var _drMemo = {}, _drKey = '';

function _drStamp() {
  var a = (typeof _esBase !== 'undefined' && _esBase) ? (_esBase.day || '?') : '-';
  var b = (typeof _dmDay !== 'undefined' && _dmDay) ? _dmDay : '-';
  // 個股配息頁是逐檔按需求抓的，抓到新的一檔就得讓快取失效，
  // 否則先看過的那一檔會一直用缺 C 的舊結果。
  var c = (typeof _divRecMap !== 'undefined' && _divRecMap) ? Object.keys(_divRecMap).length : 0;
  return a + '|' + b + '|' + c;
}

// 一檔的除息紀錄，由舊到新。每一筆：
//   ex   除息日
//   pay  發放日（只有公告有）
//   amt  每股金額
//   base 除息前收盤，填息的基準（只有結果表有）
//   pct  配息來源占比（只有公告有）
//   pending  只發了評價結果公告、帶占比的那則還沒出來
//   src  'mops' 只有公告有｜'twse' 只有結果表有｜'both' 兩邊都有
//   clash  兩邊金額不一樣時，結果表那一邊的值（正常情況不存在）
function drRecs(code) {
  code = String(code);
  var k = _drStamp();
  if (k !== _drKey) { _drMemo = {}; _drKey = k; }
  if (_drMemo[code]) return _drMemo[code];

  var by = {};
  var mops = (typeof _dmMap !== 'undefined' && _dmMap && _dmMap[code]) || [];
  mops.forEach(function (r) {
    if (!r || !r.ex) return;
    by[r.ex] = { ex: r.ex, pay: r.pay || null, amt: (r.amt != null ? r.amt : null),
                 base: null, pct: r.pct || null, pending: r.pending || 0, src: 'mops' };
  });
  var tw = (typeof _esBase !== 'undefined' && _esBase && _esBase.divs && _esBase.divs[code]) || [];
  tw.forEach(function (r) {
    if (!r || !r.ex) return;
    var e = by[r.ex];
    if (!e) {
      by[r.ex] = { ex: r.ex, pay: null, amt: (r.amt != null ? r.amt : null),
                   base: (r.base != null ? r.base : null), pct: null, pending: 0, src: 'twse' };
      return;
    }
    e.src = 'both';
    if (e.base == null && r.base != null) e.base = r.base;
    if (e.amt == null) e.amt = r.amt;
    else if (r.amt != null && Math.abs(e.amt - r.amt) > 1e-6) e.clash = r.amt;
  });

  var cm = (typeof _divRecMap !== 'undefined' && _divRecMap && _divRecMap[code]) || [];
  cm.forEach(function (r) {
    if (!r || !r.exDate) return;
    var e = by[r.exDate];
    if (!e) {
      by[r.exDate] = { ex: r.exDate, pay: r.payDate || null,
                       amt: (r.amount != null ? r.amount : null),
                       base: null, pct: null, pending: 0, src: 'cm' };
      return;
    }
    e.src = (e.src === 'cm') ? 'cm' : e.src + '+cm';
    if (e.pay == null && r.payDate) e.pay = r.payDate;
    if (e.amt == null) e.amt = r.amount;
    else if (r.amount != null && Math.abs(e.amt - r.amount) > 1e-6) e.clash = r.amount;
  });

  var out = Object.keys(by).sort().map(function (x) { return by[x]; });
  _drMemo[code] = out;
  return out;
}

// 今天（台灣）。股利估算那邊有同一支，但它載入得比這裡晚，所以要退得回來。
function _drToday() {
  if (typeof _divTwDate === 'function') return _divTwDate().iso;
  var d = new Date(Date.now() + (new Date().getTimezoneOffset() + 480) * 60000);
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}

// ── 欄一：實際除息月 ──
// 已經發生的，不推估。days 是往回看幾天（持股評比用 400 天：
// 要蓋滿一輪年配，又不能把去年同月重複算成兩個月份）。
// 回傳 months（由小到大的月份）、n（這段期間的除息次數）、
// monthly（月份數 ≥ 11，實質上是月配）。沒有紀錄回 null，
// 呼叫端要自己用 drReady() 分「沒配過息」和「還沒載完」。
function drMonthsActual(code, days) {
  var list = drRecs(code);
  if (!list.length) return null;
  var from = new Date(Date.now() - (days || 400) * 86400000).toISOString().slice(0, 10);
  // 已公告、除息日還沒到的那一筆照算。除息日是定下來的，不是推估，
  // 而且剔掉它會讓上市未滿一年的那幾檔少一個月份。
  var set = {}, n = 0;
  list.forEach(function (r) {
    if (!r.ex || r.ex < from) return;
    set[+r.ex.slice(5, 7)] = 1; n++;
  });
  var ms = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  if (!ms.length) return null;
  return { months: ms, n: n, monthly: ms.length >= 11 };
}

// ── 欄二：章程的配息月份（缺的依實測間隔往後補）──
// step 是幾個月配一次，由呼叫端給：各頁的頻率來源不同，那是另一件事。
//
// 章程訂的是「哪幾個月」，不是「每隔幾個月」，所以不能無條件照頻率往後推。
// 00922 的條文是「每年 3 月、10 月起第 45 個營業日前進行分配」，
// 三年七次除息的間隔是 5,7,5,7,5,7：半年配只代表一年兩次，不保證等距。
// 反過來，季配與月配幾乎只有一種等距排法，實測也站得住腳
// （00918 十四個間隔全是 3、00927 十三個全是 3、00981A 三個全是 3）。
// 所以判斷依據取這一檔自己量到的間隔，不看頻率的名稱：
//   量到的間隔全部等於頻率 → 往後推補齊，推出來的放進 derived。
//   量到的間隔有一個不等於頻率 → 不推，只列已發生的，partial 標成 true。
function drMonthsDeclared(code, step) {
  if (!step || step < 2) return null;
  var all = drRecs(code).filter(function (r) { return r.ex; });
  if (!all.length) return null;
  var cut = new Date(Date.parse(_drToday()) - 730 * 86400000).toISOString().slice(0, 10);
  var recs = all.filter(function (r) { return r.ex >= cut; });
  if (!recs.length) recs = all;                      // 近兩年沒有紀錄就用全部，不留空白
  var cnt = {};
  recs.forEach(function (r) { var mm = +r.ex.slice(5, 7); cnt[mm] = (cnt[mm] || 0) + 1; });
  var ms = Object.keys(cnt).map(Number);
  var want = Math.round(12 / step);
  if (ms.length > want) {
    ms.sort(function (a, b) { return cnt[b] - cnt[a] || a - b; });
    ms = ms.slice(0, want);
  }
  ms.sort(function (a, b) { return a - b; });

  var gaps = [];
  for (var i = 1; i < all.length; i++) {
    var a = all[i - 1].ex, b = all[i].ex;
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
                       measured: !!even, last: all[all.length - 1].ex, n: all.length } : null;
}

// 這張表現在有沒有東西。兩個來源都還沒到的時候，推出來的月份會是空的，
// 呼叫端要分得出「這一檔沒配過息」和「資料還沒載完」。
function drReady() {
  return !!((typeof _dmMap !== 'undefined' && _dmMap)
    || (typeof _esBase !== 'undefined' && _esBase && _esBase.divs));
}

// 金額對不上的紀錄。實測是 0 筆，留著是為了真的發生時找得到，
// 不另外做對帳頁：要查的時候在主控台叫這一支就看得到。
function drClashes() {
  var out = [];
  var codes = {};
  if (typeof _dmMap !== 'undefined' && _dmMap) Object.keys(_dmMap).forEach(function (c) { codes[c] = 1; });
  if (typeof _esBase !== 'undefined' && _esBase && _esBase.divs) Object.keys(_esBase.divs).forEach(function (c) { codes[c] = 1; });
  Object.keys(codes).forEach(function (c) {
    drRecs(c).forEach(function (r) {
      if (r.clash != null) out.push({ code: c, ex: r.ex, 公告: r.amt, 結果表: r.clash });
    });
  });
  return out;
}
