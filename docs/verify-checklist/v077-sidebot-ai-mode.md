# Visual verification — side bot panel, Normal / AI-assisted mode, verification pause

## Launch (isolated profile)
```bash
cd /workspace/jiv-ai-mode-1793964635
AIB_USERDATA=/workspace/out/jiv-ai-mode-profile npm start
```

## Mode switch (toolbar, left of "✨ Fill form")
1. Fresh profile: pill reads **◯ Normal**; "✨ Fill form" is disabled; the Jiv panel shows the yellow **AI is off (Normal mode)** note; the mascot is grey.
2. Type in chat and send → message "AI is off (Normal mode)…"; no network request to the AI.
3. Click **◯ Normal** → native dialog "Turn on AI-assisted mode?" — **Stay in Normal** keeps Normal; **Turn on AI-assisted** → pill **✨ AI on**. Later toggles need no dialog.
4. In AI on: start Jiv Agent with a goal, then click **✨ AI on** → agent stops, chat note "Normal mode: … Jiv Trade orders and risk settings were not changed."
5. Restart with the same profile → mode persisted.
6. Normal: browsing, Ctrl+J downloads, saved-password dropdown, gestures, Jiv Trade order screens all still work.

## Side panel
1. 🤖 toolbar button / clicking the mascot / **Alt+J** toggles the right panel; page width grows back when hidden; focus returns to where it was.
2. Drag the panel's left edge: 300–560 px; page is never covered (no overlap of web content with the panel).
3. Panel header `⇩` → bottom dock (old layout); `⇨` → back to side. Persisted after restart.
4. Make the window < ~800 px wide → panel falls back to the bottom.
5. F11 / video fullscreen → panel hidden; exit restores. Ctrl+= on a page does not misplace the page view.
6. Chat history, attachments (📎), provider select, Agent tab, Stop/Pause all present in the panel.

## Verification pause (AI on)
1. Open a page with a visible Turnstile / hCaptcha / reCAPTCHA v2 checkbox → infobar 🛡 "Verification check: … Complete it yourself …" with **I've finished the check** and **Open this page in Chrome/Edge**.
2. While shown: ✨ Fill form / agent read_page → refused; slot watcher on that tab stops.
3. Click **I've finished the check** while the widget is still there → stays paused (notice). After it disappears / you navigate → infobar closes.
4. A page with only an invisible reCAPTCHA badge → no pause. accounts.google.com → agent still refuses (no-act).
