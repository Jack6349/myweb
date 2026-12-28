// 股利總管 Web — 新聞情勢／趨勢分析頁籤
//
// 注意：另有一支 trend.js 是「趨勢評估」那一頁（均線排列、52 週位置），跟這裡無關。
// 兩頁名字只差一個字，所以這一支的所有名稱一律用 ntr 開頭，不跟那邊共用任何名字。
//
// 來源：鉅亨網「趨勢分析」標籤頁。這一頁跟現有兩條鉅亨來源不同性質：
// 那兩條是新聞，這一批是投顧的主張，帶推薦立場，所以刻意不併進原本那份
// AI 分析 Prompt，自己出一份，並在 Prompt 裡要求 AI 把這個性質講出來。
//
// 2026-12-28 實測，三件決定這一頁能做到什麼的事實：
//   1. 這一頁是伺服器直出，不靠瀏覽器跑 JavaScript，所以經既有中繼站就能原封拿回，
//      2.3 秒、一次 20 則。但翻頁拿回來的是同一批（?page=2 與第一頁重複率 100%），
//      所以這一頁永遠只代表最新 20 則，頁面自己標的日期區間拿不滿。
//   2. 清單只有月日，沒有時分。現有新聞頁的「近 24 小時」在這裡切不了，
//      精確時間要進到單篇內文才有（內文抓回來之後才補上）。
//   3. 清單上的投顧名稱與個股標籤在伺服器直出的版本裡是空的（那一段由瀏覽器後補），
//      所以標籤也只能從單篇內文附帶的關鍵字欄位取。
//
// 鉅亨的樣式名稱（vz33yyb、tq25i3w 之類）是每次改版重新產生的亂碼，不能當定位依據。
// 改用連結本身定位，再往上找同一則的區塊，版型小改不會壞。
var NTR_TAG = '趨勢分析';
var NTR_URL = 'https://news.cnyes.com/tag/' + encodeURIComponent(NTR_TAG);

// 每篇內文取用上限。2026-12-28 實測這 20 篇的全文長度分布：
//   最短 929、第 25 百分位 1,420、中位數 1,687、第 75 百分位 2,462、第 90 百分位 3,374、最長 4,121
//   20 篇全文合計 40,996 字
// 取 3,500 等於只削掉最長的那一篇，其餘 19 篇都是自然結束，合計仍在 4 萬字出頭，
// 加上指示段約 4.4 萬字，貼得進多數 AI 對話。
// 先前寫 1,500 是錯的：那條線對 20 篇裡的 13 篇都生效，等於把多數文章的後半截掉，
// 而這一批的論述常常在後段（前段多是當日盤勢複述）。
var NTR_BODY_MAX = 3500;
var NTR_BODY_PAR = 6;        // 同時抓幾篇，與新聞頁同一個值

var _ntrItems = [];          // {id, link, date, cat, title, summary, body, ok, at, tags}
var _ntrLoaded = false;      // 進過這個頁籤沒有
var _ntrBusy = false;
var _ntrErr = '';
var _ntrCatOff = {};         // 被關掉的子分類

// ── 抓清單 ───────────────────────────────────────────────────────
function _ntrParse(html) {
  var doc = new DOMParser().parseFromString(html, 'text/html');
  var out = [], seen = {};
  Array.from(doc.querySelectorAll('a[href*="/news/id/"]')).forEach(function (a) {
    var href = (a.getAttribute('href') || '').split('?')[0];
    var m = href.match(/\/news\/id\/(\d+)/);
    if (!m || seen[m[1]]) return;
    var li = a.closest('li') || a.parentElement;
    if (!li) return;
    var tEl = li.querySelector('time');
    var inner = a.querySelector('p[title]');
    var title = (inner && inner.getAttribute('title')) || (a.textContent || '').replace(/\s+/g, ' ').trim();
    if (title.length < 6) return;
    // 摘要是這一則底下、不含 <time> 的最後一個 <p>。用位置而不是樣式名稱認。
    var sum = '';
    Array.from(li.children).forEach(function (el) {
      if (el.tagName === 'P' && !el.querySelector('time')) {
        var s = (el.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        if (s.length > sum.length) sum = s;
      }
    });
    seen[m[1]] = 1;
    out.push({
      id: m[1],
      link: 'https://news.cnyes.com/news/id/' + m[1],
      date: tEl ? (tEl.textContent || '').trim() : '',
      cat: (tEl && tEl.nextElementSibling) ? (tEl.nextElementSibling.textContent || '').trim() : '',
      title: title, summary: sum,
      body: '', ok: false, at: '', tags: []
    });
  });
  return out;
}

async function ntrLoad() {
  if (_ntrBusy) return;
  _ntrBusy = true;
  _ntrErr = '';
  var listEl = document.getElementById('ntr-list');
  if (listEl) listEl.innerHTML = '<div class="modal-loading">抓取趨勢分析中…</div>';
  try {
    var r = await fetch(NEWS_GAS_URL + '?urltext=' + encodeURIComponent(NTR_URL));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var items = _ntrParse(await r.text());
    // 0 則不等於今天沒文章：這個標籤每天都有十幾則。0 則幾乎一定是版型改了，
    // 認不到清單。這裡要講出來，不要顯示一片空白讓人以為是沒新聞。
    if (!items.length) throw new Error('清單解析不到任何一則，來源版型可能已變更');
    _ntrItems = items;
    _ntrLoaded = true;
  } catch (e) {
    _ntrErr = String((e && e.message) || e);
    hush('ntrend', e);
  }
  _ntrBusy = false;
  ntrRender();
}

// ── 抓內文 ───────────────────────────────────────────────────────
// 內文、精確發布時間、關鍵字標籤都在同一份內嵌 JSON 裡，一次抓齊。
function _ntrExtract(html) {
  var res = { text: '', at: '', tags: [] };
  var re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g, m;
  while ((m = re.exec(html))) {
    var j;
    try { j = JSON.parse(m[1]); } catch (e) { continue; }
    var arr = (j && j['@graph']) ? j['@graph'] : [j];
    for (var i = 0; i < arr.length; i++) {
      var n = arr[i];
      if (!n || typeof n !== 'object') continue;
      if (n.datePublished && !res.at) res.at = String(n.datePublished);
      if (n.keywords && !res.tags.length) {
        res.tags = (Array.isArray(n.keywords) ? n.keywords : String(n.keywords).split(','))
          .map(function (x) { return String(x).trim(); }).filter(Boolean).slice(0, 20);
      }
      if (n.articleBody && !res.text) res.text = String(n.articleBody).trim();
    }
  }
  return res;
}

async function _ntrFetchBody(it) {
  if (it.ok) return;
  try {
    var r = await fetch(NEWS_GAS_URL + '?urltext=' + encodeURIComponent(it.link));
    if (!r.ok) return;
    var x = _ntrExtract(await r.text());
    if (x.at) it.at = x.at;
    if (x.tags.length) it.tags = x.tags;
    var t = x.text;
    if (t && t.length >= 40) {
      it.body = (t.length > NTR_BODY_MAX) ? (t.slice(0, NTR_BODY_MAX) + '…（後略）') : t;
      it.ok = true;
    }
  } catch (e) { hush('ntrend', e); }
}

async function ntrFetchBodies(onProgress) {
  var todo = _ntrItems.slice();
  var done = 0;
  for (var i = 0; i < todo.length; i += NTR_BODY_PAR) {
    var batch = todo.slice(i, i + NTR_BODY_PAR);
    await Promise.all(batch.map(function (it) { return _ntrFetchBody(it); }));
    done += batch.length;
    if (onProgress) onProgress(done, todo.length);
  }
  return { total: todo.length, ok: todo.filter(function (x) { return x.ok; }).length };
}

// ── 畫面 ─────────────────────────────────────────────────────────
function ntrCatToggle(c) {
  if (_ntrCatOff[c]) delete _ntrCatOff[c]; else _ntrCatOff[c] = 1;
  ntrRender();
}
function _ntrShown() {
  return _ntrItems.filter(function (x) { return !_ntrCatOff[x.cat || '其他']; });
}

function ntrRender() {
  var listEl = document.getElementById('ntr-list');
  var infoEl = document.getElementById('ntr-info');
  if (!listEl) return;
  if (_ntrErr) {
    listEl.innerHTML = '<div class="modal-loading">抓不到趨勢分析：' + _ntrErr + '</div>';
    if (infoEl) infoEl.textContent = '';
    return;
  }
  if (!_ntrItems.length) {
    listEl.innerHTML = '<div class="modal-loading">尚未抓取</div>';
    return;
  }
  var cats = {}, order = [];
  _ntrItems.forEach(function (x) {
    var c = x.cat || '其他';
    if (!cats[c]) { cats[c] = 0; order.push(c); }
    cats[c]++;
  });
  var chips = order.map(function (c) {
    return '<button type="button" class="ntr-chip' + (_ntrCatOff[c] ? '' : ' on') +
      '" onclick="ntrCatToggle(' + JSON.stringify(c).replace(/"/g, '&quot;') + ')">' +
      c + ' ' + cats[c] + '</button>';
  }).join('');
  var shown = _ntrShown();
  var okN = _ntrItems.filter(function (x) { return x.ok; }).length;
  if (infoEl) {
    infoEl.textContent = '最新 ' + _ntrItems.length + ' 則' +
      (shown.length === _ntrItems.length ? '' : '（顯示 ' + shown.length + ' 則）') +
      (okN ? '｜已取內文 ' + okN + ' 則' : '');
  }
  listEl.innerHTML = '<div class="ntr-chips">' + chips + '</div>' +
    shown.map(function (x) {
      var hm = x.at ? (' ' + String(x.at).slice(11, 16)) : '';
      return '<div class="news-row ntr-row">' +
        '<span class="news-time">' + x.date + hm + '</span>' +
        '<span class="news-src">' + (x.cat || '其他') + '</span>' +
        '<span class="ntr-main">' +
          '<a class="news-title" href="' + x.link + '" target="_blank" rel="noopener">' + x.title + '</a>' +
          (x.summary ? '<span class="ntr-sum">' + x.summary + '</span>' : '') +
          (x.tags.length ? '<span class="ntr-tags">' + x.tags.slice(0, 8).join('・') + '</span>' : '') +
        '</span>' +
      '</div>';
    }).join('');
}

// 進頁籤才抓：它要多花 2.3 秒，而且不是每次開新聞情勢都要看。
function ntrEnter() {
  if (!_ntrLoaded && !_ntrBusy) ntrLoad();
  else ntrRender();
}

// ── 趨勢彙整 Prompt ──────────────────────────────────────────────
//
// 為什麼跟原本那份分開：原本那份吃的是新聞，問的是「發生了什麼、對部位有什麼影響」。
// 這一批是投顧的主張，問的是「誰在主張什麼、依據是什麼、彼此差在哪」。
// 併成一份的話，20 篇帶推薦立場的文章會把新聞那邊的事實基礎灌票。
//
// 為什麼內文與連結兩樣都給：使用者的要求是讓 AI 自己去讀這 20 篇。實務上多數 AI 對話
// 沒有連外讀取能力，只給連結它會自己編內容，或直接回答讀不到。而本機本來就抓得到內文。
// 兩樣都給：有連外能力的自己去核對全文，沒有的照樣有內文可讀，兩種情況都不會空手。
//
// 為什麼要求 AI 自己講出資料限制：這 20 篇全是投顧文章，沒有反方的法人或學術研究，
// 而且只涵蓋最近兩三天。不要求它講，它會把這批材料的共識寫成市場全貌。
function ntrBuildPrompt() {
  var items = _ntrShown();
  var now = new Date();
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var stamp = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) +
    ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
  var okN = items.filter(function (x) { return x.ok; }).length;

  var p = '';
  p += '# 趨勢分析彙整\n\n';
  p += '產生時間：' + stamp + '（台北）\n';
  p += '材料：鉅亨網「趨勢分析」標籤頁最新 ' + items.length + ' 篇，其中 ' + okN + ' 篇附內文。\n\n';

  p += '## 這批材料是什麼\n\n';
  p += '全部是投資顧問、投信與財經媒體專欄的「主張」，不是新聞事實報導。作者多數有推薦立場，';
  p += '文章本身就是行銷素材的一部分。請把每一句判斷當作「某某人這樣主張」，不要當作已確認的事實。\n\n';
  p += '**這些文章不是互相獨立的證據。** 它們來自同一個標籤、同一天、同一個盤，作者看的是同一批行情與同一批新聞。';
  p += '一個說法出現在十篇裡，代表這十個人同一天看同一件事，不代表有十份獨立證據，也不代表市場已經形成共識。';
  p += '所以不要數次數，不要用「多數文章認為」當作結論的依據。要比的是依據的品質，不是出現的頻率。\n\n';
  p += '**這批材料裡沒有原始數據。** 文章裡引用的指數、成交量、法人買賣超都是作者轉述的二手數字，';
  p += '沒有附證交所或櫃買的原始出處。你可以引用它們，但要標成「某篇文章稱」，不可以當作已查證的市場資料；';
  p += '也不要用它們去推算任何新的數字。\n\n';
  p += '每一篇下面附有原文連結。如果你有連外讀取能力，請自己打開連結讀全文再彙整；';
  p += '沒有的話就用下面附的內文，內文每篇上限 ' + NTR_BODY_MAX + ' 字，超過的標註「（後略）」。\n\n';

  p += '## 分析原則\n\n';
  p += '1. **每一項實質判斷都要分層**，用標記寫在句首，四選一。標題、章節說明、資料限制那類文字不用標：\n';
  p += '   - 〔文中陳述〕文章明確記載的事件或數據，尚未獨立查證。注意這不等於事實：';
  p += '文章有具體數字不代表數字正確，文章說某件事已經發生也不代表查證過。\n';
  p += '   - 〔作者解讀〕作者對那件事的意義與影響所作的判斷。\n';
  p += '   - 〔作者預測〕作者對未來發展的推論。\n';
  p += '   - 〔文內缺乏依據〕文章提出結論，但沒有給足以支撐它的理由或資料。\n';
  p += '   同一段裡混著好幾層的，拆開寫。分不出來就標〔文內缺乏依據〕，不要猜。\n';
  p += '   這四個標記裡沒有「事實」這一層，因為這批材料裡沒有任何東西到得了那一層。\n';
  p += '   另外有三個只在特定章節用的補充標記：第 3 節要寫文章以外的推論時用〔分析者推論〕，';
  p += '第 4 節的驗證條件用〔作者提出〕或〔分析者建議的觀察條件〕。';
  p += '它們是章節內的補充，不能拿來取代上面那四種主張分類。\n';
  p += '2. **可以回答「看不出來」**。沒有足夠材料支持的那一節，直接寫「這批材料回答不了」，';
  p += '並寫出要看到什麼才答得出來。不要為了把格式填滿而生出結論。這是正確答案，不是失敗。\n';
  p += '3. **要主動找反面證據**。對每一條主要主張，都要去翻有沒有人講相反的，有的話一併列出。';
  p += '不先看有多少人支持再決定要不要查：只出現一次的說法一樣要做這個檢查。';
  p += '找過但沒有，就寫「這批材料裡沒有人提出反面意見」，這句本身就是重要資訊：';
  p += '一批材料全部同向，代表的是取樣偏誤的可能，不是這件事已經確定。\n';
  p += '4. **相關性不等於因果**。文章寫「A 漲所以 B 會漲」的時候，要檢查它有沒有講出傳導機制。';
  p += '只有時間上的先後、沒有機制的，標成〔作者解讀〕，不是〔文中陳述〕。\n';
  p += '5. **產業題材不能直接推成大盤方向**。某個產業長期需求成長，跟台股這個月漲不漲是兩件事：';
  p += '中間還隔著估值、資金成本、獲利預期與籌碼。文章把這兩件事接在一起的時候，要指出中間跳過了什麼。\n';
  p += '6. **矛盾要留著**。兩邊講反的時候，寫出矛盾在哪，不要折衷成一個中間值，也不要挑一邊當結論。\n\n';

  p += '## 要你產出什麼\n\n';
  p += '**任務定義**：評估這些文章說了什麼、憑什麼這麼說、哪裡可能有問題。';
  p += '不是判斷台股接下來會漲還是跌。這份彙整要能當成後續研究的入口，';
  p += '不是另一份包裝得比較精美的市場預測。\n\n';
  p += '依序寫以下七節。第 1 至 5 節與第 7 節合計控制在 1,500 至 2,000 字，';
  p += '第 6 節的標的清單用表格列，不計入字數。各節不必平均分配篇幅，依材料的份量決定，';
  p += '沒有東西可寫的那一節就寫一行。寧可少寫也不要湊。';
  p += '每一條結論後面都要標出處是第幾篇，格式如「（#3、#11）」。\n\n';
  p += '1. **各方主張**：把這批文章的主要主張列出來，每一條照上面的分層標記寫，並附各篇給的依據。';
  p += '依序排列的根據是依據的強度，不是提到的次數。';
  p += '依據強度只衡量文章內部給的資料完整度、推論邏輯與有沒有講出因果機制，';
  p += '不代表那些數據已經查證，也不代表它的結論會成真。論述完整的文章一樣可能講錯。\n';
  p += '2. **分歧**：同一件事上誰看多、誰看空。重點不是比數，是分歧點落在哪個環節：';
  p += '是對事實的認知不同（例如對同一份數據的解讀），還是認知相同但推論不同。兩者要分開講。\n';
  p += '3. **時間尺度**：分成短線（1 至 4 週）、中期（1 至 3 個月）、長期（6 至 12 個月）三段，';
  p += '分別整理「文章作者對這個尺度的預期是什麼」以及「他們給的依據夠不夠」。';
  p += '這一節整理的是作者的觀點，不是你的判斷：某個尺度沒有人談就寫沒有人談，不得自己補一個預測。';
  p += '你自己的推論可以寫，但要另起一行標成〔分析者推論〕，跟作者的話分開。';
  p += '不可以把長期的產業成長直接當成短期會漲的理由。\n';
  p += '4. **驗證條件**：從第 1 節裡挑最重要、而且確實驗證得了的主張，最多三條；';
  p += '不足三條就依實際數量寫，不得為了湊數把不夠重要的也挑進來。';
  p += '每一條各寫出「看到什麼就算這個說法站得住」與';
  p += '「看到什麼就算它被推翻」。要具體到看得見的事（指標、價位、公告、數據發布），不是「看市場氣氛」。';
  p += '每一條都要標清楚是誰提的：文章自己寫出來的標〔作者提出〕，';
  p += '文章沒寫、由你合理推導出來的標〔分析者建議的觀察條件〕。';
  p += '不得把自己推導的條件寫成文章原本的主張。兩種都給不出具體條件的，直接寫「文章沒有提供可驗證的條件」，';
  p += '不要湊一個出來。這是觀察條件，不是買賣訊號。\n';
  p += '5. **論述品質**：哪幾篇講得出機制（為什麼會這樣，因果鏈完整），';
  p += '哪幾篇只是把現象重述一遍加上結論。直接點名篇號。\n';
  p += '6. **被點名的標的**：用表格列，一列一個標的，欄位是：名稱、族群、被點名的原因、';
  p += '角色（買進標的或風險來源）、出處篇號。原因要寫出文章給的理由，寫不出理由的那一列原因欄寫';
  p += '「文章未說明」。同一檔同時被當成機會與風險的，兩列都列並標出來。不要寫被幾篇提到。\n';
  p += '7. **這批材料不能告訴你什麼**：寫出這份彙整的邊界。至少要涵蓋：';
  p += '材料全是帶推薦立場的投顧文章、裡面的數字都是二手轉述、沒有反方的法人或學術研究、';
  p += '時間只涵蓋最近兩三天、只有 ' + items.length + ' 篇且是依標籤抓取不是依重要性。\n\n';
  p += '不要給買賣建議，不要給大盤方向的結論，不要給指數目標價或個股漲幅預測。';
  p += '把各方主張、依據與驗證條件整理清楚就停。\n\n';
  p += '---\n\n';
  p += '## 原文\n\n';

  items.forEach(function (x, i) {
    p += '### #' + (i + 1) + '　' + x.title + '\n';
    p += '- 日期：' + x.date + (x.at ? '（' + x.at + '）' : '') + '\n';
    p += '- 分類：' + (x.cat || '其他') + '\n';
    p += '- 連結：' + x.link + '\n';
    if (x.tags.length) p += '- 標籤：' + x.tags.join('、') + '\n';
    p += '\n';
    if (x.ok) p += x.body + '\n\n';
    else p += '（內文未取得，只有以下摘要）\n' + (x.summary || '（無摘要）') + '\n\n';
  });

  return p;
}

async function ntrShowPrompt() {
  if (!_ntrItems.length) { alert('尚無趨勢分析資料，請先重新抓取'); return; }
  var modal = document.getElementById('detail-modal');
  var body = document.getElementById('detail-body');
  var title = document.getElementById('detail-title');
  title.textContent = '趨勢彙整 Prompt（貼到 AI 對話使用）';
  body.innerHTML = '<div class="modal-loading">產生中…</div>';
  modal.style.display = 'flex';
  var el = body.querySelector('.modal-loading');
  await ntrFetchBodies(function (d, t) {
    if (el) el.textContent = '抓取內文 ' + d + '／' + t + '…';
  });
  ntrRender();   // 內文抓回來的同時補上精確時間與標籤，清單要跟著更新
  if (el) el.textContent = '組裝 prompt…';
  var prompt = ntrBuildPrompt();
  body.innerHTML =
    '<div style="display:flex;gap:10px;margin-bottom:10px">' +
      '<button class="btn-query" onclick="copyNewsPrompt()">📋 複製全文</button>' +
      '<button class="btn-query" onclick="dlPromptText(\'趨勢彙整\')">💾 下載文字檔</button>' +
      '<span id="news-copy-msg" style="font-size:13px;color:var(--text2);align-self:center"></span>' +
    '</div>' +
    '<textarea id="news-prompt-text" class="news-prompt-ta" readonly></textarea>';
  document.getElementById('news-prompt-text').value = prompt;
}
