// 股利總管 Web — 衛星 ETF 評比（V2）的計分引擎
//
// 這一頁在回答什麼
//   核心 00918／00922／00923 固定不動，不參與排名。這一頁只處理其餘的衛星部位：
//   在四種用途底下，候選標的各自落在什麼位置。
//
// 資料從哪來
//   data/sat-rank.json，由伺服器端的 sat-export.py 每日匯出。
//   匯出的是每一檔的原始指標，不是分數。百分位與加權在這裡算，所以切換模式、
//   風險門檻、觀察期、類別都是即時的，不必每種組合都先算好。
//   日線本身有上千天乘兩百多檔，不能送進瀏覽器，所以指標在伺服器端算完。
//
// 匯出檔裡沒有個人資料
//   stockweb/data/ 在版控內，而這是公開 repo。所以匯出檔沒有持股名單、股數、
//   成本、市值、總資產。哪幾檔是持有的、持有多少，這裡拿庫存自己比對。
//   部位試算因此在瀏覽器裡算。
//
// 計分規則（與伺服器端的 modes.py 必須完全一致，有逐檔比對測試）
//   權重取五的倍數，不做細調：相關係數 0.82 不代表權重該給 82%。
//   必要項缺任一項就列資料不足，不把權重攤到其他項，否則同一個模式裡
//   有些標的用四項計分、有些用三項。選用項缺了才分攤，而且畫面要標出來。
//   百分位跨全池算，不在類別內算：一個回撤三成五的標的，不會因為同類更慘
//   就變成防禦標的。要限定類別用篩選，不要用百分位母體暗中限定。

var SAT_URL = 'data/sat-rank.json';
var SAT_POOL_LS = 'sat_pool_v1';     // 候選池狀態：{ code: 'watch'|'skip'|'none' }
var SAT_CFG_LS = 'sat_cfg_v1';       // 畫面設定

// 值越低越好的只有波動率。
//
// 第一版把最大回撤、目前回撤、期間價格報酬也放進來，那是看名字歸類，沒有看值。
// 這三個存的都是越大越好的數：最大回撤 -3.07 比 -48.68 好，目前回撤 -1.91 比
// -47.66 好，期間價格報酬 +36% 比 -27% 好。標反之後排序整個顛倒，防禦模式把
// 跌最慘的選為最防禦。這種錯不會報錯，分數照樣算得出來，只是意思相反。
var SAT_LOW = { vol: 1 };

// 不是指標，只是資料不足清單裡的理由標籤
var SAT_REASON = {
  __pay_none: '投信公告不分配收益',
  __pay_zero12: '近十二個月零配息（過去配過）',
  __pay_first: '上市未滿一年，尚未首次配息',
  __pay_partial: '上市未滿一年，年度配息還不完整'
};

var SAT_LABEL = {
  yield_h: '歷史殖利率', cash_h: '期間現金收益', pxret: '期間價格報酬',
  divchg: '配息變化', ret: '期間含息', mom: '近期動能', rs: '相對強弱',
  mdd: '最大回撤', vol: '年化波動', curdd: '目前回撤'
};

var SAT_MODES = {
  income: {
    name: '收益增強',
    need: { yield_h: 40, pxret: 25 },
    opt: { divchg: 20, mdd: 15 },
    needPayout: 1,
    why: '提高整體現金收入。殖利率只看配出來多少，不看配完之後剩下什麼，' +
         '所以要配上期間價格報酬一起看。' +
         '要注意的是價格報酬不能用來推論配息來源：期初 100、期末 90、配息 10 的兩檔，' +
         '一檔配的是股利所得、一檔配的是已實現資本利得，這兩欄給的分數完全相同。' +
         '配息到底從哪裡來，要看配息來源那幾欄。'
  },
  growth: {
    name: '資本利得',
    need: { ret: 45, mom: 25 },
    opt: { rs: 20, vol: 10 },
    why: '提高資產成長速度。期間報酬是結果，近期動能與相對強弱是現在的狀態，' +
         '兩者不同步時代表正在轉折。'
  },
  balance: {
    name: '攻守均衡',
    need: { ret: 30, yield_h: 25, mdd: 25 },
    opt: { mom: 20 },
    why: '收益與資產增值兼顧。三項各佔約四分之一，不讓任何一項單獨決定名次。'
  },
  defend: {
    name: '歷史價格防禦',
    // 三項都是必要，沒有選配項目。權重 35／30／20 由計分式自己除以總和
    // 正規化成 41.18／35.29／23.53，這裡不寫死四捨五入後的數字。
    //
    // 為什麼把歷史殖利率 15 分拿掉
    //   2026-12-19 的實例。00990B 三項價格指標全部輸給 00945B
    //   （最大回撤 -1.83 對 -1.18、目前回撤 -1.12 對 -0.02、
    //   年化波動 4.13 對 3.64），分數卻贏 94.06 對 92.80。
    //
    //   原因是 00990B 上市未滿一年、年度配息不完整，歷史殖利率是空的。
    //   計分遇到缺值的選配項目會把那 15 分的權重分攤回其他三項，等於把
    //   它的三項價格分數乘以 100/85＝1.176 倍；00945B 三項接近滿分
    //   （百分位 100／99.05／99.05），卻被殖利率那項的第 55 百分位拉下來。
    //   同樣只算三項，00945B 是 99.44 分，會是第一名。
    //
    //   缺值重新分攤本身是常見作法，不必然是錯的。真正的問題是同一張
    //   排行榜裡不同標的用了不同的計分項目。這個模式要回答的是
    //   「哪些標的資產價值相對穩定」，殖利率本來就不在這個問題裡面，
    //   拿掉它就不必替缺值填任何假設分數，所有標的也用同一條公式。
    //   新上市只要有完整 63 日行情就能公平參與。
    //
    //   殖利率仍然留在畫面上可看可比，只是不計分。
    need: { mdd: 35, vol: 30, curdd: 20 },
    opt: {},
    why: '特定時期降低價格損失。最大回撤是最深曾經跌多少，年化波動是平常抖不抖，' +
         '目前回撤是現在距離高點多遠，三件事不同。' +
         '三項全部來自歷史價格，沒有衡量信用風險：' +
         '排名高代表這段期間價格穩，不代表違約風險低。'
  }
};

// 風險接受度：資格門檻，不是改權重。
// 三檔如果用來調權重，等於同一個模式有三組分數，比不出來。
var SAT_RISK = {
  low: { name: '低', pct: { mdd: 50, vol: 50 }, hard: 15 },
  mid: { name: '中', pct: { mdd: 75 }, hard: 25 },
  high: { name: '高', pct: {}, hard: 40 }
};
// 絕對上限擋的是「全池都很糟」的情況：只有相對分位的話，候選池全是高波動標的時
// 回撤 35% 也會被判成中風險。實測「中」曾放行 00927 的 -34.96%、00891 的 -33.75%。
// 15／25／40 是介面預設值，不是實測出來適合誰的標準，可自訂。

// 同分取中間名次。與伺服器端 modes.pct 同一套算法。
function satPct(vals, v, low) {
  if (v === null || v === undefined) return null;
  var xs = [], i;
  for (i = 0; i < vals.length; i++) if (vals[i] !== null && vals[i] !== undefined) xs.push(vals[i]);
  if (xs.length < 2) return null;
  var lo = 0, eq = 0;
  for (i = 0; i < xs.length; i++) { if (xs[i] < v) lo++; else if (xs[i] === v) eq++; }
  var p = (lo + (eq - 1) / 2) / (xs.length - 1) * 100;
  if (p < 0) p = 0; if (p > 100) p = 100;
  return low ? 100 - p : p;
}

// 回傳 { score, miss_need, miss_opt, parts }。
// parts 是逐項的原始值、百分位、有效權重與得分貢獻，給展開明細用。
// 有效權重一定要能看到：選用項缺值時權重會重新分攤，不顯示的話，
// 同一個模式裡有些標的用四項、有些用三項，畫面上看不出來。
// 配息資格看近十二個日曆月，不看績效觀察期。
//
// 兩個期間必須分開。一檔半年配的 ETF，6 月與 12 月除息，10 月底評比時
// 近 63 日配息為零，但它有正常的年度現金收益；用觀察期判定會把它誤刪。
// 所以這裡只看 pay_state，那是伺服器端按日曆月算的，與 bars 無關。
//
// 四種不給分的狀態要分開，它們的意思完全不同：
//   none　　投信公告不分配收益。00897 富邦基因免疫生技屬於這一類，
//   　　　　富邦投信的收益分配政策明載基金收益全部併入基金資產。
//   zero12　有配息機制、過去配過，但近十二個月零配息。0053 元大科技市值
//   　　　　是年配，連三年 11 月除息，2026 年 11 月已過卻查無紀錄，
//   　　　　無法分辨是停配還是資料缺漏，所以要跟 none 分開標。
//   first　 上市未滿十二個月、尚未首次配息。
//   partial 上市未滿十二個月、已有配息，年度數字還不完整。
var SAT_NOPAY = { none: 1, zero12: 1, first: 1, partial: 1 };
function satNoPayout(rec) {
  return !!SAT_NOPAY[rec.pay_state];
}

function satScore(modeKey, f, cols) {
  var m = SAT_MODES[modeKey], k, missN = [], missO = [], parts = [];
  // 收益增強的目的是提高現金收入，不配息的標的在這個模式裡沒有意義。
  // 00897 富邦基因免疫生技曾排到畫面第二名，而富邦投信的收益分配政策明載
  // 「基金收益全部併入基金資產，不予分配」，它不是暫時沒配也不是資料缺漏。
  // 其他三個模式保留，因為那些不要求現金流。
  if (m.needPayout && f.__rec && satNoPayout(f.__rec)) {
    return { score: null, miss_need: ['__pay_' + f.__rec.pay_state], miss_opt: [], parts: [] };
  }
  for (k in m.need) if (f[k] === null || f[k] === undefined) missN.push(k);
  if (missN.length) return { score: null, miss_need: missN, miss_opt: [], parts: [] };
  var tot = 0, grp, w;
  var used = [];
  for (grp = 0; grp < 2; grp++) {
    var set = grp === 0 ? m.need : m.opt;
    for (k in set) {
      var p = satPct(cols[k] || [], f[k], !!SAT_LOW[k]);
      if (p === null) {
        if (grp === 0) return { score: null, miss_need: [k], miss_opt: [], parts: [] };
        missO.push(k); continue;
      }
      used.push({ key: k, pct: p, w: set[k], need: grp === 0 });
      tot += set[k];
    }
  }
  var s = 0;
  for (var i = 0; i < used.length; i++) {
    var u = used[i], ew = u.w / tot * 100;
    s += u.pct * u.w;
    // 這裡要用 u.key，不是 k。k 是上面那個 for..in 的殘留值，迴圈結束後
    // 停在最後一個鍵，拿它當欄位名會讓每一列都掛上同一個名字。
    parts.push({ label: SAT_LABEL[u.key], field: u.key, raw: f[u.key],
                 pct: u.pct, weight: u.w, eff: ew, contrib: u.pct * ew / 100,
                 need: u.need, low: !!SAT_LOW[u.key] });
  }
  return { score: tot ? s / tot : null, miss_need: [], miss_opt: missO, parts: parts };
}

// 資格。方向一律從 SAT_LOW 查，不要在這裡另外寫死。
// 第一版寫死之後，最大回撤的方向與計分那邊相反，門檻把回撤最小的那幾檔
// （債券，-2% 到 -5%）全部擋掉，留下回撤三四成的。
function satEligible(riskKey, f, cols, hardOverride) {
  var r = SAT_RISK[riskKey] || SAT_RISK.mid;
  var hard = (hardOverride === null || hardOverride === undefined) ? r.hard : hardOverride;
  if (hard !== null && hard !== undefined && hard !== '') {
    if (f.mdd === null || f.mdd === undefined) return { ok: false, why: '最大回撤算不出來' };
    if (f.mdd < -Math.abs(hard)) {
      return { ok: false, why: '最大回撤 ' + f.mdd.toFixed(2) + '% 超過絕對上限 ' + Math.abs(hard) + '%' };
    }
  }
  for (var k in r.pct) {
    var p = satPct(cols[k] || [], f[k], !!SAT_LOW[k]);
    if (p === null) return { ok: false, why: SAT_LABEL[k] + '算不出來' };
    if (p < 100 - r.pct[k]) {
      return { ok: false, why: SAT_LABEL[k] + '排在全池後 ' + (100 - r.pct[k]) + '%' };
    }
  }
  return { ok: true, why: '' };
}

// 把匯出檔的一檔攤平成計分用的欄位表。
// 歷史殖利率固定近十二個日曆月，不隨觀察期變動：切到 63 日排名時它不能
// 悄悄變成三個月的配息收益率，那是兩回事。
// 含息報酬預設用再投入，畫面兩種都列。
function satFields(rec, bars, reinvest) {
  var t = rec.tier[String(bars)];
  if (!t) return null;
  return {
    yield_h: rec.y12_full ? t.yield_h : null,   // 未滿十二個月不標成完整殖利率
    cash_h: t.cash_h, pxret: t.pxret,
    divchg: rec.divchg,
    ret: reinvest === false ? t.ret_cash : t.ret_rein,
    mom: t.mom, rs: t.rs, mdd: t.mdd, vol: t.vol, curdd: t.curdd,
    // 配息資格要看整檔的日曆月狀態，不看這個觀察期，所以把 rec 帶進來。
    // 欄位清單是用 for..in 跑的，所以這個鍵用雙底線開頭，由 satScore 跳過。
    __rec: rec
  };
}

// 候選池狀態。已排除的不能因為隔天重抓資料又自動冒出來，所以存在 localStorage。
var _satPool = null;
function satPoolLoad() {
  if (_satPool) return _satPool;
  try { _satPool = JSON.parse(localStorage.getItem(SAT_POOL_LS) || 'null') || {}; }
  catch (e) { _satPool = {}; }
  return _satPool;
}
function satPoolSet(code, state) {
  var p = satPoolLoad();
  if (state === 'none') delete p[String(code)]; else p[String(code)] = state;
  try { localStorage.setItem(SAT_POOL_LS, JSON.stringify(p)); } catch (e) {}
}
function satPoolState(code, held) {
  var p = satPoolLoad(), s = p[String(code)];
  if (s === 'skip') return 'skip';
  if (held) return 'hold';           // 實際持有的一律參與，不必手動加關注
  if (s === 'watch') return 'watch';
  return 'pend';                     // 待評估：符合條件自動發現的
}
