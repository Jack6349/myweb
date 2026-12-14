// 股利總管 Web — 近期關注的「掛單參考」（展開明細最左欄）
//
// 這一塊要回答什麼：已經決定要換過去了，掛在哪、掛得到的機率多少。
// 所以它只出現在「近期關注」的明細裡：那一頁問的就是換股，其他四個頁籤問的是要不要看它。
//
// 數字跟「進場訊號板」同一份推估（ovEstimate），不是另算一套。那邊是九檔並排比較，
// 這邊是單檔、而且要塞進一欄，所以把圖改成表：機率階梯本來就是讀曲線的十分位，
// 列成表之後一樣讀得到，省下整張圖的寬度。
//
// ── 為什麼要自己準備資料 ──
//
// ovEstimate 要四樣東西：台指期夜盤、費半兩年日線、那一檔自己的兩年日線、成份股海外權重。
// 這四樣原本由「進場訊號板」載入時一次備齊，而它的清單是「持有的主動式 ETF ＋ 自選」，
// 近期關注的標的不在裡面。把近期關注整份塞進那個清單的話，那一頁每次載入
// 都要多抓 N 檔兩年日線，而且是一檔一檔排隊，近期關注上限 30 檔。
//
// 所以改成展開哪一列才備哪一檔：明細一次只開一檔，第一次展開抓那一檔的日線（數秒），
// 同一個 session 內快取。共用的部分（夜盤、費半、大盤交易日曆）只載一次，
// 而且跟「進場訊號板」共用同一份快取（_rbSeries 以 symbol|years 為鍵），
// 先開過那一頁的話這裡一次都不用抓。
//
// 不碰 _rbData：那是「進場訊號板」的全域狀態，塞一份半成品進去會讓那一頁
// 把「還沒載入」誤判成「載入了但沒有標的」。改成 ovEstimate 收一個可選的資料來源。

var _wsCache = {};    // code → { r } 或 { err }
var _wsBusy = {};     // code → Promise，同一檔不重複備料
var _wsSox = null;    // 費半（進場訊號板沒載過時自己載一份）
var _wsCal = null;    // 交易日曆（取自大盤，補個股整天缺值用）
var _wsBars = {};     // code → 兩年日線

function _wsNum(v, d) { return (v == null) ? '—' : v.toFixed(d == null ? 2 : d); }

// ── 買／賣標記的兩顆按鈕（掛進標題旁，不佔表格的寬度）──
function wsMarkBtns(code) {
  code = String(code);
  if (typeof wnMarkOf !== 'function') return '';
  var mk = wnMarkOf(code);
  var b = function (side, label, tip) {
    return '<button class="ws-mk' + (mk === side ? ' on' : '') + '"'
      + ' data-wsmk="' + code + '" data-side="' + side + '" title="' + tip + '"'
      + ' onclick="wsMarkClick(event,\'' + code + '\',\'' + side + '\')">' + label + '</button>';
  };
  return '<span class="ws-mks">'
    + b('buy', '買', '標成買進目的：下面三張表跟買價有關的那幾格加底色。再點一下取消。')
    + b('sell', '賣', '標成賣出目的：下面三張表跟賣價有關的那幾格加底色。再點一下取消。')
    + '</span>';
}
// 只換這一塊的內容，不重畫整列：重畫會把明細收起來，而且要再跑一次備料。
function wsMarkClick(ev, code, side) {
  if (ev) { ev.stopPropagation(); ev.preventDefault(); }
  code = String(code);
  if (typeof wnSetMark !== 'function') return;
  var mk = wnSetMark(code, side);
  document.querySelectorAll('.ws-mk[data-wsmk="' + code + '"]').forEach(function (b) {
    b.classList.toggle('on', b.getAttribute('data-side') === mk);
  });
  document.querySelectorAll('.ws-box[data-code="' + code + '"]').forEach(function (el) {
    if (_wsCache[code]) el.innerHTML = _wsHtml(_wsCache[code], mk);
  });
  document.querySelectorAll('.wn-mk[data-code="' + code + '"]').forEach(function (s) {
    s.className = 'wn-mk ' + (mk ? 'wn-mk-' + mk : 'wn-mk-no');
    s.textContent = (mk === 'buy') ? '買' : ((mk === 'sell') ? '賣' : '—');
    if (mk) {
      s.title = '這一檔標成' + (mk === 'buy' ? '買進' : '賣出')
        + '目的。展開明細的掛單參考會把對應的那一半加底色。在那裡改';
    } else { s.removeAttribute('title'); }
  });
}

// ── 備料 ──
async function _wsPrep(code) {
  code = String(code);
  if (typeof _ovcIsBond === 'function' && _ovcIsBond(code)) {
    return { err: '債券型不適用。債券問的是成交率與票息，不是日內高低的機率分布，那一套在「債券 ETF」頁。' };
  }
  if (typeof ovEstimate !== 'function' || typeof _rbSeries !== 'function') {
    return { err: '推估模組沒載入。' };
  }
  try {
    if (typeof ovLoadNight === 'function' && !_ovNight) await ovLoadNight();
    if (typeof ovTodayNight === 'function' && !_ovToday) await ovTodayNight();
  } catch (e) { hush('watch-sig', e); }
  if (typeof _ovNight === 'undefined' || !_ovNight || !_ovToday) {
    return { err: '拿不到台指期夜盤（本機券商連線未開，資料檔也是空的），沒有輸入就算不出來。' };
  }
  var cfg = (typeof _rbCfg === 'function') ? _rbCfg() : null;
  if (!cfg) return { err: '參數讀不到。' };

  var sox = (typeof _rbData !== 'undefined' && _rbData && _rbData.sox) || _wsSox;
  if (!sox) {
    try { sox = _wsSox = _rbSoxCalc(await _rbSeries('^SOX', cfg.years), cfg.soxPct); }
    catch (e) { hush('watch-sig', e); }
  }
  if (!sox) return { err: '拿不到費半指數日線（代理服務無回應）。' };

  if (!_wsCal) {
    try {
      var idx = await _rbSeries('^TWII', cfg.years);
      _wsCal = (idx || []).map(function (b) { return b.d; });
    } catch (e) { hush('watch-sig', e); }
  }

  var bars = (typeof _rbData !== 'undefined' && _rbData && _rbData.series && _rbData.series[code])
    || _wsBars[code];
  if (!bars) {
    try { bars = await _rbSeries(code, cfg.years); } catch (e) { hush('watch-sig', e); }
    if (!bars || !bars.length) return { err: '抓不到這一檔的日線（代理服務無回應，或 Yahoo 沒有這個代號）。' };
    if (_wsCal && _wsCal.length && typeof _rbPatchGaps === 'function') {
      try { await _rbPatchGaps(code, bars, _wsCal); } catch (e) { hush('watch-sig', e); }
    }
    _wsBars[code] = bars;
  }

  try { if (typeof _constEnsure === 'function') await _constEnsure(code); } catch (e) { hush('watch-sig', e); }
  try { if (typeof _ovIxicLoad === 'function') await _ovIxicLoad(); } catch (e) { hush('watch-sig', e); }
  try { if (typeof _ovLoadRef === 'function') await _ovLoadRef(); } catch (e) { hush('watch-sig', e); }

  var src = { series: {}, sox: sox };
  src.series[code] = bars;
  var r = null;
  try { r = ovEstimate(code, src); } catch (e) { hush('watch-sig', e); }
  if (!r) {
    return { err: '樣本不足，算不出機率分布。要有 45 個以上同時有夜盤與費半對應的交易日，'
      + '上市不久的標的會卡在這裡。' };
  }
  return { r: r };
}

// ── 畫 ──
// mark＝'buy' / 'sell' / null：把對應的那一半加底色，另一半原樣不動。
// 不壓暗另一半，因為掛買與掛賣要對照著看才知道區間有多寬。
function _wsHtml(st, mark) {
  if (!st) return waitLater({ key: 'watch-sig', normalMs: 3000, label: '計算掛單參考' });
  if (st.err) return '<div class="ws-na">' + st.err + '</div>';
  var r = st.r;
  var mk = (mark === 'buy' || mark === 'sell') ? mark : null;
  var onB = (mk === 'buy') ? ' ws-on' : '';
  var onS = (mk === 'sell') ? ' ws-on' : '';
  var pc = function (v) { return (v > 0 && r.base > 0) ? (v / r.base - 1) * 100 : null; };
  var col = function (v) {
    return (v == null || typeof _rbCol !== 'function') ? 'var(--text3)' : _rbCol(v);
  };
  var pct = function (v) { return (v == null) ? '—' : ((typeof _ovcPctTxt === 'function') ? _ovcPctTxt(v) : v.toFixed(2) + '%'); };

  // 一、掛買與掛賣
  var h = '<table class="ws-t"><thead><tr><th></th><th class="num">價</th>'
    + '<th class="num" title="對前收 ' + _wsNum(r.base) + ' 的幅度，也就是要等多深的回檔、或要漲多少。">對前收</th>'
    + '<th class="num" title="掛在那個價，當日最低跌到它（掛買）或最高漲到它（掛賣）的機率。">機率</th></tr></thead><tbody>'
    + '<tr' + (onB ? ' class="ws-on"' : '') + '><td>掛買</td><td class="num"><b>' + _wsNum(r.lPx) + '</b></td>'
      + '<td class="num" style="color:' + col(pc(r.lPx)) + '">' + pct(pc(r.lPx)) + '</td>'
      + '<td class="num">' + (r.lFill == null ? '—' : Math.round(r.lFill) + '%') + '</td></tr>'
    + '<tr' + (onS ? ' class="ws-on"' : '') + '><td>掛賣</td><td class="num"><b>' + _wsNum(r.hPx) + '</b></td>'
      + '<td class="num" style="color:' + col(pc(r.hPx)) + '">' + pct(pc(r.hPx)) + '</td>'
      + '<td class="num">' + (r.hFill == null ? '—' : Math.round(r.hFill) + '%') + '</td></tr>'
    + '</tbody></table>';
  if (r.cal) {
    h += '<div class="ws-note">掛買參考盤中會依開盤後的偏離再修正一次，掛賣參考還沒有那一層，'
      + '目前只用開盤前的推估，再被今天已經走出來的最高頂住。這兩個價的精細度不一樣。</div>';
  }

  // 二、機率階梯
  //
  // 原頁那張表有「掛買」一欄，因為它要跟圖的縱軸對齊。做成表之後列標題本身就是掛買機率，
  // 那一欄等於把列標題抄一遍，併掉省一欄寬。
  var fUp = (typeof _ovcCdfUp === 'function') ? _ovcCdfUp(r.zh, r.base, r.hMidPct, r.sdh) : null;
  var lad = '';
  [90, 80, 70, 60, 50, 40, 30, 20, 10].forEach(function (L) {
    var q = (typeof _ovcRaxOf === 'function') ? _ovcRaxOf(r, L) : null;
    if (!q) return;
    if (q.na) {
      lad += '<tr class="ws-dim"><td class="' + onB + '">' + L + '%</td>'
        + '<td class="num" title="' + L + '% 的價' + q.na + '，掛不進去。">—</td>'
        + '<td class="num' + onS + '">—</td></tr>';
      return;
    }
    var up = fUp ? fUp(q.px) : null;
    // 標了買就把掛買機率 50% 以下那幾列提亮（價比較深、買得便宜），標了賣就提亮掛賣機率
    // 50% 以下那幾列（價比較高、賣得貴）。提亮的是那一欄的機率與它右邊的價。
    // 兩邊的 50% 來源不一樣：掛買機率是列標題本身，固定就是 50、40、30、20、10 那五列；
    // 掛賣機率是算出來的，每一檔不同，所以亮幾列要看那一檔的分布。
    var hot = (mk === 'buy') ? (L <= 50) : ((mk === 'sell') ? (up != null && up <= 50) : false);
    var hc = hot ? ' ws-hot' : '';
    var lc = ((L === 50 ? 'ws-mid' : '') + onB + (mk === 'buy' ? hc : '')).trim();
    lad += '<tr><td' + (lc ? ' class="' + lc + '"' : '') + '>' + L + '%</td>'
      + '<td class="num' + hc + '">' + _wsNum(q.px) + '</td>'
      + '<td class="num' + onS + (mk === 'sell' ? hc : '') + '">'
      + (up == null ? '—' : Math.round(up) + '%') + '</td></tr>';
  });
  if (lad) {
    h += '<table class="ws-t ws-lad"><thead><tr>'
      + '<th class="' + onB + '" title="限價委買掛在右邊那個價，當日最低跌到它的機率。這一欄是回測殘差累積分布的十分位。">掛買機率</th>'
      + '<th class="num">價</th>'
      + '<th class="num' + onS + '" title="同一個價反過來問：當日最高漲到它的機率。'
        + '兩欄相加不會是 100%，最低跌到那個價與最高漲到那個價可以同時發生，不是互補事件。">掛賣機率</th>'
      + '</tr></thead><tbody>' + lad + '</tbody></table>';
  }

  // 三、區間與次要數字
  var fLow = (typeof _ovcCdf === 'function') ? _ovcCdf(r.zl, r.base, r.lMidPct, r.sdl) : null;
  var fCls = (typeof _ovcCdf === 'function') ? _ovcCdf(r.zc, r.base, r.cMidPct, r.sdc) : null;
  var gq = function (f, v) { var q = (f && v > 0) ? f(v) : null; return q == null ? '—' : Math.round(q) + '%'; };
  var rng = function (f, a, b) {
    return _wsNum(a) + ' (' + gq(f, a) + ') – ' + _wsNum(b) + ' (' + gq(f, b) + ')';
  };
  var kv = function (k, v, tip, on) {
    return '<tr' + (on ? ' class="ws-on"' : '') + '><td' + (tip ? ' title="' + tip + '"' : '') + '>' + k + '</td>'
      + '<td class="num">' + v + '</td></tr>';
  };
  h += '<table class="ws-t ws-kv"><tbody>'
    + (fLow ? kv('掛買區間', rng(fLow, r.lLoPx, r.lHiPx),
        '括號是掛在那個價的成交機率。兩端不是上下限，掛得比下緣更低一樣有機會成交，只是機率更小。',
        onB) : '')
    + (fCls ? kv('收盤區間', rng(fCls, r.loPx, r.hiPx),
        '括號是收盤低於那個價的機率，兩者相減就是收盤落在這一段裡的機率。上緣不是天花板。',
        onS) : '')
    + kv('前收 ・ 估收', _wsNum(r.base) + ' ・ ' + _wsNum(r.cPx))
    + kv('成本 ・ 折溢價', (r.cost > 0 ? _wsNum(r.cost) : '—') + ' ・ '
        + '<span style="color:' + col(r.prem) + '">' + pct(r.prem) + '</span>', '沒持股就沒有成本。')
    + kv('量能 ・ 說明力', (r.volX == null ? '—' : r.volX.toFixed(2) + ' 倍') + ' ・ '
        + '<span style="color:' + ((typeof _ovcTier === 'function') ? _ovcTier(r.r2) : 'var(--text2)') + '">'
        + (r.r2 == null ? '—' : r.r2.toFixed(2)) + '</span>',
        '說明力是夜盤與費半解釋了多少隔日漲跌。它從來不高，0.5 就算好的，'
        + '剩下的一半以上這兩個訊號解釋不了。')
    + kv('樣本', r.n + ' 天')
    + '</tbody></table>';
  return h;
}

// ── 掛進明細 ──
//
// 不在這裡等資料回來才畫：第一次要抓兩年日線，數秒之間使用者看到的是一塊空白。
// 先畫「計算中」，算完再換掉，而且要確認那一塊還在畫面上（可能已經收合或換了一檔）。
async function wsFill(el, code) {
  if (!el) return;
  code = String(code);
  var mk = (typeof wnMarkOf === 'function') ? wnMarkOf(code) : null;
  if (_wsCache[code]) { el.innerHTML = _wsHtml(_wsCache[code], mk); return; }
  el.innerHTML = _wsHtml(null);
  if (!_wsBusy[code]) {
    _wsBusy[code] = _wsPrep(code).then(function (st) {
      _wsCache[code] = st;
      delete _wsBusy[code];
      return st;
    }, function (e) {
      hush('watch-sig', e);
      _wsCache[code] = { err: '計算失敗。' };
      delete _wsBusy[code];
      return _wsCache[code];
    });
  }
  var st = await _wsBusy[code];
  if (el.isConnected) el.innerHTML = _wsHtml(st, (typeof wnMarkOf === 'function') ? wnMarkOf(code) : null);
}
