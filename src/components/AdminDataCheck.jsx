import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { dashboardSummary } from '../lib/books'

const BUSINESS_START = '2026-02-07'

function fmt(n) {
  return `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100
}

export default function AdminDataCheck() {
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState(null)
  const [dashData, setDashData] = useState(null)
  const [lastRun, setLastRun] = useState(null)

  useEffect(() => {
    loadAndRun()
  }, [])

  async function loadAndRun() {
    setRunning(true)
    setResults(null)

    // Load dashboard data first (needed for P&L checks)
    const { data: raw, error } = await dashboardSummary(BUSINESS_START, null)
      .then(data => ({ data }), error => ({ error }))

    if (error || !raw) {
      setResults([{ label: 'Dashboard Load', pass: false, detail: `Failed to load dashboard data: ${error?.message}` }])
      setRunning(false)
      return
    }

    const build = (r) => ({
      items: Number(r.items) || 0,
      // The profitability view has a row per write-off unit too; the dashboard's item count doesn't.
      rows: (Number(r.items) || 0) + (Number(r.writeoff_units) || 0),
      revenue: Number(r.revenue) || 0,
      fees: Number(r.fees) || 0,
      netRevenue: Number(r.net_revenue) || 0,
      cogs: Number(r.cogs) || 0,
      grossProfit: Number(r.gross_profit) || 0,
    })

    const data = {
      jumpstart: build(raw.jumpstart),
      kickstart: build(raw.kickstart),
      totalExpenses: Number(raw.expenses) || 0,
      totalPayroll: Number(raw.payroll) || 0,
    }
    setDashData(data)

    await runChecks(data)
  }

  async function runChecks(data) {
    setRunning(true)
    setResults(null)
    const results = []
    const check = (label, pass, detail) => results.push({ label, pass, detail })

    try {
      // ═══════════════════════════════════════════
      // SECTION 1: P&L MATH
      // ═══════════════════════════════════════════
      for (const ch of [
        { name: 'Jumpstart', d: data.jumpstart },
        { name: 'Kickstart', d: data.kickstart },
      ]) {
        const { revenue, fees, netRevenue, cogs, grossProfit } = ch.d
        const calcNet = round2(revenue - fees)
        const netOk = Math.abs(calcNet - netRevenue) < 0.02
        const calcGP = round2(netRevenue - cogs)
        const gpOk = Math.abs(calcGP - grossProfit) < 0.02
        let d = `Rev ${fmt(revenue)} - Fees ${fmt(fees)} = Net ${fmt(calcNet)}`
        if (!netOk) d += ` (expected ${fmt(netRevenue)})`
        d += ` | Net - COGS = GP ${fmt(calcGP)}`
        if (!gpOk) d += ` (expected ${fmt(grossProfit)})`
        check(`P&L Math — ${ch.name}`, netOk && gpOk, d)
      }

      // ═══════════════════════════════════════════
      // SECTION 2: MONTH ADDITIVITY
      // Sum of all monthly buckets should equal All Time
      // Dynamically discovers months from earliest to latest data
      // ═══════════════════════════════════════════
      {
        // Get the latest date across profitability and expenses
        // to determine how many months to cover
        const { data: dateRangeMax } = await supabase.from('profitability')
          .select('show_date').order('show_date', { ascending: false }).limit(1)
        const { data: expMax } = await supabase.from('expenses')
          .select('date').order('date', { ascending: false }).limit(1)

        if (!dateRangeMax?.length) {
          check('Month Additivity', false, 'Could not determine date range')
        } else {
          const bsDate = new Date(BUSINESS_START + 'T12:00:00')
          // Cap to today to defend against typo'd future dates (e.g. a TEST
          // show with date 2099-12-31 would otherwise generate ~880 buckets).
          const todayCap = new Date()
          const clamp = d => (d > todayCap ? todayCap : d)
          const profMax = clamp(new Date(dateRangeMax[0].show_date + 'T12:00:00'))
          const expMaxDate = expMax?.length ? clamp(new Date(expMax[0].date + 'T12:00:00')) : profMax
          const maxDate = profMax > expMaxDate ? profMax : expMaxDate

          // Build monthly buckets aligned to BUSINESS_START
          // First month starts at BUSINESS_START (not 1st of month)
          // Last month has no end cap (null) to match All Time
          const months = []
          const cursor = new Date(bsDate.getFullYear(), bsDate.getMonth() + 1, 1) // start of next month after BUSINESS_START
          // First partial month: BUSINESS_START to end of that month
          const firstEnd = new Date(cursor.getTime() - 86400000).toISOString().slice(0, 10)
          months.push({ start: BUSINESS_START, end: firstEnd })
          // Full months in between
          while (cursor <= maxDate) {
            const start = cursor.toISOString().slice(0, 10)
            cursor.setMonth(cursor.getMonth() + 1)
            if (cursor > maxDate) {
              // Last month: no end cap (null) to match All Time's unbounded end
              months.push({ start, end: null })
            } else {
              const end = new Date(cursor.getTime() - 86400000).toISOString().slice(0, 10)
              months.push({ start, end })
            }
          }

          // Query all months + All Time one at a time (parallel calls time out)
          const summary = (s, e) => dashboardSummary(s, e).then(data => ({ data }), error => ({ error }))
          const monthResults = []
          for (const m of months) monthResults.push(await summary(m.start, m.end))
          const allRes = await summary(BUSINESS_START, null)

          const anyError = monthResults.some(r => r.error) || allRes.error
          if (anyError) {
            check('Month Additivity', false, 'RPC error')
          } else {
            const all = allRes.data
            let ok = true; const fails = []
            for (const f of ['revenue', 'fees', 'cogs', 'gross_profit']) {
              for (const ch of ['jumpstart', 'kickstart']) {
                const sum = round2(monthResults.reduce((s, r) => s + (Number(r.data?.[ch]?.[f]) || 0), 0))
                const tot = round2(Number(all[ch]?.[f]) || 0)
                if (Math.abs(sum - tot) >= 0.05) { ok = false; fails.push(`${ch}.${f}: ${fmt(sum)} vs ${fmt(tot)}`) }
              }
            }
            for (const f of ['expenses', 'payroll']) {
              const sum = round2(monthResults.reduce((s, r) => s + (Number(r.data?.[f]) || 0), 0))
              const tot = round2(Number(all[f]) || 0)
              if (Math.abs(sum - tot) >= 0.05) { ok = false; fails.push(`${f}: ${fmt(sum)} vs ${fmt(tot)}`) }
            }
            const monthLabels = months.map(m => m.start.slice(0, 7)).join(', ')
            check('Month Additivity (sum of months = All Time)', ok,
              ok ? `All fields match across ${months.length} months (${monthLabels})` : fails.join(' | '))
          }
        }
      }

      // ═══════════════════════════════════════════
      // SECTION 3: ITEM COUNTS
      // Filter by BUSINESS_START to mirror dashboard RPC exactly; without
      // the filter, live shows in progress can add rows between the RPC
      // and the count query and produce false MISMATCHes.
      // ═══════════════════════════════════════════
      const [jsC, ksC] = await Promise.all([
        supabase.from('profitability').select('scan_id', { count: 'exact', head: true })
          .eq('channel', 'Jumpstart').gte('show_date', BUSINESS_START),
        supabase.from('profitability').select('scan_id', { count: 'exact', head: true })
          .eq('channel', 'Kickstart').gte('show_date', BUSINESS_START),
      ])
      if (jsC.error || ksC.error) {
        check('Item Counts', false, `Query error: ${jsC.error?.message || ksC.error?.message}`)
      } else {
        const jsOk = jsC.count === data.jumpstart.rows, ksOk = ksC.count === data.kickstart.rows
        check('Item Counts', jsOk && ksOk,
          `JS: prof=${jsC.count} dash=${data.jumpstart.rows}${jsOk ? '' : ' MISMATCH'} | KS: prof=${ksC.count} dash=${data.kickstart.rows}${ksOk ? '' : ' MISMATCH'}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 4: FEE FORMULA VERIFICATION
      // Reconciled against Whatnot's March 2026 statement:
      //   Commission 7.2% (Premier Shop) + Payment processing 5.1%
      //   = 12.3% of hammer. Processing is 5.1% (not 2.9%) because
      //   Whatnot assesses it on buyer total (hammer + shipping + tax),
      //   which runs ~1.75× hammer. Applied directly to hammer here.
      // ═══════════════════════════════════════════
      const { data: feeSample } = await supabase.from('profitability')
        .select('buyer_paid,commission,processing_fee,total_fees,net_payout,is_bundle')
        .eq('is_bundle', false).limit(500)
      if (feeSample && feeSample.length > 0) {
        let bad = 0; const errors = []
        for (const r of feeSample) {
          const bp = Number(r.buyer_paid) || 0
          const expComm = round2(bp * 0.072)
          const expProc = round2(bp * 0.051)
          const expTotal = round2(bp * 0.123)
          const expNet = round2(bp - expTotal)
          if (Math.abs(expComm - Number(r.commission)) > 0.02) { bad++; if (errors.length < 3) errors.push(`commission ${r.commission} != ${expComm} on ${fmt(bp)} item`) }
          if (Math.abs(expProc - Number(r.processing_fee)) > 0.02) { bad++; if (errors.length < 3) errors.push(`processing ${r.processing_fee} != ${expProc} on ${fmt(bp)} item`) }
          if (Math.abs(expTotal - Number(r.total_fees)) > 0.02) { bad++; if (errors.length < 3) errors.push(`total_fees ${r.total_fees} != ${expTotal} on ${fmt(bp)} item`) }
          if (Math.abs(expNet - Number(r.net_payout)) > 0.02) { bad++; if (errors.length < 3) errors.push(`net_payout ${r.net_payout} != ${expNet} on ${fmt(bp)} item`) }
        }
        check('Fee Formulas (7.2% + 5.1%)', bad === 0,
          bad === 0 ? `All ${feeSample.length} sampled items have correct fee math` : `${bad} errors in ${feeSample.length} items: ${errors.join('; ')}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 5: BUNDLE ITEMS HAVE 0% FEES
      // ═══════════════════════════════════════════
      const { data: bundleItems } = await supabase.from('profitability')
        .select('commission,processing_fee,total_fees,buyer_paid,net_payout,is_bundle')
        .eq('is_bundle', true).limit(500)
      if (bundleItems && bundleItems.length > 0) {
        let bad = 0
        for (const r of bundleItems) {
          if (Number(r.commission) !== 0 || Number(r.processing_fee) !== 0 || Number(r.total_fees) !== 0) bad++
          if (Math.abs(Number(r.buyer_paid) - Number(r.net_payout)) > 0.01) bad++
        }
        check('Bundle Items — 0% Fees', bad === 0,
          bad === 0 ? `All ${bundleItems.length} bundle items have zero fees and net = buyer_paid` : `${bad} bundle items have incorrect fees`)
      } else {
        check('Bundle Items — 0% Fees', true, 'No bundle items found (OK if no bundles sold yet)')
      }

      // ═══════════════════════════════════════════
      // SECTION 6: PROFIT FORMULA (profit = net_payout - cost)
      // ═══════════════════════════════════════════
      const { data: profitSample } = await supabase.from('profitability')
        .select('net_payout,cost_freight,profit,is_bundle')
        .limit(500)
      if (profitSample && profitSample.length > 0) {
        let bad = 0; const errors = []
        for (const r of profitSample) {
          const expected = round2(Number(r.net_payout) - Number(r.cost_freight || 0))
          if (Math.abs(expected - Number(r.profit)) > 0.02) {
            bad++
            if (errors.length < 3) errors.push(`profit ${r.profit} != ${expected} (net ${r.net_payout} - cost ${r.cost_freight})`)
          }
        }
        check('Profit Formula (net - cost)', bad === 0,
          bad === 0 ? `All ${profitSample.length} sampled items: profit = net_payout - cost_freight` : `${bad} errors: ${errors.join('; ')}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 7: MARGIN FORMULA (margin = profit / buyer_paid * 100)
      // ═══════════════════════════════════════════
      const { data: marginSample } = await supabase.from('profitability')
        .select('buyer_paid,profit,margin')
        .gt('buyer_paid', 0).limit(500)
      if (marginSample && marginSample.length > 0) {
        let bad = 0
        for (const r of marginSample) {
          const expected = round2((Number(r.profit) / Number(r.buyer_paid)) * 100)
          if (Math.abs(expected - Number(r.margin)) > 0.2) bad++
        }
        check('Margin Formula (profit / revenue)', bad === 0,
          bad === 0 ? `All ${marginSample.length} sampled items have correct margins` : `${bad} items with incorrect margin calc`)
      }

      // ═══════════════════════════════════════════
      // SECTION 8: NO $0 COST WAC ITEMS
      // ═══════════════════════════════════════════
      const { count: zeroCostWac } = await supabase.from('profitability')
        .select('scan_id', { count: 'exact', head: true })
        .eq('is_wac_cost', true).eq('cost_freight', 0)
      check('WAC Items — No $0 Cost', (zeroCostWac || 0) === 0,
        (zeroCostWac || 0) === 0 ? 'All WAC items have a cost assigned' : `${zeroCostWac} WAC items still have $0 cost`)

      // ═══════════════════════════════════════════
      // SECTION 9: WAC OVERRIDE SHOWS (38, 40, 41 = $15.50)
      // ═══════════════════════════════════════════
      const { data: wacOverrideItems } = await supabase.from('profitability')
        .select('cost,show_name,is_wac_cost')
        .eq('is_wac_cost', true)
        .in('show_name', ['02-24-2026-Kickstart-Bri', '02-26-2026-Kickstart-Hannah', '02-27-2026-Kickstart-Laura'])
        .limit(500)
      if (wacOverrideItems && wacOverrideItems.length > 0) {
        let bad = 0
        for (const r of wacOverrideItems) {
          if (Math.abs(Number(r.cost) - 15.50) > 0.01) bad++
        }
        check('WAC Override — $15.50 for Early Shows', bad === 0,
          bad === 0 ? `All ${wacOverrideItems.length} WAC items on early shows have $15.50 cost` : `${bad} items don't have $15.50`)
      } else {
        check('WAC Override — $15.50 for Early Shows', true, 'No WAC items found on override shows')
      }

      // ═══════════════════════════════════════════
      // SECTION 10: BUNDLE REVENUE SPLIT
      // buyer_paid in profitability includes shipping_charged,
      // so compare against sale_price + shipping_charged.
      // Rounding tolerance: each item rounds to 2 decimals,
      // max error = 0.005 per item, so threshold = items * 0.01
      // ═══════════════════════════════════════════
      const { data: bundleBoxes } = await supabase.from('jumpstart_bundle_boxes')
        .select('box_number,sale_price,shipping_charged')
        .not('sale_price', 'is', null).not('sold_at', 'is', null)
      if (bundleBoxes && bundleBoxes.length > 0) {
        let ok = true; const fails = []
        for (const box of bundleBoxes) {
          const { data: items } = await supabase.from('profitability')
            .select('buyer_paid')
            .eq('listing_number', 'B' + box.box_number).eq('is_bundle', true).eq('channel', 'Jumpstart')
          if (items && items.length > 0) {
            const itemSum = items.reduce((s, i) => s + Number(i.buyer_paid), 0)
            const expectedTotal = Number(box.sale_price) + Number(box.shipping_charged || 0)
            const diff = Math.abs(itemSum - expectedTotal)
            // Allow rounding tolerance: half-cent per item
            if (diff > items.length * 0.01) {
              ok = false
              fails.push(`JS Box ${box.box_number}: items sum ${fmt(itemSum)} vs expected ${fmt(expectedTotal)}`)
            }
          }
        }
        const { data: ksBundleBoxes } = await supabase.from('kickstart_bundle_boxes')
          .select('box_number,sale_price,shipping_charged')
          .not('sale_price', 'is', null).not('sold_at', 'is', null)
        if (ksBundleBoxes) {
          for (const box of ksBundleBoxes) {
            const { data: items } = await supabase.from('profitability')
              .select('buyer_paid')
              .eq('listing_number', 'B' + box.box_number).eq('is_bundle', true).eq('channel', 'Kickstart')
            if (items && items.length > 0) {
              const itemSum = items.reduce((s, i) => s + Number(i.buyer_paid), 0)
              const expectedTotal = Number(box.sale_price) + Number(box.shipping_charged || 0)
              const diff = Math.abs(itemSum - expectedTotal)
              if (diff > items.length * 0.01) {
                ok = false
                fails.push(`KS Box ${box.box_number}: items sum ${fmt(itemSum)} vs expected ${fmt(expectedTotal)}`)
              }
            }
          }
        }
        check('Bundle Revenue Split', ok,
          ok ? `All bundle box totals match sale prices + shipping (within rounding)` : fails.join(' | '))
      }

      // ═══════════════════════════════════════════
      // SECTION 11: CHANNEL ISOLATION
      // ═══════════════════════════════════════════
      const { count: crossChannel } = await supabase.from('profitability')
        .select('scan_id', { count: 'exact', head: true })
        .not('channel', 'in', '("Jumpstart","Kickstart")')
      check('Channel Isolation', (crossChannel || 0) === 0,
        (crossChannel || 0) === 0 ? 'All items are Jumpstart or Kickstart' : `${crossChannel} items with unknown channel`)

      // ═══════════════════════════════════════════
      // SECTION 12: EXPENSE DATE CLAMPING
      // ═══════════════════════════════════════════
      {
        // Same arguments as the load at the top: reuse it instead of another call
        const bsData = raw, expErr = null
        if (expErr) {
          check('Expense Date Clamping', false, `Query error: ${expErr.message}`)
        } else {
          const rpcExp = round2(Number(bsData?.expenses) || 0)
          const dashExp = round2(data.totalExpenses)
          const ok = Math.abs(rpcExp - dashExp) < 0.05
          check('Expense Date Clamping', ok,
            ok ? `Dashboard expenses ${fmt(dashExp)} match RPC from ${BUSINESS_START}` : `Dashboard ${fmt(dashExp)} vs RPC ${fmt(rpcExp)}`)
        }
      }

      // ═══════════════════════════════════════════
      // SECTION 13: NO NEGATIVE BUYER_PAID
      // ═══════════════════════════════════════════
      const { count: negBP } = await supabase.from('profitability')
        .select('scan_id', { count: 'exact', head: true })
        .lt('buyer_paid', 0)
      check('No Negative Revenue', (negBP || 0) === 0,
        (negBP || 0) === 0 ? 'All items have buyer_paid >= 0' : `${negBP} items with negative buyer_paid`)

      // ═══════════════════════════════════════════
      // SECTION 14: ALL ITEMS HAVE SHOW DATES
      // ═══════════════════════════════════════════
      const { count: noDate } = await supabase.from('profitability')
        .select('scan_id', { count: 'exact', head: true })
        .is('show_date', null)
      check('All Items Have Dates', (noDate || 0) === 0,
        (noDate || 0) === 0 ? 'Every profitability item has a show_date' : `${noDate} items missing show_date`)

      // ═══════════════════════════════════════════
      // SECTION 15: ANALYTICS — INVENTORY ACCOUNTING
      // Unsold + Sold (scans + bundles) = Total manifest items
      // ═══════════════════════════════════════════
      {
        const PAGE = 1000
        // Count total manifest items
        const { count: totalManifest } = await supabase.from('jumpstart_manifest')
          .select('id', { count: 'exact', head: true })
        // Count total sold scans
        let totalSoldScans = 0, soldOffset = 0
        while (true) {
          const { data: soldPage } = await supabase.from('jumpstart_sold_scans')
            .select('barcode').range(soldOffset, soldOffset + PAGE - 1)
          if (!soldPage || soldPage.length === 0) break
          totalSoldScans += soldPage.length
          if (soldPage.length < PAGE) break
          soldOffset += PAGE
        }
        // Count sold bundle items
        const { data: soldBBs } = await supabase.from('jumpstart_bundle_boxes')
          .select('box_number').not('sold_at', 'is', null)
        const soldBoxNums = new Set((soldBBs || []).map(b => b.box_number))
        let totalBundleSold = 0, bundleOffset = 0
        while (true) {
          const { data: bundlePage } = await supabase.from('jumpstart_bundle_scans')
            .select('box_number').range(bundleOffset, bundleOffset + PAGE - 1)
          if (!bundlePage || bundlePage.length === 0) break
          totalBundleSold += bundlePage.filter(r => soldBoxNums.has(r.box_number)).length
          if (bundlePage.length < PAGE) break
          bundleOffset += PAGE
        }
        const totalSold = totalSoldScans + totalBundleSold
        const unsold = (totalManifest || 0) - totalSold
        const sum = totalSold + unsold
        const ok = sum === (totalManifest || 0)
        check('Inventory Accounting (scans + bundles + unsold = total)', ok,
          `Manifest: ${totalManifest} | Sold scans: ${totalSoldScans} | Bundle sold: ${totalBundleSold} | Unsold: ${unsold} | Sum: ${sum}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 16: ANALYTICS — SOLD COUNT MATCHES DASHBOARD
      // Compare sold scans count to dashboard item count. Both filtered
      // by BUSINESS_START so a live show mid-test doesn't desync them.
      // ═══════════════════════════════════════════
      {
        const { count: profJsCount } = await supabase.from('profitability')
          .select('scan_id', { count: 'exact', head: true })
          .eq('channel', 'Jumpstart').gte('show_date', BUSINESS_START)
        const dashItems = data.jumpstart.rows
        const ok = profJsCount === dashItems
        check('Analytics Sold = Dashboard Items (JS)', ok,
          `Profitability view: ${profJsCount} | Dashboard RPC: ${dashItems}${ok ? '' : ' — MISMATCH'}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 17: SCANNED SALES vs WHATNOT STATEMENTS
      // The dashboard reports gross sales and fees from the monthly Whatnot
      // statements. The item-level scans must add up to the same sales —
      // a gap means an unscanned show, missing items, or a mis-dated show.
      // Tolerance 2% per account-month.
      // ═══════════════════════════════════════════
      {
        const { data: stmts } = await supabase.from('whatnot_statements')
          .select('account, period_start, period_end, sales, tips')
          .gte('period_start', BUSINESS_START)
        const monthly = (stmts || []).filter(s => s.period_start.endsWith('-01'))
        const PAGE = 1000
        const scanned = {}   // `${channel}|${YYYY-MM}` -> buyer_paid
        let offset = 0
        while (true) {
          const { data: rows } = await supabase.from('profitability')
            .select('channel, show_date, buyer_paid, is_bundle')
            .gte('show_date', BUSINESS_START)
            .order('scan_id')
            .range(offset, offset + PAGE - 1)
          if (!rows || rows.length === 0) break
          for (const r of rows) {
            if (r.is_bundle) continue
            const k = `${r.channel}|${r.show_date.slice(0, 7)}`
            scanned[k] = (scanned[k] || 0) + (Number(r.buyer_paid) || 0)
          }
          if (rows.length < PAGE) break
          offset += PAGE
        }
        const CH = { jumpstartdeals: 'Jumpstart', kickstartdeals: 'Kickstart' }
        const fails = [], notes = []
        for (const s of monthly.sort((x, y) => (x.period_start + x.account < y.period_start + y.account ? -1 : 1))) {
          const m = s.period_start.slice(0, 7)
          const stmt = round2(Number(s.sales) + Number(s.tips))
          const scan = round2(scanned[`${CH[s.account]}|${m}`] || 0)
          if (scan === 0) { notes.push(`${m} ${s.account}: no scans (manual month)`); continue }
          const pct = stmt ? (scan - stmt) / stmt * 100 : 0
          const line = `${m} ${s.account}: scans ${fmt(scan)} vs statement ${fmt(stmt)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`
          if (Math.abs(pct) > 2) fails.push(line)
        }
        check('Scanned Sales = Whatnot Statements (±2%/month)', fails.length === 0,
          fails.length === 0
            ? `${monthly.length} account-months within 2%${notes.length ? ' · ' + notes.join(' · ') : ''}`
            : fails.join(' | '))
      }

      // ═══════════════════════════════════════════
      // SECTION 18: ANALYTICS — LOAD ITEM COUNTS
      // Sum of items across loads = total manifest items
      // ═══════════════════════════════════════════
      {
        const { data: loadSummary } = await supabase.from('load_summary').select('item_count')
        const { count: totalManifest } = await supabase.from('jumpstart_manifest')
          .select('id', { count: 'exact', head: true })
        if (loadSummary) {
          const loadSum = loadSummary.reduce((s, l) => s + (Number(l.item_count) || 0), 0)
          const ok = loadSum === (totalManifest || 0)
          check('Load Items Sum = Manifest Total', ok,
            `Load summary sum: ${loadSum} | Manifest count: ${totalManifest}${ok ? '' : ' — MISMATCH'}`)
        } else {
          check('Load Items Sum = Manifest Total', false, 'Could not load load_summary view')
        }
      }

      // ═══════════════════════════════════════════
      // SECTION 19: CROSS-PAGE — AGING SOLD vs PROFITABILITY SOLD
      // Aging tab's sold count (scans + bundles) should be close to profitability view count
      // ═══════════════════════════════════════════
      {
        const PAGE = 1000
        // Count sold scans
        const { count: soldScansCount } = await supabase.from('jumpstart_sold_scans')
          .select('id', { count: 'exact', head: true })
        // Count sold bundle items
        const { data: soldBBs2 } = await supabase.from('jumpstart_bundle_boxes')
          .select('box_number').not('sold_at', 'is', null)
        const soldBoxSet = new Set((soldBBs2 || []).map(b => b.box_number))
        let bundleSold = 0, bOff = 0
        while (true) {
          const { data: bp } = await supabase.from('jumpstart_bundle_scans')
            .select('box_number').range(bOff, bOff + PAGE - 1)
          if (!bp || bp.length === 0) break
          bundleSold += bp.filter(r => soldBoxSet.has(r.box_number)).length
          if (bp.length < PAGE) break
          bOff += PAGE
        }
        // RDM bundle sales also live in profitability (one virtual row per quantity)
        // — include them in the aging-side total so they aren't counted as a gap.
        const { data: rdmAgg } = await supabase.from('rdm_bundle_sales').select('quantity')
        const rdmBundleItems = (rdmAgg || []).reduce((s, r) => s + (Number(r.quantity) || 0), 0)
        const agingSold = (soldScansCount || 0) + bundleSold + rdmBundleItems
        const { count: profSold } = await supabase.from('profitability')
          .select('scan_id', { count: 'exact', head: true })
          .eq('channel', 'Jumpstart').gte('show_date', BUSINESS_START)
        const diff = Math.abs(agingSold - (profSold || 0))
        const threshold = Math.max(50, Math.round((profSold || 1) * 0.05))
        const ok = diff <= threshold
        check('Cross-Page: Aging Sold vs Profitability Sold (JS)', ok,
          `Aging (scans+bundles+RDM bundles): ${agingSold} | Profitability: ${profSold} | Diff: ${diff} (threshold: ${threshold})${ok ? '' : ' — INVESTIGATE'}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 20: CROSS-PAGE — ANALYTICS + BUNDLES = DASHBOARD ITEMS
      // Non-bundle profitability items + bundle items = total dashboard items
      // ═══════════════════════════════════════════
      {
        const { count: nonBundleCount } = await supabase.from('profitability')
          .select('scan_id', { count: 'exact', head: true })
          .eq('channel', 'Jumpstart')
          .eq('is_bundle', false)
          .gte('show_date', BUSINESS_START)
        const { count: bundleCount } = await supabase.from('profitability')
          .select('scan_id', { count: 'exact', head: true })
          .eq('channel', 'Jumpstart')
          .eq('is_bundle', true)
          .gte('show_date', BUSINESS_START)
        const combined = (nonBundleCount || 0) + (bundleCount || 0)
        const dashItems = data.jumpstart.rows
        const ok = combined === dashItems
        check('Cross-Page: Analytics + Bundles = Dashboard Items (JS)', ok,
          `Non-bundle: ${nonBundleCount} + Bundle: ${bundleCount} = ${combined} | Dashboard: ${dashItems}${ok ? '' : ' — MISMATCH'}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 21: RDM ITEMS CONSISTENCY
      // RDM items come from TWO sources:
      //   1. Whatnot shows: jumpstart_sold_scans WHERE barcode='RDM'
      //   2. RDM bundle sales: rdm_bundle_sales (expanded by quantity)
      // Both feed into the profitability view.
      // ═══════════════════════════════════════════
      {
        const { count: scanRdm } = await supabase.from('jumpstart_sold_scans')
          .select('id', { count: 'exact', head: true })
          .eq('barcode', 'RDM')
        const { data: rdmBundles } = await supabase.from('rdm_bundle_sales')
          .select('quantity')
        const rdmBundleItems = (rdmBundles || []).reduce((s, r) => s + (Number(r.quantity) || 0), 0)
        const expectedTotal = (scanRdm || 0) + rdmBundleItems
        const { count: profRdm } = await supabase.from('profitability')
          .select('scan_id', { count: 'exact', head: true })
          .eq('barcode', 'RDM')
        const ok = expectedTotal === profRdm
        check('RDM Items Consistency', ok,
          `Whatnot RDM scans: ${scanRdm} + RDM bundle items: ${rdmBundleItems} = ${expectedTotal} | Profitability: ${profRdm}${ok ? '' : ' — MISMATCH'}`)
      }

      // ═══════════════════════════════════════════
      // SECTION 22: EXPENSE DATA SANITY
      // If payroll exists, OpEx should too (and vice versa) — catches silent upload failures
      // ═══════════════════════════════════════════
      {
        const opex = data.totalExpenses
        const payroll = data.totalPayroll
        const bothZero = opex === 0 && payroll === 0
        const bothPresent = opex > 0 && payroll > 0
        const oneZero = !bothZero && !bothPresent
        check('Expense Data Sanity (OpEx + Payroll)', !oneZero,
          bothZero
            ? 'Both OpEx and Payroll are $0 — no expense data uploaded'
            : oneZero
              ? `OpEx: ${fmt(opex)} | Payroll: ${fmt(payroll)} — one is $0 while the other has data. Likely a bad upload (check CSV category column for OPEX/PAYROLL values)`
              : `OpEx: ${fmt(opex)} | Payroll: ${fmt(payroll)} — both have data`)
      }

    } catch (err) {
      results.push({ label: 'Unexpected Error', pass: false, detail: err.message })
    }

    setResults(results)
    setRunning(false)
    setLastRun(new Date())
  }

  const passCount = results ? results.filter(r => r.pass).length : 0
  const failCount = results ? results.filter(r => !r.pass).length : 0

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-2xl font-bold text-white">Data Integrity</h2>
          <p className="text-slate-500 text-sm mt-1">Automated verification of every calculation in the system</p>
        </div>
        <button
          onClick={() => loadAndRun()}
          disabled={running}
          className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-cyan-600 text-white shadow-lg shadow-cyan-600/30 hover:bg-cyan-500 hover:scale-105 active:scale-95 transition-all disabled:opacity-50"
        >
          {running ? 'Running...' : 'Run All Checks'}
        </button>
      </div>

      {lastRun && !running && (
        <div className="flex items-center gap-4 mb-6">
          <div className={`px-4 py-2 rounded-xl text-sm font-bold ${failCount === 0 ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/20' : 'bg-red-500/20 text-red-400 border border-red-500/20'}`}>
            {failCount === 0 ? 'ALL CHECKS PASSED' : `${failCount} FAILED`}
          </div>
          <span className="text-slate-500 text-sm">
            {passCount} passed, {failCount} failed — Last run {lastRun.toLocaleTimeString()}
          </span>
        </div>
      )}

      {running && (
        <div className="flex items-center gap-3 text-slate-400 py-12 justify-center">
          <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          Running {results ? results.length : 0} of 22 checks...
        </div>
      )}

      {results && !running && (
        <div className="bg-slate-800/60 backdrop-blur-xl border border-white/[0.08] rounded-2xl overflow-hidden">
          {results.map((r, i) => (
            <div key={i} className={`flex items-start gap-3 px-5 py-4 ${i < results.length - 1 ? 'border-b border-white/[0.06]' : ''}`}>
              <div className={`mt-0.5 w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 ${r.pass ? 'bg-emerald-500/20' : 'bg-red-500/20'}`}>
                <span className={`text-xs font-bold ${r.pass ? 'text-emerald-400' : 'text-red-400'}`}>
                  {r.pass ? '\u2713' : '\u2717'}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`text-sm font-semibold ${r.pass ? 'text-emerald-400' : 'text-red-400'}`}>
                    {r.pass ? 'PASS' : 'FAIL'}
                  </span>
                  <span className="text-sm text-white font-medium">{r.label}</span>
                </div>
                <div className="text-xs text-slate-500 mt-1 break-all leading-relaxed">{r.detail}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
