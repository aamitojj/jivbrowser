"""v0.3 research documents: research/US_Canada_Research.docx and research/Agent_Research.docx.
Facts and URLs for the US/Canada part come from src/shared/usca.js (single source of truth, dumped via node)."""
import json, os, subprocess
from docx import Document
from docx.shared import Pt
ROOT = os.path.join(os.path.dirname(__file__), '..')
OUT = os.path.join(ROOT, 'research')
V = '0.3.0'
U = json.loads(subprocess.check_output(['node', '-e', "const u=require('./src/shared/usca.js');process.stdout.write(JSON.stringify({SRC:u.SRC,BOT:u.BOT_POLICY,TIPS:u.INDIA_TIPS,PAGES:u.DS160_PAGES,PROGRAMS:u.PROGRAMS,CHECK:u.CHECKLISTS}))"], cwd=ROOT))
S = U['SRC']

def doc(title, subtitle):
    d = Document(); d.styles['Normal'].font.name = 'Calibri'; d.styles['Normal'].font.size = Pt(11)
    d.add_heading(title, 0); d.add_paragraph(subtitle).italic = True; return d
def table(d, header, rows):
    t = d.add_table(rows=1, cols=len(header)); t.style = 'Light Grid Accent 1'
    for i, h in enumerate(header): t.rows[0].cells[i].text = h
    for r in rows:
        c = t.add_row().cells
        for i, v in enumerate(r): c[i].text = str(v)
    d.add_paragraph()
def fk(f):
    if isinstance(f, dict): return str(f.get('key', '')) + (' (' + f['part'] + ')' if f.get('part') else '')
    if isinstance(f, list): return fk(f[-1]) if f else ''
    return str(f)
def bullets(d, items):
    for i in items: d.add_paragraph(i, style='List Bullet')

# ================================================================ US & Canada
d = doc('Jiv Browser - US & Canada Research', f'Visas for Indian applicants: forms, fees, scheduling and the automation question. Checked October 2026 for version {V}. Labels: [official] = government or its contractor; [secondary] = news/law firm; [community] = forum reports, unverified.')
d.add_heading('1. Summary', 1)
bullets(d, [
    'US B1/B2 from India: DS-160 online form (CEAC), MRV fee US$185, OFC biometrics at a VAC at least one day before the consular interview, booked on usvisascheduling.com. Waits differ widely by post (months).',
    'The scheduling site forbids automated access and limits daily logins; the US Mission in India cancelled about 2,000 bot-made appointments (26 March 2025) and suspended the accounts. Applicants reported a new no-plugins/no-bots notice in August 2026. Therefore Jiv Browser never books, never solves captchas, uses no hidden APIs, multiple accounts or proxies, and its automatic refresh is OFF by default behind a ToS warning.',
    'Canada: Indians need a visitor visa (TRV) applied for in the IRCC portal (GCKey or sign-in partner), CAD 100 + biometrics CAD 85 at a VFS Global centre in India. The eTA is NOT available to Indian passport holders.',
    'The US$250 "visa integrity fee" (law of 4 July 2025) was still not being collected in October 2026 (fee schedule unchanged) [secondary].',
])
d.add_heading('2. Bot / automation stance (most important)', 1)
d.add_paragraph(U['BOT']['summary'])
table(d, ['Source', 'What it says', 'URL'], [[q['who'], q['text'], q['url']] for q in U['BOT']['quotes']])
bullets(d, [
    'Consequence for design: the slot finder only reads the calendar page the user has opened and logged into themselves, in their normal tab. Default mode "passive" (no reloads). Optional "auto" refresh needs an explicit ToS acknowledgement, has a 15-minute floor, ±30% jitter, exponential backoff and a daily cap, and stops immediately on a captcha, "Access limitation", login-limit or account warning.',
    'On a matching date it notifies, plays a sound, brings the window forward and pre-selects the date/time; the user clicks the site\'s own confirm button.',
])
d.add_heading('3. US programmes, fees and Indian specifics', 1)
table(d, ['Programme', 'Fee / key facts', 'Relevant to Indians', 'Source'],
      [[p.get('title', p['id']), p.get('fee', ''), 'yes' if p.get('india') is True else (p.get('india') if isinstance(p.get('india'), str) else 'no'), p.get('url', '')] for p in U['PROGRAMS']])
d.add_heading('4. India scheduling tips', 1)
table(d, ['Tip', 'Label', 'Source'], [[t['text'], t['label'], t.get('url') or '(none)'] for t in U['TIPS']])
d.add_heading('5. DS-160 page map used by the app', 1)
d.add_paragraph(f'Official form: {S["ds160"]} (FAQ: {S["ds160Faq"]}; photo rules: {S["photo"]}). The session times out after about 20 minutes of inactivity; write down the Application ID (AA00XXXXXX) to retrieve the form. Field IDs are ASP.NET controls (ctl00_SiteContentPlaceHolder_FormView1_...); the live site may change them, so matching also falls back to labels.')
table(d, ['Page', 'Mapped fields'], [[p['title'], ', '.join(fk(f) for f in (p.get('fields') or [])) or '(manual / conditional)'] for p in U['PAGES']])
d.add_heading('6. Other official sources', 1)
table(d, ['Key', 'URL'], [[k, v] for k, v in S.items()])
d.add_heading('7. Limits of this research', 1)
bullets(d, [
    'Wait times and fees change; the app shows the date checked and links to the official page.',
    'The scheduling site and CEAC could not be tested live (no account, and automated testing would itself breach the ToS). Field maps and calendar parsing are built from public descriptions and tested on local mock pages.',
    'The August 2026 notice is a community report; the ustraveldocs page is script-rendered and could not be fetched.',
])
d.save(os.path.join(OUT, 'US_Canada_Research.docx'))

# ================================================================ Agent
d = doc('Jiv Browser - Agent Research', f'Design of the Jiv Agent (tool-calling browser agent with a guard layer). Version {V}, October 2026.')
d.add_heading('1. Sources', 1)
table(d, ['Topic', 'Source'], [
    ['Indirect prompt injection in AI browsers (Comet)', 'https://brave.com/blog/comet-prompt-injection/'],
    ['OWASP LLM01 Prompt Injection', 'https://genai.owasp.org/llmrisk/llm01-prompt-injection/'],
    ['"Lethal trifecta" (private data + untrusted content + exfiltration)', 'https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/'],
    ['OpenAI function calling', 'https://platform.openai.com/docs/guides/function-calling'],
    ['Anthropic tool use', 'https://docs.anthropic.com/en/docs/build-with-claude/tool-use'],
    ['Ollama tool support', 'https://ollama.com/blog/tool-support'],
    ['Confirmation before consequential actions (Operator)', 'https://openai.com/index/introducing-operator/'],
    ['Look-alike domains: Unicode confusables (UTS #39)', 'https://www.unicode.org/reports/tr39/'],
    ['Electron safeStorage (DPAPI on Windows)', 'https://www.electronjs.org/docs/latest/api/safe-storage'],
    ['Electron security checklist', 'https://www.electronjs.org/docs/latest/tutorial/security'],
])
d.add_heading('2. Loop', 1)
bullets(d, [
    'Tools: plan, open_tab, navigate, read_page, fill_from_profile, fill_fields ({{profile.key}} placeholders), click (non-final only), scroll, search_kb, web_search, read_files, save_capture, get_profile, slot_watch (passive only), checklist, add_reminder, ask_user, finish.',
    'Native tool calls for OpenAI-compatible, Anthropic and Gemini APIs; a JSON-action fallback for models without tool support. Max 30 steps. Every step is shown live; Pause, Stop and Esc work at any time.',
    'Mascot "Jiv": an animated, draggable overlay linked to the chat dock; its shield is green when the guard is active and grey when the profile is locked.',
])
d.add_heading('3. Guard layer (runs in the main process, not in the model)', 1)
bullets(d, [
    'Domain allowlist (official US/Canada/visa sites + user additions); look-alike detection (edit distance, digit/letter swaps, Unicode confusables, sub-domain tricks) blocks navigation and filling.',
    'Never: submit, pay, sign, book, declare buttons; password, card, CVV or OTP fields; file uploads.',
    'Sensitive values (passport number, dates of birth, national IDs...) need per-action approval. Cloud AIs see redacted tokens; values are substituted locally.',
    'Injection detection: instructions found in page text or files are flagged, URLs they mention are blocked for this run, and the model is told the content is untrusted data.',
    'Audit log of every tool call and verdict (values redacted), encrypted at rest; viewable in Security.',
    'Encrypted profile and secrets (safeStorage/DPAPI); auto-lock after N minutes with a PIN (Windows Hello not implemented).',
])
d.add_heading('4. Tests', 1)
bullets(d, [
    'Unit (fake browser): multi-page IRCC stops before submit; injected instruction refused; sensitive values declined without approval; look-alike blocked; stop() halts.',
    'Smoke (real Electron): mock IRCC 3 pages filled, submit click blocked, injected navigate to evil-collector.test blocked and never visited, look-alike tab fill blocked, audit log has no raw passport number, mascot shield colour changes on lock.',
])
d.add_heading('5. Residual risks', 1)
bullets(d, [
    'Prompt injection cannot be fully prevented; the guard limits what a hijacked model can do but the user must still review every page.',
    'Detection of final buttons and sensitive fields is heuristic; unusual wording can be missed. Treat amber highlights as must-check.',
    'Live portals were not tested.',
])
d.save(os.path.join(OUT, 'Agent_Research.docx'))
print('v03 docs ok')
