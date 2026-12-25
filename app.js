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
    renderMobileAuthButton();
    if (document.readyState !== 'loading') resumePendingBooking();
    showPopupMessage('Signed in successfully.', 'success');
  } catch (error) {
    console.error('OAuth sign-in failed:', error);
    localStorage.removeItem('jwt_token');
    window.DRIVENOVA_AUTH_ERROR = error.message;
  }
})();

// Handle one-time email verification and password reset links.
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
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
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

// Keep keyboard focus inside the active modal and close on Escape.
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
    return;
  }

  if (event.key !== 'Tab') return;
  const focusable = [...modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((element) => element.getClientRects().length > 0);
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
  renderAuthButtons();
  renderMobileAuthButton();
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

function renderAuthButtons() {
  const desktopLogin = document.getElementById('nav-menu-desktop-login');
  if (!desktopLogin) return;
  desktopLogin.innerHTML = '';

  if (isUserLoggedIn()) {
    const bookingsBtn = document.createElement('button');
    bookingsBtn.textContent = 'My Bookings';
    bookingsBtn.className = 'btn btn--outline btn-nav-login';
    bookingsBtn.type = 'button';
    bookingsBtn.addEventListener('click', openMyBookings);

    const logoutBtn = document.createElement('button');
    logoutBtn.textContent = 'Logout';
    logoutBtn.className = 'btn btn--primary btn-nav-login';
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', logout);

    desktopLogin.append(bookingsBtn, logoutBtn);
  } else {
    const loginBtn = document.createElement('button');
    loginBtn.textContent = 'Login / Signup';
    loginBtn.className = 'btn btn--primary btn-nav-login';
    loginBtn.type = 'button';
    loginBtn.addEventListener('click', openLoginModal);
    desktopLogin.appendChild(loginBtn);
  }
}

function closeMobileMenu() {
  const mobileMenu = document.getElementById('nav-menu-mobile');
  const hamburger = document.getElementById('nav-hamburger');
  mobileMenu?.classList.remove('active');
  hamburger?.classList.remove('active');
  hamburger?.setAttribute('aria-expanded', 'false');
}

function renderMobileAuthButton() {
  const mobileLoginLi = document.getElementById('nav-menu-mobile-login');
  if (!mobileLoginLi) return;
  mobileLoginLi.innerHTML = '';

  if (isUserLoggedIn()) {
    const bookingsBtn = document.createElement('button');
    bookingsBtn.textContent = 'My Bookings';
    bookingsBtn.className = 'btn btn--outline btn-nav-login';
    bookingsBtn.type = 'button';
    bookingsBtn.addEventListener('click', () => {
      closeMobileMenu();
      openMyBookings();
    });

    const logoutBtn = document.createElement('button');
    logoutBtn.textContent = 'Logout';
    logoutBtn.className = 'btn btn--primary btn-nav-login';
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', () => {
      closeMobileMenu();
      logout();
    });

    mobileLoginLi.append(bookingsBtn, logoutBtn);
  } else {
    const loginBtn = document.createElement('button');
    loginBtn.textContent = 'Login / Signup';
    loginBtn.className = 'btn btn--primary btn-nav-login';
    loginBtn.type = 'button';
    loginBtn.addEventListener('click', () => {
      closeMobileMenu();
      openLoginModal();
    });
    mobileLoginLi.appendChild(loginBtn);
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
    renderMobileAuthButton();
    showPopupMessage('Signed in successfully.', 'success');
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
    renderMobileAuthButton();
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
  document.body.style.overflow = 'hidden';
  focusModal(modal, isReset ? '#reset-password-value' : '#forgot-password-email');
}

function closeAccountLinkModal() {
  const modal = document.getElementById('account-link-modal');
  if (!modal) return;
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  document.body.style.overflow = '';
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
    renderMobileAuthButton();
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
  document.body.style.overflow = 'hidden';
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
          <strong>₹${Number(booking.total_amount || 0).toLocaleString('en-IN')}</strong>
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
  document.body.style.overflow = '';
  restoreModalFocus();
}

document.addEventListener('DOMContentLoaded', () => {
  initializeTheme();
  fetchAndRenderCars();
  setupEventListeners();
  setupScrollEffects();
  setDefaultDates();
  setupSearch('hero-search-input', 'hero-search-results', 'hero-search-button');
  renderAuthButtons();
  renderMobileAuthButton();
  setupLoginModalEvents();
  setupSmoothScroll();
  loadCurrentUser().then(() => {
    renderAuthButtons();
    renderMobileAuthButton();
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

const FALLBACK_CAR_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='400' viewBox='0 0 640 400'%3E%3Crect width='640' height='400' fill='%23111111'/%3E%3Ctext x='50%25' y='50%25' fill='%2371717a' font-family='sans-serif' font-size='20' text-anchor='middle' dy='.35em'%3EDriveNova%3C/text%3E%3C/svg%3E";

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
        resetBtn.className = 'btn btn--outline btn--sm';
        resetBtn.textContent = 'Show all cars';
        resetBtn.addEventListener('click', () => {
          document.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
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
      setTimeout(() => card.classList.add('visible'), Math.min(index * 40, 320));
    });
  } catch (error) {
    console.error('Failed to fetch cars:', error);
    carsContainer.innerHTML = '<div class="loading-container"><p class="loading-text error">Could not load cars. The server may be waking up—try refreshing in a moment.</p></div>';
  }
}

function createCarCard(car) {
  const card = document.createElement('article');
  card.className = 'car-card';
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
  price.innerHTML = `₹${(Number(car.pricePerDay) || 0).toLocaleString('en-IN')} <span>/ day</span>`;

  const specs = car.specs || {};
  const specsRow = document.createElement('div');
  specsRow.className = 'car-card__specs';
  [
    specs.fuel || 'Petrol',
    specs.transmission || 'Manual',
    `${specs.seats || 5} seats`,
  ].forEach((value) => {
    const item = document.createElement('span');
    item.className = 'spec-item';
    item.textContent = value;
    specsRow.appendChild(item);
  });

  content.append(header, price, specsRow);
  if (Array.isArray(car.features) && car.features.length) {
    const featureSection = document.createElement('div');
    featureSection.className = 'car-card__features-section';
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
  bookButton.className = 'btn btn--primary car-card__book';
  bookButton.textContent = 'Book Now';
  bookButton.addEventListener('click', () => handleBookNowClick(car));
  content.appendChild(bookButton);
  card.append(imageWrap, content);
  return card;
}

function setupEventListeners() {
  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      this.classList.add('active');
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

  document.getElementById('theme-switch')?.addEventListener('change', toggleTheme);
  document.getElementById('mobile-theme-switch')?.addEventListener('change', toggleTheme);

  const hamburger = document.getElementById('nav-hamburger');
  const navMenuMobile = document.getElementById('nav-menu-mobile');
  if (hamburger && navMenuMobile) {
    hamburger.addEventListener('click', () => {
      const isOpen = navMenuMobile.classList.toggle('active');
      hamburger.classList.toggle('active', isOpen);
      hamburger.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) renderMobileAuthButton();
    });

    document.addEventListener('click', (event) => {
      if (!event.target.closest('#header')) closeMobileMenu();
    });
  }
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

function openLoginModal() {
  const loginModal = document.getElementById('login-modal');
  if (!loginModal) return;
  loginModal.classList.remove('hidden');
  loginModal.classList.add('visible');
  document.body.style.overflow = 'hidden';
  focusModal(loginModal, '#login-email');
}

function closeLoginModal() {
  const loginModal = document.getElementById('login-modal');
  if (!loginModal) return;
  loginModal.classList.remove('visible');
  loginModal.classList.add('hidden');
  document.body.style.overflow = '';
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
    formStatus.style.color = 'var(--text-muted)';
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
          ? 'Booking confirmed! Confirmation emails have been sent.'
          : 'Booking saved and confirmed, though an email could not be delivered.',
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
  if (statusEl) {
    statusEl.textContent = '';
  }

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
        : 'Message saved, but the email notification failed.',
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
  document.body.style.overflow = 'hidden';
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
  document.body.style.overflow = '';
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

  display.textContent = `₹${total.toLocaleString('en-IN')}`;
  hidden.value = String(total);
}

function showPopupMessage(message, type = 'info') {
  document.querySelectorAll('.popup-message').forEach((el) => el.remove());
  clearTimeout(popupTimer);

  const popup = document.createElement('div');
  popup.className = `popup-message popup-${type}`;
  popup.setAttribute('role', 'status');
  popup.setAttribute('aria-live', 'polite');
  popup.textContent = message;
  document.body.appendChild(popup);

  requestAnimationFrame(() => popup.classList.add('visible'));
  popupTimer = setTimeout(() => {
    popup.classList.remove('visible');
    setTimeout(() => popup.remove(), 250);
  }, type === 'success' ? 3500 : 3200);
}

function initializeTheme() {
  const savedTheme = localStorage.getItem('drivenova-theme');
  isDarkMode = savedTheme ? savedTheme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  updateTheme();
  syncThemeSwitches();
}

function toggleTheme() {
  isDarkMode = !isDarkMode;
  updateTheme();
  localStorage.setItem('drivenova-theme', isDarkMode ? 'dark' : 'light');
  syncThemeSwitches();
}

function syncThemeSwitches() {
  const desktop = document.getElementById('theme-switch');
  const mobile = document.getElementById('mobile-theme-switch');
  if (desktop) desktop.checked = isDarkMode;
  if (mobile) mobile.checked = isDarkMode;
}

function updateTheme() {
  document.documentElement.setAttribute('data-color-scheme', isDarkMode ? 'dark' : 'light');
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', isDarkMode ? '#000000' : '#f8fafc');
}

function setupScrollEffects() {
  const header = document.getElementById('header');
  if (!header) return;
  const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 24);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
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
  const findAndScroll = () => {
    const card = Array.from(document.querySelectorAll('.car-card')).find((el) => el.dataset.carName === carName);
    if (!card) return false;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('highlight');
    setTimeout(() => card.classList.remove('highlight'), 2600);
    return true;
  };

  if (!findAndScroll() && currentFilter !== 'all') {
    currentFilter = 'all';
    document.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
    fetchAndRenderCars('all').then(() => setTimeout(findAndScroll, 80));
  }
}

function setupSearch(inputId, resultsId, buttonId) {
  const input = document.getElementById(inputId);
  const resultsContainer = document.getElementById(resultsId);
  const button = document.getElementById(buttonId);
  let debounceTimer;
  if (!input || !resultsContainer) return;

  function getMatches(query) {
    const q = query.toLowerCase();
    return (fleetCarsCache || []).filter((car) =>
      String(car.name || '').toLowerCase().includes(q) ||
      String(car.brand || '').toLowerCase().includes(q) ||
      String(car.category || '').toLowerCase().includes(q)
    );
  }

  function showSuggestions(query) {
    if (!query) {
      resultsContainer.style.display = 'none';
      return;
    }
    const filteredCars = getMatches(query);
    resultsContainer.innerHTML = '';

    if (!filteredCars.length) {
      const empty = document.createElement('div');
      empty.className = 'search-result-item';
      empty.style.color = 'var(--text-subtle)';
      empty.style.cursor = 'default';
      empty.textContent = `No cars found for "${query}"`;
      resultsContainer.appendChild(empty);
      resultsContainer.style.display = 'block';
      return;
    }

    filteredCars.slice(0, 8).forEach((car) => {
      const item = document.createElement('div');
      item.className = 'search-result-item';
      item.setAttribute('role', 'option');
      const nameSpan = document.createElement('span');
      nameSpan.textContent = car.name;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'search-result-meta';
      metaSpan.textContent = `₹${Number(car.pricePerDay || 0).toLocaleString('en-IN')}/day`;
      item.append(nameSpan, metaSpan);

      item.addEventListener('click', () => {
        input.value = car.name;
        resultsContainer.style.display = 'none';
        jumpToCarCard(car.name);
      });
      resultsContainer.appendChild(item);
    });
    resultsContainer.style.display = 'block';
  }

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => showSuggestions(input.value.trim()), 200);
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
    const matches = getMatches(query);
    resultsContainer.style.display = 'none';
    if (matches.length) jumpToCarCard(matches[0].name);
    else showPopupMessage(`No cars matched "${query}".`, 'info');
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSearch();
    }
  });

  button?.addEventListener('click', runSearch);

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.search-container')) {
      resultsContainer.style.display = 'none';
    }
  });

  getFleetCars()
    .then(() => {
      if (input.value.trim()) showSuggestions(input.value.trim());
    })
    .catch(() => {});
}

function setupSmoothScroll() {
  const header = document.getElementById('header');
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', function (event) {
      const targetId = this.getAttribute('href');
      if (!targetId || targetId === '#') return;
      const targetElement = document.querySelector(targetId);
      if (!targetElement) return;

      event.preventDefault();
      closeMobileMenu();
      const offset = (header ? header.offsetHeight : 68) + 8;
      const top = targetElement.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    });
  });
}
