-- Vinted retail-arbitrage sourcing (decision 2026-11-30, docs/financial-rules.md)
--
-- Source of truth = the bank feed. Every Vinted order posts as its own "Vinted"
-- card charge, which the Co-pilot expense upload imports as INVENTORY. This
-- migration rolls those charges up into WEEKLY loads in the VINTED pool, and
-- keeps them in sync automatically whenever expenses change (upload, edit,
-- delete). No browser audit needed.
--
-- Weekly batch: Monday–Sunday, split at month-end so each load sits inside one
-- month (books are cash basis). Load id = 'VINTED-<first day of the batch>',
-- e.g. 'VINTED-2026-11-23'; load date = that day.
--
-- Units: 1 per charge. A bundle (rare) → set expenses.units on that charge,
-- e.g. UPDATE expenses SET units = 2 WHERE id = 12345;  (the load re-syncs).
-- A refund (negative amount) takes its units back off.
--
-- Cost: the full checkout total (item + buyer-protection fee + parcel shipping)
-- is vendor cost → loads.total_cost (GL 5000), "Vinted shipping works like a
-- delivered price". freight_cost / forklift_cost stay 0.
--
-- Landed: parcels arrive within days, so each weekly load is marked landed with
-- landed_at = its last charge date. Adjust by hand if a batch is clearly late.
--
-- Money: the bank charges stay INVENTORY expenses (books: purchases, GL 5000);
-- the dashboard counts inventory cash only from `loads`. Same as every other load,
-- nothing is counted twice. Closed months are never touched.
--
-- Run in Supabase Dashboard > SQL Editor. The last statement backfills.

-- ── 1. Per-charge unit override (bundles) ───────────────────────────────────
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS units INTEGER;
COMMENT ON COLUMN expenses.units IS 'Items in this purchase, when not 1 (Vinted bundles). NULL = 1.';

-- ── 2. Rebuild weekly VINTED loads from the Vinted bank charges ─────────────
CREATE OR REPLACE FUNCTION vinted_sync_loads() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  locked_through DATE;
BEGIN
  SELECT (MAX(month) + INTERVAL '1 month' - INTERVAL '1 day')::date
    INTO locked_through FROM month_closes WHERE status = 'closed';
  locked_through := COALESCE(locked_through, DATE '1900-01-01');

  CREATE TEMP TABLE IF NOT EXISTS _vinted_batches (
    id TEXT PRIMARY KEY, batch_date DATE, qty INT, cost NUMERIC, last_charge DATE, charges INT
  ) ON COMMIT DROP;
  TRUNCATE _vinted_batches;

  INSERT INTO _vinted_batches
  SELECT 'VINTED-' || to_char(b, 'YYYY-MM-DD'), b,
         SUM(SIGN(amount) * COALESCE(units, 1))::int,
         ROUND(SUM(amount), 2),
         MAX(date),
         COUNT(*)::int
    FROM (
      SELECT e.*, GREATEST(date_trunc('week', e.date), date_trunc('month', e.date))::date AS b
        FROM expenses e
       WHERE e.description ILIKE 'vinted%'
         AND e.category IN ('INVENTORY', 'SOURCING', 'OPEX')
         AND e.date > locked_through
    ) x
   GROUP BY b;

  -- New / changed batches
  INSERT INTO loads (id, date, vendor, quantity, total_cost, freight_cost, forklift_cost,
                     freight_per_item, kind, pool_tag, landed, landed_at, is_opening, notes)
  SELECT id, batch_date, 'Vinted', qty, cost, 0, 0, 0, 'custom', 'VINTED', true, last_charge, false,
         'Auto: ' || charges || ' Vinted charges (vinted_sync_loads)'
    FROM _vinted_batches
  ON CONFLICT (id) DO UPDATE SET
    quantity   = EXCLUDED.quantity,
    total_cost = EXCLUDED.total_cost,
    landed_at  = EXCLUDED.landed_at,
    notes      = EXCLUDED.notes
  WHERE (loads.quantity, loads.total_cost, loads.landed_at, loads.notes)
        IS DISTINCT FROM (EXCLUDED.quantity, EXCLUDED.total_cost, EXCLUDED.landed_at, EXCLUDED.notes);

  -- Batches whose charges all went away (open months only)
  DELETE FROM loads l
   WHERE l.pool_tag = 'VINTED' AND l.id LIKE 'VINTED-%'
     AND l.date > locked_through
     AND NOT EXISTS (SELECT 1 FROM _vinted_batches b WHERE b.id = l.id);
END $$;

-- Move Vinted charges onto INVENTORY even if Co-pilot labels them otherwise,
-- so they never land in OpEx.
UPDATE expenses SET category = 'INVENTORY'
 WHERE description ILIKE 'vinted%' AND category IN ('OPEX', 'SOURCING');

-- ── 3. Keep in sync on every expense change ─────────────────────────────────
CREATE OR REPLACE FUNCTION vinted_sync_loads_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM vinted_sync_loads();
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS vinted_sync_loads_trg ON expenses;
CREATE TRIGGER vinted_sync_loads_trg
AFTER INSERT OR UPDATE OR DELETE ON expenses
FOR EACH STATEMENT EXECUTE FUNCTION vinted_sync_loads_trg();

-- ── 4. Backfill ─────────────────────────────────────────────────────────────
SELECT vinted_sync_loads();
SELECT id, date, quantity, total_cost, landed_at, notes FROM loads WHERE pool_tag = 'VINTED' ORDER BY date;
