# JIV India US visa slot finder: research and engineering notes
Date: 25 December 2026 (India). Research via Firecrawl search and public page retrieval, supplemented by web search for Reddit threads that Firecrawl could not scrape.

## Evidence and implications

| Evidence | Source type | Engineering implication |
|---|---|---|
| U.S. Department of State Global Visa Wait Times, publication 18 December 2026: regular new openings and earlier rescheduling are possible; monthly estimates and actual appointment dates differ. | Government, primary | Separate monthly planning estimates from calendar matches, offer a public-only refresh and earlier-than-existing interview filter. |
| 26 March 2025 U.S. Mission India announced cancellation of about 2,000 bot-made appointments and associated account restrictions. | Official public announcement | No login automation, scheduling API access, automatic refresh or booking, proxy or CAPTCHA bypass. |
| CheckVisaSlots describes its data as community-reported snapshots and warns that availability is not guaranteed; its Chrome listing reported 4.3/5, approximately 1.1K ratings and 60K users at retrieval. | Product claims and public aggregate rating | Display reported sightings with source type, timestamp, category and city; never promote them to personal calendar matches. No integration with its private or undocumented services. |
| USVisaSlotsChecker README describes combining VAC and consular reports, geographic filters, notification channels and IST timestamps. | Open-source project description, no independent performance verification | Local same-city OFC/interview pairing, notification and time display. No third-party source code reused. |
| visa-tracker README distinguishes public wait-time data from actual appointment inventory and avoids booking and credential collection. | Open-source project description | Public fixed-URL refresh of official aggregate estimates only, with dated cached fallback. |
| India Reddit threads in June, September, November and December 2026 describe no OFC dates, group availability difficulties, intermittent openings and failed bookings even after a date appeared. | Anecdotal user reports, not representative statistics | Show uncertainty, group-size caveat, per-stage planning and date freshness; do not predict a guaranteed release time. |
| Atlys Trustpilot reviews describe convenience alongside some payment/refund/support complaints; a separate Reddit US visa complaint describes account-control concerns. | Reviews and individual allegations, not proof of a particular service outcome | Keep the applicant in control of login, payment, rescheduling and final submission; do not claim bookings based on external reports. |
| VisaRun bot-policy blog discussed account risks and official 2025 notice. | Secondary commentary | Prioritize official instructions. The blog is not an independent authority for specific account limits. |

## Official published next-available interview estimates
Official page published 18 December 2026, months (not dates, not availability guarantees). The page and its actual HTML table were read through Firecrawl on 25 December and the application parser successfully extracted all five rows.

| Post | B1/B2 next | B1/B2 previous average | F/M/J next | H/L/O/P/Q next | C/D next |
|---|---:|---:|---:|---:|---:|
| Chennai | 5 | 4.5 | 2 | 2 | NA |
| Mumbai | 7.5 | 7 | 3 | 3 | 1 |
| Kolkata | 8.5 | 8 | 3 | 1 | NA |
| Hyderabad | 9.5 | 5.5 | 1.5 | 7 | <0.5 |
| New Delhi | 11 | 6.5 | 1 | 2 | 2 |

Interview waiver is not covered by the table.

## Sources
- Official wait time: https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/global-visa-wait-times.html
- Official visa information: https://in.usembassy.gov/visas/
- Official 2025 bot cancellation announcement: https://x.com/USAndIndia/status/1904843783201583522
- Community tracker: https://checkvisaslots.com/visa-slots-info/in/
- Extension listing: https://chromewebstore.google.com/detail/check-us-visa-slots-usvis/beepaenfejnphdgnkmccjcfiieihhogl
- Repository: https://github.com/Abhishekkataria16/USVisaSlotsChecker
- Repository: https://github.com/ankitjha67/visa-tracker/blob/main/README.md
- Reddit (Dec 13): https://www.reddit.com/r/usvisascheduling/comments/1yjz4fy/us_b1b2_visa_appointment_no_ofc_slots_available/
- Reddit (Nov 2): https://www.reddit.com/r/usvisascheduling/comments/1xm36qj/india_b1b2_bulk_slots_for_all_locations/
- Reddit (Sep 30): https://www.reddit.com/r/usvisascheduling/comments/1wuamnf/waiting_for_b1b2_appointment/
- Reddit (Jun 1): https://www.reddit.com/r/findUSVisaSlots/comments/1ttsaa4
- Atlys reviews: https://www.trustpilot.com/review/atlys.com (all destinations, not US-specific)
- Atlys applicant post: https://www.reddit.com/r/travelindia/comments/1xg26co/atlys_for_visa_greatest_mistake_of_my_life_with/
- Secondary blog: https://visarun.ai/blog/us-visa-scheduling-portal-bot-ban-2026

## Delivered implementation
- Category selection, group-size context, date preference and interview improvement filter.
- Dated five-post comparison; user-triggered GET of State Department public table (fixed HTTPS URL, no login or redirects, 12-second timeout, schema and date checks); invalid refresh keeps last good snapshot.
- User-entered public reports with source type / time / city / category / appointment type, separate freshness classifications and explicit unverified labels.
- Local normalized calendar sighting history, 30-day display/cleanup, bounded retention, duplicate suppression and user clear control. No page URLs, passport numbers, credentials, DOM references or screenshots are stored in history.
- Candidate same-city OFC/interview pairs use only recent local-calendar observations and user-configurable gap. They are not simultaneous verified inventory; group seat count cannot be inferred.
- Passive calendar mode as before; official portal is never automatically refreshed. No third-party feed API contract was verified; external tracker is an optional link, not an integrated feed.
- Tests: 15 targeted Node tests passed, including mocked refresh/cache failure, pairing, availability classification, privacy, earlier-interview filter, IPC and production auto-reload rejection. Official HTML parser verified against Firecrawl's actual official table.
- Limitations: full Electron build/smoke/UI and live signed-in visa calendar not verified here. Actual desktop network request to State Department not performed; mocked transport and retrieved real HTML tested separately. No guarantee of finding/holding an appointment. No timing claims or automation bypass guidance.



## Security and resilience stress audit (25 December 2026)

37 simulated security, failure and calendar scenarios executed against the classification logic, watcher and challenge guard. Initial: 25 passed, 12 failed. The failures included alternate denial/rate-limit/session-expiry/outage wording and two false alerts from stale or contradictory calendar data. After hardening: 37/37 passed in the same fixtures; the existing 22 targeted slot tests also passed, with new regression tests added. No authenticated scheduling website calls were made.

- Recognize access-denied and rate-limit responses using title/text and the browser's already-observed same-URL main response status. Stop on HTTP 403/429, account restriction or expired session; never retry the portal automatically.
- Treat missing or contradictory calendar reads as unknown, and require successful top-frame evidence (child-only data cannot produce an alert). Filter hidden ancestors. Limit the longer page-text sample to the dedicated local visa probe.
- The provider FAQ describes access limitations and advises discontinuing automation tools and waiting at least 24 hours before trying the portal again: https://assets.ctfassets.net/pitqj5emwdvc/5vPJBSveh9KhsLFLd9eo0h/6dd0ddf265afe2b3cce0c9e203915473/FAQ_for_NEA.pdf
- The 2025 Embassy statement, corroborated by PTI, announced cancelled bot-made appointments and suspended scheduling privileges: https://theprint.in/india/cancelling-about-2000-visa-appointments-made-by-bots-zero-tolerance-for-fraud-us-embassy-in-india/2568073/
- These tests are local fixtures, not evidence of which specific anti-abuse vendors or thresholds are currently used by the live Indian portal. Respect all provider rules; do not attempt to continue through a security block. Real Electron/DOM and authenticated portal verification remain pending.
