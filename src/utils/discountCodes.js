/**
 * A discount code's `status` is what staff and checkout act on: `active` can be applied, `used` is a single-use code
 * or voucher that has been spent (`usedByOrder`, `usedAt`), and `disabled` is turned off by staff or revoked with the
 * voucher purchase (`revokedAt`). Expiry stays `expiresAt` and a checkout hold stays `reservedByOrder`/`reservedUntil`.
 */
export const DISCOUNT_STATUSES = ['active', 'used', 'disabled'];
export const DISCOUNT_TYPES = ['multiplier', 'credit', 'flat'];

const millis = (value) => value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : Number(value) || 0);

/** Why a code cannot be applied now, or null when it can. */
export const discountFailure = (discount, now = Date.now()) => {
  if (!discount || discount.status !== 'active') return 'Invalid or already used code.';
  if (discount.bundleGift) return 'Enter this gift code in the Discount or bundle code field in the basket.';
  if (discount.expiresAt && millis(discount.expiresAt) <= now) return 'Code expired.';
  if (discount.singleUse && millis(discount.reservedUntil) > now) return 'Voucher is already in checkout. Try again later.';
  return null;
};

/** What staff see: the stored status, or `expired` / `in checkout` for an active code; revoked vouchers say so. */
export const discountDisplayStatus = (discount, now = Date.now()) => {
  if (discount.status === 'disabled') return discount.revokedAt ? 'revoked' : 'disabled';
  if (discount.status !== 'active') return discount.status;
  if (discount.expiresAt && millis(discount.expiresAt) <= now) return 'expired';
  return (discount.bundleGift && discount.reservedByOrder) || millis(discount.reservedUntil) > now ? 'in checkout' : 'active';
};
