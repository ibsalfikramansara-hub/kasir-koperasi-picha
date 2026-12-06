'use strict';
const crypto = require('crypto');
const { getStore, usingRedis } = require('./store');
const { ROLES, TABLES, ACL } = require('./schema');
const A = require('./auth');

const T = (name) => 'picha:t:' + name;
const SEQ = (name) => 'picha:seq:' + name;
const MAX_BODY = 4 * 1024 * 1024;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') { try { return JSON.parse(req.body || '{}'); } catch (e) { throw new HttpError(400, 'JSON tidak valid.'); } }
    if (Buffer.isBuffer(req.body)) { try { return JSON.parse(req.body.toString('utf8') || '{}'); } catch (e) { throw new HttpError(400, 'JSON tidak valid.'); } }
    return req.body;
  }
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Data terlalu besar.');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { throw new HttpError(400, 'JSON tidak valid.'); }
}

// Pertahanan berlapis terhadap XSS tersimpan: buang < dan >, ganti tanda kutip ganda pada teks biasa.
const JSON_FIELDS = new Set(['detail_before', 'detail_after']);
function clean(v, key) {
  if (typeof v === 'string') {
    let s = v.replace(/[<>]/g, '');
    if (!JSON_FIELDS.has(key) && key !== 'password') s = s.replace(/"/g, "'").replace(/`/g, "'");
    return s;
  }
  if (Array.isArray(v)) return v.map((x) => clean(x, key));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = clean(v[k], k); return o; }
  return v;
}

function publicUser(u) {
  if (!u) return null;
  const { password, sv, ...rest } = u;
  return rest;
}

async function allUsers(store) {
  const h = await store.hgetall(T('users'));
  return Object.values(h).map((x) => { try { return JSON.parse(x); } catch (e) { return null; } }).filter(Boolean);
}
async function saveRow(store, table, row) {
  const f = TABLES[table].autoInc ? String(row.id) : String(row.key);
  await store.hset(T(table), f, JSON.stringify(row));
}
async function nextId(store, table) { return store.incr(SEQ(table)); }

// ---------- Bootstrap akun admin pertama ----------
async function ensureBootstrap(store) {
  if (await store.hget('picha:meta', 'booted')) return;
  const users = await allUsers(store);
  if (users.length) { await store.hset('picha:meta', 'booted', '1'); return; }
  let pw = process.env.ADMIN_INITIAL_PASSWORD;
  let generated = false;
  if (!pw) {
    if (process.env.VERCEL || process.env.NODE_ENV === 'production') return; // menunggu env diisi
    pw = crypto.randomBytes(9).toString('base64url'); generated = true;
  }
  if (pw.length < 8) return;
  if ((await store.incr('picha:boot-lock')) !== 1) return;
  const email = (process.env.ADMIN_EMAIL || 'admin@picha.id').toLowerCase();
  const id = await nextId(store, 'users');
  const now = new Date().toISOString();
  await saveRow(store, 'users', {
    id, username: email.split('@')[0], email, name: 'Administrator', role: 'admin', avatar: 'AD',
    password: A.hashPassword(pw), sv: crypto.randomBytes(8).toString('hex'),
    consignor_id: null, is_active: 1, created_by: 'bootstrap', created_at: now, updated_at: now,
  });
  await store.hset('picha:meta', 'booted', '1');
  if (generated) console.log(`\n[Picha] Akun admin lokal dibuat -> email: ${email} | sandi (hanya tampil sekali): ${pw}\n`);
}

async function currentUser(req, store) {
  const p = A.verifyToken(A.parseCookies(req)[A.COOKIE]);
  if (!p) return null;
  const raw = await store.hget(T('users'), String(p.uid));
  if (!raw) return null;
  const u = JSON.parse(raw);
  if (u.is_active !== 1 || u.sv !== p.sv) return null;
  return u;
}

function requireJsonPost(req) {
  if (req.method !== 'POST') throw new HttpError(405, 'Metode tidak diizinkan.');
  if (req.headers['x-picha'] !== '1') throw new HttpError(403, 'Permintaan ditolak.');
}

// ---------- /api/health ----------
async function health(req, res) {
  let db = 'ok';
  let boot = 'ok';
  try {
    const s = getStore();
    await s.hget('picha:meta', 'booted');
    if (!(await s.hget('picha:meta', 'booted'))) boot = 'pending';
  } catch (e) { db = 'error'; }
  const ss = A.secretSource();
  send(res, 200, { status: db === 'ok' && ss ? 'ok' : 'degraded', session: ss ? (ss.kind === 'env' ? 'ok' : 'turunan-dari-token-db (SESSION_SECRET tidak valid)') : 'belum-diset', app: 'Kasir Koperasi Picha', version: '3.0.0', storage: usingRedis() ? 'redis' : 'file', db, admin: boot, time: new Date().toISOString() });
}

// ---------- /api/auth ----------
async function auth(req, res) {
  try {
    const store = getStore();
    if (req.method === 'GET') {
      const u = await currentUser(req, store);
      if (!u) return send(res, 401, { error: 'Belum login.' });
      return send(res, 200, { user: publicUser(u) });
    }
    requireJsonPost(req);
    const body = await readBody(req);
    await ensureBootstrap(store);

    if (body.action === 'login') {
      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'x').split(',')[0].trim();
      const ident = String(body.identifier || '').trim().toLowerCase().slice(0, 100);
      const pw = String(body.password || '');
      const k1 = 'picha:rl:ip:' + ip, k2 = 'picha:rl:u:' + ident;
      const n1 = await store.incr(k1); if (n1 === 1) await store.expire(k1, 900);
      const n2 = await store.incr(k2); if (n2 === 1) await store.expire(k2, 900);
      if (n1 > 30 || n2 > 8) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi dalam 15 menit.');
      const users = await allUsers(store);
      const u = ident ? users.find((x) => String(x.email || '').toLowerCase() === ident || String(x.username || '').toLowerCase() === ident) : null;
      const ok = A.verifyPassword(pw, u ? u.password : 'scrypt$00$00'); // waktu relatif konstan
      if (!u || !ok || u.is_active !== 1) throw new HttpError(401, 'Email/username atau kata sandi salah, atau akun tidak aktif.');
      await store.del(k2);
      A.setCookie(res, req, A.issueToken(u), A.SESSION_TTL);
      return send(res, 200, { success: true, user: publicUser(u) });
    }
    if (body.action === 'logout') {
      A.setCookie(res, req, '', 0);
      return send(res, 200, { success: true });
    }
    if (body.action === 'profile') {
      const u = await currentUser(req, store);
      if (!u) throw new HttpError(401, 'Belum login.');
      const name = clean(String(body.name || u.name)).trim().slice(0, 60) || u.name;
      const avatar = clean(String(body.avatar || u.avatar || 'U')).trim().toUpperCase().slice(0, 2) || 'U';
      const next = { ...u, name, avatar, updated_at: new Date().toISOString() };
      if (body.newPassword) {
        if (!A.verifyPassword(String(body.currentPassword || ''), u.password)) throw new HttpError(403, 'Kata sandi saat ini salah.');
        if (String(body.newPassword).length < 8) throw new HttpError(400, 'Kata sandi baru minimal 8 karakter.');
        next.password = A.hashPassword(String(body.newPassword));
        next.sv = crypto.randomBytes(8).toString('hex');
      }
      await saveRow(store, 'users', next);
      if (next.sv !== u.sv) A.setCookie(res, req, A.issueToken(next), A.SESSION_TTL);
      return send(res, 200, { success: true, user: publicUser(next) });
    }
    throw new HttpError(400, 'Aksi tidak dikenal.');
  } catch (e) { return fail(res, e); }
}

function fail(res, e) {
  if (e instanceof HttpError) return send(res, e.status, { error: e.message });
  console.error('[Picha API]', e);
  return send(res, 500, { error: 'Kesalahan server.' });
}

// ---------- /api/state ----------
async function readTable(store, table) {
  const h = await store.hgetall(T(table));
  const rows = Object.values(h).map((x) => { try { return JSON.parse(x); } catch (e) { return null; } }).filter(Boolean);
  if (table === 'settings') return rows.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  return rows.sort((a, b) => (a.id || 0) - (b.id || 0));
}

async function visibleRows(store, user, table, rows) {
  if (table === 'users') return rows.map(publicUser);
  if (user.role !== 'penitip') return rows;
  const cid = user.consignor_id;
  if (cid == null) return [];
  switch (table) {
    case 'consignors': return rows.filter((r) => r.id == cid);
    case 'consignment_items':
    case 'consignor_payouts': return rows.filter((r) => r.consignor_id == cid);
    case 'transaction_details':
    case 'transaction_items': return rows.filter((r) => r.consignor_id == cid && r.is_consignment == 1);
    case 'transactions': {
      const mine = new Set((await readTable(store, 'transaction_details')).filter((d) => d.consignor_id == cid).map((d) => d.transaksi_id));
      return rows.filter((r) => mine.has(r.id)).map((r) => ({ id: r.id, status: r.status, tanggal: r.tanggal, no_transaksi: r.no_transaksi }));
    }
    default: return rows;
  }
}

function checkNumbers(table, row) {
  if (row.stok !== undefined && !(Number(row.stok) >= 0)) throw new HttpError(400, 'Stok tidak boleh negatif.');
  if ((table === 'cash_flow' || table === 'consignor_payouts') && row.jumlah !== undefined && !(Number(row.jumlah) >= 0)) throw new HttpError(400, 'Jumlah tidak valid.');
  if ((table === 'items' || table === 'consignment_items') && row.harga_jual !== undefined && !(Number(row.harga_jual) >= 0)) throw new HttpError(400, 'Harga tidak valid.');
}

async function approvalLimit(store) {
  const raw = await store.hget(T('settings'), 'approval_limit');
  try { const v = parseFloat(JSON.parse(raw).value); return v > 0 ? v : 500000; } catch (e) { return 500000; }
}
const NEED_APPROVAL = ['biaya_operasional', 'pembelian_stok', 'setoran_penitip'];

async function prepareUserWrite(store, actor, data, existing) {
  const out = { ...(existing || {}) };
  if (!existing) {
    const email = String(data.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Email tidak valid.');
    const users = await allUsers(store);
    if (users.some((u) => String(u.email).toLowerCase() === email)) throw new HttpError(409, 'Email sudah terdaftar.');
    out.email = email;
    out.username = email.split('@')[0];
    out.created_by = actor.name;
    out.sv = crypto.randomBytes(8).toString('hex');
    if (!data.password) throw new HttpError(400, 'Kata sandi awal wajib diisi.');
  }
  if (data.name !== undefined) out.name = String(data.name).trim().slice(0, 60);
  if (!out.name) throw new HttpError(400, 'Nama wajib diisi.');
  if (data.avatar !== undefined) out.avatar = String(data.avatar).trim().toUpperCase().slice(0, 2) || 'U';
  if (data.role !== undefined) {
    if (!ROLES.includes(data.role)) throw new HttpError(400, 'Role tidak valid.');
    if (existing && data.role !== existing.role) out.sv = crypto.randomBytes(8).toString('hex');
    out.role = data.role;
  }
  if (!out.role) throw new HttpError(400, 'Role wajib diisi.');
  if (data.consignor_id !== undefined) out.consignor_id = data.consignor_id === null || data.consignor_id === '' ? null : parseInt(data.consignor_id, 10) || null;
  if (data.is_active !== undefined) {
    const a = data.is_active === 1 || data.is_active === true || data.is_active === '1' ? 1 : 0;
    if (existing && a !== existing.is_active) out.sv = crypto.randomBytes(8).toString('hex');
    out.is_active = a;
  }
  if (out.is_active === undefined) out.is_active = 1;
  if (data.password) {
    if (String(data.password).length < 8) throw new HttpError(400, 'Kata sandi minimal 8 karakter.');
    out.password = A.hashPassword(String(data.password));
    out.sv = crypto.randomBytes(8).toString('hex');
  }
  if (existing) {
    if (existing.id === actor.id && (out.role !== existing.role || out.is_active !== 1)) throw new HttpError(400, 'Anda tidak dapat mengubah role atau menonaktifkan akun sendiri.');
    if (existing.role === 'admin' && existing.is_active === 1 && (out.role !== 'admin' || out.is_active !== 1)) {
      const others = (await allUsers(store)).filter((u) => u.role === 'admin' && u.is_active === 1 && u.id !== existing.id);
      if (!others.length) throw new HttpError(400, 'Harus ada minimal satu admin aktif.');
    }
  }
  return out;
}

async function state(req, res) {
  try {
    const store = getStore();
    const user = await currentUser(req, store);
    if (!user) return send(res, 401, { error: 'Sesi tidak valid. Silakan login.' });
    requireJsonPost(req);
    const body = await readBody(req);
    const op = body.op;
    const role = user.role;
    const now = new Date().toISOString();

    if (op === 'export') {
      if (!['admin', 'pengurus'].includes(role)) throw new HttpError(403, 'Tidak diizinkan.');
      const data = {};
      for (const t of Object.keys(TABLES)) if (t !== 'users') data[t] = await readTable(store, t);
      return send(res, 200, { data });
    }
    if (op === 'restore') {
      if (role !== 'admin') throw new HttpError(403, 'Hanya admin yang boleh memulihkan data.');
      const data = body.data || {};
      const counts = {};
      for (const t of Object.keys(TABLES)) {
        if (t === 'users' || t === 'audit_logs' || !Array.isArray(data[t])) continue;
        const rows = data[t].map((r) => clean(r)).filter((r) => r && typeof r === 'object');
        for (const r of rows) checkNumbers(t, r);
        await store.del(T(t));
        let max = 0;
        for (const r of rows) {
          if (TABLES[t].autoInc) { if (!(r.id > 0)) r.id = ++max; max = Math.max(max, r.id); }
          else if (!r.key) continue;
          await saveRow(store, t, r);
        }
        if (TABLES[t].autoInc) await store.setmax(SEQ(t), max);
        counts[t] = rows.length;
      }
      await saveRow(store, 'audit_logs', { id: await nextId(store, 'audit_logs'), user_id: user.id, user_name: user.name, aksi: 'RESTORE_BACKUP', tabel: '*', record_id: null, detail_before: null, detail_after: JSON.stringify(counts), tanggal: now, created_at: now, updated_at: now });
      return send(res, 200, { success: true, counts });
    }

    const table = body.table;
    if (!TABLES[table]) throw new HttpError(400, 'Tabel tidak dikenal.');
    const acl = ACL[table];
    const canRead = acl.r.includes(role);
    const canWrite = acl.w.includes(role);

    if (op === 'list' || op === 'query' || op === 'count') {
      if (!canRead) throw new HttpError(403, 'Tidak diizinkan.');
      let rows = await visibleRows(store, user, table, await readTable(store, table));
      if (body.index && body.value !== undefined) rows = rows.filter((r) => r[body.index] === body.value || String(r[body.index]) === String(body.value));
      return send(res, 200, op === 'count' ? { count: rows.length } : { rows });
    }
    if (op === 'get') {
      if (!canRead) throw new HttpError(403, 'Tidak diizinkan.');
      const raw = await store.hget(T(table), String(body.key));
      if (!raw) return send(res, 200, { row: null });
      const rows = await visibleRows(store, user, table, [JSON.parse(raw)]);
      return send(res, 200, { row: rows[0] || null });
    }

    if (op === 'insert' || op === 'put') {
      if (!canWrite) throw new HttpError(403, 'Tidak diizinkan untuk peran Anda.');
      if (op === 'put' && table === 'audit_logs') throw new HttpError(403, 'Audit trail tidak dapat diubah.');
      let data = (table === 'users') ? { ...(body.data || {}) } : clean(body.data || {});
      if (table === 'users' && data.password !== undefined) data.password = String(data.password);
      if (table === 'users') for (const k of Object.keys(data)) if (typeof data[k] === 'string' && k !== 'password') data[k] = clean(data[k], k);
      checkNumbers(table, data);
      const autoInc = TABLES[table].autoInc;
      const keyField = autoInc ? 'id' : 'key';
      let existing = null;
      if (op === 'put' && data[keyField] != null) {
        const raw = await store.hget(T(table), String(data[keyField]));
        if (raw) existing = JSON.parse(raw);
      }
      if (op === 'put' && table === 'users' && !existing) throw new HttpError(404, 'Pengguna tidak ditemukan.');
      let row;
      if (table === 'users') {
        row = await prepareUserWrite(store, user, data, existing);
      } else {
        row = { ...(existing || {}), ...data };
      }
      if (autoInc) {
        if (existing) row.id = existing.id;
        else if (op === 'put' && data.id != null) { row.id = parseInt(data.id, 10); await store.setmax(SEQ(table), row.id); }
        else row.id = await nextId(store, table);
      } else if (!row.key) throw new HttpError(400, 'Key wajib diisi.');
      row.updated_at = now;
      if (!existing) row.created_at = row.created_at || now;

      if (table === 'audit_logs') { row.user_id = user.id; row.user_name = user.name; row.tanggal = now; }
      if (table === 'transactions' && !existing && row.no_transaksi) {
        const dup = (await readTable(store, 'transactions')).some((t) => t.no_transaksi === row.no_transaksi);
        if (dup) row.no_transaksi += '-' + crypto.randomInt(100, 999);
      }
      if (table === 'cash_flow') {
        const privileged = role === 'admin' || role === 'kepala';
        if (existing && existing.status_approval === 'pending' && row.status_approval !== 'pending') {
          if (!privileged) throw new HttpError(403, 'Hanya Kepala Koperasi/Admin yang dapat menyetujui pengeluaran.');
          row.approved_by = user.name; row.approved_at = now;
        } else if (!existing) {
          row.created_by = user.id; row.created_by_name = user.name;
          const limit = await approvalLimit(store);
          if (row.tipe === 'keluar' && Number(row.jumlah) >= limit && NEED_APPROVAL.includes(row.kategori)) row.status_approval = 'pending';
          if (row.status_approval !== 'approved' || !privileged) { row.approved_by = null; row.approved_at = null; }
        } else if (!privileged) {
          row.approved_by = existing.approved_by; row.approved_at = existing.approved_at; row.status_approval = existing.status_approval;
        }
      }
      await saveRow(store, table, row);
      return send(res, 200, op === 'insert' ? { row: publicOrRow(table, row) } : { key: row[keyField] });
    }

    if (op === 'remove') {
      if (role !== 'admin' || table === 'audit_logs' || table === 'users') throw new HttpError(403, 'Penghapusan tidak diizinkan.');
      await store.hdel(T(table), String(body.key));
      return send(res, 200, { success: true });
    }
    throw new HttpError(400, 'Operasi tidak dikenal.');
  } catch (e) { return fail(res, e); }
}
function publicOrRow(table, row) { return table === 'users' ? publicUser(row) : row; }

module.exports = { health, auth, state, send };
