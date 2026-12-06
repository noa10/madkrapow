#!/usr/bin/env node
/**
 * Merchant order-flow latency probe.
 *
 * Times the exact PostgREST/RPC calls the merchant order list, the order
 * detail page and the status-change route make, against the project in
 * `apps/web/.env.local` (or the environment).
 *
 * Usage:  node scripts/perf/order-flow-latency.mjs [runs]
 *
 * It only reads. Safe to run against production. To run with least privilege,
 * put a read-only key in `ORDER_PROBE_SUPABASE_KEY`; otherwise it falls back to
 * `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS. Keep every probe below a
 * SELECT/RPC — this script must never write.
 */
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createClient } from "@supabase/supabase-js"

const here = dirname(fileURLToPath(import.meta.url))
const envPath = resolve(here, "../../.env.local")

function loadEnv() {
  const env = { ...process.env }
  try {
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim())
      if (match && !env[match[1]]) env[match[1]] = match[2].replace(/^"|"$/g, "")
    }
  } catch {
    // Fall back to the process environment (CI, Vercel).
  }
  return env
}

const env = loadEnv()
const url = env.NEXT_PUBLIC_SUPABASE_URL
const key = env.ORDER_PROBE_SUPABASE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY")
  process.exit(1)
}

const runsArg = process.argv[2]
const RUNS = runsArg === undefined ? 7 : Number(runsArg)
if (!Number.isInteger(RUNS) || RUNS < 1) {
  console.error(`runs must be a positive integer, got "${runsArg}"`)
  process.exit(1)
}

const supabase = createClient(url, key, { auth: { persistSession: false } })

// Mirrors ADMIN_ORDER_LIST_COLUMNS in src/lib/admin/order-select.ts.
const LIST_COLUMNS = [
  "id",
  "display_code",
  "status",
  "total_cents",
  "created_at",
  "delivery_type",
  "table_label",
  "pax",
  "fulfillment_type",
  "dispatch_status",
  "customer_name",
  "customer_phone",
  "order_kind",
  "source",
  "payment_method",
  "kitchen_status",
  "stripe_payment_intent_id",
  "stripe_session_id",
  "billplz_bill_id",
]
const LIST_EMBEDS = ", order_items(quantity), channel_orders(channel, external_order_number)"
const LIST_SELECT = LIST_COLUMNS.join(", ") + LIST_EMBEDS
const LIST_SELECT_NO_EMBED = LIST_COLUMNS.join(", ")

const PREPARING = ["pending", "paid", "accepted", "preparing"]
const READY = ["ready"]
const HISTORY = ["picked_up", "delivered", "cancelled"]

const now = new Date()
const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString()

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, index)]
}

async function time(label, fn) {
  const samples = []
  let meta = {}
  for (let i = 0; i < RUNS; i++) {
    const started = performance.now()
    try {
      const result = await fn()
      samples.push(performance.now() - started)
      if (result) meta = result
    } catch (error) {
      // One broken flow must not discard the flows already measured.
      return { label, p50: null, p95: null, error: error?.message ?? String(error) }
    }
  }
  return {
    label,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    ...meta,
  }
}

function report(rows) {
  const header = ["flow", "p50 ms", "p95 ms", "rows", "payload", "queries"]
  const body = rows.map((r) =>
    r.error
      ? [r.label, `ERROR: ${r.error}`, "-", "-", "-", "-"]
      : [
          r.label,
          r.p50.toFixed(1),
          r.p95.toFixed(1),
          r.rows ?? "-",
          r.payload ?? "-",
          r.queries ?? "-",
        ]
  )
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((b) => String(b[i]).length)))
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join("  ")
  console.log(line(header))
  console.log(widths.map((w) => "-".repeat(w)).join("  "))
  for (const row of body) console.log(line(row))
}

function bytes(json) {
  return `${(Buffer.byteLength(JSON.stringify(json ?? null)) / 1024).toFixed(0)} KB`
}

async function main() {
  // Warm the connection pool so the first sample is not a TCP/TLS handshake.
  await supabase.from("orders").select("id").limit(1)

  const rows = []

  rows.push(
    await time("order list (preparing tab)", async () => {
      const { data, error } = await supabase
        .from("orders")
        .select(LIST_SELECT)
        .in("status", PREPARING)
        .eq("fulfillment_type", "asap")
        .order("created_at", { ascending: false })
        .limit(200)
      if (error) throw error
      return { rows: data.length, payload: bytes(data) }
    })
  )

  rows.push(
    await time("order list (ready tab)", async () => {
      const { data, error } = await supabase
        .from("orders")
        .select(LIST_SELECT)
        .in("status", READY)
        .eq("fulfillment_type", "asap")
        .order("created_at", { ascending: false })
        .limit(200)
      if (error) throw error
      return { rows: data.length, payload: bytes(data) }
    })
  )

  rows.push(
    await time("order list (history tab)", async () => {
      const { data, error } = await supabase
        .from("orders")
        .select(LIST_SELECT)
        .in("status", HISTORY)
        .gte("created_at", startOfDay)
        .lte("created_at", endOfDay)
        .order("created_at", { ascending: false })
        .limit(200)
      if (error) throw error
      return { rows: data.length, payload: bytes(data) }
    })
  )

  // Unbounded history: the only shape that returns a full 200-row page on a
  // quiet day, so it is the honest measure of the list query itself.
  rows.push(
    await time("order list (200 rows, with embed)", async () => {
      const { data, error } = await supabase
        .from("orders")
        .select(LIST_SELECT)
        .order("created_at", { ascending: false })
        .limit(200)
      if (error) throw error
      return { rows: data.length, payload: bytes(data) }
    })
  )

  rows.push(
    await time("order list (200 rows, no embed)", async () => {
      const { data, error } = await supabase
        .from("orders")
        .select(LIST_SELECT_NO_EMBED)
        .order("created_at", { ascending: false })
        .limit(200)
      if (error) throw error
      return { rows: data.length, payload: bytes(data) }
    })
  )

  rows.push(
    await time("tab counts (4 exact counts)", async () => {
      const results = await Promise.all([
        supabase.from("orders").select("id", { count: "exact", head: true }).in("status", PREPARING).eq("fulfillment_type", "asap"),
        supabase.from("orders").select("id", { count: "exact", head: true }).in("status", READY).eq("fulfillment_type", "asap"),
        // Mirrors useOrderTabCounts: one OR'd filter plus the terminal-status
        // exclusion — the parts that make this the most expensive of the four.
        supabase
          .from("orders")
          .select("id", { count: "exact", head: true })
          .or("order_kind.in.(bulk),fulfillment_type.eq.scheduled")
          .not("status", "in", "(picked_up,delivered,cancelled)"),
        supabase.from("orders").select("id", { count: "exact", head: true }).eq("status", "pending").eq("fulfillment_type", "asap"),
      ])
      const error = results.find((r) => r.error)?.error
      if (error) throw error
      return { queries: results.length }
    })
  )

  const { data: sample } = await supabase
    .from("orders")
    .select("id")
    .eq("status", "delivered")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()

  if (sample) {
    rows.push(
      await time("order detail (get_order_detail)", async () => {
        const { data, error } = await supabase.rpc("get_order_detail", { p_order_id: sample.id })
        if (error) throw error
        return { rows: (data?.order?.order_items ?? []).length, payload: bytes(data) }
      })
    )

    rows.push(
      await time("status route: order lookup", async () => {
        const { data, error } = await supabase
          .from("orders")
          // Mirrors the status route's projection.
          .select("status, delivery_type, source, kitchen_status, order_number")
          .eq("id", sample.id)
          .single()
        if (error) throw error
        return { rows: 1, queries: 1 }
      })
    )
  }

  rows.push(
    await time("today-asap summary", async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("status, total_cents")
        .eq("fulfillment_type", "asap")
        .gte("created_at", startOfDay)
        .lte("created_at", endOfDay)
        .order("created_at", { ascending: false })
        .limit(500)
      if (error) throw error
      return { rows: data.length, payload: bytes(data) }
    })
  )

  report(rows)
  console.log(`\nruns per flow: ${RUNS} (service role, RLS bypassed — policy cost is a JWT claim check)`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
