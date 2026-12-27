import test from 'node:test';
import assert from 'node:assert/strict';
import { needsRenewal, needsExternalServiceRenewal, manualRenewalGroup, manualRenewalMatchesGroup, renewalBasket, renewalChoice, renewalPreviousPrices, renewalEmail, renewalRound, renewalWindow } from './renewals.js';
import { clubYearDates } from './clubYear.js';

const catalog = [
  { id: 'membership-adult', category: 'MEMBERSHIP', membershipTier: 'adult' },
  { id: 'membership-junior', category: 'MEMBERSHIP', membershipTier: 'junior' },
  { id: 'membership-family', category: 'MEMBERSHIP', membershipTier: 'family' },
  { id: 'justgo', category: 'MEMBERSHIP', membershipTier: 'adult', type: 'external' },
  { id: 'locker', category: 'SERVICES', pricingMode: 'fixed' },
  { id: 'coaching', category: 'SUBSCRIPTIONS', pricingMode: 'subscription' },
  { id: 'hoodie', category: 'MERCHANDISE' }
];
const january = new Date('2028-01-10T12:00:00Z');
const end = clubYearDates(2027).end.getTime();
const counter = () => { let next = 0; return () => `id${++next}`; };

test('manual renewal groups distinguish active, expiry age and unconfirmed sandbox records', () => {
  const now = new Date('2027-01-15T12:00:00Z');
  const contact = { source: 'justgo-sandbox', contactOnly: true, sandboxLastMembershipEnd: '2026-01-15T12:00:00Z' };
  assert.equal(manualRenewalGroup(contact, now), 'expired-recent');
  assert.equal(manualRenewalGroup({ ...contact, sandboxLastMembershipEnd: '2026-01-15T11:59:59Z' }, now), 'expired-old');
  assert.equal(manualRenewalGroup({ ...contact, sandboxLastMembershipEnd: '2026-01-15T12:00:01Z' }, now), 'expired-recent');
  assert.equal(manualRenewalGroup({ ...contact, sandboxLastMembershipEnd: null }, now), 'unconfirmed');
  assert.equal(manualRenewalGroup({ ...contact, status: 'active' }, now), null);
  assert.equal(manualRenewalGroup({ ...contact, sandboxLastMembershipEnd: '2027-06-01' }, now), 'unconfirmed');
  assert.equal(manualRenewalGroup({ status: 'active', renewalMethod: 'website', validUntil: '2027-03-01' }, now), 'active');
  assert.equal(manualRenewalGroup({ status: 'active', renewalMethod: 'justgo', validUntil: '2028-03-01', lastJustgoSync: '2026-02-28' }, now), 'unconfirmed');
  assert.equal(manualRenewalGroup({ status: 'expired', validUntil: '2025-03-01' }, now), 'expired-old');
  assert.equal(manualRenewalGroup({ ...contact, justgoProfile: { suspended: true } }, now), null);
  assert.equal(manualRenewalGroup({ ...contact, membershipAccessEndsAt: '2026-01-01' }, now), null);
  assert.equal(manualRenewalGroup({ ...contact, sandboxLastMembershipEnd: '2027-02-28T12:00:00Z' }, new Date('2028-02-29T12:00:00Z')), 'expired-recent');
  assert.equal(manualRenewalGroup({ ...contact, sandboxLastMembershipEnd: '2027-02-28T11:59:59Z' }, new Date('2028-02-29T12:00:00Z')), 'expired-old');
});

test('unknown renewal method excludes verified routes and current-year JustGo membership', () => {
  const now = new Date('2027-03-10T12:00:00Z');
  const member = { status: 'expired', validUntil: '2027-03-01', justgoSyncStatus: 'synced', lastJustgoSync: '2027-03-02',
    justgoProfile: { membershipStatus: 'Expired' } };
  const matches = (entry) => manualRenewalMatchesGroup(entry, 'unknown-method', now);
  assert.equal(matches(member), true);
  assert.equal(matches({ ...member, externalMembershipRenewal: { verifiedBy: 'staff' } }), false);
  assert.equal(matches({ ...member, renewalMethod: 'website' }), false);
  assert.equal(matches({ ...member, subscriptionItems: [{ membershipAutoRenew: true, status: 'active' }] }), false);
  assert.equal(matches({ ...member, status: 'active', validUntil: '2028-03-01', justgoProfile: { membershipStatus: 'Approved', membershipActive: true } }), false);
  assert.equal(matches({ ...member, status: 'active', validUntil: '2028-03-01', lastJustgoSync: '2027-02-28', justgoProfile: { membershipStatus: 'Active', membershipActive: true } }), true);
  assert.equal(matches({ ...member, status: 'active', validUntil: '2028-03-01', justgoProfile: { membershipStatus: 'Expired' } }), true);
  assert.equal(matches({ status: 'active' }), true, 'unknown dates remain reviewable');
  assert.equal(matches({}), true, 'legacy records with missing status remain reviewable');
  assert.equal(matches({ ...member, status: 'cancelled' }), false);
  assert.equal(matches({ ...member, justgoProfile: { suspended: true } }), false);
});

test('renewal window opens 1 January, is scheduled from 1 February and links expire at the start of 22 March', () => {
  const window = renewalWindow(january);
  assert.equal(window.clubYear, 2027);
  assert.equal(window.renewalYear, 2028);
  assert.equal(window.opens.toISOString(), '2028-01-01T00:00:00.000Z');
  assert.equal(window.scheduledFrom.toISOString(), '2028-02-01T00:00:00.000Z');
  assert.equal(window.reminderFrom.toISOString(), '2028-02-15T00:00:00.000Z');
  assert.equal(window.closes.toISOString(), '2028-03-01T00:00:00.000Z');
  assert.equal(window.expiresAt.toISOString(), '2028-03-22T00:00:00.000Z');
});

test('only active website members whose cover ends this club year need renewing', () => {
  const member = { status: 'active', renewalMethod: 'website', validUntil: end };
  assert.equal(needsRenewal(member, january), true);
  assert.equal(needsRenewal({ ...member, renewalMethod: 'justgo' }, january), false);
  assert.equal(needsRenewal({ ...member, externalMembershipRenewal: { verifiedBy: 'staff' } }, january), false,
    'staff-verified external membership renewals are excluded');
  assert.equal(needsExternalServiceRenewal({ ...member, renewalMethod: 'justgo', externalMembershipRenewal: { verifiedBy: 'staff' } }, january), true);
  assert.equal(needsExternalServiceRenewal(member, january), false);
  assert.equal(needsRenewal({ ...member, contactOnly: true }, january), false);
  assert.equal(needsRenewal({ ...member, status: 'expired' }, january), false);
  assert.equal(needsRenewal({ ...member, validUntil: clubYearDates(2028).end.getTime() }, january), false);
  assert.equal(needsRenewal({ ...member, validUntil: end }, new Date(end + 1000)), false);
});

test('members who already hold next year are not emailed, even without their extras', () => {
  const member = { status: 'active', renewalMethod: 'website', validUntil: end, clubYears: [2027] };
  assert.equal(needsRenewal(member, january), true);
  assert.equal(needsRenewal({ ...member, clubYears: [2027, 2028] }, january), false);
  assert.equal(needsRenewal({ ...member, clubYears: ['2028'] }, january), false);
});

test('verified basket renewals work for imported members without assuming their payment route', () => {
  const member = { status: 'active', validUntil: end, membershipTier: 'adult', source: 'justgo', justgoSyncStatus: 'synced' };
  assert.equal(needsRenewal(member, january), false, 'an import alone does not establish a payment route');
  const verified = { ...member, basketMembershipRenewal: { verifiedBy: 'staff@example.test' } };
  assert.equal(needsRenewal(verified, january), true);
  assert.equal(needsRenewal({ ...verified, externalMembershipRenewal: { verifiedBy: 'staff' } }, january), false);
  assert.equal(needsRenewal({ ...verified, contactOnly: true }, january), false);
  const basket = renewalBasket([verified], catalog, 2027, counter());
  assert.deepEqual(basket.items.map((item) => item.id), ['membership-adult']);
  assert.equal(basket.subscriptionsContinue, false);
  const automatic = { ...verified, subscriptionItems: [{ productId: 'membership-adult', clubYear: 2028, interval: 'year', status: 'active', membershipAutoRenew: true }] };
  assert.equal(needsRenewal(automatic, january), false, 'a later automatic membership renewal takes precedence');
  assert.equal(needsRenewal({ ...verified, stripeMembershipSubscriptionId: 'sub_legacy' }, january), false);
  assert.deepEqual(renewalBasket([{ ...verified, stripeMembershipSubscriptionId: 'sub_legacy' }], catalog, 2027, counter()).items, [],
    'a legacy automatic membership does not appear on an existing basket link');
  assert.deepEqual(renewalBasket([automatic], catalog, 2027, counter()).items, [], 'an active automatic renewal is not bought again');
});

test('scheduled emails go on 1 February and a reminder on 15 February only', () => {
  assert.equal(renewalRound(january), null);
  assert.equal(renewalRound(new Date('2028-01-31T23:59:00Z')), null);
  assert.equal(renewalRound(new Date('2028-02-01T09:00:00Z')), 'first');
  assert.equal(renewalRound(new Date('2028-02-14T23:59:00Z')), 'first');
  assert.equal(renewalRound(new Date('2028-02-15T09:00:00Z')), 'reminder');
  assert.equal(renewalRound(new Date('2028-02-29T12:00:00Z')), 'reminder');
  assert.equal(renewalRound(new Date('2028-03-01T09:00:00Z')), null);
});

test('renewal basket shares one family membership and carries this year\'s services', () => {
  const members = [
    { id: 'm1', firstName: 'Ann', lastName: 'Lee', dob: '1980-01-01', membershipTier: 'family', entitlements: [{ productId: 'locker', clubYear: 2027 }, { productId: 'locker', clubYear: 2027 }, { productId: 'hoodie', clubYear: 2027 }] },
    { id: 'm2', firstName: 'Bo', lastName: 'Lee', dob: '2015-01-01', membershipTier: 'family', entitlements: [{ productId: 'locker', clubYear: 2026 }, { productId: 'locker', clubYear: 2027, endedAt: 1 }] }
  ];
  const basket = renewalBasket(members, catalog, 2027, counter());
  assert.deepEqual(basket.items, [{ id: 'membership-family', lineId: 'id3' }, { id: 'locker', lineId: 'id4' }]);
  assert.deepEqual(basket.people.map((person) => [person.membershipId, person.returning, person.lineIds]), [['m1', true, ['id3', 'id4']], ['m2', true, ['id3']]]);
  assert.equal(basket.billingMode, 'annual');
});

test('renewal basket gives individual memberships and leaves subscriptions, which carry on, out', () => {
  const members = [
    { id: 'm1', membershipTier: 'junior', subscriptionItems: [{ productId: 'coaching', clubYear: 2027, interval: 'month', status: 'active' }],
      entitlements: [{ productId: 'coaching', clubYear: 2027 }] },
    { id: 'm2', membershipTier: 'adult', subscriptionItems: [{ productId: 'coaching', clubYear: 2027, interval: 'month', status: 'cancelled' }] },
    { id: 'm3', membershipTier: 'adult', entitlements: [{ productId: 'retired', clubYear: 2027 }] }
  ];
  const basket = renewalBasket(members, catalog, 2027, counter());
  assert.deepEqual(basket.items.map((item) => item.id), ['membership-junior', 'membership-adult', 'membership-adult']);
  assert.deepEqual(basket.people[0].lineIds, ['id4']);
  assert.deepEqual([basket.billingMode, basket.subscriptionsContinue], ['annual', true]);
  assert.equal(renewalBasket([members[1]], catalog, 2027, counter()).subscriptionsContinue, false, 'a cancelled one does not carry on');
  const stopping = { id: 'm4', membershipTier: 'adult', subscriptionItems: [{ productId: 'coaching', clubYear: 2027, interval: 'month', status: 'active', endsAt: new Date('2028-03-01T00:00:00Z') }] };
  assert.equal(renewalBasket([stopping], catalog, 2027, counter()).subscriptionsContinue, false, 'nor one stopping when the renewal year starts');
});

test('auto-renewing members are not asked to buy membership again, but still get service renewals', () => {
  const member = { id: 'm1', firstName: 'Ann', membershipTier: 'adult',
    subscriptionItems: [{ productId: 'membership-adult', clubYear: 2028, interval: 'year', status: 'active', membershipAutoRenew: true }],
    entitlements: [{ productId: 'locker', clubYear: 2027 }] };
  const basket = renewalBasket([member], catalog, 2027, counter());
  assert.deepEqual(basket.items.map((item) => item.id), ['locker']);
  assert.equal(basket.subscriptionsContinue, true);
  const email = renewalEmail({ renewalYear: 2028, basket: { ...basket, catalog, link: 'https://site/membership?renew=k', expiresAt: renewalWindow(january).expiresAt } });
  assert.match(email.subject, /services for 2028\/29/);
  assert.doesNotMatch(email.body, /membership-adult/);
});

test('a verified external renewal is omitted from a mixed basket without dropping services', () => {
  const basket = renewalBasket([
    { id: 'm1', membershipTier: 'adult', externalMembershipRenewal: { verifiedBy: 'staff' }, entitlements: [{ productId: 'locker', clubYear: 2027 }] },
    { id: 'm2', membershipTier: 'junior' }
  ], catalog, 2027, counter());
  assert.deepEqual(basket.items.map((item) => item.id), ['membership-junior', 'locker']);
  assert.equal(basket.people.find((person) => person.membershipId === 'm1').lineIds.length, 1);
  const serviceOnly = renewalBasket([{ id: 'm1', externalMembershipRenewal: { verifiedBy: 'staff' }, entitlements: [{ productId: 'locker', clubYear: 2027 }] }], catalog, 2027, counter());
  const email = renewalEmail({ renewalYear: 2028, basket: { ...serviceOnly, catalog, link: 'https://site.test/renew', expiresAt: renewalWindow(january).expiresAt } });
  assert.doesNotMatch(email.body, /Ignore the basket/);
});

test('family members retain independent external renewal decisions', () => {
  const basket = renewalBasket([
    { id: 'm1', membershipTier: 'family', externalMembershipRenewal: { verifiedBy: 'staff' } },
    { id: 'm2', membershipTier: 'family' }
  ], catalog, 2027, counter());
  const familyLine = basket.items.find((item) => item.id === 'membership-family');
  assert.ok(familyLine);
  assert.ok(!basket.people.find((person) => person.membershipId === 'm1').lineIds.includes(familyLine.lineId));
  assert.ok(basket.people.find((person) => person.membershipId === 'm2').lineIds.includes(familyLine.lineId));
});

test('renewal basket lists the oldest first, so an adult is the family contact', () => {
  const members = [
    { id: 'child', membershipTier: 'family', dob: '2015-04-21' },
    { id: 'undated', membershipTier: 'family' },
    { id: 'parent', membershipTier: 'family', dob: '1985-09-03' }
  ];
  assert.deepEqual(renewalBasket(members, catalog, 2027, counter()).people.map((person) => person.membershipId), ['parent', 'child', 'undated']);
});

test('renewal lines are for next year until 1 March, then this year', () => {
  assert.equal(renewalChoice(2028, january), 'next');
  assert.equal(renewalChoice(2028, new Date('2028-03-10T12:00:00Z')), 'this');
  assert.equal(renewalChoice(2028, new Date('2029-03-10T12:00:00Z')), null);
});

test('renewal email lists the basket, the link and the expiry date', () => {
  const basket = renewalBasket([{ id: 'm1', firstName: 'Ann', lastName: 'Lee', membershipTier: 'adult', entitlements: [{ productId: 'locker', clubYear: 2027 }] }], [...catalog.slice(0, 4), { ...catalog[4], name: 'Locker <rental>' }], 2027, counter());
  const email = renewalEmail({ renewalYear: 2028, basket: { ...basket, catalog: [{ id: 'membership-adult', category: 'MEMBERSHIP', name: 'Adult membership' }, { id: 'locker', category: 'SERVICES', name: 'Locker <rental>' }],
    link: 'https://example.test/membership?renew=abc', expiresAt: renewalWindow(january).expiresAt } });
  assert.equal(email.subject, 'Renew your Forth Canoe Club membership for 2028/29');
  assert.match(email.body, /Renew Ann Lee: the link fills your basket with:/);
  assert.match(email.body, /- Adult membership \(Ann\)\n- Locker <rental> \(Ann\)/);
  assert.match(email.body, /works until 21 March 2028/);
  assert.match(email.body, /If your FCC membership renews by Direct Debit through JustGo, you do not need to renew that membership on our website/);
  assert.match(email.html, /If your FCC membership renews by Direct Debit through JustGo/);
  assert.match(email.body, /Other services or subscriptions may still need your attention/);
  assert.match(email.html, /Locker &lt;rental&gt;/);
  assert.match(email.html, /href="https:\/\/example.test\/membership\?renew=abc"/);
  assert.match(renewalEmail({ renewalYear: 2028, reminder: true, basket: { ...basket, catalog: [{ id: 'membership-adult', category: 'MEMBERSHIP' }], link: 'x', expiresAt: renewalWindow(january).expiresAt } }).subject, /^Reminder: renew your/);
  assert.doesNotMatch(email.html, /Confirm all|Cancel/, 'with nothing else to confirm there is just the basket');
});

test('one renewal email lists everything, then Confirm all, a row of each part\'s own Confirm, and Cancel at the bottom', () => {
  const basket = renewalBasket([{ id: 'm1', firstName: 'Ann', lastName: 'Lee', membershipTier: 'adult' }], catalog, 2027, counter());
  const subscription = { lines: [{ name: 'Gold', names: ['Ann Lee'], price: '£15.00 a month', nextPrice: '£30.00 a month', ifVolunteering: '£10.00 a month', volunteers: ['Ann'] }],
    confirmUrl: 'https://site/subscription?key=k&answer=confirm', cancelUrl: 'https://site/subscription?key=k&answer=cancel' };
  const email = renewalEmail({ renewalYear: 2028, contact: 'treasurer@example.test', confirmAllUrl: 'https://site/subscription?all=b&basket=abc',
    basket: { ...basket, catalog: [{ id: 'membership-adult', category: 'MEMBERSHIP', name: 'Adult membership' }], link: 'https://site/membership?renew=abc', expiresAt: renewalWindow(january).expiresAt },
    volunteers: [{ name: 'Ann Lee', firstName: 'Ann', commitment: '40+ hour', keepUrl: 'https://site/volunteering?volunteerRenew=v', changeUrl: 'https://site/volunteering?volunteerRenew=v&change=1' }],
    subscriptions: [subscription] });
  const order = ['Adult membership (Ann)', 'Gold (Ann Lee)', '>Confirm all and go to the basket</a>', '>Confirm membership and services</a>', '>Confirm volunteering for Ann</a>',
    '>Confirm subscription</a>', '>Cancel subscription</a>'].map((part) => email.html.indexOf(part));
  assert.ok(order.every((position, index) => position > (index ? order[index - 1] : -1)), `in order: ${order}`);
  assert.match(email.html, /<a href="https:\/\/site\/subscription\?key=k&amp;answer=confirm" style="[^"]*font-size:14px[^"]*">Confirm subscription<\/a>/, 'a smaller button');
  assert.match(email.html, /background:#b91c1c"><a href="https:\/\/site\/subscription\?key=k&amp;answer=cancel"[^>]*>Cancel subscription<\/a>/);
  assert.match(email.body, /- Gold \(Ann Lee\): £10\.00 a month if Ann volunteers again, otherwise £30\.00 a month/);
  assert.match(email.body, /Keep your 40\+ hour commitment/);
  assert.match(email.body, /Confirm all and go to the basket: https:\/\/site\/subscription\?all=b&basket=abc/);
  const quoted = renewalEmail({ renewalYear: 2028, basket: { ...basket, items: basket.items.map((item) => ({ ...item, price: 52 })),
    catalog: [{ id: 'membership-adult', name: 'Adult membership' }], link: 'x', expiresAt: renewalWindow(january).expiresAt } });
  assert.match(quoted.body, /- Adult membership \(Ann\): £52\.00\n/, 'basket items are quoted at next club year\'s price');
  assert.match(quoted.body, /Prices are next club year's/);
  const only = renewalEmail({ renewalYear: 2028, subscriptions: [subscription] });
  assert.equal(only.subject, 'Confirm or cancel your Forth Canoe Club subscription for 2028/29', 'a payer with nothing to renew');
  assert.doesNotMatch(only.body, /Confirm all|basket/);
});

test('a renewal line compares with what each holder paid last year and this year\'s full price', () => {
  const catalog = [
    { id: 'membership-adult', category: 'MEMBERSHIP', membershipTier: 'adult', basePrice: 25 },
    { id: 'kit-hire', category: 'SERVICES', basePrice: 85 }
  ];
  const basket = { items: [{ id: 'membership-adult', lineId: 'm' }, { id: 'kit-hire', lineId: 'k' }],
    people: [{ membershipId: 'A', lineIds: ['m', 'k'] }] };
  const purchases = new Map([['A', [
    { items: [{ id: 'kit-hire', clubYear: 2025, pricePence: 9000 }] },
    { items: [{ id: 'membership-adult-old', category: 'MEMBERSHIP', membershipTier: 'adult', clubYear: 2026, pricePence: 2500 },
      { id: 'kit-hire', clubYear: 2026, pricePence: 5100 }] }
  ]]]);
  const prices = renewalPreviousPrices(basket, purchases, catalog, 2026, true);
  assert.deepEqual(prices.get('m'), { paidPence: 2500, fullPence: 2500, interval: 'clubYear' }, 'membership matches by tier');
  assert.deepEqual(prices.get('k'), { paidPence: 5100, fullPence: 8500, interval: 'clubYear' }, 'a part-year price keeps the full price beside it');
  assert.deepEqual(renewalPreviousPrices(basket, new Map(), catalog, 2026, false).size, 0, 'nothing known, nothing shown');
});
