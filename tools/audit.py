import sys, json, asyncio, pathlib
from playwright.async_api import async_playwright
CHROME='/home/claude/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome'
ROOT=sys.argv[1]; OUT=pathlib.Path(sys.argv[2]); OUT.mkdir(exist_ok=True, parents=True)
WIDTHS=[int(x) for x in sys.argv[3].split(',')] if len(sys.argv)>3 else [320,375,390,430,768,1280]
VIEWS=['overview','quick','score','groups','ranks','shop','wheel','wishes','archive','settings','student']
SHOT = '--shots' in sys.argv

JS_OVERFLOW = """() => {
  const vw = document.documentElement.clientWidth;
  const res = {vw, scrollW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, bad: [], small: []};
  const clipped = el => { for(let p = el.parentElement; p; p = p.parentElement){
      const cs = getComputedStyle(p); if(p === document.body) break;
      if(/(auto|scroll|hidden)/.test(cs.overflowX) && p.getBoundingClientRect().width <= vw + 1) return true; } return false; };
  const sidebar = document.getElementById('sidebar');
  document.querySelectorAll('body *').forEach(el => {
    if(sidebar && sidebar.contains(el) && getComputedStyle(sidebar).position === 'fixed') return;
    const cs = getComputedStyle(el); if(cs.display === 'none' || cs.position === 'fixed') return;
    const r = el.getBoundingClientRect(); if(!r.width || !r.height) return;
    if((r.right > vw + 1 || r.left < -1) && !clipped(el)){
      res.bad.push((el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '')).slice(0,70) + ' L' + Math.round(r.left) + ' R' + Math.round(r.right));
    }
    const interactive = el.matches('button,a,select,input:not([type=hidden]),textarea,.nav-item,[data-act],.qcard,.qtool,.qmore,.chip .x,.mem-chip .mv,summary');
    if(interactive && cs.visibility !== 'hidden' && (r.height < 36 || r.width < 36) && !el.closest('.hidden')){
      res.small.push((el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/)[0] : '')) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    }
  });
  return res;
}"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        report = {}
        for w in WIDTHS:
            ctx = await b.new_context(viewport={'width': w, 'height': 800}, has_touch=w < 900, is_mobile=w < 900, device_scale_factor=1)
            page = await ctx.new_page()
            errs = []
            page.on('pageerror', lambda e: errs.append(str(e)))
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            await page.goto('file://' + ROOT + '/index.html')
            await page.wait_for_selector('.nav-item svg', state='attached', timeout=15000)
            await page.wait_for_timeout(400)
            for v in VIEWS:
                await page.evaluate("(v) => { document.querySelector('.nav-item[data-view=\"'+v+'\"]').click(); }", v)
                await page.wait_for_timeout(250)
                r = await page.evaluate(JS_OVERFLOW)
                r['overflow_px'] = r['scrollW'] - r['vw']
                report[f'{w}/{v}'] = r
                if SHOT:
                    await page.screenshot(path=str(OUT / f'{w}_{v}.png'), full_page=False)
            report[f'{w}/_errors'] = errs
            await ctx.close()
        await b.close()
    json.dump(report, open(OUT / 'report.json', 'w'), ensure_ascii=False, indent=1)
    for k, r in report.items():
        if k.endswith('_errors'):
            if r: print(k, 'ERRORS', r[:3]); continue
            continue
        bad = sorted(set(r['bad'])); small = r['small']
        flag = 'OVERFLOW' if r['overflow_px'] > 0 else 'ok'
        print(f"{k:22s} {flag:8s} scrollW-vw={r['overflow_px']:4d} offenders={len(bad):3d} smallTargets={len(small):3d}")
asyncio.run(main())
