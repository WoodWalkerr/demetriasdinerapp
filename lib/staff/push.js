// GET    /api/staff/push?low=1               everything low right now (the list a notification opens)
// GET    /api/staff/push                     this phone's notification key + how many of my devices get alerts
// POST   /api/staff/push {subscription}      turn on low stock alerts on this device (permission: inventory)
// POST   /api/staff/push {test: true}        send a test notification to my devices
// DELETE /api/staff/push {endpoint}          turn them off on this device
import { body, HttpError } from '../http.js';
import { requireStaff } from '../auth.js';
import { publicKey, saveSubscription, removeSubscription, deviceCount, sendTo, lowList } from '../push.js';

export async function push(req, res) {
  const me = await requireStaff(req, 'inventory');
  if (req.method === 'GET' && req.query.low) return res.status(200).json({ items: await lowList(me) });
  if (req.method === 'GET') return res.status(200).json({ publicKey: await publicKey(), devices: await deviceCount(me) });
  const b = body(req);
  if (req.method === 'DELETE') { await removeSubscription(me, b.endpoint); return res.status(200).json({ ok: true, devices: await deviceCount(me) }); }
  if (b.test) {
    const n = await sendTo([me.id], { title: "🔔 Demetria's staff", body: 'Notifications work on this device. Low stock alerts will show up here.', tag: 'test', url: '/staff#low' });
    if (!n) throw new HttpError(409, 'No device got it. Turn notifications on again on this phone.');
    return res.status(200).json({ ok: true, sent: n });
  }
  if (!(await saveSubscription(me, b.subscription, req.headers.origin))) throw new HttpError(400, "This browser didn't give a usable notification address.");
  res.status(200).json({ ok: true, devices: await deviceCount(me) });
}
