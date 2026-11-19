# Jiv Trade latency – mock Kite (RTT 20–60 ms), 2026-11-19T13:54:32.055Z

Machine time from the click reaching the main process to the result the user sees; human time (2nd click, confirm dialogs) excluded. Medians in ms (p90).

| Action | Before v0.10.0 | After v0.11.0 | Speed-up | Notes |
|---|---|---|---|---|
| Place MARKET → ack ("Placed in N ms") | 35.8 (p90 45.2) | 37.5 (p90 54.1) | 1.0× |  |
| Place MARKET → fill shown | 100.8 (p90 124.7) | 64.7 (p90 73.5) | 1.6× | WS postback updates the row directly · before: fill via WS, then Orders tab re-fetches /orders |
| Cancel open order → shown cancelled | 85.8 (p90 109) | 36.4 (p90 53.3) | 2.4× | DELETE ack updates the row (WS confirms) · before: DELETE, then render() re-fetches /orders |
| Modify open order price → shown | 126.3 (p90 162.9) | 37.2 (p90 47.7) | 3.4× | one PUT, optimistic · before: no Modify in v0.10.0 UI: cancel + new order + re-fetch |
| Exit 1 position (+ its SL) → exit acked | 186.2 (p90 205.1) | 131.5 (p90 183.2) | 1.4× | one click: read orders‖positions, cancel SL, exit · before: cancel SL in Orders, then Exit → order window → 2nd click (+human time) |
| Exit 1 position (SL left open!) | 37.5 (p90 50.9) | – (p90 –) | – |  · before: v0.10.0 Exit button alone: leaves the SL-M live (can open a reverse position) |
| Exit ALL (5 pos, 3 SLs) → all exits acked | 3166.1 (p90 3176.7) | 145.7 (p90 197.4) | 21.7× | parallel through the 8/s gate · before: sequential, 340 ms sleeps, ≤3/s |
| Exit ALL (5 pos, 3 SLs) → all fills seen | 2865.2 (p90 2882.1) | 179.2 (p90 242.1) | 16.0× |  |
| Cancel ALL (6 open orders) | 1259.8 (p90 1281.2) | 97.3 (p90 134.8) | 12.9× | panic button, parallel · before: v0.10.0: only inside Exit All, sequential ≤3/s |
| Pre-open order at 09:15:00 → Kite ack (ms after open) | 348 (p90 1009) | 36 (p90 41) | 9.7× | NTP-timed fire at 09:15:00.000 · before: waits for the first tick after the open |
| Place after 18 s idle → ack | 98.7 (p90 98.7) | 44.8 (p90 44.8) | 2.2× | ping every 8 s keeps ≥2 sockets warm · before: keep-alive ping every 20 s: socket expired, fresh TLS handshake |

Mock stats: {"requests":427,"tlsHandshakes":15,"orders":269,"rejected429":0}
