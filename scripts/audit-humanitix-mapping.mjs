import { readFileSync } from 'node:fs';
import { membershipReport, personReport } from '../src/utils/adminReports.js';
import { orderDisplayId } from '../src/utils/orders.js';

const records = JSON.parse(readFileSync(0, 'utf8'));
const issues = [];
for (const { reference, member, household, order, expected } of records) {
  const mismatches = [];
  if (!member || !household) {
    issues.push({ reference, fields: ['missing member or household'] });
    continue;
  }
  const review = member.importReview || {};
  if (!review.identityUnconfirmed && `${member.firstName || ''} ${member.lastName || ''}`.trim() !== expected.name) mismatches.push('name');
  if (!review.identityUnconfirmed && !review.dateOfBirthUnconfirmed && member.dob !== expected.dob) mismatches.push('date of birth');
  if (!review.emailUnconfirmed && household.email !== expected.email) mismatches.push('email');
  if (!review.sourceBuyerPhone && household.phone !== expected.phone) mismatches.push('contact phone');
  if (household.address !== expected.address) mismatches.push('street or town');
  if (household.postcode !== expected.postcode) mismatches.push('postcode');
  if (member.medical !== expected.notes) mismatches.push('medical or support notes');
  if (JSON.stringify(member.historicalConsents?.answers || []) !== JSON.stringify(expected.historicalConsents)) mismatches.push('historical consent answers');
  if (order?.totalPence !== expected.paid || order?.subtotalPence !== expected.price || order?.discountPence !== expected.price - expected.paid) mismatches.push('payment amount');
  if (orderDisplayId(order?.id, order) !== expected.orderReference) mismatches.push('order reference');
  const report = membershipReport('audit', member, new Date('2026-12-27T12:00:00Z'), household);
  const person = personReport({ firstName: member.firstName, lastName: member.lastName, junior: member.membershipTier === 'junior', lineIds: [] }, [], { ...member, household });
  if (report.emergencyContact !== expected.emergency) mismatches.push('member emergency contact');
  if (person.emergencyContact !== expected.emergency) mismatches.push('purchase emergency contact');
  if (member.membershipTier === 'adult' && !member.guardian && report.parent) mismatches.push('adult parent label');
  if (mismatches.length) issues.push({ reference, fields: mismatches });
}
console.log(JSON.stringify({ checked: records.length, mismatches: issues.length, issues }));
if (issues.length) process.exitCode = 1;