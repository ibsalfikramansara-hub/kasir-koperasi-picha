/** Tes integrasi API: menjalankan server lokal dengan penyimpanan sementara. */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'picha-test-'));
const ADMIN_PW = 'T' + crypto.randomBytes(8).toString('hex');
const PW = 'U' + crypto.randomBytes(8).toString('hex');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗ GAGAL'}: ${n}`); };

class Client {
  constructor() { this.cookie = ''; }
  async call(url, body, headers = {}) {
    const r = await fetch(BASE + url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Picha': '1', ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    let j = {}; try { j = await r.json(); } catch (e) {}
    return { ...j, status: r.status };
  }
  login(id, pw) { return this.call('/api/auth', { action: 'login', identifier: id, password: pw }); }
  st(body) { return this.call('/api/state', body); }
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'dev-server.js')], {
    env: { ...process.env, PORT: String(PORT), PICHA_DATA_DIR: dataDir, ADMIN_INITIAL_PASSWORD: ADMIN_PW, UPSTASH_REDIS_REST_URL: '', KV_REST_API_URL: '' },
    stdio: 'ignore',
  });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/health'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }

    console.log('Dasar & kebocoran berkas');
    const anon = new Client();
    ok((await anon.call('/api/health')).status === 200, '/api/health 200');
    ok((await anon.call('/api/state')).status === 401, 'GET /api/state tanpa token -> 401');
    ok((await anon.st({ op: 'list', table: 'items' })).status === 401, 'POST /api/state tanpa token -> 401');
    for (const f of ['/server.js', '/package.json', '/initial_data.json', '/lib/api.js', '/.data/db.json', '/..%2Fpackage.json', '/js/auth.js'])
      ok((await fetch(BASE + f)).status === 404, `${f} -> 404`);
    ok((await fetch(BASE + '/login.html')).status === 200, '/login.html 200');
    const lg = await (await fetch(BASE + '/login.html')).text();
    ok(!/admin123|quickLogin|kasir123/.test(lg), 'login.html tanpa sandi demo');

    console.log('Autentikasi');
    ok((await anon.login('admin', 'admin123')).status === 401, 'sandi admin123 ditolak');
    ok((await anon.login('admin@picha.id', 'salah')).status === 401, 'sandi salah -> 401');
    ok((await anon.login('kasir', ADMIN_PW)).status === 401, 'akun tak ada -> 401');
    ok((await anon.call('/api/auth', { action: 'login', identifier: 'admin', password: ADMIN_PW }, { 'X-Picha': '' })).status === 403, 'tanpa header X-Picha -> 403 (CSRF)');
    const admin = new Client();
    const l = await admin.login('admin@picha.id', ADMIN_PW);
    ok(l.status === 200 && l.user.role === 'admin' && !l.user.password, 'admin login, hash tidak bocor');
    ok((await admin.call('/api/auth')).user.role === 'admin', 'me valid');
    const bad = new Client(); bad.cookie = admin.cookie.slice(0, -3) + 'abc';
    ok((await bad.st({ op: 'list', table: 'items' })).status === 401, 'token dimanipulasi -> 401');

    console.log('Manajemen pengguna & hak akses');
    const roles = ['kasir', 'kepala', 'pengurus', 'penitip'];
    const cons = await admin.st({ op: 'insert', table: 'consignors', data: { kode: 'C1', nama: 'Penitip A', saldo_bagi_hasil: 100, is_active: 1 } });
    const cons2 = await admin.st({ op: 'insert', table: 'consignors', data: { kode: 'C2', nama: 'Penitip B', saldo_bagi_hasil: 5, is_active: 1 } });
    for (const r of roles) {
      const res = await admin.st({ op: 'insert', table: 'users', data: { name: 'Uji ' + r, email: r + '@uji.test', role: r, password: PW, is_active: 1, avatar: 'UJ', consignor_id: r === 'penitip' ? cons.row.id : null } });
      ok(res.status === 200 && !res.row.password, `buat user ${r}`);
    }
    ok((await admin.st({ op: 'insert', table: 'users', data: { name: 'x', email: 'kasir@uji.test', role: 'kasir', password: PW } })).status === 409, 'email duplikat -> 409');
    ok((await admin.st({ op: 'insert', table: 'users', data: { name: 'x', email: 'p@uji.test', role: 'kasir', password: '123' } })).status === 400, 'sandi pendek ditolak');
    const c = {};
    for (const r of roles) { c[r] = new Client(); ok((await c[r].login(r + '@uji.test', PW)).status === 200, `login ${r}`); }
    ok((await new Client().login('kasir@uji.test', 'admin123')).status === 401, 'admin123 tidak membuka akun kasir');

    ok((await c.kasir.st({ op: 'list', table: 'users' })).status === 403, 'kasir tak bisa baca users');
    ok((await c.pengurus.st({ op: 'insert', table: 'users', data: { name: 'x', email: 'z@z.com', role: 'admin', password: PW } })).status === 403, 'pengurus tak bisa buat user');
    ok((await c.kasir.st({ op: 'put', table: 'settings', data: { key: 'approval_limit', value: 1 } })).status === 403, 'kasir tak bisa ubah settings');
    ok((await c.kepala.st({ op: 'insert', table: 'items', data: { nama: 'x', stok: 1, harga_jual: 1 } })).status === 403, 'kepala tak bisa tulis items (read-only)');
    ok((await c.penitip.st({ op: 'insert', table: 'items', data: { nama: 'x', stok: 1 } })).status === 403, 'penitip tak bisa tulis');
    ok((await c.penitip.st({ op: 'list', table: 'items' })).status === 403, 'penitip tak bisa baca items');
    ok((await c.penitip.st({ op: 'list', table: 'cash_flow' })).status === 403, 'penitip tak bisa baca arus kas');
    ok((await c.kasir.st({ op: 'remove', table: 'items', key: 1 })).status === 403, 'kasir tak bisa hapus');
    ok((await c.kasir.st({ op: 'export' })).status === 403, 'kasir tak bisa ekspor');
    ok((await c.pengurus.st({ op: 'restore', data: {} })).status === 403, 'pengurus tak bisa restore');

    console.log('Isolasi data penitip');
    await admin.st({ op: 'insert', table: 'consignment_items', data: { consignor_id: cons.row.id, nama: 'Milik A', stok: 5, harga_jual: 1000 } });
    await admin.st({ op: 'insert', table: 'consignment_items', data: { consignor_id: cons2.row.id, nama: 'Milik B', stok: 5, harga_jual: 1000 } });
    const pc = await c.penitip.st({ op: 'list', table: 'consignors' });
    ok(pc.rows.length === 1 && pc.rows[0].nama === 'Penitip A', 'penitip hanya melihat penitip dirinya');
    const pi = await c.penitip.st({ op: 'list', table: 'consignment_items' });
    ok(pi.rows.length === 1 && pi.rows[0].nama === 'Milik A', 'penitip hanya melihat barang miliknya');
    ok((await c.penitip.st({ op: 'get', table: 'consignors', key: cons2.row.id })).row === null, 'get penitip lain -> null');

    console.log('Logika bisnis server');
    const ksr = await c.kasir.st({ op: 'insert', table: 'items', data: { nama: '<img src=x onerror=alert(1)>Pena', stok: 3, harga_jual: 1000 } });
    ok(ksr.status === 200 && !/[<>]/.test(ksr.row.nama), 'karakter < > dibuang (anti XSS tersimpan)');
    ok((await c.kasir.st({ op: 'insert', table: 'items', data: { nama: 'neg', stok: -1 } })).status === 400, 'stok negatif ditolak');
    const t1 = await c.kasir.st({ op: 'insert', table: 'transactions', data: { no_transaksi: 'TRX-1', total: 1, status: 'lunas' } });
    const t2 = await c.kasir.st({ op: 'insert', table: 'transactions', data: { no_transaksi: 'TRX-1', total: 1, status: 'lunas' } });
    ok(t1.row.no_transaksi !== t2.row.no_transaksi, 'nomor transaksi duplikat dibuat unik');
    const big = await c.pengurus.st({ op: 'insert', table: 'cash_flow', data: { tipe: 'keluar', kategori: 'biaya_operasional', jumlah: 900000, status_approval: 'approved', approved_by: 'palsu' } });
    ok(big.row.status_approval === 'pending' && !big.row.approved_by, 'pengeluaran besar dipaksa pending');
    ok((await c.pengurus.st({ op: 'put', table: 'cash_flow', data: { id: big.row.id, status_approval: 'approved' } })).status === 403, 'pengurus tak bisa menyetujui sendiri');
    ok((await c.kepala.st({ op: 'put', table: 'cash_flow', data: { id: big.row.id, status_approval: 'approved' } })).status === 200, 'kepala menyetujui');
    const after = await c.kepala.st({ op: 'get', table: 'cash_flow', key: big.row.id });
    ok(after.row.status_approval === 'approved' && after.row.approved_by === 'Uji kepala', 'approved_by diisi server dari sesi');
    const al = await c.kasir.st({ op: 'insert', table: 'audit_logs', data: { user_id: 999, user_name: 'Palsu', aksi: 'X', tabel: 't' } });
    ok(al.row.user_name === 'Uji kasir' && al.row.user_id !== 999, 'audit log: identitas dari sesi, bukan dari klien');
    ok((await admin.st({ op: 'put', table: 'audit_logs', data: { id: al.row.id, aksi: 'Y' } })).status === 403, 'audit log tak bisa diubah');
    ok((await admin.st({ op: 'remove', table: 'audit_logs', key: al.row.id })).status === 403, 'audit log tak bisa dihapus');

    console.log('Siklus akun');
    const me = (await admin.call('/api/auth')).user;
    ok((await admin.st({ op: 'put', table: 'users', data: { id: me.id, role: 'kasir' } })).status === 400, 'admin tak bisa menurunkan diri sendiri');
    ok((await admin.st({ op: 'put', table: 'users', data: { id: me.id, is_active: 0 } })).status === 400, 'admin tak bisa menonaktifkan diri sendiri');
    const kid = (await c.kasir.call('/api/auth')).user.id;
    ok((await admin.st({ op: 'put', table: 'users', data: { id: kid, is_active: 0 } })).status === 200, 'admin menonaktifkan kasir');
    ok((await c.kasir.st({ op: 'list', table: 'items' })).status === 401, 'sesi kasir langsung tidak berlaku');
    ok((await new Client().login('kasir@uji.test', PW)).status === 401, 'akun nonaktif tak bisa login');
    const pg = await c.pengurus.call('/api/auth', { action: 'profile', name: 'Baru', avatar: 'ZZ', currentPassword: 'salah', newPassword: 'SandiBaru123' });
    ok(pg.status === 403, 'ganti sandi butuh sandi lama');
    const pg2 = await c.pengurus.call('/api/auth', { action: 'profile', name: 'Baru', avatar: 'ZZ', currentPassword: PW, newPassword: 'SandiBaru123' });
    ok(pg2.status === 200, 'ganti sandi berhasil');
    ok((await new Client().login('pengurus@uji.test', PW)).status === 401, 'sandi lama tidak berlaku lagi');
    ok((await new Client().login('pengurus@uji.test', 'SandiBaru123')).status === 200, 'sandi baru berlaku');

    console.log('Backup & pulihkan (admin)');
    const ex = await admin.st({ op: 'export' });
    ok(ex.status === 200 && !ex.data.users && ex.data.items.length >= 1, 'ekspor tanpa tabel users');
    const rs = await admin.st({ op: 'restore', data: { items: [{ id: 7, nama: 'Hasil pulih', stok: 2, harga_jual: 5 }] } });
    ok(rs.status === 200, 'restore berhasil');
    ok((await admin.st({ op: 'list', table: 'items' })).rows.length === 1, 'data items terganti sesuai backup');
    ok((await admin.st({ op: 'list', table: 'users' })).rows.length >= 5, 'user tidak terhapus oleh restore');

    console.log('Pembatasan laju login');
    const rl = new Client(); let got429 = false;
    for (let i = 0; i < 10; i++) if ((await rl.login('limit@uji.test', 'x' + i)).status === 429) got429 = true;
    ok(got429, 'login berulang -> 429');
  } catch (e) {
    fail++; console.error('ERROR TES:', e);
  } finally {
    srv.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\nHasil API: ${pass} lulus, ${fail} gagal`);
  process.exit(fail ? 1 : 0);
})();
