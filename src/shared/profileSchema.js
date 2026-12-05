'use strict';
/**
 * Profile schema used for the local profile form, the heuristic matcher and the LLM prompt.
 * Values are stored encrypted on disk (see src/main/store.js). Dates are always ISO YYYY-MM-DD.
 */
const GROUPS = [
  { id: 'personal', title: 'Personal details', fields: [
    ['surname', 'Surname / family name (as in passport)'],
    ['givenNames', 'Given names (as in passport)'],
    ['fullNameNative', 'Full name in native alphabet'],
    ['otherNames', 'Other names used (maiden, previous)'],
    ['sex', 'Sex', ['Male', 'Female', 'X / Other']],
    ['maritalStatus', 'Marital status', ['Single', 'Married', 'Divorced', 'Widowed', 'Separated', 'Civil partnership']],
    ['dateOfBirth', 'Date of birth', 'date'],
    ['placeOfBirthCity', 'Place of birth: city'],
    ['placeOfBirthCountry', 'Place of birth: country'],
    ['nationality', 'Nationality (citizenship)'],
    ['otherNationalities', 'Other nationalities (if any)'],
    ['nationalId', 'National ID number'],
  ] },
  { id: 'passport', title: 'Passport', fields: [
    ['passportNumber', 'Passport number'],
    ['passportType', 'Passport type', ['Regular / Ordinary', 'Official', 'Diplomatic', 'Other']],
    ['passportIssuingCountry', 'Issuing country'],
    ['passportIssuePlace', 'Place of issue (city)'],
    ['passportIssuingAuthority', 'Issuing authority'],
    ['passportIssueDate', 'Date of issue', 'date'],
    ['passportExpiryDate', 'Date of expiry', 'date'],
  ] },
  { id: 'contact', title: 'Contact', fields: [
    ['email', 'Email address'],
    ['phone', 'Phone number (with country code)'],
    ['emergencyContactName', 'Emergency contact name'],
    ['emergencyContactPhone', 'Emergency contact phone'],
  ] },
  { id: 'address', title: 'Home address', fields: [
    ['addressLine1', 'Home address line 1'],
    ['addressLine2', 'Home address line 2'],
    ['city', 'City'],
    ['stateProvince', 'State / province'],
    ['postalCode', 'Postal / ZIP code'],
    ['country', 'Country of residence'],
  ] },
  { id: 'travel', title: 'Trip', fields: [
    ['destinationCountry', 'Destination country'],
    ['purposeOfTrip', 'Purpose of trip', ['Tourism', 'Business', 'Visiting family/friends', 'Transit', 'Study', 'Medical', 'Other']],
    ['intendedArrivalDate', 'Intended arrival date', 'date'],
    ['intendedDepartureDate', 'Intended departure date', 'date'],
    ['lengthOfStayDays', 'Length of stay (days)'],
    ['cityOfEntry', 'City / port of entry'],
    ['flightDetails', 'Flight numbers / booking reference'],
    ['hotelName', 'Hotel / host name'],
    ['addressInDestination', 'Address during stay'],
    ['whoPays', 'Who pays for the trip', ['Self', 'Employer', 'Family member', 'Host / sponsor', 'Other']],
    ['travelCompanions', 'Travel companions (names)'],
  ] },
  { id: 'employment', title: 'Employment / education', fields: [
    ['occupation', 'Occupation'],
    ['jobTitle', 'Job title'],
    ['employerName', 'Employer / school name'],
    ['employerAddress', 'Employer / school address'],
    ['employerPhone', 'Employer phone'],
    ['employmentStartDate', 'Employed since', 'date'],
  ] },
  { id: 'financial', title: 'Financial', fields: [
    ['monthlyIncome', 'Monthly income (with currency)'],
    ['bankName', 'Bank name'],
    ['bankBalance', 'Current / closing bank balance (with currency)'],
    ['bankStatementPeriod', 'Bank statement period'],
    ['tripBudget', 'Funds available for the trip (with currency)'],
    ['sponsorName', 'Sponsor name (if someone else pays)'],
    ['sponsorRelationship', 'Sponsor relationship'],
  ] },
  { id: 'family', title: 'Family', fields: [
    ['fatherSurname', "Father's surname"],
    ['fatherGivenNames', "Father's given names"],
    ['motherSurname', "Mother's surname"],
    ['motherGivenNames', "Mother's given names"],
    ['spouseFullName', "Spouse's full name"],
    ['spouseDateOfBirth', "Spouse's date of birth", 'date'],
    ['numberOfChildren', 'Number of children'],
  ] },
  { id: 'history', title: 'Travel and visa history', fields: [
    ['previousVisits', 'Previous visits to destination (dates)'],
    ['previousVisas', 'Previous visas held (country, type, dates)'],
    ['countriesVisited', 'Countries visited in the last 10 years'],
    ['previousRefusals', 'Previous visa refusals', ['No', 'Yes']],
    ['previousRefusalDetails', 'Refusal details (if yes)'],
    ['criminalRecord', 'Any criminal convictions', ['No', 'Yes']],
  ] },
];

const FIELDS = [];
for (const g of GROUPS) {
  for (const [key, label, typeOrOptions] of g.fields) {
    FIELDS.push({
      key, label, group: g.id,
      type: Array.isArray(typeOrOptions) ? 'select' : (typeOrOptions || 'text'),
      options: Array.isArray(typeOrOptions) ? typeOrOptions : undefined,
    });
  }
}
const KEYS = FIELDS.map((f) => f.key);
/** Keys that are identity-sensitive: never sent to a cloud LLM in privacy mode. */
const SENSITIVE = new Set(['passportNumber', 'nationalId', 'dateOfBirth', 'passportIssueDate', 'passportExpiryDate',
  'phone', 'email', 'addressLine1', 'addressLine2', 'postalCode', 'monthlyIncome', 'spouseDateOfBirth', 'emergencyContactPhone', 'employerPhone',
  'bankBalance', 'bankName', 'tripBudget', 'criminalRecord']);

module.exports = { GROUPS, FIELDS, KEYS, SENSITIVE };
