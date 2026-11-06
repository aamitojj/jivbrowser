# Visual verification — downloads / gestures / parallel / background

## Launch
```bash
cd /workspace/jiv-controls-20261106163034
npm start
# or packaged: run the Setup/portable build from this branch after local dist
```

## Downloads (`jiv://downloads` or Ctrl+J)
1. Download a medium file — row shows bytes, % bar, speed, ETA (or Size unknown / Stalled).
2. Start 4+ downloads with max concurrent = 2 in Settings › Downloads — extras show Queued; Pause one frees a slot.
3. Pause all / Resume all; Cancel; Clear completed (files remain on disk).
4. Copy link on a row; Retry on an interrupted entry creates a new download (no duplicate claim of resume-across-restart).
5. Download a `.exe` — stays `.unconfirmed` / Keep|Discard; Open disabled until Keep.

## Parallel downloads
1. Settings › Downloads › enable **Parallel downloads** → dialog offers restart.
2. After restart, `downloads:parallelStatus` / about note: activeThisSession true.
3. Large range-capable CDN file may use multiple connections (Chromium decides). A no-range fixture must still complete as a single stream — do not claim multipart.

## Keep awake / tray
1. Enable Keep awake while downloading on AC with an active transfer — OS should not idle-sleep the app (screen may still turn off).
2. On battery without “Also keep awake on battery”, blocker must release.
3. Enable Keep downloading after closing the window → close window → tray Show/Quit; Quit exits fully.

## Keyboard / gestures
1. Settings › Keyboard shortcuts — search “zoom”; numpad Ctrl++/−/0 documented.
2. Enable mouse gestures; right-drag Left/Right/Up/Down; short right-click still opens context menu.
3. Gestures off on Google sign-in / typing / text selection.

## Must not regress
- Password/API encryption, AI privacy, Google login, bot-check, visa no-auto-submit, trading confirmations.
