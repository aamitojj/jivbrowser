# JIV Apply — preview

Open **JIV Apply** in the browser toolbar (or type `jiv://apply`). Add one applicant profile and save. Record target jobs, country, employer, sponsorship evidence and status in the local tracker. Open an HTTPS application page, enable AI-assisted mode and click **Job fill**. The local matcher proposes only exact known contact-field labels. Select individual fields and click Fill selected. Existing fields are skipped. Use the browser's existing file-upload approval flow and submit yourself.

No AI provider receives applicant values from this feature. Data is stored with OS-backed encryption, behind the existing profile PIN lock, when configured; private/Tor windows and unavailable OS encryption are blocked. Application status and sponsorship evidence are manually maintained. This is not a job crawler, automatic applicant, immigration eligibility evaluator or desktop control agent. Multiple profiles, job discovery, CV generation, platform-specific adapters, and separately permissioned desktop operation remain future work.

Tests: `node --test tests/unit/jobApply.test.js` (synthetic data only). Desktop smoke testing on an HTTPS test form is required before release.
