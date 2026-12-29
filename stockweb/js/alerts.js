// 股利總管 Web — 停損停利點設定
// 每檔可設：停利價(≥賣)、停利率%(≥賣)、停損價(≤賣)、停損率%(≤賣)、買進價(≤買)
// 停利率／停損率比對「含息獲利率」＝(價差 ＋ 已落袋配息) ÷ 原始成本，不是只看價差：
// 價差為負時領到的配息仍是實際入帳的現金，那是這個部位真正的損益。
// 觸發時：賣出→反紅底、買進→反綠底（僅底色，不顯示文字）。狀態存 localStorage。

var ALERTS_KEY = 'alerts_v1';
var _alerts = null;
function loadAlerts() {
  if (_alerts) return _alerts;
  try { _alerts = JSON.parse(localStorage.getItem(ALERTS_KEY)) || {}; } catch (e) { _alerts = {}; }
  return _alerts;
}
function saveAlerts() { try { localStorage.setItem(ALERTS_KEY, JSON.stringify(loadAlerts())); } catch (e) {} }

// 評估某檔是否觸發：回傳 'sell'(紅) | 'buy'(綠) | null
function evalAlert(code, price, profitRate) {
  var a = loadAlerts()[String(code)];
  if (!a || price == null) return null;
  if (a.tpPrice != null && price >= a.tpPrice) return 'sell';
  if (a.slPrice != null && price <= a.slPrice) return 'sell';
  if (profitRate != null && a.tpRate != null && profitRate >= a.tpRate) return 'sell';
  if (profitRate != null && a.slRate != null && profitRate <= a.slRate) return 'sell';
  if (a.buyPrice != null && price <= a.buyPrice) return 'buy';
  return null;
}

function setAlert(code, field, value) {
  var all = loadAlerts();
  var a = all[code] || {};
  var v = (value === '' || value == null) ? null : parseFloat(value);
  a[field] = (v == null || isNaN(v)) ? null : v;
  all[code] = a;
  saveAlerts();
  // 即時反映到目前分頁（若在即時持股/持股庫存）
  if (typeof renderLiveTables === 'function' && document.getElementById('live-cols') && document.getElementById('live-cols').children.length) renderLiveTables();
  if (typeof renderInvTable === 'function' && document.getElementById('inv-tbody') && document.getElementById('inv-tbody').children.length) renderInvTable();
}

// ── 設定畫面 ──
function _alInput(code, field, val) {
  return '<input type="number" step="0.01" class="al-in" value="' + (val == null ? '' : val) +
    '" oninput="setAlert(\'' + code + '\',\'' + field + '\',this.value)">';
}

async function startAlerts() {
  var errEl = document.getElementById('al-error');
  var wrap = document.getElementById('al-wrap');
  var info = document.getElementById('al-info');
  errEl.style.display = 'none';
  waitBegin(wrap, { key: 'broker-positions', normalMs: 15200, label: '載入持股與現價' });

  await checkServer();
  // 與「持股庫存／即時持股」共用同一份持股（ensureFeed → _positions）：
  // 已含出借/匯撥補償與銀行認購成本補正，成本均價才會三頁一致；
  // 直接呼叫 fetchBrokerPositions() 會拿到未補正的原始值（例：00405A 0.00、00407A 7.15）
  var positions = [];
  try { await ensureFeed(function (m) { info.textContent = m; }); } catch (e) { hush('alerts', e); }
  positions = (_positions && _positions.length) ? _positions : [];
  if (!positions.length) {                      // 行情引擎未就緒時的最後手段
    try { positions = await fetchBrokerPositions(); } catch (e) { positions = []; }
  }
  if (!positions.length) { errEl.style.display = 'block'; errEl.textContent = '讀不到持股（券商連線可能未就緒，稍候重試）'; wrap.innerHTML = ''; return; }

  var names = {};
  try { (await loadPortfolioFallback()).forEach(function (s) { if (s.name) names[String(s.code)] = s.name; }); } catch (e) { hush('alerts', e); }

  var all = loadAlerts();
  var rows = positions.slice().sort(function (a, b) { return String(a.code).localeCompare(String(b.code), undefined, { numeric: true }); });
  info.textContent = '共 ' + rows.length + ' 檔｜留白＝不設定，輸入即存';

  var html = '<div class="inv-table-wrap"><table class="inv-table al-table"><thead><tr>' +
    '<th>代號</th><th class="inv-st-cell" title="連續漲跌的天數：▲N 連漲 N 天、▼N 連跌 N 天、⤴ 今天轉漲、⤵ 今天轉跌。&#10;原本接在現價右邊，把那一欄的右對齊打掉了，所以搶出來自己一欄。">趨勢</th><th>名稱</th><th class="num" title="原始成本 ÷ 股數">成本均價</th><th class="num">現價</th>' +
    '<th class="num" title="(價差 ＋ 已落袋配息) ÷ 原始成本。停利率／停損率比對的就是這個數字">含息獲利率</th>' +
    '<th class="num al-red">停利價≥</th><th class="num al-red">停利率%≥</th>' +
    '<th class="num al-red">停損價≤</th><th class="num al-red">停損率%≤</th>' +
    '<th class="num al-green">買進價≤</th></tr></thead><tbody>';
  rows.forEach(function (p) {
    var code = String(p.code);
    var r = _rows[code], c = _contracts[code];
    var price = (r && r.close != null) ? r.close : (p.last_price != null ? p.last_price : null);
    var m = (typeof invMetrics === 'function') ? invMetrics(p) : null;
    var wrate = m ? m.wrate : null;          // 含息獲利率：觸發條件看這個
    var prate = m ? m.prate : null;          // 純價差，拆解用
    var a = all[code] || {};
    // 漲跌停：沿用持股庫存那套 limitState（比對合約的 limit_up／limit_down），只標代號格。
    // 這一列的整列底色已經讓給停利／停損／買進訊號了，再用整列會打架。
    var lim = (typeof limitState === 'function') ? limitState(code, price) : '';
    html += '<tr>' +
      '<td class="inv-code' + (lim ? ' lim-' + lim : '') + '"' +
        (lim ? ' title="' + (lim === 'up' ? '漲停' : '跌停') + '"' : '') + '>' + code + '</td>' +
      // 趨勢徽章自己一欄，與持股庫存、即時持股、成分股曝險同一個做法。
      '<td class="inv-st-cell">'
        + (price != null && typeof rbStreakSlot === 'function' ? rbStreakSlot(code) : '') + '</td>' +
      // 名稱後面的配息頻率／月份：與持股庫存同一支 _invFreqTag，括號內容完全一致。
      // 配息紀錄尚未載入時它回空字串並自己去背景載，載完由 alFreqFill 補回這一格。
      '<td class="inv-name" data-freq-code="' + code + '">' + ((c && c.name) || names[code] || '') +
        (typeof _invFreqTag === 'function' ? _invFreqTag(code) : '') + '</td>' +
      costCellHtml(m ? m.avg : p.price, price) +
      '<td class="num">' + (price != null ? '<span class="rb-bpx">' + price.toFixed(2) + '</span>' : '—') + '</td>' +
      '<td class="num ' + (wrate == null ? 'flat' : (wrate >= 0 ? 'up' : 'down')) + '"' +
        (m && m.div != null ? ' title="價差 ' + (prate == null ? '—' : prate.toFixed(2) + '%') +
          ' ＋ 已配息 ' + Math.round(m.div).toLocaleString('zh-TW') + '"' : '') + '>' +
        (wrate == null ? '—' : (wrate >= 0 ? '+' : '') + wrate.toFixed(1) + '%') + '</td>' +
      '<td class="num">' + _alInput(code, 'tpPrice', a.tpPrice) + '</td>' +
      '<td class="num">' + _alInput(code, 'tpRate', a.tpRate) + '</td>' +
      '<td class="num">' + _alInput(code, 'slPrice', a.slPrice) + '</td>' +
      '<td class="num">' + _alInput(code, 'slRate', a.slRate) + '</td>' +
      '<td class="num">' + _alInput(code, 'buyPrice', a.buyPrice) + '</td>' +
    '</tr>';
  });
  html += '</tbody></table></div>' +
    '<div class="detail-note"><dl>' +
    '<dt>賣出訊號</dt><dd>停利價／停利率、停損價／停損率<b>任一</b>達到 → 整列反' +
    '<span style="color:var(--up)">紅</span>底（即時持股、持股庫存）。</dd>' +
    '<dt>買進訊號</dt><dd>買進價達到 → 反<span style="color:var(--down)">綠</span>底。</dd>' +
    '<dt>其他</dt><dd>僅以底色標示，不顯示文字。設定即時儲存於本機。</dd>' +
    '</dl></div>';
  wrap.innerHTML = html;
  if (typeof rbStreakFill === 'function') rbStreakFill(wrap);
  if (typeof pgShellFit === 'function') { pgShellFit('alerts-view', '#al-wrap'); pgShellWatch('alerts-view', '#al-wrap'); }
}

// 配息紀錄是背景載入的，第一次畫表時多半還沒到。持股庫存那邊的做法是載完重繪整張表，
// 這一頁不能照抄：每一列都有停利價／停損價／買進價三個輸入框，整張重繪會把正在輸入的
// 那一格連同游標一起換掉。所以只補名稱那一格，其餘 DOM 不動，與趨勢徽章的回填同一套。
// 由 _invEnsureDiv 載入完成時呼叫；已經有標籤的格子跳過，重複呼叫不會疊出兩個括號。
function alFreqFill() {
  if (typeof _invFreqTag !== 'function') return;
  var tds = document.querySelectorAll('#al-wrap td.inv-name[data-freq-code]');
  for (var i = 0; i < tds.length; i++) {
    if (tds[i].querySelector('.inv-freq')) continue;
    var tag = _invFreqTag(tds[i].getAttribute('data-freq-code'));
    if (tag) tds[i].insertAdjacentHTML('beforeend', tag);
  }
}
