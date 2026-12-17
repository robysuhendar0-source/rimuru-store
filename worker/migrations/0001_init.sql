-- Skema awal database AutoWork (Cloudflare D1 / SQLite)
-- Semua waktu disimpan dalam milidetik UTC (Date.now()).

CREATE TABLE users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  username         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash    TEXT    NOT NULL,
  role             TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  active           INTEGER NOT NULL DEFAULT 1,
  last_generate_at INTEGER NOT NULL DEFAULT 0,
  failed_logins    INTEGER NOT NULL DEFAULT 0,
  locked_until     INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions (user_id);

CREATE TABLE packages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  price       INTEGER NOT NULL DEFAULT 0,  -- harga untuk reseller (role user)
  price_admin INTEGER,                     -- harga saat admin yang generate; NULL = 2x harga
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

-- Stok yang masih READY. Akun yang terjual dipindah ke archive_sold.
CREATE TABLE accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES packages (id),
  email      TEXT    NOT NULL,
  password   TEXT    NOT NULL,
  note       TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_accounts_package ON accounts (package_id, id);
CREATE INDEX idx_accounts_email ON accounts (email);

-- Riwayat penjualan. Nama paket & harga disalin saat terjual,
-- jadi laporan lama tidak berubah walau paket diganti/dihapus.
CREATE TABLE archive_sold (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  package_name TEXT    NOT NULL,
  email        TEXT    NOT NULL,
  password     TEXT    NOT NULL,
  buyer        TEXT    NOT NULL,
  role         TEXT    NOT NULL DEFAULT 'user',
  price        INTEGER NOT NULL DEFAULT 0,
  sold_at      INTEGER NOT NULL,
  source       TEXT    NOT NULL DEFAULT 'web'  -- web | telegram | import
);
CREATE INDEX idx_sold_at ON archive_sold (sold_at);
CREATE INDEX idx_sold_buyer ON archive_sold (buyer, sold_at);
CREATE INDEX idx_sold_email ON archive_sold (email);

-- Rekap omset per bulan (snapshot). period = 'YYYY-MM'.
CREATE TABLE monthly_revenue (
  period         TEXT    PRIMARY KEY,
  label          TEXT    NOT NULL,
  total          INTEGER NOT NULL DEFAULT 0,
  count          INTEGER NOT NULL DEFAULT 0,
  admin_total    INTEGER NOT NULL DEFAULT 0,
  reseller_total INTEGER NOT NULL DEFAULT 0,
  reported_at    INTEGER,
  created_at     INTEGER NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Paket awal (sama seperti di Google Sheet lama). Bisa diubah dari panel admin.
INSERT INTO packages (name, price, sort_order, created_at) VALUES
  ('Paket 20k',   10000,  1, 0),
  ('Paket Hemat', 12500,  2, 0),
  ('Paket 1',     20000,  3, 0),
  ('Paket 2',     30000,  4, 0),
  ('Paket 3',     75000,  5, 0),
  ('Paket 4',     75000,  6, 0),
  ('Paket 5',     125000, 7, 0);

INSERT INTO settings (key, value) VALUES
  ('store_name', 'Rimuru Store'),
  ('announcement', ''),
  ('pricelist', ''),
  ('reseller_note', 'Reseller bebas menjual dengan harga 2x lipat atau lebih dari harga modal.');
