-- Fitur Inject Currency (sebelumnya Live Inject).
-- Transaksi inject dicatat di archive_sold dengan source = 'inject' supaya
-- ikut terhitung di omset, laporan bulanan, dan riwayat penjualan.
ALTER TABLE archive_sold ADD COLUMN inject_silver INTEGER;
ALTER TABLE archive_sold ADD COLUMN inject_gold INTEGER;
ALTER TABLE archive_sold ADD COLUMN inject_exp INTEGER;
