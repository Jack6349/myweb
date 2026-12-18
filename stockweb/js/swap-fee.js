// 股利總管 Web — 交易成本：手續費與證交稅拆開
//
// 為什麼要拆
//   原本 SWAP_SELL_FEE 0.002265 是一個數字包含手續費與證交稅，對所有 ETF 一視同仁。
//   實際上證交稅依商品種類而不同，而且只發生在賣出側。
//
// 證交稅（證券交易稅條例第 2 條之 1），2026-12-19 查證：
//   停徵的只有公司債、金融債券與**被動式**債券 ETF，期限到 2026-12-31。
//   主動式債券 ETF（代號 D 結尾）不在停徵範圍，照課 0.1%。
//   納入主動式並延長十年到 2036-12-31 的修正草案，立法院財政委員會已初審通過，
//   尚未三讀。適用期間草案寫 2027-01-01 起。
//
//   所以到今天為止：
//     00953B、00981B、00988B、00945B（B 結尾，被動債券）　0%
//     00981D、00984D（D 結尾，主動債券）　　　　　　　　　0.1%
//     00934、00927、一般股票型、A 結尾主動股票型　　　　　0.1%
//
//   要注意的是被動債券那一組的停徵只到 2026-12-31。修法沒趕在年底三讀的話，
//   2027-01-01 起它們也要課 0.1%。這一支用交易日期判斷，不寫死。
//
// 手續費：以下是反推值，沒有交割紀錄佐證
//   已確認的只有兩件事：原賣出總成本率 0.2265%，以及買入設定 0.1425%。
//   0.1265% 是從 0.2265% 扣掉證交稅 0.1% 反推的，0.8877 是再從 0.1265% 除以
//   0.1425% 反推的。兩者相乘等於原值是必然結果，不構成佐證。
//   實際券商折扣多少、賣出為什麼跟買入不同，都還不知道。
//
//   所以這裡不改原值，只把它拆成兩個參數讓證交稅能依商品判斷。
//   等有實際交割紀錄再校正 FEE_DISC，那之前把它當成「對課稅商品還原得出
//   原設定」的一個中間值，不是查證過的券商費率。

// 原設定（保留供核對，不要刪）
var FEE_LEGACY_SELL = 0.002265;   // 手續費＋證交稅合計，對所有 ETF 一視同仁
var FEE_LEGACY_BUY = 0.001425;    // 手續費全額未打折

var FEE_BASE = 0.001425;          // 券商手續費牌告費率
// 反推值，未經交割紀錄確認：(0.002265 − 0.001) / 0.001425 = 0.8877。
// 改這個數字會同時改到買入與賣出，改之前先拿實際交割單核對。
var FEE_DISC = 0.8877;
var TAX_RATE = 0.001;             // 證交稅 0.1%
var TAX_BOND_UNTIL = '2026-12-31';  // 被動債券 ETF 停徵到期日（條例第 2 條之 1）
var TAX_ACTIVE_BOND_FROM = null;    // 主動債券納入停徵的生效日。修法三讀後填，在那之前一律課稅

// 商品分類。代號尾碼是官方的編碼規則，比名稱關鍵字可靠。
function feeKind(code) {
  var c = String(code || '').toUpperCase();
  if (/B$/.test(c)) return 'bond_passive';   // 被動債券 ETF
  if (/D$/.test(c)) return 'bond_active';    // 主動債券 ETF
  if (/A$/.test(c)) return 'stock_active';   // 主動股票型 ETF
  return 'stock';
}
var FEE_KINDNAME = {
  bond_passive: '被動債券 ETF', bond_active: '主動債券 ETF',
  stock_active: '主動股票型 ETF', stock: '股票型'
};

// 賣出證交稅率。依商品與交易日期判斷，不寫死。
function feeTax(code, iso) {
  var k = feeKind(code);
  var d = iso || (new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10));
  if (k === 'bond_passive') return d <= TAX_BOND_UNTIL ? 0 : TAX_RATE;
  if (k === 'bond_active') {
    return (TAX_ACTIVE_BOND_FROM && d >= TAX_ACTIVE_BOND_FROM) ? 0 : TAX_RATE;
  }
  return TAX_RATE;
}

// 賣出與買入的成本率
function feeSell(code, iso) { return FEE_BASE * FEE_DISC + feeTax(code, iso); }
function feeBuy() { return FEE_BASE * FEE_DISC; }

// 明細，給畫面用
function feeBreak(code, amt, iso) {
  var k = feeKind(code), tax = feeTax(code, iso), fee = FEE_BASE * FEE_DISC;
  return {
    kind: k, kindName: FEE_KINDNAME[k],
    feeRate: fee, taxRate: tax,
    fee: amt * fee, tax: amt * tax,
    total: amt * (fee + tax), net: amt * (1 - fee - tax),
    legacy: amt * FEE_LEGACY_SELL,
    diff: amt * (fee + tax) - amt * FEE_LEGACY_SELL
  };
}
