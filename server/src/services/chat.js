import { HttpError } from '../lib/http.js';

export function createChat({ db, bus, rateLimiter, moderate, config }) {
  const { max, windowMs } = config.chatLimit;

  async function post(user, matchId, body = {}) {
    const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) throw new HttpError(400, 'invalid_text', 'text is required');
    if (text.length > 280) throw new HttpError(400, 'invalid_text', 'text must be at most 280 characters');

    // Rate limit before moderation: blocked attempts count too, so nobody
    // can use the chat box to hammer the moderation model.
    const rl = await rateLimiter.hit(`chat:${user.id}`, max, windowMs);
    if (!rl.ok) {
      throw new HttpError(429, 'rate_limited', `Slow down: at most ${max} messages per ${windowMs / 1000} seconds`, {
        retryAfterSec: Math.ceil(rl.retryAfterMs / 1000),
      });
    }

    const verdict = await moderate(text);
    if (!verdict.allow) {
      throw new HttpError(422, 'message_blocked', 'This message breaks the chat rules and was not posted', { category: verdict.category });
    }

    const now = Date.now();
    const res = db.run('INSERT INTO chat_messages (match_id, user_id, text, created_at) VALUES (?, ?, ?, ?)', matchId, user.id, text, now);
    const message = { id: Number(res.lastInsertRowid), matchId, userId: user.id, name: user.name, role: user.role, text, createdAt: now };
    await bus.publish(`match:${matchId}`, { type: 'chat', matchId, message });
    return message;
  }

  function history(matchId, { before = null, limit = 50 } = {}) {
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = before
      ? db.all('SELECT c.*, u.name, u.role FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.match_id = ? AND c.id < ? ORDER BY c.id DESC LIMIT ?', matchId, Number(before), lim)
      : db.all('SELECT c.*, u.name, u.role FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.match_id = ? ORDER BY c.id DESC LIMIT ?', matchId, lim);
    return rows.reverse().map((r) => ({ id: r.id, matchId: r.match_id, userId: r.user_id, name: r.name, role: r.role, text: r.text, createdAt: r.created_at }));
  }

  return { post, history };
}
