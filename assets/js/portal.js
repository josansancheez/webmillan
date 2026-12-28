/**
 * Portal de Clientes — Lógica de Autenticación y CRUD
 * Millán Chiclana (Millán Servicios Montajes e Interiorismos S.L.)
 *
 * Conecta con api/portal.php (PHP + SQLite). Si la página se abre sin servidor PHP
 * (por ejemplo file:// o hosting estático), activa automáticamente un motor localStorage
 * equivalente para que el portal funcione siempre sin bloqueos.
 */
(function () {
  'use strict';

  const API_URL = 'api/portal.php';
  const LS_USERS_KEY = 'millan_portal_users_v1';
  const LS_RECORDS_KEY = 'millan_portal_records_v1';
  const LS_SESSION_KEY = 'millan_portal_session_v1';

  const state = {
    mode: 'php', // 'php' | 'local'
    user: null,
    records: [],
    stats: { total: 0, in_progress: 0, delivered: 0, total_euros: 0 },
    editingId: null,
    deletingId: null,
    viewingRecord: null,
  };

  // --------------------------------------------------------------------------
  // Utilidades de formato y seguridad HTML
  // --------------------------------------------------------------------------
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatEuros(amount) {
    const num = Number(amount) || 0;
    return num.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
  }

  function formatDate(dateStr) {
    if (!dateStr) return 'Sin definir';
    const parts = String(dateStr).split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateStr;
  }

  function statusBadgeClasses(status) {
    switch (status) {
      case 'Entregado':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'Listo para recoger':
        return 'bg-sky-50 text-sky-800 border-sky-200';
      case 'En preparación':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'Pendiente':
        return 'bg-orange-50 text-orange-800 border-orange-200';
      default:
        return 'bg-zinc-100 text-zinc-700 border-zinc-200';
    }
  }

  function showToast(message, type = 'success') {
    const container = document.getElementById('portal-toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    const bg = type === 'error'
      ? 'bg-red-600 text-white border-red-700'
      : 'bg-[#111111] text-white border-[#27272A]';
    toast.className = `pointer-events-auto px-4 py-3 rounded-2xl border shadow-xl text-xs sm:text-sm font-bold flex items-center justify-between gap-3 transition-all duration-300 ${bg}`;
    toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(() => toast.remove(), 300);
    }, 3200);
  }

  // --------------------------------------------------------------------------
  // Motor de respaldo localStorage (solo si no hay servidor PHP disponible)
  // --------------------------------------------------------------------------
  const localEngine = {
    seed() {
      if (!localStorage.getItem(LS_USERS_KEY)) {
        const users = [
          {
            id: 1,
            name: 'Carlos Mendoza',
            company: 'Reformas Bahía S.L.',
            phone: '654 321 987',
            email: 'cliente@millanchiclana.com',
            password: 'Millan2026!',
            role: 'cliente',
          },
          {
            id: 2,
            name: 'Equipo Millán Chiclana',
            company: 'Millán Servicios Montajes e Interiorismos S.L.',
            phone: '956 53 61 04',
            email: 'admin@millanchiclana.com',
            password: 'Admin2026!',
            role: 'admin',
          },
        ];
        localStorage.setItem(LS_USERS_KEY, JSON.stringify(users));
      }

      if (!localStorage.getItem(LS_RECORDS_KEY)) {
        const today = new Date();
        const addDays = (d) => {
          const dt = new Date(today);
          dt.setDate(dt.getDate() + d);
          return dt.toISOString().slice(0, 10);
        };
        const records = [
          {
            id: 1,
            user_id: 1,
            reference: 'MC-2026-001',
            title: 'Reforma Baño Principal — Villa Sancti Petri',
            category: 'Presupuesto Exposición',
            sede: 'Sede Exposición (N23)',
            status: 'En preparación',
            address: 'Urb. Novo Sancti Petri, Parcela 14, Chiclana',
            materials: 'Porcelánico rectificado 60x120 efecto piedra (42 m²), plato de ducha resina 160x80 blanco mate, mampara fija perfil negro, grifería empotrada termostática.',
            estimated_amount: 3480.5,
            target_date: addDays(5),
            notes: 'Cliente confirma acabado mate. Avisar 24h antes para descarga en puerta.',
            updated_at: new Date().toISOString(),
          },
          {
            id: 2,
            user_id: 1,
            reference: 'MC-2026-002',
            title: 'Suministro Obra Gruesa y Morteros — Chalet La Barrosa',
            category: 'Pedido Almacén',
            sede: 'Sede Almacén (N16)',
            status: 'Listo para recoger',
            address: 'Camino de la Laguna 28, Chiclana de la Frontera',
            materials: '40 sacos cemento cola C2TE S1, 2 palets ladrillo hueco doble, 2 big-bag arena lavada, 15 sacos mortero monocapa blanco, malla fibra de vidrio.',
            estimated_amount: 1245,
            target_date: addDays(1),
            notes: 'Recogida con camión pluma a primera hora (08:00h) en Nave N16.',
            updated_at: new Date().toISOString(),
          },
          {
            id: 3,
            user_id: 1,
            reference: 'MC-2026-003',
            title: 'Insertable de Leña Salón — Casa Centro Chiclana',
            category: 'Chimenea y Estufa',
            sede: 'Sede Exposición (N23)',
            status: 'Pendiente',
            address: 'C/ La Vega 12, 11130 Chiclana de la Frontera',
            materials: 'Casete insertable de leña 80 cm doble combustión, kit tubería inoxidable doble pared 6m, rejillas de convección blancas y sombrero anti-viento.',
            estimated_amount: 2190,
            target_date: addDays(12),
            notes: 'Pendiente de validar altura exacta del tiro con el instalador.',
            updated_at: new Date().toISOString(),
          },
          {
            id: 4,
            user_id: 1,
            reference: 'MC-2026-004',
            title: 'Pavimento Exterior Antideslizante — Piscina Conil',
            category: 'Reforma Integral',
            sede: 'Ambas Sedes',
            status: 'Entregado',
            address: 'Urb. Fuente del Gallo, Conil de la Frontera',
            materials: 'Pavimento porcelánico C3 antideslizante imitación madera (65 m²), coronación piscina, cemento cola flexible exterior y junta epoxi.',
            estimated_amount: 4120,
            target_date: addDays(-4),
            notes: 'Entregado completo y firmado por encargado de obra.',
            updated_at: new Date().toISOString(),
          },
        ];
        localStorage.setItem(LS_RECORDS_KEY, JSON.stringify(records));
      }
    },

    getUsers() {
      this.seed();
      return JSON.parse(localStorage.getItem(LS_USERS_KEY) || '[]');
    },
    saveUsers(users) {
      localStorage.setItem(LS_USERS_KEY, JSON.stringify(users));
    },
    getRecords() {
      this.seed();
      return JSON.parse(localStorage.getItem(LS_RECORDS_KEY) || '[]');
    },
    saveRecords(records) {
      localStorage.setItem(LS_RECORDS_KEY, JSON.stringify(records));
    },
    getCurrentUser() {
      const id = Number(localStorage.getItem(LS_SESSION_KEY) || 0);
      if (!id) return null;
      const u = this.getUsers().find((x) => x.id === id);
      if (!u) return null;
      const { password, ...safe } = u;
      return safe;
    },

    handle(action, body = {}, query = {}) {
      this.seed();
      const users = this.getUsers();
      const records = this.getRecords();

      if (action === 'me') {
        const user = this.getCurrentUser();
        return { ok: true, authenticated: !!user, user };
      }

      if (action === 'login') {
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const found = users.find((u) => u.email.toLowerCase() === email && u.password === password);
        if (!found) return { ok: false, error: 'Correo electrónico o contraseña incorrectos.' };
        localStorage.setItem(LS_SESSION_KEY, String(found.id));
        const { password: _, ...safe } = found;
        return { ok: true, user: safe, message: 'Sesión iniciada correctamente.' };
      }

      if (action === 'register') {
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (name.length < 2) return { ok: false, error: 'Introduce tu nombre completo.' };
        if (!email.includes('@')) return { ok: false, error: 'Introduce un correo electrónico válido.' };
        if (password.length < 6) return { ok: false, error: 'La contraseña debe tener al menos 6 caracteres.' };
        if (users.some((u) => u.email.toLowerCase() === email)) {
          return { ok: false, error: 'Ya existe una cuenta registrada con este correo electrónico.' };
        }
        const nextId = users.reduce((m, u) => Math.max(m, u.id), 0) + 1;
        const newUser = {
          id: nextId,
          name,
          company: String(body.company || '').trim(),
          phone: String(body.phone || '').trim(),
          email,
          password,
          role: 'cliente',
        };
        users.push(newUser);
        this.saveUsers(users);
        localStorage.setItem(LS_SESSION_KEY, String(nextId));
        const { password: _, ...safe } = newUser;
        return { ok: true, user: safe, message: 'Cuenta creada y sesión iniciada.' };
      }

      if (action === 'logout') {
        localStorage.removeItem(LS_SESSION_KEY);
        return { ok: true, message: 'Sesión cerrada correctamente.' };
      }

      const currentUser = this.getCurrentUser();
      if (!currentUser) return { ok: false, error: 'Sesión no iniciada.' };
      const isAdmin = currentUser.role === 'admin';

      if (action === 'profile') {
        const idx = users.findIndex((u) => u.id === currentUser.id);
        if (idx === -1) return { ok: false, error: 'Usuario no encontrado.' };
        users[idx].name = String(body.name || users[idx].name).trim();
        users[idx].company = String(body.company || '').trim();
        users[idx].phone = String(body.phone || '').trim();
        if (body.new_password) {
          if (String(body.new_password).length < 6) {
            return { ok: false, error: 'La nueva contraseña debe tener al menos 6 caracteres.' };
          }
          users[idx].password = String(body.new_password);
        }
        this.saveUsers(users);
        const { password: _, ...safe } = users[idx];
        return { ok: true, user: safe, message: 'Perfil actualizado correctamente.' };
      }

      if (action === 'list') {
        const base = isAdmin ? records : records.filter((r) => r.user_id === currentUser.id);
        const stats = {
          total: base.length,
          in_progress: base.filter((r) => ['Pendiente', 'En preparación', 'Listo para recoger'].includes(r.status)).length,
          delivered: base.filter((r) => r.status === 'Entregado').length,
          total_euros: Math.round(base.reduce((s, r) => s + (Number(r.estimated_amount) || 0), 0) * 100) / 100,
        };

        const q = String(query.q || '').trim().toLowerCase();
        const filtered = base
          .filter((r) => {
            if (query.status && query.status !== 'all' && r.status !== query.status) return false;
            if (query.sede && query.sede !== 'all' && r.sede !== query.sede) return false;
            if (query.category && query.category !== 'all' && r.category !== query.category) return false;
            if (q) {
              const hay = `${r.reference} ${r.title} ${r.materials} ${r.address} ${r.notes}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          })
          .map((r) => {
            const owner = users.find((u) => u.id === r.user_id);
            return {
              ...r,
              client_name: owner ? owner.name : 'Cliente',
              client_company: owner ? owner.company : '',
              client_email: owner ? owner.email : '',
            };
          })
          .sort((a, b) => b.id - a.id);

        return { ok: true, records: filtered, stats };
      }

      if (action === 'create') {
        const title = String(body.title || '').trim();
        if (title.length < 3) return { ok: false, error: 'El título debe tener al menos 3 caracteres.' };
        const nextId = records.reduce((m, r) => Math.max(m, r.id), 0) + 1;
        const ref = `MC-${new Date().getFullYear()}-${String(nextId).padStart(3, '0')}`;
        const rec = {
          id: nextId,
          user_id: currentUser.id,
          reference: ref,
          title,
          category: body.category || 'Pedido Almacén',
          sede: body.sede || 'Sede Exposición (N23)',
          status: body.status || 'Pendiente',
          address: String(body.address || '').trim(),
          materials: String(body.materials || '').trim(),
          estimated_amount: Math.max(0, Number(body.estimated_amount) || 0),
          target_date: String(body.target_date || '').trim(),
          notes: String(body.notes || '').trim(),
          updated_at: new Date().toISOString(),
        };
        records.push(rec);
        this.saveRecords(records);
        return { ok: true, record: rec, message: `Registro ${ref} creado correctamente.` };
      }

      if (action === 'update') {
        const id = Number(body.id || 0);
        const idx = records.findIndex((r) => r.id === id);
        if (idx === -1) return { ok: false, error: 'Registro no encontrado.' };
        if (!isAdmin && records[idx].user_id !== currentUser.id) {
          return { ok: false, error: 'No tienes permiso para editar este registro.' };
        }
        const title = String(body.title || '').trim();
        if (title.length < 3) return { ok: false, error: 'El título debe tener al menos 3 caracteres.' };
        records[idx] = {
          ...records[idx],
          title,
          category: body.category || records[idx].category,
          sede: body.sede || records[idx].sede,
          status: body.status || records[idx].status,
          address: String(body.address || '').trim(),
          materials: String(body.materials || '').trim(),
          estimated_amount: Math.max(0, Number(body.estimated_amount) || 0),
          target_date: String(body.target_date || '').trim(),
          notes: String(body.notes || '').trim(),
          updated_at: new Date().toISOString(),
        };
        this.saveRecords(records);
        return { ok: true, record: records[idx], message: `Registro ${records[idx].reference} actualizado correctamente.` };
      }

      if (action === 'delete') {
        const id = Number(body.id || 0);
        const idx = records.findIndex((r) => r.id === id);
        if (idx === -1) return { ok: false, error: 'Registro no encontrado.' };
        if (!isAdmin && records[idx].user_id !== currentUser.id) {
          return { ok: false, error: 'No tienes permiso para eliminar este registro.' };
        }
        const ref = records[idx].reference;
        records.splice(idx, 1);
        this.saveRecords(records);
        return { ok: true, message: `Registro ${ref} eliminado correctamente.` };
      }

      return { ok: false, error: 'Acción no reconocida.' };
    },
  };

  // --------------------------------------------------------------------------
  // Cliente HTTP unificado (PHP SQLite con fallback automático a localStorage)
  // --------------------------------------------------------------------------
  async function apiRequest(action, { method = 'GET', body = null, query = {} } = {}) {
    if (state.mode === 'local') {
      return localEngine.handle(action, body || {}, query);
    }

    const params = new URLSearchParams({ action, ...query });
    const url = `${API_URL}?${params.toString()}`;
    const options = {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    };
    if (body !== null) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    try {
      const res = await fetch(url, options);
      const text = await res.text();
      if (text.trim().startsWith('<?php')) {
        throw new Error('PHP no ejecutado en este servidor');
      }
      const data = JSON.parse(text);
      return data;
    } catch (_) {
      state.mode = 'local';
      updateEngineBadge();
      return localEngine.handle(action, body || {}, query);
    }
  }

  function updateEngineBadge() {
    const badge = document.getElementById('dash-engine-badge');
    if (!badge) return;
    if (state.mode === 'php') {
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200';
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span><span>Base de datos PHP · SQLite</span>';
    } else {
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200';
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span><span>Modo Local (Navegador)</span>';
    }
  }

  // --------------------------------------------------------------------------
  // Control de Vistas y Modales
  // --------------------------------------------------------------------------
  function showView(viewName) {
    document.getElementById('portal-loading-view').classList.toggle('hidden', viewName !== 'loading');
    document.getElementById('portal-auth-view').classList.toggle('hidden', viewName !== 'auth');
    document.getElementById('portal-dashboard-view').classList.toggle('hidden', viewName !== 'dashboard');
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  function setAuthError(msg) {
    const box = document.getElementById('auth-error-box');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function switchAuthTab(tab) {
    setAuthError('');
    const isLogin = tab === 'login';
    document.getElementById('portal-login-form').classList.toggle('hidden', !isLogin);
    document.getElementById('portal-register-form').classList.toggle('hidden', isLogin);

    const btnLogin = document.getElementById('tab-btn-login');
    const btnReg = document.getElementById('tab-btn-register');

    btnLogin.setAttribute('aria-selected', String(isLogin));
    btnReg.setAttribute('aria-selected', String(!isLogin));

    if (isLogin) {
      btnLogin.className = 'py-2.5 px-4 rounded-xl text-sm font-extrabold bg-[#111111] text-white shadow-sm transition-all cursor-pointer';
      btnReg.className = 'py-2.5 px-4 rounded-xl text-sm font-bold text-[#52525B] hover:text-[#111111] transition-all cursor-pointer';
    } else {
      btnReg.className = 'py-2.5 px-4 rounded-xl text-sm font-extrabold bg-[#111111] text-white shadow-sm transition-all cursor-pointer';
      btnLogin.className = 'py-2.5 px-4 rounded-xl text-sm font-bold text-[#52525B] hover:text-[#111111] transition-all cursor-pointer';
    }
  }

  // --------------------------------------------------------------------------
  // Renderizado del Dashboard y Tabla CRUD
  // --------------------------------------------------------------------------
  function renderUserHeader() {
    if (!state.user) return;
    document.getElementById('dash-user-name').textContent = state.user.name || 'Cliente';
    document.getElementById('dash-user-company').textContent = state.user.company || 'Cuenta Particular';
    document.getElementById('dash-user-email').textContent = state.user.email || '';
    document.getElementById('dash-user-email-sep').classList.remove('hidden');
    document.getElementById('dash-role-badge').textContent = state.user.role === 'admin' ? 'Administrador' : 'Cliente';
    updateEngineBadge();
  }

  function renderStats() {
    document.getElementById('kpi-total').textContent = String(state.stats.total || 0);
    document.getElementById('kpi-in-progress').textContent = String(state.stats.in_progress || 0);
    document.getElementById('kpi-delivered').textContent = String(state.stats.delivered || 0);
    document.getElementById('kpi-euros').textContent = formatEuros(state.stats.total_euros || 0);
  }

  function renderRecords() {
    const tbody = document.getElementById('records-table-body');
    const mobileList = document.getElementById('records-mobile-list');
    const emptyState = document.getElementById('records-empty-state');
    const countLabel = document.getElementById('records-count-label');

    const list = state.records || [];
    countLabel.textContent = `${list.length} ${list.length === 1 ? 'registro' : 'registros'}`;

    if (list.length === 0) {
      tbody.innerHTML = '';
      mobileList.innerHTML = '';
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');
    const isAdmin = state.user && state.user.role === 'admin';

    tbody.innerHTML = list
      .map((rec) => {
        const badgeCls = statusBadgeClasses(rec.status);
        const ownerLine = isAdmin && rec.client_name
          ? `<span class="block text-[11px] font-semibold text-[#52525B] mt-0.5">Cliente: ${escapeHtml(rec.client_name)}${rec.client_company ? ' · ' + escapeHtml(rec.client_company) : ''}</span>`
          : '';
        return `
          <tr class="hover:bg-[#F9FAFB] transition-colors">
            <td class="py-4 px-5 align-top whitespace-nowrap">
              <span class="inline-block px-2.5 py-1 rounded-lg bg-[#F4F4F5] border border-[#E5E7EB] text-xs font-extrabold text-[#111111]">
                ${escapeHtml(rec.reference)}
              </span>
            </td>
            <td class="py-4 px-4 align-top max-w-xs">
              <p class="font-extrabold text-[#18181B] leading-snug">${escapeHtml(rec.title)}</p>
              ${rec.address ? `<p class="text-xs text-[#52525B] mt-0.5 truncate">${escapeHtml(rec.address)}</p>` : ''}
              ${ownerLine}
            </td>
            <td class="py-4 px-4 align-top whitespace-nowrap">
              <span class="block text-xs font-bold text-[#18181B]">${escapeHtml(rec.category)}</span>
              <span class="block text-[11px] text-[#52525B] mt-0.5">${escapeHtml(rec.sede)}</span>
            </td>
            <td class="py-4 px-4 align-top whitespace-nowrap">
              <span class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-extrabold border ${badgeCls}">
                ${escapeHtml(rec.status)}
              </span>
            </td>
            <td class="py-4 px-4 align-top text-right whitespace-nowrap font-extrabold text-[#18181B]">
              ${formatEuros(rec.estimated_amount)}
            </td>
            <td class="py-4 px-4 align-top whitespace-nowrap text-xs font-semibold text-[#3F3F46]">
              ${escapeHtml(formatDate(rec.target_date))}
            </td>
            <td class="py-4 px-5 align-top text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-1.5">
                <button type="button" data-action="view" data-id="${rec.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#18181B] bg-[#F4F4F5] hover:bg-[#E4E4E7] cursor-pointer">
                  Ver
                </button>
                <button type="button" data-action="edit" data-id="${rec.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-white bg-[#111111] hover:bg-[#27272A] cursor-pointer">
                  Editar
                </button>
                <button type="button" data-action="delete" data-id="${rec.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">
                  Eliminar
                </button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    mobileList.innerHTML = list
      .map((rec) => {
        const badgeCls = statusBadgeClasses(rec.status);
        return `
          <div class="p-4 sm:p-5 space-y-3">
            <div class="flex items-start justify-between gap-3">
              <div>
                <span class="inline-block px-2 py-0.5 rounded-md bg-[#F4F4F5] border border-[#E5E7EB] text-[11px] font-extrabold text-[#111111] mb-1">
                  ${escapeHtml(rec.reference)}
                </span>
                <h3 class="text-sm font-extrabold text-[#18181B] leading-snug">${escapeHtml(rec.title)}</h3>
              </div>
              <span class="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-extrabold border shrink-0 ${badgeCls}">
                ${escapeHtml(rec.status)}
              </span>
            </div>

            <div class="grid grid-cols-2 gap-2 text-xs text-[#52525B] bg-[#F9FAFB] rounded-xl p-3 border border-[#F3F4F6]">
              <div><strong class="text-[#18181B]">Tipo:</strong> ${escapeHtml(rec.category)}</div>
              <div><strong class="text-[#18181B]">Sede:</strong> ${escapeHtml(rec.sede)}</div>
              <div><strong class="text-[#18181B]">Importe:</strong> ${formatEuros(rec.estimated_amount)}</div>
              <div><strong class="text-[#18181B]">Fecha:</strong> ${escapeHtml(formatDate(rec.target_date))}</div>
            </div>

            <div class="flex items-center justify-end gap-2 pt-1">
              <button type="button" data-action="view" data-id="${rec.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-[#18181B] bg-[#F4F4F5] hover:bg-[#E4E4E7] cursor-pointer">Ver</button>
              <button type="button" data-action="edit" data-id="${rec.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-white bg-[#111111] hover:bg-[#27272A] cursor-pointer">Editar</button>
              <button type="button" data-action="delete" data-id="${rec.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">Eliminar</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function loadRecords() {
    const query = {
      q: document.getElementById('filter-search').value.trim(),
      category: document.getElementById('filter-category').value,
      sede: document.getElementById('filter-sede').value,
      status: document.getElementById('filter-status').value,
    };
    const res = await apiRequest('list', { query });
    if (res.ok) {
      state.records = res.records || [];
      state.stats = res.stats || state.stats;
      renderStats();
      renderRecords();
    } else {
      showToast(res.error || 'Error al cargar los registros.', 'error');
    }
  }

  // --------------------------------------------------------------------------
  // Acciones CRUD (Crear, Ver, Editar, Eliminar)
  // --------------------------------------------------------------------------
  function openCreateModal() {
    state.editingId = null;
    document.getElementById('record-modal-title').textContent = 'Nuevo Pedido / Proyecto';
    document.getElementById('record-modal-subtitle').textContent = 'Completa los datos para registrarlo en tu portal de cliente';
    document.getElementById('record-submit-btn').textContent = 'Crear Registro';
    document.getElementById('record-form').reset();
    document.getElementById('record-id').value = '';
    document.getElementById('record-form-error').classList.add('hidden');
    openModal('record-modal');
    document.getElementById('rec-title').focus();
  }

  function openEditModal(id) {
    const rec = state.records.find((r) => Number(r.id) === Number(id));
    if (!rec) return;
    state.editingId = rec.id;
    document.getElementById('record-modal-title').textContent = `Editar ${rec.reference}`;
    document.getElementById('record-modal-subtitle').textContent = 'Modifica los datos del registro y guarda los cambios';
    document.getElementById('record-submit-btn').textContent = 'Guardar Cambios';
    document.getElementById('record-id').value = String(rec.id);
    document.getElementById('rec-title').value = rec.title || '';
    document.getElementById('rec-category').value = rec.category || 'Pedido Almacén';
    document.getElementById('rec-sede').value = rec.sede || 'Sede Exposición (N23)';
    document.getElementById('rec-status').value = rec.status || 'Pendiente';
    document.getElementById('rec-amount').value = rec.estimated_amount ?? '';
    document.getElementById('rec-date').value = rec.target_date || '';
    document.getElementById('rec-address').value = rec.address || '';
    document.getElementById('rec-materials').value = rec.materials || '';
    document.getElementById('rec-notes').value = rec.notes || '';
    document.getElementById('record-form-error').classList.add('hidden');
    openModal('record-modal');
  }

  function openDetailModal(id) {
    const rec = state.records.find((r) => Number(r.id) === Number(id));
    if (!rec) return;
    state.viewingRecord = rec;
    document.getElementById('detail-ref').textContent = `${rec.reference} · ${rec.category}`;
    document.getElementById('detail-modal-title').textContent = rec.title;

    const badgeCls = statusBadgeClasses(rec.status);
    document.getElementById('detail-modal-body').innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E5E7EB]">
        <span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-extrabold border ${badgeCls}">
          ${escapeHtml(rec.status)}
        </span>
        <div class="text-right">
          <span class="block text-[11px] uppercase font-bold text-[#71717A]">Importe Estimado</span>
          <span class="text-xl font-extrabold text-[#111111]">${formatEuros(rec.estimated_amount)}</span>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div class="p-3.5 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB]">
          <span class="block text-[11px] font-extrabold uppercase text-[#71717A] mb-1">Sede Asignada</span>
          <p class="font-bold text-[#18181B]">${escapeHtml(rec.sede)}</p>
        </div>
        <div class="p-3.5 rounded-2xl bg-[#F9FAFB] border border-[#E5E7EB]">
          <span class="block text-[11px] font-extrabold uppercase text-[#71717A] mb-1">Fecha Prevista</span>
          <p class="font-bold text-[#18181B]">${escapeHtml(formatDate(rec.target_date))}</p>
        </div>
      </div>

      <div>
        <span class="block text-xs font-extrabold uppercase tracking-wider text-[#3F3F46] mb-1">Dirección de Obra / Entrega</span>
        <p class="text-[#18181B] bg-[#F9FAFB] rounded-xl p-3 border border-[#E5E7EB]">${escapeHtml(rec.address || 'No especificada')}</p>
      </div>

      <div>
        <span class="block text-xs font-extrabold uppercase tracking-wider text-[#3F3F46] mb-1">Materiales y Referencias</span>
        <p class="text-[#18181B] bg-[#F9FAFB] rounded-xl p-3.5 border border-[#E5E7EB] whitespace-pre-line leading-relaxed">${escapeHtml(rec.materials || 'Sin materiales detallados.')}</p>
      </div>

      ${rec.notes ? `
        <div>
          <span class="block text-xs font-extrabold uppercase tracking-wider text-[#3F3F46] mb-1">Observaciones</span>
          <p class="text-[#52525B] bg-[#F9FAFB] rounded-xl p-3.5 border border-[#E5E7EB] whitespace-pre-line">${escapeHtml(rec.notes)}</p>
        </div>
      ` : ''}
    `;
    openModal('detail-modal');
  }

  function openDeleteModal(id) {
    const rec = state.records.find((r) => Number(r.id) === Number(id));
    if (!rec) return;
    state.deletingId = rec.id;
    document.getElementById('delete-modal-desc').textContent =
      `Vas a eliminar el registro ${rec.reference} ("${rec.title}"). Esta acción no se puede deshacer.`;
    openModal('delete-modal');
  }

  function openProfileModal() {
    if (!state.user) return;
    document.getElementById('prof-name').value = state.user.name || '';
    document.getElementById('prof-company').value = state.user.company || '';
    document.getElementById('prof-phone').value = state.user.phone || '';
    document.getElementById('prof-password').value = '';
    document.getElementById('profile-form-error').classList.add('hidden');
    openModal('profile-modal');
  }

  // --------------------------------------------------------------------------
  // Inicialización y Eventos
  // --------------------------------------------------------------------------
  async function enterDashboard(user) {
    state.user = user;
    renderUserHeader();
    showView('dashboard');
    await loadRecords();
  }

  function bindEvents() {
    // Año footer
    const yearEl = document.getElementById('portal-year');
    if (yearEl) yearEl.textContent = String(new Date().getFullYear());

    // Tabs Auth
    document.getElementById('tab-btn-login').addEventListener('click', () => switchAuthTab('login'));
    document.getElementById('tab-btn-register').addEventListener('click', () => switchAuthTab('register'));

    // Mostrar / Ocultar contraseña
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.getAttribute('data-toggle-password'));
        if (!input) return;
        const isPass = input.type === 'password';
        input.type = isPass ? 'text' : 'password';
        btn.textContent = isPass ? 'Ocultar' : 'Ver';
      });
    });

    // Rellenar credenciales demo
    document.querySelectorAll('[data-fill-demo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchAuthTab('login');
        const type = btn.getAttribute('data-fill-demo');
        if (type === 'admin') {
          document.getElementById('login-email').value = 'admin@millanchiclana.com';
          document.getElementById('login-password').value = 'Admin2026!';
        } else {
          document.getElementById('login-email').value = 'cliente@millanchiclana.com';
          document.getElementById('login-password').value = 'Millan2026!';
        }
        showToast('Credenciales de prueba rellenadas. Pulsa "Entrar".');
      });
    });

    // Submit Login
    document.getElementById('portal-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      setAuthError('');
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;

      const res = await apiRequest('login', { method: 'POST', body: { email, password } });
      if (!res.ok) {
        setAuthError(res.error || 'No se pudo iniciar sesión.');
        return;
      }
      showToast(res.message || 'Sesión iniciada.');
      await enterDashboard(res.user);
    });

    // Submit Register
    document.getElementById('portal-register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      setAuthError('');
      const payload = {
        name: document.getElementById('reg-name').value.trim(),
        company: document.getElementById('reg-company').value.trim(),
        phone: document.getElementById('reg-phone').value.trim(),
        email: document.getElementById('reg-email').value.trim(),
        password: document.getElementById('reg-password').value,
      };
      const res = await apiRequest('register', { method: 'POST', body: payload });
      if (!res.ok) {
        setAuthError(res.error || 'No se pudo crear la cuenta.');
        return;
      }
      showToast(res.message || 'Cuenta creada correctamente.');
      await enterDashboard(res.user);
    });

    // Logout
    document.getElementById('btn-logout').addEventListener('click', async () => {
      await apiRequest('logout', { method: 'POST' });
      state.user = null;
      state.records = [];
      showView('auth');
      switchAuthTab('login');
      showToast('Sesión cerrada.');
    });

    // Botones Nuevo Registro y Perfil
    document.getElementById('btn-new-record').addEventListener('click', openCreateModal);
    document.getElementById('btn-empty-new-record').addEventListener('click', openCreateModal);
    document.getElementById('btn-open-profile').addEventListener('click', openProfileModal);

    // Filtros
    let searchTimer = null;
    document.getElementById('filter-search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadRecords, 200);
    });
    ['filter-category', 'filter-sede', 'filter-status'].forEach((id) => {
      document.getElementById(id).addEventListener('change', loadRecords);
    });
    document.getElementById('btn-reset-filters').addEventListener('click', () => {
      document.getElementById('filter-search').value = '';
      document.getElementById('filter-category').value = 'all';
      document.getElementById('filter-sede').value = 'all';
      document.getElementById('filter-status').value = 'all';
      loadRecords();
    });

    // Delegación de botones Ver / Editar / Eliminar en tabla y cards
    ['records-table-body', 'records-mobile-list'].forEach((containerId) => {
      document.getElementById(containerId).addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        const id = btn.getAttribute('data-id');
        if (action === 'view') openDetailModal(id);
        if (action === 'edit') openEditModal(id);
        if (action === 'delete') openDeleteModal(id);
      });
    });

    // Guardar registro (Create / Update)
    document.getElementById('record-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('record-form-error');
      errBox.classList.add('hidden');

      const payload = {
        id: state.editingId || undefined,
        title: document.getElementById('rec-title').value.trim(),
        category: document.getElementById('rec-category').value,
        sede: document.getElementById('rec-sede').value,
        status: document.getElementById('rec-status').value,
        estimated_amount: document.getElementById('rec-amount').value || 0,
        target_date: document.getElementById('rec-date').value,
        address: document.getElementById('rec-address').value.trim(),
        materials: document.getElementById('rec-materials').value.trim(),
        notes: document.getElementById('rec-notes').value.trim(),
      };

      const action = state.editingId ? 'update' : 'create';
      const res = await apiRequest(action, { method: 'POST', body: payload });
      if (!res.ok) {
        errBox.textContent = res.error || 'Revisa los datos introducidos.';
        errBox.classList.remove('hidden');
        return;
      }

      closeModal('record-modal');
      showToast(res.message || 'Registro guardado.');
      await loadRecords();
    });

    // Confirmar eliminación
    document.getElementById('btn-confirm-delete').addEventListener('click', async () => {
      if (!state.deletingId) return;
      const res = await apiRequest('delete', { method: 'POST', body: { id: state.deletingId } });
      closeModal('delete-modal');
      state.deletingId = null;
      if (!res.ok) {
        showToast(res.error || 'No se pudo eliminar el registro.', 'error');
        return;
      }
      showToast(res.message || 'Registro eliminado.');
      await loadRecords();
    });

    // Detalle -> Imprimir / Editar
    document.getElementById('btn-detail-print').addEventListener('click', () => window.print());
    document.getElementById('btn-detail-edit').addEventListener('click', () => {
      if (!state.viewingRecord) return;
      const id = state.viewingRecord.id;
      closeModal('detail-modal');
      openEditModal(id);
    });

    // Guardar perfil
    document.getElementById('profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('profile-form-error');
      errBox.classList.add('hidden');

      const res = await apiRequest('profile', {
        method: 'POST',
        body: {
          name: document.getElementById('prof-name').value.trim(),
          company: document.getElementById('prof-company').value.trim(),
          phone: document.getElementById('prof-phone').value.trim(),
          new_password: document.getElementById('prof-password').value,
        },
      });
      if (!res.ok) {
        errBox.textContent = res.error || 'No se pudo actualizar el perfil.';
        errBox.classList.remove('hidden');
        return;
      }
      state.user = res.user;
      renderUserHeader();
      closeModal('profile-modal');
      showToast(res.message || 'Perfil actualizado.');
    });

    // Cerrar modales
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        ['record-modal', 'detail-modal', 'delete-modal', 'profile-modal'].forEach(closeModal);
      }
    });
  }

  async function init() {
    bindEvents();
    const res = await apiRequest('me');
    if (res.ok && res.authenticated && res.user) {
      await enterDashboard(res.user);
    } else {
      showView('auth');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
