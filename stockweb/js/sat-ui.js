// 衛星 ETF 評比（V2）的畫面。計分在 sat.js，這裡只負責畫。
//
// 這一頁要回答什麼
//   核心 00918／00922／00923 固定不動，不參與排名。這一頁只處理其餘衛星部位：
//   在四種用途底下，候選標的各自落在什麼位置。
//
// 資料來源：data/sat-rank.json（伺服器端每日匯出），持股市值取自庫存頁。
// 不做什麼：不給傾向，不建議買賣，不做配息月份互補。

// cc 賣出選擇權權利金要獨立，不能併進 c。00918 的 100% 是賣股價差、一次性；
// 00406A 的 100% 是 covered call 權利金、策略性可重複，壓力情境裡的意義相反。
var SAT_SRC = ['d', 'i', 'e', 'c', 'cc', 'o'];
var SAT_SRCNAME = { d: '股利所得', i: '利息所得', e: '收益平準金',
                    c: '已實現資本利得', cc: '賣出選擇權權利金', o: '其他所得' };
// 每一種來源要看的風險不同，所以不合併成一個「風險高低」。
//
// 收益平準金尤其不能跟已實現資本利得當成同一種風險。它的設計目的是避免新申購
// 資金稀釋原有受益人的可分配收益，是申購時的會計分配機制，不等於基金虧損，
// 也不等於拿新投資人的錢付舊投資人。我前一版寫「那是新申購者的本金」，
// 那句話會讓人以為是後者。要看的是申購規模、收益累積與分配政策。
var SAT_SRCNOTE = {
  d: '企業獲利與股利政策變化',
  i: '利率、信用、違約與匯率',
  e: '申購規模、收益累積與分配政策',
  c: '可供分配的已實現獲利能否延續',
  cc: '波動率、履約價與策略損益；收到的權利金不等於策略淨利',
  o: '需進一步查明來源'
};
// 做獨立壓力試算的來源。股利與利息另外併成「本業」一列，因為它們的
// 風險成因相近，而且是現金收入裡最可重複的部分。
var SAT_STRESS = ['c', 'e', 'cc', 'o'];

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
  // 核心持股要從角色設定讀，先確保它載入過，否則第一次進頁會顯示成「尚未指定」。
  if (typeof hdRoleLoad === 'function') { try { await hdRoleLoad(); } catch (e) {} }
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
// 核心持股＝持股評比頁指定角色為「核心」的那幾檔。資料在 Firestore 的個人文件，
// 不在評比資料檔裡。還沒載入或沒指定時回空陣列，畫面改說怎麼指定。
function _satCore() {
  if (typeof _hdRoleMap !== 'function') return [];
  var m = _hdRoleMap() || {}, out = [];
  for (var c in m) if (m[c] === 'core') out.push(c);
  return out.sort();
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
    // 匯出檔含所有有行情的 ETF（核心三檔在內），因為換股試算要比的兩檔
    // 不一定都在候選池裡。排名母體只收 rank_ok 的，核心一律不排名。
    // 這一行決定百分位的母體，改動它會改到每一檔的分數。
    if (!j.codes[c].rank_ok) continue;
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

// 配息走向。只標示，不計分。
//
// 走向的判定直接呼叫 ETF 評比頁的 _esTrend，不另外寫一份：
// 同一件事兩套邏輯，遲早會對不起來。它吃的是舊到新的金額序列，
// 匯出檔存的是新到舊，所以要反轉。
//
// 實測 2026-12-19：
//   00984D 0.085 連八期不動　→ 固定，最近一期 0%
//   00990B 0.080 → 0.080 → 0.077 → 0.074　→ 連降，最近一期 -3.75%
//   00988B 連升
// 已公告未除息的那一期要算進去。
//   00990B 已公告 2026-12-23 配 0.074。只看已除息的三期是 0.080 → 0.080
//   → 0.077，只有一次調整，判成「轉降」；接上公告值變成連兩次調降，
//   判成「連降」。ETF 評比頁算的就是四期、標「連降」，兩頁必須一致，
//   不然同一檔在兩個畫面給出不同的走向，使用者沒辦法判斷該信哪一個。
//   公告值的來源是 etf-div-next.json，跟 ETF 評比頁同一份。
//   它還沒除息，投信理論上改得動，所以提示文字會標出哪一期是公告值。
function satDivTrend(rec, code) {
  var sq = (rec && rec.divseq) ? rec.divseq.slice() : null;
  if (!sq || !sq.length) return null;
  // 公告值在 div-mix.js 的 _dmNext 裡，跟 ETF 評比頁同一份來源。
  var nx = (typeof _dmNext !== 'undefined' && _dmNext) ? _dmNext[String(code)] : null;
  var pend = null;
  if (nx && nx.amt > 0 && nx.ex && (!sq.length || nx.ex > sq[0][0])) {
    pend = [nx.ex, nx.amt];
    sq.unshift(pend);
  }
  if (sq.length < 2) return null;
  var amt = sq.map(function (x) { return x[1]; }).reverse();   // 轉成舊到新
  var name = (typeof _esTrend === 'function') ? _esTrend(amt) : null;
  if (!name) return null;
  var chg = (rec.divchg1 === null || rec.divchg1 === undefined) ? null : rec.divchg1;
  var cls = /升/.test(name) ? 'up' : (/降/.test(name) ? 'dn' : 'flat');
  var first = amt[0], last = amt[amt.length - 1];
  var all = first ? (last / first - 1) * 100 : null;
  var tip = sq.length + ' 期：' +
    sq.slice(0, 6).map(function (x) {
      return x[0].slice(2) + ' ' + x[1] + (pend && x === pend ? '（已公告未除息）' : '');
    }).join('　') +
    (sq.length > 6 ? ' …' : '') +
    '\n最近一期變化 ' + (chg === null ? '—' : (chg > 0 ? '+' : '') + chg.toFixed(2) + '%') +
    '　整段 ' + (all === null ? '—' : (all > 0 ? '+' : '') + all.toFixed(2) + '%') +
    '\n只標示，不計分。已公告未除息的金額不算在內。';
  return { name: name, cls: cls, chg: chg, tip: tip, seq: sq };
}

// 畫面空白時，說出是哪一個條件把它清空的。
//
// 「目前的篩選條件沒有符合的標的」等於沒說。實際遇到的是：收益增強模式
// 合格 17 檔裡一檔市值型都沒有，選了市值型就空白，而原因不在篩選本身，
// 在於市值型全被風險門檻擋掉了。使用者看不到這一層，只會覺得篩選壞了。
function _satEmptyWhy(d) {
  if (!d.rows.length) {
    return '這個模式下沒有任何標的通過風險門檻（母體 ' + d.n + ' 檔，擋下 ' +
           d.blocked.length + ' 檔，資料不足 ' + d.short.length + ' 檔）。' +
           '把風險接受度調寬，或換一個模式。';
  }
  // 一次放掉一個條件，看是誰造成空白
  var tests = [
    ['kind', '類型「' + _satCfg.kind + '」'],
    ['hold', '持有狀態'],
    ['pxmax', '單價上限 ' + _satCfg.pxmax + ' 元'],
    ['ymin', '最低歷史殖利率 ' + _satCfg.ymin + '%']
  ];
  var hits = [];
  tests.forEach(function (t) {
    var k = t[0], v = _satCfg[k];
    if (v === '' || v === null || v === undefined) return;
    var n = d.rows.filter(function (r) {
      if (k === 'kind') return r.rec.kind === v;
      if (k === 'hold') return v === 'y' ? r.held : !r.held;
      if (k === 'pxmax') return !(r.t.px > v);
      if (k === 'ymin') return !(r.f.yield_h === null || r.f.yield_h < v);
      return true;
    }).length;
    if (!n) hits.push(t[1]);
  });
  if (hits.length === 1 && _satCfg.kind && hits[0].indexOf('類型') === 0) {
    return '合格的 ' + d.rows.length + ' 檔裡沒有「' + _satCfg.kind + '」。' +
           '這一類不是沒有標的，是在「' + SAT_MODES[_satCfg.mode].name +
           '」模式下全被風險門檻或資料條件擋掉了。換個模式或放寬風險接受度再看。';
  }
  if (hits.length) {
    return '合格的 ' + d.rows.length + ' 檔裡，' + hits.join('、') +
           ' 這個條件沒有符合的標的。';
  }
  return '合格的 ' + d.rows.length + ' 檔裡，幾個篩選條件疊起來之後沒有同時符合的標的。' +
         '先放掉其中一個再看。';
}

// 長短期走勢判讀。只標示，不計分。
//
// 為什麼要三個期間一起看
//   00927 群益半導體收益的 252 日含息報酬是 +62.64%，年度排名很高。
//   但那是前半段賺的：拆成兩段，前 126 日 +106.88%、後 126 日 -21.38%
//   （直接從含息還原序列切，複利相乘回推完整期間，差 0.0000）。
//   目前回撤 -27.92%。同期 00934 是前 +44.47%、後 -3.26%。
//   只看年度報酬，00927 領先 22.88pp；只看近半年，00934 領先 18.12pp。
//   這是兩種完全不同的決策意義，單一期間分不出來。
//
// 期間選 252／126／20
//   長期看一年、中期看半年、短期看一個月。前一版用 20／60／120，
//   那三個都偏短，一年的大漲落在觀察範圍外，00927 只會顯示「近期回升」，
//   看不出它其實是「一年大賺、半年在跌、最近一個月反彈」。
//
// 期間不足的標的
//   新上市的沒有 252 日甚至 126 日。缺哪一段就說缺哪一段，不拿短的頂替，
//   也不當成零。00984D 2026-02 上市，只有中短期可判讀。
//
// 異常漲跌的尺度另外算（伺服器端的標準化值），跟這裡的方向判讀是兩回事。
var SAT_TREND = {
  ppp: '長中短期上漲', ppn: '短期回檔', pnp: '中期下跌、短期反彈', pnn: '中短期轉弱',
  npp: '中短期回升', npn: '中期回升、短期回檔', nnp: '下跌中反彈', nnn: '長中短期下跌'
};
function satTrend(t, rec) {
  var d20 = t.mom;
  if (d20 === null || d20 === undefined) return { key: '', name: '—', ab: '' };

  // 異常漲跌：5 日跟歷史 5 日比、20 日跟歷史 20 日比，取絕對值大的那個標。
  var ab = '', top = null;
  [['5日', t.z5], ['20日', t.z20]].forEach(function (x) {
    if (x[1] === null || x[1] === undefined) return;
    if (!top || Math.abs(x[1]) > Math.abs(top[1])) top = x;
  });
  if (top) {
    var az = Math.abs(top[1]);
    if (az >= 3) ab = top[0] + (top[1] > 0 ? '劇烈上漲' : '劇烈下跌');
    else if (az >= 2) ab = top[0] + (top[1] > 0 ? '異常上漲' : '異常下跌');
  }

  var tiers = (rec && rec.tier) || {};
  var lt = tiers['252'] ? tiers['252'].ret_rein : null;   // 長期：一年
  var mt = tiers['126'] ? tiers['126'].ret_rein : null;   // 中期：半年
  if (lt === null && mt === null) {
    return { key: 'na', name: '期間不足', ab: ab, z: top, lt: lt, mt: mt, st: d20 };
  }
  // lt、mt、st 一律帶回去，不管走哪一條分支。
  // 原本「未滿一年」那一條沒帶，游標移上去看到的中期是「—」，
  // 但判定本身用的就是 126 日的數字，等於畫面說沒有、程式卻拿它判了。
  // 00984D 的 126 日含息是 -0.54%，算得出來卻顯示無，就是這個漏。
  var base = { ab: ab, z: top, lt: lt, mt: mt, st: d20 };
  var put = function (key, name, partial) {
    base.key = key; base.name = name; if (partial) base.part = 1;
    return base;
  };
  if (lt === null) {
    // 沒有一年資料，只判中短期。不拿半年頂替一年。
    return put(
      (mt > 0 ? (d20 > 0 ? 'np' : 'nn') : (d20 > 0 ? 'nnp' : 'nnn')),
      (mt > 0 ? (d20 > 0 ? '中短期上漲' : '中期上漲、短期回檔')
              : (d20 > 0 ? '下跌中反彈' : '中短期下跌')) + '（未滿一年）', 1);
  }
  var k = (lt > 0 ? 'p' : 'n') + (mt > 0 ? 'p' : 'n') + (d20 > 0 ? 'p' : 'n');
  return put(k, SAT_TREND[k] || '混合');
}

// ── 畫面 ──// ── 畫面 ──────────────────────────────────────────────────────────────

function _satSel(id, cur, opts, label, off) {
  // off 有值代表這個選項在目前狀態下不會改變任何結果：停用它並把原因寫在旁邊。
  // 留著能點、點了沒反應最糟，使用者會以為程式壞了。
  var h = '<label class="sat-f' + (off ? ' sat-f-off' : '') + '"><span>' + label +
    (off ? '<span class="sat-f-why" title="' + _satEsc(off) + '">停用</span>' : '') +
    '</span><select' + (off ? ' disabled title="' + _satEsc(off) + '"' : '') +
    ' onchange="satSet(\'' + id + '\',this.value)">';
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
  // 類型選項要帶上「這個模式下有幾檔合格」。
  //
  // 篩選是套在合格名單上，不是套在母體上。收益增強模式合格 17 檔裡一檔
  // 市值型都沒有，選下去就是空白表。選單上看不出這件事，使用者會以為
  // 篩選壞了，實際上是這個類型在這個模式下全被風險門檻擋掉。
  var qk = {};
  (d.rows || []).forEach(function (r) { qk[r.rec.kind] = (qk[r.rec.kind] || 0) + 1; });
  var ko = [['', '全部類型（' + (d.rows || []).length + '）']];
  Object.keys(kinds).sort().forEach(function (k) {
    ko.push([k, k + '（' + (qk[k] || 0) + '）']);
  });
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
  // 含息報酬只影響「期間報酬」這一個欄位。收益增強看的是歷史殖利率與
  // 價格報酬，歷史價格防禦看的是回撤與波動，兩者都沒把期間報酬納入計分，
  // 所以切換再投入或現金領出，分數一個字都不會變。
  // 原本照樣顯示成可切換，點了完全沒反應。
  var mw = SAT_MODES[_satCfg.mode];
  var useRet = (mw.need && mw.need.ret != null) || (mw.opt && mw.opt.ret != null);
  h += _satSel('rein', _satCfg.rein, [[1, '配息再投入'], [0, '配息現金領出']], '含息報酬',
    useRet ? '' : mw.name + '不把期間報酬納入計分，切換這一項分數不會變。' +
                  '資本利得與攻守均衡模式才會用到。');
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
// 配息走向放在所有模式，不只收益增強。
//
// 價格穩定、配息穩定、配息來源是三個互相不能取代的風險面向：
//   價格穩定　投入的資產可能跌多少
//   配息穩定　每單位能領到的錢是不是持續減少
//   配息來源　分配出去的錢主要來自哪裡
// 歷史價格防禦模式只量第一項，所以 00990B 連三期調降配息還是排第一。
// 這一欄把第二項擺到同一列，看得到才否決得了。只顯示，不計分。
var _SAT_TAIL = [['dvtrend', '配息走向'], ['d20', '近20日'], ['d60', '近60日'],
                 ['trend', '近期走勢']];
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
  var tr = satTrend(t, r.rec);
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
        return '<span class="sat-send" title="加入換股試算的買入候選" ' +
          'onclick="event.stopPropagation();swsSendToSwap(\'' + r.code + '\')">⇄</span>' +
          (r.held ? '<span class="sat-tag-hold">持有</span>'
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
        var tip = '長期252日 ' + (tr.lt === undefined || tr.lt === null ? '—' : _satNum(tr.lt, 2, 1) + '%') +
          '　中期126日 ' + (tr.mt === undefined || tr.mt === null ? '—' : _satNum(tr.mt, 2, 1) + '%') +
          '　短期20日 ' + _satNum(t.mom, 2, 1) + '%' +
          '\n60日 ' + _satNum(t.d60, 2, 1) + '%　120日 ' + _satNum(t.d120, 2, 1) + '%' +
          (t.z20 !== null && t.z20 !== undefined
            ? '\n標準化 5日 ' + t.z5 + '　20日 ' + t.z20 +
              '（歷史同天期標準差 ' + _satNum(t.z5sd) + '% / ' + _satNum(t.z20sd) + '%，樣本 ' + t.zn + '）'
            : '');
        return '<span class="sat-tr-' + tr.key + '" title="' + _satEsc(tip) + '">' +
          _satEsc(tr.name) + '</span>' +
          (tr.ab ? '<span class="sat-ab" title="超過兩個歷史同天期標準差">' + _satEsc(tr.ab) + '</span>' : '');
      case 'dvtrend': {
        var dv = satDivTrend(r.rec, r.code);
        if (!dv) return '<span class="sat-dim">—</span>';
        return '<span class="sat-dv-' + dv.cls + '" title="' + _satEsc(dv.tip) + '">' +
          _satEsc(dv.name) + '</span>' +
          (dv.chg === null ? '' :
            '<span class="sat-sub"> ' + (dv.chg > 0 ? '+' : '') + dv.chg.toFixed(1) + '%</span>');
      }
      case 'd20': return '<span class="' + sgn(t.mom) + '">' + _satNum(t.mom, 2, 1) + '%</span>';
      case 'd60': return '<span class="' + sgn(t.d60) + '">' + _satNum(t.d60, 2, 1) + '%</span>';
      case 'yield_h':
        return f.yield_h === null
          ? '<span class="sat-na" title="上市未滿十二個月，不標成完整殖利率">未滿年</span>'
          : _satNum(f.yield_h) + '%';
      case 'divchg':
        // 年度成長可能來自極低基期，所以同時給最近一期的變化
        return (f.divchg === null ? '—' : '<span class="' + sgn(f.divchg) + '">' + _satNum(f.divchg, 1, 1) + '%</span>') +
          // 最近一期與近期方向要分開。00934 最近一期 -20%，但近三月合計
          // 仍比前三月高 50.54%，單次減配不等於趨勢反轉。
          (r.rec.divchg1 !== null && r.rec.divchg1 !== undefined
            ? '<span class="sat-sub" title="最近一期相對前一期（單次減配不等於趨勢反轉）">一期 ' +
              _satNum(r.rec.divchg1, 1, 1) + '%' +
              (r.rec.divchg3 !== null && r.rec.divchg3 !== undefined
                ? '　近3月 ' + _satNum(r.rec.divchg3, 1, 1) + '%' : '') + '</span>' : '');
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

  // 四、配息來源。資料與加權邏輯都用 div-mix.js，不另外存一份。
  var sc = (typeof dmAmtMix === 'function') ? dmAmtMix(r.code, 12, r.rec.y12, _satData.asof) : null;
  if (sc && (sc.have > 0 || sc.full > 0)) {
    var lp = ((typeof dmLatest === 'function') ? dmLatest(r.code) : null) || {};
    // 近三期：十二個月的金額加權占比會把近期的結構改變壓平。
    //
    // 00984D 共同 126 日那段平準金占配息 30.79%，但最近兩期已經是
    // 其他所得 100%、平準金 0，配息金額仍維持 0.085。只看年度那一欄
    // 讀不出這個轉變，只看最近一期又可能是單期的偶然。三期是中間刻度。
    //
    // 起點取第四新的除息日，這樣視窗剛好罩住最近三期。
    // 只有三期或更少的，視窗就是整段：原本回傳 null 整欄變「—」，
    // 而 00990B 恰好只有三期，等於最需要看的那一檔看不到。
    var sq3 = (r.rec.divseq || []);
    var from3 = sq3.length > 3 ? sq3[3][0] : (sq3.length ? '0000-00-00' : null);
    var s3 = (from3 && typeof dmAmtMix === 'function')
      ? dmAmtMix(r.code, 0, 0, _satData.asof, from3) : null;
    var yc = function (am) { return t.px ? _satNum(am / t.px * 100) + '%' : '—'; };
    h += '<div class="sat-d-box sat-d-wide"><div class="sat-d-t">配息來源</div>';
    h += '<table class="sat-d-tb"><tr><th>來源</th><th class="num">最近一期</th>' +
         '<th class="num">近三期</th>' +
         '<th class="num">近12月金額</th><th class="num">占全年配息</th>' +
         '<th class="num">殖利率貢獻</th><th>要看的風險</th></tr>';
    SAT_SRC.forEach(function (k) {
      var am = sc.amt[k] || 0, p = sc.pct[k];
      var p3 = (s3 && s3.pct) ? s3.pct[k] : undefined;
      if (!am && !p && !lp[k] && !p3) return;
      h += '<tr><td>' + SAT_SRCNAME[k] + '</td>';
      h += '<td class="num">' + (lp[k] === undefined ? '—' : _satNum(lp[k]) + '%') + '</td>';
      h += '<td class="num">' + (p3 === undefined || p3 === null ? '—' : _satNum(p3) + '%') + '</td>';
      h += '<td class="num">' + _satNum(am, 4) + '</td>';
      h += '<td class="num">' + (p === null ? '—' : _satNum(p) + '%') + '</td>';
      h += '<td class="num">' + yc(am) + '</td>';
      h += '<td class="sat-opt">' + SAT_SRCNOTE[k] + '</td></tr>';
    });
    // 沒申報組成的那部分獨立一列。它不是「其他所得」，是「不知道」。
    if (sc.miss > 0.00005) {
      h += '<tr class="sat-d-miss"><td>尚未申報組成</td><td class="num">—</td><td class="num">—</td>' +
           '<td class="num">' + _satNum(sc.miss, 4) + '</td>' +
           '<td class="num">' + _satNum(sc.missPct) + '%</td>' +
           '<td class="num">' + yc(sc.miss) + '</td>' +
           '<td class="sat-opt">配息已發放，公開資訊觀測站的組成申報還沒補</td></tr>';
    }
    h += '<tr class="sat-d-sum"><td>全年配息</td><td class="num">—</td>' +
         '<td class="num">' + _satNum(sc.full, 4) + '</td><td class="num">100.00%</td>' +
         '<td class="num">' + yc(sc.full) + '</td>' +
         '<td class="sat-opt">' + (sc.cover !== null
           ? '來源資料涵蓋 ' + _satNum(sc.cover) + '%（' + sc.nHave + '/' + sc.n + ' 期）' : '') +
         '</td></tr>';
    h += '</table>';

    // 各來源獨立壓力試算。
    //
    // 不預設哪一種來源永遠不減。前一版把資本利得與平準金綁在一起減、權利金
    // 完全不減，那會讓權利金型 ETF 在壓力情境裡先天占便宜：00406A 近12月
    // 100% 是權利金，照那個算法它的配息完全不受影響，等於宣稱 covered call
    // 的收入不受市場影響。實際上權利金金額隨波動率、履約價與到期時間變動，
    // 而且賣買權會犧牲部分上漲收益，收到的權利金不等於策略淨利。
    //
    // 每一種來源的風險成因不同，所以分開列，由看的人自己決定哪一種值得擔心。
    var any = SAT_STRESS.filter(function (k) { return (sc.amt[k] || 0) > 0.00005; });
    if (any.length && t.px) {
      h += '<div class="sat-d-t" style="margin-top:8px">壓力試算（各來源獨立，其他不變）</div>';
      h += '<table class="sat-d-tb"><tr><th>情境</th><th class="num">模擬年配</th>' +
           '<th class="num">模擬殖利率</th><th class="num">投入 100 萬年收</th>' +
           '<th class="num">相對現況</th></tr>';
      var base = sc.full, by = t.px;
      any.forEach(function (k) {
        [50, 100].forEach(function (cut) {
          var am = base - (sc.amt[k] || 0) * cut / 100, y = am / by * 100;
          h += '<tr><td>' + SAT_SRCNAME[k] + (cut === 100 ? ' 歸零' : ' 減半') + '</td>';
          h += '<td class="num">' + _satNum(am, 4) + '</td>';
          h += '<td class="num">' + _satNum(y) + '%</td>';
          h += '<td class="num">' + Math.round(y * 10000).toLocaleString('zh-TW') + '</td>';
          h += '<td class="num">' + _satNum((am / base - 1) * 100, 2, 1) + '%</td></tr>';
        });
      });
      // 本業（股利＋利息）縮減，跟上面幾項是不同性質的風險
      var core = (sc.amt.d || 0) + (sc.amt.i || 0);
      if (core > 0.00005) {
        var am2 = base - core * 0.2, y2 = am2 / by * 100;
        h += '<tr><td>股利與利息縮減 20%</td><td class="num">' + _satNum(am2, 4) + '</td>';
        h += '<td class="num">' + _satNum(y2) + '%</td>';
        h += '<td class="num">' + Math.round(y2 * 10000).toLocaleString('zh-TW') + '</td>';
        h += '<td class="num">' + _satNum((am2 / base - 1) * 100, 2, 1) + '%</td></tr>';
      }
      h += '</table>';
      h += '<div class="sat-d-n">減幅是固定刻度（減半、歸零、本業減兩成），' +
           '不是對這幾檔的預測，也沒有機率。它只回答一句話：' +
           '那一塊錢沒了的話，現金收入剩多少。尚未申報組成的部分不列入試算，' +
           '因為不知道它屬於哪一種。</div>';
    }

    h += '<div class="sat-d-n">占比用金額加權，分母是全年實際配息，不是有來源資料的那部分。' +
         '00981D 的 2026-07-16 與 08-18 各配 0.070 元，公開資訊觀測站的組成申報到十二月' +
         '仍未補；用有資料的部分當分母，占比會加總到 100%，看起來完整，' +
         '殖利率貢獻卻從 8.70% 掉成 7.31%。候選池 63 檔裡有 10 檔有這個落差。' +
         '把已知來源攤成全部配息的 100% 更糟，那等於宣稱沒申報的那幾期組成跟已申報的一樣，' +
         '而那正是不知道的事。' +
         '不把各期百分比平均的理由也一樣：00934 十二期直接平均資本利得是 79.28%，' +
         '金額加權 89.93%，差 10.65 個百分點，因為金額最大的那幾期剛好都是 100% 資本利得。' +
         '「關注股票」那一頁用的是另一種加權（最新一期權重最高），' +
         '回答的是「組成的趨勢往哪走」，這裡回答的是「這一年實際領到的錢從哪來」。' +
         (sc.odd.length ? '有 ' + sc.odd.length + ' 期的占比合計不等於 100，已列入但請留意。' : '') +
         '公告是預估組成，最終以收益分配通知書為準，所以只呈現不評分。</div>';
    h += '</div>';
  }

  // 五、資料品質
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
  if (!d.shown.length) {
    h += '<tr><td colspan="' + cols.length + '" class="sat-msg">' + _satEmptyWhy(d) + '</td></tr>';
  }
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
  h += '<div class="sat-d-n">條件是：有分類資料、不是你指定的核心持股、屬於非投等債／主動式／新上市／產業主題其中之一或已經持有、' +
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

  // 核心持股從使用者自己的角色設定讀，不從評比資料檔讀。
  // 評比資料檔會進網站目錄，寫死在裡面等於把持股攤在檔案上；角色設定存在
  // Firestore 的個人文件裡，只有本人讀得到。
  var core = _satCore();
  h += '<div class="sat-foot">' +
       (core.length ? '核心持股 ' + core.map(_satEsc).join('、') + ' 固定不動，不參與衛星排名。'
                    : '核心持股在持股評比頁指定角色為「核心」，指定後固定不動，不參與衛星排名。') +
       '這一頁不給傾向，也不做配息月份互補。</div>';
  wrap.innerHTML = h;
}
