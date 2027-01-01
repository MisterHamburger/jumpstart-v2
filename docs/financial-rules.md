# Jumpstart Financial Rules

One rulebook for every page that shows money: the Dashboard, the Financials tab, Targets and any export.
The Dashboard is a real-time estimate and the Financials tab is the closed books. Their numbers can differ
while a month is open, but they must never use different definitions. If a rule changes, it changes here first,
then in every page.

## Income statement layout (same order everywhere)

1. **Gross sales**: what buyers paid on Whatnot (statement "total income", the 1099-K basis), plus wholesale
   (QuickBooks Payments deposits) and direct/Venmo sales.
   Giveaways ($0 sold price) are not sales: the show uploader skips them, so they never count as sold
   items or take a unit out of inventory (since 2026-11-02).
2. **Refunds**: customer refunds (Whatnot order refunds, Venmo refunds) reduce sales.
3. **Whatnot fees**: commission, payment processing, seller-paid shipping (incl. surcharges), show boost/promote.
   Actual statement amounts once the month's statement is in; a calibrated estimate before that.
   Estimate (`get_dashboard_summary`): scanned Whatnot sales × each account's median 2026 statement-month rate for
   processing, boost, shipping and refunds. Commission from 2026-09-21 uses Whatnot's 4-week sales tier
   (Fashion: <$15K 8%, $15K+ 7%, $35K+ 6.5%, $50K+ 5.5%, $100K+ 5%, $250K+ 4.5%; the previous window's
   sales set the rate; windows reset Mondays from 2026-09-21). Before that it is the statement average.
4. **Revenue net of Whatnot fees** = 1 − 2 − 3.
5. **Cost of goods sold**: landed inventory cost (see below), shown as two lines:
   - **Inventory cost** (GL 5000): vendor cost of what sold.
   - **Freight & forklift** (GL 5010): freight and per-load forklift capitalized into loads, as it sells.
6. **Gross profit** = 4 − 5.
7. **Labor**: gross wages, employer payroll taxes, payroll processing fees, contract labor (sourcing team, hourly
   Venmo help, consultants), guaranteed payments to partners (Josh, Wesley).
8. **Operating expenses**: everything else, including customer shipping (Pirate Ship/UPS) and the monthly
   forklift rental. Freight and forklift bills tied to a load are inventory, not operating expenses.
9. **Other income**: interest, card cash-back, bank credits.
10. **Net income**.

## Cost of goods sold and inventory

- A load's cost is its **landed cost** (decision 2026-10-30, applied to all of 2026):
  - **Vendor cost** = exactly what was paid to the vendor for the goods (`loads.total_cost`; manifest item
    `cost_freight` scaled so a manifest sums to the vendor payment). If a load is paid in pieces (card + wire,
    deposits), the cost is the sum of the pieces.
  - **Freight** = the freight bill(s) for that load: freight broker (Widover / "The William System"), carrier, or
    freight the vendor bills separately (`loads.freight_cost`).
  - **Forklift** = forklift charges for unloading that load (`loads.forklift_cost`). The recurring monthly
    forklift rental (Craneworks, ~$829/month) is an operating expense, not part of any load.
  - Freight/forklift can be entered as an estimate when a load is recorded. When the bill arrives it is linked to
    the load (`expenses.load_id`, Inputs → Add New Load → select the load); the load then uses the bill amount.
    A linked bill is inventory (GL 5010), never also an operating expense.
  - Freight a vendor builds into its price (delivered loads) is already in the vendor cost — don't add it again.
  - Retail-arbitrage buys (Vinted, decision 2026-11-30): the checkout total — item price, buyer-protection fee
    and the parcel shipping paid at checkout — is the vendor cost (`loads.total_cost`, GL 5000), like a delivered
    price. `freight_cost` stays for real freight bills. The bank charges are the ledger: each "Vinted" card
    charge (INVENTORY) is one unit (a bundle sets `expenses.units`), rolled up automatically into weekly
    `VINTED-<date>` pool loads, split at month-end (`vinted_sync_loads()`, `migrations/vinted-orders-2026-11-30.sql`).
- Balance sheet value of a load = vendor + freight + forklift (`loads.landed_cost`). Adjusted cost per unit =
  landed cost ÷ units.
- Inventory is valued at landed cost: perpetual running average per pool, plus loads paid but not yet landed.
  The pool average is tracked as vendor + freight parts, so cost of goods sold splits exactly into lines 5000
  and 5010. Damaged/written-off units and shrinkage are cost of goods sold, but they are
  not items sold: they never count in item counts or per-item averages (a $0 `rdm_bundle_sales` row is a
  write-off, unless its buyer name starts "Whatnot show", which marks extra pieces of lots sold in a show).
- Manifested leftovers and Kickstart intake were written off at the June 2026 close (manifest leftovers
  $18,583, Kickstart intake $27,070). Units still in that data are not inventory: in-stock = pools only, on the
  Inventory tab, the Financials tab and every month-end snapshot. New stock comes in as pool loads.
- A load that is paid but not yet landed is still inventory (in transit). A load that has landed but isn't paid
  yet is not counted until it's paid (books are cash basis).
- Kickstart: item cost is `cost × 1.08` (sales tax); sourcing-team reimbursements for inventory are inventory.
- Books cost of goods sold = purchases + change in inventory. The Dashboard's item-level cost is the daily
  estimate of the same thing; the gap is shrinkage/write-offs, which the books catch at month end.

## Money in and out that is not profit or loss

- Owner capital contributions → equity. Owner/partner loans → liabilities (Jeremiah note; Josh & Kelsey loan;
  Josh's short-term payroll loans). Loan repayments are never expenses; loan proceeds are never revenue.
- Transfers between our own accounts and credit-card payments are never expenses.

## Timing and data hygiene

- Expenses are recorded when charged/paid (card transaction date), cash basis.
- Bank and card statements are the source of truth. The expense feed is for real-time tracking only:
  pending/pre-authorization amounts are excluded; duplicates across feeds are removed; card refunds/credits count.
- A month is closed in the Financials tab once every account ties to its statement. Closed months are shown
  from the books everywhere, including the Dashboard.
