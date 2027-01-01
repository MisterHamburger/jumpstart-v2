# CLAUDE.md — Jumpstart V2

## What is Jumpstart?

Jumpstart is a livestream liquidation business that buys retail inventory loads (J.Crew, Madewell, Free People, Urban Outfitters, Anthropologie) and sells them through live auctions on Whatnot. This app manages inventory scanning, sorting, sales tracking, and profitability analysis.

**Maintained by:** Jer (Jeremy Carter) — Operations Consultant
**GitHub:** https://github.com/MisterHamburger/jumpstart-v2
**Live URL:** https://jumpstartscanner.netlify.app
**Supabase:** https://dqilknhyevkecjnmnumx.supabase.co

---

## Tech Stack

- **Frontend:** React + Vite + Tailwind CSS
- **Backend:** Supabase (PostgreSQL)
- **Hosting:** Netlify (static site + serverless functions)
- **AI:** Anthropic Claude API (tag photo enrichment)
- **Barcode scanning:** Html5-qrcode library (in-browser camera)
- **External scanner:** CodeREADr (for sort scanning)

## Deploy Command

```bash
cd ~/Projects/jumpstart-v2 && npm run build && echo '/* /index.html 200' > dist/_redirects && npx netlify deploy --prod --dir=dist --functions=netlify/functions
```

Always include the `_redirects` file — required for SPA client-side routing.

⚠️ The active repo is `~/Projects/jumpstart-v2`. A **stale clone** exists at `~/Desktop/jumpstart-v2` (last touched April 2026, missing recent commits) — never build or deploy from there.

---

## Two Channels

The business runs two channels with separate inventory and barcode systems:

| | Jumpstart | Kickstart |
|---|---|---|
| **Brands** | J.Crew, Madewell | Free People, Urban Outfitters, Anthropologie |
| **Barcode prefix** | 099 (normalized to 99) | 198 |
| **Sales scan table** | `jumpstart_sold_scans` | `kickstart_sold_scans` |
| **Intake table** | `jumpstart_manifest` | `kickstart_intake` |
| **Sort table** | `jumpstart_sort_log` | — |

Channel-aware barcode filtering prevents cross-contamination during scanning.

---

## Financial Rules (one rulebook)

`docs/financial-rules.md` defines revenue, Whatnot fees, cost of goods sold (landed cost: vendor + freight + per-load forklift; P&L shows Inventory cost 5000 and Freight & forklift 5010), inventory, labor and owner money. The Dashboard, Financials tab, Targets and any export must all follow it. Change the rule there first, then every page.

---

## Database Tables (Supabase)

### Critical Table Rules

**`jumpstart_manifest`** — ⚠️ ALWAYS has duplicate barcodes. Any JOIN MUST use `DISTINCT ON (barcode)`:
```sql
LEFT JOIN (
  SELECT DISTINCT ON (barcode) * FROM jumpstart_manifest ORDER BY barcode, id
) m ON m.barcode = t.barcode
-- NEVER: LEFT JOIN jumpstart_manifest m ON m.barcode = t.barcode  (multiplies rows)
```

**`expenses`** — Categories: `OPEX` (incl. Pirate Ship + UPS shipping), `PAYROLL` (Intuit operations payroll only), `PAYROLL_SOURCING` (Venmo sourcing-team labor — kept separate from operations payroll), `SOURCING` (direct vendor payments — reclectic, businessrsor, dick), `INVENTORY` (inventory-vendor payments forced by CSV import rules since June 2026 — contains BOTH Jumpstart load vendors (Sp Smartlots, Inmar-DHL, Hemster, Boutiquebythebox, Nusource) and Kickstart vendors (888 Digital, Reclectic, Businessrsor)), `TRANSFER` (owner capital wires — excluded from every dashboard aggregate; added 2026-06-10)
- **As of 2026-05-06:** Pirate Ship → OPEX, Venmo → `PAYROLL_SOURCING` (separated from `PAYROLL` so operations labor is distinguishable from sourcing-team labor). The change accompanied a Kickstart `true_cost` simplification — see "Kickstart COGS" below. CSV import normalizes Co-pilot label "Payroll - Sourcing Fees" → `PAYROLL_SOURCING`. Dashboard RPC aggregates: OPEX = `category='OPEX'`; PAYROLL = `category='PAYROLL'`; PAYROLL_SOURCING = `category='PAYROLL_SOURCING'`; "Kickstart sourcing" is **RETIRED** (`migrations/dashboard-cleanup-2026-10-16.sql`): it is an identified set — only `%reclectic%`, `%businessrsor%`, `%888 digital%`, Dick's Sporting Goods, dated ≤ 2026-06-30. It used to be a leftover bucket (SOURCING+INVENTORY minus known load vendors) that silently absorbed every unrecognized payment (Ghost/Nuzzie $103K, Cle Deals, Widover…) and double-counted cashflow. All inventory cash now comes from the `loads` table — a new load vendor needs a `loads` row, nothing in the RPC. **Landed cost (2026-10-30, `migrations/landed-cost-2026-10-30.sql`):** `loads.total_cost` = vendor cost only; freight/forklift go in `loads.freight_cost` / `forklift_cost` (estimate until the bill is linked via `expenses.load_id` + `landed_type`, then the trigger sets them to the bill sum). Linked bills are GL 5010 and excluded from OPEX. The monthly Craneworks forklift rental stays OPEX. Never put freight into `total_cost`.

### Barcode Normalization (CRITICAL — #1 recurring issue)

Jumpstart barcodes start with `099`; the manifest stores them without leading zeros (`99...`). Mismatches cause NULL joins.

**Three layers of protection:**
1. `normalizeBarcode()` in `src/lib/barcodes.js` — client-side, first line of defense
2. `normalize_barcode_universal()` DB trigger on ALL barcode tables (jumpstart_bundle_scans, jumpstart_sold_scans, jumpstart_sort_log, kickstart_sold_scans) — fires on INSERT and UPDATE
3. Emergency fix: `UPDATE <table> SET barcode = LTRIM(barcode, '0') WHERE barcode LIKE '0%'`

**New tables with barcode columns** must get the trigger:
```sql
CREATE TRIGGER normalize_barcode_trigger
BEFORE INSERT OR UPDATE ON <table>
FOR EACH ROW EXECUTE FUNCTION normalize_barcode_universal();
```

---

## Key Workflows

### Profitability
- Whatnot fees (per-item estimate in `profitability` view, used for item-level profit only): **7.2% commission (Premier Shop) + 5.1% payment processing = 12.3% total of hammer** — pre-tier rate; since 2026-09-21 Whatnot charges a 4-week sales-tier commission (Jumpstart ~5%), which the Dashboard/Financials estimate uses (see Dashboard RPC). Reconciled against Whatnot's March 2026 financial statement. Processing is 5.1% (not Whatnot's published 2.9%) because Whatnot assesses it on buyer total (hammer + shipping + tax), ~1.75× the hammer. Bundle branches use 0% fees (sold outside Whatnot).
- Sold item count = `show_items WHERE status='valid'`, NOT from scans table
- "Bad Barcode" = scan doesn't match any manifest entry (barcode normalization issue)
- Dashboard numbers are *estimates*. Authoritative monthly P&L comes from Whatnot statement PDFs uploaded to the Statements tab → `whatnot_statements` table.

### Kickstart Intake (v1 — KickstartSort.jsx)
- Saves to `kickstart_intake`, auto-triggers `enrich-kickstart.js`
- Style numbers: OB, C, or CS prefixes only (not V vendor codes)
- MSRP: USD price when both USD and CAD on tag; UPC blank for UO items (no printed digits)
- Manual trigger: `curl -s https://jumpstartscanner.netlify.app/.netlify/functions/enrich-kickstart`

### Kickstart Sourcing Trips (v2 — KickstartBuyer.jsx)
- Separate from v1. Saves to `kickstart_trips` / `kickstart_tag_photos` / `kickstart_receipt_items`
- Receipt parsed via `parse-receipt.js`, tags matched via `match-kickstart-trip.js`
- Enrichment via `enrich-kickstart-v2.js`

### Dashboard RPC
- `get_dashboard_summary(date_cutoff, date_end)` — current definition in `migrations/writeoffs-not-items-sold-2027-01-01.sql`. `items` excludes write-offs ($0 `rdm_bundle_sales` rows; returned as `writeoff_units`, cost still in COGS). **Whatnot fees = actual statement fees** for every calendar month fully inside the range that has a row in `whatnot_statements` (account jumpstartdeals→Jumpstart, kickstartdeals→Kickstart), so "Revenue (net of Whatnot fees)" = actual Whatnot payouts (+ off-platform bundle cash). Months without a statement use scanned Whatnot sales × each account's 2026 statement rates (processing, boost, shipping, refunds); commission from 2026-09-21 uses Whatnot's 4-week sales tier (previous window's sales set the rate; Fashion $100K+ = 5%) — see `docs/financial-rules.md`. The Financials tab uses this RPC for open months. **Add each month's statements to `whatnot_statements` at month-end.** Payroll = `PAYROLL`; Kickstart sourcing = retired identified set (see expenses above). Inventory cash = `loads` (`load_cost`; opening loads excluded). Net Profit/Expenses/Cashflow include `payroll_sourcing`; OWNER_DRAW and TRANSFER are excluded everywhere.

### Kickstart COGS vs Jumpstart COGS
- **Jumpstart:** uses `cost_freight` from `jumpstart_manifest`. When importing a load manifest, set `cost_freight` = COGS directly from the liquidator's spreadsheet — freight is already baked into their COGS formula. `cost` is left NULL. Do NOT add $0.45 or any additional freight on top.
- **Kickstart:** uses `true_cost` = `cost × (1 + sales_tax_rate)` only (8% default). Shipping (Pirate Ship, UPS) flows through OPEX and sourcing labor (Venmo) flows through PAYROLL — both as real expenses, no allocation in COGS. Updated 2026-05-06 (Scope C, full historical recompute) — previously included $1 shipping + $2 sourcing per item. The `shipping_fee` and `sourcing_fee` columns on `kickstart_intake` exist but default to 0 and are unused. `calculate_kickstart_true_cost` trigger recomputes on every insert/update.
- **RDM (Load 5):** Random mystery lot — no manifest, no barcodes. Profitability view uses hardcoded cost of $3.41 for RDM items.
- **Pool loads / custom brands:** Unmanifested loads are "pools" — at sale time an item is scanned with a barcode TOKEN and COGS resolves to that pool's **perpetual (running) WAC** on the sale date, computed by `pool_wac_schedule()` (`migrations/perpetual-pool-wac.sql`, 2026-10-09) — since 2026-10-30 it returns the **landed** WAC from `pool_wac_parts()` (vendor + freight parts tracked separately; `migrations/landed-cost-2026-10-30.sql`): sales deplete on-hand units, and each newly landed load blends only with units still on hand — `(on_hand × WAC + load_cost) / (on_hand + load_qty)`, resetting to the new load's unit cost when the pool is sold out. ⚠️ Never go back to an all-time `SUM(total_cost)/SUM(quantity)` average — sold-out loads kept diluting the WAC and understated COGS by ~$42K. `pool_wac_current` gives today's WAC per pool; `pool_wac_preview(load_id, cost)` backs the load-cost editor. The token lives in `loads.pool_tag`: RDM→`'RDM'`, UJC (`kind='unmanifested'`)→`'UJC'`, and `kind='custom'` brand loads (Quince, Buck Mason, …)→uppercased brand (e.g. `'QUINCE'`). The `profitability` view's `pool_wac` CTE reads `pool_wac_schedule()` and joins `pool_tag = scan barcode`; guards use `barcode NOT IN (SELECT pool_tag FROM loads ...)`. Add custom brand loads via Inputs → Add New Load (kind "Custom brand"); the scanner's Manual Scan pool dropdown and the inventory pools are data-driven from `loads.pool_tag`. **Vinted (retail arbitrage, 2026-11-30):** pool `VINTED`; loads are NOT entered by hand — `vinted_sync_loads()` (trigger on `expenses`) rebuilds weekly `VINTED-YYYY-MM-DD` loads (Mon–Sun, split at month-end) from the "Vinted" bank charges, 1 unit per charge unless `expenses.units` is set (bundles), full checkout total in `total_cost`, landed at the last charge date. Don't edit those loads directly; fix the expense rows. A NULL-quantity pool load (e.g. cashflow-only `BBB-1`) is excluded from WAC but still counts in `load_cost`. `loads.landed` (boolean) marks physical arrival: new loads default to in-transit (`false`), toggled to `true` on arrival via Add New Load's status control or the loads-list "Mark landed" button. The Inventory tab reports **landed** pool units as "In stock / Landed Stock Value" and includes in-transit only in the "owned" totals; manifested inventory is treated as fully depleted (in-stock = pools only). ⚠️ A new brand whose bank payment imports as INVENTORY must also be added to the `get_dashboard_summary` sourcing-exclusion list (see Dashboard RPC) or cashflow double-counts.

---

## UI Design

Match the patterns in `src/pages/Home.jsx` and `src/index.css` exactly. Key rules:

**Fonts:** `font-heading` (Cabinet Grotesk) for headings, Satoshi for body — both loaded via `index.css`

**Cards:** `glass-card rounded-3xl p-6` — the `.glass-card` class is defined in `index.css` (blur, border, dark bg)

**Buttons:**
- Jumpstart action: `bg-cyan-600 text-white hover:bg-cyan-500 hover:scale-105 active:scale-95 rounded-2xl font-bold shadow-lg shadow-cyan-600/30`
- Kickstart action: `bg-pink-500 text-white hover:bg-pink-400 hover:scale-105 active:scale-95 rounded-2xl font-bold shadow-lg shadow-pink-500/30 glow-magenta`
- Secondary/neutral: `glass-card hover:bg-white/10 hover:scale-[1.02] active:scale-[0.98] rounded-3xl`

**Icons:** Iconify via `<iconify-icon icon="lucide:name">`. Icon containers: `w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/20`

**Colors:**
- Jumpstart accent: `cyan-400 / cyan-600`
- Kickstart accent: `pink-500` + `glow-magenta`
- Success: `emerald`
- Muted text: `text-slate-500`
- Borders: `border-white/10`

**Background:** `bg-blob-cyan` + `bg-blob-magenta` fixed blobs (defined in `index.css`). Content sits in `relative z-10`.

**Layout:** `max-w-md` centered column, `space-y-4` between cards, mobile-first.

---

## Development Conventions

- **Git:** Commit with descriptive messages. Always `git push` after committing.
- **Deploy:** Always deploy before testing. See deploy command above.

---

## Common Issues

| Issue | Cause | Fix |
|---|---|---|
| NULL data in joins | Leading zeros on barcodes (099 vs 99) | Check triggers exist; run `UPDATE <table> SET barcode = LTRIM(barcode, '0') WHERE barcode LIKE '0%'` on all barcode tables |
| Duplicate rows in results | Direct JOIN to jumpstart_manifest | Use DISTINCT ON (barcode) subquery — manifest always has duplicate barcodes |
| "Bad Barcode" in profitability | Leading zeros in scans | Run LTRIM fix on jumpstart_sold_scans |
| New table has barcode column | Missing normalization trigger | `CREATE TRIGGER normalize_barcode_trigger BEFORE INSERT OR UPDATE ON <table> FOR EACH ROW EXECUTE FUNCTION normalize_barcode_universal();` |
