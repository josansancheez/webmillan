/**
 * Portal de Clientes — Facturas, Presupuestos y Albaranes en PDF
 * Millán Chiclana (Millán Servicios Montajes e Interiorismos S.L.)
 */
(function () {
  'use strict';

  const API_URL = 'api/portal.php';
  const MONTH_NAMES = [
    '', 'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
  ];

  const state = {
    user: null,
    csrfToken: '',
    documents: [],
    clients: [],
    notifications: [],
    bankInfo: { holder: 'Millán Servicios Montajes e Interiorismos S.L.', iban: '' },
    unreadCount: 0,
    activeDocType: 'all',
    activeAdminTab: 'documents',
    activeClientTab: 'documents',
    editingDocId: null,
    deletingDocId: null,
    deletingClientId: null,
    viewingDoc: null,
    deferredPwaPrompt: null,
    batchItems: [],
    inquiries: [],
    inquiryFilter: 'all',
    editingInquiryId: null,
    deletingInquiryId: null,
    staffList: [],
    deletingStaffId: null,
    auditRetentionDays: 'never',
    auditTotalCount: 0,
    auditPage: 1,
    auditPageSize: 25,
    auditTotalPages: 1,
    pendingAuditPurge: null,
    resendingDoc: null,
    trashItems: [],
    pendingMustViewDocId: null,
    pendingAcceptQuoteId: null,
    pendingDirectDocId: Number(new URLSearchParams(window.location.search).get('doc') || 0) || null,
    staffPage: 1,
    staffPageSize: 25,
    selectedDocIds: new Set(),
  };

  function isStaffUser() {
    return state.user && (state.user.role === 'admin' || state.user.role === 'empleado');
  }

  function isAdminUser() {
    return state.user && state.user.role === 'admin';
  }

  function canViewStats() {
    return isAdminUser() || (isStaffUser() && Boolean(state.user?.can_view_stats));
  }

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('portal-dark', isDark);
    localStorage.setItem('millan_portal_theme', isDark ? 'dark' : 'light');
  }

  // --------------------------------------------------------------------------
  // Controlador de selectores en cascada: País -> Provincia -> Población
  // - España: desplegable de 52 provincias + desplegable de poblaciones (Ceuta/Melilla -> mismo valor)
  // - Gibraltar / Mónaco / Singapur / etc.: Provincia y Población -> mismo valor automáticamente
  // - Resto de países: campos de texto libre para provincia y población
  // --------------------------------------------------------------------------
  const geoControllers = {};

  function normalizeGeoText(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function createGeoController(prefix) {
    const GEO = window.MILLAN_GEO || { COUNTRIES: ['España'], SINGLE_ENTITY_COUNTRIES: [], SPAIN_PROVINCES_CITIES: {} };
    const countryEl = document.getElementById(`${prefix}-country`);
    const provSel = document.getElementById(`${prefix}-province-select`);
    const provTxt = document.getElementById(`${prefix}-province-text`);
    const provHid = document.getElementById(`${prefix}-province`);
    const citySel = document.getElementById(`${prefix}-city-select`);
    const cityTxt = document.getElementById(`${prefix}-city-text`);
    const cityHid = document.getElementById(`${prefix}-city`);
    if (!countryEl || !provSel || !citySel) return null;

    countryEl.innerHTML = GEO.COUNTRIES
      .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
      .join('');
    countryEl.value = 'España';

    const provinces = Object.keys(GEO.SPAIN_PROVINCES_CITIES).sort((a, b) => a.localeCompare(b, 'es'));

    function syncHidden() {
      const country = countryEl.value || 'España';
      const isSpain = country === 'España';
      const isSingle = GEO.SINGLE_ENTITY_COUNTRIES.includes(country);
      provHid.value = (isSpain || isSingle) ? provSel.value : provTxt.value.trim();
      cityHid.value = (isSpain || isSingle) ? citySel.value : cityTxt.value.trim();
    }

    function populateCitiesForProvince(province, preferredCity = '') {
      const cities = GEO.SPAIN_PROVINCES_CITIES[province] || [];

      if (!province || cities.length === 0) {
        citySel.innerHTML = '<option value="">-- Selecciona una población --</option>';
        citySel.value = '';
        syncHidden();
        return;
      }

      // Provincias con una única población (ej. Ceuta, Melilla): seleccionar automáticamente
      if (cities.length === 1) {
        citySel.innerHTML = `<option value="${escapeHtml(cities[0])}">${escapeHtml(cities[0])}</option>`;
        citySel.value = cities[0];
        syncHidden();
        return;
      }

      citySel.innerHTML = '<option value="">-- Selecciona una población --</option>' +
        cities.map((ct) => `<option value="${escapeHtml(ct)}">${escapeHtml(ct)}</option>`).join('');

      if (preferredCity) {
        const normPref = normalizeGeoText(preferredCity);
        const match = cities.find((ct) => {
          const n = normalizeGeoText(ct);
          return n === normPref || n.startsWith(normPref) || normPref.startsWith(n);
        });
        if (match) {
          citySel.value = match;
        } else {
          const opt = document.createElement('option');
          opt.value = preferredCity;
          opt.textContent = preferredCity;
          citySel.appendChild(opt);
          citySel.value = preferredCity;
        }
      } else {
        citySel.value = '';
      }
      syncHidden();
    }

    function updateForCountry(preferredProvince = '', preferredCity = '') {
      const country = countryEl.value || 'España';
      const isSpain = country === 'España';
      const isSingle = GEO.SINGLE_ENTITY_COUNTRIES.includes(country);

      if (isSpain) {
        provSel.classList.remove('hidden');
        provTxt.classList.add('hidden');
        citySel.classList.remove('hidden');
        cityTxt.classList.add('hidden');

        provSel.innerHTML = '<option value="">-- Selecciona una provincia --</option>' +
          provinces.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');

        let selectedProv = '';
        if (preferredProvince) {
          const normP = normalizeGeoText(preferredProvince);
          const matchP = provinces.find((p) => normalizeGeoText(p) === normP || normalizeGeoText(p).includes(normP));
          if (matchP) selectedProv = matchP;
        }
        provSel.value = selectedProv;
        populateCitiesForProvince(selectedProv, preferredCity);
      } else if (isSingle) {
        provSel.classList.remove('hidden');
        provTxt.classList.add('hidden');
        citySel.classList.remove('hidden');
        cityTxt.classList.add('hidden');

        provSel.innerHTML = `<option value="${escapeHtml(country)}">${escapeHtml(country)}</option>`;
        provSel.value = country;
        citySel.innerHTML = `<option value="${escapeHtml(country)}">${escapeHtml(country)}</option>`;
        citySel.value = country;
        syncHidden();
      } else {
        provSel.classList.add('hidden');
        provTxt.classList.remove('hidden');
        citySel.classList.add('hidden');
        cityTxt.classList.remove('hidden');

        provTxt.value = preferredProvince || '';
        cityTxt.value = preferredCity || '';
        syncHidden();
      }
    }

    countryEl.addEventListener('change', () => updateForCountry('', ''));
    provSel.addEventListener('change', () => populateCitiesForProvince(provSel.value, ''));
    citySel.addEventListener('change', syncHidden);
    provTxt.addEventListener('input', syncHidden);
    cityTxt.addEventListener('input', syncHidden);

    updateForCountry('Cádiz', 'Chiclana de la Frontera');

    return {
      setValues({ country = 'España', province = '', city = '' } = {}) {
        const targetCountry = GEO.COUNTRIES.find((c) => normalizeGeoText(c) === normalizeGeoText(country)) || 'España';
        countryEl.value = targetCountry;
        updateForCountry(province, city);
      },
      getValues() {
        syncHidden();
        return {
          country: countryEl.value || 'España',
          province: provHid.value,
          city: cityHid.value,
        };
      },
    };
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatEuros(amount) {
    return (Number(amount) || 0).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
  }

  function formatDate(dateStr) {
    if (!dateStr) return '—';
    const p = String(dateStr).split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : dateStr;
  }

  function formatDateTimeEs(dtStr) {
    if (!dtStr) return '—';
    const m = String(dtStr).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
    if (!m) return dtStr;
    const monthsShort = ['', 'ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const day = parseInt(m[3], 10);
    const mon = monthsShort[parseInt(m[2], 10)] || m[2];
    const yr = m[1];
    const timePart = m[4] ? ` · ${m[4]}:${m[5]}` : '';
    return `${day} ${mon} ${yr}${timePart}`;
  }

  function monthYearLabel(dateStr) {
    const p = String(dateStr || '').split('-');
    if (p.length !== 3) return 'Sin fecha';
    const m = parseInt(p[1], 10);
    return `${MONTH_NAMES[m] || p[1]} ${p[0]}`;
  }

  function statusClasses(status) {
    switch (status) {
      case 'Pagada':
      case 'Aceptado':
      case 'Entregado':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'Pendiente':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'En revisión':
        return 'bg-sky-50 text-sky-800 border-sky-200';
      case 'Rechazado':
        return 'bg-red-50 text-red-700 border-red-200';
      default:
        return 'bg-zinc-100 text-zinc-700 border-zinc-200';
    }
  }

  function getDueMeta(doc) {
    if (!doc || !doc.due_date) return null;
    const today = new Date().toISOString().slice(0, 10);
    const isPast = String(doc.due_date) < today;
    if (isPast && doc.doc_type === 'Presupuesto' && ['Pendiente', 'En revisión'].includes(doc.status)) {
      return { expired: true, label: `Caducado (${formatDate(doc.due_date)})`, isOverdueInvoice: false };
    }
    if (isPast && ['Factura', 'Factura Proforma', 'Factura Simplificada'].includes(doc.doc_type) && doc.status === 'Pendiente') {
      return { expired: true, label: `Vencida (${formatDate(doc.due_date)})`, isOverdueInvoice: true };
    }
    return { expired: false, label: `Vence: ${formatDate(doc.due_date)}`, isOverdueInvoice: false };
  }

  function docTypeClasses(type) {
    switch (type) {
      case 'Factura':
        return 'bg-[#111111] text-white';
      case 'Factura Proforma':
        return 'bg-indigo-100 text-indigo-900 border border-indigo-200';
      case 'Factura Rectificativa':
      case 'Nota de Abono':
        return 'bg-rose-100 text-rose-900 border border-rose-200';
      case 'Factura Simplificada':
        return 'bg-slate-800 text-white';
      case 'Presupuesto':
        return 'bg-amber-100 text-amber-900 border border-amber-200';
      case 'Albarán':
        return 'bg-sky-100 text-sky-900 border border-sky-200';
      case 'Pedido':
        return 'bg-purple-100 text-purple-900 border border-purple-200';
      default:
        return 'bg-zinc-200 text-zinc-800 border border-zinc-300';
    }
  }

  let toastHideTimer = null;

  function dismissPortalAlert() {
    const box = document.getElementById('portal-toast-container');
    if (!box) return;
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    box.classList.add('hidden');
    box.innerHTML = '';
  }

  function showToast(msg, type = 'success') {
    const box = document.getElementById('portal-toast-container');
    if (!box) return;
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }

    const isErr = type === 'error';
    const ringCls = isErr ? 'border-red-500' : 'border-emerald-500';
    const iconWrapCls = isErr ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-600';
    const titleText = isErr ? 'Atención' : '¡Operación realizada!';
    const btnCls = isErr
      ? 'bg-red-600 hover:bg-red-700 text-white'
      : 'bg-emerald-600 hover:bg-emerald-700 text-white';
    const iconSvg = isErr
      ? '<svg class="w-9 h-9" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>'
      : '<svg class="w-9 h-9" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.8" d="M5 13l4 4L19 7"/></svg>';

    box.innerHTML = `
      <div class="bg-white rounded-3xl border-2 ${ringCls} shadow-2xl max-w-md w-full p-6 sm:p-7 text-center space-y-4 transform transition-all duration-200 scale-95 opacity-0" id="portal-alert-card">
        <div class="w-16 h-16 mx-auto rounded-full flex items-center justify-center ${iconWrapCls}">
          ${iconSvg}
        </div>
        <div class="space-y-1.5">
          <h3 class="text-lg sm:text-xl font-extrabold text-[#111111]">${titleText}</h3>
          <p class="text-sm sm:text-base font-medium text-[#3F3F46] leading-relaxed">${escapeHtml(msg)}</p>
        </div>
        <div class="pt-1">
          <button type="button" id="portal-alert-ok" class="px-7 py-2.5 rounded-xl text-sm font-extrabold shadow-sm transition-colors cursor-pointer ${btnCls}">
            Aceptar
          </button>
        </div>
      </div>
    `;
    box.classList.remove('hidden');

    const card = document.getElementById('portal-alert-card');
    requestAnimationFrame(() => {
      if (card) {
        card.classList.remove('scale-95', 'opacity-0');
        card.classList.add('scale-100', 'opacity-100');
      }
    });

    document.getElementById('portal-alert-ok')?.addEventListener('click', dismissPortalAlert);
    box.onclick = (e) => {
      if (e.target === box) dismissPortalAlert();
    };

    toastHideTimer = setTimeout(() => {
      if (card) {
        card.classList.remove('scale-100', 'opacity-100');
        card.classList.add('scale-95', 'opacity-0');
      }
      setTimeout(dismissPortalAlert, 200);
    }, isErr ? 4500 : 2800);
  }

  const inFlightActions = new Set();

  // Bloqueo anti-doble-clic global: evita que pulsar varias veces seguidas un botón o formulario dispare peticiones duplicadas
  async function withActionLock(key, triggerEl, fn) {
    if (inFlightActions.has(key)) return;
    inFlightActions.add(key);

    let btn = triggerEl;
    if (triggerEl && triggerEl.tagName === 'FORM') {
      btn = triggerEl.querySelector('button[type="submit"]');
    }
    const prevDisabled = btn ? btn.disabled : false;
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.classList.add('opacity-60', 'pointer-events-none');
    }

    try {
      return await fn();
    } finally {
      inFlightActions.delete(key);
      if (btn) {
        btn.disabled = prevDisabled;
        btn.removeAttribute('aria-busy');
        btn.classList.remove('opacity-60', 'pointer-events-none');
      }
    }
  }

  async function api(action, { method = 'GET', body = null, formData = null, query = {} } = {}) {
    const params = new URLSearchParams({ action, ...query });
    const headers = { Accept: 'application/json' };
    if (method === 'POST' && state.csrfToken) {
      headers['X-CSRF-Token'] = state.csrfToken;
    }
    const opts = { method, credentials: 'same-origin', headers };
    if (formData) {
      opts.body = formData;
    } else if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const res = await fetch(`${API_URL}?${params.toString()}`, opts);
      const data = await res.json();
      if (data && typeof data.csrf_token === 'string' && data.csrf_token) {
        state.csrfToken = data.csrf_token;
      }
      return data;
    } catch (_) {
      return { ok: false, error: 'No se pudo conectar con el servidor PHP del portal. Asegúrate de acceder desde el servidor web (MAMP o localhost).' };
    }
  }

  function showView(name) {
    document.getElementById('portal-loading-view').classList.toggle('hidden', name !== 'loading');
    document.getElementById('portal-auth-view').classList.toggle('hidden', name !== 'auth');
    document.getElementById('portal-dashboard-view').classList.toggle('hidden', name !== 'dashboard');
    document.getElementById('notif-wrapper').classList.toggle('hidden', name !== 'dashboard');
  }

  const ALL_MODAL_IDS = [
    'pdf-viewer-modal', 'admin-doc-modal', 'admin-client-modal', 'admin-staff-modal',
    'admin-staff-password-modal', 'audit-retention-modal', 'broadcast-modal',
    'resend-doc-modal', 'resend-doc-other-modal', 'trash-modal', 'logout-confirm-modal',
    'quote-must-view-modal', 'quote-accept-confirm-modal', 'help-modal', 'help-email-modal',
    'batch-upload-modal', 'zip-modal', 'reject-quote-modal', 'bank-transfer-modal',
    'inquiry-modal', 'profile-modal', 'change-password-modal', 'delete-modal',
    'client-picker-modal',
  ];

  let lockedScrollY = 0;
  let isScrollLocked = false;

  function syncBodyScrollLock() {
    const anyOpen = ALL_MODAL_IDS.some((mid) => {
      const m = document.getElementById(mid);
      return m && !m.classList.contains('hidden');
    });

    if (anyOpen && !isScrollLocked) {
      lockedScrollY = window.scrollY || window.pageYOffset || 0;
      isScrollLocked = true;
      document.documentElement.style.overflow = 'hidden';
      document.documentElement.style.overscrollBehavior = 'none';
      document.body.style.position = 'fixed';
      document.body.style.top = `-${lockedScrollY}px`;
      document.body.style.left = '0';
      document.body.style.right = '0';
      document.body.style.width = '100%';
      document.body.style.overflow = 'hidden';
    } else if (!anyOpen && isScrollLocked) {
      isScrollLocked = false;
      document.documentElement.style.overflow = '';
      document.documentElement.style.overscrollBehavior = '';
      document.body.style.position = '';
      document.body.style.top = '';
      document.body.style.left = '';
      document.body.style.right = '';
      document.body.style.width = '';
      document.body.style.overflow = '';
      window.scrollTo(0, lockedScrollY);
    }
  }

  function openModal(id) {
    document.getElementById(id)?.classList.remove('hidden');
    syncBodyScrollLock();
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
    if (id === 'pdf-viewer-modal') {
      document.getElementById('pdf-viewer-iframe').src = 'about:blank';
    }
    if (id === 'delete-modal') {
      state.pendingAuditPurge = null;
      state.deletingStaffId = null;
      state.deletingInquiryId = null;
    }
    syncBodyScrollLock();
  }

  function setAuthMessage(errorMsg = '', infoMsg = '') {
    const err = document.getElementById('auth-error-box');
    const info = document.getElementById('auth-info-box');
    err.classList.toggle('hidden', !errorMsg);
    err.textContent = errorMsg;
    info.classList.toggle('hidden', !infoMsg);
    info.textContent = infoMsg;
  }

  function switchAuthTab(tab) {
    setAuthMessage('', '');
    const isLogin = tab === 'login';
    document.getElementById('portal-login-form').classList.toggle('hidden', !isLogin);
    document.getElementById('portal-activate-panel').classList.toggle('hidden', isLogin);

    const b1 = document.getElementById('tab-btn-login');
    const b2 = document.getElementById('tab-btn-activate');
    b1.setAttribute('aria-selected', String(isLogin));
    b2.setAttribute('aria-selected', String(!isLogin));
    b1.className = isLogin
      ? 'py-2.5 px-4 rounded-xl text-sm font-extrabold bg-[#111111] text-white shadow-sm transition-all cursor-pointer'
      : 'py-2.5 px-4 rounded-xl text-sm font-bold text-[#52525B] hover:text-[#111111] transition-all cursor-pointer';
    b2.className = !isLogin
      ? 'py-2.5 px-4 rounded-xl text-sm font-extrabold bg-[#111111] text-white shadow-sm transition-all cursor-pointer'
      : 'py-2.5 px-4 rounded-xl text-sm font-bold text-[#52525B] hover:text-[#111111] transition-all cursor-pointer';
  }

  // --------------------------------------------------------------------------
  // Notificaciones (Campana + Desplegable)
  // --------------------------------------------------------------------------
  let notifBubbleTimer = null;
  let notifBubbleShowTimer = null;

  function hideNotifBubble(immediate = false) {
    const bubble = document.getElementById('notif-ig-bubble');
    if (!bubble) return;
    if (notifBubbleShowTimer) {
      clearTimeout(notifBubbleShowTimer);
      notifBubbleShowTimer = null;
    }
    if (notifBubbleTimer) {
      clearTimeout(notifBubbleTimer);
      notifBubbleTimer = null;
    }
    if (immediate) {
      bubble.classList.add('hidden', 'scale-75', 'opacity-0', '-translate-y-1');
      bubble.classList.remove('scale-100', 'opacity-100', 'translate-y-0');
      return;
    }
    bubble.classList.remove('scale-100', 'opacity-100', 'translate-y-0');
    bubble.classList.add('scale-75', 'opacity-0', '-translate-y-1');
    setTimeout(() => {
      if (bubble.classList.contains('opacity-0')) {
        bubble.classList.add('hidden');
      }
    }, 300);
  }

  function maybeShowNotifBubble() {
    const bubble = document.getElementById('notif-ig-bubble');
    const txt = document.getElementById('notif-ig-bubble-text');
    const dropdown = document.getElementById('notif-dropdown');
    if (!bubble || !txt || !state.user) return;

    const unreadList = (state.notifications || []).filter((n) => Number(n.is_read) === 0);
    if (unreadList.length === 0) {
      hideNotifBubble(true);
      return;
    }

    const maxUnreadId = Math.max(...unreadList.map((n) => Number(n.id) || 0));
    const storageKey = `millan_notif_bubble_seen_${state.user.id}`;
    let lastShownId = 0;
    try {
      lastShownId = Number(localStorage.getItem(storageKey) || 0);
    } catch (_) {}

    // Solo mostrar si hay alguna notificación nueva que todavía no se haya anunciado con el bocadillo
    const isDropdownOpen = dropdown && !dropdown.classList.contains('hidden');
    if (maxUnreadId <= lastShownId || isDropdownOpen) {
      return;
    }

    try {
      localStorage.setItem(storageKey, String(maxUnreadId));
    } catch (_) {}

    txt.textContent = state.unreadCount === 1
      ? '1 nueva'
      : `${state.unreadCount} nuevas`;
    const firstUnread = unreadList[0];
    bubble.title = firstUnread ? `${firstUnread.title} — Clic para ver` : 'Clic para ver notificaciones';

    if (notifBubbleShowTimer) {
      clearTimeout(notifBubbleShowTimer);
      notifBubbleShowTimer = null;
    }
    if (notifBubbleTimer) {
      clearTimeout(notifBubbleTimer);
      notifBubbleTimer = null;
    }

    // Esperar 1 segundo tras cargar para que el usuario lo vea aparecer con claridad
    notifBubbleShowTimer = setTimeout(() => {
      notifBubbleShowTimer = null;
      const dropNow = document.getElementById('notif-dropdown');
      if (state.unreadCount <= 0 || (dropNow && !dropNow.classList.contains('hidden'))) {
        return;
      }
      bubble.classList.remove('hidden');
      requestAnimationFrame(() => {
        bubble.classList.remove('scale-75', 'opacity-0', '-translate-y-1');
        bubble.classList.add('scale-100', 'opacity-100', 'translate-y-0');
      });

      notifBubbleTimer = setTimeout(() => {
        hideNotifBubble(false);
      }, 3000);
    }, 1000);
  }

  async function loadNotifications() {
    const res = await api('notifications');
    if (!res.ok) return;
    state.notifications = res.notifications || [];
    state.unreadCount = res.unread_count || 0;

    const badge = document.getElementById('notif-badge');
    if (state.unreadCount > 0) {
      badge.textContent = state.unreadCount > 9 ? '9+' : String(state.unreadCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    maybeShowNotifBubble();

    const listEl = document.getElementById('notif-list');
    if (state.notifications.length === 0) {
      listEl.innerHTML = '<div class="p-5 text-center text-xs text-[#71717A]">No tienes notificaciones todavía.</div>';
      return;
    }

    listEl.innerHTML = state.notifications
      .map((n) => {
        const unread = Number(n.is_read) === 0;
        const isInquiry = /consulta/i.test(String(n.title || ''));
        return `
          <button
            type="button"
            data-notif-id="${n.id}"
            data-notif-doc="${n.document_id || ''}"
            data-notif-kind="${isInquiry ? 'inquiry' : 'document'}"
            class="w-full text-left px-4 py-3 hover:bg-[#F9FAFB] transition-colors flex items-start gap-3 cursor-pointer ${unread ? 'bg-emerald-50/50' : ''}"
          >
            <span class="w-2 h-2 rounded-full mt-1.5 shrink-0 ${unread ? 'bg-emerald-500' : 'bg-gray-300'}"></span>
            <div class="min-w-0 flex-1">
              <p class="text-xs font-extrabold text-[#18181B]">${escapeHtml(n.title)}</p>
              <p class="text-[11px] text-[#52525B] mt-0.5 leading-snug">${escapeHtml(n.message)}</p>
            </div>
          </button>
        `;
      })
      .join('');
  }

  // --------------------------------------------------------------------------
  // Documentos agrupados por Mes y Año
  // --------------------------------------------------------------------------
  function populateYearsDropdown(years) {
    const sel = document.getElementById('filter-year');
    const current = sel.value;
    sel.innerHTML = '<option value="all">Todos los años</option>' +
      (years || []).map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join('');
    if ([...sel.options].some((o) => o.value === current)) {
      sel.value = current;
    }

    const zipYear = document.getElementById('zip-year');
    if (zipYear) {
      const yrList = (years && years.length) ? years : [String(new Date().getFullYear())];
      zipYear.innerHTML = yrList.map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join('') +
        '<option value="all">Todos los años</option>';
    }
  }

  function updateStaffBulkBar() {
    const bar = document.getElementById('staff-bulk-bar');
    const count = state.selectedDocIds.size;
    if (!bar) return;
    bar.classList.toggle('hidden', count === 0);
    document.getElementById('staff-bulk-count').textContent =
      `${count} ${count === 1 ? 'documento seleccionado' : 'documentos seleccionados'}`;
  }

  function renderStaffDocumentsTable() {
    const wrapper = document.getElementById('staff-documents-wrapper');
    const grouped = document.getElementById('documents-grouped-container');
    const emptyState = document.getElementById('documents-empty-state');
    const countLabel = document.getElementById('docs-count-label');
    const tbody = document.getElementById('staff-documents-tbody');
    const docs = state.documents || [];
    const isAdmin = isAdminUser();

    grouped.classList.add('hidden');
    countLabel.textContent = `${docs.length} ${docs.length === 1 ? 'documento' : 'documentos'}`;

    if (docs.length === 0) {
      wrapper.classList.add('hidden');
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');
    wrapper.classList.remove('hidden');

    const totalPages = Math.max(1, Math.ceil(docs.length / state.staffPageSize));
    if (state.staffPage > totalPages) state.staffPage = totalPages;
    const startIdx = (state.staffPage - 1) * state.staffPageSize;
    const pageDocs = docs.slice(startIdx, startIdx + state.staffPageSize);

    const statusOptions = ['Pendiente', 'Pagada', 'Aceptado', 'Entregado', 'En revisión', 'Rechazado'];

    tbody.innerHTML = pageDocs
      .map((doc) => {
        const checked = state.selectedDocIds.has(Number(doc.id));
        const seen = Number(doc.is_seen_by_client) === 1;
        const due = getDueMeta(doc);
        return `
          <tr class="hover:bg-[#F9FAFB] ${checked ? 'bg-zinc-100/70' : ''}">
            <td class="py-2.5 pl-3 pr-1.5 align-middle">
              <input type="checkbox" data-staff-check="${doc.id}" ${checked ? 'checked' : ''} class="w-4 h-4 accent-[#111111] cursor-pointer" />
            </td>
            <td class="py-2.5 px-2 align-middle whitespace-nowrap text-xs font-mono text-[#52525B]">
              ${escapeHtml(formatDate(doc.doc_date))}
              ${due ? `<span class="block mt-0.5 text-[10px] font-extrabold ${due.expired ? 'text-red-700' : 'text-[#71717A]'}">${escapeHtml(due.label)}</span>` : ''}
            </td>
            <td class="py-2.5 px-2 align-middle whitespace-nowrap max-w-[165px]">
              <span class="inline-block px-2 py-0.5 rounded-md text-[10px] font-extrabold ${docTypeClasses(doc.doc_type)}">${escapeHtml(doc.doc_type)}</span>
              <span class="block text-xs font-mono font-extrabold text-[#111111] mt-0.5 truncate" title="${escapeHtml(doc.doc_number)}">${escapeHtml(doc.doc_number)}</span>
            </td>
            <td class="py-2.5 px-2 align-middle max-w-[165px]">
              <button type="button" data-filter-by-client="${doc.user_id}" title="Filtrar solo este cliente" class="text-left font-bold text-xs text-[#18181B] hover:underline truncate block max-w-full cursor-pointer">
                ${escapeHtml(doc.client_name)}
              </button>
              <span class="block text-[10px] font-mono text-[#71717A] truncate">${escapeHtml(doc.client_cif || doc.client_email)}</span>
            </td>
            <td class="py-2.5 px-2 align-middle max-w-[180px]">
              <p class="font-semibold text-xs ${doc.title ? 'text-[#18181B]' : 'text-[#A1A1AA] italic'} truncate" title="${escapeHtml(doc.title || 'Sin comentario')}">${escapeHtml(doc.title || 'Sin comentario')}</p>
              <span class="block text-[10px] text-[#71717A] truncate">${escapeHtml(doc.sede)}</span>
              ${doc.internal_notes ? `<span class="mt-0.5 inline-block max-w-full truncate px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-semibold" title="${escapeHtml(doc.internal_notes)}">Nota interna: ${escapeHtml(doc.internal_notes)}</span>` : ''}
            </td>
            <td class="py-2.5 px-2 align-middle text-right whitespace-nowrap font-extrabold text-xs text-[#111111]">
              ${formatEuros(doc.amount)}
            </td>
            <td class="py-2.5 px-2 align-middle whitespace-nowrap">
              <select data-quick-status="${doc.id}" class="w-[108px] px-1.5 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer ${statusClasses(doc.status)}">
                <option value="" ${!doc.status ? 'selected' : ''}>-- Sin estado --</option>
                ${statusOptions.map((st) => `<option value="${st}" ${doc.status === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </td>
            <td class="py-2.5 px-2 align-middle text-center whitespace-nowrap">
              ${seen
                ? `<span title="Abierto por el cliente${doc.first_seen_at ? ' el ' + escapeHtml(doc.first_seen_at) : ''}" class="inline-block px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200">✓ Visto</span>`
                : '<span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-500 border border-zinc-200">Sin abrir</span>'}
            </td>
            <td class="py-2.5 pl-2 pr-3 align-middle text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-1">
                <button type="button" data-doc-action="view" data-id="${doc.id}" title="Ver documento PDF" aria-label="Ver documento PDF" class="shrink-0 w-8 h-8 inline-flex items-center justify-center rounded-lg bg-white hover:bg-[#F4F4F5] border border-[#E5E7EB] transition-transform hover:scale-105 cursor-pointer">
                  <img src="assets/img/icon-pdf.avif" alt="Ver PDF" class="w-5 h-5 shrink-0 object-contain rounded" />
                </button>
                <button type="button" data-doc-action="resend_email" data-id="${doc.id}" title="Reenviar por email" aria-label="Reenviar por email" class="shrink-0 w-8 h-8 inline-flex items-center justify-center rounded-lg bg-white hover:bg-[#F4F4F5] border border-[#E5E7EB] text-[#18181B] cursor-pointer">
                  <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                </button>
                ${due && due.isOverdueInvoice ? `<button type="button" data-doc-action="remind" data-id="${doc.id}" title="Enviar recordatorio de pago" class="shrink-0 px-2 py-1 rounded-lg text-[10px] font-extrabold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">Recordar</button>` : ''}
                <button type="button" data-doc-action="edit" data-id="${doc.id}" class="shrink-0 px-2 py-1.5 rounded-lg text-[11px] font-bold text-[#18181B] bg-[#F4F4F5] hover:bg-[#E4E4E7] cursor-pointer">Editar</button>
                ${isAdmin ? `<button type="button" data-doc-action="delete" data-id="${doc.id}" title="Enviar a Papelera (14 días)" class="shrink-0 px-2 py-1.5 rounded-lg text-[11px] font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">×</button>` : ''}
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    const endIdx = Math.min(docs.length, startIdx + pageDocs.length);
    document.getElementById('staff-page-info').textContent = `Mostrando ${startIdx + 1}–${endIdx} de ${docs.length}`;
    document.getElementById('staff-page-num').textContent = `${state.staffPage} / ${totalPages}`;
    document.getElementById('staff-prev-page').disabled = state.staffPage <= 1;
    document.getElementById('staff-next-page').disabled = state.staffPage >= totalPages;

    const allChecked = pageDocs.length > 0 && pageDocs.every((d) => state.selectedDocIds.has(Number(d.id)));
    document.getElementById('staff-select-all').checked = allChecked;
    updateStaffBulkBar();
  }

  function renderGroupedDocuments() {
    if (isStaffUser()) {
      renderStaffDocumentsTable();
      return;
    }
    document.getElementById('staff-documents-wrapper').classList.add('hidden');
    document.getElementById('documents-grouped-container').classList.remove('hidden');

    const container = document.getElementById('documents-grouped-container');
    const emptyState = document.getElementById('documents-empty-state');
    const countLabel = document.getElementById('docs-count-label');
    const docs = state.documents || [];
    const isStaff = isStaffUser();
    const isAdmin = isAdminUser();

    countLabel.textContent = `${docs.length} ${docs.length === 1 ? 'documento' : 'documentos'}`;

    if (docs.length === 0) {
      container.innerHTML = '';
      emptyState.classList.remove('hidden');
      return;
    }
    emptyState.classList.add('hidden');

    // Agrupar por YYYY-MM manteniendo el orden descendente
    const groups = new Map();
    for (const d of docs) {
      const key = String(d.doc_date || '').slice(0, 7) || 'sin-fecha';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(d);
    }

    let html = '';
    for (const [key, items] of groups.entries()) {
      const label = key === 'sin-fecha' ? 'Sin fecha' : monthYearLabel(`${key}-01`);
      const groupSum = items.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);

      html += `
        <div class="bg-white rounded-3xl border border-[#E5E7EB] shadow-sm overflow-hidden">
          <div class="px-5 sm:px-6 py-3.5 bg-[#F9FAFB] border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2.5">
              <span class="w-2.5 h-2.5 rounded-full bg-[#111111]"></span>
              <h3 class="text-sm sm:text-base font-extrabold text-[#18181B]">${escapeHtml(label)}</h3>
              <span class="text-xs font-bold text-[#71717A]">(${items.length} ${items.length === 1 ? 'archivo' : 'archivos'})</span>
            </div>
            <span class="text-xs font-extrabold text-[#3F3F46]">Subtotal: ${formatEuros(groupSum)}</span>
          </div>

          <div class="divide-y divide-[#F3F4F6]">
            ${items.map((doc) => {
              const isNew = !isStaff && Number(doc.is_seen_by_client) === 0;
              const canAccept = !isStaff && doc.doc_type === 'Presupuesto' && doc.status !== 'Aceptado';
              const dlUrl = `${API_URL}?action=download&id=${doc.id}`;
              return `
                <div class="p-4 sm:px-6 sm:py-4 hover:bg-[#F9FAFB]/70 transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div class="min-w-0 flex-1 space-y-1.5">
                    <div class="flex flex-wrap items-center gap-2">
                      ${isNew ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-600 text-white">Nuevo</span>' : ''}
                      <span class="px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold ${docTypeClasses(doc.doc_type)}">${escapeHtml(doc.doc_type)}</span>
                      <span class="text-xs font-semibold text-[#71717A]">${escapeHtml(formatDate(doc.doc_date))}</span>
                      ${doc.status ? `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${statusClasses(doc.status)}">${escapeHtml(doc.status)}</span>` : ''}
                      ${(() => { const due = getDueMeta(doc); return due ? `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${due.expired ? 'bg-red-50 text-red-700 border-red-200' : 'bg-zinc-100 text-zinc-700 border-zinc-200'}">${escapeHtml(due.label)}</span>` : ''; })()}
                    </div>
                    <p class="text-base sm:text-lg font-extrabold font-mono text-[#111111] leading-snug">${escapeHtml(doc.doc_number)}</p>
                    ${doc.title ? `<p class="text-xs sm:text-sm font-medium text-[#3F3F46] leading-snug">${escapeHtml(doc.title)}</p>` : ''}
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#71717A]">
                      <span>${escapeHtml(doc.sede)}</span>
                      ${isStaff ? `<span>· <strong class="text-[#18181B]">${escapeHtml(doc.client_name)}</strong> (${escapeHtml(doc.client_email)})</span>` : ''}
                      ${isStaff ? (Number(doc.is_seen_by_client) === 1
                        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200">✓ Visto por cliente${doc.first_seen_at ? ' (' + escapeHtml(doc.first_seen_at.slice(0, 10)) + ')' : ''}</span>`
                        : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-600 border border-zinc-200">Sin abrir</span>') : ''}
                      ${doc.notes ? `<span class="truncate max-w-md">· ${escapeHtml(doc.notes)}</span>` : ''}
                    </div>
                  </div>

                  <div class="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-3 shrink-0">
                    <div class="text-left lg:text-right mr-2">
                      <span class="block text-[10px] font-bold uppercase text-[#71717A]">Importe</span>
                      <span class="text-base font-extrabold text-[#111111]">${formatEuros(doc.amount)}</span>
                    </div>

                    <div class="flex flex-wrap items-center gap-1.5">
                      <button type="button" data-doc-action="view" data-id="${doc.id}" title="Ver documento PDF" aria-label="Ver documento PDF" class="inline-flex items-center justify-center p-1.5 rounded-xl bg-white hover:bg-[#F4F4F5] border border-[#E5E7EB] transition-transform hover:scale-105 cursor-pointer">
                        <img src="assets/img/icon-pdf.avif" alt="Ver PDF" class="w-7 h-7 object-contain rounded" />
                      </button>
                      <a href="${dlUrl}" class="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold text-[#18181B] bg-[#F4F4F5] hover:bg-[#E4E4E7] border border-[#E5E7EB]">
                        <span>Descargar</span>
                      </a>
                      ${canAccept ? `
                        <button type="button" data-doc-action="accept" data-id="${doc.id}" class="px-3 py-2 rounded-xl text-xs font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer">
                          ✓ Aceptar
                        </button>
                        <button type="button" data-doc-action="reject" data-id="${doc.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">
                          Rechazar / Modificar
                        </button>
                      ` : ''}
                      ${!isStaff && ['Factura', 'Factura Proforma', 'Factura Simplificada'].includes(doc.doc_type) && doc.status === 'Pendiente' ? `
                        <button type="button" data-doc-action="bank" data-id="${doc.id}" class="px-3 py-2 rounded-xl text-xs font-extrabold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 cursor-pointer">
                          Datos transferencia
                        </button>
                      ` : ''}
                      ${!isStaff ? `
                        <button type="button" data-doc-action="inquiry" data-id="${doc.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-[#3F3F46] bg-white hover:bg-[#F4F4F5] border border-[#D1D5DB] cursor-pointer">
                          Consultar
                        </button>
                      ` : `
                        <button type="button" data-doc-action="edit" data-id="${doc.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-[#18181B] bg-white hover:bg-[#F4F4F5] border border-[#D1D5DB] cursor-pointer">
                          Editar
                        </button>
                        ${isAdmin ? `
                          <button type="button" data-doc-action="delete" data-id="${doc.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">
                            Borrar
                          </button>
                        ` : ''}
                      `}
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    container.innerHTML = html;
  }

  async function loadDocuments() {
    const query = {
      q: document.getElementById('filter-search').value.trim(),
      doc_type: state.activeDocType,
      year: document.getElementById('filter-year').value,
      month: document.getElementById('filter-month').value,
      sede: document.getElementById('filter-sede').value,
      status: document.getElementById('filter-status').value,
    };
    if (isStaffUser()) {
      const cid = document.getElementById('filter-client').value;
      if (cid && cid !== '0') query.client_id = cid;
    }

    const res = await api('list_documents', { query });
    if (!res.ok) {
      showToast(res.error || 'Error al cargar documentos.', 'error');
      return;
    }

    state.documents = res.documents || [];
    if (res.bank_info) state.bankInfo = res.bank_info;

    // Renderizar Banner Global si está activo
    const bannerBox = document.getElementById('global-banner-box');
    if (res.global_banner && res.global_banner.enabled) {
      document.getElementById('global-banner-text').textContent = res.global_banner.text;
      const stStyle = res.global_banner.style === 'warning'
        ? 'bg-amber-50 border-amber-300 text-amber-950'
        : (res.global_banner.style === 'success'
          ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
          : 'bg-[#111111] border-[#27272A] text-white');
      bannerBox.className = `mb-5 rounded-2xl px-5 py-3.5 border text-xs sm:text-sm font-bold flex items-center gap-3 shadow-xs ${stStyle}`;
    } else {
      bannerBox.classList.add('hidden');
    }

    populateYearsDropdown(res.years || []);

    const st = res.stats || {};
    const isStaff = isStaffUser();
    document.getElementById('kpi-facturas').textContent = String(st.facturas || 0);
    document.getElementById('kpi-presupuestos').textContent = String(st.presupuestos || 0);
    document.getElementById('kpi-albaranes').textContent = String(st.albaranes || 0);

    if (isStaff) {
      document.getElementById('kpi-euros-label').textContent = 'Importe Total';
      document.getElementById('kpi-euros').textContent = formatEuros(st.total_euros || 0);
      document.getElementById('kpi-euros-sub').textContent = 'Suma de documentos';
      if (res.admin_summary) {
        document.getElementById('exec-open-inquiries').textContent = String(res.admin_summary.open_inquiries || 0);
        document.getElementById('exec-pending-quotes').textContent = String(res.admin_summary.pending_quotes || 0);
        document.getElementById('exec-pending-clients').textContent = String(res.admin_summary.pending_clients || 0);
        const trashLbl = document.getElementById('trash-btn-label');
        if (trashLbl) trashLbl.textContent = `Papelera (${res.admin_summary.trash_count || 0})`;
        document.getElementById('exec-pending-invoices').textContent = String(res.admin_summary.pending_invoices || 0);
      }
    } else {
      document.getElementById('kpi-euros-label').textContent = 'Pendiente de Pago';
      document.getElementById('kpi-euros').textContent = formatEuros(st.pending_invoices_euros || 0);
      document.getElementById('kpi-euros-sub').textContent = `${st.pending_invoices_count || 0} ${(st.pending_invoices_count || 0) === 1 ? 'factura pendiente' : 'facturas pendientes'}`;
    }

    const unseenPill = document.getElementById('dash-unseen-pill');
    if (!isStaff && (st.unseen || 0) > 0) {
      document.getElementById('dash-unseen-text').textContent = `${st.unseen} ${st.unseen === 1 ? 'archivo nuevo' : 'archivos nuevos'}`;
      unseenPill.classList.remove('hidden');
    } else {
      unseenPill.classList.add('hidden');
    }

    renderGroupedDocuments();
  }

  // --------------------------------------------------------------------------
  // Visor PDF y Acciones sobre Documentos
  // --------------------------------------------------------------------------
  function openPdfViewer(docId) {
    const doc = state.documents.find((d) => Number(d.id) === Number(docId));
    if (!doc) return;
    if (!isStaffUser()) {
      doc.is_seen_by_client = 1;
    }
    state.viewingDoc = doc;
    const isAdmin = state.user?.role === 'admin';

    document.getElementById('pdf-modal-type').textContent = doc.doc_type;
    document.getElementById('pdf-modal-number').textContent = `${doc.doc_number} · ${formatDate(doc.doc_date)} · ${formatEuros(doc.amount)}`;
    document.getElementById('pdf-modal-title').textContent = doc.title;
    document.getElementById('pdf-modal-download-link').href = `${API_URL}?action=download&id=${doc.id}`;
    document.getElementById('pdf-viewer-iframe').src = `${API_URL}?action=download&id=${doc.id}&inline=1`;

    const acceptBtn = document.getElementById('pdf-modal-accept-btn');
    const rejectBtn = document.getElementById('pdf-modal-reject-btn');
    const inqBtn = document.getElementById('pdf-modal-inquiry-btn');
    const showQuoteActions = !isAdmin && doc.doc_type === 'Presupuesto' && doc.status !== 'Aceptado';
    acceptBtn.classList.toggle('hidden', !showQuoteActions);
    rejectBtn.classList.toggle('hidden', !showQuoteActions);
    inqBtn.classList.toggle('hidden', isAdmin);

    openModal('pdf-viewer-modal');

    // Al abrir el PDF, el backend lo marca como visto y lee su notificación: refrescar badges
    if (!isAdmin && Number(doc.is_seen_by_client) === 0) {
      setTimeout(() => {
        loadDocuments();
        loadNotifications();
      }, 600);
    }
  }

  function openQuoteMustViewModal(doc, actionLabel = 'aceptar o rechazar') {
    state.pendingMustViewDocId = Number(doc.id);
    document.getElementById('quote-must-view-desc').textContent =
      `Antes de ${actionLabel} el presupuesto ${doc.doc_number}, debes abrirlo y revisar su contenido completo en PDF.`;
    openModal('quote-must-view-modal');
  }

  function requestAcceptQuote(docId) {
    const doc = state.documents.find((d) => Number(d.id) === Number(docId));
    if (!doc) return;
    if (!isStaffUser() && Number(doc.is_seen_by_client) === 0) {
      openQuoteMustViewModal(doc, 'aceptar');
      return;
    }
    state.pendingAcceptQuoteId = Number(doc.id);
    const extraTitle = doc.title ? ` ("${doc.title}")` : '';
    document.getElementById('quote-accept-confirm-desc').textContent =
      `Vas a aceptar el presupuesto ${doc.doc_number}${extraTitle} por un importe de ${formatEuros(doc.amount)}. Al confirmar, avisaremos automáticamente al equipo de Millán Chiclana.`;
    openModal('quote-accept-confirm-modal');
  }

  async function acceptQuote(docId, triggerBtn = null) {
    return withActionLock(`accept_quote_${docId}`, triggerBtn, async () => {
      const res = await api('accept_quote', { method: 'POST', body: { document_id: Number(docId) } });
      if (!res.ok) {
        showToast(res.error || 'No se pudo aceptar el presupuesto.', 'error');
        return;
      }
      closeModal('quote-accept-confirm-modal');
      closeModal('pdf-viewer-modal');
      showToast(res.message);
      await loadDocuments();
    });
  }

  function openRejectQuoteModal(docId) {
    const doc = state.documents.find((d) => Number(d.id) === Number(docId));
    if (!doc) return;
    if (!isStaffUser() && Number(doc.is_seen_by_client) === 0) {
      openQuoteMustViewModal(doc, 'rechazar o modificar');
      return;
    }
    document.getElementById('rej-doc-id').value = String(doc.id);
    document.getElementById('reject-quote-doc-label').textContent = `${doc.doc_number}${doc.title ? ' — ' + doc.title : ''}`;
    document.getElementById('rej-reason').value = '';
    document.getElementById('reject-quote-error').classList.add('hidden');
    const defaultRadio = document.querySelector('input[name="reject_mode"][value="modificar"]');
    if (defaultRadio) defaultRadio.checked = true;
    openModal('reject-quote-modal');
  }

  // Extrae texto de la primera página de un PDF usando PDF.js; si el PDF es una imagen escaneada (sin capa de texto),
  // renderiza la página a canvas y ejecuta OCR automático con Tesseract.js en español.
  async function extractPdfFirstPageText(file, onProgress = null) {
    if (!window.pdfjsLib) return '';
    try {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      const buf = await file.arrayBuffer();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
      const page = await pdf.getPage(1);
      const content = await page.getTextContent();

      // Reconstruir líneas aproximadas respetando saltos verticales (transform[5])
      const lines = [];
      let currentY = null;
      let currentLine = [];
      for (const item of content.items) {
        const y = Math.round(item.transform?.[5] ?? 0);
        if (currentY !== null && Math.abs(y - currentY) > 4) {
          lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
          currentLine = [];
        }
        currentY = y;
        if (item.str) currentLine.push(item.str);
      }
      if (currentLine.length) {
        lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
      }
      const directText = lines.filter(Boolean).join('\n');

      // Si el PDF ya contiene texto seleccionable suficiente, devolverlo al instante
      if (directText.replace(/\s+/g, '').length >= 40) {
        return directText;
      }

      // PDF de imagen (sin capa de texto, como facturas exportadas desde ERP): ejecutar OCR
      if (!window.Tesseract) return directText;
      if (onProgress) onProgress('PDF de imagen detectado · Leyendo datos con OCR...');

      const viewport = page.getViewport({ scale: 2.2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;

      const ocrResult = await window.Tesseract.recognize(canvas, 'spa', {
        logger: (m) => {
          if (onProgress && m.status === 'recognizing text' && typeof m.progress === 'number') {
            onProgress(`Leyendo factura con OCR (${Math.round(m.progress * 100)}%)...`);
          }
        },
      });
      return (ocrResult?.data?.text || '').trim();
    } catch (_) {
      return '';
    }
  }

  // Parser específico y tolerante a OCR para las facturas, presupuestos y albaranes de Millán Chiclana
  function parseMillanInvoiceText(pdfText) {
    const out = {
      docType: null,
      docNumber: '',
      docDate: '',
      amount: 0,
      status: '',
      title: '',
      notes: '',
      nif: '',
      clientCode: '',
      clientName: '',
      address: '',
      street: '',
      postalCode: '',
      city: '',
      province: '',
      country: 'España',
      clientType: 'Profesional',
    };
    if (!pdfText) return out;

    const MILLAN_CIF = 'B72232101';
    const cleanLines = pdfText
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    // 1. Tipo y Número de documento (ej. FACTURA: MC/2026-12.61, FACTURA PROFORMA, RECTIFICATIVA, etc.)
    const docMatch = pdfText.match(/\b(FACTURA\s+PROFORMA|FACTURA\s+RECTIFICATIVA|FACTURA\s+SIMPLIFICADA|NOTA\s+DE\s+ABONO|PROFORMA|RECTIFICATIVA|FACTURA|PRESUPUESTO|ALBAR[AÁ]N|PEDIDO)\s*[:;]\s*([A-Z0-9\/._-]{4,30})/i);
    if (docMatch) {
      const rawT = docMatch[1].replace(/\s+/g, ' ').toUpperCase();
      if (rawT.includes('PROFORMA')) out.docType = 'Factura Proforma';
      else if (rawT.includes('RECTIFICATIVA')) out.docType = 'Factura Rectificativa';
      else if (rawT.includes('SIMPLIFICADA')) out.docType = 'Factura Simplificada';
      else if (rawT.includes('ABONO')) out.docType = 'Nota de Abono';
      else if (rawT.startsWith('PRE')) out.docType = 'Presupuesto';
      else if (rawT.startsWith('ALB')) out.docType = 'Albarán';
      else if (rawT.startsWith('PED')) out.docType = 'Pedido';
      else out.docType = 'Factura';
      out.docNumber = docMatch[2].trim();
    } else if (/\bFACTURA\s+PROFORMA\b/i.test(pdfText)) {
      out.docType = 'Factura Proforma';
    } else if (/\bFACTURA\s+RECTIFICATIVA\b/i.test(pdfText)) {
      out.docType = 'Factura Rectificativa';
    } else if (/\bFACTURA\s+SIMPLIFICADA\b/i.test(pdfText)) {
      out.docType = 'Factura Simplificada';
    } else if (/\bNOTA\s+DE\s+ABONO\b/i.test(pdfText)) {
      out.docType = 'Nota de Abono';
    }

    // 2. Fecha (ej. FECHA: 28/12/2026)
    const dateMatch = pdfText.match(/\bFECHA\s*[:;]\s*(\d{2})[\/.-](\d{2})[\/.-](\d{4})/i)
      || pdfText.match(/\b(\d{2})\/(\d{2})\/(20\d{2})\b/);
    if (dateMatch) {
      out.docDate = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`;
    }

    // 3. Importe total (buscar importes europeos con € o tras "Total Factura")
    const euroMatches = [...pdfText.matchAll(/(\d{1,3}(?:\.\d{3})*,\d{2})\s*€/g)];
    let bestAmount = 0;
    if (euroMatches.length) {
      const last = euroMatches[euroMatches.length - 1][1];
      bestAmount = parseFloat(last.replace(/\./g, '').replace(',', '.')) || 0;
    } else {
      // Respaldo OCR si el símbolo € se cortó en el borde derecho: buscar última cifra grande tras Base Imp / IVA
      const allNums = [...pdfText.matchAll(/\b(\d{1,3}(?:\.\d{3})*,\d{2})\b/g)]
        .map((m) => parseFloat(m[1].replace(/\./g, '').replace(',', '.')))
        .filter((n) => !Number.isNaN(n) && n > 0);
      if (allNums.length) {
        bestAmount = Math.max(...allNums);
      }
    }
    if (bestAmount > 0) out.amount = bestAmount;

    // 4. Salida y Forma de Pago
    const notesParts = [];
    const salidaMatch = pdfText.match(/\bSALIDA\s*[:;]\s*([A-Z0-9\/._-]+)/i);
    if (salidaMatch) notesParts.push(`Salida: ${salidaMatch[1]}`);
    const pagoMatch = pdfText.match(/Forma\s+de\s+Pago\s*[:;]\s*([^\n]+)/i);
    if (pagoMatch) {
      const pagoTxt = pagoMatch[1].trim();
      notesParts.push(`Forma de pago: ${pagoTxt}`);
      if (/CONTADO|PAGAD|TARJETA/i.test(pagoTxt)) {
        out.status = 'Pagada';
      }
    }
    out.notes = notesParts.join(' · ');

    // 5. NIF/CIF del cliente (ignorando el CIF propio de Millán B72232101)
    const nifTagged = [...pdfText.matchAll(/\b(?:N[I1]F|C[I1]F|DN[I1])\s*[:;]\s*([A-Z0-9.-]{7,13})\b/gi)]
      .map((m) => m[1].toUpperCase().replace(/[\s.-]+/g, ''))
      .filter((id) => id !== MILLAN_CIF && /^([0-9]{8}[A-Z]|[XYZ][0-9]{7}[A-Z]|[ABCDEFGHJNPQRSUVW][0-9]{7}[0-9A-J])$/.test(id));
    if (nifTagged.length) {
      out.nif = nifTagged[0];
    } else {
      const anyIds = [...pdfText.matchAll(/\b([0-9]{8}[A-Z]|[XYZ][0-9]{7}[A-Z]|[ABCDEFGHJNPQRSUVW][0-9]{7}[0-9A-J])\b/g)]
        .map((m) => m[1].toUpperCase())
        .filter((id) => id !== MILLAN_CIF);
      if (anyIds.length) out.nif = anyIds[0];
    }
    if (out.nif && /^([0-9]{8}[A-Z]|[XYZ][0-9]{7}[A-Z])$/.test(out.nif)) {
      out.clientType = 'Particular';
    }

    // 6. Nombre/Razón social + Código de cliente entre paréntesis (ej. MONTERO RODRIGUEZ, RAFAEL (3447))
    const clientLineMatch = pdfText.match(/([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9 ,.&'-]{3,75})\s*\(\s*(\d{2,8})\s*\)/);
    if (clientLineMatch) {
      // Quitar posibles prefijos de la caja izquierda si OCR juntó columnas en una línea
      let rawName = clientLineMatch[1].trim();
      rawName = rawName.replace(/^.*?(?:FACTURA|FECHA|P[aá]gina)\s*[:;]?\s*[A-Z0-9\/._-]*\s*/i, '').trim();
      out.clientName = rawName;
      out.clientCode = clientLineMatch[2].trim();
    }

    // 7. Domicilio (líneas entre el nombre del cliente y NIF:)
    const nifIdx = cleanLines.findIndex((l) => /\b(?:N[I1]F|C[I1]F|DN[I1])\s*[:;]/i.test(l) || (out.nif && l.includes(out.nif)));
    const nameIdx = out.clientName
      ? cleanLines.findIndex((l) => l.toUpperCase().includes(out.clientName.slice(0, 12).toUpperCase()))
      : -1;
    if (nameIdx !== -1 && nifIdx > nameIdx) {
      const addrLines = cleanLines
        .slice(nameIdx + 1, nifIdx)
        .map((l) => l.replace(/^.*?(?:FECHA|P[aá]gina)\s*[:;]?\s*[\d\/.-]+\s*/i, '').trim())
        .filter((l) => l.length >= 4 && !/^(?:FACTURA|FECHA|P[aá]gina|MILLAN|AVDA BAHIA)/i.test(l));
      if (addrLines.length) {
        out.address = addrLines.join(', ');
        out.street = addrLines[0] || '';
        const cpLine = addrLines.find((l) => /\b\d{5}\b/.test(l)) || '';
        const cpMatch = cpLine.match(/\b(\d{5})\s+([^(]+?)(?:\s*\(([^)]+)\))?$/);
        if (cpMatch) {
          out.postalCode = cpMatch[1].trim();
          out.city = cpMatch[2].trim();
          out.province = (cpMatch[3] || '').trim();
        }
      }
    }

    // 8. Concepto principal (primera línea de artículo tras código 06.09.xxxx)
    const itemMatch = pdfText.match(/\b\d{2}\.\d{2}\.\d{4,}\s+([A-ZÁÉÍÓÚÑ0-9: ,.-]{6,85})/i);
    if (itemMatch) {
      const cleanConcept = itemMatch[1].replace(/\s+\d+,\d{2}.*$/, '').trim();
      if (cleanConcept.length >= 4) out.title = cleanConcept;
    }

    return out;
  }

  function findMatchingClient(parsed) {
    if (!parsed) return null;
    const normNif = String(parsed.nif || '').toUpperCase().replace(/[\s.-]+/g, '');
    const normCode = String(parsed.clientCode || '').trim();
    const normName = String(parsed.clientName || '').toUpperCase().trim();

    return state.clients.find((c) => {
      const cNif = String(c.cif || '').toUpperCase().replace(/[\s.-]+/g, '');
      const cCode = String(c.client_code || '').trim();
      const cName = String(c.name || '').toUpperCase().trim();
      if (normNif && cNif && cNif === normNif) return true;
      if (normCode && cCode && cCode === normCode) return true;
      if (normName.length >= 8 && cName && (cName.includes(normName) || normName.includes(cName))) return true;
      return false;
    }) || null;
  }

  // Autocompletado inteligente: lee el contenido real del PDF de Millán (con OCR automático si es imagen)
  async function applySmartPdfMetadata(file) {
    if (!file) return;
    const kb = Math.max(1, Math.round(file.size / 1024));
    const metaEl = document.getElementById('adoc-file-meta');
    document.getElementById('adoc-file-name').textContent = `${file.name} (${kb} KB)`;
    metaEl.textContent = 'Analizando PDF de Millán...';
    document.getElementById('adoc-dropzone-empty').classList.add('hidden');
    document.getElementById('adoc-dropzone-selected').classList.remove('hidden');

    const detected = [];
    const pdfText = await extractPdfFirstPageText(file, (statusMsg) => {
      metaEl.textContent = statusMsg;
    });
    const parsed = parseMillanInvoiceText(pdfText);

    if (parsed.docType) {
      document.getElementById('adoc-type').value = parsed.docType;
    }
    if (parsed.docNumber) {
      document.getElementById('adoc-number').value = parsed.docNumber;
      detected.push(`${parsed.docType || 'Doc'} ${parsed.docNumber}`);
    }
    if (parsed.docDate) {
      document.getElementById('adoc-date').value = parsed.docDate;
      detected.push(`Fecha ${formatDate(parsed.docDate)}`);
    }
    if (parsed.amount > 0) {
      document.getElementById('adoc-amount').value = parsed.amount.toFixed(2);
      detected.push(formatEuros(parsed.amount));
    }
    if (parsed.status) {
      document.getElementById('adoc-status').value = parsed.status;
      detected.push(parsed.status);
    }
    if (parsed.notes && !document.getElementById('adoc-notes').value.trim()) {
      document.getElementById('adoc-notes').value = parsed.notes;
    }
    if (parsed.title && !document.getElementById('adoc-title').value.trim()) {
      document.getElementById('adoc-title').value = parsed.title;
      detected.push('Concepto');
    }

    if (!state.editingDocId && (parsed.nif || parsed.clientCode || parsed.clientName)) {
      const matched = findMatchingClient(parsed);
      if (matched) {
        const existingRadio = document.querySelector('input[name="client_mode"][value="existing"]');
        if (existingRadio) {
          existingRadio.checked = true;
          document.getElementById('adoc-existing-client-box').classList.remove('hidden');
          document.getElementById('adoc-new-client-box').classList.add('hidden');
        }
        document.getElementById('adoc-client-id').value = String(matched.id);
        syncClientPickerTriggers();
        detected.push(`Cliente detectado: ${matched.name}`);
      } else if (parsed.nif || parsed.clientName) {
        const newRadio = document.querySelector('input[name="client_mode"][value="new"]');
        if (newRadio) {
          newRadio.checked = true;
          document.getElementById('adoc-existing-client-box').classList.add('hidden');
          document.getElementById('adoc-new-client-box').classList.remove('hidden');
        }
        if (parsed.clientName) document.getElementById('adoc-new-name').value = parsed.clientName;
        if (parsed.clientCode) document.getElementById('adoc-new-code').value = parsed.clientCode;
        if (parsed.nif) document.getElementById('adoc-new-cif').value = parsed.nif;
        if (parsed.street) document.getElementById('adoc-new-street').value = parsed.street;
        if (parsed.postalCode) document.getElementById('adoc-new-postal').value = parsed.postalCode;
        geoControllers['adoc-new']?.setValues({
          country: parsed.country || 'España',
          province: parsed.province || 'Cádiz',
          city: parsed.city || '',
        });
        document.getElementById('adoc-new-type').value = parsed.clientType;
        detected.push(`Cliente nuevo precargado (${parsed.nif || parsed.clientName}) — falta solo el email`);
      }
    }

    // Respaldo por nombre de archivo si faltaron datos
    const rawName = file.name.replace(/\.pdf$/i, '');
    if (!document.getElementById('adoc-number').value.trim()) {
      const numMatch = rawName.match(/\b((?:MC|MS|FAC|FRA|PRE|PPTO|ALB)[-_\/]?\d{2,4}[-_.]\d{1,6}(?:\.\d{1,4})?)\b/i);
      if (numMatch) {
        document.getElementById('adoc-number').value = numMatch[1].toUpperCase().replace(/_/g, '-');
        detected.push(`Nº ${numMatch[1]}`);
      }
    }
    const titleInput = document.getElementById('adoc-title');
    if (!titleInput.value.trim()) {
      const cleanTitle = rawName.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (cleanTitle.length >= 3) {
        titleInput.value = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);
      }
    }

    metaEl.textContent = detected.length
      ? `Detectado: ${detected.join(' · ')}`
      : 'PDF listo para subir (completa los datos manualmente)';
  }

  function resetDropzoneUi() {
    const input = document.getElementById('adoc-pdf');
    if (input) input.value = '';
    document.getElementById('adoc-dropzone-empty')?.classList.remove('hidden');
    document.getElementById('adoc-dropzone-selected')?.classList.add('hidden');
  }

  function openInquiryModal(docId) {
    const doc = state.documents.find((d) => Number(d.id) === Number(docId));
    if (!doc) return;
    document.getElementById('inq-doc-id').value = String(doc.id);
    document.getElementById('inquiry-doc-label').textContent = `${doc.doc_type} ${doc.doc_number} — ${doc.title}`;
    document.getElementById('inq-message').value = '';
    document.getElementById('inquiry-error').classList.add('hidden');
    openModal('inquiry-modal');
  }

  // --------------------------------------------------------------------------
  // Funciones de Administrador (Clientes, Subida/Edición PDF, Consultas)
  // --------------------------------------------------------------------------
  function openBankTransferModal(docId) {
    const doc = state.documents.find((d) => Number(d.id) === Number(docId));
    if (!doc) return;
    document.getElementById('bank-doc-subtitle').textContent = `${doc.doc_number} · ${doc.title}`;
    document.getElementById('bank-holder').textContent = state.bankInfo.holder || 'Millán Servicios Montajes e Interiorismos S.L.';
    document.getElementById('bank-iban').textContent = state.bankInfo.iban || 'ES00 0000 0000 0000 0000 0000';
    document.getElementById('bank-amount').textContent = formatEuros(doc.amount);
    document.getElementById('bank-concept').textContent = doc.doc_number;
    openModal('bank-transfer-modal');
  }

  async function loadClientInquiries() {
    const res = await api('my_inquiries');
    if (!res.ok) return;
    const list = res.inquiries || [];
    const el = document.getElementById('client-inquiries-list');
    if (list.length === 0) {
      el.innerHTML = '<div class="p-8 text-center text-sm text-[#71717A]">Todavía no has enviado ninguna consulta sobre tus documentos.</div>';
      return;
    }
    el.innerHTML = list
      .map((i) => `
        <div data-inq-doc="${i.document_id}" class="p-5 space-y-2.5 transition-colors duration-500">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-[#111111] text-white">${escapeHtml(i.doc_number)}</span>
              <span class="text-xs font-bold text-[#52525B]">${escapeHtml(i.doc_title)}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${i.status === 'Respondida' ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}">${escapeHtml(i.status)}</span>
            </div>
            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-[#F4F4F5] text-[11px] font-bold text-[#3F3F46]">
              Enviado: ${escapeHtml(formatDateTimeEs(i.created_at))}
            </span>
          </div>
          <p class="text-sm text-[#18181B]"><strong>Tu mensaje:</strong> ${escapeHtml(i.message)}</p>
          ${i.admin_reply ? `
            <div class="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 text-xs sm:text-sm text-emerald-950">
              <p class="font-extrabold text-emerald-900 mb-0.5">Respuesta de Millán Chiclana:</p>
              <p>${escapeHtml(i.admin_reply)}</p>
            </div>
          ` : '<p class="text-xs text-[#71717A]">Pendiente de respuesta por parte de nuestro equipo.</p>'}
        </div>
      `)
      .join('');
  }

  function renderAdminClientsTable() {
    const q = (document.getElementById('admin-client-search')?.value || '').trim().toLowerCase();
    const typeF = document.getElementById('admin-client-type-filter')?.value || 'all';
    const statusF = document.getElementById('admin-client-status-filter')?.value || 'all';

    const filtered = state.clients.filter((c) => {
      if (typeF !== 'all' && (c.client_type || 'Profesional') !== typeF) return false;
      const isSuspended = Number(c.is_active) === 0;
      const isPassSet = Number(c.password_set) === 1;
      if (statusF === 'suspended' && !isSuspended) return false;
      if (statusF === 'active' && (isSuspended || !isPassSet)) return false;
      if (statusF === 'pending' && (isSuspended || isPassSet)) return false;
      if (q) {
        const hay = `${c.name} ${c.cif} ${c.email} ${c.address} ${c.phone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const tbody = document.getElementById('admin-clients-tbody');
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-sm text-[#71717A]">No se encontraron clientes con esos filtros.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map((c) => {
        const active = Number(c.password_set) === 1;
        const suspended = Number(c.is_active) === 0;
        const cType = c.client_type || 'Profesional';
        const statusBadge = suspended
          ? '<span class="px-2.5 py-1 rounded-full text-[11px] font-extrabold border bg-red-50 text-red-700 border-red-200">Suspendido</span>'
          : (active
            ? '<span class="px-2.5 py-1 rounded-full text-[11px] font-extrabold border bg-emerald-50 text-emerald-800 border-emerald-200">Activa</span>'
            : '<span class="px-2.5 py-1 rounded-full text-[11px] font-extrabold border bg-amber-50 text-amber-800 border-amber-200">Pendiente</span>');
        return `
          <tr class="hover:bg-[#F9FAFB] ${suspended ? 'opacity-70' : ''}">
            <td class="py-3.5 px-5">
              <div class="flex items-center gap-2 flex-wrap">
                <p class="font-extrabold text-[#18181B]">${escapeHtml(c.name)}</p>
                <span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold ${cType === 'Profesional' ? 'bg-[#111111] text-white' : 'bg-[#EDEDEF] text-[#3F3F46]'}">${escapeHtml(cType)}</span>
              </div>
              <p class="text-xs font-mono font-bold text-[#52525B] mt-0.5">${c.client_code ? 'Cód: ' + escapeHtml(c.client_code) + ' · ' : ''}CIF/DNI: ${escapeHtml(c.cif || '—')}</p>
              ${c.internal_notes ? `<p class="mt-1 inline-block max-w-xs truncate px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-semibold" title="${escapeHtml(c.internal_notes)}">Nota interna: ${escapeHtml(c.internal_notes)}</p>` : ''}
            </td>
            <td class="py-3.5 px-4 text-xs text-[#3F3F46] max-w-xs">${escapeHtml(c.address || '—')}</td>
            <td class="py-3.5 px-4 text-xs">
              <p class="font-semibold text-[#18181B]">${escapeHtml(c.email)}</p>
              <p class="text-[#52525B]">${escapeHtml(c.phone || 'Sin teléfono')}</p>
            </td>
            <td class="py-3.5 px-4">${statusBadge}</td>
            <td class="py-3.5 px-4 text-right font-extrabold text-[#111111]">${c.doc_count}</td>
            <td class="py-3.5 px-5 text-right whitespace-nowrap">
              <div class="inline-flex flex-wrap items-center justify-end gap-1.5">
                <button type="button" data-client-action="edit" data-id="${c.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#18181B] bg-[#F4F4F5] hover:bg-[#E4E4E7] cursor-pointer">Editar</button>
                <button type="button" data-client-action="resend" data-id="${c.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 cursor-pointer">Reenviar código</button>
                ${isAdminUser() ? `
                  <button type="button" data-client-action="toggle" data-id="${c.id}" data-active="${suspended ? '1' : '0'}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold ${suspended ? 'text-emerald-800 bg-emerald-50 border-emerald-200' : 'text-amber-800 bg-amber-50 border-amber-200'} border cursor-pointer">${suspended ? 'Reactivar' : 'Suspender'}</button>
                  <button type="button" data-client-action="delete" data-id="${c.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">Eliminar</button>
                ` : ''}
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  let clientPickerCtx = null;

  function normalizeSearchText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function findClientById(id) {
    const numId = Number(id) || 0;
    if (!numId) return null;
    return (state.clients || []).find((c) => Number(c.id) === numId) || null;
  }

  function syncClientPickerTriggers() {
    // 1. Selector en modal "Subir Nuevo Documento PDF"
    const adocIdEl = document.getElementById('adoc-client-id');
    const adocTitle = document.getElementById('adoc-client-picker-title');
    const adocSub = document.getElementById('adoc-client-picker-sub');
    const adocBtn = document.getElementById('btn-pick-adoc-client');
    if (adocIdEl && adocTitle && adocSub && adocBtn) {
      const cli = findClientById(adocIdEl.value);
      if (cli) {
        adocTitle.textContent = cli.name;
        adocTitle.className = 'text-sm font-extrabold text-[#111111] truncate';
        const parts = [];
        if (cli.cif) parts.push(`CIF/DNI: ${cli.cif}`);
        if (cli.client_code) parts.push(`Cód: ${cli.client_code}`);
        if (cli.email) parts.push(cli.email);
        adocSub.textContent = parts.join(' · ');
        adocSub.classList.remove('hidden');
        adocBtn.classList.add('border-emerald-400', 'bg-emerald-50/40');
        adocBtn.classList.remove('border-[#D1D5DB]');
      } else {
        adocIdEl.value = '0';
        adocTitle.textContent = state.clients.length
          ? 'Buscar y seleccionar cliente por CIF/DNI o nombre...'
          : 'Sin clientes registrados todavía';
        adocTitle.className = 'text-sm font-bold text-[#71717A] truncate';
        adocSub.textContent = '';
        adocSub.classList.add('hidden');
        adocBtn.classList.remove('border-emerald-400', 'bg-emerald-50/40');
        adocBtn.classList.add('border-[#D1D5DB]');
      }
    }

    // 2. Filtro "Filtrar por cliente" en panel de Documentos PDF
    const filterIdEl = document.getElementById('filter-client');
    const filterLabel = document.getElementById('filter-client-label');
    const clearBtn = document.getElementById('btn-clear-filter-client');
    if (filterIdEl && filterLabel && clearBtn) {
      const cli = findClientById(filterIdEl.value);
      if (cli) {
        filterLabel.textContent = `${cli.name}${cli.cif ? ' · ' + cli.cif : ''}`;
        filterLabel.className = 'text-xs sm:text-sm font-extrabold text-[#111111] truncate';
        clearBtn.classList.remove('hidden');
      } else {
        filterIdEl.value = '0';
        filterLabel.textContent = 'Todos los clientes';
        filterLabel.className = 'text-xs sm:text-sm font-semibold text-[#52525B] truncate';
        clearBtn.classList.add('hidden');
      }
    }
  }

  function renderClientPickerList() {
    const listEl = document.getElementById('client-picker-list');
    const countEl = document.getElementById('client-picker-count');
    const query = normalizeSearchText(document.getElementById('client-picker-search')?.value || '');
    const selectedId = Number(clientPickerCtx?.selectedId || 0);
    const clients = state.clients || [];

    const filtered = query
      ? clients.filter((c) => {
          const hay = normalizeSearchText(
            `${c.name || ''} ${c.cif || ''} ${c.client_code || ''} ${c.email || ''} ${c.phone || ''} ${c.city || ''}`
          );
          return hay.includes(query);
        })
      : clients;

    const MAX_RENDER = 80;
    const visible = filtered.slice(0, MAX_RENDER);
    countEl.textContent = filtered.length === 1
      ? '1 cliente encontrado'
      : `${filtered.length} clientes encontrados${filtered.length > MAX_RENDER ? ` (mostrando los primeros ${MAX_RENDER})` : ''}`;

    if (visible.length === 0) {
      listEl.innerHTML = `
        <div class="py-10 px-4 text-center space-y-1.5">
          <p class="text-sm font-extrabold text-[#18181B]">No se encontró ningún cliente</p>
          <p class="text-xs text-[#71717A]">Prueba a buscar por otro nombre, razón social, CIF/DNI o correo electrónico.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = visible
      .map((c) => {
        const isSel = Number(c.id) === selectedId;
        const typeBadge = c.client_type === 'Particular'
          ? '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#F4F4F5] text-[#52525B]">Particular</span>'
          : '<span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-[#111111] text-white">Profesional</span>';
        return `
          <button type="button" data-pick-client-id="${c.id}" class="w-full text-left px-3.5 py-3 rounded-2xl transition-colors flex items-center justify-between gap-3 cursor-pointer ${isSel ? 'bg-emerald-50 ring-1 ring-emerald-400' : 'hover:bg-[#F4F4F5]'}">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-extrabold text-sm text-[#111111] truncate">${escapeHtml(c.name)}</span>
                ${typeBadge}
                ${c.client_code ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[#EDEDEF] text-[#3F3F46]">#${escapeHtml(c.client_code)}</span>` : ''}
              </div>
              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-1 text-xs text-[#52525B]">
                <span class="font-mono font-extrabold text-[#18181B]">${escapeHtml(c.cif || 'Sin CIF/DNI')}</span>
                <span>·</span>
                <span class="truncate">${escapeHtml(c.email)}</span>
                ${c.city ? `<span>· ${escapeHtml(c.city)}</span>` : ''}
              </div>
            </div>
            ${isSel
              ? '<span class="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-600 text-white shrink-0">✓ Actual</span>'
              : '<span class="text-xs font-bold text-[#71717A] shrink-0">Elegir →</span>'}
          </button>
        `;
      })
      .join('');
  }

  function openClientPicker({ title = 'Seleccionar Cliente', selectedId = 0, allowAll = false, onSelect }) {
    clientPickerCtx = { selectedId: Number(selectedId) || 0, allowAll: Boolean(allowAll), onSelect };
    document.getElementById('client-picker-title').textContent = title;
    const searchInput = document.getElementById('client-picker-search');
    searchInput.value = '';
    document.getElementById('client-picker-all-btn').classList.toggle('hidden', !allowAll);
    renderClientPickerList();
    openModal('client-picker-modal');
    setTimeout(() => searchInput.focus(), 40);
  }

  async function loadAdminClients() {
    const res = await api('admin_list_clients');
    if (!res.ok) return;
    state.clients = res.clients || [];
    syncClientPickerTriggers();
    renderAdminClientsTable();
  }

  function renderAdminInquiriesList() {
    const list = state.inquiries || [];
    const el = document.getElementById('admin-inquiries-list');

    const pendingCount = list.filter((i) => i.status !== 'Respondida').length;
    const answeredCount = list.filter((i) => i.status === 'Respondida').length;

    document.querySelectorAll('#admin-inquiry-filter-pills button[data-inq-filter]').forEach((btn) => {
      const f = btn.getAttribute('data-inq-filter');
      const active = f === state.inquiryFilter;
      btn.className = active
        ? 'px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-[#111111] text-white cursor-pointer'
        : 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-[#EDEDEF] text-[#3F3F46] hover:bg-[#E4E4E7] cursor-pointer';
      if (f === 'all') btn.textContent = `Todas (${list.length})`;
      if (f === 'pending') btn.textContent = `Sin responder (${pendingCount})`;
      if (f === 'answered') btn.textContent = `Respondidas (${answeredCount})`;
    });

    const filtered = list.filter((i) => {
      if (state.inquiryFilter === 'pending') return i.status !== 'Respondida';
      if (state.inquiryFilter === 'answered') return i.status === 'Respondida';
      return true;
    });

    if (filtered.length === 0) {
      el.innerHTML = `<div class="p-8 text-center text-sm text-[#71717A]">${
        state.inquiryFilter === 'pending'
          ? 'No hay consultas sin responder.'
          : (state.inquiryFilter === 'answered' ? 'No hay consultas respondidas todavía.' : 'No hay consultas de clientes todavía.')
      }</div>`;
      return;
    }

    el.innerHTML = filtered
      .map((i) => {
        const isEditing = Number(state.editingInquiryId) === Number(i.id);
        const isAnswered = i.status === 'Respondida';
        return `
          <div class="p-5 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-[#111111] text-white">${escapeHtml(i.doc_number)}</span>
                <span class="text-xs font-bold text-[#18181B]">${escapeHtml(i.client_name)} (${escapeHtml(i.client_email)})</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${isAnswered ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}">${isAnswered ? 'Respondida' : 'Sin responder'}</span>
              </div>
              <div class="flex items-center gap-2">
                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F4F4F5] border border-[#E5E7EB] text-[11px] font-extrabold text-[#18181B]">
                  📅 ${escapeHtml(formatDateTimeEs(i.created_at))}
                </span>
                <button type="button" data-delete-inquiry="${i.id}" class="px-2.5 py-1 rounded-lg text-[11px] font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">
                  Borrar
                </button>
              </div>
            </div>

            <p class="text-sm font-medium text-[#18181B]">${escapeHtml(i.message)}</p>
            <p class="text-xs text-[#71717A]">Documento: <strong class="text-[#3F3F46]">${escapeHtml(i.doc_title)}</strong></p>

            ${(isAnswered && !isEditing) ? `
              <div class="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div class="text-xs sm:text-sm text-emerald-950">
                  <p><strong>Respuesta enviada:</strong> ${escapeHtml(i.admin_reply || 'Marcada como respondida')}</p>
                  ${i.replied_at ? `<p class="text-[11px] text-emerald-800 mt-0.5">Respondida el ${escapeHtml(formatDateTimeEs(i.replied_at))}</p>` : ''}
                </div>
                <button type="button" data-edit-inquiry="${i.id}" class="px-3 py-1.5 rounded-lg text-xs font-bold text-emerald-900 bg-white hover:bg-emerald-100 border border-emerald-300 shrink-0 cursor-pointer">
                  Editar respuesta
                </button>
              </div>
            ` : `
              <div class="flex flex-col sm:flex-row gap-2 pt-1">
                <input type="text" data-reply-input="${i.id}" value="${escapeHtml(isEditing ? (i.admin_reply || '') : '')}" placeholder="Escribe la respuesta para el cliente (le llegará notificación)..." class="flex-1 px-3.5 py-2 rounded-xl border border-[#D1D5DB] bg-[#F9FAFB] focus:bg-white focus:border-[#111111] focus:outline-none text-xs sm:text-sm" />
                <div class="flex items-center gap-1.5 shrink-0">
                  ${isEditing ? `<button type="button" data-cancel-edit-inquiry="${i.id}" class="px-3 py-2 rounded-xl text-xs font-bold text-[#3F3F46] bg-[#F4F4F5] hover:bg-[#E4E4E7] cursor-pointer">Cancelar</button>` : ''}
                  <button type="button" data-resolve-inquiry="${i.id}" class="px-4 py-2 rounded-xl text-xs font-extrabold btn-primary-green cursor-pointer">
                    ${isEditing ? 'Guardar respuesta' : 'Responder y notificar'}
                  </button>
                </div>
              </div>
            `}
          </div>
        `;
      })
      .join('');
  }

  async function loadAdminInquiries() {
    const res = await api('admin_list_inquiries');
    if (!res.ok) return;
    state.inquiries = res.inquiries || [];
    renderAdminInquiriesList();
  }

  function openAdminDocModal(docId = null) {
    state.editingDocId = docId;
    const form = document.getElementById('admin-doc-form');
    form.reset();
    resetDropzoneUi();
    document.getElementById('admin-doc-error').classList.add('hidden');

    if (docId) {
      const doc = state.documents.find((d) => Number(d.id) === Number(docId));
      if (!doc) return;
      document.getElementById('admin-doc-modal-title').textContent = `Editar ${doc.doc_number}`;
      document.getElementById('adoc-submit-btn').textContent = 'Guardar Cambios';
      document.getElementById('adoc-client-section').classList.add('hidden');
      document.getElementById('adoc-id').value = String(doc.id);
      document.getElementById('adoc-type').value = doc.doc_type;
      document.getElementById('adoc-number').value = doc.doc_number;
      document.getElementById('adoc-date').value = doc.doc_date;
      document.getElementById('adoc-title').value = doc.title;
      document.getElementById('adoc-amount').value = doc.amount;
      document.getElementById('adoc-status').value = doc.status || '';
      document.getElementById('adoc-sede').value = doc.sede;
      document.getElementById('adoc-notes').value = doc.notes || '';
      document.getElementById('adoc-internal-notes').value = doc.internal_notes || '';
      const hasDue = Boolean(doc.due_date);
      document.getElementById('adoc-due-enabled').checked = hasDue;
      document.getElementById('adoc-due-date-box').classList.toggle('hidden', !hasDue);
      document.getElementById('adoc-due-date').value = doc.due_date || '';
    } else {
      document.getElementById('admin-doc-modal-title').textContent = 'Subir Nuevo Documento PDF';
      document.getElementById('adoc-submit-btn').textContent = 'Subir y Notificar al Cliente';
      document.getElementById('adoc-client-section').classList.remove('hidden');
      document.getElementById('adoc-id').value = '';
      document.getElementById('adoc-client-id').value = '0';
      syncClientPickerTriggers();
      document.getElementById('adoc-date').value = new Date().toISOString().slice(0, 10);
      document.getElementById('adoc-status').value = '';
      document.getElementById('adoc-internal-notes').value = '';
      document.getElementById('adoc-due-enabled').checked = false;
      document.getElementById('adoc-due-date-box').classList.add('hidden');
      document.getElementById('adoc-due-date').value = '';
      document.getElementById('adoc-new-dup-alert')?.classList.add('hidden');
      document.getElementById('adoc-existing-client-box').classList.remove('hidden');
      document.getElementById('adoc-new-client-box').classList.add('hidden');
      geoControllers['adoc-new']?.setValues({ country: 'España', province: 'Cádiz', city: 'Chiclana de la Frontera' });
    }
    openModal('admin-doc-modal');
  }

  function formatAuditRetentionLabel(val) {
    if (val === 'never' || !val) return 'No borrar nunca';
    return `${val} días`;
  }

  function openResendDocModal(docId) {
    const doc = (state.documents || []).find((d) => Number(d.id) === Number(docId));
    if (!doc) return;
    state.resendingDoc = doc;
    document.getElementById('resend-doc-subtitle').textContent = `${doc.doc_type} ${doc.doc_number} · ${doc.client_name}`;
    document.getElementById('resend-doc-client-email').textContent = doc.client_email || 'Sin correo registrado';
    openModal('resend-doc-modal');
  }

  async function loadTrash() {
    if (!isAdminUser()) return;
    const res = await api('admin_list_trash');
    if (!res.ok) return;
    state.trashItems = res.items || [];
    const trashLbl = document.getElementById('trash-btn-label');
    if (trashLbl) trashLbl.textContent = `Papelera (${state.trashItems.length})`;
    renderTrashList();
  }

  function renderTrashList() {
    const el = document.getElementById('trash-list');
    const emptyBtn = document.getElementById('btn-empty-trash');
    const items = state.trashItems || [];
    if (emptyBtn) emptyBtn.classList.toggle('hidden', items.length === 0);

    if (items.length === 0) {
      el.innerHTML = '<div class="p-10 text-center text-sm text-[#71717A]">La papelera está vacía.</div>';
      return;
    }

    el.innerHTML = items
      .map((it) => `
        <div class="p-4 sm:px-6 flex flex-wrap items-center justify-between gap-3 hover:bg-[#F9FAFB]">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold ${docTypeClasses(it.doc_type)}">${escapeHtml(it.doc_type)}</span>
              <span class="font-mono text-xs font-extrabold text-[#111111]">${escapeHtml(it.doc_number)}</span>
              <span class="text-xs font-extrabold text-[#111111]">· ${formatEuros(it.amount)}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-50 text-amber-800 border border-amber-200">Quedan ${it.days_left} ${it.days_left === 1 ? 'día' : 'días'}</span>
            </div>
            <p class="text-xs font-semibold text-[#3F3F46] mt-1 truncate">${escapeHtml(it.client_name)}${it.title ? ' — ' + escapeHtml(it.title) : ''}</p>
            <p class="text-[11px] text-[#71717A]">Eliminado: ${escapeHtml(formatDateTimeEs(it.deleted_at))}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-trash-action="restore" data-id="${it.id}" class="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer">
              Restaurar
            </button>
            <button type="button" data-trash-action="perm_delete" data-id="${it.id}" class="px-3 py-1.5 rounded-xl text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">
              Borrar ya
            </button>
          </div>
        </div>
      `)
      .join('');
  }

  function exportClientsToCsv() {
    const q = (document.getElementById('admin-client-search')?.value || '').trim().toLowerCase();
    const typeF = document.getElementById('admin-client-type-filter')?.value || 'all';
    const statusF = document.getElementById('admin-client-status-filter')?.value || 'all';
    const list = (state.clients || []).filter((c) => {
      if (typeF !== 'all' && (c.client_type || 'Profesional') !== typeF) return false;
      const isSuspended = Number(c.is_active) === 0;
      const isPending = !isSuspended && Number(c.password_set) === 0;
      if (statusF === 'active' && (isSuspended || isPending)) return false;
      if (statusF === 'pending' && !isPending) return false;
      if (statusF === 'suspended' && !isSuspended) return false;
      if (q) {
        const hay = `${c.name || ''} ${c.cif || ''} ${c.email || ''} ${c.phone || ''} ${c.address || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!list.length) {
      showToast('No hay clientes para exportar con los filtros actuales.', 'error');
      return;
    }

    const escCsv = (val) => {
      const s = String(val ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""');
      return `"${s}"`;
    };
    const headers = [
      'Razón Social / Nombre', 'CIF / DNI', 'Código Cliente', 'Tipo', 'Correo Electrónico',
      'Teléfono', 'Dirección', 'Código Postal', 'Población', 'Provincia', 'País',
      'Estado Acceso', 'Nº Documentos', 'Notas Internas',
    ];
    const lines = ['\uFEFF' + headers.map(escCsv).join(';')];
    for (const c of list) {
      const accState = Number(c.is_active) === 0
        ? 'Suspendido'
        : (Number(c.password_set) === 1 ? 'Activo' : 'Pendiente activar clave');
      lines.push([
        c.name, c.cif, c.client_code, c.client_type || 'Profesional', c.email,
        c.phone, c.street || c.address, c.postal_code, c.city, c.province, c.country,
        accState, c.doc_count || 0, c.internal_notes || '',
      ].map(escCsv).join(';'));
    }

    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Clientes_Millan_Chiclana_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exportados ${list.length} clientes a CSV correctamente.`);
  }

  async function loadAdminAudit() {
    const res = await api('admin_activity_logs', {
      query: { page: state.auditPage, per_page: state.auditPageSize },
    });
    if (!res.ok) return;
    state.auditRetentionDays = res.retention_days || 'never';
    state.auditTotalCount = Number(res.total_count ?? (res.logs || []).length);
    state.auditPage = Number(res.page || 1);
    state.auditTotalPages = Number(res.total_pages || 1);

    const btnLbl = document.getElementById('audit-retention-btn-label');
    if (btnLbl) btnLbl.textContent = `Retención: ${formatAuditRetentionLabel(state.auditRetentionDays)}`;
    const cntLbl = document.getElementById('audit-total-count-label');
    if (cntLbl) cntLbl.textContent = `${state.auditTotalCount} ${state.auditTotalCount === 1 ? 'evento registrado' : 'eventos registrados'} actualmente`;

    const logs = res.logs || [];
    const rangeEl = document.getElementById('audit-range-label');
    const pageEl = document.getElementById('audit-page-label');
    const prevBtn = document.getElementById('audit-prev-page');
    const nextBtn = document.getElementById('audit-next-page');
    if (rangeEl) {
      if (state.auditTotalCount === 0) {
        rangeEl.textContent = 'Mostrando 0 de 0 eventos';
      } else {
        const from = (state.auditPage - 1) * state.auditPageSize + 1;
        const to = Math.min(state.auditTotalCount, from + logs.length - 1);
        rangeEl.textContent = `Mostrando ${from}–${to} de ${state.auditTotalCount} eventos`;
      }
    }
    if (pageEl) pageEl.textContent = `Página ${state.auditPage} / ${state.auditTotalPages}`;
    if (prevBtn) prevBtn.disabled = state.auditPage <= 1;
    if (nextBtn) nextBtn.disabled = state.auditPage >= state.auditTotalPages;

    const tbody = document.getElementById('admin-audit-tbody');
    if (logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="py-8 text-center text-sm text-[#71717A]">Sin actividad registrada todavía.</td></tr>';
      return;
    }
    tbody.innerHTML = logs
      .map((l) => `
        <tr class="hover:bg-[#F9FAFB]">
          <td class="py-3 px-5 whitespace-nowrap font-mono text-[11px] text-[#52525B]">${escapeHtml(l.created_at)}</td>
          <td class="py-3 px-4">
            <span class="font-bold text-[#18181B]">${escapeHtml(l.actor_name)}</span>
            <span class="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-[#F4F4F5] text-[#52525B] uppercase font-bold">${escapeHtml(l.actor_role)}</span>
          </td>
          <td class="py-3 px-4 font-extrabold text-[#111111]">${escapeHtml(l.action)}</td>
          <td class="py-3 px-4 text-[#3F3F46]">${escapeHtml(l.details)}</td>
          <td class="py-3 px-5 text-right font-mono text-[11px] text-[#71717A]">${escapeHtml(l.ip_address || '—')}</td>
        </tr>
      `)
      .join('');
  }

  async function loadAdminSettings() {
    const res = await api('admin_get_settings');
    if (!res.ok || !res.settings) return;
    const s = res.settings;
    document.getElementById('set-banner-enabled').checked = s.global_banner_enabled === '1';
    document.getElementById('set-banner-text').value = s.global_banner_text || '';
    document.getElementById('set-banner-style').value = s.global_banner_style || 'info';
    document.getElementById('set-bank-holder').value = s.bank_holder || '';
    document.getElementById('set-bank-iban').value = s.bank_iban || '';
    document.getElementById('set-contact-email').value = s.contact_email || '';
    document.getElementById('set-mail-mode').value = s.mail_mode || 'native';
    document.getElementById('set-mail-from').value = s.mail_from || '';
    document.getElementById('set-smtp-host').value = s.smtp_host || '';
    document.getElementById('set-smtp-port').value = s.smtp_port || '587';
    document.getElementById('set-smtp-enc').value = s.smtp_encryption || 'tls';
    document.getElementById('set-smtp-user').value = s.smtp_user || '';
    document.getElementById('set-smtp-pass').value = '';
    document.getElementById('set-smtp-fields').classList.toggle('hidden', (s.mail_mode || 'native') !== 'smtp');
  }

  // Subida Masiva (Lote): analizar varios PDFs y mostrar tabla de revisión
  async function analyzeBatchFiles(fileList) {
    const pdfs = [...fileList].filter((f) => f.name.toLowerCase().endsWith('.pdf')).slice(0, 50);
    if (!pdfs.length) {
      showToast('Selecciona archivos PDF válidos.', 'error');
      return;
    }
    const prog = document.getElementById('batch-progress-box');
    prog.classList.remove('hidden');
    prog.textContent = `Analizando ${pdfs.length} PDFs con lectura automática...`;

    state.batchItems = [];
    for (let idx = 0; idx < pdfs.length; idx++) {
      const f = pdfs[idx];
      prog.textContent = `Analizando archivo ${idx + 1} de ${pdfs.length}: ${f.name}`;
      const text = await extractPdfFirstPageText(f, (msg) => {
        prog.textContent = `[${idx + 1}/${pdfs.length}] ${f.name} — ${msg}`;
      });
      const parsed = parseMillanInvoiceText(text);
      const found = findMatchingClient(parsed);

      state.batchItems.push({
        file: f,
        docType: parsed.docType || 'Factura',
        docNumber: parsed.docNumber || '',
        docDate: parsed.docDate || new Date().toISOString().slice(0, 10),
        amount: parsed.amount || 0,
        status: parsed.status || 'Pendiente',
        title: parsed.title || f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim(),
        notes: parsed.notes || '',
        clientId: found ? Number(found.id) : 0,
        uploaded: false,
      });
    }

    prog.classList.add('hidden');
    renderBatchQueue();
  }

  function renderBatchQueue() {
    const tbody = document.getElementById('batch-queue-tbody');
    const wrapper = document.getElementById('batch-queue-wrapper');
    const runBtn = document.getElementById('btn-run-batch-upload');
    const label = document.getElementById('batch-summary-label');

    if (!state.batchItems.length) {
      wrapper.classList.add('hidden');
      runBtn.disabled = true;
      label.textContent = '0 archivos en cola';
      return;
    }

    wrapper.classList.remove('hidden');

    tbody.innerHTML = state.batchItems
      .map((it, i) => {
        const cli = findClientById(it.clientId);
        const btnLabel = cli
          ? `${cli.name}${cli.cif ? ' · ' + cli.cif : ''}`
          : 'Buscar cliente por CIF o nombre...';
        return `
        <tr class="${it.uploaded ? 'bg-emerald-50/50' : ''}">
          <td class="py-2.5 px-3">
            <p class="font-extrabold text-[#111111] truncate max-w-[200px]">${escapeHtml(it.docNumber || it.file.name)}</p>
            <p class="text-[11px] text-[#71717A] truncate max-w-[200px]">${escapeHtml(it.title)}</p>
          </td>
          <td class="py-2.5 px-3 whitespace-nowrap">
            <span class="font-bold">${escapeHtml(it.docType)}</span> · ${escapeHtml(formatDate(it.docDate))}
          </td>
          <td class="py-2.5 px-3 whitespace-nowrap font-extrabold">${formatEuros(it.amount)}</td>
          <td class="py-2.5 px-3">
            <button type="button" data-batch-pick-client="${i}" class="px-2.5 py-1.5 rounded-lg border ${cli ? 'border-emerald-300 bg-emerald-50/50 text-[#111111]' : 'border-amber-400 bg-amber-50 text-amber-900'} hover:border-[#111111] text-xs font-semibold max-w-[240px] w-full flex items-center justify-between gap-2 text-left cursor-pointer">
              <span class="truncate">${escapeHtml(btnLabel)}</span>
              <svg class="w-3.5 h-3.5 shrink-0 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35m1.85-5.15a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
            </button>
          </td>
          <td class="py-2.5 px-3 text-right whitespace-nowrap font-bold">
            ${it.uploaded ? '<span class="text-emerald-700">✓ Subido</span>' : (it.clientId ? '<span class="text-emerald-700">Listo</span>' : '<span class="text-amber-700">Falta cliente</span>')}
          </td>
        </tr>
      `;
      })
      .join('');

    const ready = state.batchItems.filter((it) => it.clientId > 0 && !it.uploaded).length;
    label.textContent = `${state.batchItems.length} archivos en cola · ${ready} listos para subir`;
    runBtn.disabled = ready === 0;
  }

  function findDuplicateClient(cifRaw, emailRaw, excludeId = 0) {
    const cifNorm = String(cifRaw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const emailNorm = String(emailRaw || '').trim().toLowerCase();
    if (!cifNorm && !emailNorm) return null;
    for (const c of state.clients || []) {
      if (excludeId && Number(c.id) === Number(excludeId)) continue;
      const cCif = String(c.cif || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const cEmail = String(c.email || '').trim().toLowerCase();
      if (cifNorm && cifNorm.length >= 6 && cCif && cCif === cifNorm) {
        return { client: c, reason: `CIF/DNI ${c.cif}` };
      }
      if (emailNorm && emailNorm.includes('@') && cEmail && cEmail === emailNorm) {
        return { client: c, reason: `correo ${c.email}` };
      }
    }
    return null;
  }

  function updateAdocDuplicateAlert() {
    const box = document.getElementById('adoc-new-dup-alert');
    const txt = document.getElementById('adoc-new-dup-text');
    const btn = document.getElementById('btn-use-dup-client');
    if (!box || !txt || !btn) return;
    const match = findDuplicateClient(
      document.getElementById('adoc-new-cif')?.value,
      document.getElementById('adoc-new-email')?.value
    );
    if (!match) {
      box.classList.add('hidden');
      btn.removeAttribute('data-client-id');
      return;
    }
    txt.textContent = `Ya existe un cliente registrado con ese ${match.reason}: ${match.client.name}.`;
    btn.setAttribute('data-client-id', String(match.client.id));
    box.classList.remove('hidden');
  }

  function updateAcliDuplicateAlert() {
    const box = document.getElementById('acli-dup-alert');
    if (!box) return;
    const excludeId = Number(document.getElementById('acli-id')?.value || 0);
    const match = findDuplicateClient(
      document.getElementById('acli-cif')?.value,
      document.getElementById('acli-email')?.value,
      excludeId
    );
    if (!match) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    box.textContent = `Aviso: ya existe otro cliente registrado con ese ${match.reason} (${match.client.name}). No se permiten duplicados.`;
    box.classList.remove('hidden');
  }

  async function loadAdminStaff() {
    if (!isAdminUser()) return;
    const res = await api('admin_list_staff');
    if (!res.ok) return;
    state.staffList = res.staff || [];
    renderAdminStaffTable();
  }

  function renderAdminStaffTable() {
    const tbody = document.getElementById('admin-staff-tbody');
    if (!tbody) return;
    const list = state.staffList || [];
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-sm text-[#71717A]">No hay empleados dados de alta todavía. Pulsa "Nuevo Empleado" para crear uno.</td></tr>';
      return;
    }
    tbody.innerHTML = list
      .map((s) => `
        <tr class="hover:bg-[#F9FAFB]">
          <td class="py-3.5 px-5 font-extrabold text-[#111111]">${escapeHtml(s.name)}</td>
          <td class="py-3.5 px-4 text-xs">
            <p class="font-semibold text-[#18181B]">${escapeHtml(s.email)}</p>
            <p class="text-[#52525B]">${escapeHtml(s.phone || 'Sin teléfono')}</p>
          </td>
          <td class="py-3.5 px-4 text-xs font-semibold text-[#3F3F46]">${escapeHtml(s.staff_sede || 'Ambas Sedes')}</td>
          <td class="py-3.5 px-4">
            ${s.can_view_stats
              ? '<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200">Permitido</span>'
              : '<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-zinc-100 text-zinc-600 border border-zinc-200">Sin acceso</span>'}
          </td>
          <td class="py-3.5 px-4">
            ${s.is_active
              ? '<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200">Activo</span>'
              : '<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-red-50 text-red-700 border border-red-200">Desactivado</span>'}
          </td>
          <td class="py-3.5 px-5 text-right whitespace-nowrap">
            <div class="inline-flex items-center gap-1.5">
              <button type="button" data-staff-action="edit" data-id="${s.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#18181B] bg-[#F4F4F5] hover:bg-[#E4E4E7] cursor-pointer">Editar</button>
              <button type="button" data-staff-action="toggle" data-id="${s.id}" data-active="${s.is_active ? '0' : '1'}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold ${s.is_active ? 'text-amber-800 bg-amber-50 border-amber-200' : 'text-emerald-800 bg-emerald-50 border-emerald-200'} border cursor-pointer">${s.is_active ? 'Desactivar' : 'Reactivar'}</button>
              <button type="button" data-staff-action="delete" data-id="${s.id}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer">Eliminar</button>
            </div>
          </td>
        </tr>
      `)
      .join('');
  }

  function openAdminStaffModal(emp = null) {
    document.getElementById('admin-staff-form').reset();
    document.getElementById('admin-staff-error').classList.add('hidden');
    if (emp) {
      document.getElementById('admin-staff-modal-title').textContent = `Editar Empleado · ${emp.name}`;
      document.getElementById('admin-staff-submit-btn').textContent = 'Guardar Cambios';
      document.getElementById('astaff-id').value = String(emp.id);
      document.getElementById('astaff-name').value = emp.name || '';
      document.getElementById('astaff-email').value = emp.email || '';
      document.getElementById('astaff-phone').value = emp.phone || '';
      document.getElementById('astaff-sede').value = emp.staff_sede || 'Ambas Sedes';
      document.getElementById('astaff-can-stats').checked = Boolean(emp.can_view_stats);
      document.getElementById('astaff-create-pass-box').classList.add('hidden');
      document.getElementById('astaff-edit-pass-box').classList.remove('hidden');
    } else {
      document.getElementById('admin-staff-modal-title').textContent = 'Nuevo Empleado';
      document.getElementById('admin-staff-submit-btn').textContent = 'Crear Empleado';
      document.getElementById('astaff-id').value = '';
      document.getElementById('astaff-sede').value = 'Ambas Sedes';
      document.getElementById('astaff-can-stats').checked = false;
      document.getElementById('astaff-create-pass-box').classList.remove('hidden');
      document.getElementById('astaff-edit-pass-box').classList.add('hidden');
    }
    openModal('admin-staff-modal');
    setTimeout(() => document.getElementById('astaff-name').focus(), 40);
  }

  async function loadAdminStats(year = null) {
    if (!canViewStats()) return;
    const sel = document.getElementById('stats-year-select');
    const chosenYear = year !== null ? year : (sel?.value || 'all');
    const res = await api('admin_stats', { query: { year: chosenYear } });
    if (!res.ok) {
      showToast(res.error || 'No se pudieron cargar las estadísticas.', 'error');
      return;
    }
    renderAdminStats(res);
  }

  function renderAdminStats(data) {
    const sel = document.getElementById('stats-year-select');
    if (sel) {
      const years = data.years || [];
      sel.innerHTML = '<option value="all">Todos los años</option>'
        + years.map((y) => `<option value="${escapeHtml(y)}">Año ${escapeHtml(y)}</option>`).join('');
      sel.value = data.selected_year || 'all';
    }

    const s = data.summary || {};
    document.getElementById('st-total-invoiced').textContent = formatEuros(s.total_invoiced || 0);
    document.getElementById('st-invoice-count').textContent = `${s.invoice_count || 0} facturas (${s.docs_count || 0} docs totales)`;
    document.getElementById('st-total-paid').textContent = formatEuros(s.total_paid || 0);
    const paidPct = s.total_invoiced > 0 ? Math.round((s.total_paid / s.total_invoiced) * 100) : 0;
    document.getElementById('st-paid-pct').textContent = `${paidPct}% del total facturado`;
    document.getElementById('st-total-pending').textContent = formatEuros(s.total_pending || 0);
    document.getElementById('st-avg-invoice').textContent = `Ticket medio: ${formatEuros(s.avg_invoice || 0)}`;
    document.getElementById('st-clients-count').textContent = String(s.total_clients || 0);
    document.getElementById('st-clients-active').textContent = `${s.active_clients || 0} con clave activa`;

    // Gráfico mensual
    const monthly = data.monthly || [];
    const maxVal = Math.max(1, ...monthly.map((m) => Number(m.invoiced) || 0));
    const monthsShort = ['', 'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const chartEl = document.getElementById('stats-monthly-chart');
    chartEl.innerHTML = monthly
      .map((m) => {
        const val = Number(m.invoiced) || 0;
        const pct = val > 0 ? Math.max(6, Math.round((val / maxVal) * 100)) : 2;
        const mLabel = monthsShort[parseInt(m.month, 10)] || m.month;
        return `
          <div class="flex flex-col items-center justify-end h-full gap-1.5 group" title="${mLabel}: ${formatEuros(val)} (${m.count} facturas)">
            <span class="text-[9px] sm:text-[10px] font-bold text-[#52525B] truncate max-w-full">${val > 0 ? Math.round(val) + '€' : ''}</span>
            <div class="w-full flex-1 flex items-end">
              <div class="w-full rounded-t-lg transition-all ${val > 0 ? 'bg-[#111111] group-hover:bg-emerald-600' : 'bg-[#F4F4F5]'}" style="height: ${pct}%"></div>
            </div>
            <span class="text-[10px] font-extrabold text-[#3F3F46]">${mLabel}</span>
          </div>
        `;
      })
      .join('');

    // Comparativa por Sede
    const sedeEl = document.getElementById('stats-by-sede');
    const sedes = data.by_sede || [];
    const maxSede = Math.max(1, ...sedes.map((x) => Number(x.invoiced) || 0));
    sedeEl.innerHTML = sedes.length
      ? sedes.map((x) => {
          const pct = Math.max(4, Math.round(((Number(x.invoiced) || 0) / maxSede) * 100));
          return `
            <div class="space-y-1">
              <div class="flex items-center justify-between text-xs">
                <span class="font-extrabold text-[#18181B]">${escapeHtml(x.sede)}</span>
                <span class="font-extrabold text-[#111111]">${formatEuros(x.invoiced)} <span class="font-semibold text-[#71717A]">(${x.docs} docs)</span></span>
              </div>
              <div class="w-full h-2.5 rounded-full bg-[#F4F4F5] overflow-hidden">
                <div class="h-full rounded-full bg-[#111111]" style="width: ${pct}%"></div>
              </div>
            </div>
          `;
        }).join('')
      : '<p class="text-xs text-[#71717A]">Sin datos en este periodo.</p>';

    // Desglose por Tipo
    const typeEl = document.getElementById('stats-by-type');
    const types = data.by_type || [];
    typeEl.innerHTML = types.length
      ? types.map((t) => `
          <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold ${docTypeClasses(t.type)}">${escapeHtml(t.type)}</span>
              <span class="text-xs font-bold text-[#52525B]">${t.count} ${t.count === 1 ? 'doc' : 'docs'}</span>
            </div>
            <span class="text-xs font-extrabold text-[#111111]">${formatEuros(t.amount)}</span>
          </div>
        `).join('')
      : '<p class="text-xs text-[#71717A]">Sin documentos en este periodo.</p>';

    // Top 10 Clientes
    const topEl = document.getElementById('stats-top-clients');
    const tops = data.top_clients || [];
    topEl.innerHTML = tops.length
      ? tops.map((c, idx) => `
          <tr class="hover:bg-[#F9FAFB]">
            <td class="py-3 px-5">
              <span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#F4F4F5] text-[10px] font-extrabold text-[#52525B] mr-2">${idx + 1}</span>
              <span class="font-extrabold text-[#111111]">${escapeHtml(c.name)}</span>
              ${c.cif ? `<span class="ml-1.5 text-[11px] font-mono text-[#71717A]">${escapeHtml(c.cif)}</span>` : ''}
            </td>
            <td class="py-3 px-4 text-right font-bold text-[#52525B]">${c.docs}</td>
            <td class="py-3 px-4 text-right font-extrabold text-[#111111]">${formatEuros(c.invoiced)}</td>
            <td class="py-3 px-5 text-right font-extrabold ${c.pending > 0 ? 'text-amber-700' : 'text-emerald-700'}">${formatEuros(c.pending)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="4" class="py-6 text-center text-xs text-[#71717A]">Sin clientes con facturación en este periodo.</td></tr>';
  }

  function switchAdminTab(tab) {
    state.activeAdminTab = tab;
    document.getElementById('panel-documents').classList.toggle('hidden', tab !== 'documents');
    document.getElementById('panel-clients').classList.toggle('hidden', tab !== 'clients');
    document.getElementById('panel-inquiries').classList.toggle('hidden', tab !== 'inquiries');
    document.getElementById('panel-stats').classList.toggle('hidden', tab !== 'stats');
    document.getElementById('panel-staff').classList.toggle('hidden', tab !== 'staff');
    document.getElementById('panel-audit').classList.toggle('hidden', tab !== 'audit');
    document.getElementById('panel-settings').classList.toggle('hidden', tab !== 'settings');
    document.getElementById('panel-my-inquiries').classList.add('hidden');

    document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      const t = btn.getAttribute('data-admin-tab');
      const active = t === tab;
      btn.className = active
        ? 'px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-[#111111] text-white cursor-pointer'
        : 'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#F4F4F5] text-[#3F3F46] hover:bg-[#E4E4E7] cursor-pointer';
      if (btn.getAttribute('data-admin-only') === '1' && !isAdminUser()) {
        btn.classList.add('hidden');
      }
      if (t === 'stats' && !canViewStats()) {
        btn.classList.add('hidden');
      }
    });

    if (tab === 'clients') loadAdminClients();
    if (tab === 'inquiries') loadAdminInquiries();
    if (tab === 'stats') loadAdminStats();
    if (tab === 'staff') loadAdminStaff();
    if (tab === 'audit') loadAdminAudit();
    if (tab === 'settings') loadAdminSettings();
  }

  function switchClientTab(tab) {
    state.activeClientTab = tab;
    document.getElementById('panel-documents').classList.toggle('hidden', tab !== 'documents');
    document.getElementById('panel-my-inquiries').classList.toggle('hidden', tab !== 'my-inquiries');
    document.getElementById('panel-clients').classList.add('hidden');
    document.getElementById('panel-inquiries').classList.add('hidden');

    document.querySelectorAll('[data-client-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-client-tab') === tab;
      btn.className = active
        ? 'px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-[#111111] text-white cursor-pointer'
        : 'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#F4F4F5] text-[#3F3F46] hover:bg-[#E4E4E7] cursor-pointer';
    });

    if (tab === 'my-inquiries') loadClientInquiries();
  }

  // --------------------------------------------------------------------------
  // Entrada al Dashboard y Bind de Eventos
  // --------------------------------------------------------------------------
  async function enterDashboard(user) {
    state.user = user;
    applyTheme(user.theme || 'light');
    const isStaff = isStaffUser();
    const isAdmin = isAdminUser();

    document.getElementById('dash-user-name').textContent = user.name || 'Cliente';
    document.getElementById('dash-user-company').textContent = user.cif ? `CIF/DNI: ${user.cif}` : 'Sin CIF/DNI';
    document.getElementById('dash-user-email').textContent = user.email || '';
    document.getElementById('dash-role-badge').textContent = isAdmin
      ? 'Administrador Millán'
      : (isStaff ? 'Empleado / Comercial' : `Cliente · ${user.client_type || 'Profesional'}`);

    document.getElementById('btn-admin-upload').classList.toggle('hidden', !isStaff);
    document.getElementById('btn-batch-upload').classList.toggle('hidden', !isStaff);
    document.getElementById('btn-open-broadcast')?.classList.toggle('hidden', !isStaff);
    document.getElementById('admin-tabs-bar').classList.toggle('hidden', !isStaff);
    document.getElementById('admin-exec-summary').classList.toggle('hidden', !isStaff);
    document.getElementById('client-kpis-row').classList.toggle('hidden', isStaff);
    document.getElementById('client-tabs-bar').classList.toggle('hidden', isStaff);
    document.getElementById('admin-client-filter-row').classList.toggle('hidden', !isStaff);

    document.querySelectorAll('[data-admin-only="1"]').forEach((el) => {
      el.classList.toggle('hidden', !isAdmin);
    });
    document.getElementById('tab-btn-stats')?.classList.toggle('hidden', !canViewStats());

    if (isStaff) {
      switchAdminTab('documents');
    } else {
      switchClientTab('documents');
    }
    showView('dashboard');

    if (isStaff) await loadAdminClients();
    await Promise.all([loadDocuments(), loadNotifications()]);

    // Enlace directo desde el email (?doc=123): abrir directamente ese documento si existe
    if (state.pendingDirectDocId) {
      const targetId = state.pendingDirectDocId;
      state.pendingDirectDocId = null;
      const cleanUrl = window.location.pathname + (window.location.hash || '');
      try { window.history.replaceState({}, '', cleanUrl); } catch (_) {}
      const found = (state.documents || []).find((d) => Number(d.id) === Number(targetId));
      if (found) {
        openPdfViewer(targetId);
      }
    }
  }

  function startLiveClock() {
    const el = document.getElementById('portal-live-clock');
    if (!el) return;
    const pad = (n) => String(n).padStart(2, '0');
    const tick = () => {
      const now = new Date();
      const dd = pad(now.getDate());
      const mm = pad(now.getMonth() + 1);
      const yyyy = now.getFullYear();
      const hh = pad(now.getHours());
      const mi = pad(now.getMinutes());
      const ss = pad(now.getSeconds());
      el.textContent = `${dd}/${mm}/${yyyy} - ${hh}:${mi}:${ss}`;
    };
    tick();
    setInterval(tick, 1000);
  }

  function bindEvents() {
    document.getElementById('portal-year').textContent = String(new Date().getFullYear());
    startLiveClock();

    // Tabs Login / Solicitar Contraseña
    document.getElementById('tab-btn-login').addEventListener('click', () => switchAuthTab('login'));
    document.getElementById('tab-btn-activate').addEventListener('click', () => switchAuthTab('activate'));
    document.getElementById('link-forgot-password').addEventListener('click', () => {
      const email = document.getElementById('login-email').value.trim();
      switchAuthTab('activate');
      if (email) document.getElementById('act-email').value = email;
    });

    // Mostrar / Ocultar contraseña
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.getAttribute('data-toggle-password'));
        const isP = input.type === 'password';
        input.type = isP ? 'text' : 'password';
        btn.textContent = isP ? 'Ocultar' : 'Ver';
      });
    });

    // Rellenar cuentas demo
    document.querySelectorAll('[data-fill-demo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-fill-demo');
        if (mode === 'nuevo') {
          switchAuthTab('activate');
          document.getElementById('act-email').value = 'nuevo@millanchiclana.com';
          showToast('Correo de cliente recién creado rellenado. Pulsa "Enviar código".');
        } else if (mode === 'admin') {
          switchAuthTab('login');
          document.getElementById('login-email').value = 'admin@millanchiclana.com';
          document.getElementById('login-password').value = 'Admin2026!';
          showToast('Credenciales de Administrador rellenadas.');
        } else if (mode === 'empleado') {
          switchAuthTab('login');
          document.getElementById('login-email').value = 'comercial@millanchiclana.com';
          document.getElementById('login-password').value = 'Comercial2026!';
          showToast('Credenciales de Empleado / Comercial rellenadas.');
        } else {
          switchAuthTab('login');
          document.getElementById('login-email').value = 'cliente@millanchiclana.com';
          document.getElementById('login-password').value = 'Millan2026!';
          showToast('Credenciales de Cliente rellenadas.');
        }
      });
    });

    // Submit Login
    document.getElementById('portal-login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('login', e.currentTarget, async () => {
        setAuthMessage('', '');
        const email = document.getElementById('login-email').value.trim();
        const password = document.getElementById('login-password').value;
        const res = await api('login', { method: 'POST', body: { email, password } });
        if (!res.ok) {
          setAuthMessage(res.error || 'Error al iniciar sesión.');
          if (res.needs_activation) {
            document.getElementById('act-email').value = email;
          }
          return;
        }
        const enteringOverlay = document.getElementById('portal-entering-overlay');
        enteringOverlay?.classList.remove('hidden');
        await Promise.all([
          enterDashboard(res.user),
          new Promise((resolve) => setTimeout(resolve, 1100)),
        ]);
        enteringOverlay?.classList.add('hidden');
      });
    });

    // Paso 1 Activación: Solicitar código por correo
    document.getElementById('portal-request-code-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('request_password', e.currentTarget, async () => {
        setAuthMessage('', '');
        const email = document.getElementById('act-email').value.trim();
        const res = await api('request_password', { method: 'POST', body: { email } });
        if (!res.ok) {
          setAuthMessage(res.error || 'No se pudo enviar el código.');
          return;
        }
        setAuthMessage('', res.message);
        document.getElementById('portal-set-password-form').classList.remove('hidden');
        const localBox = document.getElementById('local-demo-code-banner');
        if (res.local_demo_code) {
          document.getElementById('local-demo-code-value').textContent = res.local_demo_code;
          document.getElementById('act-code').value = res.local_demo_code;
          localBox.classList.remove('hidden');
        } else {
          localBox.classList.add('hidden');
        }
      });
    });

    // Paso 2 Activación: Validar código, RGPD y fijar contraseña
    document.getElementById('portal-set-password-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('set_password', e.currentTarget, async () => {
        setAuthMessage('', '');
        const res = await api('set_password', {
          method: 'POST',
          body: {
            email: document.getElementById('act-email').value.trim(),
            code: document.getElementById('act-code').value.trim(),
            password: document.getElementById('act-password').value,
            privacy_accepted: document.getElementById('act-privacy').checked,
          },
        });
        if (!res.ok) {
          setAuthMessage(res.error || 'Código incorrecto.');
          return;
        }
        const enteringOverlay = document.getElementById('portal-entering-overlay');
        enteringOverlay?.classList.remove('hidden');
        await Promise.all([
          enterDashboard(res.user),
          new Promise((resolve) => setTimeout(resolve, 1100)),
        ]);
        enteringOverlay?.classList.add('hidden');
      });
    });

    // Logout con confirmación previa
    document.getElementById('btn-logout').addEventListener('click', () => {
      openModal('logout-confirm-modal');
    });
    document.getElementById('btn-confirm-logout')?.addEventListener('click', (e) => {
      withActionLock('logout', e.currentTarget, async () => {
        await api('logout', { method: 'POST' });
        closeModal('logout-confirm-modal');
        state.user = null;
        showView('auth');
        switchAuthTab('login');
        showToast('Sesión cerrada correctamente.');
      });
    });

    // Campana de Notificaciones + Bocadillo estilo Instagram
    const bellBtn = document.getElementById('btn-notif-bell');
    const igBubble = document.getElementById('notif-ig-bubble');
    const dropdown = document.getElementById('notif-dropdown');
    bellBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdown.classList.toggle('hidden');
      hideNotifBubble(true);
    });
    igBubble?.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdown.classList.remove('hidden');
      hideNotifBubble(true);
    });
    document.addEventListener('click', (e) => {
      if (!dropdown.contains(e.target) && !bellBtn.contains(e.target) && (!igBubble || !igBubble.contains(e.target))) {
        dropdown.classList.add('hidden');
      }
    });
    document.getElementById('btn-mark-all-read').addEventListener('click', (e) => {
      withActionLock('mark_all_read', e.currentTarget, async () => {
        await api('mark_notifications_read', { method: 'POST', body: {} });
        await loadNotifications();
        showToast('Notificaciones marcadas como leídas.');
      });
    });
    document.getElementById('notif-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-notif-id]');
      if (!btn) return;
      const notifId = Number(btn.getAttribute('data-notif-id'));
      const docId = Number(btn.getAttribute('data-notif-doc'));
      const kind = btn.getAttribute('data-notif-kind') || 'document';
      await api('mark_notifications_read', { method: 'POST', body: { id: notifId } });
      dropdown.classList.add('hidden');
      await loadNotifications();

      if (kind === 'inquiry') {
        if (isStaffUser()) {
          state.inquiryFilter = 'all';
          switchAdminTab('inquiries');
          await loadAdminInquiries();
          const panel = document.getElementById('panel-inquiries');
          panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          switchClientTab('my-inquiries');
          await loadClientInquiries();
          const targetCard = docId
            ? document.querySelector(`#client-inquiries-list [data-inq-doc="${docId}"]`)
            : null;
          if (targetCard) {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetCard.classList.add('bg-emerald-50');
            setTimeout(() => targetCard.classList.remove('bg-emerald-50'), 2200);
          } else {
            document.getElementById('panel-my-inquiries')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }
        return;
      }

      if (docId) {
        if (isStaffUser()) {
          switchAdminTab('documents');
        } else {
          switchClientTab('documents');
        }
        openPdfViewer(docId);
      } else {
        const notifObj = (state.notifications || []).find((n) => Number(n.id) === notifId);
        if (notifObj) {
          showToast(`${notifObj.title}: ${notifObj.message}`, 'success');
        }
      }
    });

    // Filtros de documentos
    document.getElementById('doc-type-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-doc-type]');
      if (!btn) return;
      state.activeDocType = btn.getAttribute('data-doc-type');
      document.querySelectorAll('#doc-type-pills button').forEach((b) => {
        const active = b === btn;
        b.className = active
          ? 'px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-[#111111] text-white cursor-pointer'
          : 'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#F4F4F5] text-[#3F3F46] hover:bg-[#E4E4E7] cursor-pointer';
      });
      loadDocuments();
    });

    let searchTimer = null;
    document.getElementById('filter-search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadDocuments, 220);
    });
    ['filter-year', 'filter-month', 'filter-sede', 'filter-status'].forEach((id) => {
      document.getElementById(id).addEventListener('change', loadDocuments);
    });
    document.getElementById('btn-pick-filter-client')?.addEventListener('click', () => {
      openClientPicker({
        title: 'Filtrar Documentos por Cliente',
        selectedId: Number(document.getElementById('filter-client').value) || 0,
        allowAll: true,
        onSelect: (cli) => {
          document.getElementById('filter-client').value = cli ? String(cli.id) : '0';
          syncClientPickerTriggers();
          state.staffPage = 1;
          loadDocuments();
        },
      });
    });
    document.getElementById('btn-clear-filter-client')?.addEventListener('click', () => {
      document.getElementById('filter-client').value = '0';
      syncClientPickerTriggers();
      state.staffPage = 1;
      loadDocuments();
    });
    document.getElementById('btn-pick-adoc-client')?.addEventListener('click', () => {
      openClientPicker({
        title: 'Seleccionar Cliente para el Documento',
        selectedId: Number(document.getElementById('adoc-client-id').value) || 0,
        allowAll: false,
        onSelect: (cli) => {
          document.getElementById('adoc-client-id').value = cli ? String(cli.id) : '0';
          syncClientPickerTriggers();
        },
      });
    });
    document.getElementById('client-picker-search')?.addEventListener('input', renderClientPickerList);
    document.getElementById('client-picker-search')?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const firstBtn = document.querySelector('#client-picker-list button[data-pick-client-id]');
      const allBtns = document.querySelectorAll('#client-picker-list button[data-pick-client-id]');
      if (firstBtn && allBtns.length === 1) {
        e.preventDefault();
        firstBtn.click();
      }
    });
    document.getElementById('client-picker-all-btn')?.addEventListener('click', () => {
      const cb = clientPickerCtx?.onSelect;
      closeModal('client-picker-modal');
      if (cb) cb(null);
    });
    document.getElementById('client-picker-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-pick-client-id]');
      if (!btn) return;
      const cli = findClientById(btn.getAttribute('data-pick-client-id'));
      const cb = clientPickerCtx?.onSelect;
      closeModal('client-picker-modal');
      if (cb && cli) cb(cli);
    });
    document.getElementById('client-picker-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'client-picker-modal') closeModal('client-picker-modal');
    });
    document.getElementById('btn-reset-filters').addEventListener('click', () => {
      state.activeDocType = 'all';
      document.querySelectorAll('#doc-type-pills button').forEach((b) => {
        const active = b.getAttribute('data-doc-type') === 'all';
        b.className = active
          ? 'px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold bg-[#111111] text-white cursor-pointer'
          : 'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#F4F4F5] text-[#3F3F46] hover:bg-[#E4E4E7] cursor-pointer';
      });
      document.getElementById('filter-search').value = '';
      document.getElementById('filter-year').value = 'all';
      document.getElementById('filter-month').value = 'all';
      document.getElementById('filter-sede').value = 'all';
      document.getElementById('filter-status').value = 'all';
      document.getElementById('filter-client').value = '0';
      syncClientPickerTriggers();
      loadDocuments();
    });

    // Acciones en tarjetas de documentos (Vista Cliente) y Tabla Backoffice (Staff)
    const handleDocButtonClick = (e) => {
      const filterCliBtn = e.target.closest('button[data-filter-by-client]');
      if (filterCliBtn) {
        document.getElementById('filter-client').value = filterCliBtn.getAttribute('data-filter-by-client');
        syncClientPickerTriggers();
        state.staffPage = 1;
        loadDocuments();
        return;
      }
      const btn = e.target.closest('button[data-doc-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-doc-action');
      const id = btn.getAttribute('data-id');
      if (action === 'view') openPdfViewer(id);
      if (action === 'accept') requestAcceptQuote(id);
      if (action === 'reject') openRejectQuoteModal(id);
      if (action === 'bank') openBankTransferModal(id);
      if (action === 'inquiry') openInquiryModal(id);
      if (action === 'edit') openAdminDocModal(id);
      if (action === 'resend_email') openResendDocModal(id);
      if (action === 'remind') {
        withActionLock(`remind_${id}`, btn, async () => {
          const res = await api('admin_send_payment_reminder', { method: 'POST', body: { doc_id: Number(id) } });
          showToast(res.ok ? res.message : (res.error || 'Error al enviar recordatorio.'), res.ok ? 'success' : 'error');
        });
      }
      if (action === 'delete') {
        const doc = state.documents.find((d) => Number(d.id) === Number(id));
        state.deletingClientId = null;
        state.deletingDocId = Number(id);
        document.getElementById('delete-modal-desc').textContent = doc
          ? `${doc.doc_type} ${doc.doc_number} se enviará a la Papelera y se conservará 14 días antes de borrarse definitivamente.`
          : 'El documento se enviará a la Papelera durante 14 días.';
        openModal('delete-modal');
      }
    };
    document.getElementById('documents-grouped-container').addEventListener('click', handleDocButtonClick);
    document.getElementById('staff-documents-tbody').addEventListener('click', handleDocButtonClick);

    // Cambio rápido de estado inline en tabla Backoffice + checkboxes de selección múltiple
    document.getElementById('staff-documents-tbody').addEventListener('change', async (e) => {
      const chk = e.target.closest('input[data-staff-check]');
      if (chk) {
        const id = Number(chk.getAttribute('data-staff-check'));
        if (chk.checked) state.selectedDocIds.add(id);
        else state.selectedDocIds.delete(id);
        updateStaffBulkBar();
        return;
      }
      const sel = e.target.closest('select[data-quick-status]');
      if (sel) {
        const id = Number(sel.getAttribute('data-quick-status'));
        const newStatus = sel.value;
        await withActionLock(`quick_status_${id}`, sel, async () => {
          const res = await api('admin_quick_status', { method: 'POST', body: { ids: [id], status: newStatus } });
          showToast(res.ok ? res.message : (res.error || 'Error al cambiar estado.'), res.ok ? 'success' : 'error');
          if (res.ok) await loadDocuments();
        });
      }
    });

    // Seleccionar todos en la página actual + acciones masivas + paginación Backoffice
    document.getElementById('staff-select-all').addEventListener('change', (e) => {
      const checked = e.target.checked;
      document.querySelectorAll('#staff-documents-tbody input[data-staff-check]').forEach((inp) => {
        inp.checked = checked;
        const id = Number(inp.getAttribute('data-staff-check'));
        if (checked) state.selectedDocIds.add(id);
        else state.selectedDocIds.delete(id);
      });
      updateStaffBulkBar();
    });
    document.getElementById('btn-bulk-clear').addEventListener('click', () => {
      state.selectedDocIds.clear();
      renderStaffDocumentsTable();
    });
    document.querySelectorAll('[data-bulk-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ids = [...state.selectedDocIds];
        if (!ids.length) return;
        const status = btn.getAttribute('data-bulk-status');
        withActionLock('bulk_status', btn, async () => {
          const res = await api('admin_quick_status', { method: 'POST', body: { ids, status } });
          showToast(res.ok ? res.message : (res.error || 'Error en acción masiva.'), res.ok ? 'success' : 'error');
          if (res.ok) {
            state.selectedDocIds.clear();
            await loadDocuments();
          }
        });
      });
    });
    document.getElementById('staff-page-size').addEventListener('change', (e) => {
      state.staffPageSize = Number(e.target.value) || 25;
      state.staffPage = 1;
      renderStaffDocumentsTable();
    });
    document.getElementById('staff-prev-page').addEventListener('click', () => {
      if (state.staffPage > 1) {
        state.staffPage--;
        renderStaffDocumentsTable();
      }
    });
    document.getElementById('staff-next-page').addEventListener('click', () => {
      state.staffPage++;
      renderStaffDocumentsTable();
    });

    // Tarjetas del Resumen Ejecutivo clicables para filtrar al instante
    document.querySelectorAll('[data-exec-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.getAttribute('data-exec-filter');
        if (f === 'open_inquiries') {
          state.inquiryFilter = 'pending';
          switchAdminTab('inquiries');
        } else if (f === 'pending_clients') {
          switchAdminTab('clients');
          document.getElementById('admin-client-status-filter').value = 'pending';
          renderAdminClientsTable();
        } else if (f === 'pending_invoices') {
          switchAdminTab('documents');
          state.activeDocType = 'Factura';
          document.getElementById('filter-status').value = 'Pendiente';
          state.staffPage = 1;
          loadDocuments();
        } else if (f === 'pending_quotes') {
          switchAdminTab('documents');
          state.activeDocType = 'Presupuesto';
          document.getElementById('filter-status').value = 'Pendiente';
          state.staffPage = 1;
          loadDocuments();
        }
      });
    });

    // Botones dentro del Visor PDF
    document.getElementById('pdf-modal-accept-btn').addEventListener('click', () => {
      if (state.viewingDoc) requestAcceptQuote(state.viewingDoc.id);
    });
    document.getElementById('pdf-modal-reject-btn').addEventListener('click', () => {
      if (state.viewingDoc) {
        const id = state.viewingDoc.id;
        closeModal('pdf-viewer-modal');
        openRejectQuoteModal(id);
      }
    });
    document.getElementById('pdf-modal-inquiry-btn').addEventListener('click', () => {
      if (state.viewingDoc) {
        const id = state.viewingDoc.id;
        closeModal('pdf-viewer-modal');
        openInquiryModal(id);
      }
    });

    // Descarga masiva en ZIP para gestoría
    document.getElementById('btn-open-zip-modal').addEventListener('click', () => {
      document.getElementById('zip-error').classList.add('hidden');
      openModal('zip-modal');
    });
    document.getElementById('zip-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('download_zip', e.currentTarget, async () => {
        const err = document.getElementById('zip-error');
        err.classList.add('hidden');
        const query = {
          year: document.getElementById('zip-year').value,
          quarter: document.getElementById('zip-quarter').value,
          doc_type: document.getElementById('zip-type').value,
        };
        if (isStaffUser()) {
          const cid = document.getElementById('filter-client').value;
          if (cid && cid !== '0') query.client_id = cid;
        }
        const check = await api('download_zip', { query: { ...query, check: '1' } });
        if (!check.ok || !check.count) {
          err.textContent = 'No hay documentos en ese año/trimestre con el tipo seleccionado.';
          err.classList.remove('hidden');
          return;
        }
        const params = new URLSearchParams({ action: 'download_zip', ...query });
        window.location.href = `${API_URL}?${params.toString()}`;
        closeModal('zip-modal');
        showToast(`Descargando ZIP con ${check.count} ${check.count === 1 ? 'documento' : 'documentos'} y resumen CSV...`);
      });
    });

    // Rechazar presupuesto o pedir modificación
    document.getElementById('reject-quote-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('reject_quote', e.currentTarget, async () => {
        const err = document.getElementById('reject-quote-error');
        err.classList.add('hidden');
        const mode = document.querySelector('input[name="reject_mode"]:checked')?.value || 'modificar';
        const res = await api('reject_quote', {
          method: 'POST',
          body: {
            document_id: Number(document.getElementById('rej-doc-id').value),
            mode,
            reason: document.getElementById('rej-reason').value.trim(),
          },
        });
        if (!res.ok) {
          err.textContent = res.error || 'Indica el motivo.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('reject-quote-modal');
        showToast(res.message);
        await loadDocuments();
      });
    });

    // Drag & Drop PDF + autocompletado inteligente en Admin
    const dropzone = document.getElementById('adoc-dropzone');
    const pdfInput = document.getElementById('adoc-pdf');
    if (dropzone && pdfInput) {
      pdfInput.addEventListener('change', () => {
        if (pdfInput.files && pdfInput.files[0]) {
          applySmartPdfMetadata(pdfInput.files[0]);
        }
      });
      ['dragenter', 'dragover'].forEach((ev) => {
        dropzone.addEventListener(ev, (e) => {
          e.preventDefault();
          dropzone.classList.add('border-[#111111]', 'bg-[#EDEDEF]');
        });
      });
      ['dragleave', 'drop'].forEach((ev) => {
        dropzone.addEventListener(ev, (e) => {
          e.preventDefault();
          dropzone.classList.remove('border-[#111111]', 'bg-[#EDEDEF]');
        });
      });
      dropzone.addEventListener('drop', (e) => {
        const files = e.dataTransfer?.files;
        if (!files || !files.length) return;
        const file = files[0];
        if (!file.name.toLowerCase().endsWith('.pdf')) {
          showToast('Solo se admiten archivos PDF.', 'error');
          return;
        }
        const dt = new DataTransfer();
        dt.items.add(file);
        pdfInput.files = dt.files;
        applySmartPdfMetadata(file);
      });
      document.getElementById('adoc-clear-file').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        resetDropzoneUi();
      });
    }

    // Enviar consulta de cliente
    document.getElementById('inquiry-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('send_inquiry', e.currentTarget, async () => {
        const err = document.getElementById('inquiry-error');
        err.classList.add('hidden');
        const res = await api('send_inquiry', {
          method: 'POST',
          body: {
            document_id: Number(document.getElementById('inq-doc-id').value),
            message: document.getElementById('inq-message').value.trim(),
          },
        });
        if (!res.ok) {
          err.textContent = res.error;
          err.classList.remove('hidden');
          return;
        }
        closeModal('inquiry-modal');
        showToast(res.message);
      });
    });

    // Perfil y Preferencia de Avisos Email
    document.getElementById('btn-open-profile').addEventListener('click', () => {
      if (!state.user) return;
      document.getElementById('prof-name').value = state.user.name || '';
      document.getElementById('prof-cif').value = state.user.cif || '';
      document.getElementById('prof-street').value = state.user.street || state.user.address || '';
      document.getElementById('prof-postal').value = state.user.postal_code || '';
      geoControllers.prof?.setValues({
        country: state.user.country || 'España',
        province: state.user.province || 'Cádiz',
        city: state.user.city || '',
      });
      document.getElementById('prof-phone').value = state.user.phone || '';
      document.getElementById('prof-email').value = state.user.email || '';
      document.getElementById('prof-email-notif').checked = !!state.user.email_notifications;
      const directEl = document.getElementById('prof-email-direct-link');
      if (directEl) directEl.checked = state.user.email_direct_link !== false;
      document.getElementById('prof-direct-link-wrapper')?.classList.toggle('hidden', isStaffUser());
      document.getElementById('prof-session-timeout').value = state.user.session_timeout || '1w';
      document.getElementById('prof-theme').value = state.user.theme || 'light';
      document.getElementById('profile-error').classList.add('hidden');
      document.getElementById('profile-billing-notice')?.classList.toggle('hidden', isStaffUser());
      openModal('profile-modal');
    });

    // Popup independiente: Cambiar contraseña con validaciones
    document.getElementById('btn-open-change-password').addEventListener('click', () => {
      document.getElementById('change-password-form').reset();
      document.getElementById('change-password-error').classList.add('hidden');
      openModal('change-password-modal');
      document.getElementById('chg-current-pass').focus();
    });
    document.getElementById('change-password-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('change_password', e.currentTarget, async () => {
        const err = document.getElementById('change-password-error');
        err.classList.add('hidden');
        const current_password = document.getElementById('chg-current-pass').value;
        const new_password = document.getElementById('chg-new-pass').value;
        const confirm_password = document.getElementById('chg-confirm-pass').value;

        if (!current_password) {
          err.textContent = 'Introduce tu contraseña actual.';
          err.classList.remove('hidden');
          return;
        }
        if (new_password.length < 6) {
          err.textContent = 'La nueva contraseña debe tener al menos 6 caracteres.';
          err.classList.remove('hidden');
          return;
        }
        if (new_password !== confirm_password) {
          err.textContent = 'La nueva contraseña y su confirmación no coinciden.';
          err.classList.remove('hidden');
          return;
        }
        if (new_password === current_password) {
          err.textContent = 'La nueva contraseña debe ser distinta a la actual.';
          err.classList.remove('hidden');
          return;
        }

        const res = await api('change_password', {
          method: 'POST',
          body: { current_password, new_password, confirm_password },
        });
        if (!res.ok) {
          err.textContent = res.error || 'No se pudo cambiar la contraseña.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('change-password-modal');
        showToast(res.message || 'Contraseña cambiada correctamente.');
      });
    });
    document.getElementById('profile-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('save_profile', e.currentTarget, async () => {
        const err = document.getElementById('profile-error');
        err.classList.add('hidden');
        const geo = geoControllers.prof ? geoControllers.prof.getValues() : { country: 'España', province: '', city: '' };
        const res = await api('profile', {
          method: 'POST',
          body: {
            name: document.getElementById('prof-name').value.trim(),
            street: document.getElementById('prof-street').value.trim(),
            postal_code: document.getElementById('prof-postal').value.trim(),
            city: geo.city,
            province: geo.province,
            country: geo.country,
            phone: document.getElementById('prof-phone').value.trim(),
            email: document.getElementById('prof-email').value.trim(),
            email_notifications: document.getElementById('prof-email-notif').checked,
            email_direct_link: document.getElementById('prof-email-direct-link')?.checked ?? true,
            session_timeout: document.getElementById('prof-session-timeout').value,
            theme: document.getElementById('prof-theme').value,
          },
        });
        if (!res.ok) {
          err.textContent = res.error;
          err.classList.remove('hidden');
          return;
        }
        state.user = res.user;
        applyTheme(state.user.theme || 'light');
        document.getElementById('dash-user-name').textContent = state.user.name;
        document.getElementById('dash-user-company').textContent = state.user.cif ? `CIF/DNI: ${state.user.cif}` : 'Sin CIF/DNI';
        document.getElementById('dash-user-email').textContent = state.user.email || '';
        closeModal('profile-modal');
        showToast(res.message);
      });
    });

    // Pestañas Cliente + copiar IBAN/concepto
    document.querySelectorAll('[data-client-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchClientTab(btn.getAttribute('data-client-tab')));
    });
    document.getElementById('btn-copy-iban').addEventListener('click', async () => {
      await navigator.clipboard?.writeText(document.getElementById('bank-iban').textContent.trim());
      showToast('IBAN copiado al portapapeles.');
    });
    document.getElementById('btn-copy-concept').addEventListener('click', async () => {
      await navigator.clipboard?.writeText(document.getElementById('bank-concept').textContent.trim());
      showToast('Concepto copiado al portapapeles.');
    });

    // Admin: botón Crear Cliente + filtros + acciones (editar, reenviar código, suspender, eliminar)
    document.getElementById('btn-admin-new-client').addEventListener('click', () => {
      document.getElementById('admin-client-form').reset();
      document.getElementById('acli-id').value = '';
      geoControllers.acli?.setValues({ country: 'España', province: 'Cádiz', city: 'Chiclana de la Frontera' });
      document.getElementById('admin-client-modal-title').textContent = 'Crear Nuevo Cliente';
      document.getElementById('admin-client-submit-btn').textContent = 'Crear Cliente';
      document.getElementById('acli-internal-notes').value = '';
      document.getElementById('acli-dup-alert')?.classList.add('hidden');
      document.getElementById('admin-client-error').classList.add('hidden');
      openModal('admin-client-modal');
      document.getElementById('acli-name').focus();
    });

    document.getElementById('admin-client-search').addEventListener('input', renderAdminClientsTable);
    document.getElementById('admin-client-type-filter').addEventListener('change', renderAdminClientsTable);
    document.getElementById('admin-client-status-filter').addEventListener('change', renderAdminClientsTable);

    document.getElementById('admin-clients-tbody').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-client-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-client-action');
      const cid = Number(btn.getAttribute('data-id'));
      const c = state.clients.find((x) => Number(x.id) === cid);
      if (!c) return;

      if (action === 'edit') {
        document.getElementById('admin-client-modal-title').textContent = 'Editar Datos de Cliente';
        document.getElementById('admin-client-submit-btn').textContent = 'Guardar Cliente';
        document.getElementById('acli-id').value = String(c.id);
        document.getElementById('acli-name').value = c.name || '';
        document.getElementById('acli-cif').value = c.cif || '';
        document.getElementById('acli-street').value = c.street || c.address || '';
        document.getElementById('acli-postal').value = c.postal_code || '';
        geoControllers.acli?.setValues({
          country: c.country || 'España',
          province: c.province || 'Cádiz',
          city: c.city || '',
        });
        document.getElementById('acli-phone').value = c.phone || '';
        document.getElementById('acli-email').value = c.email || '';
        document.getElementById('acli-code').value = c.client_code || '';
        document.getElementById('acli-type').value = c.client_type || 'Profesional';
        document.getElementById('acli-internal-notes').value = c.internal_notes || '';
        document.getElementById('acli-dup-alert')?.classList.add('hidden');
        document.getElementById('admin-client-error').classList.add('hidden');
        openModal('admin-client-modal');
      } else if (action === 'resend') {
        await withActionLock(`resend_${cid}`, btn, async () => {
          const res = await api('admin_resend_code', { method: 'POST', body: { id: cid } });
          showToast(res.ok ? res.message : (res.error || 'Error al reenviar código.'), res.ok ? 'success' : 'error');
        });
      } else if (action === 'toggle') {
        const nextActive = btn.getAttribute('data-active') === '1';
        await withActionLock(`toggle_${cid}`, btn, async () => {
          const res = await api('admin_toggle_client', { method: 'POST', body: { id: cid, is_active: nextActive } });
          showToast(res.ok ? res.message : (res.error || 'Error al actualizar estado.'), res.ok ? 'success' : 'error');
          if (res.ok) await loadAdminClients();
        });
      } else if (action === 'delete') {
        state.deletingDocId = null;
        state.deletingClientId = cid;
        document.getElementById('delete-modal-desc').textContent =
          `Vas a eliminar permanentemente al cliente "${c.name}" (${c.doc_count} documentos asociados). Esta acción borrará su ficha y sus PDFs.`;
        openModal('delete-modal');
      }
    });
    document.getElementById('admin-client-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('save_client', e.currentTarget, async () => {
        const err = document.getElementById('admin-client-error');
        err.classList.add('hidden');
        const cid = Number(document.getElementById('acli-id').value || 0);
        const endpoint = cid > 0 ? 'admin_update_client' : 'admin_create_client';
        const geo = geoControllers.acli ? geoControllers.acli.getValues() : { country: 'España', province: '', city: '' };
        const res = await api(endpoint, {
          method: 'POST',
          body: {
            id: cid > 0 ? cid : undefined,
            name: document.getElementById('acli-name').value.trim(),
            cif: document.getElementById('acli-cif').value.trim(),
            street: document.getElementById('acli-street').value.trim(),
            postal_code: document.getElementById('acli-postal').value.trim(),
            city: geo.city,
            province: geo.province,
            country: geo.country,
            phone: document.getElementById('acli-phone').value.trim(),
            email: document.getElementById('acli-email').value.trim(),
            client_code: document.getElementById('acli-code').value.trim(),
            client_type: document.getElementById('acli-type').value,
            internal_notes: document.getElementById('acli-internal-notes').value.trim(),
          },
        });
        if (!res.ok) {
          err.textContent = res.error;
          err.classList.remove('hidden');
          return;
        }
        closeModal('admin-client-modal');
        showToast(res.message);
        await loadAdminClients();
      });
    });

    // Admin tabs & subida PDF individual + Subida Masiva (Lote) + Ajustes
    document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchAdminTab(btn.getAttribute('data-admin-tab')));
    });
    document.getElementById('btn-admin-upload').addEventListener('click', () => openAdminDocModal(null));
    document.getElementById('btn-batch-upload').addEventListener('click', () => {
      state.batchItems = [];
      document.getElementById('batch-pdf-input').value = '';
      renderBatchQueue();
      openModal('batch-upload-modal');
    });

    const batchDrop = document.getElementById('batch-dropzone');
    const batchInput = document.getElementById('batch-pdf-input');
    if (batchDrop && batchInput) {
      batchInput.addEventListener('change', () => {
        if (batchInput.files?.length) analyzeBatchFiles(batchInput.files);
      });
      ['dragenter', 'dragover'].forEach((ev) => {
        batchDrop.addEventListener(ev, (e) => {
          e.preventDefault();
          batchDrop.classList.add('border-[#111111]', 'bg-[#EDEDEF]');
        });
      });
      ['dragleave', 'drop'].forEach((ev) => {
        batchDrop.addEventListener(ev, (e) => {
          e.preventDefault();
          batchDrop.classList.remove('border-[#111111]', 'bg-[#EDEDEF]');
        });
      });
      batchDrop.addEventListener('drop', (e) => {
        if (e.dataTransfer?.files?.length) analyzeBatchFiles(e.dataTransfer.files);
      });
    }

    document.getElementById('batch-queue-tbody').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-batch-pick-client]');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-batch-pick-client'));
      const item = state.batchItems[idx];
      if (!item) return;
      openClientPicker({
        title: `Asignar Cliente · ${item.docNumber || item.file.name}`,
        selectedId: item.clientId || 0,
        allowAll: false,
        onSelect: (cli) => {
          if (state.batchItems[idx]) {
            state.batchItems[idx].clientId = cli ? Number(cli.id) : 0;
            renderBatchQueue();
          }
        },
      });
    });

    document.getElementById('btn-run-batch-upload').addEventListener('click', async () => {
      const toUpload = state.batchItems.filter((it) => it.clientId > 0 && !it.uploaded);
      if (!toUpload.length) return;
      const prog = document.getElementById('batch-progress-box');
      const runBtn = document.getElementById('btn-run-batch-upload');
      runBtn.disabled = true;
      prog.classList.remove('hidden');

      let okCount = 0;
      for (let i = 0; i < toUpload.length; i++) {
        const it = toUpload[i];
        prog.textContent = `Subiendo ${i + 1} de ${toUpload.length}: ${it.docNumber || it.file.name}...`;
        const fd = new FormData();
        fd.append('client_mode', 'existing');
        fd.append('client_id', String(it.clientId));
        fd.append('doc_type', it.docType);
        fd.append('doc_number', it.docNumber);
        fd.append('doc_date', it.docDate);
        fd.append('title', it.title || it.file.name);
        fd.append('amount', String(it.amount || 0));
        fd.append('status', it.status);
        fd.append('sede', 'Sede Exposición (N23)');
        fd.append('notes', it.notes || '');
        fd.append('pdf_file', it.file);

        const res = await api('admin_create_document', { method: 'POST', formData: fd });
        if (res.ok) {
          it.uploaded = true;
          okCount++;
        }
      }
      prog.classList.add('hidden');
      renderBatchQueue();
      showToast(`Subida masiva completada: ${okCount} de ${toUpload.length} PDFs subidos y notificados.`);
      await Promise.all([loadDocuments(), loadAdminClients()]);
    });

    // Ajustes del Portal (IBAN, Banner Global, Correo SMTP)
    document.getElementById('set-mail-mode').addEventListener('change', (e) => {
      document.getElementById('set-smtp-fields').classList.toggle('hidden', e.target.value !== 'smtp');
    });
    document.getElementById('admin-settings-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('save_settings', e.currentTarget, async () => {
        const res = await api('admin_save_settings', {
          method: 'POST',
          body: {
            global_banner_enabled: document.getElementById('set-banner-enabled').checked,
            global_banner_text: document.getElementById('set-banner-text').value.trim(),
            global_banner_style: document.getElementById('set-banner-style').value,
            bank_holder: document.getElementById('set-bank-holder').value.trim(),
            bank_iban: document.getElementById('set-bank-iban').value.trim(),
            contact_email: document.getElementById('set-contact-email').value.trim(),
            mail_mode: document.getElementById('set-mail-mode').value,
            mail_from: document.getElementById('set-mail-from').value.trim(),
            smtp_host: document.getElementById('set-smtp-host').value.trim(),
            smtp_port: document.getElementById('set-smtp-port').value,
            smtp_encryption: document.getElementById('set-smtp-enc').value,
            smtp_user: document.getElementById('set-smtp-user').value.trim(),
            smtp_pass: document.getElementById('set-smtp-pass').value,
          },
        });
        showToast(res.ok ? res.message : (res.error || 'Error al guardar ajustes.'), res.ok ? 'success' : 'error');
        if (res.ok) await loadDocuments();
      });
    });
    document.querySelectorAll('input[name="client_mode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const isNew = document.querySelector('input[name="client_mode"]:checked').value === 'new';
        document.getElementById('adoc-existing-client-box').classList.toggle('hidden', isNew);
        document.getElementById('adoc-new-client-box').classList.toggle('hidden', !isNew);
      });
    });

    document.getElementById('admin-doc-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const formEl = e.currentTarget;
      withActionLock('save_doc', formEl, async () => {
        geoControllers['adoc-new']?.getValues();
        const err = document.getElementById('admin-doc-error');
        err.classList.add('hidden');
        const mode = formEl.querySelector('input[name="client_mode"]:checked')?.value || 'existing';
        if (!state.editingDocId && mode === 'existing' && Number(document.getElementById('adoc-client-id').value) <= 0) {
          err.textContent = 'Debes buscar y seleccionar un cliente antes de subir el documento.';
          err.classList.remove('hidden');
          return;
        }
        if (!document.getElementById('adoc-number').value.trim()) {
          err.textContent = 'El número de documento es obligatorio.';
          err.classList.remove('hidden');
          return;
        }
        if (!document.getElementById('adoc-date').value.trim()) {
          err.textContent = 'La fecha del documento es obligatoria.';
          err.classList.remove('hidden');
          return;
        }
        if (document.getElementById('adoc-amount').value.trim() === '') {
          err.textContent = 'El importe (€) es obligatorio.';
          err.classList.remove('hidden');
          return;
        }
        const formData = new FormData(formEl);
        const action = state.editingDocId ? 'admin_update_document' : 'admin_create_document';
        const res = await api(action, { method: 'POST', formData });
        if (!res.ok) {
          err.textContent = res.error || 'Error al guardar documento.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('admin-doc-modal');
        showToast(res.message);
        await Promise.all([loadDocuments(), loadAdminClients()]);
      });
    });

    document.getElementById('btn-confirm-delete').addEventListener('click', (e) => {
      withActionLock('confirm_delete', e.currentTarget, async () => {
        if (state.pendingAuditPurge) {
          const payload = state.pendingAuditPurge;
          state.pendingAuditPurge = null;
          const res = await api('admin_purge_audit', { method: 'POST', body: payload });
          closeModal('delete-modal');
          showToast(res.ok ? res.message : (res.error || 'Error al borrar registros de auditoría.'), res.ok ? 'success' : 'error');
          if (res.ok) await loadAdminAudit();
          return;
        }
        if (state.deletingStaffId) {
          const sid = state.deletingStaffId;
          state.deletingStaffId = null;
          const res = await api('admin_delete_staff', { method: 'POST', body: { id: sid } });
          closeModal('delete-modal');
          showToast(res.ok ? res.message : (res.error || 'Error al eliminar empleado.'), res.ok ? 'success' : 'error');
          if (res.ok) await loadAdminStaff();
          return;
        }
        if (state.deletingInquiryId) {
          const inqId = state.deletingInquiryId;
          state.deletingInquiryId = null;
          const res = await api('admin_delete_inquiry', { method: 'POST', body: { id: inqId } });
          closeModal('delete-modal');
          showToast(res.ok ? res.message : (res.error || 'Error al eliminar consulta.'), res.ok ? 'success' : 'error');
          if (res.ok) await Promise.all([loadAdminInquiries(), loadDocuments()]);
          return;
        }
        if (state.deletingClientId) {
          const cid = state.deletingClientId;
          state.deletingClientId = null;
          const res = await api('admin_delete_client', { method: 'POST', body: { id: cid } });
          closeModal('delete-modal');
          showToast(res.ok ? res.message : (res.error || 'Error al eliminar cliente.'), res.ok ? 'success' : 'error');
          if (res.ok) await Promise.all([loadDocuments(), loadAdminClients()]);
          return;
        }
        if (!state.deletingDocId) return;
        const res = await api('admin_delete_document', { method: 'POST', body: { id: state.deletingDocId } });
        closeModal('delete-modal');
        state.deletingDocId = null;
        if (!res.ok) {
          showToast(res.error || 'Error al eliminar.', 'error');
          return;
        }
        showToast(res.message);
        await Promise.all([loadDocuments(), loadAdminClients()]);
      });
    });

    // Filtros y acciones (responder, editar respuesta, borrar) en Consultas de Clientes
    document.getElementById('admin-inquiry-filter-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-inq-filter]');
      if (!btn) return;
      state.inquiryFilter = btn.getAttribute('data-inq-filter');
      renderAdminInquiriesList();
    });

    document.getElementById('admin-inquiries-list').addEventListener('click', (e) => {
      const editBtn = e.target.closest('button[data-edit-inquiry]');
      if (editBtn) {
        state.editingInquiryId = Number(editBtn.getAttribute('data-edit-inquiry'));
        renderAdminInquiriesList();
        return;
      }
      const cancelBtn = e.target.closest('button[data-cancel-edit-inquiry]');
      if (cancelBtn) {
        state.editingInquiryId = null;
        renderAdminInquiriesList();
        return;
      }
      const delBtn = e.target.closest('button[data-delete-inquiry]');
      if (delBtn) {
        const inqId = Number(delBtn.getAttribute('data-delete-inquiry'));
        state.deletingDocId = null;
        state.deletingClientId = null;
        state.deletingInquiryId = inqId;
        document.getElementById('delete-modal-desc').textContent =
          '¿Seguro que quieres borrar este mensaje de consulta y su respuesta? Esta acción no se puede deshacer.';
        openModal('delete-modal');
        return;
      }
      const btn = e.target.closest('button[data-resolve-inquiry]');
      if (!btn) return;
      const inqId = Number(btn.getAttribute('data-resolve-inquiry'));
      withActionLock(`resolve_inq_${inqId}`, btn, async () => {
        const input = document.querySelector(`input[data-reply-input="${inqId}"]`);
        const reply = input ? input.value.trim() : '';
        const res = await api('admin_resolve_inquiry', { method: 'POST', body: { id: inqId, reply } });
        if (res.ok) {
          state.editingInquiryId = null;
          showToast(res.message);
          await Promise.all([loadAdminInquiries(), loadDocuments()]);
        }
      });
    });

    // Instalación PWA
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredPwaPrompt = e;
      document.getElementById('btn-install-pwa')?.classList.remove('hidden');
    });
    document.getElementById('btn-install-pwa')?.addEventListener('click', async () => {
      if (!state.deferredPwaPrompt) return;
      state.deferredPwaPrompt.prompt();
      await state.deferredPwaPrompt.userChoice;
      state.deferredPwaPrompt = null;
      document.getElementById('btn-install-pwa')?.classList.add('hidden');
    });

    // Cierre de modales
    // Aviso en tiempo real de cliente duplicado (por CIF/DNI o correo)
    document.getElementById('adoc-new-cif')?.addEventListener('input', updateAdocDuplicateAlert);
    document.getElementById('adoc-new-email')?.addEventListener('input', updateAdocDuplicateAlert);
    document.getElementById('btn-use-dup-client')?.addEventListener('click', (e) => {
      const cid = e.currentTarget.getAttribute('data-client-id');
      if (!cid) return;
      const existingRadio = document.querySelector('input[name="client_mode"][value="existing"]');
      if (existingRadio) {
        existingRadio.checked = true;
        document.getElementById('adoc-existing-client-box').classList.remove('hidden');
        document.getElementById('adoc-new-client-box').classList.add('hidden');
      }
      document.getElementById('adoc-client-id').value = cid;
      syncClientPickerTriggers();
      document.getElementById('adoc-new-dup-alert')?.classList.add('hidden');
      showToast('Cliente existente seleccionado.');
    });
    document.getElementById('acli-cif')?.addEventListener('input', updateAcliDuplicateAlert);
    document.getElementById('acli-email')?.addEventListener('input', updateAcliDuplicateAlert);

    // Plantillas rápidas de avisos globales para clientes + botón Backup (.ZIP)
    document.querySelectorAll('[data-banner-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('set-banner-enabled').checked = true;
        document.getElementById('set-banner-text').value = btn.getAttribute('data-banner-preset') || '';
        document.getElementById('set-banner-style').value = btn.getAttribute('data-banner-style') || 'warning';
        document.getElementById('set-banner-text').focus();
        showToast('Plantilla aplicada. Edita el texto si lo necesitas y pulsa "Guardar Ajustes".');
      });
    });
    document.getElementById('btn-download-backup')?.addEventListener('click', () => {
      showToast('Generando copia de seguridad completa (.ZIP)...');
      window.location.href = `${API_URL}?action=admin_download_backup`;
    });

    // Centro de Ayuda interactivo (3 vistas separadas: Visitante en login, Cliente y Equipo Millán)
    const switchHelpTab = (tab) => {
      document.getElementById('help-section-guest')?.classList.toggle('hidden', tab !== 'guest');
      document.getElementById('help-section-client')?.classList.toggle('hidden', tab !== 'client');
      document.getElementById('help-section-staff')?.classList.toggle('hidden', tab !== 'staff');
      document.querySelectorAll('#help-tabs-bar button[data-help-tab]').forEach((b) => {
        const active = b.getAttribute('data-help-tab') === tab;
        b.className = active
          ? 'px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-[#111111] text-white cursor-pointer'
          : 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-[#EDEDEF] text-[#3F3F46] hover:bg-[#E4E4E7] cursor-pointer';
      });
    };
    const filterHelpItems = () => {
      const q = normalizeSearchText(document.getElementById('help-search-input')?.value || '');
      const activeSection = ['help-section-guest', 'help-section-staff', 'help-section-client']
        .map((id) => document.getElementById(id))
        .find((el) => el && !el.classList.contains('hidden'));
      let shown = 0;
      activeSection?.querySelectorAll('.help-item').forEach((det) => {
        const match = !q || normalizeSearchText(det.textContent || '').includes(q);
        det.classList.toggle('hidden', !match);
        if (match && q) det.open = true;
        if (match) shown++;
      });
      document.getElementById('help-no-results')?.classList.toggle('hidden', shown > 0);
    };
    document.getElementById('btn-open-help')?.addEventListener('click', () => {
      const isLoggedIn = Boolean(state.user);
      const isStaff = isStaffUser();
      document.getElementById('help-tabs-bar')?.classList.toggle('hidden', !isStaff);
      const searchEl = document.getElementById('help-search-input');
      if (searchEl) {
        searchEl.value = '';
        searchEl.placeholder = isLoggedIn
          ? 'Buscar en la ayuda (ej. ZIP, presupuesto, facturación, móvil, papelera)...'
          : 'Buscar ayuda de acceso (ej. contraseña, código, bloqueo, móvil)...';
      }
      document.getElementById('help-modal-title').textContent = isLoggedIn
        ? 'Centro de Ayuda — Portal de Clientes'
        : 'Ayuda de Acceso — Portal de Clientes';
      switchHelpTab(!isLoggedIn ? 'guest' : (isStaff ? 'staff' : 'client'));
      filterHelpItems();
      openModal('help-modal');
    });
    document.querySelectorAll('#help-tabs-bar button[data-help-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchHelpTab(btn.getAttribute('data-help-tab'));
        filterHelpItems();
      });
    });
    document.getElementById('help-search-input')?.addEventListener('input', filterHelpItems);
    document.getElementById('help-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'help-modal') closeModal('help-modal');
    });
    const openHelpEmailModal = (presetSubject = '') => {
      document.getElementById('help-email-form').reset();
      document.getElementById('help-email-error').classList.add('hidden');
      if (state.user) {
        document.getElementById('help-email-name').value = state.user.name || '';
        document.getElementById('help-email-from').value = state.user.email || '';
        document.getElementById('help-email-phone').value = state.user.phone || '';
      }
      if (presetSubject) {
        document.getElementById('help-email-subject').value = presetSubject;
      }
      openModal('help-email-modal');
      setTimeout(() => {
        const focusEl = presetSubject
          ? document.getElementById('help-email-message')
          : (state.user ? document.getElementById('help-email-subject') : document.getElementById('help-email-name'));
        focusEl?.focus();
      }, 40);
    };
    document.getElementById('btn-open-help-email')?.addEventListener('click', () => openHelpEmailModal(''));
    document.querySelectorAll('[data-open-help-email-subject]').forEach((btn) => {
      btn.addEventListener('click', () => openHelpEmailModal(btn.getAttribute('data-open-help-email-subject') || ''));
    });
    document.getElementById('help-email-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('send_support_email', e.currentTarget, async () => {
        const err = document.getElementById('help-email-error');
        err.classList.add('hidden');
        const name = document.getElementById('help-email-name').value.trim();
        const email = document.getElementById('help-email-from').value.trim();
        const phone = document.getElementById('help-email-phone').value.trim();
        const subject = document.getElementById('help-email-subject').value.trim();
        const message = document.getElementById('help-email-message').value.trim();
        if (name.length < 2) {
          err.textContent = 'Introduce tu nombre o razón social.';
          err.classList.remove('hidden');
          return;
        }
        if (!email || !email.includes('@')) {
          err.textContent = 'Introduce un correo electrónico válido.';
          err.classList.remove('hidden');
          return;
        }
        if (subject.length < 3) {
          err.textContent = 'El asunto debe tener al menos 3 caracteres.';
          err.classList.remove('hidden');
          return;
        }
        if (message.length < 10) {
          err.textContent = 'Escribe tu mensaje con un poco más de detalle (mínimo 10 caracteres).';
          err.classList.remove('hidden');
          return;
        }
        const res = await api('send_support_email', {
          method: 'POST',
          body: { name, email, phone, subject, message },
        });
        if (!res.ok) {
          err.textContent = res.error || 'No se pudo enviar el correo.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('help-email-modal');
        closeModal('help-modal');
        showToast(res.message);
      });
    });

    // Modal aviso "ver presupuesto antes" + Modal confirmación de aceptación
    document.getElementById('btn-must-view-open-pdf')?.addEventListener('click', () => {
      const id = state.pendingMustViewDocId;
      state.pendingMustViewDocId = null;
      closeModal('quote-must-view-modal');
      if (id) openPdfViewer(id);
    });
    document.getElementById('btn-confirm-accept-quote')?.addEventListener('click', (e) => {
      const id = state.pendingAcceptQuoteId;
      if (!id) return;
      acceptQuote(id, e.currentTarget);
    });

    // Fecha de vencimiento / validez opcional (desactivada por defecto)
    document.getElementById('adoc-due-enabled')?.addEventListener('change', (e) => {
      const checked = e.currentTarget.checked;
      document.getElementById('adoc-due-date-box').classList.toggle('hidden', !checked);
      if (!checked) {
        document.getElementById('adoc-due-date').value = '';
      }
    });

    // Exportar clientes a CSV
    document.getElementById('btn-export-clients-csv')?.addEventListener('click', exportClientsToCsv);

    // Reenviar documento por email (3 botones + segundo modal de otro correo)
    document.getElementById('btn-resend-registered-email')?.addEventListener('click', (e) => {
      if (!state.resendingDoc) return;
      withActionLock('resend_doc_reg', e.currentTarget, async () => {
        const res = await api('admin_resend_document_email', {
          method: 'POST',
          body: { doc_id: state.resendingDoc.id },
        });
        if (!res.ok) {
          showToast(res.error || 'No se pudo reenviar el correo.', 'error');
          return;
        }
        closeModal('resend-doc-modal');
        showToast(res.message);
      });
    });
    document.getElementById('btn-resend-other-email')?.addEventListener('click', () => {
      if (!state.resendingDoc) return;
      document.getElementById('resend-other-form').reset();
      document.getElementById('resend-other-error').classList.add('hidden');
      document.getElementById('resend-other-subtitle').textContent =
        `${state.resendingDoc.doc_type} ${state.resendingDoc.doc_number}`;
      openModal('resend-doc-other-modal');
      setTimeout(() => document.getElementById('resend-other-email-input').focus(), 40);
    });
    document.getElementById('resend-other-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.resendingDoc) return;
      withActionLock('resend_doc_other', e.currentTarget, async () => {
        const err = document.getElementById('resend-other-error');
        err.classList.add('hidden');
        const email = document.getElementById('resend-other-email-input').value.trim();
        if (!email || !email.includes('@')) {
          err.textContent = 'Introduce una dirección de correo electrónico válida.';
          err.classList.remove('hidden');
          return;
        }
        const res = await api('admin_resend_document_email', {
          method: 'POST',
          body: { doc_id: state.resendingDoc.id, email },
        });
        if (!res.ok) {
          err.textContent = res.error || 'No se pudo reenviar el documento.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('resend-doc-other-modal');
        closeModal('resend-doc-modal');
        showToast(res.message);
      });
    });

    // Papelera de Documentos (14 días, solo Admin)
    document.getElementById('btn-open-trash')?.addEventListener('click', async () => {
      await loadTrash();
      openModal('trash-modal');
    });
    document.getElementById('trash-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-trash-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-trash-action');
      const id = Number(btn.getAttribute('data-id'));
      if (act === 'restore') {
        withActionLock(`restore_${id}`, btn, async () => {
          const res = await api('admin_restore_document', { method: 'POST', body: { id } });
          showToast(res.ok ? res.message : (res.error || 'Error al restaurar.'), res.ok ? 'success' : 'error');
          if (res.ok) await Promise.all([loadTrash(), loadDocuments()]);
        });
      } else if (act === 'perm_delete') {
        withActionLock(`pdel_${id}`, btn, async () => {
          const res = await api('admin_permanent_delete_document', { method: 'POST', body: { id } });
          showToast(res.ok ? res.message : (res.error || 'Error al eliminar.'), res.ok ? 'success' : 'error');
          if (res.ok) await Promise.all([loadTrash(), loadDocuments()]);
        });
      }
    });
    document.getElementById('btn-empty-trash')?.addEventListener('click', (e) => {
      withActionLock('empty_trash', e.currentTarget, async () => {
        const res = await api('admin_empty_trash', { method: 'POST', body: {} });
        showToast(res.ok ? res.message : (res.error || 'Error al vaciar papelera.'), res.ok ? 'success' : 'error');
        if (res.ok) await Promise.all([loadTrash(), loadDocuments()]);
      });
    });

    // Envío Masivo de Avisos (Admin y Empleado / Comercial)
    document.getElementById('btn-open-broadcast')?.addEventListener('click', () => {
      document.getElementById('broadcast-form').reset();
      document.getElementById('broadcast-error').classList.add('hidden');
      document.getElementById('bcast-send-email').checked = true;
      const allOpt = document.getElementById('bcast-opt-all-users');
      if (allOpt) allOpt.hidden = !isAdminUser();
      openModal('broadcast-modal');
      setTimeout(() => document.getElementById('bcast-title').focus(), 40);
    });
    document.querySelectorAll('[data-bcast-preset-title]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('bcast-title').value = btn.getAttribute('data-bcast-preset-title') || '';
        document.getElementById('bcast-message').value = btn.getAttribute('data-bcast-preset-msg') || '';
        document.getElementById('bcast-message').focus();
      });
    });
    document.getElementById('broadcast-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('send_broadcast', e.currentTarget, async () => {
        const err = document.getElementById('broadcast-error');
        err.classList.add('hidden');
        const title = document.getElementById('bcast-title').value.trim();
        const message = document.getElementById('bcast-message').value.trim();
        if (title.length < 3) {
          err.textContent = 'El asunto debe tener al menos 3 caracteres.';
          err.classList.remove('hidden');
          return;
        }
        if (message.length < 5) {
          err.textContent = 'El mensaje debe tener al menos 5 caracteres.';
          err.classList.remove('hidden');
          return;
        }
        const res = await api('admin_broadcast_message', {
          method: 'POST',
          body: {
            audience: document.getElementById('bcast-audience').value,
            title,
            message,
            send_email: document.getElementById('bcast-send-email').checked,
          },
        });
        if (!res.ok) {
          err.textContent = res.error || 'No se pudo enviar el aviso masivo.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('broadcast-modal');
        showToast(res.message);
      });
    });

    // Paginación de Auditoría
    document.getElementById('audit-page-size')?.addEventListener('change', (e) => {
      state.auditPageSize = Number(e.target.value) || 25;
      state.auditPage = 1;
      loadAdminAudit();
    });
    document.getElementById('audit-prev-page')?.addEventListener('click', () => {
      if (state.auditPage > 1) {
        state.auditPage--;
        loadAdminAudit();
      }
    });
    document.getElementById('audit-next-page')?.addEventListener('click', () => {
      if (state.auditPage < state.auditTotalPages) {
        state.auditPage++;
        loadAdminAudit();
      }
    });

    // Retención y limpieza de Auditoría (solo Admin)
    document.getElementById('btn-open-audit-retention')?.addEventListener('click', () => {
      document.getElementById('audit-retention-select').value = state.auditRetentionDays || 'never';
      const cntLbl = document.getElementById('audit-total-count-label');
      if (cntLbl) cntLbl.textContent = `${state.auditTotalCount} ${state.auditTotalCount === 1 ? 'evento registrado' : 'eventos registrados'} actualmente`;
      openModal('audit-retention-modal');
    });
    document.getElementById('btn-save-audit-retention')?.addEventListener('click', (e) => {
      withActionLock('save_audit_retention', e.currentTarget, async () => {
        const val = document.getElementById('audit-retention-select').value;
        const res = await api('admin_save_audit_retention', { method: 'POST', body: { retention_days: val } });
        if (!res.ok) {
          showToast(res.error || 'No se pudo guardar la retención.', 'error');
          return;
        }
        showToast(res.message);
        await loadAdminAudit();
      });
    });
    document.getElementById('btn-purge-audit-older')?.addEventListener('click', () => {
      const days = parseInt(document.getElementById('audit-purge-days').value, 10);
      if (!days || days < 1 || days > 3650) {
        showToast('Introduce un número de días válido (entre 1 y 3650).', 'error');
        return;
      }
      state.deletingDocId = null;
      state.deletingClientId = null;
      state.deletingInquiryId = null;
      state.deletingStaffId = null;
      state.pendingAuditPurge = { mode: 'older_than', days };
      document.getElementById('delete-modal-desc').textContent =
        `Se eliminarán permanentemente todos los registros de auditoría con más de ${days} días de antigüedad.`;
      openModal('delete-modal');
    });
    document.getElementById('btn-purge-audit-all')?.addEventListener('click', () => {
      state.deletingDocId = null;
      state.deletingClientId = null;
      state.deletingInquiryId = null;
      state.deletingStaffId = null;
      state.pendingAuditPurge = { mode: 'all' };
      document.getElementById('delete-modal-desc').textContent =
        'Se eliminarán permanentemente TODOS los registros del historial de actividad y auditoría. Esta acción no se puede deshacer.';
      openModal('delete-modal');
    });

    // Estadísticas: cambio de año
    document.getElementById('stats-year-select')?.addEventListener('change', (e) => {
      loadAdminStats(e.target.value);
    });

    // Panel de Empleados (solo Admin)
    document.getElementById('btn-open-new-staff')?.addEventListener('click', () => openAdminStaffModal(null));
    document.getElementById('btn-open-staff-change-password')?.addEventListener('click', () => {
      const sid = Number(document.getElementById('astaff-id').value || 0);
      if (!sid) return;
      const empName = document.getElementById('astaff-name').value.trim();
      document.getElementById('staff-chg-pass-form').reset();
      document.getElementById('staff-chg-pass-error').classList.add('hidden');
      document.getElementById('staff-chg-pass-sub').textContent = empName ? `Empleado: ${empName}` : '';
      openModal('admin-staff-password-modal');
      setTimeout(() => document.getElementById('staff-chg-new-pass').focus(), 40);
    });
    document.getElementById('staff-chg-pass-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('staff_change_password', e.currentTarget, async () => {
        const err = document.getElementById('staff-chg-pass-error');
        err.classList.add('hidden');
        const sid = Number(document.getElementById('astaff-id').value || 0);
        const newPass = document.getElementById('staff-chg-new-pass').value;
        const confirmPass = document.getElementById('staff-chg-confirm-pass').value;
        if (newPass.length < 6) {
          err.textContent = 'La nueva contraseña debe tener al menos 6 caracteres.';
          err.classList.remove('hidden');
          return;
        }
        if (newPass !== confirmPass) {
          err.textContent = 'La nueva contraseña y su confirmación no coinciden.';
          err.classList.remove('hidden');
          return;
        }
        const res = await api('admin_change_staff_password', {
          method: 'POST',
          body: { id: sid, new_password: newPass, confirm_password: confirmPass },
        });
        if (!res.ok) {
          err.textContent = res.error || 'No se pudo cambiar la contraseña.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('admin-staff-password-modal');
        showToast(res.message || 'Contraseña del empleado actualizada correctamente.');
      });
    });
    document.getElementById('admin-staff-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      withActionLock('save_staff', e.currentTarget, async () => {
        const err = document.getElementById('admin-staff-error');
        err.classList.add('hidden');
        const sid = Number(document.getElementById('astaff-id').value || 0);
        const endpoint = sid > 0 ? 'admin_update_staff' : 'admin_create_staff';
        const res = await api(endpoint, {
          method: 'POST',
          body: {
            id: sid > 0 ? sid : undefined,
            name: document.getElementById('astaff-name').value.trim(),
            email: document.getElementById('astaff-email').value.trim(),
            phone: document.getElementById('astaff-phone').value.trim(),
            staff_sede: document.getElementById('astaff-sede').value,
            password: document.getElementById('astaff-password').value,
            can_view_stats: document.getElementById('astaff-can-stats').checked,
          },
        });
        if (!res.ok) {
          err.textContent = res.error || 'Error al guardar empleado.';
          err.classList.remove('hidden');
          return;
        }
        closeModal('admin-staff-modal');
        showToast(res.message);
        await loadAdminStaff();
      });
    });
    document.getElementById('admin-staff-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-staff-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-staff-action');
      const sid = Number(btn.getAttribute('data-id'));
      const emp = (state.staffList || []).find((x) => Number(x.id) === sid);
      if (!emp) return;
      if (action === 'edit') {
        openAdminStaffModal(emp);
      } else if (action === 'toggle') {
        const nextActive = btn.getAttribute('data-active') === '1';
        await withActionLock(`toggle_staff_${sid}`, btn, async () => {
          const res = await api('admin_toggle_staff', { method: 'POST', body: { id: sid, is_active: nextActive } });
          showToast(res.ok ? res.message : (res.error || 'Error al actualizar empleado.'), res.ok ? 'success' : 'error');
          if (res.ok) await loadAdminStaff();
        });
      } else if (action === 'delete') {
        state.deletingDocId = null;
        state.deletingClientId = null;
        state.deletingInquiryId = null;
        state.deletingStaffId = sid;
        document.getElementById('delete-modal-desc').textContent =
          `Vas a eliminar permanentemente la cuenta del empleado "${emp.name}" (${emp.email}).`;
        openModal('delete-modal');
      }
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const alertBox = document.getElementById('portal-toast-container');
        if (alertBox && !alertBox.classList.contains('hidden')) {
          dismissPortalAlert();
          return;
        }
        const helpEmail = document.getElementById('help-email-modal');
        if (helpEmail && !helpEmail.classList.contains('hidden')) {
          closeModal('help-email-modal');
          return;
        }
        const resendOther = document.getElementById('resend-doc-other-modal');
        if (resendOther && !resendOther.classList.contains('hidden')) {
          closeModal('resend-doc-other-modal');
          return;
        }
        const picker = document.getElementById('client-picker-modal');
        if (picker && !picker.classList.contains('hidden')) {
          closeModal('client-picker-modal');
          return;
        }
        const staffChg = document.getElementById('admin-staff-password-modal');
        if (staffChg && !staffChg.classList.contains('hidden')) {
          closeModal('admin-staff-password-modal');
          return;
        }
        const chg = document.getElementById('change-password-modal');
        if (chg && !chg.classList.contains('hidden')) {
          closeModal('change-password-modal');
          return;
        }
        ALL_MODAL_IDS.forEach(closeModal);
      }
    });
  }

  async function init() {
    geoControllers.acli = createGeoController('acli');
    geoControllers['adoc-new'] = createGeoController('adoc-new');
    geoControllers.prof = createGeoController('prof');
    bindEvents();

    // Registrar Service Worker para instalación PWA
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('portal-sw.js').catch(() => {});
    }

    // Ocultar accesos de prueba automáticamente en producción (solo visibles en localhost)
    const health = await api('health');
    if (health && health.ok && health.localhost === false) {
      document.getElementById('demo-accounts-box')?.classList.add('hidden');
    }

    const res = await api('me');
    if (res.ok && res.authenticated && res.user) {
      await enterDashboard(res.user);
    } else {
      showView('auth');
    }

    // Comprobar periódicamente si la sesión ha caducado según la preferencia elegida
    setInterval(async () => {
      if (!state.user) return;
      const check = await api('me');
      if (check.ok && !check.authenticated) {
        state.user = null;
        showView('auth');
        switchAuthTab('login');
        showToast('Tu sesión se ha cerrado automáticamente según tu configuración.', 'error');
      }
    }, 60000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
