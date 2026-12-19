# Panduan Setup AutoWork

Panduan ini dibuat untuk dijalankan **sekali**. Setelah selesai, setiap kali kode di branch `main` berubah, GitHub otomatis men-deploy ulang backend (Cloudflare) dan frontend (GitHub Pages).

Semua langkah dilakukan lewat browser, tanpa command line.

**Biaya: Rp 0.** Paket gratis Cloudflare (100.000 request/hari, database 5 GB) dan GitHub Pages tidak perlu kartu kredit dan tidak kedaluwarsa.

---

## 0. Ganti token bot Telegram (penting)

Token bot lama tertulis di kode Google Apps Script. Buat token baru supaya token lama tidak bisa dipakai lagi:

1. Buka **@BotFather** di Telegram.
2. Kirim `/revoke`, pilih bot **admin**, lalu salin token baru yang diberikan.
3. Ulangi `/revoke` untuk bot **notifikasi**.

Simpan kedua token baru itu untuk langkah 4.

> Kalau cukup memakai satu bot, kosongkan `TG_NOTIF_BOT_TOKEN`. Notifikasi transaksi akan dikirim lewat bot admin.

## 1. Upload kode ke GitHub

Upload seluruh isi folder project ini ke repo `rimuru-store` (branch `main`). Caranya ada di bagian **Push ke GitHub** di `README.md`.

## 2. Buat akun Cloudflare

1. Daftar gratis di <https://dash.cloudflare.com/sign-up>.
2. Setelah login, buka menu **Workers & Pages** sekali saja. Ini mendaftarkan subdomain `xxx.workers.dev` milikmu. Kalau diminta memilih nama subdomain, isi bebas.
3. Salin **Account ID**. Letaknya di halaman **Workers & Pages**, kolom kanan, atau di URL dashboard (`dash.cloudflare.com/<ACCOUNT_ID>/...`).

## 3. Buat API Token Cloudflare

1. Buka <https://dash.cloudflare.com/profile/api-tokens> lalu klik **Create Token**.
2. Pilih template **Edit Cloudflare Workers** dan klik **Use template**.
3. Di bagian **Permissions**, klik **+ Add more**, lalu tambahkan **Account → D1 → Edit**.
4. **Account Resources**: pilih akunmu. **Zone Resources**: *All zones* (biarkan default).
5. Klik **Continue to summary**, lalu **Create Token**, dan salin tokennya. Token hanya ditampilkan sekali.

## 4. Isi Secrets di GitHub

Buka repo `rimuru-store`, lalu **Settings → Secrets and variables → Actions → New repository secret**. Buat secret berikut:

| Nama secret | Isi | Wajib |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Token dari langkah 3 | ✅ |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID dari langkah 2 | ✅ |
| `SETUP_KEY` | Kode rahasia bebas (misal `tempest-2026-xyz`), dipakai sekali untuk membuat admin pertama | ✅ |
| `TG_ADMIN_BOT_TOKEN` | Token **baru** bot admin | ✅ untuk bot |
| `TG_ADMIN_IDS` | ID Telegram admin, pisahkan dengan koma kalau lebih dari satu (misal `7643117448`) | ✅ untuk bot |
| `TG_NOTIF_BOT_TOKEN` | Token **baru** bot notifikasi | opsional |
| `TG_NOTIF_CHAT_ID` | Chat ID tujuan notifikasi & laporan bulanan (misal `7643117448`, atau ID grup) | opsional |

> **ID Telegram**: ID lama di Apps Script adalah `7643117448`. Untuk mengecek ID, kirim pesan apa saja ke bot admin setelah setup. Kalau ID-mu belum terdaftar, bot membalas dengan ID kamu.
>
> Kalau `TG_NOTIF_CHAT_ID` kosong, notifikasi dikirim ke ID admin pertama.

## 5. Aktifkan GitHub Pages

Buka repo, lalu **Settings → Pages**. Di **Build and deployment → Source**, pilih **GitHub Actions**.

## 6. Jalankan deploy

1. Buka tab **Actions**, pilih workflow **Deploy**, lalu klik **Run workflow**. Ini juga berjalan otomatis setiap kali ada push ke `main`.
2. Tunggu sampai kedua job berwarna hijau (sekitar 1–2 menit).
3. Di halaman ringkasan run, catat:
   - **API**: `https://autowork-api.<subdomain>.workers.dev`
   - **Web**: `https://robysuhendar0-source.github.io/rimuru-store/`

Kalau ada yang merah, lihat bagian **Masalah umum** di bawah.

## 7. Buat admin pertama

1. Buka alamat web. Karena database masih kosong, yang muncul adalah form **Setup awal**.
2. Isi **Kode setup** (= `SETUP_KEY`), username, dan password admin.
3. Login dengan akun tersebut.

> Kalau nanti kamu mengimpor sheet **Users** lama yang berisi `rimuru`, user `rimuru` yang dibuat di sini **tidak** ditimpa. Password `rimuru` tetap yang kamu buat di langkah ini.

## 8. Pasang bot Telegram

1. Di web, buka tab **🛠️ Pengaturan**, lalu klik **Pasang / Perbarui Webhook Bot**.
2. Kirim `/menu` ke bot admin di Telegram. Menu tombol akan muncul.

Langkah ini juga memindahkan webhook bot admin dari Google Apps Script lama ke sistem baru.

## 9. Pindahkan data dari Google Sheet

Untuk setiap sheet: buka sheet-nya, lalu **File → Download → Comma-separated values (.csv)**. Setelah itu, di web buka **Pengaturan → Impor Data Google Sheet Lama**, pilih jenis sheet, upload CSV-nya, lalu klik **Impor**.

Urutan yang disarankan:

1. **Users**: password lama tetap bisa dipakai login, dan otomatis diubah ke format yang lebih aman saat user login pertama kali.
2. **Accounts**: hanya baris berstatus `READY` yang masuk. Paket yang belum ada dibuat otomatis.
3. **Archive_Sold**: harga dihitung dari daftar paket. Penjualan oleh "Username admin lama" dihitung dengan harga admin (2x).
4. **Omset Perbulan**: rekap bulan-bulan lama yang riwayatnya sudah dihapus di sheet.

Mengimpor file yang sama dua kali aman, karena data yang sudah ada dilewati.

## 10. Matikan sistem lama

Setelah semuanya dicek:

1. Berhenti memakai situs lama, supaya stok tidak terjual dobel dari dua tempat.
2. Di Google Apps Script: **Deploy → Manage deployments → Archive** deployment lama.

---

## Pemakaian sehari-hari

**Web, untuk admin:**

- **Generate**: generate akun tanpa bukti transfer, dengan harga admin.
- **Inject Currency**: inject silver/gold/EXP ke akun target dengan harga admin Rp 20.000 (reseller Rp 10.000, wajib bukti transfer). Transaksi inject ikut tercatat di riwayat, omset, dan laporan bulanan.
- **Dashboard**: omset, filter tanggal, grafik per paket, sisa stok, performa user (klik **Detail**).
- **Stok Akun**: tambah massal `email|password`, cari, edit, hapus.
- **Penjualan**: riwayat lengkap dengan filter dan export CSV. **↩︎ Stok** membatalkan penjualan dan mengembalikan akun ke stok.
- **User**: tambah user, reset password, jadikan admin/reseller, blokir, hapus.
- **Paket**: tambah paket, ubah nama, harga, urutan, aktif/nonaktif.
- **Omset Bulanan**: rekap per bulan dan kirim laporan ke Telegram.
- **Pengaturan**: nama toko, pengumuman (muncul setelah login), pricelist, info harga reseller.

**Bot admin Telegram:** kirim `/help` untuk daftar perintah lengkap. Ringkasannya:

- Tombol menu: Cek Stok, Statistik, Stats User, Histori, List User, Paket & Harga, Tambah Stok, Generate.
- `/adduser nama pass [admin]`, `/deluser nama`, `/resetpass nama pass`, `/role nama admin|user`, `/blokir nama`, `/aktifkan nama`
- `/addpaket Nama | harga [| harga_admin]`, `/harga Nama | harga`, `/delpaket Nama`, `/paketon Nama`, `/paketoff Nama`
- `/cari email`, `/hapusstok email`

**Otomatis:**

- Setiap transaksi dikirim ke chat notifikasi. Penjualan reseller dikirim beserta foto bukti transfernya.
- Setiap tanggal 1 pukul 00:05 WIB, laporan bulan lalu (ringkasan + file CSV) dikirim ke Telegram. Riwayat penjualan **tidak** dihapus, jadi data lama tetap bisa difilter.

## Masalah umum

| Gejala | Solusi |
|---|---|
| Job **worker** gagal di "Cek secret Cloudflare" | `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` belum diisi atau salah nama. |
| Gagal di "Siapkan database D1" (error 10000 / Authentication) | API token belum punya izin **D1: Edit** (langkah 3). |
| "Alamat workers.dev tidak ditemukan" | Buka **Workers & Pages** di dashboard Cloudflare sekali (langkah 2), lalu jalankan ulang workflow. |
| Job **pages** gagal "Get Pages site failed" | GitHub Pages belum di-set ke **GitHub Actions** (langkah 5). |
| Web: "Tidak bisa terhubung ke server" | Pastikan job worker hijau. Kalau web dibuka dari domain lain selain `github.io`, isi variable `ALLOWED_ORIGINS` (lihat di bawah). |
| Bot tidak merespons | Klik lagi **Pasang / Perbarui Webhook Bot** di Pengaturan, lalu cek status webhook di kartu yang sama. Pastikan ID Telegram-mu ada di `TG_ADMIN_IDS`. |
| Lupa password admin | Dari bot: `/resetpass namaadmin passwordbaru`. |

### Variable opsional (Settings → Secrets and variables → Actions → **Variables**)

| Nama | Fungsi |
|---|---|
| `ALLOWED_ORIGINS` | Asal web yang boleh memanggil API. Default `https://<owner>.github.io`. Isi `*` untuk semua, atau daftar dipisah koma kalau pakai domain sendiri. |
| `API_URL` | Paksa alamat API di frontend, misal kalau Worker dipasang di domain sendiri. |
