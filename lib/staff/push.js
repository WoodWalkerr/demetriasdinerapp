// GET    /api/staff/push                     notification key, my devices, and which alerts I can get (and want)
// GET    /api/staff/push?low=1               everything low right now (the list a low stock notification opens)
// POST   /api/staff/push {subscription}      turn phone notifications on for this device
// POST   /api/staff/push {test: true}        send a test notification to my devices
// PUT    /api/staff/push {prefs: {orders: false, …}}   which alerts I want
// DELETE /api/staff/push {endpoint}          turn them off on this device
import { body, HttpError } from '../http.js';
import { requireStaff } from '../auth.js';
import { publicKey, saveSubscription, removeSubscription, deviceCount, sendTo, lowList, alertTypesFor, setPrefs } from '../push.js';

export async function push(req, res) {
  const me = await requireStaff(req);
  if (req.method === 'GET' && req.query.low) {
    if (!me.can('inventory')) throw new HttpError(403, 'You need the stock permission to see this.');
    return res.status(200).json({ items: await lowList(me) });
  }
  const types = alertTypesFor(me);
  if (req.method === 'GET') return res.status(200).json({ publicKey: await publicKey(), devices: await deviceCount(me), types });
  if (!types.length) throw new HttpError(403, 'There are no phone alerts for your role.');
  const b = body(req);
  if (req.method === 'PUT') { const prefs = await setPrefs(me, b.prefs); return res.status(200).json({ ok: true, types: alertTypesFor({ ...me, push_prefs: prefs }) }); }
  if (req.method === 'DELETE') { await removeSubscription(me, b.endpoint); return res.status(200).json({ ok: true, devices: await deviceCount(me) }); }
  if (b.test) {
    const n = await sendTo([me.id], { title: "🔔 Demetria's staff", body: 'Notifications work on this device.', tag: 'test', url: '/staff' });
    if (!n) throw new HttpError(409, 'No device got it. Turn notifications on again on this phone.');
    return res.status(200).json({ ok: true, sent: n });
  }
  if (!(await saveSubscription(me, b.subscription, req.headers.origin))) throw new HttpError(400, "This browser didn't give a usable notification address.");
  res.status(200).json({ ok: true, devices: await deviceCount(me) });
}
