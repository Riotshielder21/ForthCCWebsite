import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReplacementVolunteerPrice, applyVolunteerBenefits, DEFAULT_VOLUNTEER_BENEFITS as tiers, needsVolunteerRenewal, normaliseVolunteerLevels, validateVolunteerBenefits, volunteerLevelLabel, volunteerProfileLabels, volunteerBenefitText, volunteerBenefitList, volunteerBenefitsEmail, volunteerPrivileges } from './volunteering.js';
import { clubYearOf } from './clubYear.js';
import { calculateCart } from './pricing.js';
import { volunteerCancellationPhases } from './volunteerCancellation.js';

const now = new Date('2027-04-01T12:00:00Z');
const member = (tier, active = true) => ({ volunteer: { inducted: true, years: { 2027: { active, tier, benefits: ['Free key hire'] } } } });

test('volunteer benefits emails capitalise greetings, use real bullets and sign off in both formats', () => {
  const products = [{ id: 'boat-hire', name: 'Boat & kit hire' }, { id: 'keyhire', name: 'Boathouse access' }];
  const email = volunteerBenefitsEmail({ name: ' jack watt ', tier: tiers[2], year: 2026, products });
  assert.ok(email.body.startsWith('Hi Jack Watt,\n\n'));
  assert.match(email.html, /<p>Hi Jack Watt,<\/p>/);
  const benefits = volunteerBenefitList(tiers[2], products);
  assert.equal(benefits.length, 4);
  assert.equal((email.html.match(/<li>/g) || []).length, benefits.length);
  for (const benefit of benefits) assert.ok(email.body.includes(`- ${benefit}`));
  assert.match(email.html, /<li>Free Boat &amp; kit hire<\/li>/);
  assert.ok(email.body.endsWith('Thank you,\n\nForth Canoe Club'));
  assert.ok(email.html.endsWith('<p>Thank you,</p><p>Forth Canoe Club</p></body></html>'));
  assert.doesNotMatch(email.html, /<br|white-space|max-width|\swidth=/);
  assert.match(email.body, /details\. Monthly payments/);
  assert.match(email.body, /club year 2026\/2027/);
});

test('volunteer benefits email escapes user content and preserves existing mixed-case names', () => {
  const tier = { ...tiers[0], freeProductIds: [], extra: 'Help <script>alert("x")</script>' };
  const email = volunteerBenefitsEmail({ name: "anne-marie o'neill McDonald <img>", tier, year: 2026 });
  assert.ok(email.body.startsWith("Hi Anne-Marie O'Neill McDonald <Img>,"));
  assert.doesNotMatch(email.html, /<script>|<img>/i);
  assert.match(email.html, /&lt;script&gt;/);
  assert.match(email.html, /&lt;Img&gt;/);
  assert.match(volunteerBenefitsEmail({ name: 'élise dúpont', tier, year: 2026 }).body, /^Hi Élise Dúpont,/);
});
const people = [{ membershipId: 'm1', lineIds: ['line'] }];
const line = { id: 'gold-sub', lineId: 'line', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', basePrice: 25, allowMonthly: true };
const price = (tier, item = line, holders = people, records = new Map([['m1', member(tier)]])) => applyVolunteerBenefits([item], holders, records, tiers, now)[0];

test('20+, 40+ and 60+ volunteer subscription rates are exact, never negative and apply to Blue and Gold only', () => {
  assert.equal(price('20').basePrice, 20);
  assert.equal(price('40').basePrice, 15);
  assert.equal(price('60').basePrice, 0);
  assert.equal(price('20', { ...line, basePrice: 3 }).basePrice, 0);
  assert.equal(price('40', { ...line, basePrice: 8 }).basePrice, 8);
  assert.equal(price('20', { ...line, id: 'blue-sub' }).basePrice, 20);
  assert.equal(price('40', { ...line, id: 'blue-sub' }).basePrice, 15);
  assert.equal(price('60', { ...line, id: 'coaching' }).basePrice, 25);
  assert.equal(price('60', { ...line, id: 'membership-adult' }).basePrice, 25);
  assert.equal(volunteerBenefitText(tiers[1]), 'Blue and Gold subscriptions at up to £15/month. Free boat-hire. Free keyhire');
});

test('discounted monthly rates also determine the annual and prorated upfront prices', () => {
  const annual = calculateCart([price('20')], true, null, now);
  const original = calculateCart([line], true, null, now);
  assert.equal(annual.items[0].displayPrice, original.items[0].displayPrice * 0.8);
  assert.equal(calculateCart([price('40')], false, null, now).items[0].monthlyAmount, 15);
});

test('benefits require induction, activation and the correct year; shared lines cannot discount another person', () => {
  assert.equal(price('20', line, people, new Map()).basePrice, 25);
  assert.equal(price('20', line, people, new Map([['m1', member('20', false)]])).basePrice, 25);
  assert.equal(price('20', { ...line, clubYearPart: 'next' }).basePrice, 25);
  assert.equal(price('60', line, [...people, { membershipId: 'm2', lineIds: ['line'] }]).basePrice, 25);
  const uninducted = member('60'); uninducted.volunteer.inducted = false;
  assert.equal(price('60', line, people, new Map([['m1', uninducted]])).basePrice, 25);
  assert.equal(price('20', { ...line, id: 'keyhire' }).basePrice, 0);
  assert.equal(price('20', { ...line, id: 'boat-hire' }).basePrice, 25);
  assert.equal(price('40', { ...line, id: 'boat-hire' }).basePrice, 0);
  assert.deepEqual(volunteerPrivileges(member('40'), tiers, now).map((privilege) => privilege.productId), ['boat-hire', 'keyhire']);
});

test('a migration volunteer price covers only the chosen holder and ends with the offered club year', () => {
  const lines = [{ ...line, basePrice: 30 }, { ...line, lineId: 'other', basePrice: 30 }, { ...line, id: 'keyhire', lineId: 'key', basePrice: 15 }];
  const holders = [{ membershipId: 'm1', lineIds: ['line', 'key'] }, { membershipId: 'm2', lineIds: ['other'] }];
  const offer = { productId: 'gold-sub', hours: 40, year: 2027 };
  const result = applyReplacementVolunteerPrice(lines, holders, tiers, offer, 'line', now);
  assert.deepEqual(result.lines.map((item) => item.basePrice), [15, 30, 15]);
  assert.equal(result.lines[0].replacementVolunteerBenefit, true);
  assert.equal(result.lines[0].volunteerBenefit, undefined);
  assert.equal(holders[0].volunteer, undefined);
  assert.equal(calculateCart(result.lines, false, null, now).items[0].renewalAmount, 30);
  assert.equal(calculateCart(result.lines, true, null, now).items[0].yearlyAmount, 360);
  assert.equal(applyReplacementVolunteerPrice(lines, holders, tiers, { ...offer, hours: 20 }, 'line', now).lines[0].basePrice, 25);
  assert.equal(applyReplacementVolunteerPrice(lines, holders, tiers, offer, 'line', new Date('2028-03-01T00:00:00Z')).lines[0].basePrice, 30);
  assert.equal(applyReplacementVolunteerPrice([{ ...lines[0], clubYearPart: 'next' }], holders, tiers, offer, 'line', now).lines[0].basePrice, 30);
  assert.ok(applyReplacementVolunteerPrice(lines, [...holders, { membershipId: 'm3', lineIds: ['line'] }], tiers, offer, 'line', now).error);
  assert.ok(applyReplacementVolunteerPrice(lines, holders, tiers, offer, 'key', now).error);
  assert.ok(applyReplacementVolunteerPrice(lines, holders, [], offer, 'line', now).error);
});

test('yearly volunteer renewal is independent of next-year membership and paid benefits', () => {
  const current = { ...member('40'), clubYears: [2027, 2028], entitlements: [{ productId: 'boat-hire', clubYear: 2028 }] };
  assert.equal(needsVolunteerRenewal(current, 2028), true);
  current.volunteer.years[2028] = { active: true, tier: '20' };
  assert.equal(needsVolunteerRenewal(current, 2028), false);
  assert.match(volunteerProfileLabels(current, now).join(' '), /Inducted volunteer.*Active volunteer.*Free key hire/);
});

test('levels are validated and other benefits describe manual CVC or Tully, not an automatic course discount', () => {
  assert.equal(validateVolunteerBenefits({ tiers }).error, undefined);
  assert.equal(validateVolunteerBenefits({ tiers: tiers.slice(1) }).error, undefined, 'levels can be deleted');
  const added = { id: 'level-abc123', hours: 10, title: 'Taster', description: '', extra: '', monthlyDiscount: 2, monthlyCap: null, freeProductIds: [] };
  assert.deepEqual(validateVolunteerBenefits({ tiers: [...tiers, added] }).value.map((tier) => tier.id), ['level-abc123', '20', '40', '60']);
  assert.ok(validateVolunteerBenefits({ tiers: [] }).error);
  assert.ok(validateVolunteerBenefits({ tiers: [null, tiers[1], tiers[2]] }).error);
  assert.ok(validateVolunteerBenefits({ tiers: tiers.map((tier) => ({ ...tier, monthlyCap: -1 })) }).error);
  assert.ok(validateVolunteerBenefits({ tiers: [tiers[0], { ...tiers[1], hours: 20 }] }).error, 'hours must differ');
  assert.ok(validateVolunteerBenefits({ tiers: [tiers[0], { ...tiers[1], id: '20' }] }).error, 'ids must differ');
  assert.ok(validateVolunteerBenefits({ tiers: [{ ...tiers[0], title: ' ' }] }).error, 'title required');
  assert.ok(validateVolunteerBenefits({ tiers: [{ ...tiers[0], id: 'Bad id' }] }).error);
  const text = volunteerBenefitText(tiers[2]);
  assert.match(text, /25% off CVC or camping paid for at our Tully/);
  assert.doesNotMatch(text, /coaching/);
});

test('levels saved before titles existed keep their defaults, and labels use stored hours', () => {
  const [legacy] = normaliseVolunteerLevels([{ id: '60', hours: 60, monthlyDiscount: 0, monthlyCap: 0, freeProductIds: [] }]);
  assert.equal(legacy.title, 'Core Team');
  assert.match(legacy.extra, /Tully/);
  assert.equal(normaliseVolunteerLevels(undefined).length, 3);
  assert.equal(volunteerLevelLabel([{ id: 'level-x', hours: 80 }], 'level-x'), '80+ hours');
  assert.equal(volunteerLevelLabel([], '40'), '40+ hours');
  const member = { volunteer: { inducted: true, years: { [clubYearOf(now)]: { active: true, tier: 'level-x', hours: 80 } } } };
  assert.match(volunteerProfileLabels(member, now).join(' '), /Active volunteer \(80\+ hours\)/);
});

test('scheduled cancellation preserves all items in the paid phase and the unrelated item afterwards', () => {
  const subscription = { current_period_end: 200, cancel_at: 900, items: { data: [
    { id: 'free', price: { id: 'p1' }, quantity: 1 }, { id: 'paid', price: { id: 'p2' }, quantity: 2 }
  ] } };
  const result = volunteerCancellationPhases(subscription, { current_phase: { start_date: 100 } }, 'free');
  const params = Object.fromEntries(result.params);
  assert.equal(result.endsAt, 200);
  assert.equal(params['phases[0][items][0][price]'], 'p1');
  assert.equal(params['phases[0][items][1][price]'], 'p2');
  assert.equal(params['phases[1][items][0][price]'], 'p2');
  assert.equal(params['phases[1][items][0][quantity]'], '2');
  assert.equal(params['phases[1][end_date]'], '900', 'an end the member asked for is kept');
  assert.equal(params['end_behavior'], 'cancel');
  assert.equal(params['proration_behavior'], 'none');
  const continuing = Object.fromEntries(volunteerCancellationPhases({ ...subscription, cancel_at: null }, { current_phase: { start_date: 100 } }, 'free').params);
  assert.deepEqual([continuing['phases[1][iterations]'], continuing['phases[1][end_date]'], continuing['end_behavior'], continuing['phases[1][items][0][price]']],
    ['1', undefined, 'release', 'p2'], 'without an end the other items carry on after the schedule is released');
  assert.throws(() => volunteerCancellationPhases({ ...subscription, discounts: [{}] }, {}, 'free'), /additional billing/);
  const whole = volunteerCancellationPhases({ ...subscription, items: { data: [subscription.items.data[0]] } }, { current_phase: { start_date: 100 } }, 'free');
  assert.equal(Object.fromEntries(whole.params)['phases[1][start_date]'], undefined, 'nothing else is charged when the final item ends');
});
