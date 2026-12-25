const API_BASE_URL = window.DRIVENOVA_API_URL || 'https://drivenova-backend.onrender.com';

let currentFilter = 'all';
let isDarkMode = false;
let currentSelectedCar = null;
let currentUser = null;
let pendingPasswordResetToken = '';
let fleetCarsCache = null;
let fleetCarsRequest = null;
let lastModalFocus = null;
let popupTimer = null;

// Admin state
let adminBookingsCache = [];
let adminCarsCache = [];
let adminActiveTab = 'overview';

// Finish OAuth sign-in by exchanging the short-lived code from the URL hash.
(async function finishOAuthSignIn() {
  const queryParams = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const code = hashParams.get('oauth_code') || queryParams.get('oauth_code');
  const authError = queryParams.get('error') || hashParams.get('error');
  if (!code && !authError) return;

  window.history.replaceState({}, document.title, window.location.pathname);
  if (authError) {
    window.DRIVENOVA_AUTH_ERROR = authError.replace(/_/g, ' ');
    return;
  }

  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/oauth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    const data = await response.json();
    if (!response.ok || !data.token) throw new Error(data.error || 'Could not complete sign-in.');
    localStorage.setItem('jwt_token', data.token);
    await loadCurrentUser();
    renderAuthButtons();
    if (document.readyState !== 'loading') resumePendingBooking();
    showPopupMessage('Signed in successfully.', 'success');
  } catch (error) {
    console.error('OAuth sign-in failed:', error);
    localStorage.removeItem('jwt_token');
    window.DRIVENOVA_AUTH_ERROR = error.message;
  }
})();

// Handle email verification and password reset links.
(function handleAccountLinks() {
  const params = new URLSearchParams(window.location.search);
  const verificationToken = params.get('verify_email');
  const resetToken = params.get('reset_token');
  if (!verificationToken && !resetToken) return;

  window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  document.addEventListener('DOMContentLoaded', async () => {
    if (verificationToken) {
      try {
        const response = await fetch(`${API_BASE_URL}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: verificationToken })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'This verification link could not be used.');
        if (currentUser) currentUser.isEmailVerified = true;
        showPopupMessage(data.message || 'Email address verified.', 'success');
      } catch (error) {
        showPopupMessage(error.message || 'Email verification failed.', 'error');
      }
    }

    if (resetToken) {
      pendingPasswordResetToken = resetToken;
      openAccountLinkModal('reset');
    }
  });
})();

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function focusModal(modal, preferredSelector) {
  if (!modal) return;
  lastModalFocus = document.activeElement;
  const preferred = preferredSelector ? modal.querySelector(preferredSelector) : null;
  const firstField = modal.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href]');
  (preferred || firstField)?.focus();
}

function restoreModalFocus() {
  if (lastModalFocus && document.contains(lastModalFocus) && typeof lastModalFocus.focus === 'function') {
    lastModalFocus.focus();
  }
  lastModalFocus = null;
}

// Escape & focus trap for modals
document.addEventListener('keydown', (event) => {
  const openModals = [...document.querySelectorAll('.modal.visible')];
  const modal = openModals[openModals.length - 1];
  if (!modal) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    if (modal.id === 'login-modal') closeLoginModal();
    else if (modal.id === 'booking-modal') closeBookingModal();
    else if (modal.id === 'account-link-modal') closeAccountLinkModal();
    else if (modal.id === 'my-bookings-modal') closeMyBookings();
    else if (modal.id === 'admin-modal') closeAdminModal();
    return;
  }

  if (event.key !== 'Tab') return;
  const focusable = [...modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.getClientRects().length > 0);
  if (!focusable.length) {
    event.preventDefault();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

function formatBookingDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(new Date(value));
}

function formatMoney(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN')}`;
}

function formatLocalDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function authHeaders() {
  const token = localStorage.getItem('jwt_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function isUserLoggedIn() {
  return Boolean(localStorage.getItem('jwt_token'));
}

function isAdminUser() {
  return isUserLoggedIn() && currentUser?.role === 'admin';
}

function resumePendingBooking() {
  const pendingCarJSON = sessionStorage.getItem('pending_booking_car');
  if (!pendingCarJSON || !isUserLoggedIn()) return;
  try {
    const pendingCar = JSON.parse(pendingCarJSON);
    if (pendingCar && pendingCar.name && (pendingCar.pricePerDay || pendingCar.price)) {
      currentSelectedCar = pendingCar;
      openBookingModal(pendingCar.name, pendingCar.pricePerDay || pendingCar.price);
    }
  } catch (error) {
    console.error('Could not restore selected car after sign-in:', error);
  } finally {
    sessionStorage.removeItem('pending_booking_car');
  }
}

function logout() {
  localStorage.removeItem('jwt_token');
  currentUser = null;
  closeAdminModal();
  renderAuthButtons();
  showPopupMessage('Logged out.', 'success');
}

async function loadCurrentUser() {
  const token = localStorage.getItem('jwt_token');
  if (!token) {
    currentUser = null;
    return null;
  }
  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/me`, { headers: authHeaders() });
    if (!response.ok) throw new Error('Session expired');
    const data = await response.json();
    currentUser = data.user || null;
    return currentUser;
  } catch (error) {
    localStorage.removeItem('jwt_token');
    currentUser = null;
    return null;
  }
}

function createButtonSpinner() {
  return '<span class="spinner" aria-hidden="true"></span>';
}

// Navigation menu helper 
const mobileNavQuery = window.matchMedia('(max-width: 960px)');
function setMenuOpen(open) {
  const navList = document.getElementById('nav-ul');
  const hamburger = document.getElementById('hamburger');
  if (!navList || !hamburger) return;
  navList.classList.toggle('open', open);
  hamburger.setAttribute('aria-expanded', String(open));
  hamburger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
}

function buildAuthButtons(onAction) {
  const frag = document.createDocumentFragment();
  if (isUserLoggedIn()) {
    if (isAdminUser()) {
      const adminBtn = document.createElement('button');
      adminBtn.textContent = 'Admin';
      adminBtn.className = 'nav-auth-btn';
      adminBtn.type = 'button';
      adminBtn.addEventListener('click', () => {
        onAction?.();
        openAdminModal();
      });
      frag.appendChild(adminBtn);
    }

    const bookingsBtn = document.createElement('button');
    bookingsBtn.textContent = 'Bookings';
    bookingsBtn.className = 'nav-auth-btn';
    bookingsBtn.type = 'button';
    bookingsBtn.addEventListener('click', () => {
      onAction?.();
      openMyBookings();
    });

    const logoutBtn = document.createElement('button');
    logoutBtn.textContent = 'Logout';
    logoutBtn.className = 'nav-auth-btn is-primary';
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', () => {
      onAction?.();
      logout();
    });

    frag.append(bookingsBtn, logoutBtn);
  } else {
    const loginBtn = document.createElement('button');
    loginBtn.textContent = 'Login';
    loginBtn.className = 'nav-auth-btn is-primary';
    loginBtn.type = 'button';
    loginBtn.addEventListener('click', () => {
      onAction?.();
      openLoginModal('login');
    });
    frag.appendChild(loginBtn);
  }
  return frag;
}

function renderAuthButtons() {
  const desktop = document.getElementById('nav-menu-desktop-login');
  const mobile = document.getElementById('nav-menu-mobile-login');
  if (desktop) {
    desktop.innerHTML = '';
    desktop.appendChild(buildAuthButtons());
  }
  if (mobile) {
    mobile.innerHTML = '';
    mobile.appendChild(buildAuthButtons(() => setMenuOpen(false)));
  }
}

function showAuthTab(tab) {
  document.querySelectorAll('.auth-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.authTab === tab);
  });
  document.querySelectorAll('.auth-form').forEach((form) => {
    form.classList.toggle('active', form.id === `${tab}-form`);
  });
}

async function handleEmailLogin(event) {
  event.preventDefault();
  const loginButton = event.target.querySelector('button[type="submit"]');
  const originalButtonText = loginButton.innerHTML;
  loginButton.disabled = true;
  loginButton.innerHTML = `Logging in ${createButtonSpinner()}`;

  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;

  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Login failed.');

    localStorage.setItem('jwt_token', data.token);
    currentUser = data.user || null;
    closeLoginModal();
    renderAuthButtons();
    showPopupMessage(
      currentUser?.role === 'admin' ? 'Welcome back, Admin.' : 'Signed in successfully.',
      'success'
    );
    if (currentSelectedCar) {
      openBookingModal(currentSelectedCar.name, currentSelectedCar.pricePerDay || currentSelectedCar.price);
    }
  } catch (error) {
    showPopupMessage(error.message || 'Login failed. Please try again.', 'error');
  } finally {
    loginButton.disabled = false;
    loginButton.innerHTML = originalButtonText;
  }
}

async function handleAdminLoginSubmit(event) {
  event.preventDefault();
  const btn = event.target.querySelector('button[type="submit"]');
  const originalText = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `Signing in ${createButtonSpinner()}`;

  const email = document.getElementById('admin-login-email').value.trim();
  const password = document.getElementById('admin-login-password').value;

  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Admin login failed.');
    if (data.user?.role !== 'admin' || !data.token) {
      throw new Error('This account does not have administrator access.');
    }

    localStorage.setItem('jwt_token', data.token);
    currentUser = data.user;
    event.target.reset();
    closeLoginModal();
    renderAuthButtons();
    showPopupMessage('Signed in as Admin.', 'success');
    openAdminModal();
  } catch (error) {
    showPopupMessage(error.message || 'Admin login failed.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

async function handleEmailRegister(event) {
  event.preventDefault();
  const registerButton = event.target.querySelector('button[type="submit"]');
  const originalButtonText = registerButton.innerHTML;

  const username = document.getElementById('register-username').value.trim();
  const email = document.getElementById('register-email').value.trim();
  const password = document.getElementById('register-password').value;

  if (password.length < 8) {
    showPopupMessage('Password must be at least 8 characters long.', 'warning');
    return;
  }

  registerButton.disabled = true;
  registerButton.innerHTML = `Creating account ${createButtonSpinner()}`;

  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Registration failed.');

    localStorage.setItem('jwt_token', data.token);
    currentUser = data.user || null;
    closeLoginModal();
    renderAuthButtons();
    showPopupMessage(data.message || 'Account created.', data.verificationEmailSent ? 'success' : 'warning');
    if (currentSelectedCar) {
      openBookingModal(currentSelectedCar.name, currentSelectedCar.pricePerDay || currentSelectedCar.price);
    }
  } catch (error) {
    showPopupMessage(error.message || 'Registration failed. Please try again.', 'error');
  } finally {
    registerButton.disabled = false;
    registerButton.innerHTML = originalButtonText;
  }
}

function openAccountLinkModal(mode = 'forgot') {
  const modal = document.getElementById('account-link-modal');
  const forgotPanel = document.getElementById('forgot-password-panel');
  const resetPanel = document.getElementById('reset-password-panel');
  const title = document.getElementById('account-link-title');
  if (!modal || !forgotPanel || !resetPanel) return;

  const isReset = mode === 'reset';
  forgotPanel.hidden = isReset;
  resetPanel.hidden = !isReset;
  title.textContent = isReset ? 'Choose a new password' : 'Reset your password';
  modal.classList.remove('hidden');
  modal.classList.add('visible');
  focusModal(modal, isReset ? '#reset-password-value' : '#forgot-password-email');
}

function closeAccountLinkModal() {
  const modal = document.getElementById('account-link-modal');
  if (!modal) return;
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  restoreModalFocus();
}

async function handleForgotPassword(event) {
  event.preventDefault();
  const button = event.target.querySelector('button[type="submit"]');
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = 'Sending...';
  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: document.getElementById('forgot-password-email').value.trim() })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not request a password reset.');
    closeAccountLinkModal();
    showPopupMessage(data.message || 'If an account matches that email, a reset link will be sent.', 'success');
    event.target.reset();
  } catch (error) {
    showPopupMessage(error.message || 'Could not request a password reset.', 'error');
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

async function handleResetPassword(event) {
  event.preventDefault();
  const password = document.getElementById('reset-password-value').value;
  const confirmation = document.getElementById('reset-password-confirm').value;
  if (password.length < 8 || password.length > 128) {
    showPopupMessage('Password must be between 8 and 128 characters.', 'warning');
    return;
  }
  if (password !== confirmation) {
    showPopupMessage('Passwords do not match.', 'warning');
    return;
  }

  const button = event.target.querySelector('button[type="submit"]');
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = 'Updating...';
  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: pendingPasswordResetToken, password })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not update your password.');
    pendingPasswordResetToken = '';
    localStorage.removeItem('jwt_token');
    currentUser = null;
    closeAccountLinkModal();
    closeLoginModal();
    renderAuthButtons();
    event.target.reset();
    showPopupMessage(data.message || 'Password updated. Please sign in again.', 'success');
    openLoginModal();
    showAuthTab('login');
  } catch (error) {
    showPopupMessage(error.message || 'Could not update your password.', 'error');
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

function handleBookNowClick(car) {
  currentSelectedCar = car;
  if (!isUserLoggedIn()) {
    showPopupMessage('Please login to book a car.', 'warning');
    openLoginModal();
  } else {
    openBookingModal(car.name, car.pricePerDay);
  }
}

async function openMyBookings() {
  if (!isUserLoggedIn()) {
    openLoginModal();
    showPopupMessage('Please login to view your bookings.', 'warning');
    return;
  }

  const modal = document.getElementById('my-bookings-modal');
  const content = document.getElementById('my-bookings-content');
  if (!modal || !content) return;

  modal.classList.remove('hidden');
  modal.classList.add('visible');
  focusModal(modal, '#my-bookings-close');
  content.textContent = 'Loading your bookings...';

  const verificationReminder = document.getElementById('email-verification-reminder');
  if (verificationReminder) verificationReminder.hidden = !currentUser || currentUser.isEmailVerified !== false;

  try {
    const response = await fetch(`${API_BASE_URL}/api/bookings/mine`, { headers: authHeaders() });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      logout();
      closeMyBookings();
      openLoginModal();
      throw new Error('Your session expired. Please sign in again.');
    }
    if (!response.ok) throw new Error(data.error || 'Could not load your bookings.');
    if (!Array.isArray(data) || !data.length) {
      content.innerHTML = '<p class="my-bookings-empty">No bookings yet. Pick a car from the fleet to get started.</p>';
      return;
    }

    content.innerHTML = data.map((booking) => {
      const status = ['confirmed', 'cancelled', 'completed'].includes(booking.status) ? booking.status : 'confirmed';
      return `<article class="my-booking-card">
        <div class="my-booking-card__top">
          <div>
            <span class="my-booking-reference">Booking #${escapeHTML(String(booking._id).slice(-7).toUpperCase())}</span>
            <h3>${escapeHTML(booking.car_model)}</h3>
          </div>
          <span class="my-booking-status my-booking-status--${status}">${status}</span>
        </div>
        <div class="my-booking-card__details">
          <div><span>Pickup</span><strong>${escapeHTML(formatBookingDate(booking.pickup_date))}</strong><small>${escapeHTML(booking.pickup_location)}</small></div>
          <div><span>Drop-off</span><strong>${escapeHTML(formatBookingDate(booking.dropoff_date))}</strong><small>${escapeHTML(booking.dropoff_location)}</small></div>
        </div>
        <div class="my-booking-card__bottom">
          <span>${escapeHTML((booking.services || []).join(', ') || 'No additional services')}</span>
          <strong>${formatMoney(booking.total_amount)}</strong>
        </div>
      </article>`;
    }).join('');
  } catch (error) {
    content.textContent = error.message || 'Could not load your bookings right now.';
  }
}

function closeMyBookings() {
  const modal = document.getElementById('my-bookings-modal');
  if (!modal) return;
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  restoreModalFocus();
}

// Admin panel inside the main site
async function adminApi(path, options = {}) {
  const headers = { ...authHeaders(), ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    logout();
    openLoginModal();
    throw new Error(data.error || 'Session expired. Please sign in again.');
  }
  if (!response.ok) throw new Error(data.error || data.message || 'Request failed.');
  return data;
}

function openAdminModal() {
  if (!isAdminUser()) {
    showPopupMessage('Administrator access only.', 'error');
    return;
  }
  const modal = document.getElementById('admin-modal');
  if (!modal) return;
  const userLabel = document.getElementById('admin-modal-user');
  if (userLabel) userLabel.textContent = `${currentUser.username || 'Admin'} · ${currentUser.email || ''}`;
  modal.classList.remove('hidden');
  modal.classList.add('visible');
  focusModal(modal, '#admin-modal-close');
  switchAdminTab(adminActiveTab);
}

function closeAdminModal() {
  const modal = document.getElementById('admin-modal');
  if (!modal) return;
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  restoreModalFocus();
}

function switchAdminTab(tab) {
  adminActiveTab = tab;
  document.querySelectorAll('.admin-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.adminTab === tab);
  });
  document.querySelectorAll('.admin-view').forEach((panel) => {
    panel.hidden = panel.id !== `admin-view-${tab}`;
  });
  loadAdminTab(tab).catch((err) => showPopupMessage(err.message, 'error'));
}

async function loadAdminTab(tab) {
  if (tab === 'overview') return loadAdminOverview();
  if (tab === 'bookings') return loadAdminBookings();
  if (tab === 'cars') return loadAdminCars();
  if (tab === 'messages') return loadAdminMessages();
}

function mailPillHtml(record) {
  const s = ['sent', 'failed', 'pending'].includes(record?.status) ? record.status : 'pending';
  return `<span class="admin-mail-pill admin-mail-pill--${s}">${s}</span>`;
}

async function loadAdminOverview() {
  const recentEl = document.getElementById('admin-recent-bookings');
  const stats = await adminApi('/api/bookings/stats');
  document.getElementById('admin-stat-total').textContent = stats.total ?? 0;
  document.getElementById('admin-stat-confirmed').textContent = stats.confirmed ?? 0;
  document.getElementById('admin-stat-completed').textContent = stats.completed ?? 0;
  document.getElementById('admin-stat-cancelled').textContent = stats.cancelled ?? 0;

  const recent = stats.recent || [];
  if (!recent.length) {
    recentEl.innerHTML = '<p class="my-bookings-empty">No bookings yet.</p>';
    return;
  }
  recentEl.innerHTML = recent.map((b) => {
    const status = ['confirmed', 'cancelled', 'completed'].includes(b.status) ? b.status : 'confirmed';
    return `<article class="admin-row-card">
      <div class="admin-row-card__top">
        <div>
          <strong>#${escapeHTML(String(b._id).slice(-7).toUpperCase())} · ${escapeHTML(b.car_model)}</strong>
          <div class="admin-row-card__meta">${escapeHTML(b.name)} · ${escapeHTML(b.email)}</div>
        </div>
        <span class="my-booking-status my-booking-status--${status}">${status}</span>
      </div>
      <div class="admin-row-card__meta">${escapeHTML(formatBookingDate(b.pickup_date))} → ${escapeHTML(formatBookingDate(b.dropoff_date))} · <strong>${formatMoney(b.total_amount)}</strong></div>
    </article>`;
  }).join('');
}

async function loadAdminBookings() {
  const listEl = document.getElementById('admin-bookings-list');
  listEl.innerHTML = '<p class="my-bookings-empty">Loading bookings...</p>';
  adminBookingsCache = await adminApi('/api/bookings');
  renderAdminBookings();
}

function renderAdminBookings() {
  const listEl = document.getElementById('admin-bookings-list');
  const query = (document.getElementById('admin-booking-search')?.value || '').trim().toLowerCase();
  const filter = document.getElementById('admin-booking-filter')?.value || 'all';

  const items = adminBookingsCache.filter((b) => {
    const st = b.status || 'confirmed';
    const matchesStatus = filter === 'all' || st === filter;
    const text = [b.name, b.email, b.phone, b.car_model, b._id].join(' ').toLowerCase();
    return matchesStatus && text.includes(query);
  });

  if (!items.length) {
    listEl.innerHTML = '<p class="my-bookings-empty">No matching bookings.</p>';
    return;
  }

  listEl.innerHTML = items.map((b) => {
    const st = ['confirmed', 'cancelled', 'completed'].includes(b.status) ? b.status : 'confirmed';
    const ownerMail = b.emailNotifications?.owner || {};
    const custMail = b.emailNotifications?.customer || {};
    const statusMail = b.statusNotification || {};
    const retries = [
      ownerMail.status === 'failed' ? `<button type="button" class="btn btn-ghost btn-small" data-admin-retry-mail="${escapeHTML(b._id)}" data-recipient="owner">Retry owner</button>` : '',
      custMail.status === 'failed' ? `<button type="button" class="btn btn-ghost btn-small" data-admin-retry-mail="${escapeHTML(b._id)}" data-recipient="customer">Retry customer</button>` : '',
      statusMail.status === 'failed' ? `<button type="button" class="btn btn-ghost btn-small" data-admin-retry-status-mail="${escapeHTML(b._id)}">Retry status email</button>` : '',
    ].filter(Boolean).join('');

    return `<article class="admin-row-card">
      <div class="admin-row-card__top">
        <div>
          <strong>#${escapeHTML(String(b._id).slice(-7).toUpperCase())} · ${escapeHTML(b.car_model)}</strong>
          <div class="admin-row-card__meta">${escapeHTML(b.name)} · ${escapeHTML(b.email)} · ${escapeHTML(b.phone)}</div>
        </div>
        <span class="my-booking-status my-booking-status--${st}">${st}</span>
      </div>
      <div class="admin-row-card__meta">
        ${escapeHTML(formatBookingDate(b.pickup_date))} (${escapeHTML(b.pickup_location)}) → ${escapeHTML(formatBookingDate(b.dropoff_date))} (${escapeHTML(b.dropoff_location)}) · <strong>${formatMoney(b.total_amount)}</strong>
        ${b.services?.length ? `<br>Add-ons: ${escapeHTML(b.services.join(', '))}` : ''}
      </div>
      <div class="admin-row-card__meta">Owner email ${mailPillHtml(ownerMail)} · Customer email ${mailPillHtml(custMail)}${statusMail.status && statusMail.status !== 'none' ? ` · Status ${mailPillHtml(statusMail)}` : ''}</div>
      <div class="admin-row-card__actions">
        <select class="form-control" data-admin-status-select="${escapeHTML(b._id)}" aria-label="Booking status">
          <option value="confirmed" ${st === 'confirmed' ? 'selected' : ''}>Confirmed</option>
          <option value="cancelled" ${st === 'cancelled' ? 'selected' : ''}>Cancelled</option>
          <option value="completed" ${st === 'completed' ? 'selected' : ''}>Completed</option>
        </select>
        <button type="button" class="btn btn-small" data-admin-save-status="${escapeHTML(b._id)}">Save</button>
        ${retries}
      </div>
    </article>`;
  }).join('');
}

async function loadAdminCars() {
  const listEl = document.getElementById('admin-cars-list');
  listEl.innerHTML = '<p class="my-bookings-empty">Loading cars...</p>';
  adminCarsCache = await adminApi('/api/cars');
  fleetCarsCache = adminCarsCache;
  renderAdminCars();
}

function renderAdminCars() {
  const listEl = document.getElementById('admin-cars-list');
  if (!adminCarsCache.length) {
    listEl.innerHTML = '<p class="my-bookings-empty">No cars in fleet yet.</p>';
    return;
  }
  listEl.innerHTML = adminCarsCache.map((car) => `
    <article class="admin-car-item">
      <img src="${escapeHTML(car.imageUrl || FALLBACK_CAR_IMG)}" alt="${escapeHTML(car.name)}" loading="lazy" />
      <div>
        <h4>${escapeHTML(car.name)}</h4>
        <p>${escapeHTML(car.brand)} · ${formatMoney(car.pricePerDay)}/day · ${escapeHTML(car.category)}</p>
        <p>${escapeHTML(car.specs?.fuel || 'petrol')} · ${escapeHTML(car.specs?.transmission || 'Manual')} · ${escapeHTML(car.specs?.seats || 5)} seats</p>
      </div>
      <div class="admin-car-item__actions">
        <button type="button" class="btn btn-ghost btn-small" data-admin-edit-car="${escapeHTML(car._id)}">Edit</button>
        <button type="button" class="btn btn-danger btn-small" data-admin-delete-car="${escapeHTML(car._id)}">Delete</button>
      </div>
    </article>`).join('');
}

function setAdminCarPreview(src) {
  const preview = document.getElementById('admin-car-preview');
  if (!preview) return;
  if (src) {
    preview.src = src;
    preview.hidden = false;
  } else {
    preview.removeAttribute('src');
    preview.hidden = true;
  }
}

function resetAdminCarForm() {
  const form = document.getElementById('admin-car-form');
  form?.reset();
  document.getElementById('admin-car-id').value = '';
  document.getElementById('admin-car-form-title').textContent = 'Add a car';
  document.getElementById('admin-car-save').textContent = 'Save car';
  document.getElementById('admin-car-cancel').hidden = true;
  document.getElementById('admin-car-seats').value = '5';
  document.getElementById('admin-car-fuel').value = 'petrol';
  document.getElementById('admin-car-transmission').value = 'Manual';
  document.getElementById('admin-car-status').textContent = '';
  if (form) {
    delete form.dataset.origUrl;
    delete form.dataset.origPublicId;
  }
  setAdminCarPreview('');
}

function editAdminCar(id) {
  const car = adminCarsCache.find((c) => String(c._id) === String(id));
  if (!car) return;
  const form = document.getElementById('admin-car-form');
  document.getElementById('admin-car-id').value = car._id;
  document.getElementById('admin-car-name').value = car.name || '';
  document.getElementById('admin-car-brand').value = car.brand || '';
  document.getElementById('admin-car-plate').value = car.plate || '';
  document.getElementById('admin-car-price').value = car.pricePerDay || '';
  document.getElementById('admin-car-category').value = car.category || '';
  document.getElementById('admin-car-features').value = (car.features || []).join(', ');
  document.getElementById('admin-car-fuel').value = car.specs?.fuel || 'petrol';
  document.getElementById('admin-car-transmission').value = car.specs?.transmission || 'Manual';
  document.getElementById('admin-car-seats').value = car.specs?.seats || 5;
  document.getElementById('admin-car-url').value = car.imageUrl || '';
  document.getElementById('admin-car-file').value = '';
  form.dataset.origUrl = car.imageUrl || '';
  form.dataset.origPublicId = car.imagePublicId || '';
  document.getElementById('admin-car-form-title').textContent = `Edit ${car.name}`;
  document.getElementById('admin-car-save').textContent = 'Save changes';
  document.getElementById('admin-car-cancel').hidden = false;
  setAdminCarPreview(car.imageUrl || '');
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function uploadAdminCarImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image file.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Image must be under 8 MB.');
  const sig = await adminApi('/api/cars/upload-signature', { method: 'POST', body: JSON.stringify({}) });
  const fd = new FormData();
  fd.append('file', file);
  fd.append('api_key', sig.apiKey);
  fd.append('timestamp', sig.timestamp);
  fd.append('folder', sig.folder);
  fd.append('signature', sig.signature);
  const res = await fetch(`https://api.cloudinary.com/v1_1/${sig.cloudName}/image/upload`, { method: 'POST', body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || 'Image upload failed.');
  return { imageUrl: data.secure_url, imagePublicId: data.public_id };
}

async function handleAdminCarSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const saveBtn = document.getElementById('admin-car-save');
  const statusEl = document.getElementById('admin-car-status');
  const origText = saveBtn.textContent;
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';
  statusEl.textContent = '';

  try {
    const id = document.getElementById('admin-car-id').value;
    const file = document.getElementById('admin-car-file').files?.[0];
    const urlInput = document.getElementById('admin-car-url').value.trim();
    let image = {};

    if (file) {
      statusEl.textContent = 'Uploading image...';
      image = await uploadAdminCarImage(file);
    } else if (urlInput) {
      image.imageUrl = urlInput;
      image.imagePublicId = id && urlInput === (form.dataset.origUrl || '') ? (form.dataset.origPublicId || '') : '';
    } else if (id) {
      image.imageUrl = form.dataset.origUrl || '';
      image.imagePublicId = form.dataset.origPublicId || '';
    } else {
      throw new Error('Upload an image or paste an image URL.');
    }

    const payload = {
      name: document.getElementById('admin-car-name').value.trim(),
      brand: document.getElementById('admin-car-brand').value.trim(),
      plate: document.getElementById('admin-car-plate').value.trim().toUpperCase(),
      pricePerDay: Number(document.getElementById('admin-car-price').value),
      category: document.getElementById('admin-car-category').value,
      features: document.getElementById('admin-car-features').value.split(',').map((s) => s.trim()).filter(Boolean),
      specs: {
        fuel: document.getElementById('admin-car-fuel').value,
        transmission: document.getElementById('admin-car-transmission').value,
        seats: Number(document.getElementById('admin-car-seats').value),
      },
      ...image,
    };

    await adminApi(id ? `/api/cars/${encodeURIComponent(id)}` : '/api/cars', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });

    showPopupMessage(id ? 'Car updated.' : 'Car added to fleet.', 'success');
    resetAdminCarForm();
    await loadAdminCars();
    fetchAndRenderCars(currentFilter);
  } catch (error) {
    statusEl.textContent = error.message;
    statusEl.style.color = 'var(--error)';
    showPopupMessage(error.message, 'error');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = origText;
  }
}

async function loadAdminMessages() {
  const listEl = document.getElementById('admin-messages-list');
  listEl.innerHTML = '<p class="my-bookings-empty">Loading messages...</p>';
  const messages = await adminApi('/api/contact');
  if (!messages.length) {
    listEl.innerHTML = '<p class="my-bookings-empty">No contact messages yet.</p>';
    return;
  }
  listEl.innerHTML = messages.map((m) => `
    <article class="admin-row-card">
      <div class="admin-row-card__top">
        <strong>${escapeHTML(m.name)}</strong>
        ${mailPillHtml(m.emailNotification)}
      </div>
      <div class="admin-row-card__meta">${escapeHTML(m.email)} · ${escapeHTML(m.phone)} · ${escapeHTML(formatBookingDate(m.createdAt))}</div>
      <div style="white-space:pre-wrap;font-size:0.9rem;">${escapeHTML(m.message)}</div>
      ${m.emailNotification?.status === 'failed' ? `<div><button type="button" class="btn btn-ghost btn-small" data-admin-retry-contact="${escapeHTML(m._id)}">Retry owner email</button></div>` : ''}
    </article>`).join('');
}

function setupAdminEvents() {
  document.getElementById('admin-modal-close')?.addEventListener('click', closeAdminModal);
  document.getElementById('admin-modal-overlay')?.addEventListener('click', closeAdminModal);
  document.getElementById('admin-refresh-btn')?.addEventListener('click', () => {
    loadAdminTab(adminActiveTab)
      .then(() => showPopupMessage('Admin data refreshed.', 'success'))
      .catch((err) => showPopupMessage(err.message, 'error'));
  });

  document.querySelectorAll('.admin-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
  });

  document.getElementById('admin-booking-search')?.addEventListener('input', renderAdminBookings);
  document.getElementById('admin-booking-filter')?.addEventListener('change', renderAdminBookings);
  document.getElementById('admin-car-form')?.addEventListener('submit', handleAdminCarSubmit);
  document.getElementById('admin-car-cancel')?.addEventListener('click', resetAdminCarForm);

  document.getElementById('admin-car-url')?.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    setAdminCarPreview(/^https?:\/\/.+/i.test(val) ? val : '');
  });

  document.getElementById('admin-car-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file && file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => setAdminCarPreview(String(reader.result || ''));
      reader.readAsDataURL(file);
    }
  });

  document.getElementById('admin-bookings-list')?.addEventListener('click', async (event) => {
    const saveBtn = event.target.closest('[data-admin-save-status]');
    const retryBtn = event.target.closest('[data-admin-retry-mail]');
    const statusRetryBtn = event.target.closest('[data-admin-retry-status-mail]');
    try {
      if (saveBtn) {
        const id = saveBtn.dataset.adminSaveStatus;
        const select = document.querySelector(`[data-admin-status-select="${CSS.escape(id)}"]`);
        if (!select) return;
        await adminApi(`/api/bookings/${encodeURIComponent(id)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: select.value }),
        });
        showPopupMessage('Booking status updated.', 'success');
        await loadAdminBookings();
      }
      if (retryBtn) {
        await adminApi(`/api/bookings/${encodeURIComponent(retryBtn.dataset.adminRetryMail)}/retry-email`, {
          method: 'POST',
          body: JSON.stringify({ recipient: retryBtn.dataset.recipient }),
        });
        showPopupMessage('Email sent.', 'success');
        await loadAdminBookings();
      }
      if (statusRetryBtn) {
        await adminApi(`/api/bookings/${encodeURIComponent(statusRetryBtn.dataset.adminRetryStatusMail)}/retry-status-email`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        showPopupMessage('Status email sent.', 'success');
        await loadAdminBookings();
      }
    } catch (err) {
      showPopupMessage(err.message, 'error');
    }
  });

  document.getElementById('admin-cars-list')?.addEventListener('click', async (event) => {
    const editBtn = event.target.closest('[data-admin-edit-car]');
    const delBtn = event.target.closest('[data-admin-delete-car]');
    if (editBtn) editAdminCar(editBtn.dataset.adminEditCar);
    if (delBtn) {
      const car = adminCarsCache.find((c) => String(c._id) === String(delBtn.dataset.adminDeleteCar));
      if (!car || !window.confirm(`Delete ${car.name}?`)) return;
      try {
        await adminApi(`/api/cars/${encodeURIComponent(car._id)}`, { method: 'DELETE' });
        showPopupMessage('Car deleted.', 'success');
        await loadAdminCars();
        fetchAndRenderCars(currentFilter);
      } catch (err) {
        showPopupMessage(err.message, 'error');
      }
    }
  });

  document.getElementById('admin-messages-list')?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-admin-retry-contact]');
    if (!btn) return;
    try {
      await adminApi(`/api/contact/${encodeURIComponent(btn.dataset.adminRetryContact)}/retry-email`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      showPopupMessage('Contact email sent.', 'success');
      await loadAdminMessages();
    } catch (err) {
      showPopupMessage(err.message, 'error');
    }
  });

  document.getElementById('admin-test-email-btn')?.addEventListener('click', async () => {
    const to = window.prompt('Send test email to:');
    if (!to) return;
    try {
      const res = await adminApi('/api/email/test', {
        method: 'POST',
        body: JSON.stringify({ to: to.trim() }),
      });
      showPopupMessage(res.message || 'Test email sent.', 'success');
    } catch (err) {
      showPopupMessage(err.message, 'error');
    }
  });
}

// Init and public fleet
document.addEventListener('DOMContentLoaded', () => {
  initializeTheme();
  fetchAndRenderCars();
  setupEventListeners();
  setupNavbarScrollAndSpy();
  setDefaultDates();
  setupSearch('hero-search-input', 'hero-search-results', 'hero-search-button');
  renderAuthButtons();
  setupLoginModalEvents();
  setupAdminEvents();
  loadCurrentUser().then(() => {
    renderAuthButtons();
    resumePendingBooking();
  });
  if (window.DRIVENOVA_AUTH_ERROR) {
    showPopupMessage(`Sign-in failed: ${window.DRIVENOVA_AUTH_ERROR}`, 'error');
  }
});

async function getFleetCars() {
  if (fleetCarsCache) return fleetCarsCache;
  if (!fleetCarsRequest) {
    fleetCarsRequest = fetch(`${API_BASE_URL}/api/cars`)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((cars) => {
        fleetCarsCache = Array.isArray(cars) ? cars : [];
        return fleetCarsCache;
      })
      .catch((error) => {
        fleetCarsRequest = null;
        throw error;
      });
  }
  return fleetCarsRequest;
}

const FALLBACK_CAR_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='400' viewBox='0 0 640 400'%3E%3Crect width='640' height='400' fill='%231d1d1d'/%3E%3Ctext x='50%25' y='50%25' fill='%23a3a3a3' font-family='sans-serif' font-size='20' text-anchor='middle' dy='.35em'%3EDriveNova%3C/text%3E%3C/svg%3E";

async function fetchAndRenderCars(filter = 'all') {
  const carsContainer = document.getElementById('cars-container');
  const fleetMeta = document.getElementById('fleet-meta');
  if (!carsContainer) return;

  carsContainer.innerHTML = '<div class="loading-container"><div class="loading-spinner"></div><p class="loading-text">Loading fleet...</p></div>';
  if (fleetMeta) fleetMeta.textContent = '';

  try {
    const allCars = await getFleetCars();
    const cars = filter === 'all' ? allCars : allCars.filter((car) => car.category === filter);
    carsContainer.innerHTML = '';

    if (!cars.length) {
      const emptyWrap = document.createElement('div');
      emptyWrap.className = 'loading-container';
      const emptyText = document.createElement('p');
      emptyText.className = 'loading-text';
      emptyText.textContent = 'No cars available in this category right now.';
      emptyWrap.appendChild(emptyText);

      if (filter !== 'all') {
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'btn btn-ghost btn-small';
        resetBtn.textContent = 'Show all cars';
        resetBtn.addEventListener('click', () => {
          document.querySelectorAll('.filter-btn').forEach((b) => {
            const active = b.dataset.filter === 'all';
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          currentFilter = 'all';
          fetchAndRenderCars('all');
        });
        emptyWrap.appendChild(resetBtn);
      }
      carsContainer.appendChild(emptyWrap);
      if (fleetMeta) fleetMeta.textContent = '0 vehicles shown';
      return;
    }

    if (fleetMeta) {
      fleetMeta.textContent = `Showing ${cars.length} ${cars.length === 1 ? 'vehicle' : 'vehicles'}`;
    }

    cars.forEach((car, index) => {
      const card = createCarCard(car);
      carsContainer.appendChild(card);
      setTimeout(() => card.classList.add('visible'), Math.min(index * 40, 280));
    });
  } catch (error) {
    console.error('Failed to fetch cars:', error);
    carsContainer.innerHTML = '<div class="loading-container"><p class="loading-text error">Could not load cars. The server may be waking up—try refreshing in a moment.</p></div>';
  }
}

function createCarCard(car) {
  const card = document.createElement('article');
  card.className = 'car-card card';
  card.dataset.carName = car.name || '';

  const imageWrap = document.createElement('div');
  imageWrap.className = 'car-card__image';
  const image = document.createElement('img');
  image.src = car.imageUrl || FALLBACK_CAR_IMG;
  image.alt = car.name || 'DriveNova car';
  image.loading = 'lazy';
  image.addEventListener('error', () => {
    if (image.src !== FALLBACK_CAR_IMG) image.src = FALLBACK_CAR_IMG;
  });
  imageWrap.appendChild(image);

  const content = document.createElement('div');
  content.className = 'car-card__content';

  const header = document.createElement('div');
  header.className = 'car-card__header';
  const title = document.createElement('h3');
  title.className = 'car-card__name';
  title.textContent = car.name || 'Unnamed car';
  const brand = document.createElement('span');
  brand.className = 'car-card__brand-tag';
  brand.textContent = car.brand || car.category || '';
  header.append(title, brand);

  const price = document.createElement('div');
  price.className = 'car-card__price';
  price.innerHTML = `${formatMoney(car.pricePerDay)} <span>/ day</span>`;

  const specs = car.specs || {};
  const specsRow = document.createElement('div');
  specsRow.className = 'car-card__specs';
  [specs.fuel || 'Petrol', specs.transmission || 'Manual', `${specs.seats || 5} seats`].forEach((value) => {
    const item = document.createElement('span');
    item.className = 'spec-item';
    item.textContent = value;
    specsRow.appendChild(item);
  });

  content.append(header, price, specsRow);
  if (Array.isArray(car.features) && car.features.length) {
    const featureSection = document.createElement('div');
    const label = document.createElement('h4');
    label.className = 'car-card__features-label';
    label.textContent = 'Features';
    const tags = document.createElement('div');
    tags.className = 'car-card__features-tags';
    car.features.slice(0, 6).forEach((feature) => {
      const tag = document.createElement('span');
      tag.className = 'feature-tag';
      tag.textContent = feature;
      tags.appendChild(tag);
    });
    featureSection.append(label, tags);
    content.appendChild(featureSection);
  }

  const bookButton = document.createElement('button');
  bookButton.type = 'button';
  bookButton.className = 'btn car-card__book';
  bookButton.textContent = 'Book Now';
  bookButton.addEventListener('click', () => handleBookNowClick(car));
  content.appendChild(bookButton);
  card.append(imageWrap, content);
  return card;
}

function setupEventListeners() {
  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.filter-btn').forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      this.classList.add('active');
      this.setAttribute('aria-pressed', 'true');
      currentFilter = this.dataset.filter || 'all';
      fetchAndRenderCars(currentFilter);
    });
  });

  document.getElementById('modal-close')?.addEventListener('click', closeBookingModal);
  document.getElementById('modal-overlay')?.addEventListener('click', closeBookingModal);

  const pickupInput = document.getElementById('book-pickup-date');
  const dropoffInput = document.getElementById('book-dropoff-date');
  pickupInput?.addEventListener('change', () => {
    if (pickupInput.value && dropoffInput) {
      const nextDay = new Date(`${pickupInput.value}T00:00:00`);
      nextDay.setDate(nextDay.getDate() + 1);
      const minDropoff = formatLocalDate(nextDay);
      dropoffInput.min = minDropoff;
      if (!dropoffInput.value || dropoffInput.value <= pickupInput.value) {
        dropoffInput.value = minDropoff;
      }
    }
    updateBookingTotal();
  });

  ['book-dropoff-date', 'driver-service', 'gps-service', 'insurance-service']
    .forEach((id) => document.getElementById(id)?.addEventListener('change', updateBookingTotal));

  document.getElementById('booking-form')?.addEventListener('submit', handleBookingSubmit);
  document.getElementById('contact-form')?.addEventListener('submit', handleContactSubmit);

  document.getElementById('my-bookings-close')?.addEventListener('click', closeMyBookings);
  document.querySelector('#my-bookings-modal .modal__overlay')?.addEventListener('click', closeMyBookings);
  document.getElementById('resend-email-verification')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = 'Sending...';
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/resend-verification`, {
        method: 'POST', headers: authHeaders()
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not send verification email.');
      showPopupMessage(data.message || 'Verification email sent.', 'success');
    } catch (error) {
      showPopupMessage(error.message || 'Could not send verification email.', 'error');
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  document.getElementById('theme-toggle')?.addEventListener('click', toggleTheme);

  const hamburger = document.getElementById('hamburger');
  const navList = document.getElementById('nav-ul');
  hamburger?.addEventListener('click', () => {
    setMenuOpen(!navList?.classList.contains('open'));
  });

  document.addEventListener('click', (e) => {
    if (!navList?.classList.contains('open')) return;
    if (e.target.closest('#nav-ul') || e.target.closest('#hamburger')) return;
    setMenuOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && navList?.classList.contains('open')) {
      setMenuOpen(false);
      hamburger?.focus();
    }
  });

  mobileNavQuery.addEventListener?.('change', (e) => {
    if (!e.matches) setMenuOpen(false);
  });

  // close menu on link click, let CSS handle smooth scroll
  document.querySelectorAll('#nav-ul a').forEach((link) => {
    link.addEventListener('click', () => setMenuOpen(false));
  });
}

function setupNavbarScrollAndSpy() {
  const navbar = document.querySelector('.navbar');
  const progress = document.querySelector('.scroll-progress');
  const navAnchors = [...document.querySelectorAll('#nav-ul a')];
  const indicator = document.querySelector('.nav-indicator');
  const spySections = navAnchors
    .map((a) => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);

  const moveIndicator = (link) => {
    if (!indicator) return;
    if (!link || mobileNavQuery.matches) {
      indicator.style.opacity = '0';
      return;
    }
    indicator.style.width = `${link.offsetWidth}px`;
    indicator.style.transform = `translateX(${link.offsetLeft}px)`;
    indicator.style.opacity = '1';
  };

  let activeId = null;
  const setActive = (id) => {
    if (id === activeId) return;
    activeId = id;
    let activeLink = null;
    navAnchors.forEach((a) => {
      const isActive = id !== null && a.getAttribute('href') === `#${id}`;
      a.classList.toggle('active', isActive);
      if (isActive) {
        a.setAttribute('aria-current', 'true');
        activeLink = a;
      } else {
        a.removeAttribute('aria-current');
      }
    });
    moveIndicator(activeLink);
  };

  const update = () => {
    const y = window.scrollY;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    navbar?.classList.toggle('scrolled', y > 20);
    if (progress) progress.style.transform = `scaleX(${max > 0 ? Math.min(y / max, 1) : 0})`;

    const readingLine = window.innerHeight * 0.4;
    let current = spySections[0] || null;
    spySections.forEach((section) => {
      if (section.getBoundingClientRect().top <= readingLine) current = section;
    });
    const atBottom = window.innerHeight + y >= document.documentElement.scrollHeight - 4;
    if (atBottom && spySections.length) current = spySections[spySections.length - 1];
    setActive(current ? current.id : null);
  };

  let ticking = false;
  const requestUpdate = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      update();
      ticking = false;
    });
  };

  window.addEventListener('scroll', requestUpdate, { passive: true });
  window.addEventListener('resize', () => {
    activeId = undefined;
    requestUpdate();
  });
  document.fonts?.ready.then(() => {
    activeId = undefined;
    requestUpdate();
  });
  update();
}

function setupLoginModalEvents() {
  document.getElementById('login-modal-close')?.addEventListener('click', closeLoginModal);
  document.querySelector('#login-modal .modal__overlay')?.addEventListener('click', closeLoginModal);

  document.querySelectorAll('.auth-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => showAuthTab(tabBtn.dataset.authTab));
  });

  document.getElementById('open-forgot-password')?.addEventListener('click', () => {
    const loginEmail = document.getElementById('login-email')?.value || '';
    document.getElementById('forgot-password-email').value = loginEmail;
    closeLoginModal();
    openAccountLinkModal('forgot');
  });

  document.getElementById('account-link-close')?.addEventListener('click', closeAccountLinkModal);
  document.getElementById('account-link-overlay')?.addEventListener('click', closeAccountLinkModal);
  document.getElementById('forgot-password-form')?.addEventListener('submit', handleForgotPassword);
  document.getElementById('reset-password-form')?.addEventListener('submit', handleResetPassword);

  document.getElementById('email-login-form')?.addEventListener('submit', handleEmailLogin);
  document.getElementById('email-register-form')?.addEventListener('submit', handleEmailRegister);
  document.getElementById('admin-login-form')?.addEventListener('submit', handleAdminLoginSubmit);

  ['google-login-login', 'google-login-register'].forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      btn.disabled = true;
      btn.innerHTML = `Connecting to Google ${createButtonSpinner()}`;
      if (currentSelectedCar) {
        sessionStorage.setItem('pending_booking_car', JSON.stringify(currentSelectedCar));
      }
      window.location.href = `${API_BASE_URL}/api/auth/google`;
    });
  });

  ['github-login-login', 'github-login-register'].forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      btn.disabled = true;
      btn.innerHTML = `Connecting to GitHub ${createButtonSpinner()}`;
      if (currentSelectedCar) {
        sessionStorage.setItem('pending_booking_car', JSON.stringify(currentSelectedCar));
      }
      window.location.href = `${API_BASE_URL}/api/auth/github`;
    });
  });
}

function openLoginModal(tab = 'login') {
  const loginModal = document.getElementById('login-modal');
  if (!loginModal) return;
  showAuthTab(tab);
  loginModal.classList.remove('hidden');
  loginModal.classList.add('visible');
  const focusTarget = tab === 'admin' ? '#admin-login-email' : tab === 'register' ? '#register-username' : '#login-email';
  focusModal(loginModal, focusTarget);
}

function closeLoginModal() {
  const loginModal = document.getElementById('login-modal');
  if (!loginModal) return;
  loginModal.classList.remove('visible');
  loginModal.classList.add('hidden');
  restoreModalFocus();
}

async function handleBookingSubmit(event) {
  event.preventDefault();
  if (!isUserLoggedIn()) {
    showPopupMessage('Please login to book a car.', 'warning');
    return;
  }

  const form = event.target;
  const formData = new FormData(form);
  const submitButton = form.querySelector('button[type="submit"]');
  const originalButtonText = submitButton.innerHTML;
  const formStatus = document.getElementById('form-status');

  const bookingData = {
    name: formData.get('name'),
    email: formData.get('email'),
    phone: formData.get('phone'),
    car_id: currentSelectedCar?._id || null,
    car_model: formData.get('car_model'),
    pickup_date: formData.get('pickup_date'),
    dropoff_date: formData.get('dropoff_date'),
    pickup_location: formData.get('pickup_location'),
    dropoff_location: formData.get('dropoff_location'),
    services: formData.getAll('services[]'),
    total_amount: Number(formData.get('total_amount'))
  };

  submitButton.disabled = true;
  submitButton.innerHTML = `Confirming ${createButtonSpinner()}`;
  if (formStatus) {
    formStatus.textContent = 'Saving your booking...';
    formStatus.style.color = 'var(--muted)';
  }

  try {
    const res = await fetch(`${API_BASE_URL}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(bookingData),
    });

    if (res.ok) {
      const result = await res.json();
      form.reset();
      closeBookingModal();
      const emailsSent = result.emails?.owner?.status === 'sent' && result.emails?.customer?.status === 'sent';
      showPopupMessage(
        emailsSent
          ? 'Booking confirmed! Confirmation emails sent.'
          : 'Booking confirmed, though an email could not be sent.',
        emailsSent ? 'success' : 'warning'
      );
      currentSelectedCar = null;
      return;
    }

    if (res.status === 401) {
      logout();
      closeBookingModal();
      openLoginModal();
      showPopupMessage('Session expired. Please login again.', 'warning');
      return;
    }

    const errorData = await res.json().catch(() => ({}));
    const errText = errorData.error || errorData.message || 'Booking failed. Please try again.';
    if (formStatus) {
      formStatus.textContent = errText;
      formStatus.style.color = 'var(--error)';
    }
    showPopupMessage(errText, 'error');
  } catch (err) {
    console.error('Booking error:', err);
    const errorMessage = 'Network error. Please try again.';
    if (formStatus) {
      formStatus.textContent = errorMessage;
      formStatus.style.color = 'var(--error)';
    }
    showPopupMessage(errorMessage, 'error');
  } finally {
    submitButton.disabled = false;
    submitButton.innerHTML = originalButtonText;
  }
}

async function handleContactSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const button = document.getElementById('contact-submit-btn') || form.querySelector('button[type="submit"]');
  const statusEl = document.getElementById('contact-status');
  const originalText = button ? button.innerHTML : 'Send Message';
  const contactData = Object.fromEntries(new FormData(form));

  if (button) {
    button.disabled = true;
    button.innerHTML = `Sending ${createButtonSpinner()}`;
  }
  if (statusEl) statusEl.textContent = '';

  try {
    const res = await fetch(`${API_BASE_URL}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(contactData),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not send message.');

    form.reset();
    showPopupMessage(
      data.emailStatus === 'sent'
        ? 'Message sent! We will get back to you soon.'
        : 'Message saved, but email notification failed.',
      data.emailStatus === 'sent' ? 'success' : 'warning'
    );
    if (statusEl) {
      statusEl.textContent = 'Message sent successfully.';
      statusEl.style.color = 'var(--success)';
    }
  } catch (err) {
    console.error('Contact error:', err);
    const msg = err.message || 'Network error. Please try again.';
    showPopupMessage(msg, 'error');
    if (statusEl) {
      statusEl.textContent = msg;
      statusEl.style.color = 'var(--error)';
    }
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = originalText;
    }
  }
}

function openBookingModal(name, price) {
  const carToBook = currentSelectedCar || { name, price: Number(price) || 0 };
  currentSelectedCar = carToBook;

  const modal = document.getElementById('booking-modal');
  document.getElementById('book-car').value = carToBook.name;
  if (currentUser) {
    const nameInput = document.getElementById('book-name');
    const emailInput = document.getElementById('book-email');
    if (nameInput && !nameInput.value) nameInput.value = currentUser.username || '';
    if (emailInput && !emailInput.value) emailInput.value = currentUser.email || '';
  }
  setDefaultDates();
  updateBookingTotal();

  const formStatus = document.getElementById('form-status');
  if (formStatus) {
    formStatus.textContent = '';
    formStatus.style.color = '';
  }

  modal.classList.remove('hidden');
  modal.classList.add('visible');
  focusModal(modal, '#book-name');
}

function closeBookingModal() {
  const modal = document.getElementById('booking-modal');
  if (!modal) return;
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  document.getElementById('booking-form')?.reset();
  const formStatus = document.getElementById('form-status');
  if (formStatus) {
    formStatus.textContent = '';
    formStatus.style.color = '';
  }
  currentSelectedCar = null;
  restoreModalFocus();
}

function updateBookingTotal() {
  if (!currentSelectedCar) return;
  const startVal = document.getElementById('book-pickup-date')?.value;
  const endVal = document.getElementById('book-dropoff-date')?.value;
  const display = document.getElementById('booking-total-display');
  const hidden = document.getElementById('booking-total');
  if (!startVal || !endVal || !display || !hidden) return;

  const start = new Date(`${startVal}T00:00:00`);
  const end = new Date(`${endVal}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    display.textContent = '₹0';
    hidden.value = '0';
    return;
  }

  const days = Math.round((end - start) / 86400000);
  const dailyPrice = Number(currentSelectedCar.pricePerDay) || Number(currentSelectedCar.price) || 0;
  let total = dailyPrice * days;
  if (document.getElementById('driver-service')?.checked) total += 1500 * days;
  if (document.getElementById('gps-service')?.checked) total += 500 * days;
  if (document.getElementById('insurance-service')?.checked) total += 500 * days;

  display.textContent = formatMoney(total);
  hidden.value = String(total);
}

function showPopupMessage(message, type = 'info') {
  document.querySelectorAll('.popup-message').forEach((el) => el.remove());
  clearTimeout(popupTimer);

  const popup = document.createElement('div');
  popup.className = `popup-message popup-${type}`;
  popup.setAttribute('role', 'status');
  popup.setAttribute('aria-live', 'polite');

  const icon = document.createElement('i');
  icon.className = `fas ${type === 'success' ? 'fa-circle-check' : type === 'error' ? 'fa-circle-exclamation' : type === 'warning' ? 'fa-triangle-exclamation' : 'fa-circle-info'}`;
  icon.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = message;
  popup.append(icon, text);

  const dismiss = () => {
    popup.classList.remove('visible');
    setTimeout(() => popup.remove(), 350);
  };
  popup.addEventListener('click', dismiss);

  document.body.appendChild(popup);
  requestAnimationFrame(() => popup.classList.add('visible'));
  popupTimer = setTimeout(dismiss, type === 'success' ? 3400 : 3200);
}

function initializeTheme() {
  const savedTheme = localStorage.getItem('drivenova-theme');
  isDarkMode = savedTheme ? savedTheme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  updateTheme();
}

function toggleTheme() {
  isDarkMode = !isDarkMode;
  updateTheme();
  localStorage.setItem('drivenova-theme', isDarkMode ? 'dark' : 'light');
}

function updateTheme() {
  const theme = isDarkMode ? 'dark' : 'light';
  document.documentElement.setAttribute('data-color-scheme', theme);
  document.getElementById('theme-toggle')?.setAttribute('aria-pressed', String(isDarkMode));
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', isDarkMode ? '#0a0a0a' : '#f5f6f8');
}

function setDefaultDates() {
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const pickup = document.getElementById('book-pickup-date');
  const dropoff = document.getElementById('book-dropoff-date');
  if (pickup && dropoff) {
    const todayStr = formatLocalDate(today);
    const tomorrowStr = formatLocalDate(tomorrow);
    pickup.value = todayStr;
    pickup.min = todayStr;
    dropoff.value = tomorrowStr;
    dropoff.min = tomorrowStr;
  }
}

function jumpToCarCard(carName) {
  const scrollToCard = (card) => {
    const navbar = document.querySelector('.navbar');
    const navOffset = navbar ? navbar.getBoundingClientRect().bottom + 14 : 84;
    const isMobile = window.innerWidth <= 960;
    const rect = card.getBoundingClientRect();
    let top = rect.top + window.scrollY - navOffset;

    if (!isMobile) {
      const available = window.innerHeight - navOffset;
      if (rect.height < available) {
        top -= (available - rect.height) / 2;
      }
    }

    window.scrollTo({ top: Math.max(0, Math.round(top)), behavior: 'smooth' });
    card.classList.add('highlight');
    setTimeout(() => card.classList.remove('highlight'), 2600);
  };

  const findAndScroll = () => {
    const card = Array.from(document.querySelectorAll('.car-card')).find((el) => el.dataset.carName === carName);
    if (!card) return false;
    // Wait briefly so the mobile keyboard can finish closing before measuring.
    const delay = window.innerWidth <= 960 ? 180 : 0;
    setTimeout(() => scrollToCard(card), delay);
    return true;
  };

  if (!findAndScroll() && currentFilter !== 'all') {
    currentFilter = 'all';
    document.querySelectorAll('.filter-btn').forEach((b) => {
      const active = b.dataset.filter === 'all';
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    fetchAndRenderCars('all').then(() => setTimeout(findAndScroll, 150));
  }
}

function setupSearch(inputId, resultsId, buttonId) {
  const input = document.getElementById(inputId);
  const resultsContainer = document.getElementById(resultsId);
  const button = document.getElementById(buttonId);
  let debounceTimer;
  let activeIndex = -1;
  if (!input || !resultsContainer) return;

  function setOpen(open) {
    resultsContainer.style.display = open ? 'block' : 'none';
    input.setAttribute('aria-expanded', String(open));
    if (!open) activeIndex = -1;
  }

  function getMatches(query) {
    const q = query.toLowerCase();
    const list = fleetCarsCache || [];
    if (q.length <= 2) {
      return list.filter((car) =>
        String(car.name || '').toLowerCase().startsWith(q) ||
        String(car.brand || '').toLowerCase().startsWith(q)
      );
    }
    return list.filter((car) =>
      String(car.name || '').toLowerCase().includes(q) ||
      String(car.brand || '').toLowerCase().includes(q) ||
      String(car.category || '').toLowerCase().includes(q)
    );
  }

  function updateFocus() {
    const items = [...resultsContainer.querySelectorAll('.search-result-item[role="option"]')];
    items.forEach((item, idx) => item.classList.toggle('is-focused', idx === activeIndex));
    if (activeIndex >= 0 && items[activeIndex]) {
      items[activeIndex].scrollIntoView({ block: 'nearest' });
    }
  }

  function showSuggestions(query) {
    if (!query) {
      setOpen(false);
      return;
    }
    const filteredCars = getMatches(query);
    resultsContainer.innerHTML = '';
    activeIndex = -1;

    if (!filteredCars.length) {
      const empty = document.createElement('div');
      empty.className = 'search-result-item';
      empty.style.color = 'var(--muted)';
      empty.style.cursor = 'default';
      empty.textContent = `No cars found for "${query}"`;
      resultsContainer.appendChild(empty);
      setOpen(true);
      return;
    }

    filteredCars.forEach((car) => {
      const item = document.createElement('div');
      item.className = 'search-result-item';
      item.setAttribute('role', 'option');
      item.dataset.carName = car.name;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'search-result-name';
      nameSpan.textContent = car.name;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'search-result-meta';
      metaSpan.textContent = `${formatMoney(car.pricePerDay)}/day`;
      item.append(nameSpan, metaSpan);

      item.addEventListener('click', () => {
        input.value = car.name;
        setOpen(false);
        input.blur();
        jumpToCarCard(car.name);
      });
      resultsContainer.appendChild(item);
    });
    setOpen(true);
  }

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => showSuggestions(input.value.trim()), 180);
  });

  input.addEventListener('focus', () => {
    if (input.value.trim()) showSuggestions(input.value.trim());
  });

  const runSearch = () => {
    const query = input.value.trim();
    if (!query) {
      document.getElementById('fleet')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    const items = [...resultsContainer.querySelectorAll('.search-result-item[role="option"]')];
    if (activeIndex >= 0 && items[activeIndex]) {
      const name = items[activeIndex].dataset.carName;
      input.value = name;
      setOpen(false);
      input.blur();
      jumpToCarCard(name);
      return;
    }
    const matches = getMatches(query);
    setOpen(false);
    input.blur();
    if (matches.length) jumpToCarCard(matches[0].name);
    else showPopupMessage(`No cars matched "${query}".`, 'info');
  };

  input.addEventListener('keydown', (event) => {
    const items = [...resultsContainer.querySelectorAll('.search-result-item[role="option"]')];
    if (event.key === 'ArrowDown' && items.length) {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % items.length;
      updateFocus();
    } else if (event.key === 'ArrowUp' && items.length) {
      event.preventDefault();
      activeIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
      updateFocus();
    } else if (event.key === 'Escape') {
      setOpen(false);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runSearch();
    }
  });

  button?.addEventListener('click', runSearch);

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.search-container')) {
      setOpen(false);
    }
  });

  getFleetCars()
    .then(() => {
      if (input.value.trim()) showSuggestions(input.value.trim());
    })
    .catch(() => {});
}
