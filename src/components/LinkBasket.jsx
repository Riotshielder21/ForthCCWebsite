import { CreditCard, Plus } from 'lucide-react';

const TITLES = {
  replace: ['Your subscription replacement', 'Continue to replace your subscription'],
  renew: ['Your renewal', 'Continue to renew'],
  retry: ['Your payment', 'Continue to pay again'],
  restart: ['Your monthly payments', 'Continue to restart your payments']
};
const dayLabel = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`;

/**
 * The basket an emailed link opens, full screen: its items are fixed, and for a subscription replacement it shows the old
 * subscription and the credit, from the link alone. Other shop items can be added; checkout starts only from here.
 */
export default function LinkBasket({ kind, groups, replacement, replacementError, dueNowPence, schedule, otherItems, onAddOther, onEditOther, onContinue, onRemove, canContinue, error }) {
  const [title, action] = TITLES[kind] || TITLES.renew;
  return (
    <div className="CartOverlay LinkBasketOverlay">
      <div className="CartPanel LinkBasketPanel" role="dialog" aria-modal="true" aria-labelledby="link-basket-title">
        <div className="CartHeader">
          <h2 className="CartTitle" id="link-basket-title">{title}</h2>
        </div>
        <div className="CartBody" tabIndex={0} role="region" aria-label="Items from your link">
          {kind === 'replace' && <div className="CartItemCard LinkBasketCredit" aria-label="Your current subscription">
            {replacementError ? <p className="StatusText StatusTextError" role="alert">{replacementError}</p>
              : !replacement ? <p className="CartItemMeta" role="status">Checking your current subscription…</p>
                : <>
                  <h4 className="CartItemTitle">Your current subscription</h4>
                  <p className="CartItemMeta">{pounds(replacement.paidPence)} a {replacement.interval === 'year' ? 'year' : 'month'}, paid until {dayLabel(replacement.paidUntil)}.</p>
                  {replacement.text.map((line) => <p key={line} className="CartItemMeta LinkBasketCreditText">{line}</p>)}
                  {replacement.hours && <p className="CartItemMeta">Includes the {replacement.hours}-hour volunteer rate until 1 March {replacement.year + 1}.</p>}
                </>}
          </div>}
          <div className="CartItemList">
            {groups.map(({ key, title: name, label, price, count, priceText = [] }) => (
              <div key={key} className="CartItemCard">
                <div className="CartItemRow">
                  <div>
                    <h4 className="CartItemTitle">{name}{count > 1 ? ` × ${count}` : ''}</h4>
                    <span className="CartItemMeta">{label}</span>
                    {priceText.map((line) => <p key={line} className="CartItemMeta LinkBasketCreditText">{line}</p>)}
                  </div>
                  <div className="CartItemActions"><span className="CartItemPrice">{price}</span></div>
                </div>
              </div>
            ))}
            {otherItems.count > 0 && <div className="CartItemCard">
              <div className="CartItemRow">
                <div>
                  <h4 className="CartItemTitle">Other items: {otherItems.count}</h4>
                  <button type="button" className="EditorCommand" onClick={onEditOther}>View or change other items</button>
                </div>
                <div className="CartItemActions"><span className="CartItemPrice">£{otherItems.total.toFixed(2)}</span></div>
              </div>
            </div>}
          </div>
        </div>
        <div className="CartSummary">
          <div className="CartSummaryInner">
            <div className="CartSummaryLine">Due today: {pounds(dueNowPence)}</div>
            {schedule.map((line) => <div key={line} className="CartSummaryLine">{line}</div>)}
            {error && <p className="StatusText StatusTextError" role="alert">{error}</p>}
          </div>
          <button type="button" className="PrimaryActionButtonCompact LinkBasketAdd" onClick={onAddOther}>
            <Plus className="IconMd" /> Add other items
          </button>
          <button type="button" className="CheckoutButton" onClick={onContinue} disabled={!canContinue}>
            <CreditCard className="IconMd" /> {action}
          </button>
          <button type="button" className="EditorCommand LinkBasketRemove" onClick={onRemove}>Not now – remove this from my basket</button>
        </div>
      </div>
    </div>
  );
}
