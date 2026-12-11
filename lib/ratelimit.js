import crypto from 'node:crypto';
import { HttpError } from './http.js';
import { sql } from './db.js';

export function clientIp(req) {
  const h = req.headers || {};
  const raw = h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || h['x-vercel-forwarded-for'] || req.socket?.remoteAddress || '';
  return String(raw).trim().slice(0, 64) || 'unknown';
}

const keyOf = (parts) => crypto.createHmac('sha256', process.env.SESSION_SECRET || 'dd-rate').update(parts.join('|')).digest('base64url').slice(0, 32);

export async function limit(req, bucket, max, windowSec, extra = '') {
  let row;
  try {
    [row] = await sql`
      INSERT INTO rate_limits (k, n, reset_at) VALUES (${keyOf([bucket, clientIp(req), extra])}, 1, now() + ${windowSec}::int * interval '1 second')
      ON CONFLICT (k) DO UPDATE SET
        n = CASE WHEN rate_limits.reset_at <= now() THEN 1 ELSE rate_limits.n + 1 END,
        reset_at = CASE WHEN rate_limits.reset_at <= now() THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
      RETURNING n, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - now())) / 60))::int AS wait_min`;
    if (Math.random() < 0.02) sql`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 day'`.catch(() => {});
  } catch (e) {
    console.error('rate limit check failed', e.message);
    return;
  }
  if (row && row.n > max) {
    const m = row.wait_min;
    throw new HttpError(429, `Too many tries from this device. Please wait ${m} minute${m === 1 ? '' : 's'} and try again.`);
  }
}
