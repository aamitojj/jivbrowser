"""v0.4 document: research/Browser_Guide.docx (everyday-browser features, shortcuts, safety, limitations).
Engine list comes from src/shared/search.js; shortcuts from src/main/menus.js (single sources of truth)."""
import json, os, re, subprocess
from docx import Document
from docx.shared import Pt
ROOT = os.path.join(os.path.dirname(__file__), '..')
OUT = os.path.join(ROOT, 'research')
V = json.load(open(os.path.join(ROOT, 'package.json')))['version']
ENG = json.loads(subprocess.check_output(['node', '-e', "const s=require('./src/shared/search.js');const L=(s.BUILTIN||s.ENGINES||s.builtins||[]);process.stdout.write(JSON.stringify((Array.isArray(L)?L:Object.values(L)).map(e=>({id:e.id,name:e.name,url:e.url||e.search,kw:e.keyword||''}))))"], cwd=ROOT))
menus = open(os.path.join(ROOT, 'src', 'main', 'menus.js'), encoding='utf8').read()
SC = []
seen = set()
for m in re.finditer(r"label: '([^']*)', accelerator: '([^']*)'", menus):
    lab, acc = m.group(1).strip(), m.group(2).replace('CmdOrCtrl', 'Ctrl')
    if (lab, acc) in seen: continue
    seen.add((lab, acc)); SC.append((lab, acc))
merged = {}
for lab, acc in SC:
    if lab.startswith('Jiv UI'): continue
    merged.setdefault(lab, [])
    if acc not in merged[lab]: merged[lab].append(acc)

d = Document(); d.styles['Normal'].font.name = 'Calibri'; d.styles['Normal'].font.size = Pt(11)
d.add_heading('Jiv Browser - Everyday Browser Guide', 0)
d.add_paragraph(f'Version {V}. Everything Chrome users expect, plus the Jiv assistant. Nothing here sends your data anywhere.').italic = True
def bullets(items):
    for i in items: d.add_paragraph(i, style='List Bullet')
def table(header, rows):
    t = d.add_table(rows=1, cols=len(header)); t.style = 'Light Grid Accent 1'
    for i, h in enumerate(header): t.rows[0].cells[i].text = h
    for r in rows:
        c = t.add_row().cells
        for i, v in enumerate(r): c[i].text = str(v)
    d.add_paragraph()

d.add_heading('1. Search engines', 1)
d.add_paragraph('Settings > Search engine. Type a search in the address bar; the default is DuckDuckGo. Add your own engine with a URL containing %s (https only) and a shortcut keyword; type the keyword, then Space or Tab. The Jiv Agent\'s web search uses the same engine, and falls back to DuckDuckGo\'s HTML page if the chosen engine cannot be read.')
table(['Engine', 'Search URL'], [[e['name'], e['url']] for e in ENG])
d.add_heading('2. Bookmarks', 1)
bullets(['Ctrl+D or the star in the address bar bookmarks the page; Ctrl+Shift+D bookmarks all tabs.', 'Ctrl+Shift+B shows or hides the bookmarks bar; folders open as menus.', 'Ctrl+Shift+O opens the bookmark manager (jiv://bookmarks): search, edit, folders, drag to move, delete.', 'Import or export a standard bookmarks HTML file (works with Chrome, Edge, Firefox, Safari). javascript: links are dropped on import.'])
d.add_heading('3. History', 1)
bullets(['Ctrl+H opens jiv://history: search, remove single entries or selected ones, "More from this site".', 'Recently closed tabs; Ctrl+Shift+T reopens the last one.', 'Ctrl+Shift+Delete: clear browsing data (history, downloads list, cookies and site data, cache, passwords, site settings) for the last hour, day, week, 4 weeks or all time.'])
d.add_heading('4. Downloads', 1)
bullets(['A download button with a progress ring appears in the toolbar; click it for the bubble (pause, resume, cancel, retry, open, show in folder).', 'Ctrl+J opens jiv://downloads with the full list and search.', 'Files that can run code (.exe, .msi, .bat, .cmd, .ps1, .vbs, .js, .jar, .scr and similar) are kept as "name.unconfirmed" until you click Keep; Discard deletes them.', 'Settings > Downloads: choose the folder or ask where to save each file.'])
d.add_heading('5. Incognito', 1)
bullets(['Ctrl+Shift+N opens an Incognito window in its own process with a dark look and an Incognito badge.', 'Nothing is saved: no history, cookies, cache, downloads list or session; everything is in memory and gone when you close the window.', 'Your encrypted Jiv profile is hidden from the assistant in Incognito unless you turn it on for that window. Bookmarks are visible but read-only.', 'Third-party cookies are blocked in Incognito (Chrome\'s default).'])
d.add_heading('6. Pages and tabs', 1)
bullets(['Find in page (Ctrl+F, F3/Shift+F3), zoom per site (Ctrl+plus/minus/0; remembered for the whole site), print (Ctrl+P), full screen (F11), view source (Ctrl+U), developer tools (F12), reload (F5) and hard reload (Ctrl+F5), save page (Ctrl+S), reader mode.', 'Right-click a tab to pin, mute, duplicate, add to a group, move or close others. Drag tabs to reorder. Groups have a name and a colour and can be collapsed.', 'Ctrl+Shift+A searches open and recently closed tabs.', 'On startup: open the new tab page (default), continue where you left off (tabs and groups are restored) or open specific pages. The home button is shown by default and can be hidden.'])
d.add_heading('7. Privacy and security', 1)
bullets(['HTTPS-first: sites are opened over https when possible; a warning page lets you continue over http.', 'Look-alike warning: domains imitating visa or government sites (for example extra words around "ircc", "vfs" or "usvisa") show a red warning page first. The Jiv Agent still refuses to act on them even if you continue.', 'Pop-up blocker: pop-ups not caused by a click are blocked and an infobar lets you allow them.', 'Site settings: camera, microphone, location, notifications, pop-ups, clipboard and more; ask, allow or block per site.', 'Cookies: allow all, block third-party in Incognito (default), block third-party, or block all.', 'Password manager: offers to save after you sign in, fills only on the same site, stores passwords encrypted with Windows DPAPI (safeStorage). The eye icon in Settings reveals a password only after you click it.', 'Address autofill is off until you turn it on; then it suggests your saved address only when you pick it.', 'Ad & tracker blocker (off by default): EasyList + EasyPrivacy lists bundled with the app; per-site counts on the shield.', 'Extensions (off by default): load an unpacked extension folder.', 'Dark theme: Settings > Appearance.'])
d.add_heading('8. The assistant and your passwords', 1)
bullets(['The Jiv assistant and agent can never read, type or receive a password. Password values are blanked before a page is shown to the AI, password fields are rejected by the safety check, and there is no channel from the AI to the password store.', 'The assistant does not read or act on jiv:// pages (settings, history, bookmarks, downloads).', 'It still never clicks submit, sign or pay, never solves captchas, and never books appointments.'])
d.add_heading('9. Import and default browser', 1)
bullets(['Settings > You and Jiv > Import: bookmarks and history from Chrome, Edge or Firefox on this PC. The other browser\'s files are read from a copy and never changed. Passwords are not imported.', 'Settings > Default browser: the installer registers Jiv with Windows; Windows then asks you to confirm it in Settings > Apps > Default apps.'])
d.add_heading('10. Keyboard shortcuts', 1)
table(['Action', 'Shortcut'], [[k, ', '.join(v)] for k, v in merged.items()])
d.add_heading('11. Known limitations', 1)
bullets(['Ctrl+N opens a new tab rather than a second normal window.', 'The pop-up blocker uses a recent-click heuristic (5 seconds), so a few legitimate pop-ups may need allowing.', 'Cookies, site data, cache and passwords are cleared for all time, even if a shorter range is chosen (history and downloads honour the range).', 'Extensions: unpacked folders only, partial Chrome extension API, no Chrome Web Store.', 'Ad-block lists do not update automatically; they are refreshed when the app is rebuilt.', 'Passwords are not imported from other browsers.', 'The dark theme covers the browser UI, popovers, jiv:// pages and the chat dock, but not every older panel.', 'Built and tested on Linux (xvfb); the Windows build and installer were not run on real Windows.'])
d.save(os.path.join(OUT, 'Browser_Guide.docx'))
print('wrote research/Browser_Guide.docx with', len(ENG), 'engines and', len(merged), 'shortcuts')
