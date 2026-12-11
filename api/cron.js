// Daily job (vercel.json → "crons"): emails the owner's summary of the business day that just ended.
// Vercel calls it with "Authorization: Bearer <CRON_SECRET>", so set CRON_SECRET in Vercel → Environment Variables.
import { ensureSchema } from '../lib/db.js';
import { nightly } from '../lib/summary.js';
import { notifyStaff } from '../lib/push.js';
import { TZ } from '../lib/time.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
  try {
    await ensureSchema();
    if (new Date().toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long' }) === 'Monday') { // never blocks the summary
      await notifyStaff('backup', { title: '📦 Weekly backup', body: "Download last week's backup: Settings → Backup → Last week.", url: '/staff#settings' });
    }
    const out = await nightly();
    res.status(200).json(out);
  } catch (e) {
    console.error('nightly summary failed', e);
    res.status(500).json({ error: 'The nightly summary failed. See the Vercel logs.' });
  }
}
