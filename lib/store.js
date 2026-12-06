'use strict';
/**
 * Penyimpanan data: Upstash Redis (REST) di produksi, berkas JSON lokal untuk pengembangan.
 * Antarmuka sama: hgetall, hget, hset, hdel, del, incr, expire.
 */
const fs = require('fs');
const path = require('path');

const REST_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';

function usingRedis() { return !!(REST_URL && REST_TOKEN); }

async function cmd(args) {
  const r = await fetch(REST_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REST_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(args.map(String)),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('Redis: ' + (j.error || r.status));
  return j.result;
}

const redisStore = {
  kind: 'redis',
  async hgetall(key) {
    const flat = (await cmd(['HGETALL', key])) || [];
    const out = {};
    for (let i = 0; i < flat.length; i += 2) out[flat[i]] = flat[i + 1];
    return out;
  },
  async hget(key, f) { return cmd(['HGET', key, f]); },
  async hset(key, f, v) { await cmd(['HSET', key, f, v]); },
  async hdel(key, f) { await cmd(['HDEL', key, f]); },
  async del(key) { await cmd(['DEL', key]); },
  async incr(key) { return Number(await cmd(['INCR', key])); },
  async setmax(key, n) {
    const cur = Number(await cmd(['GET', key])) || 0;
    if (n > cur) await cmd(['SET', key, n]);
  },
  async expire(key, s) { await cmd(['EXPIRE', key, s]); },
};

// ---- Penyimpanan berkas lokal (hanya untuk pengembangan) ----
const DATA_DIR = process.env.PICHA_DATA_DIR || path.join(__dirname, '..', '.data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
let mem = null;
let chain = Promise.resolve();

function load() {
  if (mem) return mem;
  try { mem = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { mem = { h: {}, n: {}, ttl: {} }; }
  return mem;
}
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(mem));
}
function locked(fn) {
  const run = chain.then(() => fn());
  chain = run.catch(() => {});
  return run;
}
const fileStore = {
  kind: 'file',
  hgetall: (key) => locked(() => ({ ...(load().h[key] || {}) })),
  hget: (key, f) => locked(() => (load().h[key] || {})[f] ?? null),
  hset: (key, f, v) => locked(() => { const d = load(); (d.h[key] = d.h[key] || {})[f] = String(v); save(); }),
  hdel: (key, f) => locked(() => { const d = load(); if (d.h[key]) delete d.h[key][f]; save(); }),
  del: (key) => locked(() => { const d = load(); delete d.h[key]; delete d.n[key]; save(); }),
  incr: (key) => locked(() => {
    const d = load();
    const t = d.ttl[key];
    if (t && t < Date.now()) { delete d.n[key]; delete d.ttl[key]; }
    d.n[key] = (d.n[key] || 0) + 1; save(); return d.n[key];
  }),
  setmax: (key, n) => locked(() => { const d = load(); if (n > (d.n[key] || 0)) { d.n[key] = n; save(); } }),
  expire: (key, s) => locked(() => { const d = load(); d.ttl[key] = Date.now() + s * 1000; save(); }),
};

function getStore() {
  if (usingRedis()) return redisStore;
  if (process.env.VERCEL) throw new Error('Database belum dikonfigurasi (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).');
  return fileStore;
}

module.exports = { getStore, usingRedis, DATA_DIR };
