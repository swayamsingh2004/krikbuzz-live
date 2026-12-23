// Bonus: Web Push notifications for wickets.
// VAPID keys come from env, or are generated once and kept in the DB so
// every instance signs with the same keys. Sending is fire-and-forget off the
// live path; dead subscriptions (404/410) are removed.

import webpush from 'web-push';
import { HttpError } from '../lib/http.js';

const clean = (n) => String(n || '').replace(/\s*\(wk\)$/, '');

export function createPush({ db, config, log }) {
  let pub = config.vapidPublicKey;
  let priv = config.vapidPrivateKey;
  if (!pub || !priv) {
    const stored = db.getSetting('vapid');
    if (stored) ({ publicKey: pub, privateKey: priv } = JSON.parse(stored));
    else {
      const keys = webpush.generateVAPIDKeys();
      db.setSetting('vapid', JSON.stringify(keys));
      ({ publicKey: pub, privateKey: priv } = keys);
    }
  }
  webpush.setVapidDetails(config.vapidSubject, pub, priv);
  const stats = { sent: 0, failed: 0, removed: 0 };

  function subscribe(user, body = {}) {
    const sub = body.subscription || body;
    const matchId = typeof body.matchId === 'string' ? body.matchId : 'demo';
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
      throw new HttpError(400, 'invalid_subscription', 'A PushSubscription with endpoint and keys is required');
    }
    db.run(
      'INSERT INTO push_subscriptions (endpoint, keys, match_id, user_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys, match_id = excluded.match_id, user_id = excluded.user_id',
      sub.endpoint, JSON.stringify({ p256dh: sub.keys.p256dh, auth: sub.keys.auth }), matchId, user?.id ?? null, Date.now(),
    );
    return { ok: true };
  }

  function unsubscribe(body = {}) {
    if (typeof body.endpoint === 'string') db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', body.endpoint);
    return { ok: true };
  }

  async function notifyWicket(ball) {
    const subs = db.all('SELECT * FROM push_subscriptions WHERE match_id = ?', ball.matchId);
    if (!subs.length) return;
    const s = ball.score;
    const payload = JSON.stringify({
      title: `WICKET! ${ball.battingTeam} ${s.runs}/${s.wickets} (${s.overs})`,
      body: `${clean(ball.wicket.playerOut)} is out (${ball.wicket.kind}), bowler ${clean(ball.bowler)}.`,
      tag: `wicket-${ball.matchId}`,
      url: `/?match=${ball.matchId}`,
      seq: ball.seq,
    });
    // Bounded concurrency so a big subscriber list cannot flood the event loop.
    const queue = [...subs];
    const worker = async () => {
      for (let sub = queue.shift(); sub; sub = queue.shift()) {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: JSON.parse(sub.keys) }, payload, { TTL: 120, urgency: 'high' });
          stats.sent += 1;
        } catch (err) {
          stats.failed += 1;
          if (err.statusCode === 404 || err.statusCode === 410) {
            db.run('DELETE FROM push_subscriptions WHERE id = ?', sub.id);
            stats.removed += 1;
          } else log.warn({ err: String(err.message || err) }, 'push failed');
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(10, queue.length) }, worker));
  }

  return { publicKey: pub, subscribe, unsubscribe, notifyWicket, stats: () => ({ ...stats }) };
}
