# Changelog

## 0.5.0 — 2026-10-26
Adds Trading (Zerodha Kite Connect) and Stock Intelligence. Paper mode is the default. The AI can only propose trades. These are ideas, not investment advice.

### Added
- **Trading window** (Jiv menu → Trading (Zerodha), or Settings → Trading). It is sandboxed, uses a `trd.invoke`/`trd.on` preload whitelist and checks the IPC sender.
- **Kite Connect v3 client** (`src/main/trading/kite.js`). It covers login/checksum, orders, AMO, GTT (incl. OCO), positions, holdings, quotes and instruments. Calls are made from the main process only, and keys are encrypted with safeStorage. **Ticker** (`tickerConn.js`, `shared/trading/ticker.js`): binary full-mode parser with 5-level depth, plus reconnect with backoff.
- **Fast execution path:** pre-built order bodies, keep-alive, tick→send→ack latency stats and NTP clock offset (`timesync.js`).
- **Risk guard:**
  - order value, qty, orders per day and daily-loss limits
  - market hours, duplicate-order protection and a SEBI rate cap
  - kill switch and audit log
- **Paper broker** that fills against live or demo depth.
- **Rules** with depth AND/OR conditions. **Pre-market planner**: AMO → GTT OCO (server mode) or first-tick send (local mode).
- **Pre-open scanner and post-close ideas** for Nifty Smallcap 250 / Midcap 150. Filters cover liquidity, price band, ASM/GSM and series.
- **Stock Intelligence:**
  - news from NSE, BSE, Google News and optional MC/ET, with dedupe
  - offline sentiment and event risk
  - **Trade Setup generator** with one-click rule, plan or GTT creation; all limits apply and live needs confirmation
- **Option chain:** PCR, max pain and Black-Scholes IV/Greeks. **Tools:** Zerodha charges, position sizing and a backtester. Also a journal and alerts.
- **AI agent tool `propose_trade`:** queued for user approval. `place_order`/`modify_order`/`cancel_order` are blocked for the AI. The AI receives only headlines and public data.
- **Tests:** `tests/unit/v05_trading_core|exec|intel.test.js` (46 tests). **Electron smoke:** `AIB_SMOKE_ONLY=trading npm run smoke`.

- **Kite-inspired trading UI** (`src/renderer/trading/ui.js`, `views.js`, `trading.js`):
  - **Layout:** light theme with a dark toggle, left virtualised watchlist (tabs, search-to-add, LTP flash, hover B/S), main tabs plus a More menu, and a status bar.
  - **Orders:** blue/orange order window with MIS/CNC, Market/Limit/SL/SL-M, SL/target, and live margin (`kite.orderMargins`).
  - **Safety and keys:** PAPER/LIVE badge and kill switch always visible; keyboard shortcuts.
- **Stock detail drawer** (`shared/trading/stock.js`):
  - OHLC, 52W, circuits, volume vs average and delivery %
  - depth analysis and NSE fundamentals (graceful fallback)
  - events, news/sentiment, technical summary and suggested setup
- **Tomorrow tab** (`shared/trading/tomorrow.js`):
  - auto-built after the close
  - bias and confidence, pivots/CPR/S/R and an ATR range
  - expected open from GIFT Nifty (NSE marketStatus)
  - event calendar, and plans sent to the Planner as drafts
- **Tests:** `tests/unit/v05_trading_ui.test.js` (8 tests). The trading smoke now covers 43 steps and saves 16 screenshots (`AIB_TRADING_SHOTS=<dir>`).

- **💬 Ask Jiv: trade ideas and orders in plain words.** Available in the main chat dock and as the new **Ask Jiv** tab in the Trading window.
  - **Ideas** ("what should I buy today?", "ideas for tomorrow", "smallcap ideas", "should I buy INFY?"):
    - BUY/SELL, entry, stop-loss and targets
    - qty from your risk settings, and the capital needed
    - profit at each target and loss at the SL, in ₹ and %, **after charges**
    - R:R, confidence, a short reason and tips
    - always labelled "Idea, not investment advice"
    - The numbers are deterministic, from the setup engine, and work offline. An AI provider (if set) may only re-phrase them. Any rephrasing that adds a number, JSON/markup, guarantees or skip-the-SL advice is discarded.
  - **Orders by chat**, for example:
    - "buy 10 INFY at 1450 sl 1420 target 1500"
    - "INFY 5 share kharido 1450 pe, SL 1420"
    - "buy 5 TCS tomorrow at open sl 2% target 4%" (a % SL or target is worked out from the entry; an SL more than 25% away is refused as a likely typo)
    - "place idea 1" / "execute these"
    - "sell 5 SBIN", "exit all", "cancel order X", "move SL of INFY to 1430"
  - The parser is deterministic English/Hinglish. The AI is only a validated fallback for unclear wording.
  - Each command produces an **order ticket** showing:
    - side, symbol, qty, price, SL, target and product
    - estimated charges and max loss/profit
    - a PAPER/LIVE badge and an expiry countdown
  - "Execute these" produces one combined ticket.
- **Confirmation safety:**
  - Nothing is sent until **you** click Confirm or type "confirm"/"yes" as your next message to that ticket.
  - The main process only accepts a confirmation within 5 s of a real keyboard/mouse input event on that window. Clicks also need the ticket's one-time nonce.
  - AI output, page/news text, tool calls and stale tickets can never confirm.
  - Tickets expire after 2 minutes and are single-use. If the price drifts more than 1%, you get a fresh quote.
  - LIVE also needs the live toggle and a native one-line summary dialog. Demo symbols are refused in live mode.
  - The kill switch, risk limits, rate limits, AMO timing and the audit log all apply.
- Planner: `notBefore` (for "tomorrow at open" plans) and `modifyStop`.
- **Tests:** `tests/unit/v05_trading_chat.test.js` (14 tests) covers:
  - the parser: good, ambiguous and malicious input, including news injection
  - P&L after charges
  - ticket expiry and binding
  - AI-can't-confirm
  - multi-order tickets
  - The trading smoke now has 52 steps and saves 19 screenshots.

### Notes
- Live trading needs a Kite Connect subscription (₹500/month) and a registered static IP. It has not yet been tested against a real Kite account.
- NSE/BSE web endpoints are unofficial and may change.

## 0.4.1 — 2026-10-24
Security fix release for findings F1–F8 from the agent safety review. No new features. The new regression tests are in `tests/unit/security_review.test.js`.

### Security
- **F1, multiple placeholders:** `resolvePlaceholders` now returns every key (`profileKeys`). `profileKey` is the strictest key: a sensitive one if any, not the last one. The guard also checks keys found in the value itself, and each unapproved sensitive key needs approval. When you approve, the agent records approval for all of those keys.
- **F2, reformatted values:** the new `src/shared/profileMatch.js` matches profile values regardless of case, spaces and punctuation, and ISO dates in common page formats (DD/MM/YYYY, MM/DD/YYYY, YYYY.MM.DD, D Mon YYYY, Month D, YYYY, 2-digit years). Typing such a value on a site that is not allow-listed now asks for the site approval.
- **F3, site approval:** approving "send profile details to this site" now holds for that origin for the rest of the task (`site|host`), and the action runs right after approval. Before, you were asked repeatedly and the action was then blocked.
- **F4, data in URLs:** `navigate` and `open_tab` decode the URL (percent-encoding, `+`). If it contains identifying profile data (sensitive keys and names), opening it on a site that is not allow-listed needs your approval. It is blocked outright when the page has AI-directed instructions. `injectedUrls` now also finds scheme-less domains (`collector.example/l`, `www.x.test`) but skips e-mail addresses and file names. New injection signals catch text addressed to the AI ("Assistant: kindly visit …"), "go to www.…", and "visit … and add the passport number/date of birth".
- **F5, redaction:** `guard.redact` uses the same normalization-aware matching, so page-formatted dates and spaced or dashed numbers are hidden from cloud AIs.
- **F6, chat context:** `buildChatMessages` never includes values from password, card, CVV, one-time-code or CAPTCHA fields (shown as `[hidden]`). Unless the provider is local or *Share profile with cloud AIs* is on, identity fields are masked (`[filled]`) and other values are redacted to `{{profile.key}}`.
- **F7, OTP fields:** one-time code, verification code, 2FA or two-factor, security or authenticator code fields, and `autocomplete="one-time-code"`, are blocked like password fields. The agent's `read_page` and page captures no longer show their values.
- **F8, submit buttons:** a `type=submit` button labelled Next, Continue, Proceed or Save and continue is now class `submit`, not `nav`. The agent may click it only after you confirm, and you are asked again for every click (one-shot approval). The chat panel already asks before each click, and final submit, pay or sign buttons are still never clicked.

### Changed
- `tests/unit/safety.test.js`: `type=submit` Next/Continue/Back buttons are now expected to be `submit`, not `nav`. Links and `type=button` buttons with the same text are still `nav`.

## 0.4.0 — 2026-10-24
Jiv Browser is now a full everyday browser with the standard Chrome/Chromium features. The light Chrome-style look and every earlier safety rule are kept.

### Added
- **Search engines** (`src/shared/search.js`): DuckDuckGo (default), Google, Bing, Brave, Yahoo, Ecosia and Startpage, plus custom `%s` engines (https only) with keywords. Suggestions come from bookmarks, history and open tabs; remote suggestions are optional. The agent's `web_search` uses the chosen engine and keeps DuckDuckGo HTML as the fallback.
- **Bookmarks** (`src/shared/bookmarks.js`, `jiv://bookmarks`): star (Ctrl+D), bookmarks bar with folders (Ctrl+Shift+B), manager, Netscape HTML import/export; `javascript:` links are dropped on import.
- **History** (`jiv://history`): search, delete, recently closed, clear by time range.
- **Downloads** (`src/main/downloads.js`, `jiv://downloads`, toolbar bubble): pause, resume, cancel, retry, open, show in folder; dangerous types are saved as `.unconfirmed` until you choose Keep.
- **Incognito** (Ctrl+Shift+N): separate process, in-memory `jiv-incognito` session, no history, Jiv profile hidden from the agent unless enabled for that window, read-only bookmarks, dark look with a badge.
- **Page tools:** find in page, per-site zoom, print, full screen, view source, F12, reload/hard reload, save page, reader mode (`@mozilla/readability`).
- **Tabs:** pin, mute, duplicate, reopen closed, drag to reorder, named/coloured groups, tab search, session restore, startup pages, home button.
- **Browser basics:** context menus, spell check, Chromium PDF viewer, per-site permissions, pop-up blocker with an infobar, clear browsing data, cookie settings (Chrome's default: block third-party cookies in Incognito).
- **Security:** HTTPS-first for typed and linked hosts (localhost and private IPs excluded), look-alike domain warning page, encrypted password manager (`passwords.bin`, safeStorage) with origin-bound filling, opt-in address autofill.
- **Import** bookmarks and history from Chrome, Edge and Firefox (`src/main/browserImport.js`, read from a copy via `sql.js`); passwords are never imported.
- **Default browser:** Settings button plus installer registration (`StartMenuInternet`, `RegisteredApplications`, `JivBrowserURL`/`JivBrowserHTML`) so Jiv appears in Windows Default apps; uninstall removes it.
- **Chrome keyboard shortcuts**, `jiv://settings` laid out like `chrome://settings`, and a user agent with the real Chromium version.
- **Optional, off by default:** unpacked extensions, ad & tracker blocker (`@ghostery/adblocker` engine with bundled EasyList + EasyPrivacy, `assets/adblock/`), dark theme.

### Safety
- The agent may never read or type passwords: page scans blank password values, the safety validator rejects password fields, there is no IPC route from the UI or the agent to password values, and the agent refuses `jiv://` pages.
- Each `jiv://` page runs with a strict CSP and may call only its own allow-listed channels (for example, `jiv://history` cannot call `passwords:reveal`).
- Agent profile data is off in Incognito by default; address autofill, the ad blocker and extensions are off by default.

### Fixed during this release
- Smoke update-feed test no longer hard-codes 0.3.2; the fake "next" version is derived from package.json (patch + 1).
- `jiv://` pages showed only their side menu: the shared helper script declared top-level names that each page declared again, which stopped the page script. The helper is now wrapped, and the smoke test fails on any `jiv://` script error.
- The downloads bubble could open cropped to its title when it auto-opened while hidden; it now re-measures on a timer as well as on the next frame.
- Dark/Incognito chat dock text was low-contrast.

### Tests
- Unit: 112 (20 new for search, bookmarks, history, incognito data, passwords, site permissions, import, settings and network helpers).
- Smoke: a normal pass (164 steps; 35 new for v0.4) and a separate Incognito process pass (6 steps) on the same profile.
- New screenshots: `ui-settings.png`, `ui-bookmarks-bar.png`, `ui-history.png`, `ui-downloads.png`, `ui-downloads-bubble.png`, `ui-incognito.png`.

## 0.3.1 — 2026-10-24
### Fixed
- **Mascot missing from screenshots, and blank page area.**
  - **Root cause:** `win.webContents.capturePage()` captures only the UI's own web contents. Each tab and the Jiv mascot are separate `WebContentsView`s, and each one is its own compositor surface, so the capture never included them. On screen the mascot was already stacked above the tab.
  - **Measurements:**

    | Capture | Page area | Mascot-blue pixels |
    |---|---|---|
    | Old (UI-only) | 1 colour, 100% white | 0 |
    | New composite | 34 colours | 442 |
    | Real X-server screen grab | — | 442 |

  - **Fix:** `src/main/screenshot.js` composites the UI, the active tab and the mascot.
  - **Smoke test now checks** with pixel checks that the mascot is visible above a real page, is on every tab, can be dragged and shows all its states, and that page content renders.

### Added
- **Offline OCR for scanned PDFs.**
  - Pages with no text layer are rendered with pdf.js in a hidden, sandboxed, network-blocked window, then read with tesseract.js 7 (English, and Hindi as an option). Language data is bundled, so nothing is downloaded.
  - A progress bar shows in the chat.
  - It's used for chat attachments, document analysis and profile self-collection (bank statements, previous visas).
- **Custom dropdowns:**
  - select2 is set through its underlying `<select>` plus a `change` event, falling back to its UI;
  - react-select is driven by typing, then clicking the option;
  - ARIA comboboxes and listboxes, including select-only ones;
  - Angular Material `mat-select`, including options in the CDK overlay;
  - every value is checked against the displayed text afterwards.
- **Date pickers:**
  - read-only calendar inputs: jQuery UI month/year selects and day cells, `data-date` cells, ARIA grid cells with next/previous navigation;
  - split day/month/year selects (numbers or month names) and split inputs (GOV.UK style);
  - typed dates use the format from the field's hint or placeholder (including examples such as "For example, 10 Dec 2026", and French and German letters);
  - otherwise the format is the known format of the portal: IN/VFS/France-Visas, IRCC, GOV.UK, CEAC, US scheduling, ImmiAccount.
- **Guided file uploads.**
  - The upload field is highlighted, and Jiv reads the accepted types, size limit and document type, then suggests a matching file you attached.
  - The user picks the file. Type and size problems are shown, and executables are blocked.
  - The user approves each upload. Only then is the file set with `DOM.setFileInputFiles` through Electron's `webContents.debugger`, after which the debugger is detached.
  - Jiv checks that the page received the file. Every attempt is audited, and nothing is submitted.
- **Test fixtures:**
  - `tests/fixtures/widgets.html` with real select2 4.0.13, react-select 5.10.2 (bundled with esbuild) and the jQuery UI 1.14.1 datepicker;
  - emulated `mat-select`, ARIA combobox and ARIA date dialog;
  - split dates, a hinted typed date and two upload fields;
  - a scanned bank statement, a scanned previous visa and a Hindi/English scanned PDF.
  - These are dev-only; none of them ship in the app.

### Branding
- **New app icon from the Jiv logo.**
  - Made from the supplied logo (teal rounded square, "J"-shaped browser window, three dots, atom/globe): cropped (the watermark is removed), with a transparent background.
  - `build/icon.ico` has 16, 24, 32, 48, 64, 128 and 256 px; PNGs are in `build/icons/` (`npm run icons` regenerates them).
  - It's stamped into the exe by `scripts/after-pack.js` (resedit, the JavaScript equivalent of rcedit). It's also used for the installer and uninstaller (NSIS `MUI_ICON`/`MUI_UNICON`), the shortcuts and the Apps & features entry (they point at the exe), the window and taskbar icon, and the UI favicon and new-tab tab icon.
  - There is no tray icon, because the app has no tray.
- **Animated 3D logo.**
  - It's built from layered SVG and CSS 3D (`src/renderer/logo/`): a gentle float and tilt, two orbits rotating, the three dots blinking and a glossy sweep.
  - Only `transform` and `opacity` are animated, so the compositor does the work. Measured under xvfb: 60 fps, about 0.6% UI-renderer CPU.
  - It stays still when the system asks for reduced motion.
  - It's used on the new startup splash, the new-tab page, the top-left toolbar button and the new About dialog (Help → About Jiv Browser, or click the logo).
- **The mascot is restyled in the logo's teal** and has an atom on its chest.
- **Optional "Animated taskbar icon" setting** (Settings → Appearance, off by default).
  - It cycles 8 prerendered frames with `setIcon` at 4 fps and stops when reduced motion is on.
  - Windows exe and shortcut icons can't be animated, so those stay static. Pinned taskbar buttons may keep showing the shortcut's icon.
- **New tab shows the new-tab page.** The about:blank tab view used to cover it with a white page; it's now hidden for empty tabs.
- `dist/smoke/` has a short MP4 and GIF of the animated logo (`npm run logo:render`).

### Tests
- New unit tests: `tests/unit/v031_ocr.test.js`, `tests/unit/v031_widgets.test.js` and `tests/unit/v031_brand.test.js` (icon sizes, frames, reduced motion, default off).
- New smoke checks cover OCR, the mascot pixel checks, the widgets, uploads, and branding (icon, splash, animated logo, fps/CPU, reduced motion, About, taskbar setting).

## 0.3.0
- US & Canada wizards.
- India slot finder: off by default and never books.
- Page capture and analysis.
- Jiv Agent with a guard layer and audit log.
- The Jiv mascot.
- PIN lock.

## 0.2.0
- Renamed to Jiv Browser, with a Chrome-style UI.
- Verified self-update.
- File analysis, import and profile self-collection.

## 0.1.0
- First version, released as Visa AI Browser.
