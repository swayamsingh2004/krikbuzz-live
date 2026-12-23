import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { HttpError } from './lib/http.js';

const scryptAsync = promisify(scrypt);
const KEYLEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEYLEN, SCRYPT_OPTS);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT_OPTS);
  return timingSafeEqual(key, expected);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

export function createAuth({ db, config }) {
  // Secret: env wins; otherwise one random secret persisted in the DB so
  // every instance that shares the DB verifies the same tokens.
  let secret = config.jwtSecret;
  if (!secret) {
    secret = db.getSetting('jwt_secret');
    if (!secret) {
      secret = randomBytes(48).toString('base64url');
      db.setSetting('jwt_secret', secret);
    }
  }

  // A dummy hash so a login for an unknown email costs the same time.
  let dummyHash = null;
  const ensureDummy = async () => (dummyHash ||= await hashPassword(randomBytes(12).toString('hex')));

  const sign = (user) =>
    jwt.sign({ sub: String(user.id) }, secret, { algorithm: 'HS256', expiresIn: config.jwtTtl, issuer: 'krikbuzz' });

  async function signup({ email, password, name }) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    name = typeof name === 'string' ? name.trim() : '';
    if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'invalid_email', 'A valid email is required');
    if (typeof password !== 'string' || password.length < 6 || password.length > 200)
      throw new HttpError(400, 'invalid_password', 'Password must be 6 to 200 characters');
    if (!name || name.length > 40) throw new HttpError(400, 'invalid_name', 'Name must be 1 to 40 characters');
    if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw new HttpError(409, 'email_taken', 'That email is already registered');
    const hash = await hashPassword(password);
    // Role is never taken from the request: every signup is a fan.
    const res = db.run('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)', email, name, hash, 'fan', Date.now());
    const user = db.get('SELECT * FROM users WHERE id = ?', res.lastInsertRowid);
    return { token: sign(user), user: publicUser(user) };
  }

  async function login({ email, password }) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!email || typeof password !== 'string') throw new HttpError(400, 'invalid_credentials', 'Email and password are required');
    const user = db.get('SELECT * FROM users WHERE email = ?', email);
    const ok = user ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, await ensureDummy()), false);
    if (!ok) throw new HttpError(401, 'invalid_credentials', 'Wrong email or password');
    return { token: sign(user), user: publicUser(user) };
  }

  function userFromToken(token) {
    try {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: 'krikbuzz' });
      const user = db.get('SELECT id, email, name, role FROM users WHERE id = ?', Number(payload.sub));
      return user || null;
    } catch {
      return null;
    }
  }

  function readBearer(req) {
    const h = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(h);
    return m ? m[1].trim() : null;
  }

  /** Attaches req.user when a valid token is present; never rejects. */
  const optional = (req, _res, next) => {
    const token = readBearer(req);
    req.user = token ? userFromToken(token) : null;
    next();
  };

  const required = (req, _res, next) => {
    const token = readBearer(req);
    if (!token) return next(new HttpError(401, 'unauthorized', 'Sign in required (Bearer token)'));
    const user = userFromToken(token);
    if (!user) return next(new HttpError(401, 'invalid_token', 'Token is invalid or expired'));
    req.user = user;
    next();
  };

  // The role comes from the database row, not from the token, so demoting a
  // user takes effect on their very next request.
  const role = (r) => [
    required,
    (req, _res, next) => (req.user.role === r ? next() : next(new HttpError(403, 'forbidden', `Requires role ${r}`))),
  ];

  async function seedAdmin() {
    if (!config.adminEmail || !config.adminPassword) return;
    const email = config.adminEmail.toLowerCase();
    const existing = db.get('SELECT * FROM users WHERE email = ?', email);
    if (existing) {
      if (existing.role !== 'admin') db.run("UPDATE users SET role = 'admin' WHERE id = ?", existing.id);
      return;
    }
    const hash = await hashPassword(config.adminPassword);
    db.run("INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, 'Match Admin', ?, 'admin', ?)", email, hash, Date.now());
  }

  return { signup, login, optional, required, role, seedAdmin, userFromToken };
}
