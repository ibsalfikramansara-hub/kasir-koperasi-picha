# Kasir Koperasi Picha v2.0

Sistem Kasir & Inventaris Koperasi Madrasah — aplikasi web komprehensif (Vercel + Upstash Redis) untuk mengelola penjualan harian, barang titipan (konsinyasi) & bagi hasil, arus kas, hutang/piutang, penutupan kas harian, audit trail, dan laporan keuangan.

## 👥 Role & Akses (RBAC)

| Role | Halaman Utama | Akses |
|------|--------------|-------|
| Admin | `dashboard-admin.html` | Pengguna, kategori, sistem, backup, laporan (semua halaman) |
| Kasir | `kasir.html` | Transaksi, tutup kas harian, lihat stok |
| Kepala Koperasi | `kepala-koperasi.html` | Monitoring read-only + approve pengeluaran besar |
| Pengurus / Bendahara | `pengurus.html` | Stok, penitip, titipan, arus kas, setoran, hutang |
| Penitip (Guru/Siswa/Luar) | `penitip.html` | Lihat barang titiknya sendiri, riwayat jual, saldo bagi hasil |

Tidak ada akun demo. Akun admin pertama dibuat dari variabel `ADMIN_INITIAL_PASSWORD` (lihat `.env.example`); akun lain dibuat admin lewat menu Pengguna (sandi min. 8 karakter).

## 📁 Struktur
```
public/          # halaman statis (HTML, css/, js/core.js)
api/             # fungsi Vercel: health.js, auth.js, state.js
lib/             # store (Upstash/berkas lokal), auth (scrypt, sesi), api (ACL & validasi)
scripts/dev-server.js   # server lokal
test/            # test_suite.js (unit), api_test.js (integrasi)
docs/            # dokumen alur kerja
```

## 🔐 Keamanan
- Sandi di-hash scrypt + salt di server; sesi = cookie HttpOnly, SameSite=Strict, ditandatangani HMAC, berlaku 12 jam, dicabut saat sandi/role/status berubah.
- Hak akses per peran dan tabel ditegakkan di server (`lib/schema.js`); penitip hanya menerima datanya sendiri.
- Audit trail hanya-tambah; identitas pelaku diambil dari sesi. Pengeluaran besar dipaksa menunggu persetujuan Kepala/Admin.
- Pembatasan percobaan login, header CSRF kustom, penghapusan karakter < > pada input.

## 🚀 Menjalankan
```
npm start        # http://localhost:8000 (data di .data/, admin awal: sandi acak tampil di konsol)
npm test         # unit + integrasi
```
Deploy: Vercel (Output Directory `public`), pasang integrasi Upstash Redis, isi variabel di `.env.example`.
