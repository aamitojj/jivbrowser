# Jiv Browser (v0.11.0)

Jiv Browser is a light, Chrome-style Electron browser for Windows with an AI chat dock that stays at the bottom of the window. It does four main jobs:

- **Fills visa application forms for you to review.** It never submits, signs or pays; you do that yourself.
- **Reads your documents.** It handles PDF, DOCX, images with OCR and passport MRZ, TXT, CSV, JSON and YAML.
- **Builds your applicant profile.** It can import a details file written by any AI, or interview you. You review everything before it's saved.
- **Updates itself in three ways.** Each one is verified, and the assistant can help.

The product was renamed from "Visa AI Browser" (v0.1). Data from v0.1 is copied over on first start.

## What's new in v0.11.0: faster Jiv Trade orders and exits
Exits and cancels no longer wait in line. On a local mock Kite with 20–60 ms round trips, these are the median times:

| Action | Before | Now |
|---|---|---|
| Exit All (5 positions with 3 stop-losses) | 3.2 s | 0.15 s |
| Cancel All (6 orders) | 1.26 s | 0.10 s |
| An order queued for the open | first tick after 09:15, typically 0.35–1 s | sent at 09:15:00.000, acknowledged about 36 ms later |
| Modify | cancel + new order (0.13 s) | 37 ms |
| Cancel | 86 ms | 36 ms |

The full table is in `docs/trade-latency-v0.11.0.md`.

- **Exit a position in one click.** Positions ▸ **Exit**: Jiv cancels that symbol's open stop-loss first, then squares off.
  - Tick several rows and press **X**, or press **Shift+X** to exit everything.
  - **Cancel all orders** is a panic button next to them.
- **Modify** open orders in Orders: price, trigger and qty.
- **See every order's fate at once.** A small blotter at the bottom left shows *sending… → placed in 84 ms → filled @ ₹…* (or the rejection in plain words). The Positions tab moves with live ticks.
- **Queue for 09:15.** When the market is closed, the order window offers **⏰ Queue for 09:15**. Jiv sends the order at 09:15:00.000 by internet time. Keep Jiv running.
- **Settings ▸ Fast trading:**
  - **One-click trading:** off by default, this session only, and turning it on asks for confirmation.
  - **Exit as** MARKET with protection or LIMIT x% through the price.
  - **Exit speed:** up to 8 orders/sec.
  - Connection and clock status.
- **Rules you must follow with Zerodha (from 1 April 2026):**
  - Kite Connect accepts API orders only from your whitelisted **static IP** (developer dashboard → Profile → IP Whitelist).
  - At most **10 orders per second**; Jiv caps at 8.
  - Market and SL-M orders need **market protection**; Jiv always sends it.
  - At most 25 modifications per order.
- **Safety stays the same:** PAPER is the default, LIVE needs the typed phrase every session, and every order passes your limits, the kill switch and Discipline Lock.
- **Limits:** the speed numbers come from a local mock. Real Zerodha latency depends on your network and their servers; the round trip to Zerodha is the floor and cannot be removed.

## What's new in v0.10.0: Jiv Search (search + summary, no AI)
Jiv Search searches the web, reads the top pages and shows a short **summary** made from the pages' own sentences. Each sentence has a numbered link (**[1]**, **[2]**…) to its source. Below that are **key points**, the **sources**, **related searches** and the normal list of results. It runs on your PC with **no AI and no key**, and it works in Normal mode.

- **How to use it:** type **`?` + your question** in the address bar, or press **Alt+Enter**, or pick the **🔎 Jiv Search** suggestion row. On the new-tab page, press the **🔎 Jiv Search** button next to the search box. In the Jiv panel, type **`search: …`** or press **🔎 Jiv Search**. Or open `jiv://search?q=…`.
- **Default search:** stays your normal search engine. To make typed searches use Jiv Search, go to **Settings → Jiv Search**.
- **How the summary is made:** sentences are scored on this device. A sentence scores higher when it matches your words well (BM25), when it is central among the sources (TextRank), and when it contains numbers, dates or a definition. Near-identical sentences from different sources are merged into one line that cites every source. If the search source gives a quick answer, it is shown first.
- **Where results come from:** free sources, tried in this order: DuckDuckGo, DuckDuckGo Lite, Bing, then Wikipedia's search. If you prefer, you can add a Brave Search, Tavily or Serper API key in **Settings → Jiv Search**. Keys are stored encrypted and are never shown again.
- **Safety and privacy:**
  - Searches use a separate, in-memory session, so none of your browsing cookies are sent.
  - Requests are GET only, with timeouts and size limits, and at most 8 pages are read.
  - Private and local network addresses are never fetched.
  - Page text is treated as untrusted. It is shown as plain text only, and sentences that look like instructions to a bot are dropped.
  - A source that asks for a human check is never solved or retried. Jiv moves on to the next source, or offers your normal search engine.
  - Answers are cached in memory for 30 minutes. Search history is **off** by default; when on, it is stored encrypted, and it is never kept in Incognito.
- **Limits:**
  - The summary is extractive: it quotes sentences and does not reason or combine facts. Check the sources.
  - Pages that need JavaScript to show their text, or sit behind a login, give little or no text.
  - The free sources can limit automated requests from some networks, such as data-centre IPs. On those networks Jiv falls back to Wikipedia or your normal engine.
  - Results are in English.

## Also new in v0.10.0: Tor windows
Press **Ctrl+Alt+N** (or ⋮ → **New Tor window**) to open a purple **Tor window**. Everything in it goes through the Tor network using the official Tor program that ships with Jiv, so sites see a Tor exit relay instead of your IP address, and `.onion` sites work.

- The 🧅 badge shows "Connecting to Tor… n%" until Tor is ready. Click it for the status page (circuit and exit country).
- **New identity** (toolbar ⟳ or the status page) closes all tabs, clears cookies and site data and asks Tor for new circuits.
- Tor windows keep no history, passwords or downloads list; extensions, AI and Jiv Search are off; camera, microphone, location and notifications are denied; WebRTC can't bypass Tor; the clock says UTC and the page size is rounded (letterboxing).
- If Tor is blocked where you are, pick a bridge in **Settings → Tor windows** (obfs4, Snowflake, meek, or your own bridge lines).
- Normal and Incognito windows never use Tor.

**Not as strong as Tor Browser.** Jiv is built on Chromium, not Tor Browser, so sites can fingerprint it more easily and it lacks Tor Browser's security levels and review. If your safety depends on staying anonymous, use Tor Browser from torproject.org.

Bundled Tor: Tor expert bundle 16.0.1 (tor 0.4.9.x) from https://dist.torproject.org/torbrowser/16.0.1/, SHA-256-pinned in `src/shared/torConfig.js` and fetched at build time by `scripts/fetch-tor.js`.

## What's new in v0.9.0: Jiv ITR (Indian income-tax return assistant)

Jiv ITR helps you prepare your income-tax return for **AY 2026-27** (income of FY 2025-26, under the Income-tax Act, 1961). It is an assistant, not a Chartered Accountant. You stay responsible for what you file.

- **Where to find it:** `jiv://itr`, the **🧾 ITR** button in the side panel, typing "fill my ITR" in the chat, or **Settings → Income tax (ITR)**.
- **Guided questions** about salary (Form 16), house property, other income, capital gains, presumptive business income, deductions and taxes paid. They work in Normal mode with no AI. Answers are stored encrypted on this device, per assessment year, and follow the PIN lock. PAN, Aadhaar and bank numbers are masked on screen, never typed into the portal and never sent to AI.
- **Recommendation:** suggests ITR-1, 2, 3 or 4 with the reason, and shows an old-vs-new regime comparison line by line. Figures come from a versioned rules file with an official source for every number (`docs/itr/RESEARCH-AY2026-27.md`). Interest u/s 234A/B/C, carry-forward of losses and a few other items are **not** computed, and Jiv says so.
- **Filling the portal:** log in to incometax.gov.in yourself and open a section of your return. Switch to AI-assisted mode (filling a page needs it; ITR calls no AI service), then press 🧾 ITR. Jiv fills only empty, editable boxes whose label matches exactly one field. It never overwrites a value the portal prefilled; it tells you the difference instead. It reports what it filled, what it skipped and what needs you.
- **Hard limits:** Jiv never logs in, never handles passwords, OTPs or EVC, and never types PAN, Aadhaar or bank details. It never clicks Submit, Proceed to verification, e-Verify or Pay, and never solves CAPTCHAs.
- **Rule changes:** "Check for tax-rule updates" compares two official incometax.gov.in pages with what Jiv verified. It also runs automatically at most once a day when Jiv ITR opens, and you can turn that off. If something relevant changed, Jiv shows it with links and refuses to compute or fill the affected items until an app update ships checked rules. Fetched pages never change Jiv's numbers. The check is keyword-based and can miss a change.
- **Not verified:** the real e-Filing pages sit behind login and were **not** tested. The field labels follow the official form text, and filling was tested only on local imitation pages. The time limit for updated returns (ITR-U) and the portal's terms of use were not confirmed. See the research notes for the full list.

## Also in v0.9.0 (prepared as v0.8.2, never released separately): two-finger swipe Back/Forward, and no demo in Jiv Trade

- **Touchpad swipe:** two fingers right goes Back, two fingers left goes Forward. It is on by default and can be turned off under Settings → Gestures. It only acts when the page cannot scroll further sideways, and never while zooming, typing or selecting text. A sideways-tilting mouse wheel sends the same signal. Not yet tested on a real Windows touchpad.
- **Jiv Trade:** no more demo stocks, prices or sample data. Until you connect Zerodha Kite you see honest "Not connected" or "unavailable" states. Paper mode, live safeguards and your saved data are unchanged.

## What's new in v0.8.1: faster downloads (opt-in) and clearer page errors

**To turn on faster downloads:**
1. Open **Settings → Downloads**.
2. Turn on **Parallel downloads**.
3. Set **Connections per download** to **6**.
4. Click **Restart now**.

Settings then shows "On in this session: up to 6 connections…".

**What to expect:**
- Local test (Linux, 127.0.0.1 server limited to about 2 MiB/s per connection, 64 MiB file, hash verified): 32.2 s with it off, 5.3 s with 6 connections.
- A server that doesn't support byte ranges gave no gain (32.1 s).
- Real-world speed is **not guaranteed**. There is no gain on servers without ranges, and none when your internet line is the bottleneck. Some servers throttle many connections.
- The setting stays off unless you turn it on.

**Page errors:** a failed page now shows the real error (for example "Site address not found – ERR_NAME_NOT_RESOLVED") with Reload, Back and, for https pages, Open in another browser. Nothing runs until you click. Certificate checks are unchanged. Install 0.8.1 manually: auto-update from the private repository is unconfirmed and the installer is unsigned, so SmartScreen may warn.

## What's new in v0.7.5: "this site thinks you're a bot" on US visa sites
- The US visa sites (ceac.state.gov, travel.state.gov, usvisascheduling.com) use Cloudflare bot protection. Regular Chrome gets the same "Just a moment… / Verify you are human" page on the same network, so the network (VPN, office or data-centre IP) is usually what triggers it.
- Jiv now looks exactly like a standard Chromium browser on the wire. It sends the reduced user agent `… Chrome/<major>.0.0.0 Safari/537.36`, with no extra `JivBrowser` token and no full build number. The `Sec-CH-UA` hints come first, as in Chromium, and `Accept-Language` matches your language list. The brand is still "Chromium" and never "Google Chrome".
- **Fixed: Cloudflare's "Verify you are human" check repeating in a loop.** The check box runs in a frame from challenges.cloudflare.com. In 0.7.4 that frame (and service workers) sent a different user agent (`… Electron/45.0.0`) than the page, so the clearance you earned by ticking the box did not stick. Now every frame and worker sends the same user agent. Jiv also no longer blocks the check frame's cookies (even with **Block third-party cookies** on), never lets the ad blocker touch it, and runs none of its own scripts inside it. If the box still appears once, tick it yourself; it should then stay ticked. Don't clear cookies for the site, and turn off any VPN.
- On the US visa portals (`*.state.gov`, `usvisascheduling.com`, `ais.usvisa-info.com`, `ustraveldocs.com`), Jiv no longer reads the page by itself when it loads. The Agent, **Fill form** and the slot watcher run there only when you start them.
- When a site shows a bot check or block page, a banner explains what to do: **Reload**, **Turn off ad blocker for this site**, turn off VPN/proxy or extensions, or **Open this page in Chrome/Edge**. If Cloudflare shows a "Verify you are human" box, tick it yourself. Jiv never solves captchas or tries to get around these checks.

## What's new in v0.7.4: Sign in with Google, and import passwords
### Sign in to Google websites
- **Settings → You and Jiv → Google account** (at the top, like Chrome's "You and Google") and **⋮ → Sign in with Google…** open Google's own sign-in page in a normal tab. When you're signed in, the card says **Signed in to Google** with **Manage your Google Account** and **Sign out**.
- This signs you in to **Google websites only** (Gmail, YouTube, Drive…). It does **not** sync Chrome bookmarks, passwords, history or extensions; use **Import** for those.
- Jiv presents itself honestly as a Chromium-based browser: a Chrome-compatible user agent with no "Electron" token (since 0.7.5 the standard reduced Chromium UA, without the `JivBrowser` token), `Sec-CH-UA` client hints that match the bundled Chromium (brand "Chromium", never "Google Chrome"), JavaScript on, no automation flags, no remote debugging, and Google's sign-in cookies allowed even when you block third-party cookies.
- **Google may still block sign-in** ("This browser or app may not be secure"). Google blocks browsers built on embedded frameworks, and Jiv is built on Electron. That's Google's decision. Jiv does **not** try to get around it (no captcha or 2FA bypass, no fake sign-in pages). If Google blocks you, a banner offers **Try again** (Jiv first clears only the accounts.google.com cookies where Google stores the rejection), **Sign in with a passkey**, or using the **"Sign in with Google"** button on individual sites.
- Jiv only checks **whether** Google's sign-in cookies (SAPISID / SID) exist. It never reads their values. **Sign out** (after you confirm) removes google.com and youtube.com cookies only.
- The Jiv Agent is never allowed to open or act on accounts.google.com.

### Import passwords from Chrome, Edge or Firefox
- **Settings → Autofill and passwords → Import passwords** (or **⋮ → Passwords → Import passwords…**). Step-by-step export instructions are built in for each browser.
- Jiv reads the CSV file in the main process and shows a **review**: counts of new, already-saved, conflicting and skipped rows, with **passwords always masked**. For each conflict you choose **Keep existing** or **Replace with imported**. Skipped rows give the reason (for example Android app entries, non-web addresses, missing password).
- Nothing is saved until you click **Save**. Passwords go only into Jiv's encrypted password store and are only ever filled into the website they belong to. The Jiv Agent and AI can never read them.
- Afterwards Jiv explains that the CSV still holds your passwords in plain text and offers **Delete the CSV file**, which overwrites the file and then deletes it. It only does this when you click the button.

## What's new in v0.7.3: use several AIs together (AI backup list)
- Save keys for several AIs in **Settings → 🤖 Connect AI**, for example the free tiers of **Gemini, Groq, Mistral and OpenRouter**. They form your **🔁 AI backup list**.
- Jiv uses the first AI that is free. When that AI reaches its limit (or has an error), Jiv switches to the next one by itself and tells you, for example "🔁 Gemini hit its limit, now using Groq." When the first AI is free again, Jiv goes back to it.
- Each row shows **OK**, **Limit reached – retry at HH:MM**, **Key problem** or **Error**. You can switch an AI off, change the order with ▲ ▼ or by dragging, or press **🧪 Test all**.
- The default order is Gemini → Groq → Mistral → OpenRouter → other cloud AIs → local AI last.
- **Spread usage (take turns)** is optional and off by default. It shares requests between your cloud AIs so each free limit lasts longer.
- Jiv never switches in the middle of an answer. A 401/403 key problem is skipped until you fix the key and press **Test**. Each AI only ever receives its own key.
- **Gemini keys:** since 2026 Google only accepts Gemini keys that are restricted to the Gemini API, or the new `AQ.` keys ([Google docs](https://ai.google.dev/gemini-api/docs/api-key)). If **Test** says the key was blocked, go to AI Studio → API keys → **Add restrictions** → **Restrict to Gemini API only**, or create a new key.

## What's new in v0.7.2: Connect AI (API key or free local AI)
- **Settings → 🤖 Connect AI** is now at the top. You can also open it from **▾ → 🤖 Connect AI**, the AI status in the chat panel, or the **🤖 AI** pill in Jiv Trade.
- **Use an API key:**
  1. Click a tile: OpenAI, Anthropic, Gemini, xAI, DeepSeek, Groq, OpenRouter, Mistral or Custom.
  2. Click **Get API key ↗** to open that provider's key page.
  3. Paste the key. The models load by themselves.
  4. Pick a model and click **Save & test**.
- **Use a free local AI:**
  1. Install [Ollama](https://ollama.com/download).
  2. Click **💡 Recommend & install local AI**. Jiv checks your RAM and graphics card and suggests a model, for example `qwen3.5:4b` for 8 GB or `gemma4:12b` for 16 GB with an 8 GB+ graphics card.
  3. Click **Install & use**.
- Keys are stored encrypted on this PC (safeStorage / DPAPI). They are never logged, never sent to any AI, and never shown again.

## What's new in v0.7.1: easy to open Jiv Trade, and Connect Zerodha
### How to open Jiv Trade
- Click **📈 Trade** in the top toolbar (next to 🤖 Agent).
- Or right-click anywhere on a page (plain page, link, selected text, text box or image) and choose **📈 Open Jiv Trade**.
- Or use **▾ → 📈 Jiv Trade**, or press **Ctrl+Shift+Y**.

### How to connect your Zerodha account
You can do this in the browser's **Settings → Zerodha (Kite Connect)**, or inside Jiv Trade. There you can click the **🔑 Connect Zerodha** pill in the top bar, click the **Connect Zerodha** banner on the Dashboard, or use **Settings**. It is the same card in all three places.
1. Sign up at <https://developers.kite.trade> with your Zerodha login and create a **Kite Connect** app. It is a paid plan, needed for live data and orders.
2. Set the app's **Redirect URL** to `http://127.0.0.1:5010/kite/callback`. Use the **Copy** button next to it.
3. Click **Get my public IP**, then **Copy**. Register this as your **static IP** in the Kite developer console (SEBI rule for API orders).
4. Paste the **API key** and **API secret**, then click **Save keys** and **Connect / Login with Kite**.
5. Click **Test connection**. You should see your name and available margin, or a plain-language reason why it failed.

The status line shows **Not set**, **Keys saved**, **Connected as <name> until ~06:00 IST** or **Session expired**. Kite logins end every day at about 06:00 IST, so connect again each morning. **Disconnect** logs out and keeps your keys. **Remove keys** deletes them.

About your keys:
- The key and secret go from the screen to the main process only. They are stored encrypted (Windows DPAPI via Electron safeStorage).
- They are never shown again: you only see a mask like `abc…12`.
- They are never logged and never sent to any AI.
- Jiv still starts in **PAPER** mode. LIVE needs the toggle plus a typed confirmation, and every order needs your click.

## What's new in v0.7.0: Daily Goal mode
Open **Jiv Trade → 🎯 Daily Goal**, or type "daily goal" in Ask Jiv. It is PAPER by default.
1. **Set your rules:** a daily target (e.g. ₹1,000), max loss (≤ target), capital, max trades (3), stocks (Smallcap 250 / Midcap 150 / your watchlist) and MIS/CNC. Jiv tells you honestly whether the target is realistic: % of capital, breakeven win rate, and a warning above 0.5 %/day.
2. **Morning plan** (about 09:08–09:14, or "Build today's plan"): at most N setups from the pre-open, setups, risk badges, Event Radar (no results-day stocks) and liquidity. They are sized so all stops together stay ≤ your max loss. Each one shows entry, SL, T1, T2, qty and ₹ at target / at stop after charges, plus why. If the goal isn't reachable within your limits, Jiv says so.
3. **One click approves the plan.** Jiv then trades only those setups: SL at the broker right after entry, half booked at T1, trailing SL, exit at T2.
   - It stops for the day when net ≥ target (goal lock) or net ≤ −max loss (loss lock plus Discipline Lock).
   - No entries after 14:30. MIS is squared off at 15:15.
   - The AI can never approve.
4. **Practice streak:** run ≥ 20 PAPER days with positive net before going live. Live asks for an extra typed confirmation until then.
5. **Test on past data:** see how your rules would have done over the last N days (Kite candles when connected, otherwise DEMO data, clearly labelled), with caveats.

A target is a discipline tool, not a promise. Most days won't hit it exactly. This is not investment advice.

## What's new in v0.6.0: Pro tools for traders
Open the Trading window and use the **Pro ▾** menu. Everything works in PAPER mode with demo data. Live trading still needs the live toggle plus a typed confirmation, and every order still needs your click.

| Feature | Where | What it does |
|---|---|---|
| Discipline Lock | Pro ▸ Discipline Lock, 🛡 header pill | <ul><li>Sets a daily loss limit, a profit target, max trades, a cool-down and a profit-lock trail.</li><li>After 09:15 IST limits can only be tightened.</li><li>A 5 s breach cancels orders, squares off and locks new entries until the next session.</li><li>Warns about averaging down and asks you to tag possible revenge trades.</li><li>Jiv can't switch on Zerodha's own kill switch (no API).</li></ul> |
| Reliable exits | Header **EXIT ALL**, Shift+X, Pro ▸ Exits | <ul><li>Exit All on one key (with an optional no-confirm setting).</li><li>Converts an SL-limit order that didn't fill to MARKET.</li><li>Trailing SL that modifies your real broker SL, only while Jiv is open.</li><li>Alerts you when a GTT triggers but is rejected, with a retry button.</li></ul> |
| Event Radar | Pro ▸ Event Radar | <ul><li>Results, board meetings, corporate actions, bulk/block deals, insider, SAST and pledge filings for your stocks.</li><li>Category filters and source links.</li><li>Optional AI summary (public text only).</li><li>Windows notifications and optional outbound-only Telegram alerts.</li></ul> |
| Workspace | Pro ▸ Workspace & screens | <ul><li>Pop-out windows for multiple monitors.</li><li>Layouts saved per display setup.</li><li>Global hotkeys (Ctrl+Alt+…).</li><li>One shared tick feed, a RAM/CPU meter and a low-RAM mode.</li></ul> |
| Risk badge + Tip check | Watchlist, order window, stock drawer, Ask Jiv; Pro ▸ Tip check | <ul><li>Smallcap risk score from ASM/GSM, band, liquidity, pledge and pump patterns.</li><li>Paste a WhatsApp/Telegram tip to see its red flags and the SEBI warning.</li><li>Data flags, not advice.</li></ul> |
| OI Pro | Pro ▸ OI Pro | Per-strike OI change, OI profile, intraday OI/PCR chart, participant-wise OI and spike alerts. |
| Ledger & tax P&L | Pro ▸ Ledger & tax P&L | <ul><li>Import Zerodha Console CSVs.</li><li>FY tax P&L (STCG 20%, LTCG 12.5% over ₹1.25 L, speculative, F&O).</li><li>Tax-loss harvesting, slippage report, time-of-day heatmap, intent tags, timeline and CSV export.</li><li>Not tax advice.</li></ul> |
| Market Pulse | Pro ▸ Market Pulse | Sector heatmap and rotation, FII/DII flows, "why is it moving?", and paper bar replay. |

**Limitations**
- Trailing SL and the lock run only while Jiv is open, and only inside Jiv.
- NSE endpoints are unofficial.
- Not tested with a real Kite account or a real Telegram bot.

See CHANGELOG for details.

## What's new in v0.5.0: Trading (Zerodha Kite) and Stock Intelligence
> **Ideas, not investment advice.** Trading involves risk of loss. Everything starts in **paper mode** (simulated orders, live-style demo data). Jiv is not a SEBI-registered adviser.

Open it from **Jiv menu → Trading (Zerodha)**, or go to **Settings → Trading (Zerodha) → 📈 Open Trading window**. The window is sandboxed and uses a clean, Kite-inspired layout. The styling is original: no Zerodha logos or assets are used, and Jiv Trade is not affiliated with Zerodha. It has a light theme with a dark toggle (◐).

- **Header:** tabs, a **PAPER/LIVE** badge, market status and an always-visible **KILL SWITCH**.
- **Left watchlist:** NIFTY 50 and GIFT Nifty cues, search-to-add, multiple lists (tabs, double-click to rename, up to 100 symbols each) and a virtualised list with LTP/change % flash. Hover a row for **B / S / depth / chart / info / remove**.
- **Order window:** Buy (blue) or Sell (orange), Intraday MIS / Longterm CNC, Market / Limit / SL / SL-M, qty, price, trigger and optional stop-loss/target. A stop-loss or target arms a bracket plan (GTT OCO for CNC, local OCO for MIS). It shows the live **margin required** (Kite `POST /margins/orders`; estimated in paper mode) and charges.
- **Stock detail drawer** (click a symbol, `i` or Enter) shows:
  - price, OHLC, VWAP and prev close
  - day, 52-week and circuit range bars, upper/lower circuit
  - volume vs the 20-day average and delivery %
  - 5-level depth with an imbalance analysis
  - **fundamentals** (market cap, free float, P/E, sector/industry, face value, from NSE's public quote API; skipped gracefully if blocked)
  - events, news with sentiment, a technical summary and a suggested setup (→ order, rule or planner)
- **💬 Ask Jiv** (Trading tab and the main chat dock):
  - Ask "what should I buy today?" to get plain-language ideas: entry, stop-loss, targets, qty, capital, and profit/loss after charges.
  - Type orders like "buy 10 INFY at 1450 sl 1420 target 1500", "place idea 1" or "execute these" to get an order ticket.
  - Nothing is sent until you click **Confirm** or type "confirm". Tickets expire in 2 minutes. The AI can never confirm an order.
- **Status bar:** session, tick feed, p50/p95 latency and keyboard hints.

| Tab | What it does |
|---|---|
| **Dashboard** | Account/P&L/orders/automation cards, market overview (Nifty, GIFT Nifty, implied gap, AMO window), mini chart, top gainers and losers, Tomorrow summary, open positions |
| **Chart** | Candles (lightweight-charts) with EMA/VWAP/Supertrend/RSI/MACD |
| **Depth** | 5-level market depth (bid/ask imbalance, walls, spread, microprice) |
| **Orders / Positions / Holdings** | Order book (cancel), positions with Exit/Add and P&L after charges, holdings |
| **Rules** | Price-trigger rules with **depth AND/OR conditions**. Each rule fires once on an edge, then places a bracket-style entry, stop and target |
| **Planner** | Pre-market orders with a stop-loss. **Server mode**: AMO, then a GTT OCO after the fill. **Local mode**: sends on the first tick after 09:15:00 (NTP-corrected); the fill is not guaranteed |
| **Scanner** | Pre-open gap and imbalance scanner, plus post-close ideas, for **Nifty Smallcap 250 / Midcap 150** |
| **Tomorrow** | **Auto-built after 15:45 IST** (or on demand). It gives a next-day watchlist with bias and confidence, expected open from GIFT Nifty, ±1 ATR range, pivot/CPR, S1/S2, R1/R2, a trade plan and an event calendar (results, ex-dates). **→ Planner** sends a plan to the pre-market planner as a draft |
| **Journal / Tools** | Trade journal; Zerodha charges, position sizing, backtester |
| **More ▾** | Intelligence & Setup (news, sentiment, event risk, setup generator), AI Proposals, Option chain, Alerts, Audit log, Settings, About |

**Keyboard:**
- `B` / `S`: buy or sell the selected row
- `↑` / `↓`: select a row; `Enter` or `i`: open details
- `/`: search
- `1`–`9`: switch watchlist
- `Esc`: close

**Performance:**
- Ticks are processed in the main process and coalesced into IPC every 200 ms.
- The renderer batches DOM updates with requestAnimationFrame.
- The watchlist is virtualised.

**Public data used (unofficial; it may change or block):**
- NSE `api/marketStatus`: GIFT Nifty, indicative Nifty. The implied gap uses GIFT's % change because of the futures basis.
- NSE `api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData`: fundamentals, 52W, circuits, delivery.
- NSE/BSE announcements and Google News for news.

### Connecting Zerodha (Kite Connect)
1. Create an app at <https://developers.kite.trade> (Kite Connect costs **₹500/month**). Set the **redirect URL** to `http://127.0.0.1:5010/kite/callback`.
2. SEBI/exchange rules for API trading require a **static IP** to be registered for API order placement. Register the public IP of the PC running Jiv in the Kite developer console.
3. In **Settings → Zerodha (Kite Connect)** (or Jiv Trade → 🔑 Connect Zerodha / Settings), paste the API key and secret, then click **Save keys** → **Connect / Login with Kite** → **Test connection**. The access token expires every day at about 06:00 IST, so log in again each morning. See *How to connect your Zerodha account* above.

### Safety (enforced in code)
- The API key, secret and access token are **encrypted with safeStorage** (DPAPI on Windows). They are never logged, never shown to the renderer and **never sent to any AI**. All Kite calls are made from the **main process only**.
- **Paper mode is the default**, and the app always restarts in paper mode. Switching to LIVE needs the toggle, the typed phrase `I UNDERSTAND LIVE TRADING` and a confirmation dialog. In live mode, each manual or AI-approved order, armed plan and GTT asks again. Armed plans and rules need re-confirmation after a restart.
- A **risk guard** checks every order before it is sent. The checks are:
  - max order value (₹25,000), max qty (100), max orders per day (20) and max daily loss (₹2,000), all editable
  - optional allow-listed symbols
  - market hours and duplicate-order protection
  - SEBI's rate cap (<10 orders/s; Jiv allows 3/s)
  - the kill switch
- The **AI agent can only PROPOSE trades**. `place_order`, `modify_order` and `cancel_order` are blocked for the AI. The AI sees only headlines and public data (no credentials, no profile). Every proposal shows "proposed by AI" and needs your click.

### Limitations
- Not yet tested against a real Kite account. Logic is unit-tested with mocked transports, and the window is smoke-tested in paper mode.
- The NSE and BSE website endpoints (pre-open, announcements, indices) are unofficial, rate-limited and may change or block. Jiv is polite (cookie warm-up, about one request per second per host) and falls back to cached data.
- Local-mode plans and local OCO need Jiv to be running. Use server mode (AMO + GTT) if the PC may be off.
- News can be delayed. Sentiment is a heuristic lexicon, so read the headlines yourself.
- GTT supports CNC/NRML only, and triggers must be ≥0.25% from LTP. Buy-side (short) OCO is F&O only, so equity short plans are intraday/local.

## What's new in v0.4.0 — a full everyday browser
See [CHANGELOG.md](CHANGELOG.md) and `research/Browser_Guide.docx` for details.
- **Search engines:** DuckDuckGo (default), Google, Bing, Brave, Yahoo, Ecosia, Startpage, plus your own `%s` engines with keywords (type the keyword, then Space or Tab). Address-bar suggestions come from bookmarks, history and open tabs; remote suggestions are optional. The Jiv Agent's web search uses the same engine, with DuckDuckGo HTML as the fallback.
- **Bookmarks:** star button (Ctrl+D), bookmarks bar (Ctrl+Shift+B) with folders, a bookmark manager (`jiv://bookmarks`, Ctrl+Shift+O), and Netscape HTML import/export that works with every browser.
- **History** (`jiv://history`, Ctrl+H): search, delete entries, recently closed tabs, and clear browsing data by time range.
- **Downloads** (`jiv://downloads`, Ctrl+J) and a toolbar bubble: progress with speed/ETA, search and filters, pause/resume/cancel/retry, pause all / resume all, clear completed history, copy link, show in folder, and a simultaneous-download queue. Optional **Parallel downloads** (off by default) turns on Chromium’s native `ParallelDownloading` (HTTP Range multi-connection when the server allows it; restart required). Dangerous file types (.exe, .msi, .bat, …) stay `.unconfirmed` until Keep or Discard. Optional (off by default): keep awake while downloading (AC by default; battery is a separate opt-in), and keep downloading after closing the window via a tray icon (Quit always exits). Downloads already continue while Jiv is minimised. Nothing runs in real sleep/hibernate/off; lid-close may still sleep.
- **Keyboard shortcuts** (`jiv://settings/#shortcuts`): Chrome-like bindings including numpad zoom and mouse Back/Forward buttons. Searchable list; remapping not yet available.
- **Mouse gestures** (`jiv://settings/#gestures`): opt-in right-button drags (off by default) for Back/Forward/scroll/reload/close tab, with safe no-act zones (visa, Google sign-in, captchas, checkout, typing).
- **Incognito window** (Ctrl+Shift+N): a separate process with an in-memory session; no history, cookies or cache are saved; your Jiv profile is hidden from the agent unless you turn it on for that window; bookmarks are read-only.
- **Page tools:** find in page (Ctrl+F, F3), per-site zoom, print, full screen (F11), view source (Ctrl+U), developer tools (F12), reload and hard reload, save page, reader mode.
- **Tabs:** pin, mute, duplicate, reopen closed (Ctrl+Shift+T), drag to reorder, tab groups with names and colours, tab search (Ctrl+Shift+A), session restore, startup pages and a home button.
- **Also:** right-click menus for pages, links, images and text; spell check; Chromium's PDF viewer; per-site permissions (camera, mic, location, notifications, pop-ups…); pop-up blocker; clear browsing data and cookie settings.
- **Security:** HTTPS-first, warnings for look-alike domains of visa/government sites, and an encrypted password manager (safeStorage). Address autofill only after you turn it on.
- **Import** bookmarks and history from Chrome, Edge and Firefox. Set Jiv as your default browser. Chrome keyboard shortcuts. A `jiv://settings` page laid out like `chrome://settings`. The user agent reports the real Chromium version.
- **Optional, all off by default:** unpacked extensions, an EasyList/EasyPrivacy ad & tracker blocker (lists bundled), dark theme.

### Browser safety rules added in v0.4
- The Jiv Agent can never read, type, or receive a password. Page scans blank password values, the planner rejects password fields, saved passwords are only released to the matching origin by the password manager itself, and no IPC route exposes them to the AI.
- The agent does not read or act on `jiv://` pages, and each `jiv://` page can only call its own allow-listed channels.
- Incognito keeps your Jiv profile away from the agent unless you switch it on for that window.
- The ad blocker, extensions and address autofill are off until you turn them on.

## What's new in v0.3.1
See [CHANGELOG.md](CHANGELOG.md) for details.
- **The Jiv mascot shows in screenshots now, and they include the page.** The bot was always drawn above the page (it's its own transparent view on top of the tab). Screenshots came out blank because they captured only the UI layer: each tab and the bot are separate compositor surfaces. Screenshots now combine the UI, the tab and the bot, and the smoke test checks pixels to prove both are there.
- **Scanned PDFs are OCR'd offline.** Pages with no text layer are rendered with pdf.js and read with tesseract.js, in English or English + Hindi, with a progress bar. This works for chat attachments, document analysis and profile import.
- **Custom form controls are supported:**
  - select2, react-select, ARIA comboboxes and Angular Material `mat-select`;
  - calendar date pickers, split day/month/year fields, and typed dates in the format the page or portal expects.
- **Guided file uploads.** Jiv highlights the field and checks the type and size. You choose the file and approve each upload. Only then does Jiv put the file in the field, using Chromium's DevTools protocol (`DOM.setFileInputFiles`). Executables are never uploaded, every attempt is logged in the audit log, and nothing is submitted.
- **New look.**
  - A new app icon made from the Jiv logo is used for the exe, the installer, the shortcuts and the window/taskbar.
  - An animated 3D logo appears on the splash, the new-tab page, the toolbar and the About dialog. It stays still if you turn on reduced motion.
  - The mascot is restyled in the logo's teal.
  - There's an optional animated taskbar icon (off by default). Windows exe and shortcut icons can't be animated.

## What's new in v0.3 — US & Canada, slot finder, capture, Jiv Agent
- **US & Canada home.** Wizards and field maps for:
  - DS-160: page-by-page autofill, a reminder to note the Application ID, and a timeout warning. It never clicks Sign and Submit.
  - ESTA (not for Indian passports).
  - IRCC visitor visa, study and work permits, and Super Visa. It never submits or pays.
  - VFS India biometrics preparation, checklists and letter templates.
- **US visa slot finder (India).**
  - It only reads the calendar page you opened and logged into yourself. It's **off by default**, with a Terms of Use warning: the scheduling site prohibits bots and limits logins, and the US Mission in India cancelled about 2,000 bot-made appointments in March 2025.
  - The guided workspace includes DS-160 and scheduling links, date and city preferences, a live status panel, recent activity, and phone notification settings. It reads the calendar you load yourself; automatic site reload is disabled in production.
  - Compare dated official wait estimates by visa category and post; refresh only the public State Department table, preserving the last valid snapshot on error. Manually record unverified public sightings separately from private calendar observations. Filter earlier interviews, view candidate same-city OFC/interview pairs, and clear local history. Group capacity must be verified on the official portal. See [research notes](research/JIV_US_SLOT_FINDER_2026-12-25.md).
  - It stops on any captcha, "Access limitation" or account warning.
  - On a matching visible date you can get a notification and sound, the window comes to the front, and date selection remains entirely manual on the live portal. **You** verify availability and click confirm. Unverified city/type and unreadable calendars are not reported as matching slots.
  - It never auto-books, never solves captchas, and uses no hidden APIs, multiple accounts or proxies. An optional webhook or Telegram alert (encrypted token) carries no personal data.
- **Page capture & analysis.**
  - Full-page capture with the live values, including iframes and shadow DOM, built up into a multi-page application record.
  - AI analysis lists what's missing, what doesn't match and what needs checking.
  - Exports: PDF, PNG, MHTML, HTML, JSON, CSV, DOCX and XLSX, saved to a folder you choose (files are mode 600, never uploaded).
  - You can import a capture to re-fill a form.
- **Jiv Agent.**
  - A tool-calling agent with the animated Jiv mascot. Each step is shown live, and you can pause or stop it (Esc).
  - A guard layer enforces:
    - an allowlist, with look-alike sites blocked;
    - no submit, pay, sign or book;
    - no passwords, cards or OTPs;
    - approval before each use of a sensitive value;
    - redaction before anything goes to a cloud AI;
    - injection detection.
  - Also: an encrypted audit log and PIN auto-lock.
- **Research docs:** `research/US_Canada_Research.docx` and `research/Agent_Research.docx`. The other documents are updated too.

## What's new in v0.2
- **Chrome-like UI.** A light theme with:
  - a tab strip
  - a rounded omnibox with an official-domain badge
  - subtle shadows and smooth animations
  - a compact bottom chat dock that you can collapse and resize, but that's always present
- **Updates.**
  - **(a) From a feed.** Uses electron-updater with GitHub Releases or a generic HTTPS URL. It checks on launch and asks you before downloading or installing.
  - **(b) From a file.** You pick an installer, and it's verified before it can run. Verification accepts:
    - an Ed25519 `.sig.json` signature
    - the SHA-512 listed in the feed
    - a checksum you paste in
  - **(c) Reinstall.** A per-user NSIS installer installs over the top and keeps `%APPDATA%\Jiv Browser`.
  - **AI help.** The assistant can check for updates, read the release notes and show the buttons. It can't install anything by itself, change the app's code, or bypass verification.
- **File analysis in chat.**
  - Attach files or drag them onto the dock.
  - Extraction runs in a sandboxed utility process, using pdf.js, mammoth, tesseract.js (offline English model) and parsers for CSV, JSON and YAML.
  - File content goes to a cloud AI only after you click "Allow once".
- **Import details from any AI.** The input can be any shape (JSON, YAML, CSV, TXT, DOCX or PDF). The import process:
  1. normalises the details into the 9-group profile schema
  2. optionally runs an AI clean-up, with its output checked against the schema
  3. shows a review screen
  4. saves the reviewed result, encrypted
- **Self-collection.**
  - Passport OCR with MRZ check-digit validation.
  - Data from bank statements, previous visas and itineraries.
  - "Let the assistant ask me" interviews you for missing fields.
- **More capabilities.**
  - Automatic rescan after a confirmed "Next".
  - Per-portal templates that store mappings, not values.
  - "Look at the page", which sends a screenshot to a vision model.
  - Page translation.
  - A document checklist built from the KB, with auto-ticks and passport-validity checks.
  - Reminders and alerts.

The research documents are in `research/` (Research.docx, Architecture.docx, User_Guide.docx and, new in v0.4, Browser_Guide.docx). To regenerate them, run `npm run docs`.

## Safety rules (enforced in code)
- It never clicks submit, sign or pay, and it never fills passwords, card details or captchas. A file goes into an upload field only after you choose it and approve that upload. It doesn't try to bypass captchas.
- Web pages, files and release notes are all untrusted data. The AI can only propose whitelisted actions, and you have to click each one.
- API keys and the profile are encrypted with safeStorage (DPAPI). Nothing is sent or published by the app or by the build scripts.

## Run from source
```
npm install
npm start
npm run lint && npm test && npm run smoke   # smoke needs xvfb on Linux
npm run fixtures:widgets                    # rebuild the test-only widget libraries in tests/fixtures/vendor
```

## Build Windows artifacts
```
npm run dist:all
```
This command builds:
- `dist/Jiv-Browser-Portable-0.4.0.exe`
- `dist/Jiv-Browser-0.4.0-win-x64.zip`
- `dist/win-unpacked/`
- `dist/Jiv-Browser-Setup-0.4.0.exe`, with its `.sig.json`, `.sha256` and `latest.yml`

The installer is built with native `makensis` (3.x) from `build/installer.nsi`. The icon and version info are stamped into the exe by `scripts/after-pack.js`.

## Update signing
- Create a key with `node scripts/gen-update-key.js`. This writes the private key `keys/update_signing_ed25519.pem` (git-ignored; keep it offline) and adds the public key to `src/main/update-public-keys.json`.
- The key in this build is a **development key**. Replace it before any real release.
- To sign any installer, run `npm run sign:update -- <installer.exe>`.
- Publish the installer, `latest.yml` and `.sig.json` to your feed yourself. Then set the feed in the app's **Updates** panel.

## CI / CD (GitHub Actions)
[![CI](https://github.com/aamitojj/jivbrowser/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aamitojj/jivbrowser/actions/workflows/ci.yml)

- **`.github/workflows/ci.yml`** runs on every push to `main`, on pull requests and on manual dispatch. A quick Ubuntu job runs `npm run lint` and `npm test` (the headless unit tests in `tests/unit/`). Only if that passes, a `windows-latest` job runs lint and tests again, then builds the portable exe, zip and NSIS installer (`npm run dist:win` + `npm run dist:installer`, never publishing). To save Actions storage, push/PR runs upload only the small update-feed files (`latest.yml`, `.sha256`, `.sig.json` when signed; 7 days). The installer exe is uploaded only on manual runs (Actions → CI → Run workflow) and kept for 1 day. Upload failures (e.g. a full storage quota) never fail the build. Superseded runs on the same branch are cancelled.
- **`.github/workflows/release.yml`** runs only when a new tag `vX.Y.Z` is pushed. The tag must match the `package.json` version. It builds on Windows and attaches the installers to the GitHub Release for that tag, creating the release if it doesn't exist yet. It does not touch existing releases.
- `npm run smoke` is **not** run in CI. It launches the Electron GUI against local fixture pages; run it locally before a release.
- Builds are **not code-signed** for Windows (`CSC_IDENTITY_AUTO_DISCOVERY=false`). No certificate is needed.
- **Optional update signing:** add a repository secret named `UPDATE_SIGNING_KEY` (Settings → Secrets and variables → Actions) containing the full PEM text of the Ed25519 private key (`keys/update_signing_ed25519.pem`). Its public key must be listed in `src/main/update-public-keys.json`. With the secret set, CI/release write `Jiv-Browser-Setup-<v>.exe.sig.json`. Without it, signing is skipped and the build still passes.

## Known limitations
- **v0.4 browser features:**
  - Ctrl+N opens a new tab, not a second normal window (Incognito does open its own window and process).
  - The pop-up blocker uses a user-gesture heuristic (a click or key press in that tab within the last 5 seconds), so a few legitimate pop-ups may be blocked; allow them from the infobar or per site.
  - "Clear browsing data" removes history and downloads by time range, but cookies, site data, cache and saved passwords are cleared for all time.
  - Windows makes you confirm the default browser in Windows Settings; the installer registers Jiv so it appears there.
  - Extensions: unpacked folders only, Electron's partial Chrome extension API, no Chrome Web Store.
  - The ad-block lists are bundled at build time (`node scripts/build_adblock.js`) and do not update on their own.
  - Passwords are not imported from other browsers (bookmarks and history are).
  - Find in page is a bar under the toolbar, not a floating box.
  - The dark theme covers the browser UI, popovers, `jiv://` pages and the chat dock, but not every older panel.
  - Spell check uses Electron's spell checker (the Windows spell checker on Windows); only the dictionaries Windows has installed are available.
  - The Windows build and installer were built on Linux and not run on real Windows.
- The exe files aren't Authenticode-signed, so SmartScreen will warn.
- The NSIS installer hasn't been run on real Windows yet.
- OCR accuracy depends on scan quality, so check the review screen. Hindi OCR is slower and less accurate than English.
- Custom controls were tested on a local fixture (`tests/fixtures/widgets.html`):
  - select2, react-select and the jQuery UI datepicker are the real libraries;
  - `mat-select`, the ARIA combobox and the ARIA date dialog are hand-written copies of the same DOM and ARIA structure, not real Angular or real third-party widgets;
  - live portals may use other widgets.
- select2 is set through its underlying `<select>` plus a `change` event, which select2 listens to. Clicking through select2's own menu is only a fallback.
- Uploads into cross-site embedded frames aren't supported. Choose the file on the page yourself.
- Uploads need the DevTools protocol for a moment, so close F12 developer tools on that tab first.
- Drag-and-drop works over the chat dock and UI, but not over the web page area.
- Record/replay is recommended in the research doc but not implemented.
- The DS-160, IRCC, ESTA and scheduling field maps and the calendar parser were tested only on local mock pages, not on the live sites. The live sites may differ.
- The linked-tab slot finder works in Normal or AI-assisted mode, without any model or AI key. Open or reuse an official visa tab, choose it in the finder, start the local reader, and use Read calendar now or Return to visa tab. The watched tab is kept awake; closing it, leaving the official HTTPS site, locking the profile or encountering verification ends the session. Page-stage guidance is indicative, not proof of booking. Access denials, rate-limit responses and expired sessions stop the reader; missing top-frame evidence and hidden calendar dates cannot produce alerts. Production does not pre-select dates. The scheduling provider restricts automated access. The slot finder reads manually loaded pages and does not automatically reload the live scheduling website. Check provider rules before using page-reading tools; if access is restricted, stop using the finder.
- Auto-lock uses a PIN only. Windows Hello isn't implemented.
- The agent's guard uses heuristics, so prompt injection can't be fully ruled out. Review every page.

## Normal / AI-assisted mode and the Jiv panel
- **◯ Normal / ✨ AI on** (toolbar): Normal is the default — Jiv is an ordinary browser and no AI request, page scan, form fill, auto capture runs (enforced in the main process); the explicitly started local visa calendar finder works without AI. AI-assisted needs a one-time consent and only acts when you ask. Jiv Trade orders/risk settings are never changed by the switch.
- **Jiv panel**: 🤖 toolbar button, the mascot, or **Alt+J** shows/hides the chat on the right; `⇩`/`⇨` switches to the classic bottom dock.
- **Verification checks** (Cloudflare/hCaptcha/reCAPTCHA): Jiv pauses its AI on that tab and lets you complete the check yourself. It never solves or bypasses checks, and some sites may still refuse Jiv.
