// 股利總管 Web — 網站版本資訊
//
// 為什麼需要
//   2026-12-19 之前，打開網頁看不出線上跑的是哪一版程式、資料抓到哪一天。
//   那天發生兩次部署事故：一次把衛星評比整組刪掉，一次把九個資料檔退回六天前。
//   兩次都不報錯，網頁照常運作，看起來一切正常。退回六天前那次是靠人察覺
//   「配息組成少了最新一期」才發現，而那很容易被當成來源還沒公告。
//
//   資料變舊不會報錯，所以要主動顯示出來讓人看得見。
//
// 資料從哪來
//   data/version.json，由統一部署程式每次部署時產生，不是前端寫死。
//   程式版本是發布時指定的那個版本的前 12 碼；資料基準日取各資料檔自己的 updated 欄位。
//
// 這裡不做什麼
//   不判斷新舊、不亮燈號、不提醒。判斷「幾天沒更新算不正常」要看每個資料的性質
//   （營業日表一次產生涵蓋很長一段，淨值是每個交易日更新），用同一條規則會誤報。
//   先把事實顯示出來，門檻之後有需要再談。

var VER_URL = 'data/version.json';
var _verData = null, _verErr = '';

async function verLoad(force) {
  if (_verData && !force) return _verData;
  try {
    var r = await fetch(VER_URL + '?v=' + Date.now());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    _verData = await r.json();
    _verErr = '';
  } catch (e) {
    _verData = null;
    _verErr = (e && e.message) || String(e);
  }
  return _verData;
}

// 收合時右側那一行。看一眼就知道線上是哪一版、什麼時候發布的。
function verStatus() {
  if (!_verData) return _verErr ? '讀不到' : null;
  var v = _verData['程式版本'] || '';
  var t = _verData['發布時間'] || '';
  return (v ? v.slice(0, 7) : '版本不明') + (t ? '　' + t.slice(5) : '');
}

function _verRow(k, val) {
  return '<tr><th>' + k + '</th><td>' + (val == null || val === '' ? '—' : val) + '</td></tr>';
}

async function renderVersion() {
  var el = document.getElementById('params-version-body');
  if (!el) return;
  el.innerHTML = '<div class="set-hint">載入中…</div>';
  var j = await verLoad(true);
  if (!j) {
    el.innerHTML = '<div class="set-hint">讀不到版本資訊：' + _verErr + '</div>';
    return;
  }
  var d = j['資料基準日'] || {};
  var h = '<table class="detail-table"><tbody>';
  h += _verRow('程式版本', j['程式版本']);
  h += _verRow('發布時間', j['發布時間']);
  h += _verRow('發布來源', j['發布來源']);
  h += _verRow('本次更新', (j['本次更新'] || []).join('、'));
  h += _verRow('檔案數', j['檔案數']);
  h += '</tbody></table>';
  h += '<div class="set-sub">資料基準日</div><table class="detail-table"><tbody>';
  Object.keys(d).forEach(function (k) { h += _verRow(k, d[k]); });
  h += '</tbody></table>';
  h += '<div class="detail-note nb">'
    + '<p>這一塊回答兩個問題：線上跑的是哪一版程式，各項資料抓到哪一天。</p>'
    + '<p><b>程式版本</b>是發布時指定的那一版的前 12 碼。資料更新不會改動它，'
    + '所以它一直是「現在這些畫面是哪一版畫出來的」。</p>'
    + '<p><b>資料基準日</b>取自各資料檔自己記的更新日期，不是檔案時間。'
    + '各項更新頻率本來就不同：淨值每個交易日更新，營業日表一次產生涵蓋很長一段，'
    + '夜盤只有交易日的晚上才有。所以日期不一致是正常的，不是漏抓。</p>'
    + '<p><b>這裡不告訴你資料是不是太舊</b>。要判斷幾天沒更新算不正常，'
    + '每一項的標準不同，用同一條規則會誤報。這裡只呈現事實，判斷留給你。</p>'
    + '</div>';
  el.innerHTML = h;
  if (typeof noteScan === 'function') noteScan(el);
}
