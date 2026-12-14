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
// 不含在這張表裡的：
//   已公告未除息（另一個檔案）。那是「還沒發生」，與「已經發生的紀錄」是兩回事，
//     要用的頁自己去取，不混進來。
//   股利估算走的那條線（逐檔去抓個股配息頁）。它覆蓋最完整也是現在唯一全對的，
//     但它是逐檔按需求抓的，沒抓過的檔就沒有，當不了全市場的底。

var _drMemo = {}, _drKey = '';

function _drStamp() {
  var a = (typeof _esBase !== 'undefined' && _esBase) ? (_esBase.day || '?') : '-';
  var b = (typeof _dmDay !== 'undefined' && _dmDay) ? _dmDay : '-';
  return a + '|' + b;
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

  var out = Object.keys(by).sort().map(function (x) { return by[x]; });
  _drMemo[code] = out;
  return out;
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
