// One serverless function for every staff screen (Vercel's free plan allows 12 functions;
// one shared function also stays "warm", so the admin is faster).
// vercel.json rewrites /api/staff/<action> → /api/staff?action=<action>.
import { route, HttpError } from '../lib/http.js';
import { ensureSchema } from '../lib/db.js';
import { login, logout, me, users } from '../lib/staff/account.js';
import { orders, payment, messages } from '../lib/staff/board.js';
import { pos } from '../lib/staff/pos.js';
import { products, stock, addons } from '../lib/staff/catalog.js';
import { shift, cash } from '../lib/staff/shift.js';
import { history, report, exportCsv } from '../lib/staff/reports.js';
import { settings } from '../lib/staff/settings.js';
import { dashboard, liquidation, expenses } from '../lib/staff/finance.js';
import { activity, summary } from '../lib/staff/activity.js';
import { codes } from '../lib/staff/codes.js';
import { deals } from '../lib/staff/deals.js';
import { loyalty } from '../lib/staff/loyalty.js';
import { subscribers } from '../lib/staff/subscribers.js';
import { categories } from '../lib/staff/categories.js';
import { attendance, dtr } from '../lib/staff/dtr.js';
import { schedules } from '../lib/staff/schedules.js';
import { payroll } from '../lib/staff/payroll.js';
import { reports } from '../lib/staff/rangereports.js';
import { salesreport, supplies } from '../lib/staff/salesreports.js';
import { letters } from '../lib/staff/letters.js';
import { emails } from '../lib/staff/emails.js';
import { alerts } from '../lib/staff/alerts.js';
import { push } from '../lib/staff/push.js';
import { closing } from '../lib/staff/closing.js';
import { backup } from '../lib/staff/backup.js';
import { twofa } from '../lib/staff/twofa.js';
import { passkey } from '../lib/staff/passkeys.js';
import { checkLowStock } from '../lib/push.js';

const ROUTES = {
  login:    [['GET', 'POST'], login],
  logout:   [['POST'], logout],
  me:       [['PUT'], me],
  passkey:  [['GET', 'POST'], passkey],                // sign in with fingerprint / Face ID
  twofa:    [['GET', 'POST'], twofa],                  // two-step login for your own account
  users:    [['GET', 'POST', 'PUT', 'DELETE'], users],
  orders:   [['GET', 'PATCH'], orders],
  payment:  [['POST'], payment],
  messages: [['GET', 'POST'], messages],
  pos:      [['POST'], pos],
  products: [['GET', 'POST', 'PUT', 'DELETE'], products],
  stock:    [['POST'], stock],
  addons:   [['POST', 'PUT', 'DELETE'], addons],
  shift:    [['GET', 'POST'], shift],
  cash:     [['POST'], cash],
  history:  [['GET'], history],
  report:   [['GET'], report],
  export:   [['GET'], exportCsv],
  settings: [['GET', 'PUT'], settings],
  dashboard:   [['GET'], dashboard],
  liquidation: [['GET'], liquidation],
  expenses:    [['POST', 'DELETE'], expenses],
  activity:    [['GET'], activity],
  summary:     [['GET', 'POST'], summary],
  codes:       [['GET', 'POST', 'PUT', 'DELETE'], codes],
  deals:       [['GET', 'POST', 'PUT', 'DELETE'], deals],
  loyalty:     [['GET', 'POST'], loyalty],
  subscribers: [['GET', 'DELETE'], subscribers],
  categories:  [['GET', 'POST', 'PUT', 'DELETE'], categories],
  attendance:  [['GET', 'POST'], attendance],          // employee: my time in / out and my DTR
  dtr:         [['GET', 'PUT', 'DELETE'], dtr],        // admin: everyone's attendance (permission: attendance)
  schedules:   [['GET', 'POST', 'PUT', 'DELETE'], schedules], // work schedules + assignments (permission: attendance)
  payroll:     [['GET', 'POST', 'PUT'], payroll],      // payroll (permission: payroll, confidential)
  salesreport: [['GET', 'POST', 'PUT'], salesreport],       // shift sales reports (pop-up, New Road, store)
  supplies:    [['GET', 'POST', 'PUT'], supplies],          // cups, lids, milk… per location (permission: inventory to change)
  push:        [['GET', 'POST', 'PUT', 'DELETE'], push],   // phone notifications (orders, low stock, reports, letters)
  closing:     [['GET'], closing],                     // end-of-day checklist (permission: sales)
  backup:      [['GET'], backup],                      // full Excel backup for any dates (admins only)
  alerts:      [['GET', 'POST'], alerts],                   // admin alerts to staff screens (spoken / flashed)
  emails:      [['GET', 'POST', 'DELETE'], emails],        // emails to newsletter subscribers + the welcome email
  letters:     [['GET', 'POST', 'PUT', 'DELETE'], letters], // private letters to the owner (employees write; only admins read, with names)
  reports:     [['GET'], reports],                     // sales breakdown, daily cash, shifts, inventory for any dates (Excel / PDF)
};
const wrapped = Object.fromEntries(Object.entries(ROUTES).map(([k, [methods, fn]]) => [k, route(methods, async (req, res) => { await ensureSchema(); return fn(req, res); })]));

const STOCK_ACTIONS = new Set(['pos', 'orders', 'payment', 'products', 'stock', 'supplies', 'salesreport']);
const crossSite = (req) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  const o = req.headers.origin || '';
  if (!o) return req.headers['sec-fetch-site'] === 'cross-site';
  try { return new URL(o).host !== req.headers.host; } catch { return true; }
};
export default async function handler(req, res) {
  if (crossSite(req)) { res.setHeader('Cache-Control', 'no-store'); return res.status(403).json({ error: 'Blocked: this request did not come from the staff app.' }); }
  const action = String(req.query.action || '');
  const h = wrapped[action];
  if (STOCK_ACTIONS.has(action) && req.method !== 'GET') {
    // anything that can change stock: check for low items before the answer goes out (the server may stop right after)
    const send = res.json.bind(res);
    res.json = (o) => { (async () => { if (res.statusCode < 300) await checkLowStock(); send(o); })(); return res; };
  }
  if (!h) return route(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], () => { throw new HttpError(404, 'Unknown staff action.'); })(req, res);
  return h(req, res);
}
