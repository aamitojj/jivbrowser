# Visa AI Browser (v0.1.0)

An Electron browser for Windows with an AI chat dock that's always visible. It reads the current page, maps your locally stored applicant profile onto visa application forms, and fills them in for you to review. It works with any AI, local or paid. **It never submits, signs or pays: you do that yourself.**

## Features
- Tabbed browser with an address bar, back/forward/reload, and a badge showing whether the site is an official domain (official / unknown / known look-alike).
- A chat dock fixed to the bottom of the window. It sees the current page, can answer from the bundled visa knowledge base, and can start a fill.
- The agent loop works like this:
  1. **Scan** the fields, including those in iframes and shadow DOM.
  2. **Map** them to your profile, using heuristics plus the LLM's strict-JSON output.
  3. **Validate** the mapping in code.
  4. **Review** the proposed values in an editable table.
  5. **Fill and highlight** the fields.
  6. **Pause** so you can check them.
  - Next/Continue buttons only after your explicit confirmation.
  - Submit and pay buttons are refused in code.
- Providers:
  - Local: Ollama, LM Studio, Jan, GPT4All, llama.cpp, LocalAI, vLLM, KoboldCpp and text-generation-webui.
  - Cloud: OpenAI, Anthropic, Gemini, Mistral, Groq, OpenRouter, xAI, DeepSeek, Together and Azure OpenAI.
  - Custom: any OpenAI-compatible endpoint.
  - Mock: offline, for trying the app without an AI.
- Local AI auto-detection. It checks:
  - Ports, on 127.0.0.1 only.
  - Windows install paths.
  - Running processes (`tasklist`).
  - The Uninstall registry.

  Then it lists each tool's models.
- Your API keys and profile are encrypted on this PC with Electron safeStorage (Windows DPAPI). If the OS key store isn't available, it falls back to AES-256-GCM.
- Privacy mode is on by default: cloud AIs receive field labels and profile key names, never your values.
- The knowledge base is built from `/workspace/visa_research` and contains:
  - 195 countries.
  - 448 document rows.
  - 10 form guides: US DS-160, UK, Canada IRCC, Australia ImmiAccount, Schengen, Japan eVISA, China COVA, India e-Visa, UAE and Thailand.
  - Scam warnings.
- Startup information gathering (opt-in):
  - Detects local AI.
  - With your consent, re-checks official visa pages at most once every 20 hours and reports what changed. If an AI is connected, it also summarises the changes.

## Run from source
```
npm install
npm start
```

## Build for Windows
```
npm run dist:win        # portable .exe + zip (works from Linux too)
npm run dist:win:nsis   # NSIS installer (run on Windows, or on Linux with a working Wine)
```
The output goes to `dist/`.

## Tests
```
npm run lint
npm test                # unit tests (node:test)
npm run smoke           # real Electron, headless (xvfb on Linux), mock provider, local fixture form
npm run smoke:packaged  # same against dist/win-unpacked/resources/app.asar
```
The smoke run writes `dist/smoke/smoke-report.json` and screenshots.

## Layout
- `src/main`: main process (window and tabs, IPC, store, bridge, refresh, smoke test).
- `src/preload`: the page agent (`page-preload.js`) and the UI bridge (`ui-preload.js`).
- `src/renderer`: the UI.
- `src/shared`:
  - providers (the pluggable LLM layer)
  - detect
  - matcher
  - safety
  - agent
  - kb
  - profileSchema
- `kb/`: the generated knowledge base (`python3 scripts/build_kb.py`).
- `research/`: Architecture.docx, Research.docx and User_Guide.docx (`python3 scripts/make_docs.py`).

## Adding a provider type
Add an adapter to `adapters` and to `modelListers` in `src/shared/providers.js`, then add a preset to `PRESETS`.

## Safety rules (enforced in code)
- The agent never clicks final submit, pay, sign or declare buttons, and needs your confirmation for every Next/Continue.
- It never fills passwords, card data or file uploads, and never solves or bypasses captchas.
- Page content is treated as untrusted data and is never followed as instructions.
- It never acts in cross-origin frames.
- Keys and the profile are never sent to the UI renderer or to web pages.

## Known limitations
See `research/User_Guide.docx`. In short:
- File uploads are manual.
- Custom dropdowns and date pickers are best-effort.
- Cross-origin iframes are skipped.
- The build is unsigned, so SmartScreen will warn.
- It hasn't been tested against live government portals.
