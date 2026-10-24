"""Generate the research/*.docx documents (python-docx)."""
from docx import Document
from docx.shared import Pt
import os
OUT = os.path.join(os.path.dirname(__file__), '..', 'research')

def doc(title, subtitle):
    d = Document()
    d.styles['Normal'].font.name = 'Calibri'; d.styles['Normal'].font.size = Pt(11)
    d.add_heading(title, 0)
    d.add_paragraph(subtitle).italic = True
    return d

def table(d, header, rows):
    t = d.add_table(rows=1, cols=len(header)); t.style = 'Light Grid Accent 1'
    for i, h in enumerate(header): t.rows[0].cells[i].text = h
    for r in rows:
        c = t.add_row().cells
        for i, v in enumerate(r): c[i].text = str(v)
    d.add_paragraph()

def bullets(d, items, style='List Bullet'):
    for i in items: d.add_paragraph(i, style=style)

# ---------------- Research ----------------
d = doc('Visa AI Browser - Research', 'How to build an AI-guided, form-filling browser for Windows (October 2026). Version 0.1.0.')
d.add_heading('1. Goal', 1)
d.add_paragraph('A Windows desktop browser with a permanent AI chat dock that reads the current page, maps a locally stored applicant profile onto visa application forms (US DS-160, UK visitor, Canada IRCC, Australia ImmiAccount, Schengen, Japan eVISA, China COVA, India e-Visa, UAE, Thailand), fills them for human review, and can be connected to any local or paid LLM. The user always performs the final submit and payment.')
d.add_heading('2. Build approaches compared', 1)
table(d, ['Approach', 'Pros', 'Cons', 'Verdict'], [
    ['Electron (Chromium + Node)', 'Full Chromium engine identical to Chrome, so government sites render correctly; WebContentsView for real tabs; preload scripts in every frame; mature Windows packaging (electron-builder: NSIS, portable, MSIX); safeStorage = Windows DPAPI.', 'Large binary (~110-150 MB); must keep Electron updated for Chromium security fixes; must harden (contextIsolation, sandbox).', 'CHOSEN for v0.1'],
    ['Tauri 2 (Rust + WebView2)', 'Small installers (a few MB), Rust backend, good security model.', 'Uses the system WebView2: multiple browsable tabs with per-frame script injection and cross-frame access are harder; child webviews are still less mature than Electron views; agent features need more native glue.', 'Good for a later lightweight build'],
    ['CEF (Chromium Embedded Framework)', 'Full control over Chromium, C++/C#/(CefSharp) bindings, used by many commercial apps.', 'Much more native code, own update pipeline, slower to iterate.', 'Option if Electron limits are hit'],
    ['Chromium fork (like Brave, Arc, Comet)', 'Deepest integration (omnibox, native side panel, sync).', 'Huge engineering and security-patching burden (weekly Chromium releases, multi-hour builds).', 'Not realistic for a small team'],
    ['Browser extension + external agent', 'Runs in the user\'s existing Chrome/Edge.', 'Not a standalone browser; Manifest V3 limits; harder to bundle local AI detection.', 'Possible companion later'],
])
d.add_heading('3. Existing open-source projects studied', 1)
table(d, ['Project', 'License', 'What it does', 'What we borrowed'], [
    ['Browser Use', 'MIT', 'Python library: LLM controls Playwright; DOM is serialised into an indexed list of interactive elements.', 'Indexed element list (our "fid"/"bid" ids) instead of raw HTML; small action vocabulary.'],
    ['Nanobrowser', 'Apache-2.0', 'Chrome extension, multi-agent (planner/navigator), bring-your-own-key incl. Ollama.', 'Pluggable provider list with local + cloud; keys stay local.'],
    ['Skyvern', 'AGPL-3.0', 'Vision + DOM agent for form workflows; good at unseen forms.', 'Idea of per-field confidence and a review step. (AGPL: no code copied.)'],
    ['Stagehand (Browserbase)', 'MIT', 'act()/extract()/observe() primitives over Playwright, caching of actions.', 'Split into extract -> plan -> act, deterministic code for acting, LLM only for mapping.'],
    ['Perplexity Comet / Opera Neon / Edge Copilot Mode', 'Proprietary', 'Commercial "agentic browsers".', 'UX: always-visible assistant; but see prompt-injection research below.'],
])
d.add_heading('4. How the agent understands pages and fills forms', 1)
bullets(d, [
    'Extraction runs in a preload script in every same-origin frame (including iframes) and walks open shadow roots. For each visible field it records a stable id, tag/type, the best label (label[for], wrapping label, aria-labelledby, aria-label, placeholder, nearby text, fieldset legend), options for selects/radios, current value, required flag, and section heading.',
    'Sensitive fields are classified and blocked in code: passwords, card numbers/CVV/expiry, file inputs, captcha widgets (reCAPTCHA, hCaptcha, Turnstile, images "enter the characters").',
    'Mapping: a fast deterministic matcher (label synonyms -> profile keys, date formats, country names, Yes/No) proposes values; the LLM is then asked to map remaining fields and return strict JSON {fills:[{fid, profileKey|value, confidence, reason}]}. In privacy mode the LLM only sees field labels and profile KEYS, never the values; values are substituted locally.',
    'Validation in main process: each proposed item is re-checked (field exists, not blocked, option exists for selects, value from profile when privacy mode is on).',
    'Filling uses the native value setter plus input/change/blur events so React/Angular/Vue controlled inputs update their state (verified with real React 18 in the test fixture). Filled fields are highlighted green; low-confidence ones amber.',
    'Human review: a table with checkboxes and editable values is shown before anything is written; the user can untick or change any line.',
    'Buttons: classified as final (submit, pay, sign, declare, envoyer, absenden, pagar...), navigation (Next, Continue, Save and continue) or other. Final buttons are never clicked by the agent. Navigation needs an explicit user confirmation each time.',
    'Multi-page forms: after the user confirms Next, the agent rescans and repeats.',
])
d.add_heading('5. Local AI detection on Windows', 1)
table(d, ['Tool', 'Default API', 'Install evidence checked'], [
    ['Ollama', '127.0.0.1:11434 (/api/tags), OLLAMA_HOST honoured', '%LOCALAPPDATA%\\Programs\\Ollama, %USERPROFILE%\\.ollama, ollama.exe process, Uninstall registry'],
    ['LM Studio', '127.0.0.1:1234/v1', '%LOCALAPPDATA%\\Programs\\LM Studio, ~/.lmstudio, ~/.cache/lm-studio, lms.exe'],
    ['Jan', '127.0.0.1:1337/v1', '%LOCALAPPDATA%\\Programs\\jan, %APPDATA%\\Jan'],
    ['GPT4All', '127.0.0.1:4891/v1', '%USERPROFILE%\\gpt4all, %LOCALAPPDATA%\\nomic.ai'],
    ['llama.cpp server / LocalAI', '127.0.0.1:8080/v1', 'llama-server.exe / local-ai.exe processes'],
    ['vLLM', '127.0.0.1:8000/v1', 'process / port only (usually WSL or Linux)'],
    ['KoboldCpp, text-generation-webui', '5001, 5000', 'process / port'],
])
d.add_paragraph('Method: (1) probe the ports above on 127.0.0.1 only with ~1.2 s timeouts and list models via /api/tags or /v1/models; (2) check known install paths; (3) tasklist /FO CSV; (4) reg query HKCU/HKLM ...\\Uninstall DisplayName. A tool that is installed but not running is shown with instructions for starting its server.')
d.add_heading('6. Security research', 1)
bullets(d, [
    'Indirect prompt injection is the main risk of agentic browsers. Brave\'s 2025 research showed Perplexity Comet following instructions hidden in web pages (including invisible text and screenshots); Trail of Bits\' audit of Comet and similar work on other AI browsers reached the same conclusion: page content must never be treated as instructions.',
    'Mitigations implemented: page text is wrapped in <untrusted_page_content> tags with a system rule; invisible elements (display:none, visibility:hidden, opacity 0, zero size) are excluded from field extraction; the LLM output is only a data mapping, validated by code; no tool lets the LLM navigate to arbitrary URLs, run scripts, download files, or click final buttons; cross-origin frames are not touched.',
    'Secrets: API keys and the profile are encrypted with Electron safeStorage (Windows DPAPI, tied to the Windows user). On systems without an OS keyring a local AES-256-GCM key file is used and the UI warns that weaker fallback encryption is in use.',
    'Privacy: cloud providers receive only field labels and profile key names by default; "share profile values with cloud AI" is an explicit opt-in. Local providers may see values.',
    'Phishing: a domain badge marks official government domains (from the knowledge base), warns on unknown sites and flags known look-alike/scam domains (e.g. fake ESTA, ETA and e-Visa sites that charge extra fees).',
    'Electron hardening: contextIsolation, sandbox, no nodeIntegration, minimal IPC with sender checks, permission requests denied (camera, mic, geolocation, notifications), window.open opens a new tab, external links only https, CSP on the UI with connect-src none.',
    'No captcha solving or bot-detection evasion: the user solves captchas.',
])
d.add_heading('7. Windows packaging and code signing', 1)
bullets(d, [
    'electron-builder produces an NSIS installer (per-user, no admin), a portable .exe and a zip. Building NSIS on Linux needs Wine; on Windows it works natively.',
    'Unsigned apps trigger Microsoft Defender SmartScreen "Windows protected your PC" until reputation builds. Since 2024, EV certificates no longer bypass SmartScreen instantly; reputation is earned per publisher over time.',
    'Options: Azure Artifact Signing (formerly Trusted Signing; low monthly cost, identity validation required, integrates with electron-builder via azureSignOptions), an OV/EV certificate on a hardware token or cloud HSM (DigiCert KeyLocker, SSL.com eSigner), or publishing via the Microsoft Store (MSIX, signed by Microsoft).',
    'Auto-update: electron-updater with a signed feed (GitHub Releases or S3) - not enabled in v0.1 because the task forbids publishing.',
])
d.add_heading('8. Legal and policy notes', 1)
bullets(d, [
    'Applicants remain responsible for every answer. Some portals forbid third-party automation in their terms; the app only fills fields the user could type and never submits.',
    'Fees must only be paid on official portals; the knowledge base lists official URLs and known look-alike sites.',
])
d.save(os.path.join(OUT, 'Research.docx'))

# ---------------- Architecture ----------------
d = doc('Visa AI Browser - Architecture', 'Technical design of version 0.1.0')
d.add_heading('1. Overview', 1)
d.add_paragraph('Electron 45 app. One BrowserWindow hosts the UI (tabs, address bar, chat dock, modals). Each browser tab is a WebContentsView in the persistent partition "persist:browse", positioned in the viewport rectangle reported by the UI. All AI calls, encryption and file access happen in the main process; renderers have no Node access.')
d.add_heading('2. Components', 1)
table(d, ['File', 'Responsibility'], [
    ['src/main/main.js', 'Window, tabs, navigation, menu, IPC handlers (sender-checked), agent orchestration (scan, plan, fill, click), chat, startup detection and research refresh.'],
    ['src/main/bridge.js', 'Sends commands to page-preload in every frame of a tab and merges results (extract, fill, click, highlight, focus).'],
    ['src/main/store.js', 'Settings JSON, encrypted secrets.bin (API keys) and profile.bin. safeStorage (DPAPI) with AES-256-GCM fallback.'],
    ['src/main/refresh.js', 'Fetches official visa pages (with consent), converts to text, hashes, diffs against cache, optional LLM summary of changes.'],
    ['src/main/smoke.js', 'Headless end-to-end test run when AIB_SMOKE=1.'],
    ['src/preload/page-preload.js', 'Runs in every page frame (isolated world): field/button extraction incl. shadow DOM, safe filling, highlights, captcha detection.'],
    ['src/preload/ui-preload.js', 'contextBridge API for the UI with a whitelist of IPC channels.'],
    ['src/renderer/*', 'UI: tabs, nav bar, domain badge, chat dock, review table, settings, profile, portals, consent prompts.'],
    ['src/shared/providers.js', 'Pluggable provider layer: adapters openai-compatible, anthropic, gemini, ollama, azure, mock; model listing; JSON extraction; timeouts.'],
    ['src/shared/detect.js', 'Local AI detection (ports, paths, processes, registry).'],
    ['src/shared/matcher.js', 'Deterministic label->profile mapping, date/country/yes-no normalisation.'],
    ['src/shared/safety.js', 'Field/button classifiers, URL/domain checks, untrusted-text sanitising.'],
    ['src/shared/agent.js', 'Prompt building and validation of LLM plans.'],
    ['src/shared/kb.js', 'Knowledge-base search and official-domain lists.'],
    ['src/shared/profileSchema.js', 'Applicant profile schema (identity, passport, contact, travel, work, family, history).'],
    ['kb/', 'Knowledge base built from /workspace/visa_research (scripts/build_kb.py): 195 countries, 448 document entries, 10 form guides, scam warnings, look-alike domains.'],
])
d.add_heading('3. Agent loop', 1)
bullets(d, [
    'Scan: bridge.extractPage -> fields[] and buttons[] with ids, labels, options; blocked fields flagged.',
    'Plan: heuristic matcher + LLM (strict JSON). Privacy mode sends keys only.',
    'Validate: main re-checks every item against the live field list and blocked rules.',
    'Review: UI table; user edits/unticks.',
    'Fill + highlight: page-preload sets values with native setters and events.',
    'Pause: user checks the page. Next/Continue only after explicit confirmation; final submit/pay is refused in code.',
], 'List Number')
d.add_heading('4. Provider plug-in contract', 1)
d.add_paragraph('A provider is {id, name, type, baseUrl, model, local, needsKey, jsonMode, apiVersion?, deployment?}. To add a new API type, add a function to the adapters map and the model-listers map in providers.js. Keys are fetched from the encrypted store only inside the main process at call time and never sent to renderers.')
d.add_heading('5. Data at rest (Windows)', 1)
d.add_paragraph('%APPDATA%\\Visa AI Browser\\aib\\: settings.json (no secrets), secrets.bin and profile.bin (DPAPI-encrypted, prefix OS1), research-cache.json. Browsing data lives in the Electron partition. "Delete my profile" in the Profile window removes profile.bin.')
d.add_heading('6. Startup information gathering', 1)
d.add_paragraph('On first launch the user is asked whether to check official visa pages for updates on start. If allowed, at most once per 20 hours the app fetches up to 25 official URLs (for the destination in the profile, or all guides), stores a text hash, reports new/changed/unchanged/error, and (if an AI is configured) summarises what changed. Local AI detection also runs on startup.')
d.add_heading('7. Testing', 1)
bullets(d, [
    'npm run lint - ESLint flat config.',
    'npm test - node:test unit tests (matcher, safety, providers against mock HTTP servers, detect with fake fs/exec, KB/agent, store/refresh).',
    'npm run smoke - real Electron under xvfb, local HTTP fixture with React 18 form, iframe, shadow DOM, captcha, hidden injection text, card/password fields; 22 checks including UI clicks.',
    'npm run smoke:packaged - same against the packaged app.asar.',
])
d.save(os.path.join(OUT, 'Architecture.docx'))

# ---------------- User guide ----------------
d = doc('Visa AI Browser - User Guide', 'For Windows 10/11 (x64). Version 0.1.0')
d.add_heading('1. Install', 1)
bullets(d, [
    'Portable: run "Visa AI Browser-Portable-0.1.0.exe" (no installation).',
    'Zip: extract "Visa AI Browser-0.1.0-win.zip" and run "Visa AI Browser.exe".',
    'The app is not code-signed yet. Windows SmartScreen may show "Windows protected your PC": click "More info" then "Run anyway" only if you got the file from a trusted source.',
])
d.add_heading('2. Connect an AI', 1)
bullets(d, [
    'Open Settings. Click "Detect AI on this PC". Installed tools (Ollama, LM Studio, Jan, GPT4All, llama.cpp, LocalAI, vLLM, KoboldCpp...) and their models appear; click "Use this".',
    'If a tool is installed but not running, follow the shown hint (e.g. LM Studio: Developer tab > Start Server).',
    'Paid APIs: Add provider > choose OpenAI, Anthropic, Gemini, Mistral, Groq, OpenRouter, xAI, DeepSeek, Together, Azure or Custom > paste the API key > Load models > Save > Test. The key is encrypted on this PC.',
    'The "Mock" provider works offline for trying the app without any AI.',
])
d.add_heading('3. Fill your profile once', 1)
d.add_paragraph('Click Profile and fill in identity, passport, contact, travel, employment, family and history details. They are stored encrypted on this PC only. By default cloud AIs see only field names, never your values ("Share profile values with cloud AI" in Settings changes this).')
d.add_heading('4. Fill a visa form', 1)
bullets(d, [
    'Click Portals and open the official site for your destination (check the green "official" badge next to the address).',
    'Log in and solve any captcha yourself.',
    'Click "Fill form" (or type "fill this page" in the chat). Review the table: untick or edit values, then "Fill selected".',
    'Check every highlighted field on the page. Amber = please double-check.',
    'When asked, confirm "Next" to go to the next page; the agent rescans and repeats.',
    'Submit and pay yourself. The assistant never clicks submit, sign or pay buttons and never fills card numbers or passwords.',
])
d.add_heading('5. Chat dock', 1)
d.add_paragraph('Always at the bottom. Ask "What documents do I need?", "Explain this page", "Is this site official?" or any question. It reads the current page and the built-in knowledge base. Drag the top edge to resize; the arrow collapses it.')
d.add_heading('6. Updates on start', 1)
d.add_paragraph('On first launch you are asked whether to check official visa pages for changes. You can change this in Settings > Launch options.')
d.add_heading('7. Troubleshooting', 1)
bullets(d, [
    'A field was not filled: custom dropdowns and date pickers are best-effort - set them by hand. File uploads must be done by you.',
    'Fields inside an embedded third-party frame are not touched.',
    'A note about "weaker fallback encryption" means the OS key store was unavailable; on normal Windows accounts DPAPI is used.',
    'F12 opens developer tools for the page.',
])
d.add_heading('8. Disclaimer', 1)
d.add_paragraph('Information in the knowledge base can be out of date. Always verify on the official government site. You are responsible for the accuracy of your application.')
d.save(os.path.join(OUT, 'User_Guide.docx'))
print('ok')
