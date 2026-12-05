'use strict';
const test = require('node:test'); const assert = require('node:assert');
const m = require('../../src/shared/matcher');

test('matchField maps common visa labels', () => {
  const cases = [
    ['Surname (as in passport)', 'surname'], ['Given name(s)', 'givenNames'], ['Date of birth', 'dateOfBirth'],
    ['Passport number', 'passportNumber'], ['Passport Book Number', null], ["Father's surname", 'fatherSurname'],
    ['Email address', 'email'], ['Purpose of visit', 'purposeOfTrip'], ['Intended date of arrival', 'intendedArrivalDate'],
    ['Country of residence', 'country'], ['Nationality', 'nationality'], ['Marital status', 'maritalStatus'],
    ['Have you ever been refused a visa?', 'previousRefusals'], ['Name of employer', 'employerName'], ['Nom', 'surname'],
    ['Date of expiry', 'passportExpiryDate'], ['City / town', 'city'],
  ];
  for (const [label, key] of cases) {
    const r = m.matchField({ label });
    if (key === null) continue;
    assert.ok(r, `no match for ${label}`); assert.strictEqual(r.key, key, label);
  }
});

test('dateFormatFor / formatDate', () => {
  assert.strictEqual(m.dateFormatFor({ type: 'date' }), 'YYYY-MM-DD');
  assert.strictEqual(m.dateFormatFor({ placeholder: 'DD/MM/YYYY' }), 'DD/MM/YYYY');
  assert.strictEqual(m.dateFormatFor({ label: 'Date of birth (DD-MMM-YYYY)' }), 'DD-MMM-YYYY');
  assert.strictEqual(m.formatDate('1990-03-14', 'DD-MMM-YYYY'), '14-MAR-1990');
  assert.strictEqual(m.formatDate('1990-03-14', 'MM/DD/YYYY'), '03/14/1990');
  assert.strictEqual(m.formatDate('1990-03-14', 'DD.MM.YYYY'), '14.03.1990');
});

test('matchOption handles codes and aliases', () => {
  const opts = [{ value: 'IN', label: 'India' }, { value: 'US', label: 'United States' }, { value: 'GB', label: 'United Kingdom' }];
  assert.strictEqual(m.matchOption(opts, 'India').value, 'IN');
  assert.strictEqual(m.matchOption(opts, 'USA').value, 'US');
  assert.strictEqual(m.matchOption(opts, 'UK').value, 'GB');
  const sex = [{ value: 'F', label: 'Female' }, { value: 'M', label: 'Male' }];
  assert.strictEqual(m.matchOption(sex, 'Female').value, 'F');
  const purpose = [{ value: 'business', label: 'Business' }, { value: 'tourism', label: 'Tourism / sightseeing' }];
  assert.strictEqual(m.matchOption(purpose, 'Tourism').value, 'tourism');
});

test('heuristicPlan builds values from profile', () => {
  const fields = [
    { fid: 'a', kind: 'text', label: 'Surname' },
    { fid: 'b', kind: 'text', label: 'Date of birth', placeholder: 'DD/MM/YYYY' },
    { fid: 'c', kind: 'select', label: 'Nationality', options: [{ value: 'IN', label: 'India' }] },
    { fid: 'd', kind: 'text', label: 'Something unrelated' },
  ];
  const plan = m.heuristicPlan(fields, { surname: 'DOE', dateOfBirth: '1990-03-14', nationality: 'India' });
  const by = Object.fromEntries(plan.map((p) => [p.fid, p.value]));
  assert.deepStrictEqual(by, { a: 'DOE', b: '14/03/1990', c: 'IN' });
});
