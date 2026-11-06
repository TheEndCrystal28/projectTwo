#!/usr/bin/env python3
"""Bundle index.html + style.css + script.js into one double-clickable file.

Usage: python3 build.py [output.html]   (default: dist/index.html)
"""
import pathlib, sys

root = pathlib.Path(__file__).parent
frontend = root / 'frontend'
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root / 'dist' / 'index.html'
html = (frontend / 'index.html').read_text(encoding='utf8')
css = (frontend / 'style.css').read_text(encoding='utf8')
js = (frontend / 'script.js').read_text(encoding='utf8')
assert '</script' not in js.lower(), 'script.js contains a literal </script> which would end an inline <script> early; write it as <\\/script>'
link, tag = '<link rel="stylesheet" href="style.css">', '<script src="script.js"></script>'
assert link in html and tag in html, 'index.html no longer references style.css/script.js'
html = html.replace(link, '<style>\n' + css + '</style>')
html = html.replace(tag, '<script>\n' + js + '</script>')
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(html, encoding='utf8')
print('wrote', out, len(html), 'bytes')
