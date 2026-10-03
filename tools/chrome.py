import sys, asyncio, json
from playwright.async_api import async_playwright
CHROME='/home/claude/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome'
ROOT=sys.argv[1]
TOP = """() => {
  const q = s => document.querySelector(s), r = e => e.getBoundingClientRect();
  const t = q('#viewTitle'), tb = q('.topbar');
  const kids = [q('#menuBtn'), t, q('#modePill'), q('#saveStatus'), q('#btnPrint'), q('#btnCSV'), q('#btnExport'), q('#btnImport')].filter(Boolean).filter(e => e.offsetParent);
  let overlap = 0; for(let i=0;i<kids.length;i++) for(let j=i+1;j<kids.length;j++){ const a=r(kids[i]), b=r(kids[j]);
    if(a.left < b.right-1 && b.left < a.right-1 && a.top < b.bottom-1 && b.top < a.bottom-1) overlap++; }
  const sizes = kids.map(e => Math.round(r(e).width) + 'x' + Math.round(r(e).height));
  return {titleClipped: t.scrollWidth > t.clientWidth + 1, titleW: Math.round(r(t).width), titleLines: Math.round(r(t).height/ (parseFloat(getComputedStyle(t).lineHeight)||26)),
          overlap, topbarH: Math.round(r(tb).height), menuBtn: sizes[0], minTapH: Math.min(...kids.map(e => r(e).height)), minTapW: Math.min(...kids.map(e => r(e).width))};
}"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        bad = 0
        for w in [320,375,390,430,768,1280]:
            ctx = await b.new_context(viewport={'width':w,'height':700}, has_touch=w<900, is_mobile=w<900)
            pg = await ctx.new_page(); errs=[]
            pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
            await pg.goto('file://'+ROOT+'/index.html'); await pg.wait_for_selector('.nav-item svg', state='attached'); await pg.wait_for_timeout(300)
            res = {'w': w}
            for v in ['overview','quick','archive']:
                await pg.evaluate("(v)=>document.querySelector('.nav-item[data-view=\"'+v+'\"]').click()", v); await pg.wait_for_timeout(150)
                t = await pg.evaluate(TOP); res[v] = t
                if t['titleClipped'] or t['overlap']: bad += 1
            # sticky topbar: scroll far down, row 1 (menu button) must remain on screen
            await pg.evaluate("document.querySelector('.nav-item[data-view=\"score\"]').click()"); await pg.wait_for_timeout(200)
            await pg.evaluate("window.scrollTo(0, 1500)"); await pg.wait_for_timeout(150)
            res['stickyMenuTop'] = await pg.evaluate("Math.round(document.querySelector('#menuBtn').getBoundingClientRect().top)")
            res['stickyMenuVisible'] = await pg.evaluate("(()=>{const b=document.querySelector('#menuBtn').getBoundingClientRect(); return b.top>=0 && b.bottom<=innerHeight})()")
            await pg.evaluate("window.scrollTo(0,0)")
            if w < 900:
                st0 = await pg.evaluate("getComputedStyle(document.querySelector('#sidebar')).visibility")
                await pg.click('#menuBtn'); await pg.wait_for_timeout(350)
                op = await pg.evaluate("({vis:getComputedStyle(sidebar).visibility, left:Math.round(sidebar.getBoundingClientRect().left), width:Math.round(sidebar.getBoundingClientRect().width), scrim:scrim.classList.contains('show'), lock:getComputedStyle(document.body).overflow})")
                # navigate via drawer; it must close
                await pg.click('.nav-item[data-view=\"ranks\"]'); await pg.wait_for_timeout(350)
                cl = await pg.evaluate("({vis:getComputedStyle(sidebar).visibility, open:sidebar.classList.contains('open'), title:document.querySelector('#viewTitle').textContent, lock:getComputedStyle(document.body).overflow})")
                # scrim tap closes
                await pg.click('#menuBtn'); await pg.wait_for_timeout(300); await pg.mouse.click(w-8, 300); await pg.wait_for_timeout(350)
                sc = await pg.evaluate("sidebar.classList.contains('open')")
                res['drawer'] = {'closedBefore': st0, 'opened': op, 'afterNav': cl, 'scrimTapClosed': not sc}
            # student mode
            await pg.evaluate("mode='student'; switchView('student')"); await pg.wait_for_timeout(250)
            await pg.evaluate("document.documentElement.scrollTop=0")
            res['studentOverflow'] = await pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
            for v in ['shop','wishes','student']:
                await pg.evaluate("(v)=>switchView(v)", v); await pg.wait_for_timeout(150)
                res['student_'+v] = await pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
            res['errors'] = errs[:3]
            print(json.dumps(res, ensure_ascii=False))
            await ctx.close()
        await b.close(); print('topbar problems:', bad)
asyncio.run(main())
