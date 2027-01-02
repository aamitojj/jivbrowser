## 0.15.0 — 2 Jan 2027

### External browser control
- Opt-in, authenticated local MCP and CLI browser control without an inference API key. Share an existing JIV tab or open a controlled one; revoke access or let the session expire.
- Pick CVs, cover letters and supporting documents into a session-only tray. Identify file inputs, including hidden file inputs, check format/size hints and changes, and select approved documents using native Electron upload support.
- Report the selected filenames and inspect portal messages without mistaking browser selection for confirmed server acceptance. Review required fields and recover from changed pages or uncertain uploads.
- Keep per-upload approval, site scope, authentication and final form submission under user control. Hosted ChatGPT requires a separately configured authorized MCP connection.

### AI usage
- Record provider-reported and estimated token usage separately by provider, model and feature; distinguish unknown usage and external tool calls.
- Add local unit tests and a Windows Electron upload smoke test using a synthetic document and local test portal.

## 0.14.0 — 11 Dec 2026

### Privacy Shield
- **Settings → Privacy Shield:** Off / Standard / Strict for normal windows, and a separate level for Incognito and Tor windows (Strict by default). Standard blocks ads and trackers (bundled EasyList + EasyPrivacy, works offline), hides empty ad slots and skips click-tracking redirects (Google, Facebook, Instagram, YouTube, Reddit, Steam, Outlook Safe Links, Slack, Tumblr). Strict adds fingerprinting protection, third-party cookie blocking, tracking-parameter removal, referrer trimming and generic ad hiding.
- Switches for **fingerprinting protection**, **ad-slot hiding**, **third-party cookie blocking** and **tracker / redirect stripping**.
- **Fingerprinting protection** now actually reaches pages: each frame asks the main process for its settings before page scripts run and gets tiny per-site, per-session noise for canvas, WebGL and audio readouts, with native-looking functions. **Ad-slot hiding** now applies the cosmetic rules for the page's own host (generic rules on Strict). Neither runs on Zerodha / Kite, Google sign-in or human-verification checks.
- **Site exceptions:** add, remove or clear sites where the shield is off, in Settings or from the 🛡 button in the address bar. The button shows what was blocked on the page (ads/trackers, skipped redirects, fingerprinting attempts, cookies) and turns the shield off or on for the site.
- **Filter lists:** status, **Update now** and **Use bundled lists**, plus opt-in automatic updates (checked every few hours, downloaded when the lists are more than 4 days old). Updates run in the background after start-up and never in Incognito or Tor windows. A failed or suspicious download keeps the current lists.
- The old "Block ads and trackers" switch maps to Standard.

### Jiv download engine
- Multi-connection (2/4/6/8) segmented downloads that resume across restarts (ETag / Last-Modified re-checked; a changed file restarts), auto-retry with back-off, mirror rotation and a global speed limit, all in **Settings → Downloads**. Downloads run through the tab's own session, so its cookies and proxy apply. Tor windows keep Chromium's single-connection downloader. SHA-256 checks, the daily window and category folders work as before.
- Fixed: a download from a server without Range support (for example a small file with no size) was fetched again and again and grew without end. It now finishes after one pass.

### Sleeping tabs
- **Settings → Sleeping tabs:** on/off, sleep after 5 min – 4 h (30 min default), sleep sooner when memory is low, a "never sleep" site list (subdomains included), live status and **Wake all tabs**. Sleeping tabs are dimmed with 💤 in the tab strip. The tab right-click menu has **Put tab to sleep now** and **Never put this tab to sleep**.
- Never slept: Zerodha / Kite and Jiv Trade, Jiv pages, the active tab, pinned tabs, tabs playing media, tabs with unsaved input, loading tabs and tabs with DevTools open.

### Mouse and rocker gestures
- **Settings → Gestures:** mouse gestures on/off, gesture trail on/off, distance, an editable action for each shape, adding your own 1–3-stroke shapes, and restoring the defaults. Rocker gestures can be turned on, with an action for each direction. New actions: new tab, reopen closed tab, next/previous tab, duplicate, stop, full screen, zoom in/out and downloads. Gestures still never run while you type or select text, in Incognito windows, or on protected pages, and Jiv Trade hotkeys are separate.

### Merged from main (PRs #16, #17, #19)
- **#16** Zerodha setup follow-ups stay in Jiv chat, with a button that opens the Kite Connect form.
- **#17** Agent panel layout fix and guided local model setup (Ollama / LM Studio).
- **#19** Packaged Windows builds use the official update feed (`aamitojj/jivbrowser-downloads`), and the release workflow publishes signed update files.

### Fixes
- Page scan/export and chat page context read the tab safely while a tab sleeps.
- Blocked-count statistics always have every counter (fingerprinting and redirect counts no longer show as NaN).

## 0.13.3 — 5 Dec 2026

### Jiv Trade
- Add Stock Study CSV import, local daily charts, research and next-session stock selection.
- Prepare news-reviewed pre-market plans and recheck queued entries before the open.
- Add Fast Entry with immediate-or-cancel limit orders, fill-sized protection and an Armed Trades status panel.
- Bring Ask Jiv to a floating panel for general AI questions, trade planning and navigation.

### AI settings
- Track reported and estimated token usage, set per-provider daily budgets and manage adaptive routing.
- Show active AI requests in Browser and Trade.

## 0.13.2 — 5 Dec 2026

### Jiv Trade
- Calculate position size, risk, fees, break-even, stops and targets locally. Pre-open rules, closing rankings and scalp reviews run without waiting for AI.
- Open saved charts, indicators and backtests offline. Jiv displays the saved-data timestamp.
- Refresh watchlist quotes and visible account data when Trade opens or reconnects. Live trading requires a valid Kite session.
- Use timestamped market briefs and review fills, slippage and estimated charges in the execution review.

### Browser
- Scan a page and export its text and tables to Word, PDF or Excel, or send the page data to Jiv AI.
- Simplify desktop AI settings and improve setup and in-app help.

## 0.13.1 — 4 Dec 2026

### Quick Scalp order handling
- On a partial entry, request cancellation of the remainder and size the target and stop-loss to the confirmed fill. Alert if cancellation remains unconfirmed.
- After a stop-loss rejection, wait for the target order's final status and exit only the remaining shares. An already filled target prevents a duplicate exit.
- Pre-placed targets are available in PAPER mode only.

## 0.13.0 — 3 Dec 2026

### Connect AI: fixes after hands-on QA
- **Incognito** windows (Settings, Connect AI and the rest) now use the red HUD look like normal windows. **Tor** keeps its violet accent.
- **Private and Tor windows** show only AIs that run on this PC in the chat panel (**Local AI only** when there are none). Cloud AIs are no longer listed there, because those windows never hold keys.
- **Add keys:** the drop-down for a key Jiv can't identify now registers a mouse pick as well as the keyboard, and **Add keys** reads the drop-downs when you press it.
- **Test** in Normal mode still refuses (AI stays off), but now offers **Switch to AI mode and test**. It uses the normal AI-mode switch and its confirmation, and tests only if you accept.

### AI keys and providers (Settings → Connect AI)
- **More providers, each labelled Free or Paid.** Paid: OpenAI, Anthropic Claude, Google Gemini (paid key), xAI Grok, Mistral, DeepSeek. Free / free-tier: Gemini (AI Studio key), Groq, OpenRouter (`:free` models and `openrouter/free`), Cerebras, plus local Ollama / LM Studio and any custom OpenAI-compatible URL. Hugging Face Inference is included. Base URLs, auth headers and model-list endpoints were checked against each provider's official docs on 2 Dec 2026. DeepSeek's base URL is now `https://api.deepseek.com` (as in its docs).
  - Honest labels from those docs: **Mistral has ended its free API plan** (free-plan keys answer HTTP 402 until pay-as-you-go is on), **Cerebras** is $5 trial credit for 30 days, and **Hugging Face** free accounts must buy credits. They stay selectable. The label on each key can be changed.
- **Many keys, even several for one provider.** Every key is its own entry with its own Free/Paid label, cooldown and reset time. **Add several keys at once:** paste one per line; the provider is detected from the key (`sk-ant-`, `gsk_`, `AIza`/`AQ.`, `xai-`, `csk-`, `hf_`, `sk-or-`, `sk-proj-`…), or write `groq: key` / `GROQ_API_KEY=key`. Lines it can't place get a provider drop-down. Duplicates are skipped.
- **Keys are shown masked** (`gsk••••1234`) with **Show** (15 s, then hides) and **Delete**. A new key with no model picks one after **Test**.
- **Automatic switch that continues the answer.** Chat answers and Jiv Trade AI notes are now streamed inside the main process. If a key or provider hits a limit, a 429, credits, a key problem or a dropped connection part-way, Jiv switches to the next key/provider in the fallback order and replays the neutral task state: system prompt, messages, the part already written as the AI's own turn, and a “continue exactly from where it stopped” instruction. Context is trimmed to the next model's window and older turns are summarised if needed. A notice says “Switched from X to Y: limit reached – continuing where it stopped.” Exhausted keys are skipped until their reset time (Retry-After, Gemini daily reset at Pacific midnight, …). If every key is exhausted, the error is plain and keeps the partial answer.
- **AI for each feature:** Browser AI and Jiv Trade AI each get a default AI and model, a fallback order (backup list / Free first then Paid / Paid first then Free) and an on/off for switching. Optional per-key request cap per minute (Free 20, Paid 120 by default; local unlimited) moves a burst on to the next key. Requests time out after 60 s by default (30 s idle while streaming).
- **Security:** keys stay encrypted (OS key store, `safeStorage`) in the main process; only the Jiv window UI can ask for Show; no key reaches web pages, the page/popup/trading preloads or logs; **Private (Incognito) and Tor windows can't read or add keys** (cloud AIs show “no key”, local AIs still work). All AI calls still sit behind the Normal / AI mode gate. Trade AI rules are unchanged: it never invents prices or raises risk; PAPER stays the default and the LIVE gates are untouched.

### Merged from main (PRs #8 and #9) and follow-up fixes
- Merged `origin/main` (`a54b34f`): customizable new-tab shortcuts, numbered batch downloads, SHA-256 verification, opt-in category folders and a daily download window, opt-in tracking-parameter removal and cross-site referrer trimming, offline unit answers in Jiv Search, and fail-closed Tor proxy setup. Privacy features stay off until you turn them on; normal windows still never use Tor.
- **HUD theme** now styles those new controls: new-tab shortcut tiles and the editor modal, the checksum card, filter chips, the scheduled-download “waiting” pill, and Settings time fields, using HUD colours, fonts and square clipped corners (no leftover light-theme rounding or amber-on-white text).
- **SHA-256** only hashes a regular file (no symlinks) that realpath shows is inside your download folder or a category subfolder; a missing checksum is treated like a blank one (just calculate).
- **Batch downloads** are queued and started only up to the simultaneous-download limit; the rest wait, so a 50-link pattern no longer fires 50 `downloadURL` calls at once.

### Order-safety review fixes (Quick scalp / backups)
- **LIVE Quick scalp is beta, off by default:** LIVE scalps are refused unless “Enable LIVE Quick scalp (beta)” is ticked (real click). PAPER is unchanged.
- **WebSocket fill before the REST reply** is no longer dropped: postbacks carry the order tag, and unmatched updates are parked and replayed once the order id is known.
- **REST-level rejects** (HTTP 400 “Insufficient funds”, …) are classified and fail over to the next backup, the same as a postback reject.
- **Ambiguous timeouts:** the slot stays entering and the order book is checked by tag (0.4 / 1.5 / 4 s). Nothing is re-sent; the 09:15 queue does not retry an ambiguous scalp entry.
- **Stop / Kill during entry:** new `stopping` state. The late order id is cancelled, and a racing fill still gets its target + SL-M. The kill switch now lets exit orders through (it blocks new risk, never the way out).
- **09:15 retry works for scalps:** a retryable miss (market not open, rate, not sent) puts the slot back to queued for the queue's retry.
- **Daily-loss poll** also runs while LIVE scalps are open. The **Discipline Lock** stops scalps too.
- **Stop-loss rejected** (at REST or by RMS afterwards) → the target is cancelled and a market-protected exit is sent at once.
- **Round-scoped order tracking:** late updates from an earlier round are ignored, with a critical note.
- **Risk caps:** each backup risks at most the primary's stop, including the SL cushion. All trades together stay within one stop, or within your stop-at-loss when set. With no live price, a backup never gets more shares than the primary. The LIVE confirmation now says this.
- **Entry type:** market-protected by default. A LIMIT entry waits for the first live tick after the open, max 1.5 s, then goes market-protected.
- One active slot per symbol. One pre-open AI call per phase and armed set. Pre-open gaps are ignored before 09:08, and stale or zero quotes are not counted as gaps. Backups below break-even are always skipped.
- **Lows:**
  - removed the dead margin `scale`; anchored the 429 rate pattern;
  - saved scalp prefs are validated and bounded;
  - `JIV_CAPTURE_*` is stripped in packaged builds;
  - Kite client timeout is configurable;
  - delivery % is used in the closing ranking after ~18:00 IST;
  - Share Tech Mono subset renamed “Jiv HUD Mono” (OFL Reserved Font Name “Share”);
  - charges re-checked against zerodha.com/charges (2 Dec 2026, no change);
  - bench samples a real failover.
- **Mock Kite scenarios** for QA: `wsBeforeRest`, `rest400Margin`, `hangAfterLand`, `slReject`.

### Desktop QA round 1
- **Quick scalp form no longer eats or doubles typed symbols.** The panel is built once and kept across ticks, tab switches and theme changes; only the live price, status, clock and Arm/Start-now buttons are updated. Start/Arm refuse an empty symbol (toast + focus the field) as well as in the host.
- **Hotkeys (B/S/X, …)** are ignored whenever focus is in an input, textarea, select, contenteditable or combobox, everywhere in Trade.
- **Arm / Start now follow the live market phase.** After a (simulated) open, Start now enables and the caption updates without a tab switch, from the 1 s clock and a 250 ms virtual clock.
- **QA simulated clock** shows both times: virtual 09:xx (pre-open phase) and the real IST open (e.g. “virtual 09:09:12 (price discovery) · real open 13:02:47 IST in 1:35”).
- **Orders TIME** is filled for paper and mock orders (Kite-shaped `order_timestamp`, plus `placed_at` / ISO / epoch).
- **Review today** shows a loading line, then the rule summary or a clear “nothing to review yet” / “connect an AI” message (and a toast).
- **Backup sizing:** a backup that can’t be sized meaningfully — can’t beat charges at any qty, is under a configurable minimum, or is far below the break-even qty for the ₹ target after charges — is skipped with a logged reason, never fired as a 1-share trade. A different symbol is no longer shrunk by the failed name’s margin ratio. (More ▸ min qty, default 0 = use the break-even rule.)
- **Stop-loss cushion / grace (More, default 0 / 0):** optional extra ticks beyond the ₹ stop, and an optional delay after the fill before the SL-M is sent, so a tight spread right after the fill is less likely to trip it. Both increase risk for that moment and are described in the form.
- **Mock opening stream** (default) is a slow drift plus occasional bursts, not a ±₹0.60 / 16 s sine that walked through a ₹0.50 stop every cycle. Tests that pass `amp` + `periodMs` still get the sine.
- **Look:** larger Connect/login dialog type; chat and quantity placeholders no longer clipped; backup placeholders meet contrast; the native white `<datalist>` is replaced by a keyboard-accessible, HUD-themed autocomplete.

### Quick scalp (Trade ▸ ⚡ Quick scalp)
- Book a small profit per share right after the open, Kite-style minimal: symbol, ₹ profit / ₹ stop-loss per share (default ₹0.50 / ₹0.50), quantity or capital, Buy / Sell / Auto direction, **Arm for 09:15** or **Start now**, one status line.
- On fill Jiv places the target LIMIT and the SL-M at once as a one-cancels-other pair (mock: fill → exit orders sent in well under 50 ms).
- Zerodha charges, break-even and "net after charges" shown before you start (SAIL 1000 @ ₹164, +₹0.50 → ₹500.00 gross − ₹105.49 charges = ₹394.51 net; stop costs ₹605.45).
- Optional auto-repeat (OFF by default) with a hard cap on rounds; every round obeys the usual limits.

### Backup trades (failover)
- Up to 8 backup symbols (or auto-ranked from the closing / pre-open analysis). If the entry is rejected (margin / freeze / circuit), not filled within N s, the price runs away by N ticks, an early stop-loss hits, or the pre-open gap breaks the plan, leftovers are cancelled and the next backup fires at once – **inside the same ₹ risk budget, never more**, one position at a time, max attempts (≤ 5), every switch logged with its reason.

### Speed at the open
- The 09:15 queue pre-warms the connection and spins the last milliseconds; `scripts/bench-open.js` measures fire jitter, place latency, fill → exit and failover switch time against the mock.

### Closing analysis + pre-open board
- After 15:00 / the close: OHLC, VWAP, close location, last-30-min volume and trend, gap risk → ranks tomorrow's primaries and backups ("Use as symbols + backups").
- 09:00–09:15: pre-open board (IEP gap vs yesterday, buy/sell imbalance); between 09:08 and 09:14 Jiv auto-adjusts Auto direction and re-ranks backups (Apply, or leave it to auto-adjust).

### AI in trades: Off / Suggest / Assist
- Suggest shows the AI's pick and reason; Assist may choose direction and backup order. AI never invents prices or raises risk – every suggestion is validated against live quotes and your limits, with its reason shown. PAPER stays the default; LIVE asks for confirmation that names AI Assist.

### New look: red HUD
- New default theme "HUD (red)": aggressive red-on-black, angular clipped panels, techy fonts (Orbitron, Rajdhani, Share Tech Mono – bundled locally under the SIL OFL, no CDN), across tabs, address bar, new tab, side panel, settings, Trade, Jiv Search, ITR and all jiv:// pages. Profit is cyan-green with ▲, loss red with ▼; text contrast ≥ 4.5:1; honours "reduce motion"; no heavy blur.
- Tor windows keep a violet accent so they can't be confused with normal windows; Incognito stays dark. Light / dark themes remain in Settings ▸ Appearance (existing profiles move to HUD once; a later choice sticks).
- New original icon (angular visor "J" with a red eye): app icon, multi-size ICO, taskbar animation frames, installer sidebar/header art, animated logo, and an SVG line-icon set for the toolbar.

### QA (mock Kite + unpackaged only)
- `JIV_QA_OPEN_AT=<epoch ms>` / `JIV_QA_OPEN_IN=<s>`: simulated market open on a virtual clock (pre-open board, 09:15 queue and Quick scalp follow it). Mock Kite: `--open-at`, `--open-stream-all`, pre-open IEP quotes, `--qa-faults` (margin rejects, slow fills, run-aways). `JIV_CAPTURE_DIR` writes read-only UI screenshots.

### Safety
- Unchanged: PAPER by default, LIVE needs explicit confirmation, kill switch, per-order / per-day limits, automation is labelled. Nothing is ever placed beyond the risk you set.

### Desktop QA round 2 fixes
- **Hotkeys no longer fire while you type (HIGH):** typing `TCS` used to open “Sell INFY” and `BHARTIARTL` “Buy INFY × 0”. A hotkey now needs *no* editable element focused, a non-editable keydown target, no IME composition and no typing in the last 1.5 s (`trading/guard.js`). Pointer presses reset the burst window.
- **Re-renders never replace or refocus a focused input:** the Quick scalp tab skips its skeleton rebuild while it is open, and any other render restores the focused field, caret and selection. The suggestion list no longer re-opens or steals focus after a pick (so `SAIL` then Qty `100` no longer becomes `SAIL100`). The exact trigger of QA's mid-typing focus loss was not reproduced; these fixes close every path found by code review and fake-DOM tests.
- **Backups follow your list:** `SAIL, SBIN, BHARTIARTL, HDFCBANK` stays in that order and is never re-ranked by the pre-open board or the AI. Backups where ₹0.50 cannot beat charges at the sized quantity (e.g. INFY at ~₹1,525) are never auto-added; auto-ranked lists drop them and the card says why. Typed non-viable names stay, flagged with a warning.
- **Theme (HUD):** the ⋮ menu is now a themed popover (dark panel, red highlight, violet in Tor windows) instead of the OS-drawn white menu. Settings / Privacy checkboxes and radios are custom red HUD boxes (`accent-color` + `appearance: none`). OFF toggles are dark, ON are red (Settings and the ticket Buy/Sell switch). Buy is green in the HUD (ticket header, Buy button, side buttons); “Start now” is an outlined red action. No stock blue is left in the HUD layers; the light/dark themes are unchanged.
- **Settings from ⋮ opens on the first click:** the menu entries now run from the main process after the popover is hidden, once. (The OS menu's second-click behaviour was not reproduced without a display; the native menu is no longer used for ⋮.) Clicking ⋮ again while it is open closes it instead of re-opening.
- **Stale status fixed:** scalp cards show *Sent* / *Stopped out* / *Exited* / *Booked* from the real slot state instead of a lingering “Sending…” or reset “Queued … Booked” chips. The Open queue shows each entry's final outcome (filled, rejected, cancelled, in trade, booked, stopped out) rather than “sent”, and refreshes when the scalp or the order changes.

## 0.12.0 — unreleased (local build for QA)

### Final desktop QA fixes
- **Orders ▸ Open queue lists queued plans.** Plans waiting for 09:15 (Jiv's own queue, e.g. the MIS plan) and plans whose entry is an AMO at Zerodha (e.g. the CNC plan) are shown with fire time, countdown, SL/target and a Cancel button. The badge counts them, and the panel no longer says "Nothing queued" while one is waiting.
- **Net R:R is never below your Min R:R.** The target is widened in whole ticks (and the quantity re-sized) until profit after charges ≥ Min R:R × loss after charges. A row that still cannot get there is tagged "below your min R:R" and left out of the day plan. The order-window calculator does the same. The net R:R shown is rounded down, so it never looks better than it is.
- **Stop-limit entries in plain words:** "Stop-limit: buys only if the price rises to ₹X (limit ₹Y)" in Orders, Open queue and the plan-row entry tooltip. SL AMOs are kept because Zerodha accepts SL/SL-M equity AMOs and sends them at 09:15, skipping the 09:00 pre-open.
- **Unreachable profit target:** one friendly line, e.g. "No candidate reaches ₹1,000.00 within your ₹500.00 risk per trade – the best single trade makes about ₹612.40 after charges (SBIN); Jiv won't raise your risk to get more."

### Desktop QA round 2 fixes
- **No more ~60 s freeze after login.** The cause was the renderer: one slow view (Plan tomorrow waiting for the next-day analysis) held the render queue, so every tab stayed on its skeleton. Now a slow view never blocks another tab, Plan tomorrow never waits for the analysis, and the analysis runs in the background after login (3 symbols at a time, candles fetched once per symbol, news capped at 4 s, yields between symbols). Progress shows only in the Plan tomorrow card. QA builds log the time-to-interactive after login and the build's longest main-thread stall.
- **Stop-loss shown = stop-loss moved.** The row, −/+ and "SL → cost" now use the same order (the newest open one); a just-modified price is shown at once; several SL / target orders for one position are flagged ("2 SLs!", with each price in the tooltip) and the toast says how many were not moved.
- **Sent / queued plan rows are remembered** (across tab switches and restarts); sending the same plan again is blocked until you click "Place again". A cancelled plan can be placed again normally.
- Plan tomorrow form edits survive tab switches.
- One price format everywhere (₹1,599.10): toasts, confirmations, plan notes, planner log, SL/target fields.
- Orders: new Price column (limit / trigger); Avg. price shows "–" until something is filled.
- R:R shows the real after-charges value ("1:1.9 net"; the price R:R is in the tooltip).
- "⏰ Queue for 09:15" is always offered on plan rows and for the whole day plan (outside market hours it is the only option). A profit-plan entry now waits for its price: BUY above the LTP goes as a stop-limit (trigger = entry), BUY at/below the LTP as a LIMIT that stays open (mirrored for SELL).
- QA: `JIV_QA_MARKET_CLOSED=1` (or `JIV_QA_MARKET_OPEN=0`) treats the market as closed with the AMO window open and the next session on the next trading day (mock + unpackaged only, like the other QA switches).
- Polish: tab labels reserve their bold width and the badge slot is fixed, so the tab row never shifts; dark-theme primary / buy / sell buttons have ≥ 4.5:1 contrast; SL/target fields show 2 decimals.

### Desktop QA round 1 fixes
- **Plan tomorrow returned 0 rows ("Kite HTTP 200")** – the mock Kite answered `/instruments/historical/…` with the instruments CSV. It now returns the real Kite shape (`{status:'success', data:{candles:[[ts,o,h,l,c,v]…]}}`, ISO `+0530` stamps, weekdays, ending at the LTP). Jiv parses candles robustly (Kite arrays, bare arrays, objects, epoch s/ms; bad rows dropped; sorted) and a 200 that is not JSON now reads "Kite sent an unexpected reply… (not JSON)", never "HTTP 200". Ready trade plans / Bias split had the same cause.
- **Literal "null" in Plan results and the Positions Target column** – every DOM insert in the Trade UI now drops null/undefined/false.
- **Positions: "+ Add SL" / "+ Add target"** when a leg is missing (SL-M 1.2× ATR away, or 1%; LIMIT target at your reward:risk), then −/+ ticks. When both legs exist Jiv links them – one fills, the other is cancelled.
- Max risk per trade above max risk per day: a live warning in the form and a plan note; each trade is capped at the daily figure.
- Profit calculator: "target ≈ ₹X after charges (₹Y gross)"; a capped size is one line with a "why?" expander. The order window remembers your last product (Plan / Edit still passes MIS or CNC).
- Orders: a plan's stop-loss and target show as child rows under the entry ("waits for entry fill"; queued plans "waits for 09:15").
- Plan tomorrow tab badge counts ready plans and keeps its width at 0 (no tab-row shift); titles unified to "Plan tomorrow".
- Price inputs show 2 decimals on the instrument tick and snap on blur; tick flash is a subtle tint; no focus ring around the empty watchlist area.
- Watchlist redraws as soon as its symbols change (it used to wait for an unrelated redraw – 1–2 min after connect); the dashboard shows a loading state instead of "0 open positions" while positions load.
- The Trade window opens maximized the first time and then remembers its size, position and maximized state (falls back to maximized if that screen is gone).
- Dark theme: muted, accent, up/down and warning text now reach WCAG AA (≥ 4.5:1) on panels.

### Jiv Trade: Plan tomorrow for a profit target
- **New "🎯 Plan tomorrow for a profit target" card** (Plan tomorrow tab). You enter:
  - the profit you want;
  - capital;
  - max risk per trade and per day;
  - minimum reward:risk (default 1:2);
  - MIS or CNC;
  - optional stocks. The default is your watchlist, holdings and positions, plus Smallcap 250 / Midcap 150 post-close ideas.
- **What the plan works out for each stock.** It uses daily OHLC, ATR, recent swing support/resistance, gap, volume and news sentiment:
  - direction;
  - entry;
  - stop-loss (at the swing level when it is 0.5–2 ATR away, otherwise 1.2× ATR);
  - target (≥ the minimum R:R after rounding to the tick);
  - the **quantity needed to make your profit after charges**.
- **Limits on quantity:**
  - Quantity is capped by capital/margin, your max risk, and Jiv's own order limits (max order value, max qty, daily loss).
  - When the profit cannot be reached within your risk, the plan says so and sizes **down**. It never raises the risk.
- **What each row shows:** profit at target, loss at stop, R:R, margin, confidence and plain-language reasons. The day plan keeps trades while the summed loss at the stops stays within your max risk per day.
- **AI and fallback:**
  - With AI-assisted mode and a connected AI, the AI only re-orders and explains the candidates. Numbers are never taken from the AI, and notes with invented numbers are dropped.
  - In Normal mode or without a key, the same numbers are shown with a rule-based ranking.
- **One-click Place / ⏰ Queue for 09:15** for a row, or for the whole day plan:
  - MIS: entry, then SL-M + LIMIT target, linked by Jiv. When one fills, Jiv cancels the other.
  - CNC: entry, then a GTT OCO at Zerodha.
  - It goes through the Planner, so PAPER default, the LIVE confirmation, limits, kill switch, Discipline Lock and order pacing all apply.
- **Positions:** a Stop / Target column with −/+ one-tick buttons and **SL → cost** (only when the price is beyond your average).
- **Order window: 🎯 Profit calculator.** Type the profit you want and qty, stop-loss (yours, else ATR) and target fill in at once.
- GTT OCO limit prices are now rounded to the instrument tick.

### Interface: smoother and cleaner
- Cleaner header. The everyday tabs are on top (Dashboard, Orders, Positions, Holdings, Chart, Plan tomorrow, Planner, Daily Goal, Ask Jiv, Scanner). Depth, Rules, Journal and Tools moved under More.
- One set of design tokens: spacing, radius, type sizes and calmer surfaces. Tables are compact with uppercase headers, sticky table headers, tabular numbers and a stable scrollbar gutter, so there is no reflow on ticks.
- 150–200 ms transitions for colour, border and shadow, a short fade on tab change, and pop-in for dialogs, drawer and toasts. All of these respect reduced-motion.
- A skeleton loader replaces the blank flash while a view loads (shown only after 120 ms).
- Keyboard focus rings use `:focus-visible`. Status chips are fixed for the dark theme.
- **Tests:** `tests/unit/v012_profit_plan.test.js` (14 tests). They cover:
  - tick/lot rounding, risk/capital/limit caps and R:R;
  - OCO cancel logic and GTT payloads;
  - the AI re-ranking safety;
  - the PAPER Place / Queue / adjust path.

## 0.11.0 — 2026-11-19

### Jiv Trade: faster order placement and exits
**Measured on a local mock Kite** with 20–60 ms round trips (`scripts/mock-kite.js` + `scripts/trade-bench.js`; full table in `docs/trade-latency-v0.11.0.md`). Medians in ms; human time such as confirm dialogs is excluded.

| Action | v0.10.0 | v0.11.0 |
|---|---|---|
| Place MARKET → ack | 36 | 38 (the same: the network round trip is the floor) |
| Place → fill shown | 101 | 65 |
| Cancel → shown | 86 | 36 |
| Modify price → shown | 126 (cancel + new order) | 37 |
| Exit 1 position incl. its SL | 186 + a 2nd click | 132, one click |
| Exit ALL (5 positions, 3 SLs) → all acked | 3166 | 146 |
| Cancel ALL (6 orders) | 1260 | 97 |
| Queued order at 09:15:00 → ack | 348 (p90 1009) | 36 (p90 41) |
| First order after 18 s idle | 99 (new TLS handshake) | 45 |

- **Exit All and Cancel All run in parallel.** Open orders and positions are read at the same time, and cancels and exits go out together through one order-rate gate.
  - The gate allows at most 8 orders in any rolling second and 300 per minute, below the Kite/SEBI limits of 10 per second and 400 per minute.
  - v0.10 ran them one at a time, slept 340 ms after each exit, and capped them at 3 per second.
  - New setting: "exit/cancel speed" (`exitMaxOps`), default 8/s with a hard cap of 8. New entries keep their own limit (default 3/s), and the two together never exceed 8/s.
- **One-click Exit on every position row.** It cancels that symbol's open orders (stop-losses) first, so they cannot fire after the exit, then squares off.
  - Exit type: MARKET with market protection, or a LIMIT a set % past the last price, rounded to the tick.
  - Tick boxes plus **X** exit the selected positions; **Shift+X** exits all. There are also **Exit selected**, **Exit all** and **Cancel all orders** buttons.
- **Modify** for open orders (price, trigger, qty). Kite's limit of 25 modifications per order is checked locally.
- **Optimistic order blotter:** sending… → "placed in N ms" → filled / rejected / cancelled, updated straight from Kite's WebSocket postbacks. Order and positions views update in place instead of re-fetching after a fixed 400 ms. Toasts show the click-to-ack time.
- **Live P&L:** LTP and P&L on the Positions tab move with ticks. Live positions are subscribed to the ticker. The REST refresh runs every 5 s (was 1.5 s) and right after every order event.
- **Market-open queue:** "⏰ Queue for 09:15" in the order window when the market is closed.
  - The order fires at 09:15:00.000 IST by the PC clock corrected against internet time (NTP), instead of waiting for the first tick.
  - Retries (at most 3, shown in the queue) happen only when Zerodha clearly did not take the order: rate limit, market not open yet, or no connection.
  - After a timeout Jiv first looks the order up by its unique tag, so an order is never sent twice.
  - An order fires only in the mode it was queued in. Queueing in LIVE always asks for confirmation.
- **Pre-validated orders:** tick size, lot size, SL price/trigger side and market protection are checked from the cached instrument list before the network hop.
  - Market protection 0 (rejected by Kite since April 2026) becomes automatic (-1).
  - Common Kite/RMS rejections are explained in plain language: static IP, rate limit, margin, session, tick, lot, circuit, timeout.
- **Warm connection:**
  - While LIVE, the keep-alive ping runs every 8 s (was 20 s) on at least 2 sockets.
  - Kite's per-bucket throttle is now a rolling window, so reads fired together no longer wait 100 ms each.
  - TLS connection count and warm sockets are shown in Settings ▸ Fast trading and the footer.
- **Quick qty presets** (1/5/10/25/50/100, or 1/2/5/10 lots for F&O) and a tick/lot hint in the order window.
- **One-click trading** (Settings ▸ Fast trading):
  - Off by default. Turning it on needs a real click and a confirmation dialog.
  - It applies to this session only and is never saved.
  - When it is off, LIVE orders, modifies, exits and Cancel All keep the native confirm dialog, and paper exits show a quick confirm.
  - PAPER is still the default, LIVE still needs the typed phrase every session, and all limits, the kill switch and Discipline Lock apply unchanged.
- **Mock Kite for QA:**
  - `node scripts/mock-kite.js` starts a loopback mock with REST over verified TLS (its own CA), WebSocket postbacks and ticks, a login page, a 10/s limit with 429, and a latency proxy.
  - The app uses it only when `JIV_KITE_MOCK_ROOT` (loopback https) and `JIV_KITE_MOCK_CA` are set in an unpackaged build. TLS verification is never disabled.
- **Tests:** `tests/unit/v011_trade_speed.test.js` (22 tests), including an end-to-end mock-Kite test.

### Desktop QA fixes and polish
- Dashboard shows the Connect banner only when Kite is really not connected. Paper AMO, OPEN LIMIT and TRIGGER PENDING orders can be modified (live modify keeps the order's variety).
- The margin estimate updates instantly. Orders render once after Cancel all, the open-queue card updates live, and the watchlist hands focus back after adding a symbol.
- Re-renders wait for the pointer to go idle and reuse rows, so clicks are no longer dropped. Index cues follow NSE's nseindia.in redirect and are hidden when offline.
- Kite secret storage text is platform-accurate (Windows DPAPI / macOS Keychain / Linux keyring / weaker fallback). Typed API key/secret survive a failed save.
- Positions header shows open vs closed counts, e.g. "Positions (2 open · 1 closed)". Closed rows sit below, dimmed, and can be hidden.
- The mode badge has a fixed-width slot, so PAPER/LIVE no longer shifts the tabs.
- The Dashboard's open positions and Today's P&L follow ticks and link to Positions. A released paper AMO is listed once (tagged AMO), not twice.

### Release-build lockdown
- Packaged builds refuse `--remote-debugging-port/-pipe/-address`, `--remote-allow-origins` and `--inspect*`: the app exits before any window or port opens.
- Packaged builds also strip `JIV_KITE_MOCK_*` and `JIV_QA_*` from the environment. The trading host additionally ignores the mock and the QA switches unless `app.isPackaged === false`.
- Electron fuses: `runAsNode`, `NODE_OPTIONS` and `--inspect` arguments are disabled in release builds.
- `scripts/` (mock Kite, QA launcher) is not packaged. Tests: `tests/unit/v011_release_polish.test.js`.

## 0.10.0 — 2026-11-15

### Added: Jiv Search (no AI)
- **Where to find it:**
  - `jiv://search?q=…`
  - address bar: `?` prefix, **Alt+Enter**, and a "🔎 Jiv Search" suggestion row
  - new-tab page: a **🔎 Jiv Search** toggle
  - Jiv panel: `search: …` and a **🔎 Jiv Search** quick button
  - Settings: a **Jiv Search** section. The default is the normal engine; the setting "Address bar uses Jiv Search" keeps keyword engines and URLs as they are.
- **Pipeline** (`src/main/jivSearchService.js`, pure parts in `src/shared/jivSearch.js`):
  - search sources: DuckDuckGo HTML → DuckDuckGo Lite → Bing → Wikipedia API, plus DuckDuckGo Instant Answer. Optional keys for Brave, Tavily or Serper.
  - fetches up to 8 readable pages, in parallel. Limits: 8 s per page, 1.5 MB per page. GET only, `credentials: 'omit'`, and an in-memory `jiv-search` session.
  - regex readability extraction
  - BM25 + TextRank sentence scoring with number, definition and position bonuses
  - cross-source near-duplicate merge (Jaccard ≥ 0.6) with several citations
  - output: a summary of 4–6 sentences (at most 2 per source), key points, sources, related searches and the plain results list
- **Not an AI channel:** it works in Normal mode through the existing IPC wrapper and never calls an AI provider.
- **Network safety:**
  - Private, loopback and link-local hosts are refused, unless the `JIV_SEARCH_ENDPOINT` fixture override itself points to loopback.
  - A human-check or rate-limit page is detected and never solved or retried; Jiv moves on to the next source.
  - Answers are cached per query for 30 minutes (memory only).
  - Optional private history: encrypted, last 50 searches, off by default, never in Incognito.
- **Test hook:** `JIV_SEARCH_ENDPOINT=http://127.0.0.1:<port>/search?q=%s` replaces every source. It takes JSON `{results, instant, related}` or DuckDuckGo/Bing HTML.
- **Tests:** `tests/unit/v0100_jiv_search.test.js` covers routing, parsers on fixtures, extraction, scoring and de-duplication, citation mapping, the fallback chain, blocked/offline errors, cache, the IPC gate in Normal mode, settings, keys and history, and the wiring.

### Fixed
- A new blank tab no longer takes keyboard focus when its `about:blank` loads, so the first character typed into the address bar or new-tab search box is not lost (the tab's first real page still gets focus).

### Added: Tor windows (like Tor Browser, but not as strong)
- **Open one:** **Ctrl+Alt+N**, ⋮ → **New Tor window**, link menu → **Open link in Tor window**, or Settings → **Tor windows**. A `.onion` link or address typed in a normal window opens a Tor window instead (normal windows never use Tor).
- **How it works:**
  - A Tor window is its own Jiv process (`--jiv-tor`) with every Incognito rule plus an in-memory partition `jiv-tor`.
  - The whole process is proxied through `socks5://127.0.0.1:<random port>`, with `host-resolver-rules MAP * ~NOTFOUND` so host names are only resolved by Tor (no DNS leaks). DoH, prefetch and network prediction are off, and Node's own `fetch` is refused in that process.
  - Main starts the bundled **tor** (official Tor expert bundle) with its own `DataDirectory` in userData (`tor-data`), random SocksPort/ControlPort on 127.0.0.1, cookie auth, `__OwningControllerProcess` + `TAKEOWNERSHIP` (tor exits with Jiv), and `IsolateDestAddr`. tor is killed on quit.
- **UI:** purple window with a 🧅 **Tor** badge ("Connecting… n%"), `jiv://tor` status page (bootstrap progress, circuit with exit country, New identity, first-run note "Not as strong as Tor Browser"), toolbar **New identity** button, window title "Jiv Browser (Tor)".
- **New identity:** `SIGNAL NEWNYM`, then all tabs closed, cookies/storage/cache/auth/host cache of the Tor partition cleared, fresh status tab.
- **Bridges:** Settings → Tor windows: none / built-in obfs4 / Snowflake / meek (from the bundle's `pt_config.json`, lyrebird + snowflake included) / your own bridge lines (sanitized).
- **Hardening in Tor windows:** WebRTC `disable_non_proxied_udp`; no extensions, AI (forced Normal mode, AI cannot be turned on), sidebot data, Jiv Search, history, password save/autofill, address autofill, spellcheck, remote suggestions, update checks; downloads always ask, never auto-open, one connection (no parallel downloader); standard UA; letterboxing (200×100 steps); time zone UTC (env + DevTools emulation); third-party cookies blocked; HTTPS-first (onion sites use plain http, Tor encrypts them); every permission denied except fullscreen/pointer lock/sanitized clipboard write; never hands a page to another browser. Browser settings changed in a Tor window stay in memory.
- **No AI sidebot in Tor windows:** the Jiv panel, its toggle (Alt+J), the mascot and the AI mode / Fill form / Agent buttons are hidden, and panel layout changes are not saved from a Tor window.
- **Onion timeouts:** Chromium gives a SOCKS connect 30 s; onion services can take longer the first time, so Jiv waits for Tor to reach the service (a SOCKS CONNECT without data, up to 2 minutes) and then reloads once (GET only, once per URL per 3 minutes).
- **Build:** `node scripts/fetch-tor.js win-x64` (CI + release workflows, before `dist:win`) downloads `tor-expert-bundle-windows-x86_64-16.0.1.tar.gz` from `https://dist.torproject.org/torbrowser/16.0.1/` (fallback archive.torproject.org), checks the pinned SHA-256 `9eed3c3f…dea27b`, and extracts to `vendor/tor/win-x64` (git-ignored); electron-builder copies it to `resources/tor` (`build.extraResources`). The pinned hashes come from that release's `sha256sums-signed-build.txt`, GPG-verified (Tor Browser Developers, EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87 9329 8290). `JIV_TOR_BINARY` overrides the binary for QA.
- **Tests:** `tests/unit/v0100_tor.test.js` – proxy/DNS/WebRTC config, partition non-persistence, permission denial, forced settings, letterboxing, onion handling, torrc + bridge sanitizing, control protocol (mock socket: AUTHENTICATE/NEWNYM/GETINFO/events), tor lifecycle with a fake tor binary (`tests/fixtures/fake-tor.js`), SOCKS warm-up, wiring.

## 0.9.0 — unreleased (local build for QA)
Includes everything listed under 0.8.2 below (never released on its own).

### Added: Jiv ITR (AY 2026-27, individuals)
- `jiv://itr` page, **🧾 ITR** side-panel button, chat "fill my ITR" / "ITR", and **Settings → Income tax (ITR)**.
- Deterministic wizard (Normal mode, no AI) with answers encrypted per AY (`itr-2026-27.bin`, safeStorage, PIN lock; not visible in incognito windows). PAN/Aadhaar/bank are masked in the UI, validated, never filled on the portal and never sent to AI.
- ITR form recommendation (ITR-1/2/3/4; ITR-5/6/7 out of scope) using rule 12 as amended by CBDT Notification 45/2026 (two house properties allowed in ITR-1/ITR-4).
- Old-vs-new regime comparison with line-by-line workings: slabs by age, standard deduction, HRA/professional tax (old only), house property (30%, interest, ₹2 lakh set-off), 44AD/44ADA, family pension, 111A/112A with unused-exemption adjustment, Chapter VI-A caps, 80CCD(2) caps, 87A (with new-regime marginal relief), surcharge with marginal relief, 4% cess, and fee u/s 234F. Rules come from `src/shared/itr/rules-ay2026-27.js`, which cites a source for every figure.
- Fill-on-page through the existing scan → `safety.validatePlan` → fill pipeline. It needs AI-assisted mode (`itr:fill` is in the AI channel list) and respects the challenge pause. Filling is allowed only on `https://*.incometax.gov.in` and on local fixtures under `/jiv-itr-fixture/`. Jiv fills only empty, editable, exactly matched fields. It never overwrites prefilled values, never guesses ambiguous labels, never chooses the regime or Yes/No declarations, and has no click path. Final buttons are listed as "not pressed".
- Tax-rule update check (manual, plus an automatic check at most daily that can be turned off): fetches the official Downloads and Latest-news pages (GET, 20 s timeout, no retry). It compares them with the verified baseline and blocks the affected computations and amount filling until an app update. It never changes figures.
- Research notes: `docs/itr/RESEARCH-AY2026-27.md`.
- Tests: `tests/unit/v090_itr.test.js` (26 tests): official worked examples from the incometaxindia.gov.in "FAQs on Computation of Tax" (₹14,69,000 / ₹34,25,500 / ₹36,14,910) and 87A marginal relief; form recommendation; field mapping on local imitation pages; masking/encryption/PIN lock; URL, AI-mode and page-allowlist gates; update checker with mocked fetches of saved official pages.

### Fixed (native QA of the 0.9.0 candidate)
- **"AI is off" while the toolbar said AI on:** the single IPC wrapper refused every AI channel (chat, page scan/fill, provider tests, ITR fill) whenever the mode object existed, whatever the mode was. This bug has been there since 0.8.0. The gate now lives in `src/main/ipcGate.js` and refuses only in Normal mode. It never looks at provider keys, and Jiv ITR filling needs no provider. A verification check that appears during a fill now reports itself instead of "AI is off".
- **Touchpad swipe and mouse gestures never ran:** tab pages use a sandboxed preload, and a sandboxed preload's `require` cannot load local files. So `require('../shared/swipeNav')` and `require('../shared/gestures')` threw, and both features (including mouse buttons 4/5 in that block) quietly switched off. Tabs now load `src/preload/page-preload.bundle.js`, built by `npm run build:preload` with esbuild. The sandbox stays on, and a test fails if the bundle is out of date.
- Swipe: wheel deltas in lines or pages are converted to pixels (40 px per line, one viewport per page). Previously page-mode deltas were ignored and line-mode deltas stayed tiny. On fire, Jiv always asks main, which checks this tab's history, instead of trusting a history value that may still be loading. `JIV_DEBUG_SWIPE=1` logs the recogniser's steps to the tab's DevTools console. A single tilt-wheel click (about 53–120 px) still never navigates; that is by design.
- ITR wizard: answers save automatically, 400 ms after typing, on blur, before changing section, Back, Recalculate, Save & compare and the rule check. The explicit Save still works. An invalid PAN or IFSC no longer blocks saving the rest of the section: it is not stored, and you get a warning. Saved PAN, Aadhaar and bank numbers are shown masked under the field ("Saved: ••••••234F").

### Not verified
- The real e-Filing return pages (behind login) were not opened. Labels follow the official form text, so some fields may not match and will be reported as "needs you".
- Not checked: the ITR-U time limit, interest u/s 234A/B/C (not computed), the portal's terms of use, and surcharge marginal relief when income mixes slab-rate and special-rate parts (approximation).
- No offline-utility JSON is generated, because the schema was not verified field by field.

## 0.8.0 — 2026-11-06
**Upgrade notes:** Jiv now starts in **Normal mode** (AI off) — turn on AI with the `◯ Normal` toolbar pill (one-time consent). The automatic "page with a form" scan is reset to off. Parallel downloads, keep-awake, keep-downloading-in-tray and mouse gestures are opt-in. Nothing downloads while the computer is actually asleep. Jiv never solves or bypasses CAPTCHAs/verification checks, and download speed depends on the server and your connection (no speed guarantee). Installer is unsigned; auto-update from the private repository is not working — install manually.

### Side bot panel, Normal / AI-assisted mode, verification pause
#### Added
- **Normal / AI-assisted switch** (toolbar pill `◯ Normal` / `✨ AI on`). Enforced in the main process at the IPC wrapper, the AI router (every failover hop re-checks) and the page-operation functions — not just hidden UI. **Normal** (default on fresh installs and after upgrading): no outbound AI request, no page reading/scan/plan/fill/click by Jiv, no auto capture, no slot watcher, no DS-160 helper probe, no startup research. Switching to Normal stops the agent, aborts in-flight AI requests (best effort — a provider may already have received a request; Jiv cannot erase it), drops late replies, stops the slot watcher, disarms auto capture and clears highlights. Keys, profile, chat history, logins, cookies, passwords, downloads, gestures stay as they are. **AI-assisted** needs a one-time consent dialog shown by the main process; it lets you *ask* — nothing runs on every page by itself (the "Tell me when a page with a form loads" auto-scan now defaults off and is reset to off on upgrade).
- **Jiv Trade and the mode:** Trade's AI ideas/news summaries go through the same router, so in Normal they report "AI is off". Broker orders, GTTs, the executor, kill switch and risk limits are **not** touched by switching modes, and a mode switch or gesture never confirms anything.
- **Side bot panel:** the bottom chat bar is now the same chat in a right-hand panel. Toggle with the 🤖 toolbar button, the floating Jiv mascot, or **Alt+J**; hiding it gives the page the full width and returns focus. `⇩`/`⇨` in the panel header switches between side and the old bottom dock (saved). The panel width is draggable (300–560 px) and the page always keeps ≥ 480 px — narrower windows fall back to the bottom dock automatically. Hidden in fullscreen; respects reduced motion. In Normal mode the panel shows "AI is off" with a **Turn on AI-assisted…** button.
- **Verification pause:** when a tab shows a Cloudflare Turnstile, hCaptcha or reCAPTCHA checkbox (matched by their documented frame hosts/paths; invisible reCAPTCHA v3 / `size=invisible` is ignored) or a provider "Just a moment…" interstitial, Jiv pauses its agent, auto capture and slot watcher for that tab and shows "complete the check yourself". It resumes only when a fresh check finds the widget gone (navigation / frame load / **I've finished the check**). Jiv never solves, skips, reloads or reads the check.
#### Fixed (review of the downloads PR)
- Keep on a held `.unconfirmed` file no longer overwrites a file that appeared at the same name meanwhile.
- Removing a held dangerous download from the list now discards its `.unconfirmed` file instead of orphaning it.
- Retry only re-downloads `http(s)` URLs (not `file:`/`blob:`).
- After OS resume, a resumable download respects the simultaneous-download limit (queued instead of exceeding it).
- Auto capture's pending timer is cancelled when capture is disarmed.
- **Clear completed** now removes only completed rows (it used to remove cancelled/failed/interrupted too, losing Retry history).
- **Address bar:** the first click now selects the whole address (Chrome behaviour), so typing replaces leftover text instead of appending to it (the "hhttps://…" symptom). Omnibox suggestions hand keyboard focus straight back to the address bar if showing the popover moved it.
- **Address bar focus (UI-unverified):** the suggestion popover and the mascot are created with `focusOnNavigation: false` (Electron 40+), because a WebContentsView takes keyboard focus when its first page load commits and the popover is created on the first keystroke (electron#42339, #42578, #49425). Ctrl+L, Ctrl+K and new tab now give the window's own webContents native focus before focusing the address bar, so typing no longer goes to the page. A click selects the whole address even when the page had keyboard focus.
- Alt+J is now an app-menu shortcut, so it also works while the address bar or a page has focus. Normal-mode mascot is greyed; "AI is off" chat note is no longer shown as an error; quick-action chips wrap in the side panel.
- Keep-awake text is platform-neutral.
#### Not changed / limitations
- No new networking change for Cloudflare: the v0.7.5 consistent-identity fix was re-audited and kept. Sites can still refuse Jiv; Jiv does not work around blocks.
- Not tested against live AI providers or real CAPTCHAs in this change (unit tests + code review only).

### Download manager, shortcuts, gestures, background downloads, parallel downloads
#### Improved
- **Download manager** (`jiv://downloads`, Ctrl+J, toolbar bubble): progress with transferred/total bytes, speed and time remaining (honest “Size unknown” / “Stalled”), search, status filters (All / Active / Completed / Failed), Pause all / Resume all, Clear completed (history only — files on disk stay), Copy link, and a configurable simultaneous-download limit (queued extras wait; pausing frees a slot). Dangerous types stay `.unconfirmed` until Keep/Discard; Open never works before Keep.
- **After restart or OS sleep:** unfinished jobs are marked Interrupted. Retry starts a fresh download of the original URL (no claim of mid-file resume across restarts). On wake, Jiv tries Electron’s native `canResume()` only when the DownloadItem still exists and the server supports it; otherwise Interrupted + Retry.
- **Keyboard / keypad:** Settings › Keyboard shortcuts is searchable and documents numpad zoom (`Ctrl`+numpad `+`/`−`/`0`), Ctrl+mouse wheel zoom, and mouse buttons 4/5 for Back/Forward. Remapping is not available yet.
- **Mouse gestures (opt-in, off by default):** Settings › Mouse gestures. Right-button drag with a minimum distance; short clicks still open the normal context menu. Defaults: Left=Back, Right=Forward, Up=top, Down=bottom, Down→Right=close tab, Up→Down=reload. Blocked on visa portals, Google sign-in, captcha frames, checkout paths, `jiv://`, editable fields, text selection, and reduced-motion. Actions are allowlisted in main — never submit a form or confirm a trade.
#### Added
- **Parallel downloads (opt-in, off by default):** uses Chromium’s built-in `ParallelDownloading` feature (`--enable-features=ParallelDownloading`, same as `chrome://flags/#enable-parallel-downloading`). Desktop Chromium 156 defaults this off; Jiv keeps that default. Needs a restart. Chromium sends a few HTTP Range requests only when it decides the response allows it (large enough, range-capable). Single-stream servers, DRM/protected streams and many tiny files stay one connection. Not a custom multipart engine: no UA spoofing, no cookie stripping, no connection-limit bypass. Sources: Chromium `download_features.cc` / `parallel_download_utils.cc` / `about_flags.cc` (tag 156.0.8078.80, Electron 45).
- **Keep awake while downloading** (off by default): `powerSaveBlocker` `prevent-app-suspension` only while a file is actively transferring. Never overrides lid-close, hibernate, forced sleep or OS policy. AC by default; separate battery opt-in. Blocker released on pause/cancel/complete/error/quit/suspend.
- **Keep downloading after closing the window** (off by default): tray icon with Show / Quit. Explicit Quit always exits. No auto-start with Windows. First enable shows an explanation.
### Honest limits
- Nothing downloads while the PC is actually asleep, hibernating, or powered off. Lid-close may still sleep. Parallel mode does not invent speed on servers that refuse ranges. Speed depends on the network. Jiv does not disable renderer throttling for all tabs.
- Settings: **Mouse gestures** has its own sidebar entry (`jiv://settings/#gestures`) and the shortcut list includes Alt+J.

### Tests
- Unit coverage for download stats/queue/danger/reconcile, shortcut normalisation/conflicts, gesture recognition/allowlist/no-act zones, power-blocker AC/battery/suspend lifecycle, and Chromium feature-flag composition for ParallelDownloading.

# Changelog

## 0.8.2 (never released separately — shipped in 0.9.0)

### Two-finger touchpad swipe: Back / Forward (on by default)
- Swipe two fingers right to go Back and left to go Forward, as in Chrome. An arrow appears first, and Jiv navigates once when you lift your fingers.
- Moving vertically, reversing direction, or making a short swipe cancels it. Trailing momentum is ignored.
- It only acts when the page and the element under the pointer cannot scroll any further sideways, judged at the start of the swipe. Carousels, wide tables and horizontally scrolling pages keep scrolling normally, including right-to-left (RTL) pages.
- It never acts when:
  - Ctrl is held (pinch-zoom), or Shift, Alt or Win/Cmd is held
  - you are in a text field or have text selected
  - the pointer is over canvas, maps, apps or frames
  - the page handled the scroll itself, or the site opted out with `overscroll-behavior-x`
  - the page is on the existing gesture blocklist (sign-in, visa, payment and checkout, captcha, jiv:// pages)
  - there is no history in that direction
- Turn it off under **Settings → Gestures**. The right-button drag gestures are separate and still off by default.
- How it works: Electron has no Windows touchpad-swipe API, so Jiv reads the sideways scroll events the touchpad sends.
- **Limits:**
  - A mouse wheel that tilts sideways sends the same signal and cannot be told apart. Turn the setting off if that causes accidental navigation.
  - This is not Chrome's native overscroll animation.
  - Not yet tested on a real Windows touchpad. Behaviour depends on the driver (precision touchpads are expected to work).

### Jiv Trade: demo removed
- Jiv Trade no longer ships synthetic data:
  - the demo stocks (DEMO-RELIANCE and the others), demo prices and market depth
  - the demo option chain and demo event radar
  - the "Load demo" ledger button, the simulated GTT rejection, and the synthetic backtest
- Until Zerodha Kite is connected you now see "Not connected" or "unavailable" states:
  - Backtest asks you to connect Kite.
  - OI Pro uses NSE's public option chain, or shows that it is unavailable.
- The untouched seeded "Demo" watchlist becomes an empty "Watchlist". Demo symbols are removed from your other lists. Your own symbols, other lists, paper positions, journal, ledger and history are kept.
- The real Zerodha connection, paper/live modes, the live-mode phrase, risk limits, order confirmation, emergency stop and AI gates are unchanged. Jiv still starts in PAPER mode and never switches to LIVE by itself.

## 0.8.1

### Page load errors
- When a page fails to load, a bar now names the real error and its Chromium code (for example `ERR_CONNECTION_REFUSED`). It covers: address not found, offline, timeout, connection refused or reset, untrusted certificate, secure-connection failure, blocked, and invalid response.
- The bar offers **Reload** and **Back**. For https pages it also offers **Open in another browser**, which uses Chrome or Edge if installed, otherwise your default browser. After you click it, Jiv says which browser it used.
- Nothing happens until you click. Reload does a fresh GET and never resends a form.
- No bar appears for cancelled or replaced navigations, for frames inside a page, or when a link turned into a download. This replaces the old generic "Could not load …" notice.
- Certificate and security checks are unchanged. This gives a clearer diagnosis and fewer spurious notices; it does **not** make any particular site work. The exact message reported against 0.8.0 was not identified.

### Faster downloads (opt-in)
- With parallel downloads on, you can choose 3 (Chromium's default), 4, 6 or 8 connections per download. This uses Chromium's own `ParallelDownloading` `request_count` parameter.
- Settings shows whether parallel downloads are active in this session and whether a restart is needed. Parallel downloads stay **off** by default.
- Measured locally (Linux build, 127.0.0.1 test server limited to about 2 MiB/s per connection, 64 MiB file, SHA-256 verified):
  - off: 32.16 s
  - on with 6 connections: 5.33 s, with 6 simultaneous range requests (about 6x)
  - server without byte ranges, with 6 connections set: 32.12 s, no gain
- These numbers are not an internet or IDM-equivalence guarantee. Chromium only splits large files from servers that support byte ranges and send ETag or Last-Modified. Your line speed is the ceiling, and some servers limit or refuse many connections.

### Install
- Install manually: auto-update from the private repository is not confirmed to work.
- The installer is unsigned, so Windows SmartScreen may warn.
- Installing over 0.8.0 is intended to keep your settings, but this was not tested on Windows.

## 0.7.5 — 2026-10-27
### Fixed
- **Cloudflare "Verify you are human" repeated in a loop.** The check box (Cloudflare Turnstile) runs in a cross-site iframe from `challenges.cloudflare.com`. In Electron, cross-site iframes, service workers and shared workers ignore the browser's user agent setting and send Electron's default UA (`Chrome/156.0.8078.48 Electron/45.0.0`). So the page said one browser and the check frame another, and Cloudflare's clearance (bound to the UA) never stuck: tick, reload, tick again. Now every frame, worker and request sends the same reduced Chromium UA (`app.userAgentFallback`), with matching `navigator.userAgentData` and `Accept-Language`. Also:
  - With **Block third-party cookies** on, Jiv no longer strips cookies, including `SameSite=None; Secure` and `Partitioned` ones, from human-verification frames (challenges.cloudflare.com, hCaptcha, reCAPTCHA). Without them the check cannot finish. Other third-party cookies are still blocked. The site's own `cf_clearance` cookie is first-party and was never blocked.
  - The ad/tracker blocker never blocks or rewrites those frames or Cloudflare's `/cdn-cgi/challenge-platform/…` requests, including private-access-token requests. Cloudflare's analytics beacon `/cdn-cgi/rum` is still blocked.
  - Jiv's page script no longer runs inside human-verification frames (no listeners, no autofill pop-up, no Agent commands), so the check runs exactly as in any other browser.
  - Accept-Language: Jiv passed Chromium a header that already had q-values, so with more than one language it went out doubled (`en;q=0.9;q=0.9`). Jiv now passes the plain language list.
- **US visa sites said "you are a bot".** The block was traced to the visa sites' bot protection (Cloudflare "Just a moment… / Verify you are human" on ceac.state.gov, travel.state.gov and usvisascheduling.com). Regular Chrome 156 on the same network gets exactly the same page, so the network (IP address, VPN) is the main trigger, not Jiv. Jiv still had a few details that made it look different from a normal Chromium browser, and these are now fixed:
  - **User agent:** this is now the standard reduced Chromium UA, `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<major>.0.0.0 Safari/537.36`, which every Chromium browser sends. Before, Jiv sent the full build number (`Chrome/156.0.8078.48`, which no real Chromium sends) and an extra `JivBrowser/x.y.z` token. Neither matched the `Sec-CH-UA` brands. The brand is still "Chromium" plus GREASE and never "Google Chrome", like Brave and Vivaldi.
  - **Client-hint header order:** `Sec-CH-UA`, `-Mobile` and `-Platform` are now sent first, as Chromium does, rather than appended after `Accept-Language`.
  - **Accept-Language** is now built from `navigator.languages` with Chromium's q-values (for example `en-IN,en;q=0.9`), so the header and the JavaScript value agree.
- **No automatic page reading on the US visa portals.** On `*.state.gov`, `usvisascheduling.com`, `ais.usvisa-info.com` and `ustraveldocs.com`, the "scan the page when it loads" option and the DS-160 auto-probe no longer run by themselves. The Jiv Agent, **Fill form**, **Scan** and the slot watcher run there only when you start them. The DS-160 timeout reminder still works because it is time-based.
### Added
- **"This site thinks you might be a bot" banner.** It appears when a page is a bot-protection challenge or block (Cloudflare, Akamai, Imperva, AWS CloudFront, F5, DataDome, PerimeterX). It explains in plain words what to try: **Reload**, **Turn off ad blocker for this site** (shown only when the ad blocker is on; it is remembered per site and can be reset in site settings), turn off VPN/proxy and extensions, and **Open this page in Chrome/Edge**, which hands only the https URL to your installed Chrome or Edge. A Cloudflare check that clears by itself within a few seconds shows no banner.
- Jiv does **not** solve captchas, click the "Verify you are human" box, or try to get around these checks. The slot watcher policy is unchanged: it is passive by default, never books, and stops on a captcha or "Access limitation".
### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

### Tests
- 303 unit tests (13 new): human-verification hosts and Cloudflare challenge paths (no look-alikes), cookie exemptions for the Turnstile frame with third-party cookie blocking (trackers still blocked), the ad blocker never blocking or rewriting the challenge, plain language lists, the page script skipping challenge frames; reduced UA per platform and its consistency with Sec-CH-UA, header order, Accept-Language q-values, the visa-portal host list, bot-page detection (with no false positives on normal 200/404 pages from the same CDNs), the banner text, open-in-Chrome/Edge (https only), and the per-site ad-blocker setting.
- Smoke, Turnstile loop regressions: a page on 127.0.0.1 with a cross-site iframe on localhost, a web worker and a service worker. The UA is identical in the page, iframe, worker, service worker and every request header, `userAgentData` brands are identical, and Accept-Language is the same. A `SameSite=None; Secure` cookie set by the cross-site iframe is stored persistently and sent again after reload (`v075_ua_consistency.png`).
- Smoke: UA = reduced Chromium UA; request UA = `navigator.userAgent`; Accept-Language = `navigator.languages`; no Jiv, Node or automation globals in the page main world; the banner on a local 403 "Access Denied" page and gone on a normal page (`v075_botblock_banner.png`).
### Known limitations
- If the site's protection flags your network (VPN, data-centre or shared IP), you may still have to tick Cloudflare's "Verify you are human" box yourself, or use another network. Jiv cannot and will not change that.
- Electron has no `window.chrome.loadTimes/csi/app`, and the notification permission reads as "denied" rather than "default". These are not faked.

## 0.7.4 — 2026-10-27
### Added
- **Sign in with Google.**
  - A **Google account** card sits at the top of `jiv://settings` (You and Jiv), with a matching **⋮ → Sign in with Google…** / **Google account** menu entry. It opens `https://accounts.google.com/ServiceLogin?continue=https://myaccount.google.com` in a normal tab of the persistent session.
  - Signed-in state comes from the **presence** of the SAPISID / `__Secure-1PSID` / SID cookies only. Values are never read.
  - **Sign out** asks first, then removes google.com and youtube.com cookies only.
  - The copy is honest: Google websites only, no Chrome sync; it points to Import.
- **Presenting as a regular Chromium browser, honestly:**
  - `Sec-CH-UA`, `-Mobile`, `-Platform` (plus the high-entropy hints Google asks for via `Accept-CH`) are added to https requests. Electron sends none, so they are built from the bundled Chromium version and calibrated against `navigator.userAgentData`. The brand is "Chromium" plus GREASE, never "Google Chrome".
  - The UA keeps the Chromium version, has no Electron token, and keeps the `JivBrowser/x.y.z` product token (removed in 0.7.5).
  - accounts.google.com cookies are allowed even with "Block third-party cookies".
  - A checklist in Settings shows: user agent, client hints, no automation / remote debugging, JavaScript on, Google cookies allowed.
- **Google block page detection.** When Google shows "This browser or app may not be secure" or `/signin/rejected`, a banner explains it in plain words and offers:
  - **Try again**, which first clears the host-only accounts.google.com cookies where Google stores the rejection (such as `__Host-GAPS`, `OTZ`). Your google.com sign-in cookies are untouched;
  - **Sign in with a passkey**;
  - **Use "Sign in with Google" on sites**.
  - No captcha or 2FA bypass, and no rewriting of Google's pages.
- **Guard:** accounts.google.com is on the Jiv Agent's no-act list.
- **Password import (Chrome, Edge, Firefox CSV).**
  - A robust RFC 4180 parser handles quotes, embedded commas and newlines, CRLF/LF/CR, a leading BOM, and header aliases for Chrome/Edge (`name,url,username,password,note`) and Firefox (`url,username,password,httpRealm,formActionOrigin,guid,…`). It has limits of 20 MB and 50,000 rows.
  - Built-in export steps for each browser.
  - A **review screen** shows masked values, counts and **Keep existing / Replace with imported** per conflict (plus keep-all / replace-all). Skipped rows show their reasons, including Android app entries.
  - Saves go into the encrypted password store only, bound to each row's origin.
  - **Delete the CSV file** runs only when you click it. It overwrites the file, then deletes it, with an explanation of why.
### Security
- CSV plaintext stays in the main process. The renderer only gets masked rows, keyed by an opaque, single-use import id with a 15-minute TTL. Nothing is logged, and nothing is sent to the AI or the network. Import is disabled in incognito.
- The file path comes only from the system file dialog.
- The Jiv Agent has no route to read passwords. Trading safety behaviour is unchanged.
### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

### Tests
- 290 unit tests (20 new): parser and format detection, masked review, keep/replace, origin binding, cancel/TTL/incognito, overwrite-then-delete, no logging or network, guard no-act, client hints and Accept-CH, cookie-presence status, sign-out scope, and the netPolicy hints/cookie exception.
- New xvfb smoke pass (`AIB_SMOKE_ONLY=pwimport`, also part of the full and trading passes): 23 checks, and screenshots `42-google-signin.png`, `43-password-import.png`, `44-password-import-review.png`.
### Known limitations
- Real Google sign-in was not exercised in tests (no Google contact). Google may still block Electron-based browsers, including Jiv.
- Passkey support depends on Electron's WebAuthn support on each OS.
- JavaScript strings can't be wiped from memory after import.

## 0.7.3 — 2026-10-26
### Added
- **🔁 AI backup list** in **Settings → 🤖 Connect AI**. You can save keys for several AIs at once (for example free keys for Gemini, Groq, Mistral and OpenRouter), and Jiv uses them together:
  - Jiv asks the first AI in the list that is free. When that AI reaches its limit or stops working, Jiv moves on to the next one by itself, and goes back to the first one once its cooldown ends.
  - Each row has an **On** switch, **▲ ▼** buttons (or drag ⋮⋮) to change the order, and a live status: **OK**, **Limit reached – retry at HH:MM**, **Out of credits**, **Key problem – fix the key, then press Test**, **Error – retry at HH:MM**, or **No key saved**.
  - **🧪 Test all** tests every AI that is switched on.
  - The default order is **Gemini, Groq, Mistral, OpenRouter**, then the other cloud AIs, with **local AI last**. **Use this AI** puts an AI first in the list.
  - **Spread usage (take turns)** shares requests between your cloud AIs so each free limit lasts longer. It is off by default.
- **Switch notices:**
  - in the chat: "🔁 Gemini hit its limit, now using Groq." and "… is available again";
  - in the Jiv Agent panel, next to "Brain";
  - in Jiv Trade, as a toast. The **🤖 AI** pill shows the AI that is answering now, how many backups you have (for example `+3`), and the full list with status and the last switch in its tooltip.
- When every AI is busy, you get one clear message that lists when each AI is back, for example "Gemini: limit reached – back at 13:30".

### How switching works
- These move on to the next AI and put the failed one on a cooldown:
  - limit or quota responses: 429, 402 or "quota";
  - server errors (5xx);
  - timeouts and network errors.
- How long the cooldown lasts:
  - Jiv uses the provider's own reset time when it gives one: `Retry-After`, Gemini `RetryInfo.retryDelay`, Groq `x-ratelimit-reset-requests/-tokens`, `X-RateLimit-Reset` (OpenRouter), or the reset time written in the error message.
  - Otherwise the cooldown starts at 60 s and doubles after each failure, up to 1 hour.
  - Daily limits last until the next local midnight. For Gemini they last until midnight Pacific time, when Google resets its free tier. If the provider gives a reset time, Jiv uses that instead.
- **401 / 403 → Key problem.** That AI is skipped until you fix the key and press **Test**.
- **400 (bad request):** Jiv tries one other AI, at most.
- **Never mid-answer:** once the first word of an answer has arrived, Jiv does not switch AI.
- Tool calls work across switches, because each AI's adapter rewrites the request in its own format.
- Cooldowns are saved in `ai-cooldowns.json`, so they still apply after a restart. That file holds no keys.
- **Privacy:**
  - Each AI only ever receives its own key.
  - Requests prepared for a local AI (with unredacted profile data) never move to a cloud AI.
  - Jiv Trade market-data questions can use any AI in the list.
- Older setups with one AI keep working: the AI you picked stays first, and the others follow the default order.

### Fixed
- **Gemini keys (2026 auth-key change):**
  - Pasted keys are cleaned: spaces, quotes, invisible characters and a `Bearer ` prefix are removed.
  - Gemini errors now explain what to do. Since 2026 Google rejects unrestricted keys, so you need to restrict the key to the Gemini API in AI Studio (API keys → **Add restrictions** → **Restrict to Gemini API only**) or create a new key (new keys start with `AQ.`). A cut-off `AQ.` key, an invalid key, and a key bound to another service each get their own explanation.
- Keys that look like `AQ.…` are now hidden in error messages too.

### Safety
- Trading safety is unchanged:
  - paper mode is the default;
  - AI can only propose trades;
  - orders need your own click to confirm.

## 0.7.2 — 2026-10-26
### Added
- **🤖 Connect AI**, now the first card in **Settings** (above Zerodha).
  - One-click tiles for **OpenAI, Anthropic, Google Gemini, xAI, DeepSeek, Groq, OpenRouter, Mistral, Custom (OpenAI-compatible)** and the local **Ollama / LM Studio**.
  - Each tile opens a prefilled form with a **Get API key ↗** link to the provider's official key page.
  - Paste the key and the models load by themselves. Pick one and click **Save & test**: Jiv saves it, makes it the active AI and tests it, then shows a plain-language result (for example "the key was rejected", or "you are out of credits").
  - Saved AIs are listed with a **Use this AI** switch, chips (local/cloud, key saved 🔒, model) and a **Test** button.
  - The older detailed list is kept below as **AI providers (advanced)**.
- **💡 Recommend & install local AI.**
  - Jiv checks this PC's memory and graphics card (Windows `Win32_VideoController`, plus `nvidia-smi` when there is one) and suggests a free model that will run well:
    - about 8 GB RAM → `qwen3.5:4b`;
    - 16 GB without a separate graphics card → `gemma4:e4b`;
    - 16 GB with a graphics card that has 8 GB or more memory → `gemma4:12b` (lighter choice: `qwen3.5:9b`);
    - 32 GB or more → `qwen3.8:27b`.
  - **Install & use** downloads the model through Ollama with a progress bar (you can cancel), then adds it and makes it the active AI.
  - If Ollama isn't installed or running, you get a link to ollama.com/download.
- **Jiv Trade:** a **🤖 AI** pill next to the Zerodha pill. It shows the active AI, or **🤖 Connect AI** when there is none. Clicking it opens Connect AI in the main window.
- **Main window:**
  - the AI status in the chat panel can be clicked;
  - a **🤖 Connect AI** button appears there while no AI is connected;
  - "No AI connected" messages now have a **Connect AI** button;
  - **▾ → 🤖 Connect AI** is in the Jiv menu.

### Fixed
- The local-AI hint in the setup check no longer suggests an outdated model.
- If the new pill makes the Jiv Trade header too wide, more tabs move into **More ▾**, at any window width.

### Security
- AI keys are stored encrypted with safeStorage (Windows DPAPI), are never logged or sent to any AI, and are never returned to a window: only "key saved 🔒" is shown.
- The new `ai:*` and `providers:testPlain` channels are checked against the sender and listed in the preload allowlist.
- Jiv Trade's `aiStatus` returns only the name, model and local/cloud flag.
- Nothing changed in paper mode, live mode, order confirmation, the audit log or rate limits. The AI can still only propose trades.

### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

### Tests
- 255 unit tests, up from 247. New ones cover the recommendation tiers, GPU parsing, the Ollama pull stream, key-page links, plain-language errors, the IPC allowlist and key encryption.
- Smoke: the Connect AI card order, tiles and key links, local recommend + install, and the Jiv Trade AI pill. Screenshots 38–39.

## 0.7.1 — 2026-10-26
### Fixed
- Jiv Trade was hard to find. It now has a **📈 Trade** button in the top toolbar and **📈 Open Jiv Trade** in the right-click menu on any page. It is also the first item in the ▾ Jiv tools menu, and **Ctrl+Shift+Y** opens it.
- The header in Jiv Trade no longer overflows when it is narrow. If the tabs still don't fit, a few more of them move into **More ▾**.

### Added
- **Connect Zerodha with your API key.**
  - **Browser Settings** has a new **Zerodha (Kite Connect)** card with:
    - masked API key and secret fields (password inputs that show only a hint like `abc…12`);
    - the read-only redirect URL `http://127.0.0.1:5010/kite/callback` with **Copy**;
    - **Get my public IP** with **Copy** and the note "register this as your static IP in the Kite developer console";
    - **Save keys**, **Connect / Login with Kite**, **Test connection** (your name and available margin, or a plain-language error), **Disconnect** and **Remove keys**;
    - a status line: Not set / Keys saved / Connected as X until ~06:00 IST / Session expired;
    - a 4-step guide and a developers.kite.trade link.
  - **Jiv Trade:**
    - a **🔑 Connect Zerodha** pill in the top bar (it shows **Connected ✓** once you're connected);
    - a **Connect Zerodha** banner at the top of the Dashboard while you're not connected;
    - **Trading → Settings** now uses the same card. The old key form was removed; **Refresh instruments** and the SEBI note stay.

### Security
- The browser window talks to the trading module only through 7 fixed `trading:kite*` channels. They are checked against the sender and listed in the preload allowlist.
- Keys travel from the screen to the main process only. Every reply is the masked status, so the secret and access token are never sent back to any window.
- The public IP is looked up from the main process.
- Saving keys is recorded in the audit log, without the keys.
- Nothing changed in paper mode, live mode, order confirmation or rate limits.

### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

### Tests
- 247 unit tests, up from 239:
  - key checks;
  - the four status states, and a check that the status never contains the secret or token;
  - the plain-language error messages and public IP parsing;
  - the IPC allowlist matches the channels the main process registers;
  - the right-click item is present in every context;
  - the toolbar button's position;
  - the Jiv Trade wiring.
- The trading smoke test has 97 steps. It covers:
  - the toolbar button fitting at 1280, 1100 and 1000 px, and a real click opening Jiv Trade;
  - the real right-click menu built for 5 contexts;
  - the pill, banner and card flow (wrong key, saving keys, a secret that is never returned, Test connection, removing keys);
  - the Settings card in the main browser window.

## 0.7.0 — 2026-10-26
**Daily Goal mode** in Jiv Trade (🎯 Daily Goal tab, also reachable from Ask Jiv). You set a daily ₹ target and a max loss. Jiv builds a plan of at most N setups, you approve it with **one real click**, and Jiv runs only that plan. PAPER is the default. A target is a discipline tool, not a promise. This is not investment advice.

### Added
- **Setup card** (`shared/trading/dailyGoal.js`, `main/trading/goal.js`, `renderer/trading/goal.js`):
  - Inputs: target ₹ (default 1000), max loss ₹ (default 500, must be ≤ target, optionally tied to the Discipline Lock), capital, max trades (default 3), universe (Smallcap 250 / Midcap 150 / watchlist) and product (MIS/CNC). Settings are locked while a plan is running.
  - **Feasibility:** target as a % of capital, ₹ per trade, the breakeven win rate from reward:risk after charges, and a warning above 0.5 %/day.
- **Morning plan**, auto-built about 09:08–09:14 IST or on demand:
  - Draws on the pre-open analyser, the setup generator, risk badges, Event Radar (stocks with results that day are skipped), liquidity and spread.
  - Sized so Σ stop-loss ≤ max loss and Σ target ≈ goal, with charges included. When the goal can't be reached within your limits, Jiv says so and sizes to your risk.
  - Each trade shows entry, SL, T1, T2, qty, capital, ₹ at target and ₹ at stop after charges, and the reasons.
- **One approval:**
  - It must come from a real user input event (isTrusted plus recent real input). The approval is bound to the plan id, a content hash and a one-time nonce, and expires.
  - LIVE also needs the live confirm dialog.
  - The AI/chat can never approve. "approve the plan" in Ask Jiv only opens the tab.
- **Autonomous run** of only the approved trades:
  - Entry on trigger, then the broker SL immediately. Half books at T1, the SL on the rest trails from cost, and the rest exits at T2.
  - **Goal lock:** net (realised + open, after charges) ≥ target → exit all Daily Goal trades and stop.
  - **Loss lock:** net ≤ −max loss → exit all, plus the Discipline Lock.
  - No new entries after 14:30. MIS is squared off at 15:15.
  - RiskGuard, ≤3 orders/s, the kill switch and the audit log apply to every order. "Stop for today" needs a real click.
- **Practice streak (PAPER):** days, target days, loss days, net, win rate, average slippage and expectancy.
  - A banner asks for ≥20 paper days with positive net before going live.
  - LIVE asks for an extra typed phrase (`I ACCEPT DAILY GOAL RISK`) while that is not met. This is a warning, not a hard block.
- **Test on past data:** last N days on Kite daily candles (live), or DEMO synthetic candles otherwise, clearly labelled.
  - Reports days that hit the target / hit the loss limit / neither, net, max drawdown and an equity curve.
  - Honest caveats: daily bars, the stop is assumed to hit first, slippage is modelled, the event filter can't be replayed, and past results don't guarantee anything.

### Fixed
- Planner: a fill that arrives before `place()` returns (instant paper fills, fast Kite postbacks) is buffered and replayed, so it is no longer lost.
- Planner: a rate-limited entry is re-armed, and a rate-limited SL/target is retried first on the next tick, never dropped.
- Header: on screens < 1600 px, Rules and Tomorrow move into **More ▾** so every tab fits.

### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

### Tests
- `tests/unit/v07_goal.test.js` (25 tests) covers:
  - sizing, feasibility and the goal/loss locks
  - no extra trades, 14:30/15:15 timing and approval binding (untrusted, stale, reused, expired, live phrase)
  - streak stats and the backtest on `tests/fixtures/v07/daily_candles.json` (no look-ahead)
  - a full paper wiring run
- The smoke adds Daily Goal screenshots 28–31.

## 0.6.0 — 2026-10-26
Trader "Pro" features, chosen from research across Zerodha, Upstox, Angel One, Groww, Dhan, Fyers, 5paisa, Sensibull, Opstra, Streak, TradingView, Tickertape, Screener and trader forums. Paper mode is still the default. The AI still only proposes trades. These are data flags and ideas, not investment or tax advice.

### Added (Trading window → **Pro ▾** menu)
- **Discipline Lock** (`shared/trading/discipline.js`; Pro ▸ Discipline Lock; 🛡 pill in the header):
  - **Limits:** daily max loss, a daily profit target, max trades per day, a cool-down after N losses, a revenge-trade window, and a profit-lock trail (start ₹ plus allowed giveback %).
  - **Frozen after 09:15 IST:** limits can only be tightened until the next session. A limit counts only after net MTM, after estimated charges, stays past it for 5 s.
  - **On a breach:** Jiv disarms rules and plans, cancels open orders, squares off with market protection (paced at ≤3 orders/s), and blocks new entries until the next trading day (weekends and NSE holidays are skipped). Exits stay allowed. Lock history is kept and audited.
  - **Order-window checks:** an averaging-down warning, plus a revenge-trade tag prompt (planned / revenge / FOMO / tip). Picking "revenge" cancels the order.
  - The UI states clearly that Jiv **cannot** switch on Zerodha's account kill switch, because Kite Connect has no API for it.
- **Reliable exits** (`shared/trading/trail.js`; Pro ▸ Exits & trailing SL; red **EXIT ALL** button in the header, Shift+X, Ctrl+Alt+X):
  - **Exit All** cancels every open order and squares off every position. It needs a real click or key press. There is an opt-in setting to skip the confirm dialog; LIVE mode still asks the system confirm.
  - **SL-limit not-filled guard:** an SL order still open N s after its trigger is converted to MARKET once.
  - **Local trailing SL** by points, % or ATR. It modifies the real broker SL, ratchets only in your favour, uses a min step, and stops at the cap of about 25 modifications per order. It only trails while Jiv is open.
  - **GTT triggered-but-rejected detection:** a Windows notification, then one-click "Retry at market" or Dismiss. A paper demo rejection is included.
- **Event Radar** (`shared/trading/radar.js`; Pro ▸ Event Radar):
  - Shows results, board meetings, corporate actions, bulk/block deals, insider (PIT), SAST and pledge filings for the watchlist and holdings.
  - Category chips, a text filter and a link to each source.
  - Optional AI summary that sends only the public filing text.
  - Windows notifications. Optional **Telegram alerts** (`shared/trading/telegram.js`) are outbound only, through your own bot: the token is stored encrypted with safeStorage, only a mask is shown, it is never logged or sent to the AI, and nothing is ever read from Telegram.
- **Workspace & screens** (`shared/trading/layout.js`; Pro ▸ Workspace & screens):
  - Pop-out windows for chart, option chain, positions, depth, OI Pro, radar and pulse.
  - Layouts are saved per monitor arrangement and restored with a clamp to the primary display.
  - Opt-in global hotkeys (Ctrl+Alt+T/C/O/P/D/X/K).
  - All windows share one tick feed.
  - RAM/CPU meter and a low-RAM mode.
- **Smallcap Risk Badge + Tip check** (`shared/trading/riskBadge.js`; badges in the watchlist, order window, stock drawer and Ask Jiv idea cards; Pro ▸ Tip check):
  - The badge score combines ASM/GSM, price band, liquidity, spread, volatility, gaps, delivery %, pledge % and pump-like moves.
  - Tip check reads a pasted WhatsApp/Telegram/X tip locally. It extracts the symbols and levels, flags red-flag claims, and shows the SEBI warning.
  - Labelled "Data flags, not advice".
- **OI Pro** (`shared/trading/oiPro.js`; Pro ▸ OI Pro):
  - Per-strike OI and OI change bars (OI profile).
  - Intraday CE/PE OI-change and PCR trend chart.
  - PCR of OI change, max-OI support/resistance, participant-wise OI (NSE file), and OI spike alerts.
- **Ledger & tax P&L** (`shared/trading/ledger.js`; Pro ▸ Ledger & tax P&L):
  - **Import:** Zerodha Console tradebook, P&L and ledger CSVs (auto-detected; bad rows skipped).
  - **FY tax P&L:** intraday is speculative, delivery is STCG 20% / LTCG 12.5% above ₹1.25 L, and F&O counts as non-speculative business. It covers charges, set-off and carry-forward, with no grandfathering.
  - **Analysis:** tax-loss harvesting ideas, a slippage report (expected vs filled), and a weekday × time-of-day P&L heatmap.
  - **Records:** per-stock timeline (bonus, split, dividend) with intent tags, and CSV export.
  - Labelled "Not tax advice".
- **Market Pulse** (`shared/trading/pulse.js`; Pro ▸ Market Pulse):
  - Sector heatmap and RRG-style rotation quadrants.
  - FII/DII provisional flows.
  - "Why is it moving?" matches watchlist moves to filings and news.
  - **Paper bar replay** (step bars and practise buy/sell with simulated fills; nothing is sent to the broker).

### Changed
- `riskGuard` has a `pre` hook, used by the Discipline Lock to block entries but never exits.
- `paperBroker` and the executor support `modify` (trailing and SL→MARKET), with Kite modify in live mode.
- The header folds Scanner, Journal and Tools into More on windows narrower than 1600 px, so Pro, More, EXIT ALL and the kill switch always stay visible.

### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

### Tests
- `tests/unit/v06_pro.test.js` and `v06_wiring.test.js` add 26 tests (214 total). They cover:
  - discipline rules, the lock and the hook
  - trailing SL maths and mocked broker modify
  - the SL guard and GTT rejection
  - the risk score and tip parser
  - OI maths and the participant OI file
  - CSV import and tax fixtures
  - radar parsing, layout restore and Exit All trust
  - Telegram: outbound only, never accepts inbound commands, token never leaked
- The trading smoke visits every Pro view and saves screenshots `20-discipline` … `27-pulse`.

### Limitations
- The Discipline Lock works inside Jiv only, because there is no Kite kill-switch API.
- Trailing SL and the SL guard run only while Jiv is open; the broker SL stays as the backstop.
- `market_protection` on modify is not verified against live Kite.
- NSE/BSE endpoints are unofficial, so they may be delayed or rate-limited. Pledge data can be missing.
- Not tested against a real Kite account or a real Telegram bot.
- Screenshots use demo data.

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

### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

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

### Deferred (same request thread, not in this PR)
- **Merge bottom chat bar into the side Jiv bot** (user t89u): click-mascot side panel, resize WebContentsView bounds, collapse to free bottom space. Kept out of this PR so download/controls land safely under the one-push rule; follow-up branch planned.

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
