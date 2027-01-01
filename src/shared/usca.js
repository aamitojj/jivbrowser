'use strict';
/**
 * US & Canada specialisation (v0.3): official programmes, portal templates (page-by-page field maps),
 * India-specific checklists and tips, fees, and the official stance on appointment bots.
 *
 * Field maps are built from public descriptions of the forms (official help pages, CEAC page names) and
 * the control-id naming used by ceac.state.gov (e.g. ctl00_SiteContentPlaceHolder_FormView1_tbxAPP_SURNAME).
 * They are NOT guaranteed to match the live portals; unmatched fields fall back to label matching, and the
 * user reviews every value. Security/background questions are never answered by Jiv Browser.
 */
const { matchOption, normalize } = require('./matcher');

const SRC = {
  ds160: 'https://ceac.state.gov/genniv/',
  ds160Faq: 'https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application/ds-160-faqs.html',
  photo: 'https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos/digital-image-requirements.html',
  fees: 'https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/fees/fees-visa-services.html',
  waits: 'https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/wait-times.html',
  waiver: 'https://travel.state.gov/content/travel/en/News/visas-news/interview-waiver-update-sept-18-2025.html',
  inVisas: 'https://in.usembassy.gov/visas/',
  inConsular: 'https://in.usembassy.gov/consular/',
  scheduling: 'https://www.usvisascheduling.com/',
  schedulingTos: 'https://atlasportalauthsa.z2.web.core.usgovcloudapi.net/B2C/assets/html/content-atlassusi.html',
  cgiFaq: 'https://assets.ctfassets.net/pitqj5emwdvc/5vPJBSveh9KhsLFLd9eo0h/6dd0ddf265afe2b3cce0c9e203915473/FAQ_for_NEA.pdf',
  botCancel: 'https://www.facebook.com/India.usembassy/posts/1063905022432569/',
  botCancelNews: 'https://www.thehindu.com/news/national/visa-fraud-us-embassy-cancels-2000-bot-booked-appointments/article69380353.ece',
  esta: 'https://esta.cbp.dhs.gov/',
  sevis: 'https://www.ice.gov/sevis/i901',
  student: 'https://travel.state.gov/content/travel/en/us-visas/study/student-visa.html',
  trv: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/apply-visitor-visa.html',
  ircc: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/application/account.html',
  eta: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/eta/apply.html',
  etaIneligible: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/eta/eligibility/eta-x.html',
  superVisa: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/parent-grandparent-super-visa.html',
  study: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit.html',
  work: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/work-canada/permit.html',
  biometrics: 'https://www.canada.ca/en/immigration-refugees-citizenship/campaigns/biometrics.html',
  vfs: 'https://visa.vfsglobal.com/ind/en/can/book-an-appointment',
  ptimes: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/application/check-processing-times.html',
  fraudVfs: 'https://www.vfsglobal.com/en/donotfallforfraud/',
};

/** Official statements on automated access / bots (verbatim quotes, see research/US_Canada_Research.docx). */
const BOT_POLICY = {
  summary: 'The US visa scheduling site prohibits automated access (bots, crawlers, scripts), limits daily logins, and the US Mission in India has cancelled bot-made appointments and suspended the accounts. Jiv Browser therefore never books for you, and automatic refresh of the live scheduling portal is disabled.',
  quotes: [
    { who: 'usvisascheduling.com Terms of Use (Prohibited conduct)', url: SRC.schedulingTos, text: 'You may not access or use the website through automated means, including bots, crawlers, or scripts. The number of login attempts permitted per user each day is limited. Exceeding the limit may result in a temporary account suspension.' },
    { who: 'US Embassy India (X/Facebook, 26 Mar 2025)', url: SRC.botCancel, text: 'Consular Team India is canceling about 2000 visa appointments made by bots. We have zero tolerance for agents and fixers that violate our scheduling policies… cancelling these appointments and suspending the associated accounts\u2019 scheduling privileges.' },
    { who: 'CGI Federal scheduling FAQ', url: SRC.cgiFaq, text: 'If an "Access limitation" message appears on the calendar, remove any automation plug-ins/extensions and wait at least 24 hours before trying again.' },
    { who: 'ustraveldocs.com India notice (26 Aug 2026), as reported by applicants on r/usvisascheduling; the page is script-rendered and could not be verified directly', url: 'https://www.reddit.com/r/usvisascheduling/comments/1vz14y4/no_plugins_or_bots_allowed/', text: 'Latest notification clearly advises not to use plugins or bots on usvisascheduling portal India.', label: 'community report (unverified)' },
    { who: 'travel.state.gov wait times', url: SRC.waits, text: 'Appointments are continuously being added and you will likely be given an opportunity to move your appointment up as new appointments are opened.' },
  ],
};

const D = (key, part) => ({ key, part });

/**
 * DS-160 page map. `match` identifies the page (heading/url text); `fields` maps control-id suffixes
 * (regex on id/name) to a profile key, or to a date part {key, part: day|month|year}. `manual` lists
 * questions the user must answer personally.
 */
const DS160_PAGES = [
  { id: 'start', title: 'Getting Started / Application ID', match: /getting started|retrieve an application|security question|application id/i,
    tips: ['Pick the consular post (e.g. INDIA, MUMBAI).', 'Write down the Application ID (e.g. AA00XXXXXX) and pick a security question with an answer you will remember. Without both you cannot retrieve the form.'], fields: [] },
  { id: 'personal1', title: 'Personal Information 1', match: /personal information 1|personal1/i, fields: [
    [/tbxAPP_SURNAME$/, 'surname'], [/tbxAPP_GIVEN_NAME$/, 'givenNames'], [/tbxAPP_FULL_NAME_NATIVE$/, 'fullNameNative'],
    [/ddlAPP_GENDER$/, 'sex'], [/ddlAPP_MARITAL_STATUS$/, 'maritalStatus'],
    [/ddlDOBDay$/, D('dateOfBirth', 'day')], [/ddlDOBMonth$/, D('dateOfBirth', 'month')], [/tbxDOBYear$/, D('dateOfBirth', 'year')],
    [/tbxAPP_POB_CITY$/, 'placeOfBirthCity'], [/ddlAPP_POB_CNTRY$/, 'placeOfBirthCountry'],
  ], manual: ['Other names used', 'Telecode'] },
  { id: 'personal2', title: 'Personal Information 2', match: /personal information 2|personal2/i, fields: [
    [/ddlAPP_NATL$/, 'nationality'], [/tbxAPP_NATIONAL_ID$/, 'nationalId'],
  ], manual: ['Other nationality', 'Permanent resident of another country', 'US SSN / taxpayer ID (mark "Does Not Apply" if none)'] },
  { id: 'address', title: 'Address and Phone Information', match: /address and phone/i, fields: [
    [/tbxAPP_ADDR_LN1$/, 'addressLine1'], [/tbxAPP_ADDR_LN2$/, 'addressLine2'], [/tbxAPP_ADDR_CITY$/, 'city'], [/tbxAPP_ADDR_STATE$/, 'stateProvince'],
    [/tbxAPP_ADDR_POSTAL_CD$/, 'postalCode'], [/ddlCountry$/, 'country'], [/tbxAPP_HOME_TEL$|tbxAPP_MOBILE_TEL$/, 'phone'], [/tbxAPP_EMAIL_ADDR$/, 'email'],
  ], manual: ['Social media identifiers (all platforms used in the last 5 years)'] },
  { id: 'passport', title: 'Passport Information', match: /passport information|passport\/travel document/i, fields: [
    [/ddlPPT_TYPE$/, 'passportType'], [/tbxPPT_NUM$/, 'passportNumber'], [/ddlPPT_ISSUED_CNTRY$/, 'passportIssuingCountry'], [/tbxPPT_ISSUED_IN_CITY$/, 'passportIssuePlace'],
    [/ddlPPT_ISSUED_IN_CNTRY$/, 'passportIssuingCountry'],
    [/ddlPPT_ISSUED_DTEDay$/, D('passportIssueDate', 'day')], [/ddlPPT_ISSUED_DTEMonth$/, D('passportIssueDate', 'month')], [/tbxPPT_ISSUEDYear$/, D('passportIssueDate', 'year')],
    [/ddlPPT_EXPIRE_DTEDay$/, D('passportExpiryDate', 'day')], [/ddlPPT_EXPIRE_DTEMonth$/, D('passportExpiryDate', 'month')], [/tbxPPT_EXPIREYear$/, D('passportExpiryDate', 'year')],
  ], manual: ['Passport book number (enter "Does Not Apply" only if your passport has none)', 'Lost or stolen passports'] },
  { id: 'travel', title: 'Travel Information', match: /travel information/i, fields: [
    [/ddlPurposeOfTrip$/, 'purposeOfTrip'],
    [/ddlTRAVEL_DTEDay$/, D('intendedArrivalDate', 'day')], [/ddlTRAVEL_DTEMonth$/, D('intendedArrivalDate', 'month')], [/tbxTRAVEL_DTEYear$/, D('intendedArrivalDate', 'year')],
    [/tbxTRAVEL_LOS$/, 'lengthOfStayDays'], [/tbxStreetAddress1$/, 'addressInDestination'], [/ddlWhoIsPaying$/, 'whoPays'],
  ], manual: ['Specific travel plans', 'US state / ZIP of the address where you will stay'] },
  { id: 'companions', title: 'Travel Companions', match: /travel companions/i, fields: [], manual: ['Are there other persons travelling with you?'] },
  { id: 'prevtravel', title: 'Previous U.S. Travel', match: /previous u\.?s\.? travel/i, fields: [], manual: ['Previous US visits, visas, refusals, ESTA denials, immigrant petitions'] },
  { id: 'contact', title: 'U.S. Point of Contact', match: /point of contact/i, fields: [[/tbxUS_POC_ORGANIZATION$/, 'hotelName'], [/tbxUS_POC_ADDR_LN1$/, 'addressInDestination']], manual: ['Contact person or organisation and relationship'] },
  { id: 'family', title: 'Family Information: Relatives', match: /family information|relatives/i, fields: [
    [/tbxFATHER_SURNAME$/, 'fatherSurname'], [/tbxFATHER_GIVEN_NAME$/, 'fatherGivenNames'], [/tbxMOTHER_SURNAME$/, 'motherSurname'], [/tbxMOTHER_GIVEN_NAME$/, 'motherGivenNames'],
  ], manual: ['Parents\u2019 dates of birth and whether they are in the US', 'Immediate/other relatives in the US'] },
  { id: 'spouse', title: 'Family Information: Spouse', match: /spouse/i, fields: [[/tbxSpouseSurname$|tbxSPOUSE_NAME$/, 'spouseFullName']], manual: ['Spouse date/place of birth and address'] },
  { id: 'workpresent', title: 'Present Work/Education/Training', match: /present work|work\/education\/training information/i, fields: [
    [/ddlPresentOccupation$/, 'occupation'], [/tbxEmpSchName$/, 'employerName'], [/tbxEmpSchAddr1$/, 'employerAddress'], [/tbxWORK_EDUC_TEL$/, 'employerPhone'],
    [/tbxCURR_MONTHLY_SALARY$/, 'monthlyIncome'],
  ], manual: ['Start date and description of duties'] },
  { id: 'workprev', title: 'Previous Work/Education/Training', match: /previous work/i, fields: [], manual: ['Previous employers (last 5 years) and education (secondary level and above)'] },
  { id: 'workadd', title: 'Additional Work/Education/Training', match: /additional work/i, fields: [], manual: ['Clan/tribe, languages, countries visited in the last 5 years, organisations, military service'] },
  { id: 'security', title: 'Security and Background (Parts 1\u20135)', match: /security and background/i, fields: [], manual: ['ALL security and background questions: answer these yourself, truthfully. Jiv Browser never answers them.'] },
  { id: 'photo', title: 'Upload Photo', match: /upload (your )?photo|photo/i, fields: [], manual: ['Upload a JPEG: square, 600\u00d7600 to 1200\u00d71200 px, \u2264240 KB, taken within 6 months, no glasses.'] },
  { id: 'review', title: 'Review', match: /review/i, fields: [], manual: ['Check every section; capture/export a record for your files.'] },
  { id: 'sign', title: 'Sign and Submit', match: /sign and submit|e-signature|electronic signature/i, fields: [], manual: ['Enter passport number and the captcha code, then click "Sign and Submit Application" YOURSELF. Jiv Browser never clicks it.'] },
];

const MONTHS3 = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Value for a date part, chosen to match the field's options when it is a select. */
function datePartValue(iso, part, field) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  const [, y, mo, d] = m;
  if (part === 'year') return y;
  const cands = part === 'day' ? [d, String(Number(d))] : [mo, String(Number(mo)), MONTHS3[Number(mo) - 1], MONTHS3[Number(mo) - 1].toLowerCase()];
  if (field && field.options && field.options.length) {
    for (const c of cands) {
      const o = field.options.find((x) => x.value === c || String(x.label).toUpperCase() === c.toUpperCase());
      if (o) return o.value;
    }
    return null;
  }
  return cands[0];
}

/** Which DS-160 page is this? (by headings / title / url / text) */
function ds160Page(page) {
  const hay = [page.title, ...(page.headings || []), page.url].join(' | ');
  for (const p of DS160_PAGES) if (p.id !== 'review' && p.id !== 'photo' && p.match.test(hay)) return p;
  for (const p of DS160_PAGES) if (p.match.test(hay)) return p;
  return null;
}

function isDs160(url) { return /(^|\.)ceac\.state\.gov$/i.test(hostname(url)) && /genniv/i.test(url) || /ds160/i.test(url); }
function hostname(u) { try { return new URL(u).hostname; } catch { return ''; } }

const NAME_KEYS = /^(surname|givenNames|fatherSurname|fatherGivenNames|motherSurname|motherGivenNames|spouseFullName)$/;

/** Built-in template mapping for a portal page: returns [{fid, key, value, reason}] (values from profile). */
function builtinPlan(page, profile) {
  const out = [];
  if (!isDs160(page.url)) return out;
  const pg = ds160Page(page);
  const maps = pg && pg.fields.length ? [pg] : DS160_PAGES; // unknown page: try all maps
  for (const f of page.fields || []) {
    if (f.blocked) continue;
    const ident = `${f.id || ''} ${f.name || ''}`;
    for (const p of maps) {
      const hit = p.fields.find(([re]) => re.test((f.id || '').trim()) || re.test((f.name || '').replace(/\$/g, '_').trim()) || re.test(ident.split(' ').pop()));
      if (!hit) continue;
      const tgt = hit[1];
      const key = typeof tgt === 'string' ? tgt : tgt.key;
      const raw = profile[key];
      if (raw == null || raw === '') break;
      let value;
      if (typeof tgt === 'object') value = datePartValue(raw, tgt.part, f);
      else if (f.kind === 'select' || f.kind === 'radio') { const o = matchOption(f.options, raw); value = o ? o.value : null; }
      else value = NAME_KEYS.test(key) ? String(raw).toUpperCase() : String(raw);
      if (value == null) break;
      out.push({ fid: f.fid, key, profileKey: key, value, confidence: 0.95, source: 'portal-template', reason: `DS-160 ${pg ? pg.title : 'map'}${typeof tgt === 'object' ? ' (' + tgt.part + ')' : ''}` });
      break;
    }
  }
  return out;
}

/** Find a DS-160 Application ID (AA00 + 6 alphanumerics) in page text. */
function findApplicationId(text) {
  const m = /\b(AA00[A-Z0-9]{6})\b/.exec(String(text || '').toUpperCase());
  return m ? m[1] : null;
}
const TIMEOUT_TEXT = /(session (will )?(time ?out|expire)|timed? ?out in|your session (has )?expired|session timeout|inactive for)/i;

// ---------------- programmes / wizards ----------------
const PROGRAMS = [
  { id: 'ds160', country: 'United States', title: 'US visitor visa B1/B2 \u2014 DS-160', url: SRC.ds160, kind: 'form',
    india: true, fee: 'MRV fee US$185 (B, F, J and other non-petition visas); pay via the India scheduling site (consular exchange rate applies).',
    steps: [
      'Open the official DS-160 (ceac.state.gov/genniv). Choose your interview location (e.g. INDIA, MUMBAI).',
      'Note the Application ID and security answer. The session times out after about 20 minutes of inactivity: press "Save" often. Unsubmitted forms are kept 30 days.',
      'Jiv Browser fills each page from your profile (portal template) and shows a review first. Answer security/background questions yourself.',
      'Upload a compliant photo (JPEG, square 600\u20131200 px, \u2264240 KB).',
      'Review, then Sign and Submit YOURSELF. Print/save the confirmation page with the barcode (Capture \u2192 PDF).',
      'Create a profile on usvisascheduling.com, pay the MRV fee, then book the OFC (biometrics) and the interview (or dropbox if eligible).',
    ], sources: [SRC.ds160, SRC.ds160Faq, SRC.photo, SRC.fees, SRC.inVisas] },
  { id: 'schedule', country: 'United States', title: 'US appointment (India): OFC + interview', url: SRC.scheduling, kind: 'schedule', india: true,
    fee: 'MRV fee paid before booking; from 1 Jan 2025 one free reschedule, then a new fee is needed (reported by BAL/Ogletree).',
    steps: [
      'Sign in to usvisascheduling.com yourself (one account, one session). Use only the official site.',
      'Book two appointments: OFC/VAC biometrics first (at least 1 day before), then the consular interview at New Delhi, Mumbai, Chennai, Hyderabad or Kolkata.',
      'Renewal within 12 months of expiry (B1/B2, age 18+, no refusals): you may qualify for interview waiver/dropbox (centralised in New Delhi for B1/B2).',
      'Use the Slot finder only as a watcher: it reads the calendar you have open and alerts you. You confirm the booking yourself.',
    ], sources: [SRC.inVisas, SRC.waits, SRC.waiver, SRC.schedulingTos] },
  { id: 'f1', country: 'United States', title: 'US student F-1: DS-160 + SEVIS I-901', url: SRC.ds160, kind: 'form', india: true,
    fee: 'MRV US$185 + SEVIS I-901 US$350 (fmjfee.com).', steps: ['Get the signed I-20 from your school.', 'Pay the SEVIS I-901 fee at fmjfee.com and keep the receipt.', 'Complete the DS-160 (as above).', 'Book OFC + interview; F-1 waits in India are shorter (Hyderabad ~1 month, Mumbai ~4 months, Oct 2026).', 'Social-media accounts must be set to public for F/M/J applicants (US Embassy India).'], sources: [SRC.student, SRC.sevis, SRC.inVisas] },
  { id: 'esta', country: 'United States', title: 'ESTA (Visa Waiver Program)', url: SRC.esta, kind: 'form', india: false,
    fee: 'US$40 (since 30 Sep 2025).', steps: ['Only for citizens of Visa Waiver Program countries. Indian passport holders are NOT eligible and need a B1/B2 visa.', 'Use only esta.cbp.dhs.gov; look-alike sites charge extra.', 'Jiv Browser can fill personal/passport fields; you answer eligibility questions and pay yourself.'], sources: [SRC.esta] },
  { id: 'trv', country: 'Canada', title: 'Canada visitor visa (TRV) \u2014 IRCC Portal', url: SRC.trv, kind: 'form', india: true,
    fee: 'CAD 100 per person (family max CAD 500) + biometrics CAD 85 (family CAD 170), card payment in the portal.',
    steps: [
      'Sign in to the IRCC Portal (new version for most first-time adult applicants) or the IRCC secure account (GCKey).',
      'Answer the eligibility questions to get your personalised document checklist.',
      'Jiv Browser fills personal, passport, contact, employment and travel fields from your profile, page by page, with a review each time.',
      'Upload documents (passport bio page, bank statements, employment letter, itinerary, invitation, IMM 5645 family info, letter of explanation).',
      'Review and pay/submit YOURSELF. Then book biometrics at a VFS Global VAC in India within 30 days of the Biometric Instruction Letter.',
      'Check the IRCC processing-times tool for India.',
    ], sources: [SRC.trv, SRC.ircc, SRC.biometrics, SRC.ptimes] },
  { id: 'eta', country: 'Canada', title: 'Canada eTA', url: SRC.eta, kind: 'form', india: false,
    fee: 'CAD 7.', steps: ['Only for visa-exempt nationals (and the expanded-eTA nationalities listed by IRCC). India is not on either list: Indian passport holders need a visitor visa (TRV). If you hold a US non-immigrant visa or travelled to Canada in the last 10 years, the CAN+ process may simplify the TRV.', 'Use only canada.ca; never third-party "eTA services".'], sources: [SRC.eta, SRC.etaIneligible] },
  { id: 'vfs', country: 'Canada', title: 'Canada biometrics at VFS (India)', url: SRC.vfs, kind: 'booking', india: true,
    fee: 'Biometrics fee paid to IRCC with the application; the VFS appointment itself is free (optional paid services exist).',
    steps: ['Wait for the Biometric Instruction Letter (BIL) in your IRCC account.', 'Book at a VAC: Ahmedabad, Bengaluru, Chandigarh, Chennai, Hyderabad, Jalandhar, Kolkata, Mumbai, New Delhi or Pune.', 'Bring the BIL and passport. Biometrics are valid 10 years.', 'Jiv Browser can fill name/passport/contact fields; you pick and confirm the time.'], sources: [SRC.vfs, SRC.biometrics, SRC.fraudVfs] },
  { id: 'study', country: 'Canada', title: 'Canada study / work permit', url: SRC.study, kind: 'form', india: true, fee: 'Study permit CAD 150; work permit CAD 155 (+ biometrics).', steps: ['Apply in the IRCC Portal / secure account.', 'Study: letter of acceptance + provincial attestation letter (most applicants) + proof of funds.', 'Work: job offer / LMIA or LMIA-exempt offer number.'], sources: [SRC.study, SRC.work] },
  { id: 'super', country: 'Canada', title: 'Canada Super Visa (parents/grandparents)', url: SRC.superVisa, kind: 'form', india: true, fee: 'CAD 100 + biometrics.', steps: ['Invitation letter from the child/grandchild meeting the income threshold.', 'Private medical insurance (\u2265 CAD 100,000, \u2265 1 year).', 'Stays of up to 5 years per entry; multi-entry for up to 10 years.'], sources: [SRC.superVisa] },
];

const INDIA_TIPS = [
  { text: 'Fees: pay only what travel.state.gov and the scheduling site list (MRV US$185 for B1/B2 in Oct 2026). The US$250 "visa integrity fee" (law of 4 Jul 2025, charged at issuance) was still not being collected as of Oct 2026; check the official fee page before you pay.', label: 'official + secondary', url: SRC.fees },
  { text: 'Book only on usvisascheduling.com (official). Agents selling slots violate the rules; the Mission cancelled ~2,000 bot-made appointments in March 2025 and suspended the accounts.', label: 'official', url: SRC.botCancel },
  { text: 'New appointments are added continuously; once booked, you may be able to move your appointment up as new slots open (one free reschedule since 1 Jan 2025).', label: 'official', url: SRC.waits },
  { text: 'OFC (biometrics at a VAC) must be at least one day before the interview. You can choose any VAC city; pair it with your interview city.', label: 'official/secondary', url: SRC.inVisas },
  { text: 'B1/B2 wait times differ a lot by post (Oct 2026: Chennai ~7.5 months, Kolkata ~8.5, Hyderabad ~10.5, New Delhi ~11, Mumbai ~12). Choose the post with the earliest date you can travel to.', label: 'official data via news', url: SRC.waits },
  { text: 'Renewals within 12 months of expiry may qualify for interview waiver (dropbox), centralised in New Delhi for B1/B2.', label: 'official', url: SRC.waiver },
  { text: 'Applicants report cancellations appearing early in the morning IST (around 5\u20136 AM) and in bursts. This is anecdotal, not official.', label: 'community report (unverified)', url: '' },
  { text: 'Do not log in repeatedly: the site limits daily logins and shows "Access limitation" or "Login not allowed" when it detects automation. Remove automation extensions and wait 24 h if that happens.', label: 'official', url: SRC.cgiFaq },
  { text: 'Emergency (expedite) requests need an existing appointment and are made inside the scheduling system; weddings and graduations do not qualify.', label: 'official', url: SRC.waits },
];

/** India-specific checklists (Indian applicants) layered on the KB rows. */
const CHECKLISTS = {
  'US B1/B2 (India)': [
    'Passport valid at least 6 months beyond the stay, with the old passports that contain US visas',
    'DS-160 confirmation page (barcode) printed',
    'MRV fee receipt and appointment confirmation (OFC + interview)',
    'Photo meeting State Department rules (uploaded with the DS-160)',
    'Proof of employment: employer letter, recent salary slips (or business registration / ITR for self-employed)',
    'Bank statements (last 6 months) and income tax returns (last 2\u20133 years)',
    'Travel itinerary and, if visiting family, invitation letter (not required by law, may help explain the trip)',
    'Evidence of ties to India: property, family, return ticket plan',
    'Previous US visas and travel history',
  ],
  'Canada TRV (India)': [
    'Passport bio page and stamped pages (valid \u2265 6 months recommended)',
    'Personalised IRCC document checklist completed',
    'Bank statements (last 6 months), fixed deposits, income tax returns',
    'Employer letter (within 3 months: salary, start date, approved leave, manager contact) or business documents',
    'Travel itinerary, hotel bookings or invitation letter with host status proof',
    'Family information form IMM 5645',
    'Letter of explanation (purpose, ties to India, funding)',
    'Digital photo per IRCC specs',
    'Biometric Instruction Letter + VFS appointment (after applying)',
  ],
};

module.exports = { SRC, BOT_POLICY, DS160_PAGES, PROGRAMS, INDIA_TIPS, CHECKLISTS, builtinPlan, ds160Page, datePartValue, isDs160, findApplicationId, TIMEOUT_TEXT, normalize };
