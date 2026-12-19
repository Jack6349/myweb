// 股利總管 Web — 等待進度（全站共用）
//
// 問題：全站有三十幾處「等資料」的訊息，原本只有一行字。卡住與正常等待長得
// 一模一樣，看的人沒有依據判斷該不該重載。
//
// 進度有兩種，不能混為一談：
//   真實進度  知道共幾檔、現在第幾檔 → 條子走真的比例，卡在第幾檔看得出來。
//   只有時間  單一次請求，中途沒有分段可報 → 照實測的一般時間推進，
//             推到上限就停住不再假裝前進。
//
// 「一般約幾秒」一律取自實測，不自己訂一個好聽的數字。量得到的直接寫進呼叫端；
// 量不到的（需要券商連線、只有本人跑得到的那幾頁）由程式自己記：每次跑完把實際
// 毫秒數存起來，取最近幾次的中位數當一般值。中位數不用平均：偶爾一次代理服務
// 逾時會把平均拉到兩三倍，之後每次都顯示「一般約 40 秒」。
//
// 停擺門檻固定取一般值的兩倍。依據是實測的離散度：同一台機器連抓三次券商庫存
// 是 15.15／15.16／15.18 秒，幾乎沒有離散，所以等到兩倍還沒好不是慢，是沒回應。

var WAIT_LS = 'wait_ms_v1';      // { key: [ms, ms, ...] } 最近幾次的實際耗時
var WAIT_KEEP = 5;               // 每個 key 留幾次
var WAIT_STALL_X = 2;            // 停擺門檻的底線＝一般值的幾倍

function _waitStore() {
  try { return JSON.parse(localStorage.getItem(WAIT_LS) || '{}') || {}; } catch (e) { return {}; }
}

// 這一種等待實際跑完要多久。有紀錄就用紀錄的中位數，沒有就用呼叫端給的估計值。
function waitNormal(key, fallbackMs) {
  var a = (key && _waitStore()[key]) || [];
  if (!a.length) return fallbackMs || 0;
  var s = a.slice().sort(function (x, y) { return x - y; });
  var m = Math.floor(s.length / 2);
  // 筆數是偶數的時候取中間兩筆的平均。只取上面那一筆的話，兩筆樣本 13.6 秒與
  // 48.1 秒會算出「一般約 48 秒」，把最慢的一次說成常態。
  return (s.length % 2) ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

// 這一種等待有沒有量過。沒量過的要在畫面上講清楚，不能把估計值說成實測值。
function waitMeasured(key) { return !!(key && (_waitStore()[key] || []).length); }

// 等多久才算停擺。
//
// 原本固定取一般值的兩倍，依據是券商庫存那條幾乎沒有離散（15.15／15.16／15.18 秒）。
// 但經過代理服務的那幾條離散很大：同一段收盤價，2026-12-15 兩次分別是 13.6 秒與
// 48.1 秒。照兩倍判，第二次會在還在正常工作的時候就被標成停擺，等於謊報。
// 所以門檻改成「兩倍」與「量過最久的那次再多一半」取大的那個：
// 離散小的那幾條照舊是兩倍，離散大的那幾條自己把門檻撐開。
function waitCeiling(key, total) {
  var base = total * WAIT_STALL_X;
  var a = (key && _waitStore()[key]) || [];
  if (!a.length) return base;
  var mx = Math.max.apply(null, a);
  return Math.max(base, mx * 1.5);
}

function waitRecord(key, ms) {
  if (!key || !(ms > 0)) return;
  var st = _waitStore();
  var a = st[key] || [];
  a.push(Math.round(ms));
  if (a.length > WAIT_KEEP) a = a.slice(-WAIT_KEEP);
  st[key] = a;
  try { localStorage.setItem(WAIT_LS, JSON.stringify(st)); } catch (e) {}
}

// 條子本身。warn 用黃色：這幾頁的紅綠是漲跌，借來標狀態會讀成跌了。
function waitBar(pct, warn) {
  return '<div class="wait-prog' + (warn ? ' wait-prog-warn' : '') + '">'
    + '<i style="width:' + Math.max(0, Math.min(100, pct)) + '%"></i></div>';
}

function _waitSec(ms) { return Math.max(1, Math.round(ms / 1000)); }

// ── 等待區塊 ──
// box：要畫在哪個元素裡（元素本身或 id）。
// o.label     現在在等什麼，一句話。
// o.key       實測時間的名字。給了才會記錄與沿用。
// o.normalMs  還沒量過時的估計值。量過之後以紀錄為準。
// o.stages    分段時各段的名稱與實測毫秒數（可省略）。
// o.note      補充一行，例如「首次較久，算過就不再算」。
var _waitSeq = 0;
function waitBegin(box, o) {
  o = o || {};
  // 給元素的時候，在裡面自己開一個小盒子，只畫那個盒子。
  // 這樣頁面把容器的內容換成表格之後，盒子就不見了，計時器自己收掉，
  // 不會反過來把剛畫好的表格蓋掉。
  if (box && typeof box !== 'string') {
    var id = 'wait-box-' + (++_waitSeq);
    box.innerHTML = '<div id="' + id + '"></div>';
    box = id;
  }
  var el = document.getElementById(box);
  // 分段的每一段可以各有自己的 key：有紀錄就用這台機器實際量到的，沒有才用估計值。
  // 一段一個 key 而不是整段一個，是因為各段的比例才是進度條的形狀，
  // 只記總時間的話，某一段變慢了，條子還是照舊的比例走。
  var stages = o.stages ? o.stages.map(function (x) {
    return { lb: x.lb, key: x.key || null, ms: Math.max(1, waitNormal(x.key, x.ms)) };
  }) : null;
  var total = stages ? stages.reduce(function (a, x) { return a + x.ms; }, 0)
                     : waitNormal(o.key, o.normalMs || 0);
  var t0 = Date.now(), stage = 0, timer = null, stopped = false, stageT0 = Date.now();
  var mode = 'time', k = 0, n = 0, what = '';
  var label = o.label || '讀取中';

  // 分段的看各段自己的離散，整段的看整段的
  var ceil = stages ? stages.reduce(function (a, x) { return a + waitCeiling(x.key, x.ms); }, 0)
                    : waitCeiling(o.key, total);
  function html() {
    var elp = Date.now() - t0;
    var stall = total > 0 && elp >= ceil;
    var pct, lb = label, tail;
    if (mode === 'steps') {
      // 真實進度：條子就是 k/n，不摻時間。卡在第幾檔要看得出來。
      pct = n ? k / n * 100 : 0;
      lb = (what || label) + ' ' + k + '/' + n;
      tail = '已等 ' + Math.floor(elp / 1000) + ' 秒';
    } else {
      if (stages) {
        var done = 0;
        for (var i = 0; i < stage; i++) done += stages[i].ms;
        var cur = stages[Math.min(stage, stages.length - 1)];
        lb = cur.lb;
        // 時間推進與階段下限取大的那個：早完成不會倒退，卡住也不會假裝前進
        var lo = done / total, hi = (done + cur.ms) / total;
        pct = Math.min(hi, Math.max(lo, elp / total)) * 100;
        tail = '已等 ' + Math.floor(elp / 1000) + ' 秒（一般約 ' + _waitSec(total)
             + ' 秒）・第 ' + (Math.min(stage, stages.length - 1) + 1) + '／' + stages.length + ' 段';
      } else {
        pct = total > 0 ? elp / total * 100 : 0;
        tail = '已等 ' + Math.floor(elp / 1000) + ' 秒'
             + (total > 0 ? '（' + (waitMeasured(o.key) ? '一般約 ' : '估計約 ')
                            + _waitSec(total) + ' 秒）' : '');
      }
    }
    // 條子每秒重畫一次。第一次畫在第 0 秒、下一次在第 1 秒，所以等待要撐過兩次
    // 重畫，條子才看得出有在動。實測短於這個長度的，畫出來只會閃一下就消失，
    // 比單純一行字更吵，所以只留字。門檻是重畫間隔的兩倍，不是另外訂一個數字。
    if (mode !== 'steps' && total > 0 && total < 2000 && waitMeasured(o.key)) {
      return '<div class="wait-box"><div>' + lb + '…</div></div>';
    }
    return '<div class="wait-box">'
      + '<div>' + (stall
          ? '超過 ' + _waitSec(ceil) + ' 秒沒有回應，按頁首「重新載入整頁」。'
          : lb + '…') + '</div>'
      + waitBar(stall ? 100 : pct, stall)
      + '<div class="wait-t">' + tail + '</div>'
      + (o.note && !stall ? '<div class="wait-note">' + o.note + '</div>' : '')
      + '</div>';
  }

  // 有些頁面每換一個階段就重畫整塊，盒子會被換成新的同名元素。
  // 找不到就立刻收掉的話，那一瞬間進度條會消失，所以連續找不到幾次才收。
  var miss = 0;
  function paint() {
    if (stopped) return;
    var e = (typeof box === 'string') ? document.getElementById(box) : el;
    if (!e || !e.offsetParent) {
      // 每換一個階段就重畫整塊的頁面（patient）要多等幾拍，那一瞬間盒子會不見；
      // 其他頁面盒子不見就是內容換掉了，立刻收。
      //
      // 盒子被換掉就當作跑完了，把耗時記起來。絕大多數頁面是「資料到了就把容器
      // 的內容換成表格」，沒有另外回報成功的地方，不在這裡記就永遠只有估計值。
      // 代價是失敗訊息也會被記成一次，所以取中位數而不是平均：五次裡混進一兩次
      // 不正常的，中位數不動。分段的那種不在這裡記，它會自己回報各段。
      if (++miss >= (o.patient ? 5 : 1)) stop(!stages);
      return;
    }
    miss = 0;
    e.innerHTML = html();
  }

  function stop(ok) {
    if (timer) { clearInterval(timer); timer = null; }
    if (!stopped && ok) waitRecord(o.key, Date.now() - t0);
    stopped = true;
  }

  if (el) el.innerHTML = html();
  timer = setInterval(paint, 1000);

  return {
    // 進到第幾段（從 0 起算）。前一段實際花的時間記起來，下次的條子才按真的比例走。
    stage: function (i) {
      if (stages && i > stage) {
        for (var q = stage; q < i && q < stages.length; q++) {
          if (stages[q].key) waitRecord(stages[q].key, (q === stage) ? (Date.now() - stageT0) : stages[q].ms);
        }
        stageT0 = Date.now();
      }
      stage = i; mode = 'time'; paint(); return this;
    },
    // 改成真實進度：第 k 筆／共 n 筆
    steps: function (kk, nn, w) { mode = 'steps'; k = kk; n = nn; if (w) what = w; paint(); return this; },
    // 換一句話
    say: function (txt) { label = txt; mode = 'time'; paint(); return this; },
    // 盒子被重畫過，改畫到新的那一個（計時與階段都接續，不從頭算）
    repaint: function (id) { if (id) box = id; miss = 0; paint(); return this; },
    // 跑完了。ok 為真才把這次的耗時記起來（失敗的那次不能拿來當一般值）
    done: function (ok) {
      if (ok !== false && stages && stage < stages.length && stages[stage].key) {
        waitRecord(stages[stage].key, Date.now() - stageT0);
      }
      stop(ok !== false);
    },
    elapsed: function () { return Date.now() - t0; }
  };
}

// 有些畫面是「回傳一段 HTML」而不是直接塞進元素，那時候還沒有盒子可以畫。
// 這一支先回傳一個佔位的盒子，下一拍再把進度條接上去。
var _waitLaterSeq = 0;
function waitLater(o) {
  var id = 'wait-later-' + (++_waitLaterSeq);
  setTimeout(function () { if (document.getElementById(id)) waitBegin(id, o); }, 0);
  return '<div id="' + id + '"></div>';
}
