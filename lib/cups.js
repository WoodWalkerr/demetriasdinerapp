// Cups per drink, and where they come from.
//
//   • Every drink line on an order gets a cup: dine-in drinks served in a glass → Glassware; everything else the paper cup
//     of its size (16 / 18 / 22 oz). The cashier can change it on the POS or on the order afterwards.
//   • Paper cups are taken from that location's stock when the order is made, and put back if it's cancelled.
//   • Glassware is reusable: it's counted as "served" (for reports) but not taken from stock.
//   • Staff see the cups; customers never do.
// Locations can be "restricted" (New Road): only admins, and people an admin grants it to, can use or see it.
import { sql, batch, bumpVersion } from './db.js';
import { HttpError } from './http.js';

export const CUPS = { glass: 'Glassware', 'cup-16': '16 oz cup', 'cup-18': '18 oz cup', 'cup-22': '22 oz cup' };
export const REUSABLE = new Set(['glass']);
/** The cup a drink line gets unless the cashier picks another. */
export const autoCup = (i) => (!i?.oz ? null : i.serve === 'glass' ? 'glass' : i.oz <= 16 ? 'cup-16' : i.oz <= 18 ? 'cup-18' : 'cup-22');
/** Check a cup choice from the POS ('none' = no cup, e.g. customer's own tumbler). */
export function checkCup(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  if (v === 'none') return 'none';
  if (!CUPS[v]) throw new HttpError(400, 'Choose a cup: Glassware, 16, 18 or 22 oz.');
  return v;
}
const counts = (items) => { const m = {}; for (const i of items || []) if (i.cup && CUPS[i.cup]) m[i.cup] = (m[i.cup] || 0) + i.qty; return m; };

/** Log one cup movement (paper cups change the stock; glassware is only counted). */
const move = ({ cup, location, delta, kind, reason, orderId = null, userId = null }) => (REUSABLE.has(cup)
  ? sql`INSERT INTO supply_log (supply_id, location, delta, qty_after, kind, reason, order_id, user_id)
        VALUES (${cup}, ${location}, ${delta}, (SELECT qty FROM supply_stock WHERE supply_id = ${cup} AND location = ${location}), ${kind}, ${reason}, ${orderId}, ${userId})`
  : sql`WITH up AS (INSERT INTO supply_stock (supply_id, location, qty) VALUES (${cup}, ${location}, ${delta})
          ON CONFLICT (supply_id, location) DO UPDATE SET qty = supply_stock.qty + ${delta}, updated_at = now() RETURNING qty)
        INSERT INTO supply_log (supply_id, location, delta, qty_after, kind, reason, order_id, user_id)
        SELECT ${cup}, ${location}, ${delta}, up.qty, ${kind}, ${reason}, ${orderId}, ${userId} FROM up`);

/** Take the cups for a new order (POS sale or online order). */
export async function takeCups(order, reason, userId = null) {
  const c = counts(order.items);
  const qs = Object.entries(c).map(([cup, q]) => move({ cup, location: order.location || 'store', delta: -q, kind: REUSABLE.has(cup) ? 'served' : 'used', reason, orderId: order.id, userId }));
  if (qs.length) { await batch(qs); await bumpVersion().catch(() => {}); }
}
/** Put an order's cups back (cancelled, voided, payment failed…). Safe to call twice. */
export async function returnCups(orderId, reason, userId = null) {
  const rows = await sql`SELECT supply_id, location, SUM(delta)::float8 AS d FROM supply_log WHERE order_id = ${orderId} GROUP BY 1, 2`;
  const qs = rows.filter((r) => r.d).map((r) => move({ cup: r.supply_id, location: r.location, delta: -r.d, kind: 'returned', reason, userId }));
  if (!rows.length) return;
  await batch([...qs, sql`UPDATE supply_log SET order_id = NULL WHERE order_id = ${orderId}`]);
}
/** The cashier changed one line's cup: put the old ones back, take the new ones. */
export async function swapCup(order, index, cup, userId) {
  const items = order.items.map((i) => ({ ...i }));
  const it = items[index]; if (!it) throw new HttpError(404, 'That line is not on the order.');
  if (!it.oz && cup !== 'none') throw new HttpError(400, 'Only drinks get a cup.');
  const next = checkCup(cup, it.cup);
  if (next === it.cup) return items;
  const loc = order.location || 'store', reason = `Cup changed #${order.code}`, qs = [];
  if (it.cup && CUPS[it.cup]) qs.push(move({ cup: it.cup, location: loc, delta: it.qty, kind: 'returned', reason, orderId: order.id, userId }));
  if (CUPS[next]) qs.push(move({ cup: next, location: loc, delta: -it.qty, kind: REUSABLE.has(next) ? 'served' : 'used', reason, orderId: order.id, userId }));
  it.cup = next;
  qs.push(sql`UPDATE orders SET items = ${JSON.stringify(items)}::jsonb, updated_at = now() WHERE id = ${order.id}`);
  await batch(qs);
  return items;
}

// ------------------------------------------------------------------ restricted locations (New Road)
/** Can this person use / see this location? Admins always; otherwise not restricted, or granted by an admin. */
export const canUseLocation = (u, loc) => !!loc && (!loc.restricted || u?.role === 'admin' || (Array.isArray(u?.locs) && u.locs.includes(loc.key)));
export const locationsFor = (u, all) => all.filter((l) => canUseLocation(u, l));
/** Hide the cup details from customers. */
export const forCustomer = (items) => (items || []).map(({ cup, serve, unitCostCents, uses, ...i }) => i);
