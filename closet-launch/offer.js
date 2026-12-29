// The whole offer lives here. Change a value and every mention on the page and in the terms follows.
// (The fallback text inside index.html and terms.html is only seen if JavaScript is off.)
const OFFER = {
  minPieces: 15,        // smallest box we accept; the label is free at this size
  sellerShare: 50,      // % of sales after Whatnot's fees
  topShare: 60,         // % on any single item whose winning bid is topPrice or more
  topPrice: 50,         // $ winning bid that earns topShare
  feeRate: 14,          // Whatnot's fees as % of sales, used by the payout estimator
  payDays: 2,           // business days from sale to payout
  replyDays: 'one business day',
  followers: '61.6K',   // from whatnot.com/user/jumpstartdeals, 2026-12-28
  sold: '210K',
  reviews: '29,600',
};
OFFER.ourShare = 100 - OFFER.sellerShare;
for (const el of document.querySelectorAll('[data-o]')) el.textContent = OFFER[el.dataset.o];
