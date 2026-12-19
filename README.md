# AutoWork: Panel Stok & Penjualan Akun

Panel web untuk mengelola stok akun (`email|password`) per paket, reseller yang men-generate akun dengan bukti transfer, laporan omset, dan bot Telegram untuk admin.

Pengganti sistem lama berbasis Google Sheet + Google Apps Script. Semua data sekarang ada di database sungguhan (Cloudflare D1), sehingga respons jauh lebih cepat.

| Bagian | Teknologi | Lokasi |
|---|---|---|
| Frontend | HTML + JS biasa (tanpa build) | `frontend/`, di-host di GitHub Pages |
| Backend API + bot Telegram | Cloudflare Workers | `worker/src/` |
| Database | Cloudflare D1 (SQLite) | skema di `worker/migrations/` |
| Deploy otomatis | GitHub Actions | `.github/workflows/deploy.yml` |

**Panduan setup langkah demi langkah: [docs/SETUP.md](docs/SETUP.md).**

## Fitur

- Login dengan peran **admin** dan **reseller**. Password di-hash dengan PBKDF2, akun dikunci 5 menit setelah 5 kali gagal login, dan sesi berlaku 12 jam.
- **Generate**: akun diambil dari stok paket secara urut dan atomik, jadi dua orang tidak pernah mendapat akun yang sama. Ada jeda 3 detik antar generate, dan reseller wajib upload bukti transfer (gambar dikompres di browser, lalu diteruskan ke Telegram).
- **Inject Currency** (sebelumnya Live Inject): menu untuk admin dan reseller, isi email/password akun target lalu silver, gold, dan/atau EXP yang diinginkan. Sistem login ke akun CarX target, mengubah resource di profil cloud, lalu mencatat transaksi. Harga admin Rp 20.000 dan reseller Rp 10.000 per inject; reseller wajib upload bukti transfer.
- Harga dicatat saat terjual. Admin memakai harga admin (default 2x harga reseller, bisa diatur per paket).
- **Admin web**: dashboard dan grafik, kelola stok (tambah massal, edit, hapus, cari), riwayat penjualan (filter, export CSV, batalkan penjualan ke stok), kelola user, kelola paket dan harga, omset per bulan, pengaturan teks (pengumuman, pricelist), dan impor CSV dari Google Sheet lama.
- **Bot Telegram admin**: menu tombol dan perintah untuk stok, statistik, user, paket, tambah stok (balas pesan), generate, dan cari akun.
- **Notifikasi**: setiap transaksi dikirim ke Telegram, dan laporan bulanan dikirim otomatis tiap tanggal 1 pukul 00:05 WIB.

## Struktur

```
frontend/
  index.html          halaman tunggal (login, generate, panel admin)
  assets/app.js       logika frontend
  assets/style.css    tampilan
  config.js           alamat API (ditulis ulang otomatis saat deploy)
worker/
  src/index.js        entry: routing, CORS, cron harian
  src/api.js          endpoint REST /api/*
  src/services.js     logika bisnis (dipakai web & bot)
  src/inject.js       klien API CarX untuk inject currency
  src/telegram.js     bot admin, notifikasi, laporan bulanan
  src/importer.js     impor CSV dari Google Sheet
  src/auth.js         hash password, sesi
  migrations/         skema database
docs/SETUP.md         panduan setup
```

## Push ke GitHub

Kode ini dibuat di luar repo. Untuk mengunggahnya ke `robysuhendar0-source/rimuru-store`, pilih salah satu cara:

**Dengan git (di komputer):**

```bash
git remote add origin https://github.com/robysuhendar0-source/rimuru-store.git
git push -u origin main
```

**Tanpa git:** buka repo di github.com, klik **Add file → Upload files**, lalu seret semua file dan folder project ini. Folder `.github` ikut diupload. Di Windows/Mac folder ini tersembunyi, jadi aktifkan dulu tampilan file tersembunyi. Setelah itu klik **Commit changes**.

## Pengembangan lokal

Butuh Node.js 20 atau lebih baru.

```bash
cd worker
npm install
cp .dev.vars.example .dev.vars   # isi SETUP_KEY dan (opsional) token bot
npx wrangler d1 migrations apply DB --local
npx wrangler dev                  # API di http://127.0.0.1:8787

# terminal lain
cd frontend
python3 -m http.server 8080       # buka http://127.0.0.1:8080
```

`frontend/config.js` default-nya mengarah ke `http://127.0.0.1:8787`.

Mengubah skema database: buat file baru `worker/migrations/0002_xxx.sql`. Migrasi dijalankan otomatis saat deploy.
