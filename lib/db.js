import { neon } from '@neondatabase/serverless';
import { HttpError } from './http.js';
import { HOURS_DEFAULTS } from './time.js';
import { LOYALTY_DEFAULTS } from './loyalty.js';
import { NEWS_DEFAULTS } from './newsletter.js';
import { UPSELL_DEFAULTS } from './upsell.js';
import { ATT_DEFAULTS } from './attendance.js';
import { shapeSeasons } from './seasons.js';
import { DEFAULT_PRODUCTS, DEFAULT_ADDONS, DELIVERY_DEFAULTS, RETIRED_PRODUCTS, CATALOG_VERSION, DEFAULT_CATEGORY_LIST, useCategories } from './menu.js';

// ---------------------------------------------------------------------------
// Connection. Created on first use, so a missing DATABASE_URL gives a clear
// error instead of crashing the server.
// ---------------------------------------------------------------------------
let client;
/**
 * Finds the database address. Accepts DATABASE_URL, or the names Neon's Vercel integration may use
 * (POSTGRES_URL, or a custom prefix like STORAGE_DATABASE_URL), and forgives common paste mistakes:
 * quotes, a leading "DATABASE_URL=", or the "psql '…'" command copied from Neon.
 */
export function databaseUrl(env = process.env) {
  const names = ['DATABASE_URL', 'POSTGRES_URL', ...Object.keys(env).filter((k) => /(_DATABASE_URL|_POSTGRES_URL)$/.test(k)).sort()];
  for (const k of names) {
    let v = String(env[k] || '').trim();
    if (!v) continue;
    v = v.replace(/^[A-Z_]*DATABASE_URL\s*=\s*/, '').replace(/^psql\s+/, '').trim().replace(/^['"]|['"]$/g, '').trim();
    if (/^postgres(ql)?:\/\/\S+$/.test(v)) return { url: v, name: k };
  }
  const found = names.filter((k) => env[k]);
  return { url: null, problem: found.length ? `${found.join(', ')} is set but doesn't start with postgresql:// (copy the connection string from Neon → Connect)` : 'DATABASE_URL is not set for this deployment' };
}
function db() {
  if (!client) {
    const { url, problem } = databaseUrl();
    if (!url) {
      console.error(`Database not connected: ${problem}. Add your Neon connection string in Vercel → Settings → Environment Variables (Production), then Redeploy. Locally: .env`);
      throw new HttpError(503, `The database is not connected yet: ${problem}.`);
    }
    client = neon(url);
  }
  return client;
}
export const sql = (strings, ...values) => db()(strings, ...values);
/** Runs several queries in ONE round trip (and one transaction). Pass queries built with sql`…`. */
export const batch = (queries) => db().transaction(queries);

// ---------------------------------------------------------------------------
// Schema. A warm server checks it with ONE query; the full setup runs only
// when the version below changes.
// ---------------------------------------------------------------------------
const SCHEMA_VERSION = '40';
let ready;
export function ensureSchema() {
  ready ??= (async () => {
    const cur = await sql`SELECT value FROM meta WHERE key = 'schema'`.catch(() => []);
    if (cur[0]?.value === SCHEMA_VERSION) return;
    await migrate();
  })().catch((e) => { ready = undefined; throw e; });
  return ready;
}

async function migrate() {
  const products = JSON.stringify(DEFAULT_PRODUCTS);
  const addons = JSON.stringify(DEFAULT_ADDONS);
  const delivery = JSON.stringify(DELIVERY_DEFAULTS);
  await batch([
    sql`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,

    sql`CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, code TEXT NOT NULL, token TEXT NOT NULL, name TEXT NOT NULL,
      pickup_label TEXT NOT NULL, pickup_at TIMESTAMPTZ NOT NULL, note TEXT NOT NULL DEFAULT '',
      items JSONB NOT NULL, total_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'counter'`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'unpaid'`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payments JSONB`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_id TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_url TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_id TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_via TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_id TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'online'`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_type TEXT NOT NULL DEFAULT 'pickup'`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_cents INTEGER`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_type TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_cents INTEGER NOT NULL DEFAULT 0`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee_cents INTEGER NOT NULL DEFAULT 0`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery JSONB`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS tendered_cents INTEGER`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS change_cents INTEGER`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS reference TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS user_id TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS shift_id TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_applied BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS staff_read_at TIMESTAMPTZ`,
    sql`CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status)`,
    sql`CREATE INDEX IF NOT EXISTS orders_created_idx ON orders (created_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS orders_checkout_idx ON orders (checkout_id)`,
    sql`CREATE INDEX IF NOT EXISTS orders_shift_idx ON orders (shift_id)`,

    sql`CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1), accepting BOOLEAN NOT NULL DEFAULT TRUE,
      sold_out JSONB NOT NULL DEFAULT '[]'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS pay_online BOOLEAN NOT NULL DEFAULT TRUE`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS pay_counter BOOLEAN NOT NULL DEFAULT TRUE`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS qr_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS qr_name TEXT NOT NULL DEFAULT ''`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS qr_number TEXT NOT NULL DEFAULT ''`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS qr_image TEXT NOT NULL DEFAULT ''`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS delivery JSONB`,
    sql`INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
    sql`UPDATE settings SET delivery = ${delivery}::jsonb WHERE id = 1 AND delivery IS NULL`,

    sql`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL, pass_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'cashier', perms JSONB NOT NULL DEFAULT '[]'::jsonb,
      active BOOLEAN NOT NULL DEFAULT TRUE, deleted BOOLEAN NOT NULL DEFAULT FALSE,
      session_ver INTEGER NOT NULL DEFAULT 1, last_login TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users (lower(username)) WHERE NOT deleted`,

    sql`CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      closed_at TIMESTAMPTZ, opening_cents INTEGER NOT NULL DEFAULT 0, counted_cents INTEGER,
      expected_cents INTEGER, note TEXT NOT NULL DEFAULT '', summary JSONB, closed_by TEXT)`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS shifts_one_open_idx ON shifts (user_id) WHERE closed_at IS NULL`,
    sql`CREATE INDEX IF NOT EXISTS shifts_opened_idx ON shifts (opened_at DESC)`,

    sql`CREATE TABLE IF NOT EXISTS cash_moves (
      id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('in','out')),
      cents INTEGER NOT NULL CHECK (cents > 0), category TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS cash_moves_shift_idx ON cash_moves (shift_id)`,
    sql`CREATE INDEX IF NOT EXISTS cash_moves_created_idx ON cash_moves (created_at DESC)`,

    sql`CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY, cat TEXT NOT NULL, name TEXT NOT NULL, price INTEGER,
      available BOOLEAN NOT NULL DEFAULT TRUE, stock INTEGER, low_stock INTEGER NOT NULL DEFAULT 5,
      hot BOOLEAN NOT NULL DEFAULT FALSE, sort INTEGER NOT NULL DEFAULT 0, deleted BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`INSERT INTO products (id, cat, name, price, hot, sort)
        SELECT id, cat, name, price, hot, sort FROM jsonb_to_recordset(${products}::jsonb)
          AS x(id text, cat text, name text, price int, hot bool, sort int)
        ON CONFLICT (id) DO NOTHING`,
    // Items marked sold out in older versions keep that state.
    sql`UPDATE products SET available = FALSE
        WHERE id IN (SELECT jsonb_array_elements_text(sold_out) FROM settings WHERE id = 1)`,
    sql`UPDATE settings SET sold_out = '[]'::jsonb WHERE id = 1`,

    sql`CREATE TABLE IF NOT EXISTS addons (
      id TEXT PRIMARY KEY, grp TEXT NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE, sort INTEGER NOT NULL DEFAULT 0, deleted BOOLEAN NOT NULL DEFAULT FALSE)`,
    sql`INSERT INTO addons (id, grp, name, price, sort)
        SELECT id, grp, name, price, sort FROM jsonb_to_recordset(${addons}::jsonb)
          AS x(id text, grp text, name text, price int, sort int)
        ON CONFLICT (id) DO NOTHING`,

    sql`CREATE TABLE IF NOT EXISTS stock_log (
      id BIGSERIAL PRIMARY KEY, product_id TEXT NOT NULL, user_id TEXT, delta INTEGER NOT NULL,
      stock_after INTEGER, reason TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS stock_log_created_idx ON stock_log (created_at DESC)`,

    sql`CREATE TABLE IF NOT EXISTS messages (
      id BIGSERIAL PRIMARY KEY, order_id TEXT NOT NULL, sender TEXT NOT NULL CHECK (sender IN ('customer','staff')),
      user_id TEXT, body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS messages_order_idx ON messages (order_id, id)`,
    sql`CREATE INDEX IF NOT EXISTS messages_created_idx ON messages (created_at DESC)`,

    // v7: product costing, saved theme per user, expenses (monthly costing & liquidation)
    sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS cost INTEGER`,
    sql`ALTER TABLE addons ADD COLUMN IF NOT EXISTS cost INTEGER`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'auto'`,
    sql`CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY, spent_on DATE NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      cents INTEGER NOT NULL CHECK (cents > 0), reference TEXT NOT NULL DEFAULT '', user_id TEXT,
      deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS expenses_month_idx ON expenses (spent_on)`,

    // v8: opening hours, happy hour promos, nightly summary, product photos, scheduled orders, activity log
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS hours JSONB`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS promos JSONB NOT NULL DEFAULT '[]'::jsonb`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS summary JSONB`,
    sql`UPDATE settings SET hours = ${JSON.stringify(HOURS_DEFAULTS)}::jsonb WHERE id = 1 AND hours IS NULL`,
    sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS photo_ver INTEGER`,
    sql`CREATE TABLE IF NOT EXISTS product_images (
      product_id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, ver INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ`,
    sql`CREATE TABLE IF NOT EXISTS audit_log (
      id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id TEXT, user_name TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail JSONB)`,
    sql`CREATE INDEX IF NOT EXISTS audit_at_idx ON audit_log (at DESC)`,

    // v9: promo codes (online + POS) and custom POS discounts
    sql`CREATE TABLE IF NOT EXISTS promo_codes (
      code TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('pct','fixed')), value INTEGER NOT NULL CHECK (value > 0),
      min_cents INTEGER NOT NULL DEFAULT 0, max_off_cents INTEGER, starts_on TEXT, ends_on TEXT, max_uses INTEGER,
      channel TEXT NOT NULL DEFAULT 'both' CHECK (channel IN ('both','online','pos')), note TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE, deleted BOOLEAN NOT NULL DEFAULT FALSE, created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT`,
    sql`CREATE INDEX IF NOT EXISTS orders_promo_idx ON orders (promo_code) WHERE promo_code IS NOT NULL`,

    // v10: a promo code can be advertised as a pop-up on the website
    sql`ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS popup BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS popup_title TEXT NOT NULL DEFAULT ''`,
    sql`ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS popup_text TEXT NOT NULL DEFAULT ''`,

    // v11: Buy 1 Take 1 deals
    sql`CREATE TABLE IF NOT EXISTS deals (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'b1t1', title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      product_ids JSONB NOT NULL DEFAULT '[]'::jsonb, pair_cents INTEGER, days JSONB NOT NULL DEFAULT '[]'::jsonb,
      starts_on TEXT, ends_on TEXT, channel TEXT NOT NULL DEFAULT 'both' CHECK (channel IN ('both','online','pos')),
      max_pairs INTEGER, popup BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN NOT NULL DEFAULT TRUE,
      deleted BOOLEAN NOT NULL DEFAULT FALSE, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS deal_cents INTEGER NOT NULL DEFAULT 0`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS deals JSONB`,

    // v12: "buy this, get that" promo codes (kind 'bogo': the rules are in the bogo column)
    sql`ALTER TABLE promo_codes DROP CONSTRAINT IF EXISTS promo_codes_kind_check`,
    sql`ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_kind_check CHECK (kind IN ('pct','fixed','bogo'))`,
    sql`ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS bogo JSONB`,

    // v13: stamp card (by mobile number) and cart suggestions
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS loyalty JSONB`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS upsell JSONB`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_phone TEXT`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_earn INTEGER NOT NULL DEFAULT 0`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_used INTEGER NOT NULL DEFAULT 0`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_cents INTEGER NOT NULL DEFAULT 0`,
    sql`CREATE INDEX IF NOT EXISTS orders_loyalty_idx ON orders (loyalty_phone) WHERE loyalty_phone IS NOT NULL`,
    sql`CREATE TABLE IF NOT EXISTS loyalty_adjust (
      id BIGSERIAL PRIMARY KEY, phone TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '',
      user_id TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS loyalty_adjust_phone_idx ON loyalty_adjust (phone)`,

    // v14: email newsletter (sign-up pop-up; exported for Brevo / Mailchimp)
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS newsletter JSONB`,
    sql`CREATE TABLE IF NOT EXISTS subscribers (
      id BIGSERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', phone TEXT,
      source TEXT NOT NULL DEFAULT 'popup', token TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), subscribed_at TIMESTAMPTZ NOT NULL DEFAULT now(), unsub_at TIMESTAMPTZ)`,

    // v15: promo codes can work only between certain hours each day ("14:00" → "17:00")
    sql`ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS start_time TEXT`,
    sql`ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS end_time TEXT`,

    // v16: a second QR for Maya (next to GCash); orders remember which wallet the customer paid with
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS qr_maya JSONB`,
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS qr_wallet TEXT`,

    // v17: your own categories, in your order (Staff → Products → Categories)
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS categories JSONB`,

    // v18: employee portal + attendance (DTR). One row per person per business day (the unique index stops duplicates).
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS attendance JSONB`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS dtr JSONB`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_pw BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_logins INTEGER NOT NULL DEFAULT 0`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ`,
    sql`CREATE TABLE IF NOT EXISTS attendance (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, work_date TEXT NOT NULL,
      time_in TIMESTAMPTZ, time_out TIMESTAMPTZ,
      in_lat DOUBLE PRECISION, in_lng DOUBLE PRECISION, in_acc INTEGER, in_dist_m INTEGER, in_outside BOOLEAN NOT NULL DEFAULT FALSE,
      out_lat DOUBLE PRECISION, out_lng DOUBLE PRECISION, out_acc INTEGER, out_dist_m INTEGER, out_outside BOOLEAN NOT NULL DEFAULT FALSE,
      edited_by TEXT, edited_at TIMESTAMPTZ, edit_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (time_out IS NULL OR time_in IS NOT NULL), CHECK (time_out IS NULL OR time_out > time_in))`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS attendance_user_day_idx ON attendance (user_id, work_date)`,
    sql`CREATE INDEX IF NOT EXISTS attendance_day_idx ON attendance (work_date)`,

    // v19: work schedules + assignments (from a date; one per person per day), portal notifications, payroll
    sql`CREATE TABLE IF NOT EXISTS work_schedules (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, required_min INTEGER NOT NULL,
      break_min INTEGER NOT NULL DEFAULT 0, grace_min INTEGER NOT NULL DEFAULT 15, deadline TEXT NOT NULL, days_off JSONB NOT NULL DEFAULT '[]'::jsonb,
      location TEXT NOT NULL DEFAULT '', lat DOUBLE PRECISION, lng DOUBLE PRECISION, color TEXT, is_default BOOLEAN NOT NULL DEFAULT FALSE,
      deleted BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE TABLE IF NOT EXISTS schedule_assignments (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, schedule_id TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT,
      created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), CHECK (end_date IS NULL OR end_date >= start_date))`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS schedule_assign_user_start_idx ON schedule_assignments (user_id, start_date)`,
    sql`CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', data JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ)`,
    sql`CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC)`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS pay JSONB`,
    sql`CREATE TABLE IF NOT EXISTS payroll_runs (
      id BIGSERIAL PRIMARY KEY, period TEXT NOT NULL UNIQUE, period_from TEXT NOT NULL, period_to TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')), items JSONB NOT NULL DEFAULT '{}'::jsonb, snapshot JSONB,
      created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      finalized_by TEXT, finalized_at TIMESTAMPTZ)`,

    // v20: one-day schedule changes (a different shift, or a day off, on one date only)
    sql`CREATE TABLE IF NOT EXISTS schedule_overrides (
      user_id TEXT NOT NULL, work_date TEXT NOT NULL, schedule_id TEXT, day_off BOOLEAN NOT NULL DEFAULT FALSE,
      created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, work_date))`,

    // v21: shift sales reports (pop-up / New Road / store), supplies (cups, lids, milk…) per location, personal expenses
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS locations JSONB`,
    sql`CREATE TABLE IF NOT EXISTS supplies (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'pcs', sort INTEGER NOT NULL DEFAULT 0, low_at NUMERIC,
      active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE TABLE IF NOT EXISTS supply_stock (
      supply_id TEXT NOT NULL, location TEXT NOT NULL, qty NUMERIC NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (supply_id, location))`,
    sql`CREATE TABLE IF NOT EXISTS supply_log (
      id BIGSERIAL PRIMARY KEY, supply_id TEXT NOT NULL, location TEXT NOT NULL, delta NUMERIC NOT NULL, qty_after NUMERIC,
      kind TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', report_id TEXT, user_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS supply_log_created_idx ON supply_log (created_at)`,
    sql`CREATE TABLE IF NOT EXISTS shift_reports (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, location TEXT NOT NULL, work_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
      opening_cents INTEGER NOT NULL DEFAULT 0, closing_cents INTEGER, gcash_cents INTEGER NOT NULL DEFAULT 0, maya_cents INTEGER NOT NULL DEFAULT 0,
      items JSONB NOT NULL DEFAULT '[]'::jsonb, cash_outs JSONB NOT NULL DEFAULT '[]'::jsonb, supplies JSONB NOT NULL DEFAULT '[]'::jsonb,
      note TEXT NOT NULL DEFAULT '', totals JSONB, opened_at TIMESTAMPTZ NOT NULL DEFAULT now(), submitted_at TIMESTAMPTZ,
      reviewed_by TEXT, reviewed_at TIMESTAMPTZ, review_note TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS shift_reports_date_idx ON shift_reports (work_date)`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS shift_reports_one_open ON shift_reports (user_id) WHERE status = 'open'`,
    sql`INSERT INTO supplies (id, name, unit, sort, low_at) VALUES
      ('cup-16', 'Cups 16 oz', 'pcs', 1, 50), ('cup-18', 'Cups 18 oz', 'pcs', 2, 50), ('cup-22', 'Cups 22 oz', 'pcs', 3, 50),
      ('lids', 'Lids', 'pcs', 4, 50), ('straws', 'Straws', 'pcs', 5, 50), ('boba-straws', 'Boba straws', 'pcs', 6, 50),
      ('milk', 'Fresh milk', 'L', 7, 2), ('ice', 'Ice', 'bags', 8, 2)
      ON CONFLICT (id) DO NOTHING`,

    // v22: cups per order (stock per location), where each order was made, who may use restricted locations (New Road)
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS location TEXT`,
    sql`ALTER TABLE supply_log ADD COLUMN IF NOT EXISTS order_id TEXT`,
    sql`CREATE INDEX IF NOT EXISTS supply_log_order_idx ON supply_log (order_id) WHERE order_id IS NOT NULL`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS locs JSONB`,
    sql`INSERT INTO supplies (id, name, unit, sort, low_at) VALUES ('glass', 'Glassware', 'pcs', 3, 10) ON CONFLICT (id) DO NOTHING`,

    // v23: private letters from employees to the owner (only admins read them; coworkers and managers never see them)
    sql`CREATE TABLE IF NOT EXISTS letters (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, about JSONB NOT NULL DEFAULT '[]'::jsonb,
      likes TEXT NOT NULL DEFAULT '', dislikes TEXT NOT NULL DEFAULT '', ideas TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ, read_by TEXT)`,
    sql`CREATE INDEX IF NOT EXISTS letters_user_idx ON letters (user_id, created_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS letters_created_idx ON letters (created_at DESC)`,

    // v24: shift sales reports only for people an admin allows (admins always). Anyone who already filed one keeps it.
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS shift_report BOOLEAN`,
    sql`UPDATE users SET shift_report = (id IN (SELECT DISTINCT user_id FROM shift_reports)) WHERE shift_report IS NULL`,

    // v25: a shift report's start counts go into the stock when the shift starts (so POS sales during the shift aren't counted twice)
    sql`ALTER TABLE shift_reports ADD COLUMN IF NOT EXISTS start_applied JSONB`,

    // v26: part-timers (hourly rate) can pause their time: [{ s, e, sDist, sOut, eDist }] or [{ manual: true, min }] (set by an admin)
    sql`ALTER TABLE attendance ADD COLUMN IF NOT EXISTS breaks JSONB NOT NULL DEFAULT '[]'::jsonb`,

    // v27: hide products from the website; combos that use other products' stock; corrections to supply entries
    sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS components JSONB NOT NULL DEFAULT '[]'::jsonb`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS hide_sold_out BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE supply_log ADD COLUMN IF NOT EXISTS fix_of BIGINT`,

    // v28: admin alerts to staff screens (spoken and/or flashed); target NULL = everyone
    sql`CREATE TABLE IF NOT EXISTS alerts (id BIGSERIAL PRIMARY KEY, from_user TEXT NOT NULL, text TEXT NOT NULL, speak BOOLEAN NOT NULL DEFAULT FALSE,
      flash BOOLEAN NOT NULL DEFAULT FALSE, target JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,

    // v29: limits on sign-in, orders and other public forms, per device
    sql`CREATE TABLE IF NOT EXISTS rate_limits (k TEXT PRIMARY KEY, n INT NOT NULL, reset_at TIMESTAMPTZ NOT NULL)`,

    // v30: phone notifications for the staff app (low stock), and which low items were already announced
    sql`CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS push_subs_user_idx ON push_subs (user_id)`,
    sql`CREATE TABLE IF NOT EXISTS low_alerts (k TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now())`,

    // v31: which phone alerts each person wants; customers' "tell me when it's ready" (one phone per order)
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_prefs JSONB NOT NULL DEFAULT '{}'::jsonb`,
    sql`CREATE TABLE IF NOT EXISTS order_push (order_id TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (order_id, endpoint))`,

    // v32: emails to newsletter subscribers (built from blocks), the welcome email, photos used in them, and who got what
    sql`CREATE TABLE IF NOT EXISTS email_campaigns (id TEXT PRIMARY KEY, subject TEXT NOT NULL DEFAULT '', blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'draft', sent_at TIMESTAMPTZ, sent_count INT NOT NULL DEFAULT 0, created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    sql`CREATE TABLE IF NOT EXISTS email_sends (campaign_id TEXT NOT NULL, email TEXT NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), error TEXT, PRIMARY KEY (campaign_id, email))`,
    sql`CREATE TABLE IF NOT EXISTS email_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,

    // v33: the line shown next to the subject in the inbox
    sql`ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS preheader TEXT NOT NULL DEFAULT ''`,
    // v33: emails to employees (their address, set by an admin) and payslips sent by email
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT`,
    // v34: two-step login (authenticator app codes; secret stored encrypted, backup codes hashed)
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_step BIGINT`,
    sql`CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      public_key TEXT NOT NULL, counter BIGINT NOT NULL DEFAULT 0, transports JSONB, name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_used TIMESTAMPTZ)`,
    sql`CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id)`,
    sql`CREATE TABLE IF NOT EXISTS passkey_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL,
      user_id TEXT, expires_at TIMESTAMPTZ NOT NULL)`,
    sql`ALTER TABLE settings ADD COLUMN IF NOT EXISTS seasons JSONB`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery JSONB`,
    sql`ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'customers'`,
    sql`CREATE TABLE IF NOT EXISTS payslip_sends (period TEXT NOT NULL, user_id TEXT NOT NULL, email TEXT NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), error TEXT, sent_by TEXT, PRIMARY KEY (period, user_id))`,

    // v37: two-step login and fingerprint sign-in removed (staff found them hard to use): forget saved codes and devices
    sql`UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_step = NULL, recovery = NULL WHERE totp_secret IS NOT NULL OR totp_pending IS NOT NULL OR recovery IS NOT NULL`,
    sql`DELETE FROM passkeys`,
    sql`DELETE FROM passkey_challenges`,
    // v38: lock an order's payment so nobody collects or confirms it by accident
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_locked BOOLEAN NOT NULL DEFAULT false`,
    // v39: salary deduction (SD): a staff purchase charged to an employee's payroll
    sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS sd_user_id TEXT`,
    sql`CREATE INDEX IF NOT EXISTS orders_sd_user ON orders (sd_user_id) WHERE sd_user_id IS NOT NULL`,
    // v40: "view only" areas for an Admin (super admin decides per area)
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ro_perms JSONB NOT NULL DEFAULT '[]'::jsonb`,
    sql`INSERT INTO meta (key, value) VALUES ('data_version', '1') ON CONFLICT (key) DO NOTHING`,
    sql`INSERT INTO meta (key, value) VALUES ('schema', ${SCHEMA_VERSION}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  ]);
  await applyCatalog();
}

/**
 * Applies the price list in lib/menu.js ONCE per CATALOG_VERSION: updates names, categories,
 * selling prices and costs; adds new items; hides retired ones. Later edits made in
 * /staff → Products are kept (this doesn't run again until the version changes).
 */
async function applyCatalog() {
  const [cur] = await sql`SELECT value FROM meta WHERE key = 'catalog'`;
  if (cur?.value === CATALOG_VERSION) return;
  const products = JSON.stringify(DEFAULT_PRODUCTS);
  const addons = JSON.stringify(DEFAULT_ADDONS);
  await batch([
    sql`INSERT INTO products (id, cat, name, price, cost, hot, sort)
        SELECT id, cat, name, price, cost, hot, sort FROM jsonb_to_recordset(${products}::jsonb)
          AS x(id text, cat text, name text, price int, cost int, hot bool, sort int)
        ON CONFLICT (id) DO UPDATE SET cat = EXCLUDED.cat, name = EXCLUDED.name, hot = EXCLUDED.hot, sort = EXCLUDED.sort,
          price = COALESCE(EXCLUDED.price, products.price), cost = COALESCE(EXCLUDED.cost, products.cost),
          deleted = FALSE, updated_at = now()`,
    sql`UPDATE products SET deleted = TRUE, updated_at = now() WHERE id = ANY(${RETIRED_PRODUCTS}::text[])`,
    sql`UPDATE addons a SET cost = x.cost FROM jsonb_to_recordset(${addons}::jsonb) AS x(id text, cost int)
        WHERE a.id = x.id AND x.cost IS NOT NULL AND a.cost IS NULL`,
    sql`INSERT INTO meta (key, value) VALUES ('catalog', ${CATALOG_VERSION}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    bumpVersion(),
  ]);
}

// ---------------------------------------------------------------------------
// "Data version": bumped whenever the menu, prices, stock or settings change,
// so open pages know to refresh without a reload.
// ---------------------------------------------------------------------------
export const bumpVersion = () => sql`UPDATE meta SET value = (value::bigint + 1)::text WHERE key = 'data_version'`;
export const versionQuery = () => sql`SELECT value FROM meta WHERE key = 'data_version'`;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
// The QR images (up to ~0.5 MB each) are NOT read here: settings are read on almost every request, and pulling the
// images every time used up the database's monthly data transfer. Only a short fingerprint is read; the images are
// served from /api/menu?qr=gcash|maya&v=<fingerprint>, which browsers and Vercel keep, so they leave the database
// only when they change.
export const settingsQuery = () => sql`SELECT s.accepting, s.pay_online, s.pay_counter, s.qr_enabled, s.qr_name, s.qr_number,
    COALESCE(s.qr_maya, '{}'::jsonb) - 'image' AS qr_maya,
    CASE WHEN s.qr_image <> '' THEN left(md5(s.qr_image), 12) ELSE '' END AS qr_image_v,
    CASE WHEN COALESCE(s.qr_maya->>'image', '') <> '' THEN left(md5(s.qr_maya->>'image'), 12) ELSE '' END AS qr_maya_v,
    s.delivery, s.hours, s.promos, s.summary, s.loyalty, s.upsell, s.newsletter, s.attendance, s.categories, s.locations, s.hide_sold_out, s.seasons
  FROM settings s WHERE s.id = 1`;
/** Where a QR image is served (the fingerprint changes when a new image is uploaded). */
export const qrUrl = (wallet, ver) => (ver ? `/api/menu?qr=${wallet}&v=${ver}` : '');
/** Where the café sells: shift reports and supplies are kept per location. */
// restricted: only admins, and the people an admin grants it to (Users tab), can use or see it.
export const DEFAULT_LOCATIONS = [{ key: 'store', name: 'Physical store' }, { key: 'newroad', name: 'New Road', restricted: true }, { key: 'popup', name: 'Pop-up store' }];
export function shapeSettings(row) {
  return {
    accepting: row?.accepting ?? true,
    payOnline: row?.pay_online ?? true,
    payCounter: row?.pay_counter ?? true,
    qr: { enabled: row?.qr_enabled ?? false, name: row?.qr_name || '', number: row?.qr_number || '', image: row?.qr_image || qrUrl('gcash', row?.qr_image_v),
      maya: { name: '', number: '', image: '', ...(row?.qr_maya || {}), ...(row?.qr_maya_v ? { image: qrUrl('maya', row.qr_maya_v) } : {}) } },
    delivery: { ...DELIVERY_DEFAULTS, ...(row?.delivery || {}) },
    hours: row?.hours || HOURS_DEFAULTS,
    promos: row?.promos || [],
    summary: { enabled: false, emails: [], ...(row?.summary || {}) },
    loyalty: { ...LOYALTY_DEFAULTS, ...(row?.loyalty || {}) },
    upsell: { ...UPSELL_DEFAULTS, ...(row?.upsell || {}) },
    newsletter: { ...NEWS_DEFAULTS, ...(row?.newsletter || {}) },
    attendance: { ...ATT_DEFAULTS, ...(row?.attendance || {}) },
    categories: useCategories(Array.isArray(row?.categories) && row.categories.length ? row.categories : DEFAULT_CATEGORY_LIST),
    // locations = the ones in use (pickers, permissions); allLocations also keeps removed ones so old reports still show their name
    seasons: shapeSeasons(row?.seasons),
    hideSoldOut: !!row?.hide_sold_out, // website: leave out sold-out items instead of showing them greyed out
    allLocations: Array.isArray(row?.locations) && row.locations.length ? row.locations : DEFAULT_LOCATIONS,
    get locations() { return this.allLocations.filter((l) => !l.removed); },
  };
}
export async function getSettings() {
  await ensureSchema();
  const [row] = await settingsQuery();
  return shapeSettings(row);
}

/** The QR is usable only when switched on and an image has been uploaded. */
export const qrReady = (s) => !!(s.qr?.enabled && (s.qr?.image || s.qr?.maya?.image));
/** What a paying customer needs to see: your QR, account name and number. */
export const qrPublic = (s) => (qrReady(s) ? { name: s.qr.name, number: s.qr.number, image: s.qr.image,
  maya: s.qr.maya?.image ? { name: s.qr.maya.name, number: s.qr.maya.number, image: s.qr.maya.image } : null } : null);
/** Delivery is offered only when switched on and the store's location is set. */
export const deliveryReady = (s) => !!(s.delivery?.enabled && Number.isFinite(s.delivery.lat) && Number.isFinite(s.delivery.lng));

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
/** Money received for an order, as a list of {method, cents}. Older orders get one entry. */
export function paymentsOf(o) {
  if (Array.isArray(o.payments) && o.payments.length) return o.payments;
  if (o.payment_status !== 'paid') return [];
  return [{ method: o.payment_method === 'counter' ? 'cash' : o.payment_method, cents: o.total_cents }];
}

/** Shape an order row for the staff screens. */
export const staffOrder = (o) => ({
  qrWallet: o.qr_wallet || null, location: o.location || null,
  id: o.id, code: o.code, name: o.name, note: o.note, items: o.items, status: o.status,
  totalCents: o.total_cents, subtotalCents: o.subtotal_cents ?? o.total_cents,
  pickupLabel: o.pickup_label, pickupAt: o.pickup_at, createdAt: o.created_at, updatedAt: o.updated_at,
  paymentMethod: o.payment_method, paymentStatus: o.payment_status, payments: paymentsOf(o), payLocked: !!o.pay_locked, sdUserId: o.sd_user_id || null,
  paidVia: o.paid_via, paidAt: o.paid_at, paymentId: o.payment_id, refundId: o.refund_id,
  source: o.source || 'online', orderType: o.order_type || 'pickup',
  discountType: o.discount_type, discountCents: o.discount_cents || 0,
  deliveryFeeCents: o.delivery_fee_cents || 0, delivery: o.delivery || null,
  tenderedCents: o.tendered_cents, changeCents: o.change_cents, reference: o.reference,
  staffName: o.user_name || null, shiftId: o.shift_id || null,
  unread: o.unread ?? 0, lastMessage: o.last_msg ?? null, scheduledFor: o.scheduled_for || null,
  dealCents: o.deal_cents || 0, deals: o.deals || [],
  loyaltyPhone: o.loyalty_phone || null, loyaltyEarn: o.loyalty_earn || 0, loyaltyUsed: o.loyalty_used || 0, loyaltyCents: o.loyalty_cents || 0, promoCode: o.promo_code || null,
});

// ---------------------------------------------------------------------------
// Activity log: who changed what. audit(user, 'price', 'Okinawa', {from, to}) returns a query,
// so it can go in the same batch() as the change itself.
// ---------------------------------------------------------------------------
export const audit = (u, action, target = '', detail = null) =>
  sql`INSERT INTO audit_log (user_id, user_name, action, target, detail)
      VALUES (${u?.id || null}, ${u?.name || ''}, ${action}, ${String(target).slice(0, 120)}, ${detail == null ? null : JSON.stringify(detail)}::jsonb)`;
