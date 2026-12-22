# -*- coding: utf-8 -*-
import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

def patch(path, pairs):
    s = io.open(path, encoding='utf-8', newline='').read()
    nl = '\r\n' if '\r\n' in s else '\n'
    for o, n in pairs:
        o, n = o.replace('\n', nl), n.replace('\n', nl)
        if o not in s:
            print('  對不到（%s）：%s' % (path, o.strip().split(nl)[0][:60])); sys.exit(1)
        s = s.replace(o, n, 1)
    io.open(path, 'w', encoding='utf-8', newline='').write(s)

patch('index.html', [
('      <button id="wt-subtab-ovchg"',
 '      <button id="wt-subtab-swev" class="tx-subtab" onclick="wtShowTab(\'swev\')"'
 ' title="\u975e\u591a\u982d\u5e02\u6cc1\u4e0b\uff0c\u6bd4\u8f03\u5169\u6a94\u5019\u9078\u8ddf\u73fe\u6709\u6301\u80a1\u7684\u91cd\u758a\u3001'
 '\u985e\u80a1\u5206\u5e03\u8207\u4e0b\u8dcc\u6642\u7684\u5be6\u969b\u8868\u73fe">\u63db\u80a1\u8a55\u4f30</button>\n'
 '      <button id="wt-subtab-ovchg"'),
('    <div id="wt-ovchg-wrap" style="display:none"></div>',
 '    <div id="wt-swev-wrap" style="display:none"></div>\n'
 '    <div id="wt-ovchg-wrap" style="display:none"></div>'),
('<script src="js/overlap.js?v=6"></script>',
 '<script src="js/overlap.js?v=6"></script>\n<script src="js/swapev.js?v=1"></script>'),
('<link rel="stylesheet" href="css/app.css?v=563">',
 '<link rel="stylesheet" href="css/app.css?v=564">'),
])

patch('js/watch.js', [
("'ovm', 'ovchg'].forEach", "'ovm', 'swev', 'ovchg'].forEach"),
("""  var cw = document.getElementById('wt-ovchg-wrap');
    if (cw) cw.style.display = (tab === 'ovchg') ? '' : 'none';""",
 """  var cw = document.getElementById('wt-ovchg-wrap');
    if (cw) cw.style.display = (tab === 'ovchg') ? '' : 'none';
    var ew = document.getElementById('wt-swev-wrap');
    if (ew) ew.style.display = (tab === 'swev') ? '' : 'none';"""),
("""  else if (tab === 'ovchg') { if (typeof startOvChg === 'function') startOvChg(false); }""",
 """  else if (tab === 'ovchg') { if (typeof startOvChg === 'function') startOvChg(false); }
    // \u63db\u80a1\u8a55\u4f30\uff1a\u8cc7\u6599\u662f\u975c\u614b\u6a94\uff08data/sector-hist.json\uff09\uff0c\u4e00\u6b21\u6293\u5b8c\u4e0d\u8d70\u4ee3\u7406\uff0c\u9032\u9801\u5c31\u8b80
    else if (tab === 'swev') { if (typeof startSwapEv === 'function') startSwapEv(false); }"""),
])
print('  index.html 與 watch.js 已接好')
