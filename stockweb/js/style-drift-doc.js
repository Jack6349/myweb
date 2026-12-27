// 股利總管 Web — 策略檢視：每個指標的六欄說明
//
// 為什麼有這支檔案：指標只給統計輸出不算交付。每一個數字都要走完
// 「定義 → 比較基準 → 白話意義 → 機制 → 行動含義 → 這個指標不能告訴你什麼」
// 這條鏈，六欄缺一不可。寫不出六欄，代表那個指標還沒想清楚，不該放上畫面。
//
// 文字裡的數字一律由當下資料帶入，不寫死：寫死的數字過兩天就變成錯的。
// 第六欄特別重要——「在外單位數第 25 百分位」單獨看會讓人以為基金在走下坡，
// 要配上「成立以來 +115%」才知道真正的故事是從高峰回落。

// 同一來源的市值型對照（富邦台 50）。用它當「有沒有變成市值型」的尺：
// 同一張揭露表、同一種算法，才比得過去。
//
// 它是一次抓下來的快照，沒有接排程，所以日期要寫出來。
// 原本文案寫「同一天 006208 的台積電佔 56.70%」，但這一頁的數字天天更新、
// 這個對照停在 2026-10-01，「同一天」過了一天就是假的。
// 市值型的成分變動慢，隔幾個月當刻度還堪用，但那是「堪用」不是「同一天」，
// 畫面上要讓人看得出它是哪一天的數字。
var SD_REF_0 = { code: '006208', name: '富邦台50', d: '2026-10-01',
                 n: 50, bench: 56.70, top5: 71.91 };

// 方向一律依正負決定，不寫死一個方向再套絕對值。
// 寫死的話，數字一轉正號整句就印反，而且不會報錯：
// 「領先 2.76 個百分點」會變成「落後 2.76 個百分點」，看起來完全正常。
function _sdGap(v, up, dn, same) {
  if (v == null) return null;
  if (v > 0) return up + ' ' + v.toFixed(2) + ' 個百分點';
  if (v < 0) return dn + ' ' + Math.abs(v).toFixed(2) + ' 個百分點';
  return same || '跟大盤同步';
}

function _sdStat(f, k) {
  var ser = f[k] || [], vals = [], firstI = -1, lastI = -1;
  ser.forEach(function (v, i) {
    if (v == null) return;
    if (firstI < 0) firstI = i;
    lastI = i; vals.push(v);
  });
  if (!vals.length) return null;
  var sorted = vals.slice().sort(function (a, b) { return a - b; });
  return {
    now: ser[lastI], first: vals[0], d: ser[lastI] - vals[0],
    firstDate: f.dates[firstI], lastDate: f.dates[lastI],
    n: vals.length, total: ser.length,
    rank: _sdRank(vals, ser[lastI]),
    p25: _sdPct(sorted, 0.25), p50: _sdPct(sorted, 0.5), p75: _sdPct(sorted, 0.75),
    min: sorted[0], max: sorted[sorted.length - 1]
  };
}

// 前五大是不是集中在同一個族群：名單看得出來，數字看不出來
function _sdTop5Names(f) {
  return (f.top || []).slice(0, 5).map(function (x) { return x.n; }).join('、');
}

// ── 以下幾個 helper 的存在理由 ──
// 2026-12-28 掃出來的問題：六欄的「數字」都由資料帶入，但「結論」寫死了。
// 「目前是前者」「這不是波動是單向走高」「全在電子供應鏈」「賣壓已收斂」
// 這類句子在寫的當下是對的，資料一變就跟著正確的數字一起印出錯誤的判斷，
// 而且不會報錯。方向、族群、單調性都算得出來，算得出來的就不准寫死。

// 電子族群＝證交所產業分類 24 到 31（半導體、電腦及週邊、光電、通信網路、
// 電子零組件、電子通路、資訊服務、其他電子）。這個界線取自分類編碼本身，
// 不是自己圈出來的範圍。資料來自 data/sector-hist.json，與換股評估同一份。
function _sdIsEl(id) { var k = parseInt(id, 10); return k >= 24 && k <= 31; }

// 前五大的類股分佈。類股資料沒載到就回 {ok:false}，由呼叫端改寫文字，
// 絕對不預設「是電子」：那正是這次要拿掉的東西。
function _sdTop5Sec(f) {
  var D = (typeof _swevData !== 'undefined') ? _swevData : null;
  var top = (f.top || []).slice(0, 5);
  if (!D || !D.cat || !D.sectors || !top.length) return { ok: false };
  var grp = {}, el = 0, known = 0, unknown = [];
  top.forEach(function (x) {
    var id = D.cat[String(x.c)];
    if (id == null) { unknown.push(x.n); return; }
    var S = D.sectors[String(id)] || D.sectors[id];
    var nm = (S && (S.name || S)) || ('分類 ' + id);
    grp[nm] = (grp[nm] || 0) + 1;
    known++;
    if (_sdIsEl(id)) el++;
  });
  var parts = Object.keys(grp).sort(function (x, y) { return grp[y] - grp[x]; })
    .map(function (k) { return k + ' ' + grp[k] + ' 檔'; });
  return { ok: true, n: top.length, known: known, el: el, unknown: unknown,
    groups: parts.join('、'), allEl: known > 0 && el === known,
    nSec: Object.keys(grp).length };
}

// 一句話描述前五大的族群集中程度，正反兩種情況都講得出來
function _sdSecLine(f) {
  var g = _sdTop5Sec(f);
  if (!g.ok) return '類股資料未載入，這五檔分佈在哪些產業這裡判斷不了';
  var base = '分佈在 ' + g.nSec + ' 個類股（' + g.groups + '）';
  if (g.unknown.length) base += '，另有 ' + g.unknown.join('、') + ' 查不到分類';
  if (g.allEl) return base + '，' + g.known + ' 檔全部落在電子族群';
  if (g.el === 0) return base + '，沒有一檔在電子族群';
  return base + '，其中 ' + g.el + ' 檔在電子族群、' + (g.known - g.el) + ' 檔不在';
}

// 序列是不是單向走，而不是來回波動。回最大反向回落，讓「單向」這個詞有依據。
function _sdMono(f, key) {
  var a = (f[key] || []).filter(function (v) { return v != null; });
  if (a.length < 3) return null;
  var up = 0, dn = 0, peak = a[0], back = 0, trough = a[0], fwd = 0;
  for (var i = 1; i < a.length; i++) {
    if (a[i] > a[i - 1]) up++; else if (a[i] < a[i - 1]) dn++;
    if (a[i] > peak) peak = a[i];
    if (peak - a[i] > back) back = peak - a[i];
    if (a[i] < trough) trough = a[i];
    if (a[i] - trough > fwd) fwd = a[i] - trough;
  }
  return { up: up, dn: dn, n: a.length - 1, back: back, fwd: fwd };
}

// 集中度用兩種算法各算一次「變化量」：除以股票合計的（排掉贖回效應）與不除的。
// 兩者的變化量接近，代表這段集中不是贖回造成的帳面現象。
function _sdTop5Both(f) {
  var t = f.top5 || [], k = f.stock || [];
  var fi = -1, li = -1;
  for (var i = 0; i < t.length; i++) {
    if (t[i] == null || k[i] == null) continue;
    if (fi < 0) fi = i;
    li = i;
  }
  if (fi < 0 || li === fi) return null;
  var dDiv = t[li] - t[fi];
  var dRaw = (t[li] * k[li] / 100) - (t[fi] * k[fi] / 100);
  return { div: dDiv, raw: dRaw, gap: Math.abs(dDiv - dRaw) };
}

// 兩個變化量誰比較大，用來回答「這次的漂移發生在哪一項」
function _sdBigger(f, k1, k2) {
  var a = _sdStat(f, k1), b = _sdStat(f, k2);
  if (!a || !b) return null;
  var da = Math.abs(a.now - a.first), db = Math.abs(b.now - b.first);
  return { a: da, b: db, which: da > db ? k1 : (db > da ? k2 : null) };
}

var SD_DOC = {
  n: function (f, s) { return {
    def: '當日揭露的持股家數，直接數富邦每日持股明細有幾列。',
    base: '跟這檔自己成立以來的 ' + s.total + ' 個交易日比。不跟別檔比：檔數多寡由策略決定，' +
          SD_REF_0.d + ' 的 ' + SD_REF_0.code + ' ' + SD_REF_0.name + ' 也是 ' + SD_REF_0.n + ' 檔，但那是追指數的結果，兩者不同義。',
    plain: '現在 ' + s.now + ' 檔，成立時 ' + s.first + ' 檔（第 ' + s.rank.toFixed(0) +
           ' 百分位，成立以來區間 ' + s.min + '–' + s.max + ' 檔）。',
    mech: '檔數下降有兩種來源：出清一檔（名字從清單消失），或賣掉後沒有補新倉。' +
          '實測不是單向砍倉——9/30 出清邁科，10/01 新增南亞與景碩、同時又出清一檔，' +
          '是有進有出的淨減少。',
    act: (function () {
      // 原本這裡寫死「目前是前者」。兩種情況哪一種成立，從兩條序列就算得出來，
      // 算得出來就不准用字面值選一個。檔數轉為增加時，兩種情況都不成立。
      var t5 = _sdStat(f, 'top5');
      var dn = s.now - s.first, d5 = t5 ? t5.now - t5.first : null;
      var tail = '';
      if (d5 == null) tail = '目前前五大算不出變化，判斷不了是哪一種。';
      else if (dn < 0 && d5 > 0.5) tail = '目前是前者：檔數 ' + s.first + '→' + s.now +
        ' 檔，前五大同時從 ' + t5.first.toFixed(2) + '% 升到 ' + t5.now.toFixed(2) + '%。';
      else if (dn < 0 && Math.abs(d5) <= 0.5) tail = '目前是後者：檔數 ' + s.first + '→' + s.now +
        ' 檔，但前五大只從 ' + t5.first.toFixed(2) + '% 到 ' + t5.now.toFixed(2) + '%，幾乎沒動。';
      else if (dn < 0) tail = '目前兩種都不是：檔數減少，前五大卻從 ' + t5.first.toFixed(2) +
        '% 降到 ' + t5.now.toFixed(2) + '%，是整體攤平不是集中。';
      else tail = '目前檔數是 ' + s.first + '→' + s.now + ' 檔，沒有減少，這兩種情況都不適用。';
      return '這個數字單獨不構成任何訊號，要跟前五大一起看：' +
        '檔數減少＋前五大上升＝資金集中到少數名字；檔數減少＋前五大持平＝只是尾巴部位的清理。' + tail;
    })(),
    lim: (function () {
      // 原本寫「最新揭露裡最小的兩檔分別只有 0.0045% 與 0.001%」。
      // 那兩個數字是字面值，但句子宣稱自己在講最新。持股明細只傳前十大，
      // 個別最小檔的權重這裡拿不到，所以改用拿得到的尾部 5 檔合計來講，
      // 並說明為什麼只能講到這個粒度，不再假裝知道最小那兩檔是多少。
      var t = _sdStat(f, 'tail5');
      return '它不含權重。砍掉一檔 0.001% 的部位和砍掉一檔 5% 的部位，在這個數字上都是 −1。' +
        (t ? '目前權重最小的 5 檔加起來是 ' + t.now.toFixed(3) +
             '%，平均一檔 ' + (t.now / 5).toFixed(4) + '%，這種部位進出對你的損益沒有影響。' +
             '個別最小那一檔是多少這裡看不到：持股明細只給前十大。'
           : '尾部權重目前算不出來，所以這個數字值不值得在意，這一頁判斷不了。');
    })()
  }; },

  top5: function (f, s) { return {
    def: '權重最大的五檔相加，再除以股票合計權重。<code>Σ前五大權重 ÷ 股票合計 × 100</code>',
    base: '跟自己成立以來的 ' + s.total + ' 個交易日比。另有一個方向性的對照：' +
          SD_REF_0.d + ' 的 ' + SD_REF_0.code + ' ' + SD_REF_0.name + ' 前五大是 ' + SD_REF_0.top5.toFixed(2) + '%（一次抓的快照，不是每日更新），' +
          '市值型天生就極度集中，所以那不是門檻，只是告訴你刻度在哪裡。',
    plain: '你每投 100 元在它的股票部位，現在有 ' + s.now.toFixed(1) + ' 元壓在五檔上，' +
           '成立時是 ' + s.first.toFixed(1) + ' 元。',
    mech: '為什麼要除以股票合計：主動式 ETF 走現金申購買回，贖回從現金付錢、持股不動，' +
          '淨資產縮小會讓每一檔的權重一起上升。不除掉的話，單純的贖回會被讀成「變集中」。' +
          '除掉之後剩下的是價格效應加上主動加碼。' +
          (function () {
            // 原本寫死「這次兩種算法差 0.06 個百分點，所以是真的有人在加碼」。
            // 兩個算法的變化量都算得出來，結論跟著差距走，不是跟著文案走。
            var B = _sdTop5Both(f);
            if (!B) return '兩種算法的變化量目前算不出來（缺股票合計），這一段判斷不了。';
            var dv = (B.div >= 0 ? '+' : '') + B.div.toFixed(2);
            var dr = (B.raw >= 0 ? '+' : '') + B.raw.toFixed(2);
            // 差距的來源講得出來才寫：兩個算法只差一個分母，就是股票合計。
            // 不要含糊地說「贖回效應」——那是推測的機制，這裡只拿得出分母的變化。
            var k = _sdStat(f, 'stock');
            var head = '成立以來，除以股票合計算是 ' + dv + ' 個百分點、不除是 ' + dr +
              ' 個百分點，兩者差 ' + B.gap.toFixed(2) + ' 個百分點。';
            if (B.gap <= 0.3) return head + '差距小，代表這段變化不是分母縮放造成的帳面現象，是持股本身在集中。';
            var why = k ? '差距來自分母：股票合計從 ' + k.first.toFixed(2) + '% 變成 ' +
              k.now.toFixed(2) + '%，' + (k.now < k.first ? '現金部位變厚' : '現金部位變薄') + '。' : '';
            return head + why + '兩個算法差這麼多的時候，這段集中有多少是主動加碼、' +
              '多少只是分母變了，這一頁分不乾淨，要看股數才分得開（原始資料有存，目前沒做成指標）。';
          })(),
    act: (function () {
      // 改了兩件事。
      // 一、原本結尾是「要不要因此調整是你的決定」，那是專案規則明文禁止的
      //    責任聲明句：選項本身已經說明決策權的位置，不必再宣告一次。
      // 二、「這不是波動，是單向走高」是寫死的。單調性算得出來：
      //    數一數往下走的天數與最大反向回落，有依據再說它是不是單向。
      var m = _sdMono(f, 'top5');
      var d = s.now - s.first;
      var head = '這是整頁唯一直接對應你持有理由的數字。你買它是為了分散族群，' +
        '而它從 ' + s.first.toFixed(1) + '% 走到 ' + s.now.toFixed(1) +
        '%（第 ' + s.rank.toFixed(0) + ' 百分位）。';
      if (!m) return head;
      var shape = m.n + ' 個間隔裡往上 ' + m.up + ' 天、往下 ' + m.dn +
        ' 天，過程中最大的反向回落 ' + m.back.toFixed(2) + ' 個百分點。';
      var verdict;
      if (d > 0 && m.back <= Math.abs(d) * 0.4)
        verdict = '回落幅度遠小於淨變化，這是單向走高，不是來回波動。';
      else if (d > 0)
        verdict = '回落幅度跟淨變化同一個量級，走勢是上行但中間來回過，不能說單向。';
      else if (d < 0)
        verdict = '淨變化是往下的，集中度比成立時低，分散程度沒有變差。';
      else verdict = '淨變化接近零，這段期間集中度沒有方向。';
      return head + shape + verdict;
    })(),
    lim: (function () {
      // 原本寫死「全部在電子供應鏈」。名單是帶入的、族群判斷不是，
      // 名單一換成非電子股，這句話會跟著正確的名單印出錯誤的結論。
      // 產業分類查得到（data/sector-hist.json），查得到就照查的講。
      var g = _sdTop5Sec(f);
      var head = '它分不出「集中在相關性高的同一族群」和「集中在五個不相關的產業」。' +
        '目前前五大是' + _sdTop5Names(f) + '，' + _sdSecLine(f) + '。';
      if (!g.ok) return head + '族群判斷不出來，就無法說這 ' + s.now.toFixed(1) +
        '% 的實際分散程度是高是低。要看名單才知道。';
      if (g.allEl) return head + '同族群一起漲跌，實際的分散程度比 ' + s.now.toFixed(1) +
        '% 這個數字看起來更低。';
      if (g.el === 0) return head + '跨出電子族群之後，這 ' + s.now.toFixed(1) +
        '% 的集中對應到的是不同的景氣循環，不能直接當成單一族群的曝險。';
      return head + '一部分同族群、一部分不同，這 ' + s.now.toFixed(1) +
        '% 的實際分散程度落在兩者之間，光看數字判斷不了，要看名單。';
    })()
  }; },

  max1: function (f, s) { return {
    def: '權重最大的那一檔除以股票合計。<code>最大單一權重 ÷ 股票合計 × 100</code>',
    base: '跟自己成立以來的 ' + s.total + ' 個交易日比（區間 ' + s.min.toFixed(2) + '%–' + s.max.toFixed(2) + '%）。',
    plain: '最大一檔是' + ((f.top && f.top[0] && f.top[0].n) || '—') + '，佔股票部位 ' + s.now.toFixed(2) + '%，' +
           '成立時最大的那一檔只有 ' + s.first.toFixed(2) + '%。',
    mech: '權重變重只有兩種來源：那一檔漲得比別人多，或經理人加碼。' +
          '這一頁分不開兩者，要分開得看股數有沒有增加（原始持股資料有存，目前沒做成指標）。',
    act: '把它換算成你自己的曝險：你在 ' + _sdFund + ' 的部位 × ' + s.now.toFixed(2) + '% 就是你透過它間接持有' +
         ((f.top && f.top[0] && f.top[0].n) || '最大那一檔') + '的金額。' +
         '但別拿這個權重去推跌幅——實測的連動比權重大得多，見下面的侷限。',
    lim: '權重不是風險。' + (f.sens
         ? '實測 ' + f.sens.name + '每跌 1%，淨值跟著跌 ' + f.sens.beta.toFixed(2) +
           '%，照權重推只會算出 ' + (f.sens.w / 100).toFixed(2) + '，差約 ' +
           (f.sens.beta / (f.sens.w / 100)).toFixed(0) + ' 倍——因為持股彼此相關，它跌的時候同族群一起跌。'
         : '持股彼此相關時，權重會低估實際連動。') +
         ' 另外它也不知道公開說明書的單一個股上限是多少，看不出離制度上限還有多遠。'
  }; },

  bench: function (f, s) { return {
    def: '台積電（2330）權重除以股票合計。沒持有就是 0。',
    base: '兩個基準。一是自己的歷史（區間 ' + s.min.toFixed(2) + '%–' + s.max.toFixed(2) + '%）；' +
          '二是市值型的刻度：' + SD_REF_0.d + ' 的 ' + SD_REF_0.code + ' ' + SD_REF_0.name + ' 台積電佔 ' +
          SD_REF_0.bench.toFixed(2) + '%。',
    plain: (function () {
      // 「非常遠」是寫死的形容詞。距離算得出來，就用倍數講，讓它自己說有多遠。
      // 方向也不能寫死：s.d 轉正號時「往下走了」會印反。
      var gap = SD_REF_0.bench - s.now;
      var far = s.now > 0 ? (SD_REF_0.bench / s.now).toFixed(1) + ' 倍' : null;
      return '現在 ' + s.now.toFixed(2) + '%，市值型的刻度是 ' + SD_REF_0.bench.toFixed(0) +
        '%（' + SD_REF_0.d + '），差 ' + Math.abs(gap).toFixed(2) + ' 個百分點' +
        (far ? '、約 ' + far : '') + '。成立以來' +
        (s.d > 0 ? '往上走了 ' + s.d.toFixed(2) + ' 個百分點'
         : s.d < 0 ? '往下走了 ' + Math.abs(s.d).toFixed(2) + ' 個百分點' : '沒有變化') + '。';
    })(),
    mech: '主動式 ETF 最常見的漂移方式是往大型權值股靠攏——跟著指數走最不容易落後太多。' +
          '真的發生時，台股的 ETF 一定會先反映在台積電權重上，因為它是台股最大的單一標的。',
    act: (function () {
      // 原本寫死「目前這一項是沒事」。這一頁本來就有燈號，燈號是算出來的，
      // 文字直接跟著燈走，不另外宣告一次狀態——否則燈紅了文字還在說沒事。
      var L = sdLight(f, 'bench');
      var st = !L ? '目前算不出燈號'
        : (L.lv === 0 ? '目前落在歷史常態（第 ' + s.rank.toFixed(0) + ' 百分位），這一項沒有在動'
           : L.lv === 1 ? '目前已經偏離常態（第 ' + s.rank.toFixed(0) + ' 百分位），要開始看它'
           : '目前走到成立以來最靠攏市值型的一天，這一項不再是「沒事」');
      return st + '。它的價值不在現在的數字，而在它開始上升的那一天：' +
        '那代表你用兩檔 ETF 分散族群的配置開始重疊，該考慮擇一。';
    })(),
    lim: (function () {
      // 原本寫死「這次的漂移發生在集中度上、台積電幾乎沒動」。兩個斷言都是
      // 當時的狀況，而且兩條線的變化量都算得出來，比一比就知道哪一項在動。
      var B = _sdBigger(f, 'top5', 'bench');
      var head = '不靠攏台積電不等於風格沒變。';
      if (!B) return head + '目前比不出哪一項動得比較多，兩條線要分開看。';
      var nm = { top5: '集中度', bench: '台積電權重' };
      if (B.which === 'bench')
        return head + '不過這次 ' + _sdFund + ' 動得最多的就是台積電權重（' +
          B.b.toFixed(2) + ' 個百分點，集中度只動了 ' + B.a.toFixed(2) + '），這一項本身就是重點。';
      if (!B.which)
        return head + '這次集中度與台積電權重動的幅度一樣（各 ' + B.a.toFixed(2) +
          ' 個百分點），兩項要一起看。';
      return head + '這次 ' + _sdFund + ' 的漂移發生在' + nm[B.which] + '上（' +
        B.a.toFixed(2) + ' 個百分點），台積電這條線只動了 ' + B.b.toFixed(2) +
        ' 個百分點，只看這一項會以為一切正常。';
    })()
  }; },

  stock: function (f, s) { return {
    def: '股票合計佔總資產的比重，其餘為現金與其他。富邦揭露表的「股票合計」那一列。',
    base: '跟自己成立以來的 ' + s.total + ' 個交易日比（區間 ' + s.min.toFixed(2) + '%–' + s.max.toFixed(2) + '%）。',
    plain: '股票 ' + s.now.toFixed(2) + '%，換句話說手上現金約佔 ' + (100 - s.now).toFixed(2) + '%。',
    mech: '現金是贖回的緩衝。贖回要用現金付，現金夠就不必動到股票；' +
          '現金越低，下一筆大額贖回越可能逼著賣股。',
    act: '這是「會不會被迫賣股」的預警，要跟在外單位數一起看。' +
         '實例：9/23 現金只剩 3.1%（約 8.63 億），9/24 來了 13.72 億的贖回，' +
         '當天就賣掉創意 91 張與聯發科 136 張共 14.95 億。那天個股是漲的，不是看壞，是要湊錢。' +
         (function () {
           // 原本寫死「比當時寬」。現金跌破當時那個 3.1% 的話，這句會印反。
           var cash = 100 - s.now, was = 3.1;
           return '現在 ' + cash.toFixed(1) + '%，' +
             (cash > was + 0.2 ? '比當時那 ' + was + '% 寬 ' + (cash - was).toFixed(1) + ' 個百分點'
              : cash < was - 0.2 ? '比當時那 ' + was + '% 還要緊 ' + (was - cash).toFixed(1) +
                  ' 個百分點，同樣規模的贖回會比 9/24 那次更難應付'
              : '跟當時那 ' + was + '% 差不多') + '。';
         })(),
    lim: '它不預測贖回會不會來。現金低只是讓衝擊更大，不是讓衝擊更可能發生。'
  }; },

  units: function (f, s) { return {
    def: '基金發行在外的受益權單位總數，富邦揭露頁直接給，不是推算的。',
    base: '兩個維度要一起看，少一個就會誤判。一是跟自己的歷史分布比（第 ' + s.rank.toFixed(0) + ' 百分位）；' +
          '二是跟成立那天的絕對水位比（' + (s.first / 1e8).toFixed(2) + ' 億 → ' + (s.now / 1e8).toFixed(2) + ' 億）。',
    plain: (function () {
      // 「從高峰回落，不是每況愈下」只在「比成立時多」為正的時候成立。
      // 單位數一旦跌破成立水位，這句話就從結論變成錯誤，所以依正負分開寫。
      var g = (s.now / s.first - 1) * 100;
      var head = '現在 ' + (s.now / 1e8).toFixed(2) + ' 億單位。';
      var cmp = (g >= 0 ? '比成立時多 ' + g.toFixed(0) + '%' : '比成立時少 ' + Math.abs(g).toFixed(0) + '%') +
        '，比成立以來 ' + (100 - s.rank).toFixed(0) + '% 的日子都低。';
      var read = g >= 0
        ? '兩句合起來是「從高峰回落」，不是「每況愈下」：規模沒有退回起點，是從高點退潮中。'
        : '兩句合起來是「已經跌破起點」：這不只是從高點退潮，連成立那天的水位都守不住了。';
      return head + cmp + read;
    })(),
    mech: '為什麼看單位數而不看規模：<code>規模 = 在外單位數 × 淨值</code>。' +
          '規模下滑可能是淨值跌（市場的事，你的持有單位沒變），也可能是單位數減少（資金真的走了）。' +
          '單位數把市場漲跌排掉，只留資金流向。<br>' +
          '單位數為什麼會減少：<code>投資人賣超 → 市價低於淨值（折價） → ' +
          '參與券商買便宜憑證向基金贖回、領回淨值 → 單位數註銷</code>。起點是投資人離場，' +
          '不是經理人的判斷。',
    act: '跟股票水位搭配著看：單位數大幅減少＋現金水位低＝預期會出現被迫賣壓，' +
         '那段期間的持股變動不能當成經理人的看法來解讀。',
    lim: (function () {
      // 原本寫死「最近四個交易日單位數幾乎不動」。那是寫的當下的狀況，
      // 句子卻宣稱自己在講最近。近四日的淨變化算得出來，照算的講。
      var fl = _sdFlow(f, 4, 0);
      var head = '百分位分不出「正在往下探底」和「已經止跌打底」，這是百分位這個統計量天生的侷限。';
      if (fl == null) return head + '最近四個交易日的淨變化目前算不出來。';
      var mag = Math.abs(fl);
      var say = mag < 0.1 ? '近四個交易日淨變化只有 ' + fl.toFixed(2) + ' 億，幾乎不動，看起來像止穩'
        : (fl < 0 ? '近四個交易日淨減少 ' + mag.toFixed(2) + ' 億，還在退'
                  : '近四個交易日淨增加 ' + mag.toFixed(2) + ' 億，資金回來了');
      return head + say + '，但四天太短，判斷不了。';
    })()
  }; },

  tail5: function (f, s) { return {
    def: '權重最小的五檔相加，再除以股票合計。<code>Σ最小五檔權重 ÷ 股票合計 × 100</code>',
    base: '跟自己成立以來的 ' + s.total + ' 個交易日比（區間 ' + s.min.toFixed(3) + '%–' + s.max.toFixed(3) + '%）。',
    plain: '現在 ' + s.now.toFixed(3) + '%，成立時 ' + s.first.toFixed(3) + '%。' +
           // 「不到千分之一」只在低於 0.1% 時成立，所以照實際值分開寫
           (s.now < 0.1 ? '基金最小的五檔加起來不到你股票部位的千分之一。'
            : s.now < 1 ? '基金最小的五檔加起來佔你股票部位約 ' + (s.now / 100 * 1000).toFixed(1) +
                '（千分比），還是很小但已經不是千分之一的量級。'
            : '基金最小的五檔加起來已經超過你股票部位的 1%，尾部不再是可以忽略的部位。'),
    mech: '主動式 ETF 的尾部常常是試水溫的小部位或還沒建完的倉。' +
          '尾部越薄，代表持股清單上那些名字裡有越多是沒有實質金額的。',
    act: '它存在的唯一用途是替「持股檔數」做分母：檔數少 4 檔聽起來很多，' +
         '但如果少掉的是這種尾部部位，對你的損益沒有影響。先看這個再看檔數。',
    lim: '它不告訴你少掉的那幾檔到底是不是尾部。要嚴格回答這件事，' +
         '得逐日比對消失名單當時的權重，目前沒做。它只給一個量級上的參考。'
  }; },

  prem: function (f, s) { return {
    def: '<code>(市價 − 淨值) ÷ 淨值 × 100</code>。來源 MoneyDJ ETF 折溢價頁，不自己算。',
    base: '跟自己有資料的 ' + s.n + ' 個交易日比。樣本只有 ' + s.n + ' 天（來源固定只回最近 30 個交易日），' +
          '這個分位數參考價值有限。',
    plain: '現在 ' + s.now.toFixed(2) + '%。負值代表市價低於淨值，也就是折價。',
    mech: '折價就是參與券商贖回套利的誘因：市價 9.39、淨值 9.46 時，' +
          '券商在市場上用 9.39 收憑證、向基金贖回領 9.46，每單位賺 0.07，單位數同時減少。' +
          '實測對得很整齊：9/17 溢價 +0.12% 那天單位數完全沒動，' +
          '9/21 到 9/24 連四天折價 0.43%–0.74%，單位數連四天減少。',
    act: '它是在外單位數的領先指標。看到折價擴大，可以預期接下來單位數會減少；' +
         '再配上股票水位判斷會不會演變成被迫賣股。',
    lim: '只有 ' + s.n + ' / ' + s.total + ' 天有資料，算不出可靠的分布，不要太認真看它的百分位。' +
         '另外它是收盤價對淨值，盤中的折溢價會更大，這個數字看不到。'
  }; }
};

function sdDocHtml(f, key) {
  var s = _sdStat(f, key), doc = SD_DOC[key];
  if (!s || !doc) return '';
  var d = doc(f, s);
  var m = SD_METRICS.filter(function (x) { return x.k === key; })[0] || {};
  // 標題與全站一致用「說明」，預設收起：單一指標的六欄很長，展開著會把走勢圖擠出畫面。
  // 不寫「這個數字怎麼讀」這種對話句型。
  return '<details class="sd-doc"><summary>說明　<span class="sd-dsum">' + (m.t || key) +
    '</span></summary><dl>' +
    '<dt>定義</dt><dd>' + d.def + '</dd>' +
    '<dt>比較基準</dt><dd>' + d.base + '</dd>' +
    '<dt>白話意義</dt><dd>' + d.plain + '</dd>' +
    '<dt>機制</dt><dd>' + d.mech + '</dd>' +
    '<dt>行動含義</dt><dd>' + d.act + '</dd>' +
    '<dt>這個指標不能告訴你什麼</dt><dd>' + d.lim + '</dd>' +
    '</dl></details>';
}

// ── 決策視圖：每個指標一句結論、一句為什麼在意 ────────────────────────
// 這裡不講機制、不講方法論、不講驗證過程。那些只在分析視圖的六欄裡出現一次。
//
// 燈號的方向：這一頁關心的是「分散的理由還在不在」與「會不會被迫賣股」，
// 所以每個指標各有一個不利的方向（dir：+1＝越高越不利，−1＝越低越不利）。
// 門檻用四分位，不自訂數字：落在不利那一端的四分之一亮黃燈，走到成立以來
// 的極值亮紅燈。四分位是和走勢圖上 P25／P50／P75 同一套，不是另外發明的刻度。
// 檔數不給燈號。它的六欄自己就寫了「單獨不構成任何訊號」，一邊這樣寫一邊給它亮黃燈
// 互相矛盾。更實際的理由：2026-10-01 權重最小的 5 檔加起來只有 0.027%，
// 檔數 50→46 對損益毫無影響，但百分位會算出第 1 百分位，看起來很嚴重。
// 統計上極端、實務上無關的指標不該佔一個燈，它改列在參考項。
var SD_DIR = { top5: +1, max1: +1, bench: +1, stock: +1, units: -1, prem: -1 };

function sdLight(f, key) {
  var s = _sdStat(f, key), dir = SD_DIR[key];
  if (!s || !dir) return null;
  var bad = dir > 0 ? s.max : s.min;                  // 成立以來最不利的那一天
  var q = dir > 0 ? s.p75 : s.p25;                    // 不利端的四分位
  var lv = 0;
  if ((dir > 0 && s.now >= bad) || (dir < 0 && s.now <= bad)) lv = 2;
  else if ((dir > 0 && s.now >= q) || (dir < 0 && s.now <= q)) lv = 1;
  return { lv: lv, s: s };
}

// 位置的描述一律由資料算出來，不在文案裡寫死「最高」「最低」這種最高級：
// 2026-10-02 的教訓——我寫「檔數降到成立以來最少」，實際 min 是 45、現在 46；
// 寫「單一個股走到成立以來最高」，實際 max 是 10.39、現在 9.53。
// 近一個月的走向：只講兩個數字，不下「仍在上升」這種形容詞
function _sdM(k) { return SD_METRICS.filter(function (x) { return x.k === k; })[0]; }

// 近 n 個交易日的單位數淨變化（億）。用來把「折價代表什麼」講成結論而不是選擇題：
// 折價同時可能是「買得便宜」和「資金在退」，光看折價分不出來，配上單位數就分得出來。
function _sdFlow(f, n, back) {
  var u = f.units || [], end = u.length - (back || 0), st = Math.max(1, end - n), sum = 0, got = 0;
  for (var i = st; i < end; i++) {
    if (u[i] == null || u[i - 1] == null) continue;
    sum += u[i] - u[i - 1]; got++;
  }
  return got ? sum / 1e8 : null;
}


// 指標狀態列：只給燈號、數值與位置，不附理由。
// 理由寫在上面的結論與依據裡，兩個地方各講一次就是單一出處的問題。
// 這一塊的角色是「掃一眼現在怎樣」，不是解釋。
function sdExecHtml(f) {
  var order = ['top5', 'max1', 'bench', 'stock', 'units', 'prem'];
  var dot = ['🟢', '🟡', '🔴'];
  var h = '<div class="sd-exec"><div class="sd-oh">指標狀態</div>';
  h += '<div class="sd-xkey">🟢 落在歷史常態（P25–P75）　🟡 偏離常態（P25 以下或 P75 以上）　' +
    '🔴 走到成立以來最不利的一天。四分位與走勢圖的 P25／P50／P75 同一套，不另訂門檻。</div>';
  h += '<div class="sd-grid">';
  order.forEach(function (k) {
    var L = sdLight(f, k), m = _sdM(k);
    if (!L || !m) return;
    h += '<div class="sd-g sd-x' + L.lv + '">' + dot[L.lv] + ' ' + m.t + '　<b>' +
      _sdFmt(L.s.now, m) + '</b>　<span class="sd-gp">第 ' + L.s.rank.toFixed(0) + ' 百分位</span></div>';
  });
  var sn = _sdStat(f, 'n'), st = _sdStat(f, 'tail5');
  if (sn) {
    h += '<div class="sd-g sd-xr">參考　持股檔數　<b>' + sn.now + ' 檔</b>　<span class="sd-gp">常態 ' +
      sn.min + '–' + sn.max + (st ? '，尾部 5 檔 ' + st.now.toFixed(3) + '%' : '') + '</span></div>';
  }
  return h + '</div></div>';
}

function sdOptionsHtml(f) {
  var t = _sdStat(f, 'top5');
  if (!t) return '';
  var q = f.sens, pr = _sdStat(f, 'prem');
  var a = _sdFlow(f, 3, 0), b = _sdFlow(f, 3, 3);
  // 超額報酬一律取「自掛牌起、還原市價」那一組，與下面五檔的表同一個口徑。
  // 不要用 f.excess（淨值、起點是我的資料起點 6/8）：00405A 掛牌價 10.00，
  // 6/8 已經跌到 9.1，用它當起點會把成立後那段跌幅整個漏掉，
  // 算出來落後 8.11 個百分點，自掛牌起算是 17.24 個百分點。同一畫面兩個數字會自相矛盾。
  var ex = null;
  ((_sdData.active && _sdData.active.rows) || []).forEach(function (r) {
    if (r.code === _sdFund) ex = { from: r.own.from, to: r.own.to, days: r.own.days,
      fund: r.own.fund, bm: r.own.bm, ex: r.own.ex,
      label: (_sdData.active && _sdData.active.market) || '大盤' };
  });
  var h = '<div class="sd-opt">';

  // 問題一：它有沒有照自己寫的做。集中、換股都是說明書寫明的策略，不是違規；
  // 它對持有人唯一可驗證的承諾是「追求長期優於台股大盤」。
  h += '<div class="sd-oh">一、它有沒有照公開說明書做</div>';
  if (ex) {
    // 先講你的成績再講基金的：對你而言你的成績才是結論，
    // 基金自掛牌的數字是背景——你 6/10 才進場，掛牌後那段跌幅沒有參與到。
    var my = sdMyExcess(_sdFund);
    var myTxt = _sdGap(my, '領先', '落後');
    h += '<div class="sd-ob">' + (myTxt
      ? '它唯一可驗證的那一條是「追求長期優於台股大盤」。以你的建倉成本算，目前' + myTxt + '。'
      : '它唯一可驗證的那一條，你的建倉成本算不出對照的大盤報酬（缺進場日的大盤資料），'
        + '這一段判斷不了。') + '</div>';
    h += '<div class="detail-note">基金自己的成績是另一個數字：掛牌 ' + ex.from + ' 至 ' + ex.to +
      ' 共 ' + ex.days + ' 個交易日，' + (ex.fund >= 0 ? '+' : '') + ex.fund.toFixed(2) + '%，' +
      ex.label + ' ' + (ex.bm >= 0 ? '+' : '') + ex.bm.toFixed(2) + '%，' +
      (_sdGap(ex.ex, '領先', '落後') || '超額報酬算不出來') +
      ((my != null && Math.abs(my - ex.ex) >= 0.01) ?
        '；跟上面那個數字的差距來自進場時點，不是算法' : '') + '。</div>';
    h += '<div class="detail-note">說明書寫的是「長期」，' + ex.days +
      ' 個交易日判斷不了，但這是它存在的全部時間。' +
      '集中度上升、換股頻繁都是它寫明的做法（聚焦龍頭、依市況動態調整），不構成警訊。</div>';
  } else {
    h += '<div class="sd-ob">超額報酬資料不足，無法判斷。</div>';
  }

  h += sdActiveHtml();

  // 問題二：使用者自己的配置假設。這跟基金做得對不對是兩件事。
  h += '<div class="sd-oh">二、它在你的組合裡還算不算分散的那一腳</div>';
  // 「不算」這個結論要跟著資料走：它成立的前提是前五大集中而且集中在同一族群。
  // 原本連「全在電子供應鏈」也是寫死的，名單換成非電子股就會印出錯誤的族群結論。
  var sec = _sdTop5Sec(f);
  var secTxt = _sdSecLine(f);
  var notDiv = (t.now >= t.p75) && (!sec.ok || sec.allEl);
  h += '<div class="sd-ob">' + (notDiv ? '不算。' : (sec.ok && !sec.allEl ? '部分算。' : '判斷不了。')) +
    '前五大是' + _sdTop5Names(f) + '，佔股票部位 ' + t.now.toFixed(2) +
    '%（第 ' + t.rank.toFixed(0) + ' 百分位），' + secTxt + '。' +
    (notDiv ? '' : (sec.ok && !sec.allEl
      ? '前五大跨了族群，分散的效果沒有完全消失，但集中度本身仍然壓在少數名字上。'
      : '類股資料載不到，分散與否這一題這裡回答不了。')) + '</div>';
  h += '<ol class="sd-ol">';
  // 「方向與說明書一致」只在集中度上升時成立。集中度若下降，這句會印反：
  // 說明書寫的是聚焦龍頭，往分散走反而是偏離它自己寫的做法。
  var dT = t.now - t.first;
  h += '<li>' + (dT > 0
    ? '這是它的策略不是漂移：集中度從成立時的 ' + t.first.toFixed(2) + '% 升到 ' +
      t.now.toFixed(2) + '%，方向與說明書寫的聚焦龍頭一致，不會因為你希望它分散就回頭。'
    : dT < 0
      ? '集中度從成立時的 ' + t.first.toFixed(2) + '% 降到 ' + t.now.toFixed(2) +
        '%，方向跟說明書寫的聚焦龍頭相反。這不代表它做錯，說明書同時寫了依市況動態調整，' +
        '但「它只會越來越集中」這個前提現在不成立。'
      : '集中度跟成立時相同（' + t.now.toFixed(2) + '%），這段期間沒有往任何方向走。') + '</li>';
  if (q) {
    h += '<li>連動比權重大：' + q.name + '每跌 1%，淨值平均跟著跌 ' + q.beta.toFixed(2) +
      '%（' + q.days + ' 個交易日迴歸），照權重 ' + q.w.toFixed(1) + '% 推只會算出 ' +
      (q.w / 100).toFixed(2) + '。同族群一起跌，分散的效果比帳面上更小。</li>';
  }
  if (a != null && b != null) {
    // 「賣壓已收斂」是寫死的。兩段的淨流量都算得出來，收斂與否照比較結果講。
    // 近三日比前三日更負的時候，原本那句會在賣壓擴大時印出「已收斂」。
    var conv = (a > b);                      // 兩個都是淨變化（負值＝流出），a 比較大＝流出減少
    var both = '近 3 個交易日單位數 ' + a.toFixed(2) + ' 億、前 3 個交易日 ' + b.toFixed(2) + ' 億';
    h += '<li>' + (a >= 0 && b >= 0
      ? '目前沒有贖回壓力：' + both + '，兩段都是淨流入，集中度不會因為贖回自己變動。'
      : conv
        ? '目前不是被動效應：' + both + '，流出在收斂，集中度不會因為贖回自己變動。'
        : '賣壓還在擴大：' + both + '，這段期間的集中度有一部分可能是贖回讓淨資產縮小造成的，' +
          '不能全部當成主動加碼。') + '</li>';
  }
  h += '</ol>';
  h += sdPeersHtml();

  h += '<div class="sd-oh">可選方案</div><div class="sd-ov">';
  var mine = sdMyExcess(_sdFund);
  // 代價要看超額報酬的正負。落後時代價是「波動拿了、報酬沒拿到」；
  // 領先或同步時那句話不成立，代價剩下集中度本身。
  var gap = (mine != null) ? mine : (ex ? ex.ex : null);
  var who = (mine != null) ? '以你的建倉成本算' : '這檔自掛牌起算';
  var conc = '代價：集中度本身。押在同一批名字上，那批一起回檔時沒有別的部位頂著。';
  var costA;
  if (gap == null) {
    costA = '對大盤的超額報酬算不出來，報酬這一面這一頁給不出數字。' + conc;
  } else if (gap < 0) {
    costA = '代價：' + who + '，目前落後大盤 ' + Math.abs(gap).toFixed(2) +
      ' 個百分點，等於承擔了集中的波動，還沒拿到它承諾的報酬。';
  } else if (gap > 0) {
    costA = who + '，目前領先大盤 ' + gap.toFixed(2) + ' 個百分點，承諾的那一條有做到。' + conc;
  } else {
    costA = who + '，目前跟大盤同步。' + conc;
  }
  h += '<div class="sd-o"><b>A　維持不動</b>　把它當集中型的 Alpha 部位持有，分散改由組合裡其他部位承擔。' +
    costA + '</div>';
  h += '<div class="sd-o"><b>B　減碼轉出</b>　把原本指望它分散的那部分資金移到真正分散的標的。代價：' +
    // 負值＝折價。溢價時賣出拿得到高於淨值的價格，那不是代價，不能也寫成折價。
    (!pr || pr.now == null ? '' :
      (pr.now < 0 ? '目前折價 ' + Math.abs(pr.now).toFixed(2) + '%，賣出等於用低於淨值的價格出場；' :
       (pr.now > 0 ? '目前溢價 ' + pr.now.toFixed(2) + '%，賣出拿得到高於淨值的價格，這一項不構成代價；' :
        '目前貼著淨值，折溢價這一項不構成代價；'))) +
    '同時放棄它後續可能兌現的 Alpha。</div>';
  h += '<div class="sd-o"><b>C　再觀察</b>　前提：' + t.total +
    ' 個交易日不足以判斷說明書講的「長期」，主動式基金的超額報酬需要更長的區間才看得出來。</div>';
  h += '</div></div>';
  return h;
}

// ── 五檔主動式的超額報酬 ────────────────────────────────────────────
// 這一段不需要持股揭露，只要還原市價與大盤，所以沒接到發行商揭露頁的那幾檔也算得出來。
// 兩個區間各自回答一個問題：自掛牌起＝它對自己的承諾兌現了沒；
// 共同區間＝把掛牌早晚的影響拿掉之後，五檔彼此怎麼比。
// 大盤從某一天到最新收盤的報酬（%）。起點取「買進日當天或之後第一個有收盤的交易日」，
// 與實際進場同步。買進日晚於序列最後一天（今天才買、大盤還沒收盤）回 null，由呼叫端排除。
function _sdBmRet(from) {
  var b = _sdData && _sdData.active && _sdData.active.bmSeries;
  if (!b || !b.dates.length) return null;
  var i = -1;
  for (var k = 0; k < b.dates.length; k++) { if (b.dates[k] >= from) { i = k; break; } }
  if (i < 0) return null;
  var a = b.close[i], z = b.close[b.close.length - 1];
  return a > 0 ? (z / a - 1) * 100 : null;
}

function sdActiveHtml() {
  var a = _sdData && _sdData.active;
  if (!a || !a.rows || !a.rows.length) return '';
  var pp = function (v) { return (v >= 0 ? '+' : '') + v.toFixed(2); };
  var money = function (v) { return '$' + Math.round(v).toLocaleString('zh-TW'); };
  var cls = function (v) { return v >= 0 ? 'var(--up)' : 'var(--down)'; };
  var lotsReady = typeof _lotsMap !== 'undefined' && _lotsMap && Object.keys(_lotsMap).length;

  // 一檔一列，兩組數字並排：左邊是你的（含建倉成本），右邊是基金自己的。
  // 原本拆兩張表，五檔代號與「自掛牌超額」欄重複出現，八成內容是一樣的。
  var rows = [], skipped = 0;
  a.rows.forEach(function (r) {
    var o = r.own, e = { code: r.code, listedFrom: o.from, listed: o.ex };
    var lots = (lotsReady && _lotsMap[r.code]) || [];
    var cost = 0, gain = 0, bw = 0, bc = 0, first = null;
    lots.forEach(function (l) {
      if (!(l.cost > 0)) return;
      var br = _sdBmRet(l.date);
      // 買進日晚於大盤序列最後一天（今天才買、大盤還沒收盤）→ 兩邊都排除，
      // 只扣一邊會讓「我的報酬」與「同期大盤」站在不同的本金上，比不得。
      if (br == null) { skipped++; return; }
      cost += l.cost; gain += (l.pnl || 0) + (l.div || 0);
      bw += l.cost * br; bc += l.cost;
      if (!first || l.date < first) first = l.date;
    });
    if (cost > 0) {
      e.first = first; e.cost = cost; e.mine = gain / cost * 100; e.bm = bw / bc;
      e.ex = e.mine - e.bm;
    }
    rows.push(e);
  });

  var h = '<div class="sub-title">五檔主動式 ETF 對' + a.market + '的超額報酬' +
    '<span class="sd-chint">左：以你的建倉成本，每批各自對照同一天進場的大盤，成本加權｜' +
    '右：這檔自己的成績，自掛牌起、還原市價</span></div>';
  h += '<div class="inv-table-wrap"><table class="inv-table swap-table"><thead><tr>' +
    '<th>代號</th><th>首批買進</th><th class="num">投入成本</th><th class="num">我的報酬</th>' +
    '<th class="num">同期大盤</th><th class="num">我的超額</th>' +
    '<th>掛牌日</th><th class="num">自掛牌超額</th></tr></thead><tbody>';
  var tc = 0, tg = 0, tb = 0;
  rows.forEach(function (r) {
    if (r.cost) { tc += r.cost; tg += r.mine / 100 * r.cost; tb += r.bm / 100 * r.cost; }
    h += '<tr><td class="inv-code">' + r.code + '</td>';
    if (r.cost) {
      h += '<td>' + r.first + '</td><td class="num">' + money(r.cost) + '</td>' +
        '<td class="num">' + pp(r.mine) + '%</td><td class="num">' + pp(r.bm) + '%</td>' +
        '<td class="num" style="font-weight:700;color:' + cls(r.ex) + '">' + pp(r.ex) + ' pp</td>';
    } else {
      h += '<td colspan="4" style="color:var(--text3)">' +
        (lotsReady ? '未持有' : '建倉明細載入中…') + '</td><td class="num">—</td>';
    }
    h += '<td>' + r.listedFrom + '</td>' +
      '<td class="num" style="color:' + cls(r.listed) + '">' + pp(r.listed) + ' pp</td></tr>';
  });
  h += '</tbody>';
  if (tc > 0) {
    h += '<tfoot><tr><td>合計</td><td></td><td class="num">' + money(tc) + '</td>' +
      '<td class="num">' + pp(tg / tc * 100) + '%</td><td class="num">' + pp(tb / tc * 100) + '%</td>' +
      '<td class="num" style="font-weight:700;color:' + cls(tg - tb) + '">' +
        pp((tg - tb) / tc * 100) + ' pp</td><td></td><td></td></tr></tfoot>';
  }
  h += '</table></div>';
  h += '<div class="detail-note">「我的超額」是你的成績，「自掛牌超額」是這檔基金的成績，' +
    '兩者差距來自進場時點。已領股利計入我的報酬；同期大盤未扣交易成本與稅。' +
    (skipped ? '　有 ' + skipped + ' 批買進日晚於大盤最後收盤日（' +
      a.bmSeries.dates[a.bmSeries.dates.length - 1] + '），兩邊都未計入。' : '') + '</div>';
  return h;
}

// 單一檔「用我的建倉成本算」的超額（給選項 A 用）。
// 不能拿基金自掛牌的成績當你的代價：00405A 自掛牌落後 17.24 個百分點，
// 但你 6/10 才進場，實際落後 2.76 個百分點，差了六倍。
function sdMyExcess(code) {
  if (typeof _lotsMap === 'undefined' || !_lotsMap) return null;
  var lots = _lotsMap[String(code)] || [];
  var cost = 0, gain = 0, bw = 0, bc = 0;
  lots.forEach(function (l) {
    if (!(l.cost > 0)) return;
    cost += l.cost; gain += (l.pnl || 0) + (l.div || 0);
    var br = _sdBmRet(l.date);
    if (br != null) { bw += l.cost * br; bc += l.cost; }
  });
  if (!(cost > 0) || !(bc > 0)) return null;
  return gain / cost * 100 - bw / bc;
}

// ── 五檔的前十大並排 ────────────────────────────────────────────────
// 回答的是「我這五檔主動式彼此有多像」。分散不是看單一檔集中不集中，
// 是看五檔加起來有沒有壓在同一批名字上。
function sdPeersHtml() {
  var p = _sdData && _sdData.peers;
  if (!p || !p.rows || !p.rows.length) return '';
  var h = '<div class="sub-title">五檔的持股集中度並排' +
    '<span class="sd-chint">全持股權重；台積電與台股期貨單獨列出</span></div>';
  h += '<div class="inv-table-wrap"><table class="inv-table swap-table"><thead><tr>' +
    '<th>代號</th><th>資料日</th><th class="num">檔數</th><th class="num">前五大</th>' +
    '<th class="num">最大單一</th><th class="num">台積電</th><th class="num">台股期貨</th>' +
    '<th>前五大名單</th></tr></thead><tbody>';
  var dim = function (t) { return '<span style="color:var(--text3)">' + t + '</span>'; };
  p.rows.forEach(function (r) {
    h += '<tr><td class="inv-code">' + r.code + '</td>' +
      '<td>' + (r.date || '—') + '</td>' +
      '<td class="num">' + (r.n ? r.n : dim('—')) + '</td>' +
      '<td class="num">' + r.top5.toFixed(1) + '%</td>' +
      '<td class="num">' + r.max1.toFixed(1) + '%</td>' +
      '<td class="num">' + (r.bench > 0 ? r.bench.toFixed(1) + '%' : dim('未持有')) + '</td>' +
      '<td class="num">' + (r.fut > 0 ? r.fut.toFixed(1) + '%' : dim('—')) + '</td>' +
      '<td style="font-size:12px">' + r.names.join('、') + '</td></tr>';
  });
  return h + '</tbody></table></div><div class="detail-note">' + p.note + '</div>';
}
