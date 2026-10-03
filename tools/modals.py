import sys, asyncio, json
from playwright.async_api import async_playwright
CHROME='/home/claude/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome'
ROOT=sys.argv[1]
WIDTHS=[320,375,390,430,768,1280]
OPEN = {
 'score+': "openScoreModal('student', data.students[0].sid, 1)",
 'score-grp': "openScoreModal('group', data.groups[0].id, -1)",
 'newGroup': "newGroupModal()",
 'badge': "badgeModal(data.groups[0].id)",
 'moveMember': "moveMemberModal(data.students[0].sid)",
 'autoGroup': "autoGroupModal()",
 'item(new)': "itemModal()",
 'prize': "prizeModal()",
 'newWish': "newWishModal()",
 'shot': "openShotModal()",
 'importTable': "importModal('table')",
 'avatar': "avatarModal()",
 'roster': "rosterModal()",
 'pin': "mode='student'; toggleMode()",
 'confirm-long': "askConfirm('把全班所有学生的积分清零','<div class=\"impact\">这是一段很长很长的确认说明文字用来测试对话框在窄屏下是否正常换行，不会撑破屏幕。 averyveryverylongunbrokenenglishwordthatmustwrapproperlyinsidethedialogwithoutoverflowing</div>','确认')",
}
CHECK = """() => {
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const m = document.querySelector('.modal-mask:not(.hidden) .modal'); if(!m) return {err:'no modal'};
  const r = m.getBoundingClientRect(); const bad = [];
  m.querySelectorAll('*').forEach(el => { const e = el.getBoundingClientRect(); if(!e.width) return;
    let p = el.parentElement, clipped = false; while(p && p !== m){ if(/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)){clipped = true;break} p = p.parentElement }
    if(!clipped && (e.right > r.right + 1 || e.left < r.left - 1)) bad.push(el.tagName.toLowerCase() + '.' + (el.className||'') + ' R' + Math.round(e.right));});
  const close = m.querySelector('.close'); const cb = close ? close.getBoundingClientRect() : null;
  const btns = [...m.querySelectorAll('button')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().height));
  return {vw, docOverflow: document.documentElement.scrollWidth - vw, modalL: Math.round(r.left), modalR: Math.round(r.right), modalH: Math.round(r.height), vh,
          fits: r.left >= 0 && r.right <= vw + 0.5, innerBad: bad.slice(0,3), closeSize: cb ? Math.round(cb.width) + 'x' + Math.round(cb.height) : null, minBtnH: btns.length ? Math.min(...btns) : null};
}"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        fails = 0; total = 0
        for w in WIDTHS:
            ctx = await b.new_context(viewport={'width': w, 'height': 700}, has_touch=w<900, is_mobile=w<900)
            pg = await ctx.new_page(); errs=[]
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto('file://' + ROOT + '/index.html'); await pg.wait_for_selector('.nav-item svg', state='attached'); await pg.wait_for_timeout(300)
            for name, js in OPEN.items():
                try:
                    await pg.evaluate("() => { try{ closeModal(); document.getElementById('fmask').classList.add('hidden'); }catch(e){} mode='teacher' }")
                    await pg.evaluate('() => { void (async () => {' + js + '})(); }'); await pg.wait_for_timeout(150)
                    if name == 'confirm-long': await pg.evaluate("()=>{}")
                    r = await pg.evaluate(CHECK.replace("'.modal-mask:not(.hidden) .modal'", "'.modal-mask:not(.hidden) .modal'"))
                except Exception as e:
                    r = {'err': str(e)[:80]}
                total += 1
                ok = ('err' not in r) and r['fits'] and r['docOverflow'] <= 0 and not r['innerBad']
                if not ok: fails += 1
                if not ok or (r.get('closeSize') and w in (320,)):
                    print(w, name, 'OK ' if ok else 'FAIL', json.dumps(r, ensure_ascii=False))
            if errs: print(w,'PAGE ERRORS', errs[:2])
            await ctx.close()
        print('modal checks:', total-fails, '/', total, 'passed')
        await b.close()
asyncio.run(main())
