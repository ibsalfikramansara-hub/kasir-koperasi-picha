'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./store');

const COOKIE = 'picha_session';
const SESSION_TTL = 12 * 3600; // detik

function secretSource() {
  const s = (process.env.SESSION_SECRET || '').trim();
  if (s.length >= 16) return { kind: 'env', value: s };
  const t = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (t.length >= 16) return { kind: 'derived', value: crypto.createHash('sha256').update('picha-session|' + t).digest('hex') };
  return null;
}
function secret() {
  const src = secretSource();
  if (src) return src.value;
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET belum diset (min. 16 karakter).');
  const f = path.join(DATA_DIR, 'dev-secret');
  try { return fs.readFileSync(f, 'utf8'); } catch (e) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(f, s);
    return s;
  }
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `scrypt$${salt}$${h}`;
}
function verifyPassword(pw, stored) {
  if (typeof stored !== 'string') return false;
  const [alg, salt, h] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !h) return false;
  const calc = crypto.scryptSync(String(pw), salt, 64);
  const want = Buffer.from(h, 'hex');
  return want.length === calc.length && crypto.timingSafeEqual(calc, want);
}

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function sign(payload) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const calc = crypto.createHmac('sha256', secret()).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== calc.length || !crypto.timingSafeEqual(given, calc)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!p.exp || p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch (e) { return null; }
}
function issueToken(user) {
  return sign({ uid: user.id, sv: user.sv, exp: Math.floor(Date.now() / 1000) + SESSION_TTL });
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function isSecure(req) {
  return (req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https' || !!req.socket?.encrypted;
}
function setCookie(res, req, token, maxAge) {
  const parts = [`${COOKIE}=${token}`, 'HttpOnly', 'Path=/', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

module.exports = { secretSource, COOKIE, SESSION_TTL, hashPassword, verifyPassword, issueToken, verifyToken, parseCookies, setCookie };
