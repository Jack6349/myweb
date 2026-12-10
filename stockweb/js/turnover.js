// 股利總管 Web — 主動式 ETF 的基金週轉率（中位數與最高月）
// 資料檔 data/etf-turnover.json 由 shioaji-server/fund-turnover.py 每月產生並上傳。
// 網頁只讀不抓：來源是投信投顧公會 ETF 專區，不給 CORS，瀏覽器端取不到。
//
// 檔案結構
//   ym:  ['202401', …]                              全域月份索引，舊→新
//   f:   { '00980A': { name, m:[當月週轉率或 null…], c:[累積…] } }   m/c 與 ym 等長
//
// 這個欄位是賣出週轉率，不是買入
//   公會只給一欄「當月週轉率」，沒標是買入還是賣出。買入的公式分子分母都不可能為負，
//   而實測出現大量負值，所以只能是賣出。賣出的分子扣掉了受益憑證淨買回與收益分配，
//   也就是扣掉「投資人贖回逼著賣」與「為了發配息而賣」，剩下的才是經理人自己要賣的。
//   扣成負數代表那個月的賣出金額還不夠支付贖回與配息，主動賣出實際上是零。
//
// null 有兩種，不可混為一談
//   1. 代號不在清單裡：這一檔是排程建表之後才上市的，下次更新才會納入。
//   2. 代號在清單裡但整列都是 null：那家投信沒有向公會申報這個欄位。
//      2026-12-10 實測缺的是整家投信（中國信託 5 檔、凱基 2 檔、復華 3 檔裡 2 檔），
//      不是個別基金，而且直接查那幾檔回傳的列有績效數字、只有週轉率欄位是破折號，
//      所以不是抓取漏掉。重抓永遠不會有，呈現成「未申報」，絕不填 0。

var _tvYm = null, _tvF = null, _tvDay = null, _tvLoaded = false;

(function () {
  fetch('data/etf-turnover.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      _tvLoaded = true;
      if (j && j.f) { _tvF = j.f; _tvYm = j.ym || []; _tvDay = j.saved || null; }
      // 資料到得比表格晚時補畫一次：主動式那一頁的報酬有當日快取，
      // 常常在這份資料回來之前就已經畫好了。
      if (_tvF && typeof renderWatchAct === 'function' &&
          document.querySelector('#wt-act-wrap .wt-act-t')) renderWatchAct();
    })
    .catch(function () { _tvLoaded = true; });
})();

function tvReady() { return !!_tvF; }
function tvDataMonth() {
  if (!_tvYm || !_tvYm.length) return '';
  var s = _tvYm[_tvYm.length - 1];
  return s.slice(0, 4) + '-' + s.slice(4, 6);
}
function tvMonths() { return _tvYm ? _tvYm.length : 0; }

// 回傳 null＝這一檔不在清單裡；n 為 0＝在清單裡但整列未申報
var _tvCache = {};
function tvStat(code) {
  if (!_tvF) return null;
  if (_tvCache[code] !== undefined) return _tvCache[code];
  var o = _tvF[code];
  if (!o) return (_tvCache[code] = null);
  var v = [], first = null, last = null;
  (o.m || []).forEach(function (x, i) {
    if (x == null) return;
    v.push(x);
    if (first == null) first = _tvYm[i];
    last = _tvYm[i];
  });
  if (!v.length) return (_tvCache[code] = { n: 0 });
  var s = v.slice().sort(function (a, b) { return a - b; });
  var h = s.length >> 1;
  // 偶數個取中間兩筆的平均，與一般中位數定義一致
  var med = s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  return (_tvCache[code] = { n: v.length, med: med, max: s[s.length - 1],
    min: s[0], first: first, last: last });
}
// 排序用的值：缺值一律回 null，_wtSortRows 會把 null 墊底
function tvSortVal(code, k) {
  var t = tvStat(code);
  if (!t || !t.n) return null;
  return k === 'tvMax' ? t.max : t.med;
}
function _tvYmTw(s) { return s ? s.slice(0, 4) + '-' + s.slice(4, 6) : ''; }
// which：'med' 中位數｜'max' 最高月
// 正負不套漲跌色：這不是漲跌，負值代表主動賣出為零，紅綠會讀成跌。
function tvCell(code, which) {
  if (!_tvF) {
    return '<span class="flat" title="週轉率資料尚未載入">—</span>';
  }
  var t = tvStat(code);
  if (!t) {
    return '<span class="na-gap" title="這一檔不在週轉率資料檔的清單裡，下次排程更新才會納入">✕</span>';
  }
  if (!t.n) {
    return '<span class="flat" title="這家投信沒有向公會申報這個欄位，不是 0，重抓也不會有">未申報</span>';
  }
  var v = which === 'max' ? t.max : t.med;
  var tip = t.n + ' 個有數字的月份（' + _tvYmTw(t.first) + ' 到 ' + _tvYmTw(t.last) + '）'
    + '，單月最低 ' + t.min.toFixed(1) + '、最高 ' + t.max.toFixed(1)
    + '。&#10;月份數少的不要跟月份數多的直接比：5 個月的中位數經得起的考驗比 34 個月的少很多。';
  return '<span title="' + tip + '">' + v.toFixed(1) + '</span>';
}
