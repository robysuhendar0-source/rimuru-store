(() => {
  'use strict';

  // ======================= UTIL =======================
  const API = String(window.APP_CONFIG?.API_URL || '').replace(/\/+$/, '');
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const rp = (n) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  const wibFmt = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const fmt = (ts) => (ts ? wibFmt.format(new Date(ts)).replace(/\./g, ':') : '-');
  const icon = (name) => `<svg class="i"><use href="#i-${name}"/></svg>`;
  // Titik status stok: hijau aman, kuning tinggal sedikit, merah habis
  const stockDot = (n) => `<span class="dot${n <= 0 ? ' out' : n < 3 ? ' low' : ''}"></span>`;

  // Harga lama dari Google Apps Script, dipakai saat impor riwayat yang paketnya sudah tidak ada.
  const LEGACY_PRICES = {
    'Paket 20k': 10000, 'Paket Hemat': 12500, 'Paket 1': 20000, 'Paket 2': 30000, 'Paket 3': 75000, 'Paket 4': 75000, 'Paket 5': 125000,
    'Live Inject': 10000, 'Inject Currency': 10000, 'Inject NOS Single': 5000, 'Inject NOS All': 35000, 'Unlock Map Mountain': 10000, 'Unlock Map All': 15000,
    'Transfer Car': 10000, 'Unlock Printilan Profil': 40000, 'Unlock Printilan Plat': 40000, 'Unlock Printilan Livery': 40000,
    'Unlock Printilan All': 75000, 'Unlock Printilan': 40000, 'Inject Streetpass Only': 25000, 'Inject Streetpass Full': 35000,
  };

  const state = {
    token: localStorage.getItem('aw_token') || '',
    user: null,
    settings: {},
    packages: [],
    adminPackages: [],
    loaded: {},
  };

  async function api(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: { 'content-type': 'application/json', ...(state.token ? { authorization: 'Bearer ' + state.token } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error('Tidak bisa terhubung ke server. Cek koneksi internet.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.user) {
      logoutLocal();
      throw new Error(data.error || 'Sesi habis, silakan login ulang');
    }
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function toast(msg, type = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), type === 'err' ? 5000 : 3000);
  }

  async function busy(btn, fn) {
    if (!btn) return fn();
    const html = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = html; }
  }

  // Jalankan aksi, tampilkan error sebagai toast
  const run = (btn, fn) => busy(btn, fn).catch((e) => toast(e.message, 'err'));

  function openModal(html, { wide = false } = {}) {
    const card = $('#modalCard');
    card.className = 'modal-card' + (wide ? ' wide' : '');
    card.innerHTML = html;
    $('#modal').hidden = false;
    $$('[data-close]', card).forEach((b) => b.addEventListener('click', closeModal));
    return card;
  }
  function closeModal() { $('#modal').hidden = true; $('#modalCard').innerHTML = ''; }
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  function confirmModal(text, okLabel = 'Ya, lanjutkan') {
    return new Promise((resolve) => {
      const card = openModal(`<h2>Konfirmasi</h2><p class="prewrap">${esc(text)}</p>
        <div class="modal-actions"><button class="btn" data-close>Batal</button><button class="btn danger" id="cfOk">${esc(okLabel)}</button></div>`);
      $('#cfOk', card).onclick = () => { closeModal(); resolve(true); };
      $$('[data-close]', card).forEach((b) => b.addEventListener('click', () => resolve(false)));
    });
  }

  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    if (btn) { const t = btn.innerHTML; btn.innerHTML = `${icon('check')}Tersalin`; setTimeout(() => (btn.innerHTML = t), 1500); }
    else toast('Tersalin');
  }

  function pager(el, page, limit, total, onPage) {
    const pages = Math.max(1, Math.ceil(total / limit));
    el.innerHTML = total > limit
      ? `<button class="btn sm" ${page <= 1 ? 'disabled' : ''} data-p="${page - 1}">‹</button>
         <span>Hal ${page} / ${pages} · ${total} data</span>
         <button class="btn sm" ${page >= pages ? 'disabled' : ''} data-p="${page + 1}">›</button>`
      : (total ? `<span>${total} data</span>` : '');
    $$('[data-p]', el).forEach((b) => (b.onclick = () => onPage(+b.dataset.p)));
  }

  function debounce(fn, ms = 350) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  // Kompres gambar bukti transfer (maks 1280px, JPEG) supaya upload cepat
  function compressImage(file, max = 1280, quality = 0.8) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('File bukti harus berupa gambar'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Gagal membaca file'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Gambar tidak bisa dibaca'));
        img.onload = () => {
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function setStoreName(name) {
    $$('[data-store-name]').forEach((el) => (el.textContent = name || 'Store'));
    document.title = name || 'Store';
  }

  // ======================= LOGIN / SETUP =======================
  async function showLogin() {
    $('#appScreen').hidden = true;
    $('#loginScreen').hidden = false;
    if (!API) {
      $('#apiWarn').hidden = false;
      $('#apiWarn').textContent = 'API_URL belum diatur di config.js';
      return;
    }
    try {
      const pub = await api('/api/public');
      setStoreName(pub.storeName);
      $('#setupForm').hidden = !pub.needsSetup;
      $('#loginForm').hidden = pub.needsSetup;
      $('#loginSub').textContent = pub.needsSetup ? 'Setup awal' : 'Panel Reseller';
    } catch (e) {
      $('#apiWarn').hidden = false;
      $('#apiWarn').textContent = e.message;
    }
  }

  $('#loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run(e.submitter, async () => {
      const data = await api('/api/login', { method: 'POST', body: { username: $('#lgUser').value.trim(), password: $('#lgPass').value } });
      state.token = data.token;
      localStorage.setItem('aw_token', data.token);
      $('#lgPass').value = '';
      await startApp(true);
    });
  });

  $('#setupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    run(e.submitter, async () => {
      const r = await api('/api/setup', { method: 'POST', body: Object.fromEntries(f) });
      toast(r.message);
      $('#lgUser').value = f.get('username');
      e.target.reset();
      await showLogin();
    });
  });

  function logoutLocal() {
    state.token = '';
    state.user = null;
    state.loaded = {};
    localStorage.removeItem('aw_token');
    closeModal();
    $('#toasts').innerHTML = '';
    showLogin();
  }

  $('#btnLogout').onclick = async () => {
    if (!(await confirmModal('Keluar dari akun ini?', 'Keluar'))) return;
    api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
    logoutLocal();
  };

  $('#btnChangePass').onclick = () => {
    const card = openModal(`<h2>Ganti password</h2>
      <form id="cpForm">
        <div class="field"><label>Password lama</label><input name="oldPassword" type="password" required autocomplete="current-password"></div>
        <div class="field"><label>Password baru</label><input name="newPassword" type="password" required minlength="4" autocomplete="new-password"></div>
        <div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn primary">Simpan</button></div>
      </form>`);
    $('#cpForm', card).addEventListener('submit', (e) => {
      e.preventDefault();
      run(e.submitter, async () => {
        const r = await api('/api/change-password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        closeModal();
        toast(r.message);
      });
    });
  };

  // ======================= APP =======================
  async function startApp(fresh = false) {
    const data = await api('/api/bootstrap');
    state.user = data.user;
    state.settings = data.settings;
    state.packages = data.packages;
    setStoreName(data.settings.store_name);
    $('#loginScreen').hidden = true;
    $('#appScreen').hidden = false;
    $('#meName').textContent = data.user.username;
    const isAdmin = data.user.role === 'admin';
    $('#meRole').textContent = isAdmin ? 'Admin' : 'Reseller';
    $('#meRole').className = 'badge' + (isAdmin ? ' admin' : '');
    $('#tabs').hidden = false;
    $$('.tab[data-admin]').forEach((t) => (t.hidden = !isAdmin));
    $('#proofReq').textContent = isAdmin ? '(opsional untuk admin)' : '(wajib)';
    $('#injectProofReq').textContent = isAdmin ? '(opsional untuk admin)' : '(wajib)';
    $('#injectPrice').textContent = rp(data.injectPrice);
    renderMyStats(data.stats);
    renderGenPackages();
    switchTab('home', { load: false }); // data home sudah dimuat lewat bootstrap
    loadHistory(1);
    if (fresh && data.settings.announcement) showText('Pengumuman', data.settings.announcement, 'Mengerti');
  }

  function showText(title, text, okLabel = 'Tutup', copyable = false) {
    const card = openModal(`<h2>${esc(title)}</h2>
      <div class="notice prewrap">${esc(text || 'Belum ada isi.')}</div>
      <div class="modal-actions">${copyable && text ? `<button class="btn" id="txtCopy">${icon('copy')}Salin</button>` : ''}<button class="btn primary" data-close>${esc(okLabel)}</button></div>`);
    const c = $('#txtCopy', card);
    if (c) c.onclick = () => copy(text, c);
  }

  $('#btnPricelist').onclick = () => showText('Pricelist', state.settings.pricelist, 'Tutup', true);
  $('#btnAnnouncement').onclick = () => showText('Pengumuman', state.settings.announcement);
  $('#btnResellerNote').onclick = () => {
    const lines = state.packages.map((p) => `${p.name}: ${rp(p.price)}`).join('\n');
    showText('Harga modal', `${lines}\n\n${state.settings.reseller_note || ''}`.trim());
  };

  // ---------- tabs ----------
  const loaders = {
    home: () => refreshHome(),
    inject: () => loadInjectTab(),
    dashboard: () => loadDashboard(),
    stock: () => loadStockTab(),
    sales: () => loadSalesTab(),
    users: () => loadUsers(),
    packages: () => loadPackagesTab(),
    monthly: () => loadMonthly(),
    settings: () => loadSettings(),
  };

  function switchTab(name, { load = true } = {}) {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $$('.view').forEach((v) => (v.hidden = v.dataset.view !== name));
    if (load && loaders[name]) loaders[name]().catch((e) => toast(e.message, 'err'));
  }
  $$('.tab').forEach((t) => (t.onclick = () => switchTab(t.dataset.tab)));

  // ======================= HOME =======================
  function renderMyStats(s) {
    $('#stRevenue').textContent = rp(s.revenue);
    $('#stToday').textContent = s.sold_today;
    $('#stTodayRev').textContent = rp(s.revenue_today);
    $('#stTotal').textContent = s.total_sold;
  }

  function renderGenPackages() {
    const sel = $('#genPkg');
    const prev = sel.value;
    sel.innerHTML = state.packages.length
      ? state.packages.map((p) => `<option value="${p.id}" ${p.stock ? '' : 'disabled'}>${esc(p.name)} — ${rp(p.price)} (${p.stock ? `${p.stock} ready` : 'habis'})</option>`).join('')
      : '<option value="">Belum ada paket</option>';
    if (prev && state.packages.some((p) => String(p.id) === prev && p.stock)) sel.value = prev;
    else {
      const first = state.packages.find((p) => p.stock);
      if (first) sel.value = String(first.id);
    }
    renderGenStock();
  }

  function renderGenStock() {
    const p = state.packages.find((x) => String(x.id) === $('#genPkg').value);
    $('#genStock').innerHTML = p
      ? `${stockDot(p.stock)}${p.stock ? `${p.stock} akun ready${p.stock < 3 ? ', hampir habis' : ''}` : 'Stok habis'}`
      : '';
  }

  async function refreshHome() {
    const data = await api('/api/bootstrap');
    state.packages = data.packages;
    state.settings = data.settings;
    $('#injectPrice').textContent = rp(data.injectPrice);
    renderMyStats(data.stats);
    renderGenPackages();
  }

  let histPage = 1;
  async function loadHistory(page = histPage) {
    histPage = page;
    const q = encodeURIComponent($('#histSearch').value.trim());
    const r = await api(`/api/history?page=${page}&limit=20&q=${q}`);
    $('#histList').innerHTML = r.items.length
      ? r.items.map((h, i) => {
        const acc = `${h.email}|${h.password}`;
        const latest = page === 1 && i === 0 && !q;
        return `<div class="item ${latest ? 'hl' : ''}">
          <span class="pkg">${esc(h.package_name)}</span>
          <span class="acc">${esc(acc)}</span>
          <span class="when">${latest ? '<span class="new">Terbaru · </span>' : ''}${fmt(h.sold_at)}</span>
          <button class="btn sm" data-copy="${esc(acc)}">${icon('copy')}Salin</button>
        </div>`;
      }).join('')
      : '<div class="empty">Belum ada riwayat.</div>';
    $$('[data-copy]', $('#histList')).forEach((b) => (b.onclick = () => copy(b.dataset.copy, b)));
    pager($('#histPager'), r.page, r.limit, r.total, loadHistory);
  }
  $('#histSearch').addEventListener('input', debounce(() => loadHistory(1)));
  $('#genPkg').addEventListener('change', renderGenStock);

  $('#genForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run($('#btnGen'), async () => {
      const packageId = $('#genPkg').value;
      if (!packageId) throw new Error('Pilih paket dulu');
      const file = $('#genProof').files[0];
      if (!file && state.user.role !== 'admin') throw new Error('Upload bukti transfer dulu!');
      const proof = file ? await compressImage(file) : undefined;
      const { sale } = await api('/api/generate', { method: 'POST', body: { packageId, proof } });
      $('#genProof').value = '';
      const acc = `${sale.email}|${sale.password}`;
      const card = openModal(`<h2>Akun siap dikirim</h2>
        <div class="result-acc">
          <div class="meta">${esc(sale.package_name)} · ${rp(sale.price)} · ${esc(sale.time)} WIB</div>
          <div class="line"><span>Email</span><code>${esc(sale.email)}</code></div>
          <div class="line"><span>Password</span><code>${esc(sale.password)}</code></div>
        </div>
        <div class="modal-actions">
          <button class="btn ghost" data-close>Tutup</button>
          <button class="btn" id="resCopy2">Salin 2 baris</button>
          <button class="btn primary" id="resCopy">${icon('copy')}Salin email|password</button>
        </div>`);
      $('#resCopy', card).onclick = (ev) => copy(acc, ev.currentTarget);
      $('#resCopy2', card).onclick = (ev) => copy(`${sale.email}\n${sale.password}`, ev.currentTarget);
      refreshHome().catch(() => {});
      loadHistory(1).catch(() => {});
      state.loaded = {};
    });
  });

  // ======================= INJECT CURRENCY =======================
  let injectPage = 1;
  async function loadInjectTab() {
    $('#injectProofReq').textContent = state.user.role === 'admin' ? '(opsional untuk admin)' : '(wajib)';
    await loadInjectHistory(injectPage);
  }

  async function loadInjectHistory(page = injectPage) {
    injectPage = page;
    const r = await api(`/api/history?source=inject&page=${page}&limit=20`);
    const amounts = (h) => [
      h.inject_silver != null ? `Silver ${Number(h.inject_silver).toLocaleString('id-ID')}` : '',
      h.inject_gold != null ? `Gold ${Number(h.inject_gold).toLocaleString('id-ID')}` : '',
      h.inject_exp != null ? `EXP ${Number(h.inject_exp).toLocaleString('id-ID')}` : '',
    ].filter(Boolean).join(' · ');
    $('#injectHistory').innerHTML = r.items.length
      ? r.items.map((h) => {
        const acc = `${h.email}|${h.password}`;
        return `<div class="item">
          <span class="pkg">${esc(h.package_name)} · ${rp(h.price)}</span>
          <span class="acc">${esc(h.email)}${amounts(h) ? ` <span class="dim">· ${esc(amounts(h))}</span>` : ''}</span>
          <span class="when">${fmt(h.sold_at)}</span>
          <button class="btn sm" data-copy="${esc(acc)}">${icon('copy')}Salin</button>
        </div>`;
      }).join('')
      : '<div class="empty">Belum ada riwayat inject.</div>';
    $$('[data-copy]', $('#injectHistory')).forEach((b) => (b.onclick = () => copy(b.dataset.copy, b)));
    pager($('#injectPager'), r.page, r.limit, r.total, loadInjectHistory);
  }

  $('#injectForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run($('#btnInject'), async () => {
      const body = {
        email: $('#injectEmail').value.trim(),
        password: $('#injectPass').value,
        silver: $('#injectSilver').value,
        gold: $('#injectGold').value,
        exp: $('#injectExp').value,
      };
      if (body.silver === '' && body.gold === '' && body.exp === '') throw new Error('Isi minimal salah satu: Silver, Gold, atau EXP');
      const file = $('#injectProof').files[0];
      if (!file && state.user.role !== 'admin') throw new Error('Upload bukti transfer dulu!');
      if (file) body.proof = await compressImage(file);
      const { sale } = await api('/api/inject', { method: 'POST', body });
      $('#injectForm').reset();
      const lines = [
        sale.inject_silver != null ? ['Silver', Number(sale.inject_silver).toLocaleString('id-ID')] : null,
        sale.inject_gold != null ? ['Gold', Number(sale.inject_gold).toLocaleString('id-ID')] : null,
        sale.inject_exp != null ? ['EXP', Number(sale.inject_exp).toLocaleString('id-ID')] : null,
      ].filter(Boolean);
      openModal(`<h2>Inject currency berhasil</h2>
        <div class="result-acc">
          <div class="meta">${esc(sale.package_name)} · ${rp(sale.price)} · ${esc(sale.time)} WIB</div>
          <div class="line"><span>Target</span><code>${esc(sale.email)}</code></div>
          ${lines.map(([k, v]) => `<div class="line"><span>${k}</span><code>${esc(v)}</code></div>`).join('')}
        </div>
        <div class="modal-actions"><button class="btn primary" data-close>Tutup</button></div>`);
      refreshHome().catch(() => {});
      loadHistory(1).catch(() => {});
      loadInjectHistory(1).catch(() => {});
      state.loaded = {};
    });
  });

  // ======================= ADMIN: DASHBOARD =======================
  let chart;
  async function loadDashboard() {
    const from = $('#dashFrom').value;
    const to = $('#dashTo').value;
    const [s, pkgs] = await Promise.all([
      api(`/api/admin/stats?from=${from}&to=${to}`),
      api('/api/admin/packages'),
    ]);
    state.adminPackages = pkgs;
    const range = from || to ? `${from || '…'} s/d ${to || '…'}` : 'Semua waktu';
    $('#dashStats').innerHTML = [
      ['Omset', rp(s.revenue), range],
      ['Terjual', `${s.sold} akun`, range],
      ['Omset admin', rp(s.admin_revenue), `Reseller ${rp(s.reseller_revenue)}`],
      ['Hari ini', `${s.today.sold} akun`, rp(s.today.revenue)],
    ].map(([k, v, sub]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${esc(sub)}</div></div>`).join('');

    const total = pkgs.reduce((a, p) => a + p.stock, 0);
    $('#dashStock').innerHTML = `<div class="stock-list">${pkgs.map((p) => `
      <div class="r"><span class="n">${stockDot(p.stock)}${esc(p.name)}${p.active ? '' : ' <span class="badge">nonaktif</span>'}</span><b>${p.stock}</b></div>`).join('')}
      <div class="r total"><span>Total stok</span><b>${total}</b></div></div>`;

    $('#dashUsers').innerHTML = s.byUser.length
      ? s.byUser.map((u) => `<tr><td><b>${esc(u.user)}</b> ${u.role === 'admin' ? '<span class="badge admin">admin</span>' : ''}</td>
          <td class="right">${u.sold}</td><td class="right">${rp(u.revenue)}</td><td class="nowrap dim">${fmt(u.last_sale)}</td>
          <td class="right"><button class="btn sm" data-user="${esc(u.user)}">Detail</button></td></tr>`).join('')
      : '<tr><td colspan="5" class="empty">Belum ada penjualan.</td></tr>';
    $$('[data-user]', $('#dashUsers')).forEach((b) => (b.onclick = () => userDetail(b.dataset.user)));

    if (window.Chart) {
      if (chart) chart.destroy();
      chart = new Chart($('#dashChart'), {
        type: 'bar',
        // Paket terlaris memakai aksen, sisanya netral
        data: { labels: s.byPackage.map((p) => p.package_name), datasets: [{ data: s.byPackage.map((p) => p.sold), backgroundColor: s.byPackage.map((p) => (p.sold === Math.max(...s.byPackage.map((x) => x.sold)) ? '#f2b544' : '#3a3a3e')), hoverBackgroundColor: s.byPackage.map((p) => (p.sold === Math.max(...s.byPackage.map((x) => x.sold)) ? '#f6c15e' : '#4a4a4f')), borderRadius: 4, maxBarThickness: 56 }] },
        options: {
          maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { backgroundColor: '#232325', borderColor: 'rgba(237,237,237,.14)', borderWidth: 1, titleColor: '#ededed', bodyColor: '#a1a1a6', padding: 8, cornerRadius: 6, displayColors: false, titleFont: { family: 'Geist', weight: 500 }, bodyFont: { family: 'Geist Mono' } } },
          scales: {
            x: { ticks: { color: '#85858b', font: { family: 'Geist', size: 12 } }, grid: { display: false }, border: { color: 'rgba(237,237,237,.14)' } },
            y: { beginAtZero: true, ticks: { color: '#85858b', precision: 0, font: { family: 'Geist Mono', size: 11 } }, grid: { color: 'rgba(237,237,237,.06)' }, border: { display: false } },
          },
        },
      });
    }
  }
  $('#dashApply').onclick = () => loadDashboard().catch((e) => toast(e.message, 'err'));
  $('#dashReset').onclick = () => { $('#dashFrom').value = ''; $('#dashTo').value = ''; loadDashboard().catch((e) => toast(e.message, 'err')); };

  async function userDetail(username) {
    const from = $('#dashFrom').value;
    const to = $('#dashTo').value;
    const r = await api(`/api/admin/sales?user=${encodeURIComponent(username)}&from=${from}&to=${to}&limit=500`);
    const byPkg = {};
    r.items.forEach((x) => { byPkg[x.package_name] = (byPkg[x.package_name] || 0) + 1; });
    openModal(`<h2>${esc(username)}</h2>
      <div class="stat-split" style="margin-top:0;padding-top:0;border-top:0"><div class="stat"><div class="k">Terjual</div><div class="v">${r.total}</div></div><div class="stat"><div class="k">Omset</div><div class="v">${rp(r.revenue)}</div></div></div>
      <div class="row small" style="margin:12px 0">${Object.entries(byPkg).map(([k, v]) => `<span class="badge">${esc(k)}: ${v}</span>`).join(' ')}</div>
      <div class="table-wrap" style="max-height:340px"><table><thead><tr><th>Waktu</th><th>Paket</th><th>Akun</th><th class="right">Harga</th></tr></thead><tbody>
      ${r.items.map((x) => `<tr><td class="nowrap">${fmt(x.sold_at)}</td><td>${esc(x.package_name)}</td><td class="mono tiny">${esc(x.email)}</td><td class="right">${rp(x.price)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Kosong</td></tr>'}
      </tbody></table></div>
      ${r.total > r.items.length ? `<p class="tiny dim">Menampilkan ${r.items.length} transaksi terbaru dari ${r.total}.</p>` : ''}
      <div class="modal-actions"><button class="btn primary" data-close>Tutup</button></div>`, { wide: true });
  }

  // ======================= ADMIN: STOK =======================
  async function ensureAdminPackages(force = false) {
    if (force || !state.adminPackages.length) state.adminPackages = await api('/api/admin/packages');
    return state.adminPackages;
  }

  function pkgOptions(pkgs, { all = false, byName = false } = {}) {
    return (all ? `<option value="">Semua paket</option>` : '') +
      pkgs.map((p) => `<option value="${esc(byName ? p.name : p.id)}">${esc(p.name)} (${p.stock})${p.active ? '' : ' – nonaktif'}</option>`).join('');
  }

  let stockPage = 1;
  async function loadStockTab() {
    const pkgs = await ensureAdminPackages(true);
    const addSel = $('#addStockPkg');
    const keepAdd = addSel.value;
    addSel.innerHTML = pkgOptions(pkgs);
    if (keepAdd) addSel.value = keepAdd;
    const fSel = $('#stockFilterPkg');
    const keepF = fSel.value;
    fSel.innerHTML = pkgOptions(pkgs, { all: true });
    fSel.value = keepF;
    await loadStock(stockPage);
  }

  async function loadStock(page = 1) {
    stockPage = page;
    const pkg = $('#stockFilterPkg').value;
    const q = encodeURIComponent($('#stockSearch').value.trim());
    const r = await api(`/api/admin/stock?package=${pkg}&q=${q}&page=${page}&limit=50`);
    $('#stockAll').checked = false;
    $('#stockBody').innerHTML = r.items.length
      ? r.items.map((a) => `<tr data-id="${a.id}">
          <td><input type="checkbox" class="stockSel" value="${a.id}"></td>
          <td class="nowrap">${esc(a.package_name)}</td>
          <td class="mono">${esc(a.email)}</td><td class="mono">${esc(a.password)}</td>
          <td class="tiny dim">${esc(a.note || '')}</td><td class="nowrap tiny dim">${fmt(a.created_at)}</td>
          <td class="right nowrap"><button class="btn sm" data-edit="${a.id}">Edit</button><button class="btn sm danger" data-del="${a.id}">Hapus</button></td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="empty">Stok kosong.</td></tr>';
    const items = Object.fromEntries(r.items.map((a) => [a.id, a]));
    $$('[data-edit]', $('#stockBody')).forEach((b) => (b.onclick = () => editStock(items[b.dataset.edit])));
    $$('[data-del]', $('#stockBody')).forEach((b) => (b.onclick = () => deleteStock([b.dataset.del])));
    $$('.stockSel').forEach((c) => (c.onchange = updateStockSel));
    updateStockSel();
    pager($('#stockPager'), r.page, r.limit, r.total, loadStock);
  }

  function updateStockSel() {
    const n = $$('.stockSel:checked').length;
    $('#stockDeleteSel').disabled = !n;
    $('#stockDeleteSel').textContent = n ? `Hapus terpilih (${n})` : 'Hapus terpilih';
  }
  $('#stockAll').onchange = (e) => { $$('.stockSel').forEach((c) => (c.checked = e.target.checked)); updateStockSel(); };
  $('#stockFilterPkg').onchange = () => loadStock(1).catch((e) => toast(e.message, 'err'));
  $('#stockSearch').addEventListener('input', debounce(() => loadStock(1).catch((e) => toast(e.message, 'err'))));
  $('#stockDeleteSel').onclick = () => deleteStock($$('.stockSel:checked').map((c) => c.value));

  async function deleteStock(ids) {
    if (!(await confirmModal(`Hapus ${ids.length} akun dari stok? Tindakan ini tidak bisa dibatalkan.`, 'Hapus'))) return;
    run(null, async () => {
      const r = await api('/api/admin/stock/delete', { method: 'POST', body: { ids } });
      toast(`${r.deleted} akun dihapus`);
      await loadStockTab();
    });
  }

  function editStock(a) {
    const card = openModal(`<h2>Edit akun stok</h2>
      <form id="esForm">
        <div class="field"><label>Paket</label><select name="package_id">${pkgOptions(state.adminPackages)}</select></div>
        <div class="field"><label>Email</label><input name="email" value="${esc(a.email)}" required></div>
        <div class="field"><label>Password</label><input name="password" value="${esc(a.password)}" required></div>
        <div class="field"><label>Catatan</label><input name="note" value="${esc(a.note || '')}"></div>
        <div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn primary">Simpan</button></div>
      </form>`);
    $('[name=package_id]', card).value = a.package_id;
    $('#esForm', card).addEventListener('submit', (e) => {
      e.preventDefault();
      run(e.submitter, async () => {
        await api(`/api/admin/stock/${a.id}`, { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
        closeModal();
        toast('Akun diperbarui');
        await loadStockTab();
      });
    });
  }

  $('#addStockForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run(e.submitter, async () => {
      const r = await api('/api/admin/stock', { method: 'POST', body: { packageId: $('#addStockPkg').value, text: $('#addStockText').value } });
      const notes = [
        r.duplicates ? `${r.duplicates} dilewati (sudah ada/dobel)` : '',
        r.invalid ? `${r.invalid} baris format salah` : '',
        r.alreadySold ? `${r.alreadySold} email pernah terjual` : '',
      ].filter(Boolean).join(', ');
      toast(`${r.added} akun masuk ke ${r.package}${notes ? ' • ' + notes : ''}`, r.added ? 'ok' : 'err');
      if (r.added) $('#addStockText').value = '';
      await loadStockTab();
    });
  });

  // ======================= ADMIN: PENJUALAN =======================
  let salesPage = 1;
  function salesQuery() {
    const p = new URLSearchParams({
      from: $('#salesFrom').value, to: $('#salesTo').value, user: $('#salesUser').value,
      package: $('#salesPkg').value, q: $('#salesQ').value.trim(),
    });
    return p.toString();
  }

  async function loadSalesTab() {
    const [users, pkgs] = await Promise.all([api('/api/admin/users'), ensureAdminPackages(true)]);
    const uSel = $('#salesUser');
    const keepU = uSel.value;
    uSel.innerHTML = '<option value="">Semua user</option>' + users.map((u) => `<option>${esc(u.username)}</option>`).join('');
    uSel.value = keepU;
    const pSel = $('#salesPkg');
    const keepP = pSel.value;
    pSel.innerHTML = pkgOptions(pkgs, { all: true, byName: true }).replace(/ \(\d+\)/g, '') + '<option value="Inject Currency">Inject Currency</option>';
    pSel.value = keepP;
    await loadSales(salesPage);
  }

  async function loadSales(page = 1) {
    salesPage = page;
    const r = await api(`/api/admin/sales?${salesQuery()}&page=${page}&limit=50`);
    $('#salesSummary').innerHTML = `<span><b>${r.total}</b> transaksi</span><span>Omset <b>${rp(r.revenue)}</b></span>`;
    $('#salesBody').innerHTML = r.items.length
      ? r.items.map((x) => `<tr>
          <td class="nowrap">${fmt(x.sold_at)}</td>
          <td>${esc(x.buyer)} ${x.role === 'admin' ? '<span class="badge admin">admin</span>' : ''}${x.source !== 'web' ? ` <span class="tiny dim">${esc(x.source)}</span>` : ''}</td>
          <td class="nowrap">${esc(x.package_name)}${x.source === 'inject' ? `<div class="tiny dim">${[x.inject_silver != null ? 'Silver ' + Number(x.inject_silver).toLocaleString('id-ID') : '', x.inject_gold != null ? 'Gold ' + Number(x.inject_gold).toLocaleString('id-ID') : '', x.inject_exp != null ? 'EXP ' + Number(x.inject_exp).toLocaleString('id-ID') : ''].filter(Boolean).join(' · ')}</div>` : ''}</td>
          <td class="mono">${esc(x.email)}</td><td class="mono">${esc(x.password)}</td>
          <td class="right nowrap">${rp(x.price)}</td>
          <td class="right nowrap">
            <button class="btn sm" data-copy="${esc(x.email + '|' + x.password)}">Salin</button>
            ${x.source === 'inject' ? '' : `<button class="btn sm" data-restore="${x.id}" title="Batalkan penjualan & kembalikan akun ke stok">${icon('undo')}Stok</button>`}
            <button class="btn sm danger" data-del="${x.id}">Hapus</button>
          </td></tr>`).join('')
      : '<tr><td colspan="7" class="empty">Tidak ada transaksi.</td></tr>';
    $$('[data-copy]', $('#salesBody')).forEach((b) => (b.onclick = () => copy(b.dataset.copy, b)));
    $$('[data-restore]', $('#salesBody')).forEach((b) => (b.onclick = async () => {
      if (!(await confirmModal('Batalkan penjualan ini dan kembalikan akunnya ke stok? Omset transaksi ini ikut hilang.', 'Kembalikan'))) return;
      run(null, async () => { await api(`/api/admin/sales/${b.dataset.restore}/restore`, { method: 'POST', body: {} }); toast('Akun dikembalikan ke stok'); await loadSales(salesPage); });
    }));
    $$('[data-del]', $('#salesBody')).forEach((b) => (b.onclick = async () => {
      if (!(await confirmModal('Hapus transaksi ini dari riwayat? Akun TIDAK dikembalikan ke stok.', 'Hapus'))) return;
      run(null, async () => { await api(`/api/admin/sales/${b.dataset.del}`, { method: 'DELETE' }); toast('Transaksi dihapus'); await loadSales(salesPage); });
    }));
    pager($('#salesPager'), r.page, r.limit, r.total, loadSales);
  }
  $('#salesApply').onclick = () => loadSales(1).catch((e) => toast(e.message, 'err'));
  $('#salesReset').onclick = () => {
    ['#salesFrom', '#salesTo', '#salesUser', '#salesPkg', '#salesQ'].forEach((s) => ($(s).value = ''));
    loadSales(1).catch((e) => toast(e.message, 'err'));
  };
  $('#salesQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSales(1).catch((er) => toast(er.message, 'err')); });

  $('#salesExport').onclick = (e) => run(e.currentTarget, async () => {
    const r = await api(`/api/admin/sales?${salesQuery()}&limit=all`);
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [['waktu_wib', 'user', 'role', 'paket', 'email', 'password', 'harga', 'sumber'].join(',')]
      .concat(r.items.map((x) => [fmt(x.sold_at), x.buyer, x.role, x.package_name, x.email, x.password, x.price, x.source].map(cell).join(',')))
      .join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = `penjualan_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // ======================= ADMIN: USER =======================
  async function loadUsers() {
    const users = await api('/api/admin/users');
    $('#usersBody').innerHTML = users.map((u) => {
      const self = u.username.toLowerCase() === state.user.username.toLowerCase();
      return `<tr>
        <td><b>${esc(u.username)}</b>${self ? ' <span class="tiny dim">(kamu)</span>' : ''}</td>
        <td><span class="badge ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? 'Admin' : 'Reseller'}</span></td>
        <td><span class="badge ${u.active ? 'ok' : 'bad'}">${u.active ? 'Aktif' : 'Diblokir'}</span></td>
        <td class="right">${u.sold}</td><td class="right">${rp(u.revenue)}</td>
        <td class="right nowrap">
          <button class="btn sm" data-act="pass" data-id="${u.id}">Reset password</button>
          ${self ? '' : `<button class="btn sm" data-act="role" data-id="${u.id}" data-v="${u.role === 'admin' ? 'user' : 'admin'}">${u.role === 'admin' ? 'Jadikan reseller' : 'Jadikan admin'}</button>
          <button class="btn sm" data-act="active" data-id="${u.id}" data-v="${u.active ? 0 : 1}">${u.active ? 'Blokir' : 'Aktifkan'}</button>
          <button class="btn sm danger" data-act="del" data-id="${u.id}" data-name="${esc(u.username)}">Hapus</button>`}
        </td></tr>`;
    }).join('');
    $$('[data-act]', $('#usersBody')).forEach((b) => (b.onclick = () => userAction(b)));
  }

  async function userAction(b) {
    const { act, id, v, name } = b.dataset;
    if (act === 'pass') {
      const card = openModal(`<h2>Reset password</h2><form id="rpForm">
        <div class="field"><label>Password baru</label><input name="password" required minlength="4"></div>
        <p class="tiny dim">User akan otomatis logout dari semua perangkat.</p>
        <div class="modal-actions"><button type="button" class="btn" data-close>Batal</button><button class="btn primary">Simpan</button></div></form>`);
      $('#rpForm', card).addEventListener('submit', (e) => {
        e.preventDefault();
        run(e.submitter, async () => {
          await api(`/api/admin/users/${id}`, { method: 'PUT', body: { password: new FormData(e.target).get('password') } });
          closeModal(); toast('Password diganti');
        });
      });
      return;
    }
    if (act === 'del') {
      if (!(await confirmModal(`Hapus user "${name}"? Riwayat penjualannya tetap tersimpan.`, 'Hapus'))) return;
      return run(null, async () => { await api(`/api/admin/users/${id}`, { method: 'DELETE' }); toast('User dihapus'); await loadUsers(); });
    }
    const body = act === 'role' ? { role: v } : { active: v === '1' };
    run(b, async () => { await api(`/api/admin/users/${id}`, { method: 'PUT', body }); toast('User diperbarui'); await loadUsers(); });
  }

  $('#addUserForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run(e.submitter, async () => {
      const u = await api('/api/admin/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast(`User ${u.username} dibuat`);
      e.target.reset();
      await loadUsers();
    });
  });

  // ======================= ADMIN: PAKET =======================
  async function loadPackagesTab() {
    const pkgs = await ensureAdminPackages(true);
    $('#pkgBody').innerHTML = pkgs.map((p) => `<tr data-id="${p.id}">
        <td><input type="number" name="sort_order" value="${p.sort_order}" style="width:70px;padding:6px 8px"></td>
        <td><input name="name" value="${esc(p.name)}" style="min-width:150px;padding:6px 8px"></td>
        <td><input type="number" min="0" name="price" value="${p.price}" style="width:120px;padding:6px 8px"></td>
        <td><input type="number" min="0" name="price_admin" value="${p.price_admin ?? ''}" placeholder="${p.price * 2} (2x)" style="width:130px;padding:6px 8px"></td>
        <td><span class="stock-cell">${stockDot(p.stock)}${p.stock}</span></td>
        <td><input type="checkbox" name="active" ${p.active ? 'checked' : ''}></td>
        <td class="right nowrap"><button class="btn sm" data-save>Simpan</button><button class="btn sm danger" data-del>Hapus</button></td>
      </tr>`).join('') || '<tr><td colspan="7" class="empty">Belum ada paket.</td></tr>';
    $$('#pkgBody tr[data-id]').forEach((tr) => {
      const id = tr.dataset.id;
      $('[data-save]', tr).onclick = (e) => run(e.currentTarget, async () => {
        const body = {
          sort_order: $('[name=sort_order]', tr).value, name: $('[name=name]', tr).value, price: $('[name=price]', tr).value,
          price_admin: $('[name=price_admin]', tr).value, active: $('[name=active]', tr).checked,
        };
        await api(`/api/admin/packages/${id}`, { method: 'PUT', body });
        toast('Paket disimpan');
        await loadPackagesTab();
      });
      $('[data-del]', tr).onclick = async () => {
        if (!(await confirmModal('Hapus paket ini? Paket yang masih punya stok tidak bisa dihapus (nonaktifkan saja).', 'Hapus'))) return;
        run(null, async () => { await api(`/api/admin/packages/${id}`, { method: 'DELETE' }); toast('Paket dihapus'); await loadPackagesTab(); });
      };
    });
    refreshHome().catch(() => {});
  }

  $('#addPkgForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run(e.submitter, async () => {
      await api('/api/admin/packages', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast('Paket ditambahkan');
      e.target.reset();
      await loadPackagesTab();
    });
  });

  // ======================= ADMIN: OMSET BULANAN =======================
  async function loadMonthly() {
    const rows = await api('/api/admin/monthly');
    $('#monthlyBody').innerHTML = rows.length
      ? rows.map((m) => `<tr>
          <td><b>${esc(m.label)}</b>${m.source === 'rekap' ? ' <span class="tiny dim">(rekap lama)</span>' : ''}</td>
          <td class="right">${m.count}</td><td class="right">${rp(m.admin_total)}</td><td class="right">${rp(m.reseller_total)}</td>
          <td class="right"><b>${rp(m.total)}</b></td>
          <td class="tiny dim">${m.reported_at ? 'Terkirim ' + fmt(m.reported_at) : '-'}</td>
          <td class="right">${m.source === 'live' ? `<button class="btn sm" data-send="${m.period}">Kirim ke Telegram</button>` : ''}</td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="empty">Belum ada data.</td></tr>';
    $$('[data-send]', $('#monthlyBody')).forEach((b) => (b.onclick = () => run(b, async () => {
      const r = await api('/api/admin/monthly/send', { method: 'POST', body: { period: b.dataset.send } });
      toast(r.sent ? 'Laporan terkirim ke Telegram' : 'Rekap disimpan, tapi gagal kirim ke Telegram (cek pengaturan bot)', r.sent ? 'ok' : 'err');
      await loadMonthly();
    })));
  }

  // ======================= ADMIN: PENGATURAN =======================
  async function loadSettings() {
    const f = $('#settingsForm');
    const els = [...f.elements];
    els.forEach((el) => (el.disabled = true)); // kunci form selama memuat supaya ketikan tidak tertimpa
    try {
      const s = await api('/api/admin/settings');
      for (const k of Object.keys(s)) if (f.elements[k]) f.elements[k].value = s[k];
    } finally {
      els.forEach((el) => (el.disabled = false));
    }
    loadTgStatus();
  }

  async function loadTgStatus() {
    const el = $('#tgStatus');
    try {
      const t = await api('/api/admin/telegram');
      const hook = t.webhook?.url ? `<span class="badge ok">terpasang</span>${t.webhook.last_error_message ? ` · error terakhir: ${esc(t.webhook.last_error_message)}` : ''}` : '<span class="badge bad">belum dipasang</span>';
      el.innerHTML = `Bot admin: <b>${t.adminBot ? '@' + esc(t.adminBot) : '— (TG_ADMIN_BOT_TOKEN kosong)'}</b><br>
        Bot notifikasi: <b>${t.notifBot ? '@' + esc(t.notifBot) : '—'}</b><br>
        ID admin terdaftar: <b>${t.adminIds}</b> · Chat notifikasi: <b>${t.notifChat ? 'ada' : 'belum'}</b><br>
        Webhook: ${hook}`;
    } catch (e) {
      el.textContent = e.message;
    }
  }

  $('#settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    run(e.submitter, async () => {
      const s = await api('/api/admin/settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
      state.settings = s;
      setStoreName(s.store_name);
      toast('Pengaturan disimpan');
    });
  });

  $('#btnTgSetup').onclick = (e) => run(e.currentTarget, async () => {
    const r = await api('/api/admin/telegram/setup', { method: 'POST', body: {} });
    toast(r.ok ? 'Webhook bot terpasang. Coba kirim /menu ke bot.' : 'Gagal: ' + (r.message || 'cek token'), r.ok ? 'ok' : 'err');
    loadTgStatus();
  });

  // ---------- Impor CSV ----------
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cur = '';
    let q = false;
    text = text.replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); rows.push(row); row = []; cur = '';
      } else cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }

  function parseTs(v) {
    const s = String(v || '').trim();
    if (/^\d{10,}$/.test(s)) return Number(s.length === 10 ? s + '000' : s);
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s); // dd/MM/yyyy HH:mm:ss (WIB)
    if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0) - 7, +(m[5] || 0), +(m[6] || 0));
    const d = Date.parse(s);
    return Number.isNaN(d) ? 0 : d;
  }

  const MAPPERS = {
    users: (r) => ({ username: r[0], hash: r[1] }),
    accounts: (r) => ({ package: r[0], email: r[1], password: r[2], status: r[3] || 'READY' }),
    sold: (r) => ({ package: r[0], email: r[1], password: r[2], buyer: r[4], ts: parseTs(r[5]) }),
    monthly: (r) => ({ label: r[0], total: r[1], count: r[2] }),
  };

  $('#importForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const type = f.get('type');
    const file = f.get('file');
    const log = $('#importLog');
    run(e.submitter, async () => {
      if (!file || !file.size) throw new Error('Pilih file CSV');
      const rows = parseCsv(await file.text()).slice(1).map(MAPPERS[type]); // baris 1 = header
      if (!rows.length) throw new Error('File kosong');
      let imported = 0;
      let skipped = 0;
      log.textContent = `Mengimpor ${rows.length} baris…`;
      for (let i = 0; i < rows.length; i += 400) {
        const r = await api('/api/admin/import', {
          method: 'POST',
          body: { type, rows: rows.slice(i, i + 400), options: { adminName: f.get('adminName'), prices: LEGACY_PRICES } },
        });
        imported += r.imported;
        skipped += r.skipped;
        log.textContent = `Proses ${Math.min(i + 400, rows.length)}/${rows.length} • masuk ${imported} • dilewati ${skipped}`;
      }
      log.textContent += '\nSelesai';
      toast(`Impor selesai: ${imported} masuk, ${skipped} dilewati`);
      e.target.elements.file.value = '';
      state.adminPackages = [];
      refreshHome().catch(() => {});
    });
  });

  // ======================= START =======================
  (async () => {
    if (state.token) {
      try { await startApp(false); return; } catch { localStorage.removeItem('aw_token'); state.token = ''; }
    }
    showLogin();
  })();
})();
