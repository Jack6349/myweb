// 股利總管 Web — 交易資訊（交易帳務：台幣交割 / 今日委託與成交彙整）
// 上左：settlements（T/T+1/T+2 應收付）；上右：order/trades（委託+成交併一列）
//
// 原本下半框還有一個「交易紀錄（已實現損益）」，2026-11-18 拿掉：
// 它的資料跟「買賣紀錄」子頁籤的賣出那一半是同一份，同一份資料兩個入口，
// 過一陣子就會想不起來該看哪一個。買賣紀錄那邊還多了買進與交割日彙總。

async function startTxinfo() {
  var errEl = document.getElementById('tx-error');
  errEl.style.display = 'none';
  if (!(await checkServer())) { errEl.style.display = 'block'; errEl.innerHTML = serverDownHtml(); return; }
  loadSettleBox();
  txEnsureDiv();          // 背景算配息，算完重畫交割框；不擋下面三個查詢
  loadOrderBox();
}
function refreshTxinfo() { loadSettleBox(); loadOrderBox(); txEnsureDiv(); }

// 跳出委託／成交提示的同時，自己刷新委託成交那一框，不必按刷新鍵。
//
// 掛在提示上而不是掛在委託事件上，有兩個原因：
// 一是時機。委託事件一推過來就查太早，券商端的委託明細還沒更新，抓回來是舊的。
//   提示那邊早就量過這件事，它收到事件後固定等 1.5 秒才查。跟著它走就不必再賭一次時間。
// 二是涵蓋。事件偶爾會漏接，提示另外有每 15 秒的保險輪詢，漏接時靠輪詢補。
//   掛在事件上就跟著一起漏，掛在提示上則兩條路都蓋到。
//
// 只在人正看著這一頁時才查：這支查詢走券商的限流佇列（任 5 秒最多 12 次），
// 不在這一頁就沒有畫面要更新，白佔名額。進這一頁本來就會重抓一次，不會漏掉。
// 去抖 300 毫秒只為了把同一次檢查吐出的好幾則提示併成一次查詢。
//
// 台幣交割不在這裡刷：成交要等券商把帳記進去，這個時間點太早，抓到的還是舊數字。
// 它跟著庫存重抓那一拍走（見 stream.js 的 refreshPositions），那時候帳已經記好了。
// 配息那一段也不在這裡重算，它自己有守門：一個工作階段只算一次、盤中不自動算。
var _txEvtTimer = null;
function txOnOrderEvent() {
  if (typeof _curView !== 'undefined' && _curView !== 'txinfo') return;
  clearTimeout(_txEvtTimer);
  _txEvtTimer = setTimeout(function () { loadOrderBox(); }, 300);
}

// 配息入帳要股利估算的結果（逐檔抓配息紀錄，約十幾秒）。
// 沒有它，台幣交割的餘額只扣不加，會比實際低。
//
// 盤中不自動算：那十幾秒會跟行情訂閱、快照搶同一條券商連線與同一份流量額度，
// 而盤中要看的是價格，不是年底還剩多少。改成按一下才算，非交易時段才自動。
// 一個工作階段只算一次：算完存在 _divEstResult，股利估算頁也直接拿去用。
var _txDivBusy = false;
async function txEnsureDiv(force) {
  if (_txDivBusy) return;
  if (!force && typeof _divEstResult !== 'undefined' && _divEstResult) return;
  if (!force && typeof _twOpen === 'function' && _twOpen()) return;   // 盤中只在按了才算
  if (typeof startDividendEst !== 'function') return;
  _txDivBusy = true;
  loadSettleBox();                      // 先把「計算中」標出來
  try { await startDividendEst(false); } catch (e) { hush('txinfo', e); }
  _txDivBusy = false;
  loadSettleBox();
}

// ── 上左：台幣交割（券商交割 ＋ 預計進出 ＋ 配息入帳，依日期排出帳上餘額）──
// 原本只有券商那三筆。只看交割回答得了「要付多少」，回答不了「付得出來嗎」——
// 後者要有起點（帳戶餘額）、要有其他會動的錢（提領、入金、配息），而且要照日期排。
// 日期怎麼判斷「已經在餘額裡」統一寫在 acct.js 的檔頭，這裡不重複一套。
async function loadSettleBox() {
  var el = document.getElementById('tx-settle-body');
  waitBegin(el, { key: 'tx-settle', normalMs: 5000, label: '查詢台幣交割' });
  try {
    var rows = await fetchSettlements();
    _abSettle = rows || [];
    // 券商只回今天、明天、後天。餘額起點到今天之間那幾天要先補出來，
    // 不然這條餘額線從起點就是斷的（細節見 acct.js 的「過去的交割」）
    try { await abSettlePrepare(); } catch (e) { hush('txinfo', e); }
    // 把錨點之後、已經可以定案的日子折進每日剩餘總額。順序不能換：
    // 折算要讀過去那段的交割，而下面的表要讀折算後的錨點。
    try { await adEnsure(); } catch (e) { hush('txinfo', e); }
    var sp = splitSettlements(rows || []);
    var f = abFlow(rows || []);
    var bal = f.start, abDay = abAtDay();
    var today = _divTwDate().iso;

    // 兩張表分開算，界線是發放日到了沒有，不是「是不是配息」。
    //
    // 還沒發的配息不能併進餘額線：金額與發放日都還可能變，而且錢還沒到手。
    // 混成一條線的話，「付得出來嗎」會被還沒到手的錢蓋過去——
    // 帳上只剩 5 萬、明天要付 20 萬，但下個月有 30 萬配息，合計線看起來很健康。
    //
    // 已經發的就不是預估了，那筆錢已經在銀行帳戶裡，不放進餘額線反而是錯的。
    // 原本整個配息都排除在餘額之外，於是發放日當天不加、隔天被當成過去式丟掉，
    // 那筆錢從頭到尾沒有任何一欄認列（2026-11-25 的 00984D 就是這樣消失的）。
    var today = _divTwDate().iso;
    var stl = f.rows.filter(function (x) { return x.kind !== 'div' || x.d <= today; });
    var div = f.rows.filter(function (x) { return x.kind === 'div' && x.d > today; });

    // 日期還沒到的餘額是推算，用暗色；錢真的動了才轉亮
    // 配息在發放日當天就匯進來，所以發放日到了就算已經發生，不必等到隔天
    var happened = function (x) {
      if (x.kind === 'settle') return settleIsPaid(x.ref, sp.today);
      if (x.kind === 'div') return x.d <= today;
      return x.d < today;
    };
    var balCell = function (v, fut, tip) {
      if (v == null) return '<td class="num tx-bal"><span class="dm-dim">—</span></td>';
      var cls = (v < 0 ? 'tx-bal-neg' : (fut ? 'tx-fut' : ''));
      return '<td class="num tx-bal"><span class="' + cls + '"'
        + (v < 0 ? ' title="這一天之後帳上不夠，要先入金"' : (tip ? ' title="' + tip + '"' : ''))
        + '>' + abMoney(v) + '</span></td>';
    };
    var amtCell = function (v) {
      return '<td class="num ' + (v > 0 ? 'up' : (v < 0 ? 'down' : '')) + '">' + abSigned(v) + '</td>';
    };

    // ── 表一：帳戶餘額 → 交割與自訂進出 ──
    var html = '<table class="tx-settle-table"><thead><tr><th>日期</th><th>項目</th>'
      + '<th class="num">金額</th>'
      + '<th class="num" title="算交割、你自己排的進出，以及已經發放的配息。'
      + '這一欄回答的是「付得出來嗎」，所以還沒發的配息不算進去，那些排在下面那張表">餘額</th>'
      + '<th></th></tr></thead><tbody>';
    // 這一列是整條線的錨點。它是哪一天的、可不可以當真，要寫在臉上：
    // 「已確認」是使用者對過銀行的真實數字，什麼都含；
    // 「系統算的」是前一天加上當天交割推出來的，只含交割。兩者差很多。
    var anc = (typeof adAnchor === 'function') ? adAnchor() : null;
    var ancD = anc ? anc.d : abDay;
    var ancTag = anc
      ? (anc.ok
          ? '<span class="tx-st tx-st-ok" title="你對過銀行之後填的真實數字。'
            + '這個數字什麼都含：交割、配息、你自己的提領與入金。推算從這裡開始，不再往前推。">已確認</span>'
          : '<span class="tx-st" title="交割的部分是前一天的餘額加上當天的交割推出來的，'
            + '券商給的數字；日期比它早的入金與已入帳配息也折進來了'
            + ((f && f.folded) ? '（這次折進 ' + abMoney(f.folded) + '）' : '')
            + '，所以這個數字應該跟你的銀行餘額相符。'
            + '可能的誤差來源只有配息：那是估的，差了就自己排一筆進出調整。'
            + '想讓它變成確認過的，按這一列右邊的「確認」，把銀行的實際餘額填進來。">系統算的</span>')
      : '<span class="tx-st">起點</span>';
    // 確認鈕寫的是「今天」（十點前算前一天），不是錨點那一天：
    // 使用者按它的時候看的是現在的銀行餘額，而錨點可能是好幾天前。
    var cfD = (typeof adConfirmDay === 'function') ? adConfirmDay() : '';
    var cfOk = !!(cfD && adList().some(function (x) { return x.d === cfD && x.ok; }));
    html += '<tr class="tx-cf-start"><td>' + (ancD ? ancD.slice(5).replace('-', '/') : '—') + '</td>'
      + '<td>' + (anc ? '剩餘帳戶總額' : '帳戶餘額') + ancTag + '</td><td class="num"></td>'
      + '<td class="num tx-bal ad-amt">' + (bal == null ? '<span class="dm-dim">未填</span>' : abMoney(bal)) + '</td>'
      // 沒有任何紀錄時也要畫這顆鈕：帳戶餘額的入口只剩這一個，不畫就沒地方填第一筆。
      + '<td class="tx-cf-act">' + adBtnHtml(cfD, cfOk, bal) + '</td></tr>';

    // 交割那一邊自己從錨點重算一次，不沿用合併後的餘額。
    //
    // 金額是 0 的交割日不佔一列：那一列沒有任何資訊，而它每天都有兩筆（T+1、T+2），
    // 等於永遠有兩列在洗版。改成收在表格下面一句話，日期仍然寫出來，
    // 不然看起來會像那兩天沒查到資料。
    var runS = bal;
    var zeroDays = [];
    stl = stl.filter(function (x) {
      if (x.kind !== 'settle' || x.amt !== 0) return true;
      zeroDays.push((x.d || '').slice(5).replace('-', '/'));
      return false;
    });
    if (!stl.length) {
      html += '<tr><td colspan="5" class="tx-cf-none">沒有待交割，也沒有排定的進出</td></tr>';
    }
    stl.forEach(function (x) {
      if (runS != null) runS += x.amt;
      var due = x.kind === 'settle' && settleIsDueToday(x.ref, sp.today);
      var paid = x.kind === 'settle' && settleIsPaid(x.ref, sp.today);
      var tag = x.kind === 'plan' ? '<span class="tx-kind k-plan">自訂</span>'
        : (x.kind === 'div' ? '<span class="tx-kind k-div">配息</span>'
                            : '<span class="tx-kind k-stl">交割</span>');
      // 日期比起點早卻仍然要算：起點是「系統算的」，它只含交割，沒有這一筆。
      if (x.preAnc) {
        tag += '<span class="tx-src" title="這一天比上面那個起點早，但起點是系統算的，'
          + '只含交割、不含你自己排的進出，所以這筆還沒被算進去，要在這裡補。'
          + '去總覽把銀行的實際餘額填進來、確認過之後，它就會折進起點，這一列也會消失。">起點未含</span>';
      }
      // 已扣款但仍列出：它不在輸入當時的餘額裡（餘額是更早填的），所以照樣要扣
      // 這一列的金額從哪裡來。券商只回今天、明天、後天，更早的是自己補的，
      // 補的方式有兩種，可信度不同，不能混在一起看起來都像券商講的。
      var src = '';
      if (x.src === 'rebuild') {
        src = '<span class="tx-src" title="券商已經不回這一天了。金額是從兩個交易日前的建倉明細'
          + '重建的：買進金額加回該批已領的配息，再減掉當天賣出的淨收入。'
          + '四個日子對過券商與銀行對帳單都吻合。補不到的只有一種：那天買的已經整批賣掉或出借，'
          + '明細裡找不到。">由明細重建</span>';
      } else if (x.src === 'broker') {
        src = '<span class="tx-src" title="券商已經不回這一天了，這是更早之前抓到時存下來的數字，'
          + '由券商自己算出。">先前的紀錄</span>';
      } else if (x.src === 'zero') {
        src = '<span class="tx-src" title="這幾天在建倉明細與已實現損益裡都找不到任何進出，當作 0：'
          + (x.days || []).join('、')
          + '。唯一會漏的情況是那天買的已經整批賣掉或出借。">' + (x.days || []).length + ' 天</span>';
      }
      var pill = paid ? '<span class="tx-paid">已扣款</span>'
        : (due ? '<span class="tx-due">今日 ' + SETTLE_PAID_HOUR + ':00</span>' : '');
      // 配息這一列講兩件事：錢已經到了，還有這個數字已經扣過匯費
      if (x.kind === 'div') {
        pill = (x.d === today ? '<span class="tx-due">今日入帳</span>'
                              : '<span class="tx-paid">已入帳</span>')
          + '<span class="tx-src" title="股務代理匯款時每一檔每一次扣 ' + AB_DIV_FEE
          + ' 元。這一欄寫的是扣完之後實際進帳戶的錢：配息 '
          + (x.gross == null ? '—' : abMoney(x.gross)) + ' － ' + AB_DIV_FEE + ' 元。'
          + '股利估算那一頁寫的是毛額，兩邊差的就是這筆費用。">已扣匯費</span>';
      }
      html += '<tr class="' + (x.kind === 'plan' ? 'tx-cf-plan' : (due ? 'tx-settle-due' : '')) + '">'
        + '<td class="tx-sd">' + (x.d || '').slice(5).replace('-', '/') + '</td>'
        + '<td>' + tag + x.label + pill + src + '</td>'
        + amtCell(x.amt)
        + balCell(runS, !happened(x), !happened(x) ? '日期還沒到，這是推算' : '')
        + '<td class="tx-cf-act">' + (x.kind === 'plan'
            ? '<button class="swap-mini" title="刪除這筆" onclick="apDel(\'' + x.id + '\').then(abRefreshViews)">✕</button>'
            : '') + '</td></tr>';
    });
    var tot = sp.pending;
    html += '<tr class="tx-settle-total"><td></td><td>交割走完</td>'
      + '<td class="num ' + (tot > 0 ? 'up' : (tot < 0 ? 'down' : '')) + '">'
      + (tot === 0 ? '0' : tot.toLocaleString('zh-TW')) + '</td>'
      + balCell(runS, true, '全部交割與排定的進出走完之後') + '<td></td></tr></tbody></table>';
    if (zeroDays.length) {
      html += '<div class="tx-zero nb-keep">' + zeroDays.join('、')
        + ' 沒有待交割<span class="tx-zero-x">（查過了，金額是 0，不是沒查到）</span></div>';
    }
    if (typeof adHistHtml === 'function') html += adHistHtml();

    // ── 表二：還沒發的配息（預估，不併進上面那條線）──
    var runD = 0;
    html += '<div class="tx-sec">還沒發的配息<span class="tx-sec-n">預估，另外算；'
      + '已經發的在上面那條餘額線裡。金額都已扣掉每筆 ' + AB_DIV_FEE + ' 元匯費</span></div>';
    if (!f.hasDiv) {
      html += '<div class="tx-cf-none tx-sec-b">'
        + (_txDivBusy ? '計算中…'
            : ((typeof _twOpen === 'function' && _twOpen())
                ? '盤中不自動算，見下方說明'
                : '這次沒算出來')) + '</div>';
    } else if (!div.length) {
      html += '<div class="tx-cf-none tx-sec-b">今年剩下的發放日都過了</div>';
    } else {
      html += '<table class="tx-settle-table"><tbody>';
      div.forEach(function (x) {
        runD += x.amt;
        html += '<tr><td class="tx-sd">' + (x.d || '').slice(5).replace('-', '/') + '</td>'
          + '<td><span class="tx-kind k-div">配息</span>' + x.label + '</td>'
          + amtCell(x.amt)
          + '<td class="num tx-bal"><span class="' + (x.d < today ? '' : 'tx-fut') + '">'
          + abMoney(runD) + '</span></td><td class="tx-cf-act"></td></tr>';
      });
      html += '<tr class="tx-settle-total"><td></td><td>今年剩下合計</td>'
        + amtCell(runD) + '<td class="num tx-bal"></td><td></td></tr></tbody></table>';
    }
    // 跟自訂進出撞在一起、因此沒有列入的配息。略過是對的，但不能讓它無聲無息
    var skip = (typeof abDivSkipped === 'function') ? abDivSkipped() : [];
    if (skip.length) {
      html += '<div class="tx-cf-none tx-sec-b">'
        + skip.map(function (k) { return k.d.slice(5).replace('-', '/') + ' ' + k.code; }).join('、')
        + ' 的配息沒有列入：同一天你自己排了一筆自訂進出，備註裡提到這一檔，'
        + '估算再加一次會算兩次。自訂那筆如果沒有含配息，把備註裡的代號拿掉就會恢復。</div>';
    }

    // ── 兩邊合起來：要看「年底會有多少」才用這個數字 ──
    if (bal != null) {
      var both = (runS == null ? null : runS + runD);
      html += '<div class="tx-both">兩邊合起來 <b class="' + (both != null && both < 0 ? 'tx-bal-neg' : 'tx-fut') + '">'
        + abMoney(both) + '</b><span class="tx-both-n">交割走完 ' + abMoney(runS)
        + (runD ? ' ＋ 還沒發的配息 ' + abMoney(runD) : '') + '</span></div>';
    }

    // ── 預計進出紀錄 ──
    //
    // 這一區跟交割是兩件事。交割券商有存檔，畫面上刪掉也查得回來；
    // 預計進出只有使用者自己記，所以不提供刪除。記錯了補一筆相反的，帳才留得出軌跡。
    var ps = (typeof apSettled === 'function') ? apSettled() : [];
    if (ps.length) {
      // 狀態欄問的是「這一筆還在不在餘額裡」。答案只看日期：
      // 比餘額起點早的已經折進那個數字，不再單獨算一次；其餘都在算。
      // 分界是「最後一筆確認過的」，不是最後一筆錨點：系統算的那種只含交割
      var anc = (typeof adLastOk === 'function' && adLastOk()) ? adLastOk().d : '';
      html += '<details class="nbox ad-hist"><summary>預計進出紀錄　' + ps.length + ' 筆</summary>'
        + '<table class="tx-settle-table ad-htable"><thead><tr><th>日期</th><th>說明</th>'
        + '<th class="num">金額</th><th>計入</th></tr></thead><tbody>';
      ps.forEach(function (p) {
        var folded = anc && p.date && p.date <= anc;
        html += '<tr><td>' + p.date.slice(5).replace('-', '/') + '</td>'
          + '<td>' + (p.memo || ((p.amt || 0) < 0 ? '提領' : '入金')) + '</td>'
          + '<td class="num ' + ((p.amt || 0) > 0 ? 'up' : 'down') + '">' + abSigned(p.amt) + '</td>'
          + '<td>' + (folded
              ? '<span class="tx-st" title="這一天不晚於你對過銀行、確認過的那一天 ' + anc
                + '，那個數字是對過銀行的，裡面已經有這筆錢，不再單獨算一次。">已折進起點</span>'
              : '<span class="tx-st tx-st-ok" title="已經算在餘額裡。金額有變就補一筆相反的。">計入中</span>')
          + '</td></tr>';
      });
      html += '</tbody></table></details>';
    }

    // ── 新增一筆預計進出 ──
    html += '<div class="tx-add"><span class="tx-add-t">預計進出</span>'
      + '<input id="ap-d" class="ap-in ap-date" type="date" value="' + today + '" title="發生日期" oninput="apDateHint()" onchange="apDateHint()">'
      + '<input id="ap-a" class="ap-in ap-amt" type="text" inputmode="numeric" placeholder="金額" '
      + 'title="負數＝提領、轉出；正數＝入金、轉入" onkeydown="if(event.key===\'Enter\')apAddFromForm()">'
      + '<input id="ap-m" class="ap-in ap-memo" type="text" placeholder="說明（選填）" '
      + 'onkeydown="if(event.key===\'Enter\')apAddFromForm()">'
      + '<button class="btn-query" onclick="apAddFromForm()">＋ 加入</button>'
      + '<span id="ap-msg" class="wt-dim"></span>'
      + '<span id="ap-hint" class="ap-hint"></span></div>';

    html += '<div class="detail-note nb">金額負數＝付出（銀行扣款、提領），正數＝收到（應收、入金、配息）。'
      + '<br><b>比餘額起點晚、比今天早的那幾天</b>：券商的交割介面只回今天、明天、後天，'
      + '沒有日期參數可以往回查，所以中間那幾天要自己補，補完才接得上餘額。'
      + '有兩種補法，列上會標出來。標「先前的紀錄」是更早開這一頁時抓到並存下來的，'
      + '由券商自己算，最準。標「由明細重建」是從建倉明細反推的：'
      + '兩個交易日前那天的買進金額，加回那批已經領到的配息，再減掉當天賣出的淨收入。'
      + '加回配息這一步不能省，券商在明細裡記的是扣掉配息之後的淨額，不是當初付出去的錢。'
      + '實測四個日子（成交 11/10、11/12、11/13、11/16）對券商與銀行對帳單都分毫不差。'
      + '重建唯一補不到的是「那天買的到今天已經整批賣掉或出借」，那種批次不在明細裡；'
      + '賣出那邊不會漏，已實現損益查得到日期區間。完全查不到進出的日子當作 0，但照樣排一列。'
      + '<br><b>為什麼分成兩張</b>：交割是已經成立的應付，那筆錢一定會在那天離開帳戶；'
      + '配息是預估收入，金額與發放日都還可能變，而且要到那天才真的入帳。'
      + '合成一條線會讓「付得出來嗎」被還沒到手的錢蓋過去——'
      + '帳上剩 5 萬、明天要付 20 萬，但下個月有 30 萬配息，合計線看起來很健康。'
      + '上面那張回答「付得出來嗎」，下面那張回答「還會進來多少」。'
      + '<br><b>暗色的餘額</b>：日期還沒到，那是推算。錢真的動了之後才轉亮。'
      + '扣款門檻是交割日當天 ' + SETTLE_PAID_HOUR + ':00（銀行營業時間）。'
      + (sp.dueRows.length
          ? '<b>今日 ' + SETTLE_PAID_HOUR + ':00 待交割 ' + sp.dueToday.toLocaleString('zh-TW') + '</b>，'
            + '過了就會從「合計待交割」移出。'
          : '')
      + '<br><b>餘額欄怎麼算</b>：第一列是<b>每日剩餘總額</b>裡最新的那一筆，往後只加減那一天之後才會動的錢。'
      + (bal == null
          ? '目前<b>未填</b>，所以整欄是「—」。券商 API 給得出交割應收付，給不出銀行帳戶裡有多少錢，那兩件事在不同機構。'
          : '（' + bal.toLocaleString('zh-TW') + (ancD ? '，' + ancD : '') + '）。')
      + '<br><b>那一列的兩種狀態差很多</b>：標<b>已確認</b>的是你對過銀行之後填進來的真實數字，'
      + '什麼都含，交割、配息、你自己的提領與入金都在裡面。'
      + '標<b>系統算的</b>是前一天的總額加上當天的交割推出來的，<b>只含交割</b>，'
      + '不含配息也不含帳戶調整。交割是券商給的確定數字，另外兩個是預估與計畫，都可能不發生，'
      + '混進同一個叫「總額」的數字裡就再也分不出哪一部分能當真。'
      + '<br>要讓它變成已確認，按第一列右邊的「確認」，把銀行的實際餘額填進來。'
      + '十點前填的算前一天收盤，因為當天的交割還沒扣。'
      + '<br><b>為什麼要有這一筆</b>：券商的交割介面只回今天、明天、後天，中間的日子要自己補，'
      + '其中一種補法是從建倉明細反推，而反推有一個補不起來的洞——那天買的標的如果到今天已經整批出清，'
      + '持倉清單裡沒有它，建倉明細就查不到。2026-11-18 實測，過去一年有賣出紀錄的 9 檔裡有 6 檔已經不在持倉清單上。'
      + '每日剩餘總額把這個洞擋在當天，不讓它跨日累積。'
      + '<br><b>它不能告訴你什麼</b>：沒開這一頁的日子不會有紀錄，下次開頁時一次補算，'
      + '補算用的就是上面那個會漏的反推。確認一次就等於把鏈條剪斷一次，'
      + '從來不確認的話，這一列會一路往前推到你最初手填的那一天，跟以前一樣。'
      + '<br><b>配息</b>：發放日到了的直接併進上面那條餘額線，錢已經在帳戶裡，不算預估；'
      + '還沒發的排在下面那張表，下單視窗與提醒的「帳上不夠」都<b>不含</b>那一邊，理由同上。'
      + '分界是你最後一次按過確認的那一天，不是錨點——系統算的錨點只含交割，裡面沒有配息，'
      + '拿它當分界會讓已經入帳的配息從帳上消失。'
      + '<br><b>金額扣過匯費</b>：股務代理匯款時每一檔每一次扣 ' + AB_DIV_FEE
      + ' 元，這一頁寫的是扣完之後實際進帳戶的錢。股利估算那一頁寫的是毛額，'
      + '要跟股利憑單對得起來，兩邊差的就是這筆費用。'
      + (f.hasDiv ? '取自股利估算的月度結果（可領張數已依建倉明細判定）。'
                  : (_txDivBusy
                      ? '<b>計算中</b>——逐檔抓配息紀錄約十幾秒，好了會自動補進上面的表。'
                      : ((typeof _twOpen === 'function' && _twOpen())
                          ? '<b>盤中不自動算</b>——那十幾秒會跟行情搶同一條券商連線與流量額度，'
                            + '而盤中要看的是價格。要看配息按一下，收盤後進這一頁會自動算。'
                            + '<button class="btn-query" onclick="txLoadDiv()">現在算</button>'
                          : '<b>未計入</b>——這次自動載入沒成功（通常是資料來源沒回應）。'
                            + '<button class="btn-query" onclick="txLoadDiv()">重試</button>')))
      + '<br><b>預計進出</b>：提領、入金這類券商看不到的動帳，自己排進來。'
      + '排了就算進餘額，過了日期也一樣 —— 錢是你自己排的，排了就是會發生。'
      + '<br><b>金額有變或根本沒發生，補一筆相反的。</b>這一區不提供刪除：'
      + '這些錢只有你自己記，交割那邊券商有存檔，這邊沒有，留著相反的那一筆才看得出當初排過什麼。'
      + '<br><b>確認一天的總額之後，那天以前的就不再單獨算</b>：你對過銀行填進來的數字裡'
      + '本來就含那些錢，再加一次就是算兩遍。紀錄裡會標成「已折進起點」。</div>';
    el.innerHTML = html;
    apDateHint();
  } catch (e) { el.innerHTML = '<div class="modal-loading">查詢失敗：' + e.message + '</div>'; }
}

// 新增那一列的即時提示。
//
// 為什麼需要：日期不晚於已確認的起點時，這一筆會被當成「那個數字裡已經有了」，
// 不單獨計算。畫面上的結果是存進去了、紀錄多一列、總額一動也不動，
// 看起來跟沒存成功一模一樣。而且新增那一列的日期預設是今天，
// 只要今天已經確認過餘額，當天每一筆都會落在這個狀況裡。
// 2026-12-07 實例：使用者填 12/06 沒反應，改成 12/07 還是沒反應，以為壞了。
//
// 用金色不用紅色：紅在這個站一律是漲跌，拿來標狀態會跟金額的顏色打架。
function apDateHint() {
  var el = document.getElementById('ap-hint');
  if (!el) return;
  var inp = document.getElementById('ap-d');
  var v = inp ? inp.value : '';
  var anc = (typeof adLastOk === 'function' && adLastOk()) ? adLastOk().d : '';
  if (!v || !anc || v > anc) { el.textContent = ''; el.removeAttribute('title'); return; }
  var md = function (x) { return x.slice(5).replace('-', '/'); };
  var nl = String.fromCharCode(10);
  var next = new Date(Date.parse(anc) + 86400000).toISOString().slice(0, 10);
  el.textContent = '這一天不晚於已確認的起點 ' + md(anc) + '，加了不會改變總額';
  el.setAttribute('title',
    '起點 ' + anc + ' 是你對過銀行、按過確認的數字，那天以前的提領與入金本來就在裡面，'
    + '再算一次就是算兩遍，所以這一筆會標成「已折進起點」。' + nl
    + '要讓它算進餘額：日期改成 ' + md(next) + ' 以後。' + nl
    + '如果錢其實是在你確認之後才動的，那是起點本身過期了：按第一列右邊的「改」，'
    + '把銀行現在的實際餘額重新填一次。');
}
// 手動算一次：盤中的唯一入口，也是非交易時段自動載入失敗後的重試
async function txLoadDiv() {
  if (typeof _divEstResult !== 'undefined') _divEstResult = null;
  await txEnsureDiv(true);
}
async function apAddFromForm() {
  var d = document.getElementById('ap-d'), a = document.getElementById('ap-a'), m = document.getElementById('ap-m');
  var msg = document.getElementById('ap-msg');
  var raw = String(a.value || '').replace(/[,\s元]/g, '');
  var v = raw === '' ? null : Number(raw);
  if (!d.value) { if (msg) msg.textContent = '要先選日期'; return; }
  if (v == null || !isFinite(v) || v === 0) { if (msg) msg.textContent = '金額要是數字，負數＝提領、正數＝入金'; return; }
  await apAdd(d.value, v, String(m.value || '').trim());
  loadSettleBox();
}

// ── 上右：今日委託與成交彙整 ──
function _hms(ts) {
  if (!ts) return '';
  var d = new Date(ts * 1000);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
}
// 狀態膠囊：失敗訊息與取消張數皆併入狀態呈現
function _stPill(t) {
  var s = t.status || {}, st = s.status || '', dq = s.deal_quantity || 0, cq = s.cancel_quantity || 0, oq = (t.order || {}).quantity || 0;
  if (st === 'Filled') return '<span class="st-pill st-ok">全部成交</span>';
  if (st === 'PartFilled' || st === 'Filling') return '<span class="st-pill st-part">部分成交 ' + dq + '/' + oq + '</span>';
  if (st === 'Cancelled') return '<span class="st-pill st-cancel">已取消' + (cq ? ' ' + cq : '') + (dq ? '（成交' + dq + '）' : '') + '</span>';
  if (st === 'Failed') {
    var msg = (s.msg || '').trim();
    return '<span class="st-pill st-fail" title="' + msg.replace(/"/g, '&quot;') + '">失敗' + (msg ? '：' + (msg.length > 12 ? msg.slice(0, 12) + '…' : msg) : '') + '</span>';
  }
  return '<span class="st-pill st-wait">委託中</span>'; // PendingSubmit / PreSubmitted / Submitted
}
// 有效委託價：在券商 App 改價後，order.price 仍是原始價，新價在 status.modified_price。
// 實測 2026-10-15 的 00988B：order.price 19.07、status.modified_price 19.06，兩者並存。
// 排隊推估要比對價位、損益要用成交對照價，全部都該用改價後的那個。
function _txPx(t) {
  var s = t.status || {}, o = t.order || {};
  return (s.modified_price > 0) ? +s.modified_price : +(o.price || 0);
}
function _txModified(t) {
  var s = t.status || {}, o = t.order || {};
  return (s.modified_price > 0 && +s.modified_price !== +(o.price || 0)) ? +(o.price || 0) : null;
}

// ── 委託排隊前方張數（推估）──
// 交易所與券商都不揭露排隊序位，只能用逐筆成交回推：
//   1) 取委託時間之後第一筆成交，讀當下同價位的委賣（賣單）／委買（買單）總量，扣掉自己未成交張數＝掛單當下前方張數
//   2) 之後累加「成交價＝委託價」的成交量，視為前方隊伍被消化的部分
//   3) 前方張數 − 已消化＝目前推估；已有部分成交代表前面清空，直接回 0
// 誤差：前方有人取消看不到（估計偏高）；委託到第一筆成交之間的變化算在前方；委託價非當時最佳一檔時無法估計。
var _txTicks = {};   // code → 當次查詢的逐筆成交（每次重新整理清空）
async function _txTicksOf(code) {
  if (_txTicks[code] !== undefined) return _txTicks[code];
  try {
    var day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    var r = await fetch('/api/v1/data/ticks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contract: { security_type: 'STK', exchange: ((typeof _contracts !== 'undefined' && _contracts[code]) || {}).exchange || 'TSE', code: code }, date: day })
    });
    _txTicks[code] = r.ok ? await r.json() : null;
  } catch (e) { _txTicks[code] = null; }
  return _txTicks[code];
}
function _txLive(t) {
  var st = (t.status || {}).status || '';
  return st === 'PendingSubmit' || st === 'PreSubmitted' || st === 'Submitted' || st === 'PartFilled' || st === 'Filling';
}
// all＝今日全部委託，用來找「同代號同買賣同價位、比本筆更早且仍未成交」的自己人：
// 基準的價位總量把它們也算在裡面，不扣掉會高估前方張數（同一價位分批掛單時特別明顯）。
function _txOwnEarlier(t, all) {
  var o = t.order || {}, s = t.status || {}, code = (t.contract || {}).code || '';
  var sum = 0;
  (all || []).forEach(function (x) {
    if (x === t || !_txLive(x)) return;
    var xo = x.order || {}, xs = x.status || {};
    if ((x.contract || {}).code !== code || xo.action !== o.action || _txPx(x) !== _txPx(t)) return;
    if ((xs.order_ts || 0) > (s.order_ts || 0)) return;            // 晚於本筆 → 排在後面，不算前方
    sum += (xo.quantity || 0) - (xs.deal_quantity || 0);
  });
  return sum;
}
async function _txAhead(t, all) {
  var o = t.order || {}, s = t.status || {}, code = (t.contract || {}).code || '';
  var left = (o.quantity || 0) - (s.deal_quantity || 0);
  if (!_txLive(t) || left <= 0) return null;                                  // 已成交／取消／失敗
  if (o.order_lot && o.order_lot !== 'Common') return { na: '盤中零股另一本委託簿，無法用逐筆五檔推估' };
  if (s.deal_quantity > 0) return { ahead: 0, note: '已有部分成交，前方已清空' };
  var j = await _txTicksOf(code);
  var dt = j && j.datetime;
  if (!dt || !dt.length) return { na: '今日尚無逐筆成交資料' };
  var hm = new Date((s.order_ts || 0) * 1000 + 8 * 3600000).toISOString().slice(11, 19);
  var base = -1;
  for (var i = 0; i < dt.length; i++) { if (String(dt[i]).slice(11, 19) >= hm) { base = i; break; } }
  if (base < 0) return { na: '委託後尚無成交，無法取基準' };
  var buy = o.action === 'Buy';
  var lvlP = buy ? j.bid_price : j.ask_price, lvlV = buy ? j.bid_volume : j.ask_volume;
  if (+lvlP[base] !== _txPx(t)) return { na: '委託價非當時最佳一檔（逐筆只揭示最佳檔），無法估計' };
  var atOrder = lvlV[base];
  var own = _txOwnEarlier(t, all);                                 // 自己較早、同價位未成交的張數（仍排在前面，但標示出來）
  var ahead0 = Math.max(0, atOrder - left);
  var used = 0;
  for (var k = base; k < dt.length; k++) { if (+j.close[k] === _txPx(t)) used += j.volume[k]; }
  var lastLvl = null;
  for (var m = dt.length - 1; m >= 0; m--) { if (+lvlP[m] === _txPx(t)) { lastLvl = { t: String(dt[m]).slice(11, 19), v: lvlV[m] }; break; } }
  return { ahead: Math.max(0, ahead0 - used), ahead0: ahead0, used: used, atOrder: atOrder, own: own,
    baseT: String(dt[base]).slice(11, 19), lastLvl: lastLvl };
}
// 顏色分級：越少越快輪到 → 綠；中等 → 黃；很多 → 紅
function _txAheadCls(n) { return n <= 100 ? 'tx-ahead-low' : (n <= 500 ? 'tx-ahead-mid' : 'tx-ahead-high'); }
function _txAheadHtml(a) {
  if (!a) return '<span class="tx-dim">—</span>';
  if (a.na) return '<span class="tx-dim" title="' + a.na + '">無法估計</span>';
  var tip = a.note ? a.note :
    ('掛單當下（' + a.baseT + '）同價位 ' + a.atOrder + ' 張，扣掉自己這筆 ' + (a.atOrder - a.ahead0) + ' 張 → 前方 ' + a.ahead0 + ' 張\n' +
     (a.own ? '其中同價位還有你自己較早的委託 ' + a.own + ' 張\n' : '') +
     '委託後該價位已成交 ' + a.used + ' 張 → 目前前方約 ' + a.ahead + ' 張' +
     (a.lastLvl ? '\n最新（' + a.lastLvl.t + '）該價位總量 ' + a.lastLvl.v + ' 張（含排在你後面的）' : '') +
     '\n推估值：前方有人取消看不到，實際可能更少');
  return '<span class="tx-ahead ' + _txAheadCls(a.ahead) + '" title="' + tip + '">' +
    (a.ahead > 0 ? '約 ' + a.ahead.toLocaleString('zh-TW') : '0') + '</span>';
}

// 沒有委託時的空畫面。開盤前要多講一句預約單，否則凌晨掛完五筆預約單走進來
// 只看到「今日無委託」，會以為單沒掛成功。
//
// 預約單真的拿不到：2026-11-07 01:03 實測，券商 App 顯示五筆預約中（00:54–00:57），
// 但 /order/trades 回空陣列、/order/order_deal_records 只有前一交易日 11/06 09:44–11:57 的 35 筆，
// 五個委託書編號在任何回應裡都出現 0 次。整份 API 也沒有預約單端點
// （stock_reserve_* 是圈存，不是預約下單）。預約單在送進交易所前只存在券商自己的系統，
// Shioaji 的委託簿還沒有這筆，要等開盤前送出才會變成一般委託。
function _txEmptyHtml() {
  var tw = new Date(Date.now() + 8 * 3600000);
  var hm = tw.getUTCHours() * 60 + tw.getUTCMinutes();
  // 台股 08:30 起接受委託，預約單在那之後才會送入委託簿 → 只在 00:00–08:30 多講這句
  var preOpen = hm < 510;
  return '<div class="modal-loading">今日無委託' +
    (preOpen ? '<div class="tx-empty-note">預約單不在此列：券商 API 不回傳預約中的委託，' +
      '要等開盤前（台股 08:30 起接受委託）送入委託簿後才會出現。</div>' : '') +
    '</div>';
}

async function loadOrderBox() {
  var el = document.getElementById('tx-order-body');
  waitBegin(el, { key: 'tx-orders', normalMs: 5000, label: '查詢今日委託與成交' });
  try {
    _txTicks = {};                                  // 每次重新整理重抓逐筆（盤中持續增加）
    var trades = await fetchOrderTrades();
    if (!trades || !trades.length) { el.innerHTML = _txEmptyHtml(); return; }
    trades.sort(function (a, b) { return ((b.status || {}).order_ts || 0) - ((a.status || {}).order_ts || 0); }); // 新→舊
    // 名稱：_contracts 要等行情引擎啟動才有，缺的代號就地查合約補進共用快取
    var needName = {};
    trades.forEach(function (t) {
      var code = (t.contract || {}).code || '';
      if (code && !(typeof _contracts !== 'undefined' && _contracts[code])) needName[code] = true;
    });
    for (var code in needName) {
      try { _contracts[code] = await fetchContract(code); } catch (e) { console.warn('[txinfo contract]', code, e); }
    }
    var buyAmt = 0, sellAmt = 0, buyOpen = 0, sellOpen = 0, sumAgg = {};
    var html = '<div class="tx-otable-wrap"><table class="tx-otable"><thead><tr>' +
      '<th class="sort-th" data-key="code" onclick="txSortCol(\'code\')">商品<span class="sort-ind">↕</span></th><th class="sort-th" data-key="side" onclick="txSortCol(\'side\')">買賣<span class="sort-ind">↕</span></th><th class="num tx-ord-h">委託</th><th class="num" title="盤中隨報價更新；漲跌幅與昨收比：紅漲、綠跌、黃平">現價</th><th class="num" title="現價 － 基準價。已成交部分的基準價是成交均價；&#10;未成交（含已取消、失敗）用委託價，標「對委託價」；&#10;部分成交兩個都列，小字那個是剩餘量。&#10;紅＝現價高於基準價（買單即尚未輪到），綠＝低於">差額</th><th class="num sort-th" data-key="pnl" onclick="txSortCol(\'pnl\')" title="買進：現值（扣賣出手續費＋交易稅）－成本（含買進手續費），同持股庫存明細的未實現損益&#10;賣出：(成交均價－現價)×股數×(1−手續費－交易稅)，正＝賣在現價之上。兩邊都扣賣出成本，同價為 0">損益<span class="sort-ind">↕</span></th><th class="num" title="這一筆如果照委託價全部成交，會扣款或入帳多少。&#10;用的是委託價與整張委託的數量，不是已成交的那一段，所以還沒成交也有數字。&#10;已取消與失敗的不會再成交，那兩種留空。&#10;費率與右邊「交割金額」同一組，都是估值。">預計交割金額</th><th class="num sort-th" data-key="stl" onclick="txSortCol(\'stl\')" title="這一筆實際會扣款或入帳多少。&#10;買進＝−成交均價×股數×(1＋買進手續費)，賣出＝＋成交均價×股數×(1−賣出手續費與交易稅)。&#10;費率與左邊「損益」同一組。這是估值，券商的正式數字在上方「台幣交割」">交割金額<span class="sort-ind">↕</span></th><th class="num" title="成交數量、成交均價；與現價的差額在現價後面那一欄">成交</th>' +
      '<th class="sort-th" data-key="status" onclick="txSortCol(\'status\')">狀態<span class="sort-ind">↕</span></th>' + '<th class="num" title="推估仍排在你前面的張數：以委託後第一筆逐筆成交的同價位總量為基準，扣掉自己並減去之後該價位的成交量">前方(張)</th>' +
      '<th>書號</th>' + '<th class="sort-th num" data-key="time" onclick="txSortCol(\'time\')">委託時間<span class="sort-ind">↕</span></th>' + '</tr></thead><tbody>';
    var aheads = await Promise.all(trades.map(function (t) { return _txAhead(t, trades).catch(function () { return null; }); }));
    trades.forEach(function (t, ti) {
      var o = t.order || {}, s = t.status || {}, code = (t.contract || {}).code || '';
      var c = (typeof _contracts !== 'undefined' && _contracts[code]) || null;
      var buy = o.action === 'Buy';
      var unit = (o.order_lot && o.order_lot !== 'Common') ? '股' : '張';
      var mult = unit === '張' ? 1000 : 1; // 成交金額換算（張→股）
      var tif = (o.order_type && o.order_type !== 'ROD') ? ' ' + o.order_type : ''; // ROD 常態不顯示
      var deals = s.deals || [];
      var dq = 0, dsum = 0;
      deals.forEach(function (d) { dq += d.quantity; dsum += d.price * d.quantity; });
      var avg = dq ? (dsum / dq) : null;
      if (buy) buyAmt += dsum * mult; else sellAmt += dsum * mult;
      // 彙總用：只收已成交的那一段，一律折算成股再累加。
      // 用張數加權的話，同一檔混到零股單就會算錯平均價。
      if (dq) {
        var sk = code + '|' + (buy ? 'B' : 'S');
        var sa = sumAgg[sk] || (sumAgg[sk] = { code: code, name: (c && c.name) || '', buy: buy, n: 0, sh: 0, amt: 0, lots: [] });
        sa.n++; sa.sh += dq * mult; sa.amt += dsum * mult;
        sa.lots.push({ avg: dsum / dq, sh: dq * mult });
      }
      // 未成交金額＝（委託量 － 已成交量）× 委託價。只計仍在簿上的委託：
      // 已取消／失敗的單也有未成交數量，但那些不會再成交，算進來等於虛報。
      // 價用 _txPx（改價後的有效價），不是 order.price。
      if (_txLive(t)) {
        var openQ = (o.quantity || 0) - (s.deal_quantity || 0);
        if (openQ > 0) {
          var openAmt = openQ * _txPx(t) * mult;
          if (buy) buyOpen += openAmt; else sellOpen += openAmt;
        }
      }
      var dealTitle = deals.length > 1 ? deals.map(function (d) {
        return d.quantity + unit + ' ' + d.price.toFixed(2) + ' ' + _hms(d.ts);
      }).join('　') : '';
      html += '<tr data-code="' + code + '" data-side="' + (buy ? 0 : 1) + '" data-st="' + _txStRank(t) + '" data-ts="' + (s.order_ts || 0) + '">' +
        '<td><span class="tx-ocode">' + code + '</span><span class="tx-oname">' + ((c && c.name) || '') + '</span></td>' +
        '<td class="' + (buy ? 'up' : 'down') + '">' + (buy ? '買進' : '賣出') + '</td>' +
        '<td class="num tx-ord">' + o.quantity + unit + '<span class="tx-gap"></span>' + _txPx(t).toFixed(2) +
          (_txModified(t) != null
            ? '<span class="tx-oldpx" title="原始委託價 ' + _txModified(t).toFixed(2) + '，已改價">原 ' +
              _txModified(t).toFixed(2) + '</span>'
            : '') +
          (tif ? '<span class="tx-tif">' + tif.trim() + '</span>' : '') + '</td>' +
        '<td class="num tx-px" data-code="' + code + '">' + _txPxHtml(code) + '</td>' +
        '<td class="num tx-ddcell">' + _txDdCell(t, code, avg, dq) + '</td>' +
        '<td class="num tx-pnl"' + (dq ? ' data-code="' + code + '" data-avg="' + avg + '" data-sh="' + (dq * mult) + '" data-side="' + (buy ? 'B' : 'S') + '"' : '') + '>' +
          (dq ? _txPnlHtml(code, avg, dq * mult, buy) : '<span class="swap-dim">—</span>') + '</td>' +
        '<td class="num tx-estl">' + _txEstHtml(t) + '</td>' +
        '<td class="num tx-stl"' + (dq ? ' data-stl="' + _txSettleVal(avg, dq * mult, buy) + '"' : '') + '>' +
          (dq ? _txSettleHtml(avg, dq * mult, buy) : '<span class="swap-dim">—</span>') + '</td>' +
        '<td class="num"' + (dealTitle ? ' title="' + dealTitle + '"' : '') + '>' +
          (dq ? '<span class="tx-deal">' + dq + unit + '<span class="tx-gap"></span>' + avg.toFixed(2) + '</span>' +
            (deals.length > 1 ? '<span class="tx-dealn">分 ' + deals.length + ' 筆</span>' : '') : '—') + '</td>' +
        '<td>' + _stPill(t) + '</td>' +
        '<td class="num">' + _txAheadHtml(aheads[ti]) + '</td>' +
        '<td class="tx-dseq">' + ((o.ordno || '').trim() || '—') + '</td>' +
        '<td class="num">' + _hms(s.order_ts) + '</td></tr>';
    });
    html += '</tbody></table></div>' + _txSumTableHtml(sumAgg);
    el.innerHTML = html;
    _txApplySort();
    _txPxStart();
    // 標題右側：今日買進/賣出/合計成交金額（合計＝賣出−買進；正紅負綠，與交割應收付一致）
    var sumEl = document.getElementById('tx-order-sum');
    if (sumEl) {
      var net = sellAmt - buyAmt;
      var ncls = net > 0 ? 'up' : (net < 0 ? 'down' : '');
      sumEl.innerHTML = '買進 <span class="up">' + Math.round(buyAmt).toLocaleString('zh-TW') + '</span>' +
        '｜賣出 <span class="down">' + Math.round(sellAmt).toLocaleString('zh-TW') + '</span>' +
        '｜合計 <span class="' + ncls + '">' + (net > 0 ? '+' : '') + Math.round(net).toLocaleString('zh-TW') + '</span>' +
        '｜損益 <span id="tx-pnl-sum" title="下方各筆「損益」加總（買賣皆已扣手續費與交易稅），隨現價更新">' + _txPnlSumHtml() + '</span>' +
        // 未成交：還掛在簿上、尚未成交的部分。ROD 當日有效，收盤後一律是 0，
        // 所以沒有未成交時整段不顯示，避免盤後每天都掛一行 0。
        ((buyOpen || sellOpen)
          ? '　<span class="tx-open-sum" title="仍掛在委託簿上、尚未成交的部分：（委託量 － 已成交量）× 委託價。' +
            '已取消與失敗的單不計。買進＝若全部成交要付出的金額，賣出＝可收到的金額（皆未扣手續費與交易稅）。' +
            'ROD 當日有效，收盤後會歸零">未成交 買 <b class="up">' + Math.round(buyOpen).toLocaleString('zh-TW') +
            '</b>｜賣 <b class="down">' + Math.round(sellOpen).toLocaleString('zh-TW') + '</b></span>'
          : '');
    }
  } catch (e) { el.innerHTML = '<div class="modal-loading">查詢失敗：' + e.message + '</div>'; }
}

// ── 委託列表「現價」：盤中隨報價更新 ──
// 來源：持股中的代號已有行情推送（_rows，tick SSE／補價 watchdog 會持續更新）→ 直接讀；
// 非持股（例：新買進前的委託、已全數賣出的標的）沒有推送 → 每 5 秒以快照補（一次查多檔，成本低）。
// 只在委託列表顯示中、且為交易時段才動作；每 2 秒重繪一次儲存格，價格變動時閃一下。
var _txSnapPx = {}, _txPxTimer = null, _txPxN = 0;
function _txPxOf(code) {
  var r = (typeof _rows !== 'undefined') && _rows[code];
  if (r && r.close != null) return r.close;
  return _txSnapPx[code] != null ? _txSnapPx[code] : null;
}
function _txPxHtml(code) {
  var px = _txPxOf(code);
  if (px == null) return '<span class="swap-dim">—</span>';
  var ref = (typeof _contracts !== 'undefined' && _contracts[code] && _contracts[code].reference) || null;
  var cls = ref == null ? '' : (px > ref ? 'up' : (px < ref ? 'down' : 'tx-flat'));
  // 漲跌幅（與昨收比）；小字接在價格後，同色。
  // 方向用 ▲∕▼，跟左邊「差額」欄和全站的漲跌同一組符號。
  var pct = ref ? (px - ref) / ref * 100 : null;
  var pctTxt = pct == null ? ''
    : '<span class="tx-pct">' + (pct > 0 ? '▲' : (pct < 0 ? '▼' : ''))
      + Math.abs(pct).toFixed(2) + '%</span>';
  return '<span class="' + cls + '">' + (+px).toFixed(2) + pctTxt + '</span>';
}
// 成交欄的價差＝現價－成交均價：正紅（現價高於成交價）、負綠、0 黃
// 差額 ＝ 現價 − 基準價。基準價有兩種：已成交的那部分用成交均價，
// 還掛在簿上（或完全未成交）的用委託價。兩種混在同一欄，
// 用委託價算的必須標出來，否則看不出哪個是哪個。
// 顏色汿用同一套：紅＝現價高於基準價（買單就是「還沒輪到你」）。
function _txDiffHtml(code, base, byOrder) {
  var px = _txPxOf(code);
  if (px == null || !(base > 0)) return '<span class="swap-dim">—</span>';
  var d = Math.round((px - base) * 100) / 100;
  var cls = d > 0 ? 'up' : (d < 0 ? 'down' : 'tx-flat');
  // ▲∕▼ 跟全站的漲跌一致（關注股票、新上市 ETF、即時行情都是這一組）。
  // 正負號要停下來讀才知道方向，三角形掃一眼就是。數字改用絕對值，
  // 不再留 toFixed 帶出來的負號，否則會變成「▼-0.15」。
  var ar = d > 0 ? '▲' : (d < 0 ? '▼' : '');
  return '<span class="' + cls + '">' + ar + Math.abs(d).toFixed(2) + '</span>'
    + (byOrder ? '<span class="tx-ddbase">對委託價</span>' : '');
}
// 差額那一格。無論是否成交都算：
//   全部未成交（含已取消／失敗）→ 對委託價
//   部分成交             → 主行對成交均價，小字再給剩餘量對委託價的那一個
//   全部成交             → 只有成交均價
// 部分成交只留一個的話，改過價或分批成交時兩者差很多，等於藏掉一半。
// 委託價用 _txPx（改價後的有效價），與「委託」欄顯示的一致。
function _txDdCell(t, code, avg, dq) {
  var o = t.order || {}, s = t.status || {};
  var ordPx = _txPx(t);
  var openQ = (o.quantity || 0) - (s.deal_quantity || 0);
  var span = function (base, byOrder) {
    return '<span class="tx-dd" data-code="' + code + '" data-avg="' + base + '"'
      + (byOrder ? ' data-basis="order"' : '') + '>' + _txDiffHtml(code, base, byOrder) + '</span>';
  };
  if (!dq) return span(ordPx, 1);
  var h = span(avg, 0);
  if (openQ > 0) h += '<div class="tx-dd2">' + span(ordPx, 1) + '</div>';
  return h;
}

// 成交後損益（元）：費率與換股試算／總現值同基準
//   買進：現價×股數×(1−賣出手續費與交易稅) − 成交均價×股數×(1＋買進手續費)  ← 等同持股庫存明細的未實現損益
//   賣出：(成交均價 − 現價)×股數×(1−賣出手續費與交易稅)  ← 賣出實拿 vs 留到現在才賣實拿
//
// 賣出那條 2026-10-02 修正。原本是「賣出淨額(已扣費) − 現價×股數(未扣費)」，
// 兩邊基準不同：賣掉的扣了 0.2265%，留著的沒扣，等於每一筆賣出都先被記上一筆
// 費用當虧損。實例：00407A 賣 10 張 @10.24、現價 10.23，賣得比現價高卻顯示 −132。
// 成交價與現價相同時更明顯，會顯示 −232 而不是 0。
// 留著的部位將來也要付同一筆賣出成本，兩邊都扣才比得過去；扣完同價就是 0。
var TX_SELL_COST = 0.002265, TX_BUY_FEE = 0.001425;
function _txPnlVal(code, avg, sh, buy) {
  var px = _txPxOf(code);
  if (px == null || !(avg > 0) || !(sh > 0)) return null;
  return Math.round(buy ? px * sh * (1 - TX_SELL_COST) - avg * sh * (1 + TX_BUY_FEE)
                        : (avg - px) * sh * (1 - TX_SELL_COST));
}
// 交割金額（元）：這一筆實際會從帳戶扣多少、或入多少。
//   買進：− 成交均價 × 股數 × (1 ＋ 買進手續費)      ← 應付
//   賣出：＋ 成交均價 × 股數 × (1 − 賣出手續費與交易稅) ← 應收
// 費率跟旁邊「損益」那一欄用同一組，兩欄才比得起來。
//
// 這是估值，不是券商的帳：實際扣款的手續費會取整、也可能有折扣。
// 券商的正式數字在上方「台幣交割」那一框。
function _txSettleVal(avg, sh, buy) {
  if (!(avg > 0) || !(sh > 0)) return null;
  return Math.round(buy ? -avg * sh * (1 + TX_BUY_FEE) : avg * sh * (1 - TX_SELL_COST));
}
// 預計交割金額：這張委託如果照委託價全部成交，會扣多少或收多少。
// 跟右邊「交割金額」只差兩個輸入：價用委託價（改過價就是新的那個）不是成交均價，
// 量用整張委託不是已成交的那一段。所以還沒成交的單也有數字，那正是要看的東西。
// 已取消與失敗留空：那兩種不會再成交，給一個「如果成交」的金額會被當成還在排隊。
// 白字不配紅綠：紅綠在這個站一律是漲跌，而這一欄的正負只是買或賣，不是賺或賠。
function _txEstHtml(t) {
  var o = t.order || {}, s = t.status || {}, st = s.status || '';
  if (st === 'Cancelled' || st === 'Failed') return '<span class="swap-dim">—</span>';
  var mult = (o.order_lot && o.order_lot !== 'Common') ? 1 : 1000;
  var v = _txSettleVal(_txPx(t), (o.quantity || 0) * mult, o.action === 'Buy');
  if (v == null) return '<span class="swap-dim">—</span>';
  return (v > 0 ? '+' : '') + v.toLocaleString('zh-TW');
}
function _txSettleHtml(avg, sh, buy) {
  var v = _txSettleVal(avg, sh, buy);
  if (v == null) return '<span class="swap-dim">—</span>';
  var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'tx-flat');
  return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toLocaleString('zh-TW') + '</span>';
}

function _txPnlHtml(code, avg, sh, buy) {
  var v = _txPnlVal(code, avg, sh, buy);
  if (v == null) return '<span class="swap-dim">—</span>';
  var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'tx-flat');
  return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toLocaleString('zh-TW') + '</span>';
}
// 今日損益合計：下方各筆損益儲存格的加總（任一筆尚無現價時，以已有價格者加總）
function _txPnlSumHtml() {
  var tot = 0, n = 0;
  // 只數明細那一張。彙總表的列用的是同一組 class 與 data 屬性
  // （故意的，這樣才能沿用 _txPxTick 的更新迴圈），不排除就會被數兩次。
  // 2026-11-16 實測：額外加上彙總表後頂部顯示 −17,830，真值 −8,914。
  document.querySelectorAll('#tx-order-body .tx-otable:not(.tx-sumt) .tx-pnl[data-code]').forEach(function (td) {
    var v = _txPnlVal(td.getAttribute('data-code'), +td.getAttribute('data-avg'), +td.getAttribute('data-sh'), td.getAttribute('data-side') === 'B');
    if (v != null) { tot += v; n++; }
  });
  if (!n) return '<span class="swap-dim">—</span>';
  var cls = tot > 0 ? 'up' : (tot < 0 ? 'down' : 'tx-flat');
  return '<span class="' + cls + '">' + (tot > 0 ? '+' : '') + tot.toLocaleString('zh-TW') + '</span>';
}
function _txPxOpen() {
  var d = new Date(Date.now() + 8 * 3600000), wd = d.getUTCDay(), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return wd >= 1 && wd <= 5 && m >= 9 * 60 && m <= 13 * 60 + 35;
}
async function _txPxTick() {
  var cells = document.querySelectorAll('#tx-order-body .tx-px[data-code]');
  if (!cells.length) { clearInterval(_txPxTimer); _txPxTimer = null; return; }   // 列表已關閉
  if (document.hidden) return;
  _txPxN++;
  var codes = {};
  cells.forEach(function (td) { codes[td.getAttribute('data-code')] = true; });
  // 每 5 秒（第 1、3、5… 次以外略過）補查沒有即時推送的代號
  var need = Object.keys(codes).filter(function (c) {
    var r = (typeof _rows !== 'undefined') && _rows[c];
    return !(r && r.close != null);
  });
  if (need.length && _txPxOpen() && (_txPxN % 3 === 1) && typeof fetchSnapshots === 'function') {
    try {
      var sn = await fetchSnapshots(need.map(function (c) {
        return (_contracts[c]) || { exchange: 'TSE', code: c };
      }));
      (sn || []).forEach(function (x) { if (x && x.code && x.close > 0) _txSnapPx[x.code] = +x.close; });
    } catch (e) { hush('txinfo', e); }
  }
  cells.forEach(function (td) {
    var html = _txPxHtml(td.getAttribute('data-code'));
    if (td.innerHTML !== html) {
      var first = !td.hasAttribute('data-shown');
      td.innerHTML = html;
      if (!first) { td.classList.remove('tx-px-flash'); void td.offsetWidth; td.classList.add('tx-px-flash'); }
    }
    td.setAttribute('data-shown', '1');
  });
  document.querySelectorAll('#tx-order-body .tx-pnl[data-code]').forEach(function (td) {
    var html = _txPnlHtml(td.getAttribute('data-code'), +td.getAttribute('data-avg'), +td.getAttribute('data-sh'), td.getAttribute('data-side') === 'B');
    if (td.innerHTML !== html) td.innerHTML = html;
  });
  var sumEl = document.getElementById('tx-pnl-sum');
  if (sumEl) { var sh2 = _txPnlSumHtml(); if (sumEl.innerHTML !== sh2) sumEl.innerHTML = sh2; }
  // 彙總表的小計與總計：它們橫跨多個代號，沒有單一 data-code，
  // 走不到上面那個 .tx-pnl 迴圈，要在這裡重算。各列本身走既有迴圈。
  if (_txSumRows) {
    document.querySelectorAll('#tx-order-body .tx-spnl[data-grp]').forEach(function (td) {
      var g = td.getAttribute('data-grp'), list;
      if (g === 'ALL') list = _txSumRows;
      else if (g.indexOf('|') > 0) {
        var pp = g.split('|');
        list = _txSumRows.filter(function (r) { return r.code === pp[1] && r.buy === (pp[0] === 'B'); });
      } else list = _txSumRows.filter(function (r) { return r.buy === (g === 'B'); });
      var h2 = _txSumPnlHtml(list);
      if (td.innerHTML !== h2) td.innerHTML = h2;
    });
  }
  document.querySelectorAll('#tx-order-body .tx-dd[data-code]').forEach(function (sp) {
    var html = _txDiffHtml(sp.getAttribute('data-code'), +sp.getAttribute('data-avg'),
                           sp.getAttribute('data-basis') === 'order');
    if (sp.innerHTML !== html) sp.innerHTML = html;
  });
}
function _txPxStart() {
  _txPxN = 0;
  _txPxTick();
  if (!_txPxTimer) _txPxTimer = setInterval(_txPxTick, 2000);
}

// ── 委託列表排序：商品／買賣／損益／狀態／委託時間，預設委託時間新→舊 ──
// 直接在 DOM 重排列（損益隨現價變動，排序只在點選或重新查詢時套用，避免列一直跳動）
// 排序狀態存 localStorage（本機、每個瀏覽器各自記住），重新整理後維持；讀不到或值不合法時回預設
var TX_SORT_LS = 'tx_sort_v1';
var _txSort = (function () {
  try { var v = localStorage.getItem(TX_SORT_LS); if (/^(code|side|pnl|stl|status|time)(Asc|Desc)$/.test(v || '')) return v; } catch (e) {}
  return 'timeDesc';
})();
// 數字越大越前面（第一次點＝降冪）：委託中 → 部分成交 → 全部成交 → 已取消 → 失敗，還在排隊的最先看到
function _txStRank(t) {
  var st = (t.status || {}).status || '';
  if (st === 'PartFilled' || st === 'Filling') return 3;
  if (st === 'Filled') return 2;
  if (st === 'Cancelled') return 1;
  if (st === 'Failed') return 0;
  return 4;
}
function txSortCol(key) {
  _txSort = (_txSort === key + 'Desc') ? key + 'Asc' : key + 'Desc';
  try { localStorage.setItem(TX_SORT_LS, _txSort); } catch (e) {}
  _txApplySort();
}
function _txRowPnl(tr) {
  var td = tr.querySelector('.tx-pnl[data-code]');
  if (!td) return null;
  return _txPnlVal(td.getAttribute('data-code'), +td.getAttribute('data-avg'), +td.getAttribute('data-sh'), td.getAttribute('data-side') === 'B');
}
function _txApplySort() {
  // 排序只動明細那張。不排除的話是靠 DOM 順序幸存（彙總在後面），
  // 將來調一下位置就會把小計與總計排進資料裡。
  var tb = document.querySelector('#tx-order-body .tx-otable:not(.tx-sumt) tbody');
  if (!tb) return;
  var key = _txSort.replace(/(Asc|Desc)$/, ''), asc = /Asc$/.test(_txSort);
  var rows = [].slice.call(tb.rows);
  var val = function (tr) {
    if (key === 'code') return tr.getAttribute('data-code');
    if (key === 'side') return +tr.getAttribute('data-side');
    if (key === 'status') return +tr.getAttribute('data-st');
    if (key === 'pnl') return _txRowPnl(tr);
    if (key === 'stl') {
      var st = tr.querySelector('.tx-stl[data-stl]');
      return st ? +st.getAttribute('data-stl') : null;
    }
    return +tr.getAttribute('data-ts');
  };
  rows.sort(function (a, b) {
    var va = val(a), vb = val(b);
    if (va == null && vb == null) return (+b.getAttribute('data-ts')) - (+a.getAttribute('data-ts'));
    if (va == null) return 1;                     // 沒有損益（未成交）一律墊底
    if (vb == null) return -1;
    var c = key === 'code' ? String(va).localeCompare(String(vb), undefined, { numeric: true }) : va - vb;
    if (!c) return (+b.getAttribute('data-ts')) - (+a.getAttribute('data-ts'));   // 同值：新→舊
    return asc ? c : -c;
  });
  rows.forEach(function (tr) { tb.appendChild(tr); });
  document.querySelectorAll('#tx-order-body .tx-otable th.sort-th').forEach(function (th) {
    var k = th.getAttribute('data-key'), on = _txSort.indexOf(k) === 0 && _txSort.replace(/(Asc|Desc)$/, '') === k;
    th.classList.toggle('sorted', on);
    var ind = th.querySelector('.sort-ind');
    if (ind) ind.textContent = on ? (asc ? '▲' : '▼') : '↕';
  });
}

// ══════════ 今日委託與成交：依代碼彙總 ══════════
//
// 明細回答「每一筆發生了什麼」，彙總回答三件明細答不了的事：
//   這一檔今天總共進了幾張、平均買在多少、離現價多遠。
// 分批買的時候單看任何一筆都沒意義：2026-11-16 實例，00406A 分四筆
// 買在 7.27／7.23／7.23／7.17，要知道的是平均 7.225、離現價 0.125。
//
// 只彙整已成交的部分。未成交、已取消、失敗都不進來，部分成交只取成交那一段。
// 未成交的金額頂部那行已經有「未成交 買／賣」。
//
// 金額給兩欄，因為它們差一筆手續費：
//   成交金額＝均價×股數（毛額），與頂部的「買進／賣出」同基準
//   交割金額＝再乘上費率，是實際扣款
// 2026-11-16 實測：十筆的毛額合計 458,350（＝頂部買進），交割金額合計
// 459,003，差 653 ＝ 458,350 × 0.1425%。只放一個就會跟頂部對不起來。
//
// 盤中更新不必另寫：現價、差額、損益三欄沿用明細那一套 class 與 data 屬性
//   .tx-px[data-code] / .tx-dd[data-code][data-avg] / .tx-pnl[data-code][data-avg][data-sh][data-side]
// _txPxTick 的選擇器是 #tx-order-body 底下全部，彙總列自動跟著跳。
// 這也順便保證數字一致：損益對固定均價是股數的線性函數，
// 用「加權均價 ＋ 總股數」算出來的值，等於各筆分別算再相加。
var _txSumRows = null;        // [{code,name,buy,n,sh,amt}]，給小計與總計重算損益用

function _txSumQty(sh) {
  return (sh % 1000 === 0) ? (sh / 1000).toLocaleString('zh-TW') + '張' : sh.toLocaleString('zh-TW') + '股';
}
function _txSumMoney(v) {
  return (v < 0 ? '−' : '') + Math.round(Math.abs(v)).toLocaleString('zh-TW');
}
// 一組列的損益合計（小計／總計用）。與各列同一個函式，不另立算法。
// 一組列的損益合計。逐筆算完再相加，不是拿加權均價算一次：
// _txPnlVal 自己會四捨五入，兩種算法差幾塊錢。頂部那一行是逐筆相加的，
// 同一頁出現 −8,914 與 −8,916 兩個數字會被當成算錯。
function _txSumPnlVal(rows) {
  var t = 0, any = false;
  rows.forEach(function (r) {
    r.lots.forEach(function (l) {
      var v = _txPnlVal(r.code, l.avg, l.sh, r.buy);
      if (v != null) { t += v; any = true; }
    });
  });
  return any ? t : null;
}
function _txSumPnlHtml(rows) {
  var v = _txSumPnlVal(rows);
  if (v == null) return '<span class="swap-dim">—</span>';
  var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'tx-flat');
  return '<span class="' + cls + '">' + (v > 0 ? '+' : (v < 0 ? '−' : '')) +
    Math.abs(Math.round(v)).toLocaleString('zh-TW') + '</span>';
}

function _txSumTableHtml(agg) {
  var rows = Object.keys(agg).map(function (k) { return agg[k]; });
  if (!rows.length) return '';
  _txSumRows = rows;
  // 依成交金額由大到小：彙總要回答「今天錢主要花在哪」，不是代號順序
  var mk = function (list, label, cls, grp) {
    var sh = 0, amt = 0, stl = 0, n = 0;
    list.forEach(function (r) {
      sh += r.sh; amt += r.amt; n += r.n;
      stl += _txSettleVal(r.amt / r.sh, r.sh, r.buy) || 0;
    });
    return '<tr class="' + cls + '"><td>' + label + '</td><td class="num">' + n + '</td>' +
      '<td class="num">' + _txSumQty(sh) + '</td><td class="num"><span class="swap-dim">—</span></td>' +
      '<td class="num"><span class="swap-dim">—</span></td><td class="num"><span class="swap-dim">—</span></td>' +
      '<td class="num tx-spnl" data-grp="' + grp + '">' + _txSumPnlHtml(list) + '</td>' +
      '<td class="num">' + _txSumMoney(amt) + '</td><td class="num">' + _txSumMoney(stl) + '</td></tr>';
  };
  var h = '<div class="tx-sum-ttl">依代碼彙總（只計已成交）</div>' +
    '<div class="tx-otable-wrap"><table class="tx-otable tx-sumt"><thead><tr>' +
    '<th>商品</th><th class="num" title="這一檔今天分幾筆成交">筆數</th>' +
    '<th class="num">張數</th><th class="num" title="依股數加權；同一檔若整股與零股混單，一律折算成股再平均">成交均價</th>' +
    '<th class="num">現價</th>' +
    '<th class="num" title="現價 − 成交均價。這是彙總的重點：分批買的時候單看任何一筆都沒意義">差額</th>' +
    '<th class="num" title="與明細同一個算法，加總而得">損益</th>' +
    '<th class="num" title="成交均價 × 股數，毛額，未扣費。與標題右側的「買進／賣出」同一個基準">成交金額</th>' +
    '<th class="num" title="含手續費與交易稅的實際扣款或入帳，與明細同一組費率">交割金額</th>' +
    '</tr></thead><tbody>';
  [true, false].forEach(function (buy) {
    var side = rows.filter(function (r) { return r.buy === buy; })
      .sort(function (a, b) { return b.amt - a.amt; });
    if (!side.length) return;                     // 今天沒有這一邊就整區不畫，不留空標題
    h += '<tr class="tx-sum-sec"><td colspan="9">' + (buy ? '買進' : '賣出') + '</td></tr>';
    side.forEach(function (r) {
      var avg = r.amt / r.sh;
      var c = (typeof _contracts !== 'undefined' && _contracts[r.code]) || null;
      h += '<tr><td><span class="tx-ocode">' + r.code + '</span><span class="tx-oname">' +
        ((c && c.name) || r.name || '') + '</span></td>' +
        '<td class="num">' + r.n + '</td><td class="num">' + _txSumQty(r.sh) + '</td>' +
        '<td class="num">' + avg.toFixed(2) + '</td>' +
        '<td class="num tx-px" data-code="' + r.code + '">' + _txPxHtml(r.code) + '</td>' +
        '<td class="num"><span class="tx-dd" data-code="' + r.code + '" data-avg="' + avg + '">' +
          _txDiffHtml(r.code, avg) + '</span></td>' +
        '<td class="num tx-spnl" data-grp="' + (buy ? 'B' : 'S') + '|' + r.code + '">' +
          _txSumPnlHtml([r]) + '</td>' +
        '<td class="num">' + _txSumMoney(r.amt) + '</td>' +
        '<td class="num">' + _txSumMoney(_txSettleVal(avg, r.sh, buy)) + '</td></tr>';
    });
    h += mk(side, (buy ? '買進' : '賣出') + '小計', 'tx-sum-sub', buy ? 'B' : 'S');
  });
  h += mk(rows, '總計', 'tx-sum-tot', 'ALL');
  return h + '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    '<dt>說明</dt><dd>只彙整已成交的部分，未成交與已取消不計（未成交的金額在標題右側）。' +
    '同一檔今天同時有買有賣就出兩列，不給淨額：當沖與非當沖的稅不同，淨額會是一個稅上不存在的數字。</dd>' +
    '<dt>兩個金額欄的差別</dt><dd><b>成交金額</b>是均價 × 股數的毛額，與標題右側的「買進／賣出」同一個基準；' +
    '<b>交割金額</b>再乘上手續費與交易稅，是實際扣款或入帳。兩欄的差就是費用。</dd>' +
    '<dt>差額怎麼算</dt><dd>現價 − 成交均價，不是各筆差額的加總。' +
    '分批進場時這個數字才是「今天平均買在哪裡，離現價多遠」。</dd>' +
    '<dt>這張表不能告訴你什麼</dt><dd>損益是相對現價的當下值，盤中一直在動，不是已實現損益。' +
    '已實現的在「交易紀錄」與「年度損益」。</dd>' +
    '</dl></div>';
}
