// 衛星 ETF 評比（V2）的畫面。計分在 sat.js，這裡只負責畫。
//
// 這一頁要回答什麼
//   核心 00918／00922／00923 固定不動，不參與排名。這一頁只處理其餘衛星部位：
//   在四種用途底下，候選標的各自落在什麼位置。
//
// 資料來源：data/sat-rank.json（伺服器端每日匯出），持股市值取自庫存頁。
// 不做什麼：不給傾向，不建議買賣，不做配息月份互補。

var _satData = null, _satBusy = false, _satOpen = {};
var _satCfg = (function () {
  var d = { mode: 'income', risk: 'mid', bars: 252, kind: '', hold: '',
            pxmax: 30, hard: '', budget: 1, stress: 1, rein: 1, ymin: '',
            headOpen: 0, modeOpen: 0 };
  try {
    var v = JSON.parse(localStorage.getItem(SAT_CFG_LS) || 'null');
    if (v) for (var k in d) if (v[k] !== undefined) d[k] = v[k];
  } catch (e) {}
  return d;
})();
function _satSave() { try { localStorage.setItem(SAT_CFG_LS, JSON.stringify(_satCfg)); } catch (e) {} }

function satSet(k, v) {
  if (k === 'bars' || k === 'pxmax' || k === 'budget' || k === 'stress') v = Number(v);
  if (k === 'ymin' && v !== '') v = Number(v);
  if (k === 'rein') v = Number(v);
  _satCfg[k] = v; _satSave(); renderSat();
}

// 持有市值取自庫存頁。匯出檔沒有這些，因為它會進公開 repo。
function _satHold() {
  var m = {};
  try {
    (typeof _positions !== 'undefined' ? (_positions || []) : []).forEach(function (p) {
      var k = String(p.code), x = (typeof invMetrics === 'function') ? invMetrics(p) : null;
      m[k] = { mv: x && x.val != null ? x.val : null, shares: p.quantity };
    });
  } catch (e) { hush('sat', e); }
  return m;
}
function _satTotalMv(hm) {
  var t = 0, k;
  for (k in hm) if (hm[k].mv != null) t += hm[k].mv;
  return t;
}

async function startSat(force) {
  if (_satBusy) return;
  if (_satData && !force) { renderSat(); return; }
  _satBusy = true; renderSat();
  try {
    var r = await fetch(SAT_URL, { cache: 'no-cache' });
    _satData = r.ok ? await r.json() : null;
  } catch (e) { hush('sat', e); _satData = null; }
  _satBusy = false; renderSat();
}

function _satNum(v, dp, sign) {
  if (v === null || v === undefined) return '—';
  var s = (sign && v > 0 ? '+' : '') + v.toFixed(dp === undefined ? 2 : dp);
  return s;
}
function _satEsc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 一次算完，回傳給畫面用。計分在任何篩選之前，所以切換類別、持有狀態、
// 風險接受度、單價都只過濾，分數不變。永久排除候選才會改變母體。
function satCompute() {
  var j = _satData;
  if (!j) return null;
  var bars = _satCfg.bars, pool = satPoolLoad(), hm = _satHold();
  var codes = [], c;
  for (c in j.codes) {
    if (!j.codes[c].tier[String(bars)]) continue;
    if (pool[c] === 'skip') continue;            // 永久排除：不進母體，分數會變
    codes.push(c);
  }
  var F = {}, cols = {}, k;
  codes.forEach(function (c) { F[c] = satFields(j.codes[c], bars, _satCfg.rein !== 0); });
  for (k in SAT_LABEL) cols[k] = codes.map(function (c) { return F[c][k]; });

  var rows = [], short = [], blocked = [];
  var hard = (_satCfg.hard === '' || _satCfg.hard === null) ? undefined : Number(_satCfg.hard);
  codes.forEach(function (c) {
    var rec = j.codes[c], t = rec.tier[String(bars)], f = F[c];
    var sc = satScore(_satCfg.mode, f, cols);
    var held = hm[c] && hm[c].shares > 0;
    var st = satPoolState(c, held);
    var row = { code: c, rec: rec, t: t, f: f, sc: sc, held: held, state: st,
                mv: hm[c] ? hm[c].mv : null };
    if (sc.score === null) { short.push(row); return; }
    var el = satEligible(_satCfg.risk, f, cols, hard);
    if (!el.ok) { row.why = el.why; blocked.push(row); return; }
    rows.push(row);
  });
  rows.sort(function (a, b) { return b.sc.score - a.sc.score; });
  // 名次在過濾之前先定，過濾後名次不跳號，否則切類別會讓同一檔的名次變動
  rows.forEach(function (r, i) { r.rank = i + 1; });
  var shown = rows.filter(function (r) {
    if (_satCfg.kind && r.rec.kind !== _satCfg.kind) return false;
    if (_satCfg.hold === 'y' && !r.held) return false;
    if (_satCfg.hold === 'n' && r.held) return false;
    if (_satCfg.pxmax && r.t.px > _satCfg.pxmax) return false;
    if (_satCfg.ymin !== '' && SAT_MODES[_satCfg.mode].needPayout &&
        (r.f.yield_h === null || r.f.yield_h < _satCfg.ymin)) return false;
    return true;
  });
  return { j: j, rows: rows, shown: shown, short: short, blocked: blocked,
           cols: cols, F: F, hm: hm, totalMv: _satTotalMv(hm), n: codes.length };
}

// 近期走勢。只標示，不計分。
//
// 異常漲跌要跟標的自己的歷史波動比，不是跟一個固定百分比比：債券 ETF 單日跌 2%
// 與半導體 ETF 單日跌 2%，異常程度完全不同。這裡用近 20 日報酬除以同期間的
// 年化波動換算成的 20 日標準差，超過兩個標準差才算異常。
function satTrend(t) {
  var d20 = t.mom, d60 = t.d60, d120 = t.d120;
  if (d20 === null || d20 === undefined) return { key: '', name: '—', ab: '' };
  var sd20 = (t.vol !== null && t.vol !== undefined) ? t.vol / Math.sqrt(252) * Math.sqrt(20) : null;
  var ab = '';
  if (sd20 && sd20 > 0) {
    var z = d20 / sd20;
    if (z >= 2) ab = '異常上漲';
    else if (z <= -2) ab = '異常下跌';
  }
  var p20 = d20 > 0, p60 = (d60 === null || d60 === undefined) ? null : d60 > 0;
  var p120 = (d120 === null || d120 === undefined) ? null : d120 > 0;
  var key, name;
  if (p20 && p60 === true && p120 === true) { key = 'up'; name = '持續走強'; }
  else if (!p20 && p60 === false && p120 === false) { key = 'dn'; name = '持續走弱'; }
  else if (p20 && p60 === false) { key = 'rb'; name = '近期回升'; }
  else if (!p20 && p60 === true) { key = 'wk'; name = '短線轉弱'; }
  else { key = 'mx'; name = '混合'; }
  return { key: key, name: name, ab: ab };
}

// ── 畫面 ──────────────────────────────────────────────────────────────

function _satSel(id, cur, opts, label) {
  var h = '<label class="sat-f"><span>' + label + '</span><select onchange="satSet(\'' + id + '\',this.value)">';
  opts.forEach(function (o) {
    h += '<option value="' + _satEsc(o[0]) + '"' + (String(cur) === String(o[0]) ? ' selected' : '') +
         '>' + _satEsc(o[1]) + '</option>';
  });
  return h + '</select></label>';
}
function _satInp(id, cur, label, ph) {
  return '<label class="sat-f"><span>' + label + '</span><input type="number" value="' +
    _satEsc(cur) + '" placeholder="' + _satEsc(ph || '') +
    '" oninput="satSet(\'' + id + '\',this.value)" style="width:72px"></label>';
}

// 頂部只留一行摘要，說明收合。第一次用很重要，每天開一次就不需要全部重讀。
function _satHead(d) {
  var j = d.j, h = '', pct = Math.round(j.cov_newest / j.n_cand * 100);
  var late = j.newest !== j.asof;
  h += '<div class="sat-head"><div class="sat-head-l">';
  h += '基準日 <b>' + _satEsc(j.asof.slice(5)) + '</b>';
  h += '　｜　最新交易日 ' + _satEsc(j.newest.slice(5));
  if (late) h += '　｜　<span class="sat-warn">最新行情只涵蓋 ' + pct + '%</span>';
  h += '　｜　模型 ' + _satEsc(j.ver);
  h += '　<span class="sat-i" onclick="satToggleHead(event)" title="展開說明">ⓘ</span>';
  h += '</div>';
  h += '<div class="sat-head-note" id="sat-head-note" style="display:' + (_satCfg.headOpen ? '' : 'none') + '">';
  h += '評比基準日 ' + _satEsc(j.asof) + '，候選池 ' + j.n_cand + ' 檔裡有 ' + j.cov_asof + ' 檔當天有行情。';
  if (late) {
    h += '最新交易日 ' + _satEsc(j.newest) + ' 只有 ' + j.cov_newest + ' 檔有行情，涵蓋率 ' + pct +
      '%，不足八成，所以退回前一個符合門檻的交易日。' +
      '基準日取「夠多檔都有資料的最後一天」，不取最大值：取最大值的話，只要有一檔搶先更新，其他全部變成落後。';
  }
  h += '　匯出時間 ' + _satEsc((j.at || '').slice(0, 16)) + '。';
  h += '</div></div>';
  return h;
}
function satToggleHead(ev) {
  if (ev) ev.stopPropagation();
  _satCfg.headOpen = !_satCfg.headOpen; _satSave();
  var e = document.getElementById('sat-head-note');
  if (e) e.style.display = _satCfg.headOpen ? '' : 'none';
}

function _satFilters(d) {
  var kinds = {}, c;
  d.rows.concat(d.blocked).forEach(function (r) { kinds[r.rec.kind] = 1; });
  var ko = [['', '全部類型']];
  Object.keys(kinds).sort().forEach(function (k) { ko.push([k, k]); });
  var h = '<div class="sat-filters">';
  h += _satSel('mode', _satCfg.mode, Object.keys(SAT_MODES).map(function (k) {
    return [k, SAT_MODES[k].name];
  }), '評比模式');
  h += _satSel('risk', _satCfg.risk, Object.keys(SAT_RISK).map(function (k) {
    return [k, SAT_RISK[k].name + '（絕對回撤 ' + SAT_RISK[k].hard + '%）'];
  }), '風險接受度');
  h += _satSel('bars', _satCfg.bars, [[252, '252 日'], [126, '126 日'], [63, '63 日']], '觀察期間');
  h += _satSel('kind', _satCfg.kind, ko, '類型');
  h += _satSel('hold', _satCfg.hold, [['', '全部'], ['y', '已持有'], ['n', '未持有']], '持有狀態');
  h += _satSel('rein', _satCfg.rein, [[1, '配息再投入'], [0, '配息現金領出']], '含息報酬');
  h += _satInp('pxmax', _satCfg.pxmax, '單價上限');
  h += _satInp('hard', _satCfg.hard, '自訂絕對回撤', String(SAT_RISK[_satCfg.risk].hard));
  if (SAT_MODES[_satCfg.mode].needPayout) {
    h += _satSel('ymin', _satCfg.ymin, [['', '不限'], [3, '3%'], [5, '5%'], [6, '6%'],
      [7, '7%'], [8, '8%'], [10, '10%']], '最低歷史殖利率');
  }
  h += '</div>';
  h += '<div class="sat-note-s">切換模式會重新計分；切換風險接受度、類型、持有狀態、單價只過濾，分數不變。' +
       '永久排除候選會改變百分位母體，所以分數會變。</div>';
  return h;
}

function _satModeBox(d) {
  var m = SAT_MODES[_satCfg.mode], k, h = '', a = [];
  for (k in m.need) a.push(SAT_LABEL[k] + ' ' + m.need[k] + '%');
  for (k in m.opt) a.push(SAT_LABEL[k] + ' ' + m.opt[k] + '%');
  h += '<div class="sat-mode"><div class="sat-mode-w"><b>' + _satEsc(m.name) + '</b>　' +
       a.join('｜') + '　<span class="sat-i" onclick="satToggleMode(event)" title="展開說明">ⓘ</span></div>';
  h += '<div class="sat-mode-why" id="sat-mode-why" style="display:' + (_satCfg.modeOpen ? '' : 'none') + '">';
  h += _satEsc(m.why);
  h += '<div class="sat-mode-n">必要項（' + Object.keys(m.need).map(function (x) { return SAT_LABEL[x]; }).join('、') +
       '）缺任一項就列為資料不足，不把權重攤到其他項。選用項（' +
       Object.keys(m.opt).map(function (x) { return SAT_LABEL[x]; }).join('、') +
       '）缺了才分攤，每一列的有效權重可以點開查。</div></div></div>';
  return h;
}
function satToggleMode(ev) {
  if (ev) ev.stopPropagation();
  _satCfg.modeOpen = !_satCfg.modeOpen; _satSave();
  var e = document.getElementById('sat-mode-why');
  if (e) e.style.display = _satCfg.modeOpen ? '' : 'none';
}

// 主表欄位隨模式切換，只放該模式真正在計分的指標加上共通的近期走勢。
// 十幾個欄位每種模式都擠進去，等於每一頁都在看不相干的數字。
// 其餘資料（期間現金、價格報酬、得分貢獻、壓力測試、部位風險、資料品質）
// 一律放展開明細。
var _SAT_BASE = [['rank', '名次'], ['code', '代號'], ['name', '名稱'],
                 ['score', '分數'], ['px', '現價']];
var _SAT_TAIL = [['d20', '近20日'], ['d60', '近60日'], ['trend', '近期走勢']];
var _SAT_MODECOL = {
  income: [['yield_h', '歷史殖利'], ['divchg', '配息變化'], ['pxret', '價格報酬'], ['mdd', '最大回撤']],
  growth: [['ret', '期間含息'], ['rs', '相對強弱'], ['vol', '年化波動'], ['mdd', '最大回撤']],
  balance: [['ret', '期間含息'], ['yield_h', '歷史殖利'], ['mdd', '最大回撤']],
  defend: [['mdd', '最大回撤'], ['curdd', '目前回撤'], ['vol', '年化波動'], ['yield_h', '歷史殖利']]
};
function _satCols() {
  return _SAT_BASE.concat(_SAT_MODECOL[_satCfg.mode] || []).concat(_SAT_TAIL);
}
var _SAT_NUM = { rank: 1, px: 1, score: 1, yield_h: 1, cash_h: 1, ret: 1, pxret: 1,
                 mdd: 1, curdd: 1, vol: 1, mom: 1, d20: 1, d60: 1, divchg: 1, rs: 1 };

function _satRow(r, seq) {
  var t = r.t, f = r.f, o = _satOpen[r.code], cols = _satCols();
  var tr = satTrend(t);
  // 紅漲綠跌，沿用這個系統原本的配色。零與無值用灰，不給顏色。
  var sgn = function (v) {
    if (v === null || v === undefined || v === 0) return 'sat-flat';
    return v > 0 ? 'sat-up' : 'sat-dn';
  };
  var cell = function (key) {
    switch (key) {
      case 'rank':
        // 括號裡是未套用畫面篩選前的合格排名。只留原始名次的話畫面會跳號
        // （1、5、6、7、10…），每天看都要重新確認為什麼少了幾個。
        return '<span class="sat-seq">' + seq + '</span>' +
          (seq !== r.rank ? '<span class="sat-rk0" title="未套用畫面篩選前的合格排名">（' + r.rank + '）</span>' : '');
      case 'code':
        return (r.held ? '<span class="sat-tag-hold">持有</span>'
          : r.state === 'watch' ? '<span class="sat-tag-watch">關注</span>'
          : '<span class="sat-tag-pend"></span>') + '<b>' + _satEsc(r.code) + '</b>';
      case 'name':
        return _satEsc(r.rec.name) + '<span class="sat-kind-tag">' + _satEsc(r.rec.kind) + '</span>';
      case 'score':
        var w = Math.max(0, Math.min(100, r.sc.score));
        return '<span class="sat-bar" style="--w:' + w.toFixed(1) + '%"></span>' +
          '<b class="sat-score">' + _satNum(r.sc.score, 1) + '</b>';
      case 'px': return _satNum(t.px);
      case 'trend':
        return '<span class="sat-tr-' + tr.key + '">' + _satEsc(tr.name) + '</span>' +
          (tr.ab ? '<span class="sat-ab">' + _satEsc(tr.ab) + '</span>' : '');
      case 'd20': return '<span class="' + sgn(t.mom) + '">' + _satNum(t.mom, 2, 1) + '%</span>';
      case 'd60': return '<span class="' + sgn(t.d60) + '">' + _satNum(t.d60, 2, 1) + '%</span>';
      case 'yield_h':
        return f.yield_h === null
          ? '<span class="sat-na" title="上市未滿十二個月，不標成完整殖利率">未滿年</span>'
          : _satNum(f.yield_h) + '%';
      case 'divchg':
        // 年度成長可能來自極低基期，所以同時給最近一期的變化
        return (f.divchg === null ? '—' : '<span class="' + sgn(f.divchg) + '">' + _satNum(f.divchg, 1, 1) + '%</span>') +
          (r.rec.divchg1 !== null && r.rec.divchg1 !== undefined
            ? '<span class="sat-sub" title="最近一期相對前一期">近期 ' + _satNum(r.rec.divchg1, 1, 1) + '%</span>' : '');
      case 'rs': return f.rs === null ? '—' : '<span class="' + sgn(f.rs) + '">' + _satNum(f.rs, 2, 1) + '%</span>';
      case 'ret': return '<span class="' + sgn(f.ret) + '">' + _satNum(f.ret, 2, 1) + '%</span>';
      case 'pxret': return '<span class="' + sgn(f.pxret) + '">' + _satNum(f.pxret, 2, 1) + '%</span>';
      case 'mdd': return _satNum(f.mdd) + '%';
      case 'curdd': return _satNum(f.curdd) + '%';
      case 'vol': return _satNum(f.vol) + '%';
      default: return '—';
    }
  };
  var h = '<tr class="sat-tr' + (o ? ' sat-tr-open' : '') + (r.held ? ' sat-tr-held' : '') +
    '" onclick="satToggle(\'' + r.code + '\')">';
  cols.forEach(function (c) {
    h += '<td class="' + (_SAT_NUM[c[0]] ? 'num ' : '') + 'sat-c-' + c[0] + '">' + cell(c[0]) + '</td>';
  });
  h += '</tr>';
  if (o) h += '<tr class="sat-detail"><td colspan="' + cols.length + '">' + _satDetail(r) + '</td></tr>';
  return h;
}

function satToggle(code) {
  if (_satOpen[code]) delete _satOpen[code]; else _satOpen[code] = 1;
  renderSat();
}

// 展開明細。評分明細要把有效權重與得分貢獻攤開，因為選用項缺值時權重會重新分攤，
// 不顯示的話同一個模式裡有些標的用四項、有些用三項，畫面上看不出來。
function _satDetail(r) {
  var t = r.t, f = r.f, j = _satData, h = '';

  h += '<div class="sat-d-grid">';

  // 一、評分明細
  h += '<div class="sat-d-box"><div class="sat-d-t">評分明細</div>';
  h += '<table class="sat-d-tb"><tr><th>指標</th><th class="num">原始值</th>' +
       '<th class="num">百分位</th><th class="num">設定權重</th>' +
       '<th class="num">有效權重</th><th class="num">得分貢獻</th></tr>';
  r.sc.parts.forEach(function (p) {
    h += '<tr><td>' + _satEsc(p.label) + (p.need ? '' : '<span class="sat-opt">選用</span>') + '</td>';
    h += '<td class="num">' + _satNum(p.raw) + '%</td>';
    h += '<td class="num">' + _satNum(p.pct, 1) + '</td>';
    h += '<td class="num">' + p.weight + '</td>';
    h += '<td class="num' + (Math.abs(p.eff - p.weight) > 0.01 ? ' sat-shift' : '') + '">' +
         _satNum(p.eff, 2) + '</td>';
    h += '<td class="num">' + _satNum(p.contrib, 2) + '</td></tr>';
  });
  h += '<tr class="sat-d-sum"><td>合計</td><td class="num">—</td><td class="num">—</td>' +
       '<td class="num">100</td><td class="num">100.00</td><td class="num">' +
       _satNum(r.sc.score, 2) + '</td></tr>';
  h += '</table>';
  if (r.sc.miss_opt.length) {
    h += '<div class="sat-d-n">缺「' + r.sc.miss_opt.map(function (k) { return SAT_LABEL[k]; }).join('、') +
         '」，它的權重已分攤到其他項，所以有效權重與設定權重不同（上表已標示）。</div>';
  }
  h += '<div class="sat-d-n">百分位跨全池 ' + (r.poolN || '') +
       ' 檔計算，不在類別內算：一個回撤三成五的標的，不會因為同類更慘就變成防禦標的。</div>';
  h += '</div>';

  // 二、計算說明
  h += '<div class="sat-d-box sat-d-wide"><div class="sat-d-t">計算說明</div>';
  h += '<table class="sat-d-tb sat-d-tb-w">';
  h += '<tr><td>起始交易日</td><td class="num">' + _satEsc(t.start) + '</td><td class="num">收盤 ' + _satNum(t.px0) + '</td></tr>';
  h += '<tr><td>截止交易日</td><td class="num">' + _satEsc(t.end) + '</td><td class="num">收盤 ' + _satNum(t.px) + '</td></tr>';
  h += '<tr><td>窗內交易日</td><td class="num">' + t.n + ' 天</td><td class="num">窗內除息 ' + t.n_ex + ' 次</td></tr>';
  h += '<tr><td>窗內配息合計</td><td class="num">' + _satNum(t.paid, 4) + '</td><td class="num">÷ 期初 ' + _satNum(t.px0) + ' ＝ 期間現金收益 ' + _satNum(t.cash_h) + '%</td></tr>';
  h += '<tr><td>近十二個月配息</td><td class="num">' + _satNum(r.rec.y12, 4) + '（' + r.rec.n_div12 + ' 次）</td><td class="num">÷ 現價 ' + _satNum(t.px) + ' ＝ 歷史殖利率 ' + (f.yield_h === null ? '未滿年不標' : _satNum(f.yield_h) + '%') + '</td></tr>';
  h += '<tr><td>含息（現金領出）</td><td class="num">' + _satNum(t.ret_cash, 2, 1) + '%</td><td class="num">（' + _satNum(t.px) + ' ＋ ' + _satNum(t.paid, 4) + '）÷ ' + _satNum(t.px0) + ' − 1</td></tr>';
  h += '<tr><td>含息（配息再投入）</td><td class="num">' + _satNum(t.ret_rein, 2, 1) + '%</td><td class="num">還原價期末 ÷ 還原價期初 − 1</td></tr>';
  if (t.rs !== null && t.rs !== undefined) {
    h += '<tr><td>相對強弱</td><td class="num">' + _satNum(t.rs, 2, 1) + '%</td><td class="num">減去全市場「' + _satEsc(r.rec.kind) + '」' + t.rs_n + ' 檔的中位數 ' + _satNum(t.rs_base, 2, 1) + '%</td></tr>';
  }
  h += '</table>';
  h += '<div class="sat-d-n">歷史殖利率固定用近十二個日曆月，期間各項用選定的 ' + _satCfg.bars +
       ' 個交易日。兩個起點不同，切到 63 日時歷史殖利率不會變成三個月的配息收益率。</div>';
  h += '</div>';

  // 三、部位風險。市值取自庫存，不在匯出檔裡。
  h += '<div class="sat-d-box"><div class="sat-d-t">部位風險</div>';
  var mdd = Math.abs(f.mdd || 0) / 100 * (_satCfg.stress || 1);
  var tot = _satTotalMv(_satHold());
  if (!tot) {
    h += '<div class="sat-d-n">庫存還沒載入，算不出總資產，所以配置額度留白。先到庫存頁連線一次。</div>';
  } else {
    var cap = mdd ? (_satCfg.budget / 100 / mdd * tot) : 0;
    var mv = r.mv || 0;
    h += '<table class="sat-d-tb">';
    h += '<tr><td>歷史最大回撤</td><td class="num">' + _satNum(f.mdd) + '%</td>' +
         '<td class="num">壓力 ' + (_satCfg.stress || 1) + ' 倍 → ' + _satNum(-mdd * 100) + '%</td></tr>';
    h += '<tr><td>目前持有市值</td><td class="num">' + (r.mv == null ? '未持有' : Math.round(mv).toLocaleString('zh-TW')) + '</td>' +
         '<td class="num">情境損失 ' + Math.round(mv * mdd).toLocaleString('zh-TW') + '</td></tr>';
    h += '<tr><td>回撤情境配置額度</td><td class="num">' + Math.round(cap).toLocaleString('zh-TW') + '</td>' +
         '<td class="num">占總資產 ' + _satNum(cap / tot * 100) + '%</td></tr>';
    h += '<tr><td>剩餘額度</td><td class="num' + (cap - mv < 0 ? ' sat-over' : '') + '">' +
         Math.round(cap - mv).toLocaleString('zh-TW') + '</td>' +
         '<td class="num">' + (cap - mv < 0 ? '已超過設定' : '尚有額度') + '</td></tr>';
    h += '</table>';
    h += '<div class="sat-d-n">這是「重現同樣幅度」的情境換算，不是未來最大可能損失，' +
         '歷史最大回撤也可能被突破。多檔衛星同時下跌時，個別損失預算會累加，' +
         '單一標的 ' + _satCfg.budget + '% 不等於整體衛星部位的風險上限。</div>';
  }
  h += '<div class="sat-d-row">' + _satInp('budget', _satCfg.budget, '單一損失預算 %') +
       _satSel('stress', _satCfg.stress, [[1, '1 倍'], [1.25, '1.25 倍'], [1.5, '1.5 倍'], [2, '2 倍']], '回撤壓力倍數') + '</div>';
  h += '</div>';

  // 四、資料品質
  h += '<div class="sat-d-box"><div class="sat-d-t">資料品質</div>';
  h += '<table class="sat-d-tb">';
  h += '<tr><td>行情起訖</td><td class="num">' + _satEsc(r.rec.first) + ' ~ ' + _satEsc(r.rec.last) + '</td></tr>';
  h += '<tr><td>最長連續同價</td><td class="num">' + t.flat + ' 天</td></tr>';
  if (t.flat >= 3) {
    h += '<tr><td colspan="2" class="sat-d-n">連續三天以上收盤完全相同。可能是停止交易沿用前收，' +
         '也可能是成交清淡但真的收同價。快取沒有成交量，分不出是哪一種，所以只標示不修改。' +
         '橫盤會讓年化波動被低估、近 20 日報酬被稀釋。</td></tr>';
  }
  if (r.rec.kind === '其他債券') {
    h += '<tr><td colspan="2" class="sat-d-warn">信用分類待確認。這一類只代表「不是非投等債」，' +
         '不等於投資等級債：政府公債、公司債、金融債目前混在一起，' +
         '信用品質與存續期間都還沒分開。</td></tr>';
  } else if (r.rec.kind === '非投等債') {
    h += '<tr><td colspan="2" class="sat-d-warn">非投資等級債。價格波動小不代表信用風險低，' +
         '它另有違約與流動性風險，而這一頁的防禦分數完全沒有衡量那些。</td></tr>';
  }
  h += '</table></div>';

  h += '</div>';   // grid

  // 候選池操作
  h += '<div class="sat-d-act">';
  if (r.held) h += '<span class="sat-d-n">庫存裡有，一律參與評比。</span>';
  else if (r.state === 'watch') h += '<button class="btn-query" onclick="satPoolAct(event,\'' + r.code + '\',\'none\')">移出關注</button>';
  else h += '<button class="btn-query" onclick="satPoolAct(event,\'' + r.code + '\',\'watch\')">加入關注</button>';
  h += '<button class="btn-query" onclick="satPoolAct(event,\'' + r.code + '\',\'skip\')">永久排除</button>';
  h += '<span class="sat-d-n">永久排除會把它移出百分位母體，所以其他標的的分數會變。</span>';
  h += '</div>';
  return h;
}

function satPoolAct(ev, code, state) {
  if (ev) ev.stopPropagation();
  satPoolSet(code, state);
  if (state === 'skip') delete _satOpen[code];
  renderSat();
}

function renderSat() {
  var wrap = document.getElementById('wt-sat-wrap');
  if (!wrap) return;
  if (_satBusy && !_satData) { wrap.innerHTML = '<div class="sat-msg">讀取評比資料…</div>'; return; }
  if (!_satData) {
    wrap.innerHTML = '<div class="sat-msg">讀不到 data/sat-rank.json。' +
      '這份檔案由伺服器端每日匯出，不存在時這一頁沒有資料可算。' +
      '<button class="btn-query" onclick="startSat(true)">重試</button></div>';
    return;
  }
  var d = satCompute();
  if (!d) { wrap.innerHTML = '<div class="sat-msg">資料格式不符</div>'; return; }
  d.rows.forEach(function (r) { r.poolN = d.n; });

  var h = '';
  h += _satHead(d);
  h += _satFilters(d);
  h += _satModeBox(d);

  h += '<div class="sat-count">母體 ' + d.n + ' 檔　合格 ' + d.rows.length +
       ' 檔　風險門檻擋下 ' + d.blocked.length + ' 檔　資料不足 ' + d.short.length +
       ' 檔　畫面顯示 ' + d.shown.length + ' 檔</div>';

  var cols = _satCols();
  h += '<div class="sat-tbwrap"><table class="sat-tb"><thead><tr>';
  cols.forEach(function (c) {
    h += '<th class="' + (_SAT_NUM[c[0]] ? 'num ' : '') + 'sat-c-' + c[0] + '">' + _satEsc(c[1]) + '</th>';
  });
  h += '</tr></thead><tbody>';
  if (!d.shown.length) h += '<tr><td colspan="' + cols.length + '" class="sat-msg">目前的篩選條件沒有符合的標的</td></tr>';
  d.shown.forEach(function (r, i) { h += _satRow(r, i + 1); });
  h += '</tbody></table></div>';
  h += '<div class="sat-note-s">名次依畫面結果連續編號，括號裡是未套用畫面篩選前的合格排名（分數不變）。' +
       '點一列展開評分明細、計算說明、部位風險與資料品質。</div>';

  // 擋下與資料不足：預設收合，列出原因
  if (d.blocked.length) {
    h += '<details class="sat-det"><summary>風險門檻擋下的 ' + d.blocked.length + ' 檔</summary><table class="sat-tb sat-tb-s"><tbody>';
    d.blocked.sort(function (a, b) { return (b.sc.score || 0) - (a.sc.score || 0); });
    d.blocked.forEach(function (r) {
      h += '<tr><td class="code">' + _satEsc(r.code) + '</td><td>' + _satEsc(r.rec.name) +
        '</td><td class="num">' + _satNum(r.t.px) + '</td><td class="num">' + _satNum(r.sc.score, 1) +
        '</td><td>' + _satEsc(r.why) + '</td></tr>';
    });
    h += '</tbody></table></details>';
  }
  if (d.short.length) {
    var cnt = {};
    d.short.forEach(function (r) { r.sc.miss_need.forEach(function (k) { cnt[k] = (cnt[k] || 0) + 1; }); });
    var a = [];
    for (var k in cnt) a.push((SAT_REASON[k] || ('缺' + SAT_LABEL[k])) + ' ' + cnt[k] + ' 檔');
    h += '<details class="sat-det"><summary>資料不足的 ' + d.short.length + ' 檔（' + a.join('、') + '）</summary><table class="sat-tb sat-tb-s"><tbody>';
    d.short.forEach(function (r) {
      h += '<tr><td class="code">' + _satEsc(r.code) + '</td><td>' + _satEsc(r.rec.name) +
        '</td><td class="num">' + _satNum(r.t.px) + '</td><td>' +
        r.sc.miss_need.map(function (x) { return SAT_REASON[x] || ('缺 ' + SAT_LABEL[x]); }).join('、') + '</td></tr>';
    });
    h += '</tbody></table>';
    h += '<div class="sat-d-n">必要項缺值一律不給分，不把權重攤到其他項。攤掉的話，' +
         '同樣標示同一個模式，有些標的用四項計分、有些只用三項，分數就不能互相比較。</div>';
    h += '</details>';
  }

  // 篩選漏斗
  h += '<details class="sat-det"><summary>候選池怎麼來的（各階段檔數）</summary><table class="sat-tb sat-tb-s"><tbody>';
  var prev = null;
  (d.j.funnel || []).forEach(function (x) {
    h += '<tr><td>' + _satEsc(x[0]) + '</td><td class="num">' + x[1] + '</td><td class="num">' +
      (prev !== null && prev > x[1] ? '剔除 ' + (prev - x[1]) : '') + '</td></tr>';
    prev = x[1];
  });
  h += '</tbody></table>';
  h += '<div class="sat-d-n">條件是：有分類資料、不是三檔核心、屬於非投等債／主動式／新上市／產業主題其中之一或已經持有、' +
       '在選定的觀察期內有完整行情。單價上限與風險門檻是畫面篩選，不影響母體。</div>';
  h += '</details>';

  // 已排除清單
  var pool = satPoolLoad(), sk = [];
  for (var c in pool) if (pool[c] === 'skip') sk.push(c);
  if (sk.length) {
    h += '<details class="sat-det"><summary>已永久排除的 ' + sk.length + ' 檔</summary><table class="sat-tb sat-tb-s"><tbody>';
    sk.sort().forEach(function (c) {
      var rec = d.j.codes[c];
      h += '<tr><td class="code">' + _satEsc(c) + '</td><td>' + _satEsc(rec ? rec.name : '') +
        '</td><td><button class="btn-query" onclick="satPoolAct(event,\'' + c + '\',\'none\')">恢復候選</button></td></tr>';
    });
    h += '</tbody></table><div class="sat-d-n">排除的紀錄存在瀏覽器裡，隔天重抓資料不會自動冒出來。</div></details>';
  }

  h += '<div class="sat-foot">核心持股 ' + (d.j.core || []).join('、') +
       ' 固定不動，不參與衛星排名。這一頁不給傾向，也不做配息月份互補。</div>';
  wrap.innerHTML = h;
}
