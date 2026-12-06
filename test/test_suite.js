/** Tes unit untuk kode asli public/js/core.js (dimuat di sandbox VM, bukan salinan logika). */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const nodeCrypto = require('crypto');

const win = {};
const store = {};
const sandbox = {
  window: win, crypto: nodeCrypto.webcrypto, TextEncoder, URL, Blob, console, Intl, Date,
  localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
  sessionStorage: { clear() {}, getItem: () => null, setItem() {} },
  document: { addEventListener() {}, querySelector: () => null, getElementById: () => null },
  fetch: async () => { throw new Error('no network'); },
};
win.location = { pathname: '/kasir.html', search: '' };
sandbox.window.location = win.location;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'core.js'), 'utf8'), sandbox);
const P = win.Picha;

let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗ GAGAL'}: ${n}`); };

console.log('[Format]');
ok(/50\.000/.test(P.formatRupiah(50000)), 'formatRupiah 50000');
ok(P.parseRupiah('Rp 1.500,50') > 0, 'parseRupiah');
console.log('[No. transaksi]');
const set = new Set(Array.from({ length: 2000 }, () => P.generateNoTransaksi()));
ok(set.size > 1990, 'nomor transaksi hampir tidak pernah bentrok');
ok(/^TRX-\d{6}-\d{6}$/.test(P.generateNoTransaksi()), 'format nomor transaksi');
console.log('[Hutang]');
ok(P.debtStatus(100, 0) === 'belum_lunas', 'hutang belum dibayar');
ok(P.debtStatus(100, 40) === 'lunas_sebagian', 'hutang sebagian');
ok(P.debtStatus(100, 100) === 'lunas', 'hutang lunas');
console.log('[RBAC antarmuka]');
ok(!P.canAccess('kasir', 'users.html'), 'kasir tak boleh users.html');
ok(!P.canAccess('penitip', 'kasir.html'), 'penitip tak boleh kasir.html');
ok(P.canAccess('admin', 'users.html'), 'admin boleh users.html');
ok(!P.canAccess('kepala', 'backup.html'), 'kepala tak boleh backup.html');
ok(P.canAccess('penitip', 'penitip.html'), 'penitip boleh penitip.html');
ok(P.esc('<b>"x"</b>') === '&lt;b&gt;&quot;x&quot;&lt;/b&gt;', 'esc() mengamankan HTML');
console.log('[Tidak ada kredensial bawaan]');
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'core.js'), 'utf8');
ok(!/admin123|kasir123|indexedDB/.test(src), 'core.js bebas sandi demo & IndexedDB');
for (const f of fs.readdirSync(path.join(__dirname, '..', 'public')).filter((x) => x.endsWith('.html')))
  ok(!/admin123|kasir123|penitip123/.test(fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8')), `${f} bebas sandi demo`);

console.log(`\nHasil unit: ${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
