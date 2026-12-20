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
// 手續費：2026-12-20 用實際成交紀錄校正，12 筆全部吻合到個位數
//   原本的 0.8877 是沒有交割資料時反推的，偏高 3.2 倍。實際是 2.8 折。
//
//   核對方式：成交價金 = 成交股數 × 成交價，減掉券商實際入帳的賣出金額，
//   得到那一筆實扣多少，再拆成手續費與證交稅。
//
//     代號      成交價金   實扣   手續費   證交稅
//     00405A     90,000    125     35      90
//     00405A     46,600     64     18      46
//     00405A     93,000    130     37      93
//     00407A    102,400    142     40     102
//     00988B     95,200     37     37       0
//     00989B    499,000    199    199       0   （同條件三筆）
//     00989B    349,300    139    139       0
//     00989B    209,580     83     83       0
//     00989B    290,000    115    115       0
//     00984D     47,650     66     19      47
//
//   這組數字鎖定四件事：
//     手續費一律 牌告 0.1425% × 0.28，再無條件捨去到整數元。
//     沒有 20 元下限。00405A 那筆算出來 18.59，照收 18，沒有被墊高。
//     B 結尾七筆扣的錢剛好等於手續費，一毛證交稅都沒有。
//     A 與 D 結尾五筆都多扣一筆 0.1%，證實主動式不適用停徵。
//
//   買進側沒有直接證據。紀錄上的買進金額是成交價金，不含手續費
//   （00989B 那筆 495,500 ÷ 50,000 = 9.91 整），所以推不出買進手續費。
//   同一家券商、同一個折扣，買賣用同一個費率是合理的，但這部分是推的。
//
//   還有一件這裡算不出來的：實際是先無條件捨去到整數元才扣，
//   用費率乘出來的金額會比實際略高。差額在個位數，對換股試算無影響。

// 原設定（保留供核對，不要刪）
var FEE_LEGACY_SELL = 0.002265;   // 手續費＋證交稅合計，對所有 ETF 一視同仁
var FEE_LEGACY_BUY = 0.001425;    // 手續費全額未打折

var FEE_BASE = 0.001425;          // 券商手續費牌告費率
// 2.8 折。2026-12-20 用 12 筆實際成交紀錄核對，每一筆都吻合到個位數。
// 改這個數字會同時改到買入與賣出，換券商或折扣調整時才需要動。
var FEE_DISC = 0.28;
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
