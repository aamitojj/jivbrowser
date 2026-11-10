# Jiv ITR – research notes for AY 2026-27 (income of FY 2025-26)

**Verified on:** 2026-11-10 (IST), from official pages only (incometax.gov.in, incometaxindia.gov.in, CBDT notifications/circulars).
**Rules data:** `src/shared/itr/rules-ay2026-27.js` (version `2026.11.10-1`). The app computes **only** from that file.
Anything listed under "Not verified" below is **not** used for computation.

> Jiv ITR is an assistant, not a Chartered Accountant. These notes can be wrong or go out of date; the user is
> responsible for the return they file.

## 1. Which law and which year

| Item | Finding | Source |
|---|---|---|
| Governing Act for this return | Income of FY 2025-26 is returned for **AY 2026-27 under the Income-tax Act, 1961**. | CBDT FAQs on interplay & transition – [PDF](https://www.incometaxindia.gov.in/documents/81799/11848482/Updated-FQAs-on-Interplay%26Transitions.pdf/e10ad2b6-9495-de90-58d3-20606d8954ae?t=1775128640970) |
| New Act | Income-tax Act, 2025 in force from 1 Apr 2026. Income from that date is "Tax Year 2026-27"; its return is due in 2027. Jiv has **no** rules for it. | same FAQ |
| Rates | Taken as published for AY 2026-27 on the portal slab table, the thresholds page ("as amended by Finance Act 2026") and Memorandum 2026. Which Finance Act section enacts each figure was not traced line by line. | [Thresholds page](https://www.incometaxindia.gov.in/w/threshold-limits-under-income-tax-act), [Memo 2026](https://www.incometaxindia.gov.in/documents/81799/11848482/memo-2026.pdf) |
| ITR forms | ITR-1 / ITR-4 for AY 2026-27 notified by **CBDT Notification 45/2026** (Income-tax (Second Amendment) Rules 2026, effective 31-03-2026). It changes rule 12 to allow **two house properties** in ITR-1 and ITR-4. ITR-2 / ITR-3 by Notifications 46/2026 and 47/2026. | [Notification 45/2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-04/Notification%20No.45_2026.pdf) |

Conflict noted: the portal help page and the incometaxindia "Return of Income" page still say "one house property"
for ITR-1/ITR-4. The binding notified text (Notification 45/2026, rule 12(1)(a)(ii) and 12(1)(ca) proviso (IG), and the
ITR-1/ITR-4 form headers "fill up details … for up to 2 properties") says **two**. Jiv follows the notification.

## 2. Which form (individuals)

Source: [Notification 45/2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-04/Notification%20No.45_2026.pdf), [Return of Income](https://www.incometaxindia.gov.in/w/return-of-income), [portal "Which ITR"](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1), [Downloads](https://www.incometax.gov.in/iec/foportal/downloads/income-tax-returns).

- **ITR-1 (Sahaj):** resident (not RNOR) individual, total income ≤ ₹50 lakh, salary/pension, up to two house properties, other sources, LTCG u/s 112A ≤ ₹1.25 lakh, agricultural income ≤ ₹5,000. Not for a company director, unlisted equity shares, TDS u/s 194N, deferred ESOP tax, assets outside India.
- **ITR-2:** individuals/HUFs without business/profession income (capital gains, >2 houses, NRIs, directors …).
- **ITR-3:** individuals/HUFs with business/profession income.
- **ITR-4 (Sugam):** resident individuals/HUFs/firms (not LLP), total income ≤ ₹50 lakh, presumptive income u/s 44AD/44ADA/44AE, LTCG 112A ≤ ₹1.25 lakh; same exclusions (director, unlisted shares, ESOP deferral, agri > ₹5,000, foreign assets).
- **ITR-5/6/7:** firms/LLPs/AOPs…, companies, trusts – out of scope for Jiv ITR (it says so).
- **Updated return (ITR-U):** any ITR with Part A Gen_139(8A) and Part B ATI ([Return of Income](https://www.incometaxindia.gov.in/w/return-of-income)). Time limit: **not verified** (see §9).

## 3. Rates and limits used (AY 2026-27)

| Item | Figure | Source |
|---|---|---|
| New regime (115BAC(1A)) slabs | 0–4L nil; 4–8L 5%; 8–12L 10%; 12–16L 15%; 16–20L 20%; 20–24L 25%; >24L 30% | [Portal slab table](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1), Memo 2026 |
| Old regime slabs | <60: 2.5L nil, 2.5–5L 5%, 5–10L 20%, >10L 30%; 60–79: 3L nil; 80+: 5L nil, 5–10L 20%, >10L 30% | Portal slab table; [Computation FAQ Q9](https://www.incometaxindia.gov.in/documents/d/guest/faqs-on-computation-of-tax) |
| Standard deduction (salary/pension) | ₹75,000 new / ₹50,000 old | Thresholds page |
| Rebate u/s 87A | New: up to ₹60,000 if TI ≤ ₹12L, marginal relief above ₹12L, not against special-rate tax. Old: up to ₹12,500 if TI ≤ ₹5L | Thresholds page; Computation FAQ Q12 |
| Surcharge | 10% > ₹50L, 15% > ₹1Cr, 25% > ₹2Cr, 37% > ₹5Cr (old only; new capped at 25%); max 15% on 111A/112A/dividend; marginal relief | Portal slab notes; Computation FAQ Q15–16 |
| Cess | 4% Health & Education cess | Portal; Notification 45 form ("Cess @ 4%") |
| Family pension 57(iia) | 1/3 up to ₹25,000 new / ₹15,000 old | Thresholds page |
| Deductions (old) | 80C+80CCC+80CCD(1) ₹1.5L; 80CCD(1B) ₹50k; 80D ₹25k/₹50k (self, parents); 80TTA ₹10k; 80TTB ₹50k (seniors); 24(b) self-occupied ₹2L | Thresholds page |
| New regime disallows | HRA 10(13A), professional tax 16(iii), Chapter VI-A except 80CCD(2), 80CCH, 80JJAA; self-occupied home-loan interest | [New vs Old Regime FAQs (PDF)](https://www.incometax.gov.in/iec/foportal/sites/default/files/2024-07/New%20vs.%20Old%20Regime%20FAQs%20approved%20final.pdf), [employees benefits](https://www.incometaxindia.gov.in/w/employees-benefits-allowable) |
| 80CCD(2) cap | 14% of salary new regime; 10% old (14% Govt) | Thresholds page / benefits page |
| Capital gains | 111A STCG 20%; 112A LTCG 12.5% above ₹1.25L; other LTCG 12.5% (transfers on/after 23-07-2024); residents may use unused basic exemption; no Chapter VI-A or 87A against 112A | [Capital gain](https://www.incometaxindia.gov.in/w/capital-gain) |
| 44AD | 8% (6% digital) of turnover; limit ₹2Cr (₹3Cr if cash ≤ 5%) | Thresholds page; ITR-4 Schedule BP (Notif. 45) |
| 44ADA | 50% of receipts; limit ₹50L (₹75L if cash ≤ 5%) | same |
| Fee 234F | ₹5,000; ₹1,000 if total income ≤ ₹5L | Thresholds page |
| Fee 234I | revised return beyond 9 months after FY end | Thresholds page; Return of Income |

## 4. Due dates and verification

| Item | Date | Source |
|---|---|---|
| Most individuals (no business audit) | 31 Jul 2026 | [Return of Income](https://www.incometaxindia.gov.in/w/return-of-income) |
| Business/profession, no audit | 31 Aug 2026 | same |
| Audit cases | 31 Oct 2026 → **extended to 21 Nov 2026** | same; [Circular 07/2026](https://www.incometaxindia.gov.in/documents/d/guest/circular-7-2026-pdf) (portal news 29-Sep-2026) |
| Transfer pricing | 30 Nov 2026 | Return of Income |
| Belated return | 31 Dec 2026 | Return of Income ("for AY 2026-27 … 31st December 2026") |
| Revised return | before end of AY (31 Mar 2027) or assessment; 234I fee beyond 9 months | Return of Income |
| e-Verification | within **30 days** of filing (Aadhaar OTP / EVC / DSC / ITR-V); otherwise invalid | Return of Income |

## 5. Filing modes, utilities and JSON

From the [Downloads page](https://www.incometax.gov.in/iec/foportal/downloads/income-tax-returns) on 2026-11-10 (snapshot saved in `tests/fixtures/itr/`):
Common Offline Utility v1.2.5 (latest 16-Oct-2026); ITR-1 Excel utility v1.2 (31-Jul-2026), JSON schema latest 30-Jun-2026;
ITR-2 v1.4 (13-Aug-2026), schema 13-Aug-2026; ITR-3 v1.4 (15-Oct-2026), schema 30-Jun-2026; ITR-4 v1.2 (01-Sep-2026), schema 30-Jun-2026; ITR-5 v1.0.4.

- **Online:** file on the portal after login; the portal prefills from PAN/AIS/Form 26AS/Form 16 data.
- **Offline:** the utility imports a *prefill JSON* (downloaded by the user after login) and produces a return JSON that the user uploads.
- **Jiv does not generate offline-utility JSON.** The JSON schema was not verified field-by-field; producing a file that
  looks official but may be wrong is worse than not producing one.

## 6. AIS / TIS / 26AS / Form 16 reconciliation (guidance shown to the user)

Jiv's checklist asks the user to compare prefilled amounts with AIS, TIS, Form 26AS and Form 16 before submitting, and
never overwrites a value the portal already shows (it reports the difference instead). This is a process rule, not a
tax figure; the detailed AIS feedback workflow on the portal was **not** researched behind login.

## 7. How other tools fill ITRs; what Jiv does differently

Commercial filing sites are registered **e-Return Intermediaries (ERI)**: they use the department's ERI APIs (prefill
fetched with taxpayer OTP consent, return upload, e-verification). API specifications are published under
incometax.gov.in → Tax Professionals & Others → e-Return Intermediaries (seen in the site navigation of the saved
Downloads page). Jiv is **not** an ERI and does not call those APIs. It works only inside the user's own logged-in
browser tab: it types amounts into visible fields on the open section, and the user reviews, submits and e-verifies.

## 8. Rule-change awareness (design)

- Rules ship with app releases only. `updates.js` fetches the Downloads and Latest-news pages (GET, fixed URLs, no retry),
  compares utility/schema versions and dates with the baseline above, and scans news newer than **06-Nov-2026** for
  AY 2026-27 / 1961-Act items. Matching items (slabs, rebate, surcharge, capital gains, deductions, presumptive …) are
  **blocked**: Jiv refuses to compute them and refuses to fill amounts until an update ships. Schema/utility changes
  only warn that labels may have changed. 2025-Act-only news is shown as informational.
- Keyword matching can miss a change. Jiv says so; it cannot guarantee correctness.

## 9. Not verified (not used for computation)

- **ITR-U time limit** (secondary sources: 48 months from end of AY) – not confirmed on an official page here.
- **Interest u/s 234A/234B/234C** – not computed; the portal computes it.
- **Live e-Filing page labels** (behind login) – the field map follows the official form text (Notification 45/2026) and was
  tested only on local imitation pages (`tests/fixtures/itr/jiv-itr-fixture/`).
- **Portal terms of use** regarding browser automation – not reviewed. Jiv only types into fields the user has open, at the
  user's request, and never logs in, submits, verifies or pays.
- Surcharge marginal relief with special-rate income mixed in (Jiv scales proportionally – approximation, flagged in the UI).
- Old-regime 87A interaction with 111A tax (Jiv applies 87A to slab tax only – may overstate tax slightly).
- Indexation option for land/buildings bought before 23-07-2024, AMT, relief u/s 89/90/91, clubbing, carry-forward losses,
  rounding u/s 288A/288B – not computed.

## 10. Official worked examples used in tests

[FAQs on Computation of Tax](https://www.incometaxindia.gov.in/documents/d/guest/faqs-on-computation-of-tax), Q16 illustrations
(old-regime slabs below 60 and surcharge marginal relief, identical for AY 2026-27 old regime):
Mr Mukesh TI ₹51,00,000 → ₹14,69,000; Mr Raja TI ₹1,02,00,000 → ₹34,25,500; Mr Karan TI ₹1,07,00,000 → ₹36,14,910.
Q12: new-regime 87A marginal relief (tax limited to income above ₹12 lakh) – e.g. TI ₹12,10,000 → ₹10,000 + cess.
Note: that FAQ is written for the 2025 Act (section numbers 156/202), but the rates and mechanics in these
illustrations are the same as AY 2026-27 under the 1961 Act.
