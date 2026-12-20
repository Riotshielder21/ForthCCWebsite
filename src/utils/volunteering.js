import { clubYearOf } from './clubYear.js';

export const VOLUNTEER_LEVEL_ID = /^[a-z0-9-]{1,40}$/;
export const MAX_VOLUNTEER_LEVELS = 10;
const LEVEL_TEXT_LIMITS = { title: 80, description: 1000, extra: 500 };
export const DEFAULT_VOLUNTEER_BENEFITS = [
  { id: '20', hours: 20, title: 'Get Started', description: '', extra: '', monthlyDiscount: 5, monthlyCap: null, freeProductIds: ['keyhire'] },
  { id: '40', hours: 40, title: 'Regular Volunteer', description: '', extra: '', monthlyDiscount: 0, monthlyCap: 15, freeProductIds: ['boat-hire', 'keyhire'] },
  { id: '60', hours: 60, title: 'Core Team', description: '', extra: 'Ask the club about 25% off CVC or camping paid for at our Tully weekend trip.',
    monthlyDiscount: 0, monthlyCap: 0, freeProductIds: ['boat-hire', 'keyhire'] }
];

/** Levels saved before titles and extras existed take those from the matching default level. */
export const normaliseVolunteerLevels = (levels) => (Array.isArray(levels) && levels.length ? levels : DEFAULT_VOLUNTEER_BENEFITS)
  .map((level) => {
    const fallback = DEFAULT_VOLUNTEER_BENEFITS.find((candidate) => candidate.id === level.id);
    return { ...level, title: level.title ?? fallback?.title ?? '', description: level.description ?? '', extra: level.extra ?? fallback?.extra ?? '' };
  })
  .sort((a, b) => a.hours - b.hours);

export const volunteerLevelLabel = (levels, id) => {
  const level = levels?.find((candidate) => candidate.id === id);
  if (level) return `${level.hours}+ hours`;
  return /^\d+$/.test(id || '') ? `${id}+ hours` : 'volunteer level';
};

export const volunteerBenefitList = (tier, products = []) => {
  const names = tier.freeProductIds.map((id) => products.find((product) => product.id === id)?.name || id);
  return [
    ...(tier.monthlyCap !== null ? [tier.monthlyCap === 0 ? 'Free Blue and Gold subscriptions' : `Blue and Gold subscriptions at up to £${tier.monthlyCap}/month`]
      : tier.monthlyDiscount > 0 ? [`£${tier.monthlyDiscount}/month off Blue and Gold subscriptions`] : []),
    ...names.map((name) => `Free ${name}`),
    ...(tier.extra ? [tier.extra.replace(/\.$/, '')] : [])
  ];
};

export const volunteerBenefitText = (tier, products = []) => volunteerBenefitList(tier, products).join('. ');

export const volunteerBenefitsEmail = ({ name, tier, year, products = [] }) => {
  const displayName = name.trim().replace(/\p{L}[\p{L}\p{M}]*/gu, (word) => word[0].toLocaleUpperCase('en-GB') + word.slice(1));
  const greeting = `Hi ${displayName},`;
  const intro = `Thank you for volunteering ${tier.hours}+ hours for club year ${year}/${year + 1}.`;
  const benefits = volunteerBenefitList(tier, products);
  const details = 'Your benefits are recorded on your membership and apply automatically at checkout when you use your membership details. Monthly payments you already have are lowered from your next payment, or stopped at the end of the month you have paid for when the benefit makes them free. For anything you have already paid for in full, the club will check whether a part refund is due.';
  const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
  return {
    body: [greeting, intro, benefits.map((benefit) => `- ${benefit}`).join('\n'), details, 'Thank you,', 'Forth Canoe Club'].join('\n\n'),
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="font-family:Arial,sans-serif;line-height:1.5"><p>${escape(greeting)}</p><p>${escape(intro)}</p><ul>${benefits.map((benefit) => `<li>${escape(benefit)}</li>`).join('')}</ul><p>${escape(details)}</p><p>Thank you,</p><p>Forth Canoe Club</p></body></html>`
  };
};

export const validateVolunteerBenefits = (body) => {
  if (!Array.isArray(body?.tiers) || !body.tiers.length || body.tiers.length > MAX_VOLUNTEER_LEVELS) {
    return { error: `Keep between 1 and ${MAX_VOLUNTEER_LEVELS} volunteer levels.` };
  }
  const tiers = [];
  for (const tier of body.tiers) {
    if (!tier || typeof tier !== 'object' || typeof tier.id !== 'string' || !VOLUNTEER_LEVEL_ID.test(tier.id) || tiers.some((other) => other.id === tier.id)) {
      return { error: 'Each volunteer level needs its own identity.' };
    }
    if (!Number.isInteger(tier.hours) || tier.hours < 1 || tier.hours > 2000 || tiers.some((other) => other.hours === tier.hours)) {
      return { error: 'Give each volunteer level a different number of hours (1 to 2000).' };
    }
    if (!Number.isFinite(tier.monthlyDiscount) || tier.monthlyDiscount < 0 || tier.monthlyDiscount > 1000
      || !(tier.monthlyCap === null || (Number.isFinite(tier.monthlyCap) && tier.monthlyCap >= 0 && tier.monthlyCap <= 1000))
      || !Array.isArray(tier.freeProductIds) || tier.freeProductIds.length > 50
      || tier.freeProductIds.some((value) => typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value))) {
      return { error: 'Check the level discounts and free services.' };
    }
    const text = {};
    for (const [key, limit] of Object.entries(LEVEL_TEXT_LIMITS)) {
      const value = tier[key] ?? '';
      if (typeof value !== 'string' || value.trim().length > limit) return { error: `Keep the level ${key === 'extra' ? 'other benefits' : key} under ${limit} characters.` };
      text[key] = value.trim();
    }
    if (!text.title) return { error: 'Give each volunteer level a title.' };
    tiers.push({ id: tier.id, hours: tier.hours, ...text, monthlyDiscount: tier.monthlyDiscount, monthlyCap: tier.monthlyCap, freeProductIds: [...new Set(tier.freeProductIds)] });
  }
  return { value: tiers.sort((a, b) => a.hours - b.hours) };
};

export const volunteerYear = (member, year = clubYearOf()) => member?.volunteer?.inducted === true
  && member.volunteer.years?.[year]?.active === true ? member.volunteer.years[year] : null;

export const needsVolunteerRenewal = (member, year) => Boolean(volunteerYear(member, year - 1) && !volunteerYear(member, year));

export const volunteerPrivileges = (member, tiers, now = new Date()) => {
  const year = clubYearOf(now);
  const active = volunteerYear(member, year);
  const tier = active && tiers.find((candidate) => candidate.id === active.tier);
  return tier ? tier.freeProductIds.map((id) => ({ productId: id, clubYear: year, source: 'volunteer' })) : [];
};

export const volunteerProfileLabels = (member, now = new Date()) => {
  if (!member?.volunteer?.inducted) return [];
  const year = volunteerYear(member, clubYearOf(now));
  const label = Number.isInteger(year?.hours) ? `${year.hours}+ hours` : volunteerLevelLabel([], year?.tier);
  return ['Inducted volunteer', ...(year ? [`Active volunteer (${label})`, ...(year.benefits || [])] : [])];
};

/** Only server-matched membership records may supply entitlements; request-body flags are never trusted. */
export const applyVolunteerBenefits = (lines, people, members, tiers, now = new Date()) => lines.map((line) => {
  const holders = people.filter((person) => person.lineIds.includes(line.lineId));
  if (!holders.length) return line;
  const year = clubYearOf(now) + (line.clubYearPart === 'next' ? 1 : 0);
  const prices = holders.map((person) => {
    const active = volunteerYear(members.get(person.membershipId), year);
    const tier = active && tiers.find((candidate) => candidate.id === active.tier);
    if (!tier) return line.basePrice;
    if (tier.freeProductIds.includes(line.id)) return 0;
    if (!['blue-sub', 'gold-sub'].includes(line.id)) return line.basePrice;
    return tier.monthlyCap === null ? Math.max(0, line.basePrice - tier.monthlyDiscount) : Math.min(line.basePrice, tier.monthlyCap);
  });
  // A shared line receives only the benefit all its holders qualify for.
  const price = Math.max(...prices);
  return price < line.basePrice ? { ...line, basePrice: price, volunteerOriginalPrice: line.basePrice, volunteerBenefit: true } : line;
});

/** Applies an invitation-only price to one selected subscription, without changing a member's volunteer record. */
export const applyReplacementVolunteerPrice = (lines, people, tiers, offer, lineId, now = new Date()) => {
  const matches = lines.filter((line) => line.lineId === lineId && line.id === offer?.productId
    && line.pricingMode === 'subscription');
  const holders = people.filter((person) => person.lineIds.includes(lineId));
  const tier = tiers.find((candidate) => candidate.hours === offer?.hours);
  if (matches.length !== 1 || holders.length !== 1 || !tier || ![20, 40].includes(offer?.hours)
    || !Number.isInteger(offer?.year) || !['blue-sub', 'gold-sub'].includes(offer?.productId)) {
    return { error: 'Choose one person for the subscription in your replacement invitation, or contact the club.' };
  }
  const line = matches[0];
  if (offer.year !== clubYearOf(now) || line.clubYearPart === 'next') return { lines };
  const originalPrice = line.volunteerOriginalPrice ?? line.basePrice;
  const syntheticMember = { volunteer: { inducted: true, years: { [offer.year]: { active: true, tier: tier.id } } } };
  const [price] = applyVolunteerBenefits([{ ...line, basePrice: originalPrice }], [{ membershipId: 'offer', lineIds: [lineId] }],
    new Map([['offer', syntheticMember]]), [tier], now);
  if (price.basePrice >= line.basePrice) return { lines };
  return { lines: lines.map((item) => item.lineId === lineId
    ? { ...item, basePrice: price.basePrice, volunteerOriginalPrice: originalPrice, replacementVolunteerBenefit: true } : item) };
};
