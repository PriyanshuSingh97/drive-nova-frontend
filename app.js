const API_BASE_URL = window.DRIVENOVA_API_URL || 'https://drivenova-backend.onrender.com';

let currentFilter = 'all';
let isDarkMode = false;
let currentSelectedCar = null;
let currentUser = null;
let pendingPasswordResetToken = '';
let fleetCarsCache = null;
let fleetCarsRequest = null;
let lastModalFocus = null;

// OAuth now returns a short-lived, one-time code instead of putting a long-lived JWT in the URL.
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
    if (typeof renderAuthButtons === 'function') renderAuthButtons();
    if (typeof renderMobileAuthButton === 'function') renderMobileAuthButton();
    if (document.readyState !== 'loading') resumePendingBooking();
    if (typeof showPopupMessage === 'function') showPopupMessage('You are signed in successfully.', 'success');
  } catch (error) {
    console.error('OAuth sign-in failed:', error);
    localStorage.removeItem('jwt_token');
    window.DRIVENOVA_AUTH_ERROR = error.message;
  }
})();

// Handle one-time email verification and password reset links from the emails.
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
        showPopupMessage(data.message || 'Your email address has been verified.', 'success');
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

// Keep keyboard users inside the open modal and let Escape close it.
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

// AUTH HELPERS
function authHeaders() {
  const token = localStorage.getItem('jwt_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function isUserLoggedIn() {
  return !!localStorage.getItem('jwt_token');
}

function resumePendingBooking() {
  const pendingCarJSON = sessionStorage.getItem('pending_booking_car');
  if (!pendingCarJSON || !isUserLoggedIn()) return;
  try {
    const pendingCar = JSON.parse(pendingCarJSON);
    if (pendingCar && pendingCar.name && pendingCar.pricePerDay) {
      currentSelectedCar = pendingCar;
      openBookingModal(pendingCar.name, pendingCar.pricePerDay);
    }
  } catch (error) {
    console.error('Could not restore the selected car after sign-in:', error);
  } finally {
    sessionStorage.removeItem('pending_booking_car');
  }
}

function logout() {
  localStorage.removeItem('jwt_token');
  currentUser = null;
  renderAuthButtons();
  renderMobileAuthButton();
  showPopupMessage("Logged out successfully.", "success");
}

// Check the saved login and get the latest account details from the backend.
async function loadCurrentUser() {
  const token = localStorage.getItem('jwt_token');
  if (!token) { currentUser = null; return null; }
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

// SPINNER HELPER
function createButtonSpinner() {
    let spinnerHtml = '<div class="spinner">';
    for (let i = 0; i < 12; i++) {
        spinnerHtml += '<div></div>';
    }
    spinnerHtml += '</div>';
    return spinnerHtml;
}

// RENDERING AUTH BUTTONS DESKTOP
function renderAuthButtons() {
  const desktopLoginLi = document.getElementById('nav-menu-desktop-login');
  if (!desktopLoginLi) return;
  desktopLoginLi.innerHTML = '';

  if (isUserLoggedIn()) {
    const bookingsBtn = document.createElement('button');
    bookingsBtn.textContent = 'My Bookings';
    bookingsBtn.className = 'btn btn--primary btn-nav-login';
    bookingsBtn.type = 'button';
    bookingsBtn.addEventListener('click', openMyBookings);
    desktopLoginLi.appendChild(bookingsBtn);

    const logoutBtn = document.createElement('button');
    logoutBtn.textContent = 'Logout';
    logoutBtn.className = 'btn btn--primary btn-nav-login';
    logoutBtn.onclick = logout;
    desktopLoginLi.appendChild(logoutBtn);
  } else {
    const loginBtn = document.createElement('button');
    loginBtn.textContent = 'Login/Signup';
    loginBtn.className = 'btn btn--primary btn-nav-login';
    loginBtn.onclick = openLoginModal;
    desktopLoginLi.appendChild(loginBtn);
  }
}

// RENDERING AUTH BUTTONS MOBILE
function renderMobileAuthButton() {
  const mobileLoginLi = document.getElementById('nav-menu-mobile-login');
  if (!mobileLoginLi) return;
  mobileLoginLi.innerHTML = '';

  if (isUserLoggedIn()) {
    const bookingsBtn = document.createElement('button');
    bookingsBtn.textContent = 'My Bookings';
    bookingsBtn.className = 'btn btn--primary btn-nav-login mobile-login';
    bookingsBtn.type = 'button';
    bookingsBtn.addEventListener('click', () => {
      openMyBookings();
      mobileLoginLi.closest('#nav-menu-mobile')?.classList.remove('active');
      document.getElementById('nav-hamburger')?.classList.remove('active');
    });
    mobileLoginLi.appendChild(bookingsBtn);

    const logoutBtn = document.createElement('button');
    logoutBtn.textContent = 'Logout';
    logoutBtn.className = 'btn btn--primary btn-nav-login mobile-login';
    logoutBtn.onclick = function () {
      logout();
      document.getElementById('nav-menu-mobile').classList.remove('active');
      document.getElementById('nav-hamburger').classList.remove('active');
    };
    mobileLoginLi.appendChild(logoutBtn);
  } else {
    const loginBtn = document.createElement('button');
    loginBtn.textContent = 'Login/Signup';
    loginBtn.className = 'btn btn--primary btn-nav-login mobile-login';
    loginBtn.onclick = openLoginModal;
    mobileLoginLi.appendChild(loginBtn);
  }
}

// AUTH TAB SWITCHING
function showAuthTab(tab) {
  document.querySelectorAll('.auth-tab').forEach(btn => btn.classList.remove('active'));
  document.querySelector(`.auth-tab[onclick="showAuthTab('${tab}')"]`).classList.add('active');
  document.querySelectorAll('.auth-form').forEach(form => form.classList.remove('active'));
  document.getElementById(`${tab}-form`).classList.add('active');
}

// EMAIL LOGIN
async function handleEmailLogin(event) {
    event.preventDefault();
    const loginButton = event.target.querySelector('button[type="submit"]');
    const originalButtonText = loginButton.innerHTML;

    // Show loading state
    loginButton.disabled = true;
    loginButton.innerHTML = `Logging In... ${createButtonSpinner()}`;

    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;

    try {
        const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });
        const data = await response.json();
        if (response.ok) {
            localStorage.setItem('jwt_token', data.token);
            currentUser = data.user || null;
            closeLoginModal();
            renderAuthButtons();
            renderMobileAuthButton();
            showPopupMessage('Login successful!', 'success');
            if (currentSelectedCar) {
                openBookingModal(currentSelectedCar.name, currentSelectedCar.pricePerDay);
            }
        } else {
            showPopupMessage(data.error || 'Login failed', 'error');
        }
    } catch (error) {
        console.error('Login error:', error);
        showPopupMessage('Login failed. Please try again.', 'error');
    } finally {
        // Restore button state
        loginButton.disabled = false;
        loginButton.innerHTML = originalButtonText;
    }
}

// EMAIL REGISTRATION
async function handleEmailRegister(event) {
    event.preventDefault();
    const registerButton = event.target.querySelector('button[type="submit"]');
    const originalButtonText = registerButton.innerHTML;

    const username = document.getElementById('register-username').value;
    const email = document.getElementById('register-email').value;
    const password = document.getElementById('register-password').value;

    if (password.length < 8) {
        showPopupMessage('Password must be at least 8 characters long', 'warning');
        return;
    }

    // Show loading state
    registerButton.disabled = true;
    registerButton.innerHTML = `Registering... ${createButtonSpinner()}`;

    try {
        const response = await fetch(`${API_BASE_URL}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password })
        });
        const data = await response.json();
        if (response.ok) {
            localStorage.setItem('jwt_token', data.token);
            currentUser = data.user || null;
            closeLoginModal();
            renderAuthButtons();
            renderMobileAuthButton();
            showPopupMessage(data.message || 'Account created successfully. You can now use DriveNova.', data.verificationEmailSent ? 'success' : 'warning');
            if (currentSelectedCar) {
                openBookingModal(currentSelectedCar.name, currentSelectedCar.pricePerDay);
            }
        } else {
            showPopupMessage(data.error || 'Registration failed', 'error');
        }
    } catch (error) {
        console.error('Registration error:', error);
        showPopupMessage('Registration failed. Please try again.', 'error');
    } finally {
        // Restore button state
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
  document.body.style.overflow = 'auto';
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
    showPopupMessage('The passwords do not match.', 'warning');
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

// Function to handle the booking click
function handleBookNowClick(car) {
  // Store the selected car globally, so we can access it after login.
  currentSelectedCar = car;
  if (!isUserLoggedIn()) {
    showPopupMessage("Please login to book a car.", "warning");
    openLoginModal(); // If not logged in, show the login modal.
  } else {
    // If already logged in, proceed directly to booking.
    openBookingModal(car.name, car.pricePerDay);
  }
}

// Customers can check their own bookings without contacting the team.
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
      throw new Error('Your session has expired. Please sign in again.');
    }
    if (!response.ok) throw new Error(data.error || 'Could not load your bookings.');
    if (!Array.isArray(data) || !data.length) {
      content.innerHTML = '<p class="my-bookings-empty">You have not made any bookings yet. Choose a car from the fleet to get started.</p>';
      return;
    }

    content.innerHTML = data.map((booking) => {
      const status = ['confirmed', 'cancelled', 'completed'].includes(booking.status) ? booking.status : 'confirmed';
      return `<article class="my-booking-card">
        <div class="my-booking-card__top"><div><span class="my-booking-reference">Booking #${escapeHTML(String(booking._id).slice(-7).toUpperCase())}</span><h3>${escapeHTML(booking.car_model)}</h3></div><span class="my-booking-status my-booking-status--${status}">${status}</span></div>
        <div class="my-booking-card__details"><div><span>Pickup</span><strong>${escapeHTML(formatBookingDate(booking.pickup_date))}</strong><small>${escapeHTML(booking.pickup_location)}</small></div><div><span>Drop-off</span><strong>${escapeHTML(formatBookingDate(booking.dropoff_date))}</strong><small>${escapeHTML(booking.dropoff_location)}</small></div></div>
        <div class="my-booking-card__bottom"><span>${escapeHTML((booking.services || []).join(', ') || 'No additional services')}</span><strong>₹${Number(booking.total_amount || 0).toLocaleString('en-IN')}</strong></div>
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
  document.body.style.overflow = 'auto';
  restoreModalFocus();
}

// INITIALIZATION
document.addEventListener('DOMContentLoaded', function () {
  initializeTheme();
  fetchAndRenderCars();
  setupEventListeners();
  setupScrollEffects();
  setDefaultDates();
  setupScrollAnimations();
  setupSearch('hero-search-input', 'hero-search-results', 'hero-search-button');
  renderAuthButtons();
  renderMobileAuthButton();
  setupLoginModalEvents();
  setupMobileNavScroll();
  setupSmoothScroll();
  loadCurrentUser().then(() => {
    renderAuthButtons();
    renderMobileAuthButton();
    resumePendingBooking();
  });
  if (window.DRIVENOVA_AUTH_ERROR) showPopupMessage(`Sign-in could not be completed: ${window.DRIVENOVA_AUTH_ERROR}`, 'error');
});

// Load the fleet once and share it between the category filters and search box.
async function getFleetCars() {
  if (fleetCarsCache) return fleetCarsCache;
  if (!fleetCarsRequest) {
    fleetCarsRequest = fetch(`${API_BASE_URL}/api/cars`)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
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

// FETCH & RENDER CARS
async function fetchAndRenderCars(filter = 'all') {
  const carsContainer = document.getElementById('cars-container');
  if (!carsContainer) return;

  carsContainer.innerHTML = `
    <div class="loading-container">
      <div class="loading-spinner">
        <div></div><div></div><div></div><div></div>
        <div></div><div></div><div></div><div></div>
        <div></div><div></div><div></div><div></div>
      </div>
      <p class="loading-text">Loading cars...</p>
    </div>
  `;

  try {
    const allCars = await getFleetCars();
    const cars = filter === 'all' ? allCars : allCars.filter((car) => car.category === filter);
    carsContainer.innerHTML = '';
    if (!cars.length) {
      carsContainer.innerHTML = '<div class="loading-container"><p class="loading-text">No cars found in this category.</p></div>';
      return;
    }

    cars.forEach((car, index) => {
      const card = createCarCard(car);
      carsContainer.appendChild(card);
      setTimeout(() => card.classList.add('visible'), index * 50);
    });
  } catch (error) {
    console.error('Failed to fetch cars:', error);
    carsContainer.innerHTML = '<div class="loading-container"><p class="loading-text error">Failed to load cars. Please try again later.</p></div>';
  }
}

// CAR CARD CREATION
function createCarCard(car) {
  const card = document.createElement('div');
  card.className = 'car-card';
  card.setAttribute('data-animate', 'true');
  card.dataset.carName = car.name || '';

  const imageWrap = document.createElement('div');
  imageWrap.className = 'car-card__image';
  const image = document.createElement('img');
  image.src = car.imageUrl || '';
  image.alt = car.name || 'DriveNova car';
  image.loading = 'lazy';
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
  brand.textContent = car.brand || '';
  header.append(title, brand);

  const price = document.createElement('div');
  price.className = 'car-card__price';
  price.textContent = `₹${(Number(car.pricePerDay) || 0).toLocaleString('en-IN')} per day`;

  const specs = car.specs || {};
  const specsRow = document.createElement('div');
  specsRow.className = 'car-card__specs';
  [
    `⛽ ${specs.fuel || 'N/A'}`,
    `⚙️ ${specs.transmission || 'N/A'}`,
    `👥 ${specs.seats || 'N/A'} seats`,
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
    label.textContent = 'Features:';
    const tags = document.createElement('div');
    tags.className = 'car-card__features-tags';
    car.features.forEach((feature) => {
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

// EVENT LISTENERS
function setupEventListeners() {
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      this.classList.add('active');
      currentFilter = this.getAttribute('data-filter');
      fetchAndRenderCars(currentFilter);
    });
  });

  document.getElementById('modal-close')?.addEventListener('click', closeBookingModal);
  document.getElementById('modal-overlay')?.addEventListener('click', closeBookingModal);

  ['book-pickup-date', 'book-dropoff-date', 'driver-service', 'gps-service', 'insurance-service']
    .forEach(id => document.getElementById(id)?.addEventListener('change', updateBookingTotal));

  document.getElementById('booking-form')?.addEventListener('submit', handleBookingSubmit);
  document.getElementById('contact-form')?.addEventListener('submit', handleContactSubmit);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeBookingModal();
      closeLoginModal();
      closeMyBookings();
      closeAccountLinkModal();
    }
  });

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
      if (!response.ok) throw new Error(data.error || 'Could not send the verification email.');
      showPopupMessage(data.message || 'Verification email sent.', 'success');
    } catch (error) {
      showPopupMessage(error.message || 'Could not send the verification email.', 'error');
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  const themeSwitch = document.getElementById('theme-switch');
  const mobileThemeSwitch = document.getElementById('mobile-theme-switch');
  if (themeSwitch) themeSwitch.addEventListener('change', toggleTheme);
  if (mobileThemeSwitch) mobileThemeSwitch.addEventListener('change', toggleTheme);

  const hamburger = document.getElementById('nav-hamburger');
  const navMenuMobile = document.getElementById('nav-menu-mobile');
  if (hamburger && navMenuMobile) {
    hamburger.addEventListener('click', function () {
      this.classList.toggle('active');
      navMenuMobile.classList.toggle('active');
      renderMobileAuthButton();
    });
    document.querySelectorAll('#nav-menu-mobile .nav__link').forEach(link => {
      link.addEventListener('click', () => {
        hamburger.classList.remove('active');
        navMenuMobile.classList.remove('active');
      });
    });
  }
}

// MOBILE NAV SCROLL
function setupMobileNavScroll() {
  const header = document.getElementById('header');
  function isMobile() {
    return window.innerWidth <= 768;
  }
  function getHeaderHeight() {
    return header ? header.offsetHeight : 60;
  }
  document.querySelectorAll('#nav-menu-mobile .nav__link').forEach(link => {
    link.addEventListener('click', function(e) {
      const hash = link.getAttribute('href');
      if (hash && hash.startsWith('#') && isMobile()) {
        const section = document.querySelector(hash);
        if (section) {
          e.preventDefault();
          const y = section.getBoundingClientRect().top + window.pageYOffset - getHeaderHeight() - 8;
          window.scrollTo({ top: y, behavior: 'smooth' });
        }
      }
    });
  });
}

// LOGIN MODAL EVENTS
function setupLoginModalEvents() {
  const modalClose = document.getElementById('login-modal-close');
  const modalOverlay = document.querySelector('#login-modal .modal__overlay');
  if (modalClose) modalClose.addEventListener('click', closeLoginModal);
  if (modalOverlay) modalOverlay.addEventListener('click', closeLoginModal);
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

  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', handleEmailLogin);
  }
  
  const registerForm = document.getElementById('register-form');
  if (registerForm) {
    registerForm.addEventListener('submit', handleEmailRegister);
  }

// Google login buttons (login + register)
['google-login-login', 'google-login-register'].forEach(id => {
  const btn = document.getElementById(id);
  if (btn) {
    btn.addEventListener('click', function () {
      // Save original text so we can restore if needed
      const originalText = btn.innerHTML;

      // Show loading state with spinner
      btn.disabled = true;
      btn.innerHTML = `Connecting to Google... ${createButtonSpinner()}`;

      if (currentSelectedCar) {
        sessionStorage.setItem('pending_booking_car', JSON.stringify(currentSelectedCar));
      }

      // Small delay for smoother UX before redirect
      setTimeout(() => {
        window.location.href = API_BASE_URL + "/api/auth/google";
      }, 300);
    });
  }
});

// GitHub login buttons (login + register)
['github-login-login', 'github-login-register'].forEach(id => {
  const btn = document.getElementById(id);
  if (btn) {
    btn.addEventListener('click', function () {
      const originalText = btn.innerHTML;

      btn.disabled = true;
      btn.innerHTML = `Connecting to GitHub... ${createButtonSpinner()}`;

      if (currentSelectedCar) {
        sessionStorage.setItem('pending_booking_car', JSON.stringify(currentSelectedCar));
      }

      setTimeout(() => {
        window.location.href = API_BASE_URL + "/api/auth/github";
      }, 300);
    });
  }
});

}

// LOGIN MODAL FUNCTIONS
function openLoginModal() {
  const loginModal = document.getElementById('login-modal');
  if (loginModal) {
    loginModal.classList.add('visible');
    document.body.style.overflow = 'hidden';
    focusModal(loginModal, '#login-email');
  }
}

function closeLoginModal() {
  const loginModal = document.getElementById('login-modal');
  if (loginModal) {
    loginModal.classList.remove('visible');
    document.body.style.overflow = 'auto';
    restoreModalFocus();
  }
}

// BOOKING FORM SUBMIT
async function handleBookingSubmit(e) {
  e.preventDefault();
  if (!isUserLoggedIn()) {
    showPopupMessage("Please login to book a car.", "warning");
    return;
  }

  const form = e.target;
  const formData = new FormData(form);
  const submitButton = form.querySelector('button[type="submit"]');
  const originalButtonText = submitButton.innerHTML;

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

  const formStatus = document.getElementById('form-status');
  
  // Show loading state
  submitButton.disabled = true;
  submitButton.innerHTML = `Processing Booking... ${createButtonSpinner()}`;
  
  if (formStatus) {
    formStatus.textContent = 'Sending booking...';
    formStatus.style.color = '#ffa500';
  }

  try {
    const res = await fetch(`${API_BASE_URL}/api/bookings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders()
      },
      body: JSON.stringify(bookingData),
    });

    if (res.ok) {
      const result = await res.json();
      
      // Clear form status immediately after success
      if (formStatus) {
        formStatus.textContent = '';
        formStatus.style.color = '';
      }
      
      form.reset();
      closeBookingModal();
      
      // Show success popup message
      const emailsSent = result.emails && result.emails.owner?.status === 'sent' && result.emails.customer?.status === 'sent';
      showPopupMessage(emailsSent ? 'Booking confirmed! Confirmation emails were sent to you and our team.' : 'Booking is saved and confirmed, but an email could not be sent. Please contact us if you do not receive it.', emailsSent ? 'success' : 'warning');
      
      renderMobileAuthButton();
      renderAuthButtons();
      
      // Clear selected car
      currentSelectedCar = null;
      
    } else {
      if (res.status === 401) { 
        logout(); 
        showPopupMessage("Session expired. Please login again.", "warning");
        return;
      }
      
      let errText = 'Booking failed. Please try again.';
      try {
        const errorData = await res.json();
        errText = errorData.error || errorData.message || errText;
      } catch (e) { 
        console.error('Error parsing response:', e);
      }
      
      if (formStatus) {
        formStatus.textContent = errText;
        formStatus.style.color = '#dc3545';
      }
      
      showPopupMessage(errText, "error");
    }
  } catch (err) {
    console.error('Booking error:', err);
    const errorMessage = 'Network error! Please try again.';
    
    if (formStatus) {
      formStatus.textContent = errorMessage;
      formStatus.style.color = '#dc3545';
    }
    
    showPopupMessage(errorMessage, "error");
  } finally {
    // Reset button state
    submitButton.disabled = false;
    submitButton.innerHTML = originalButtonText;
  }
}

// CONTACT FORM SUBMIT
async function handleContactSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const formData = new FormData(form);
  const contactData = Object.fromEntries(formData);

  showPopupMessage("Sending message...", "info");

  try {
    const res = await fetch(`${API_BASE_URL}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(contactData),
    });

    if (res.ok) {
      const data = await res.json();
      form.reset();
      showPopupMessage(data.emailStatus === 'sent' ? 'Message sent successfully!' : 'Your message was saved, but the email notification could not be sent.', data.emailStatus === 'sent' ? 'success' : 'warning');
    } else {
      showPopupMessage("Failed to send message. Please try again.", "error");
    }
  } catch (err) {
    console.error('Contact error:', err);
    showPopupMessage("Network error! Please try again.", "error");
  }
}

// MODAL FUNCTIONS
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
  
  // Clear any previous form status messages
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
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  
  // Clear form and status messages
  const form = document.getElementById('booking-form');
  if (form) {
    form.reset();
  }
  
  const formStatus = document.getElementById('form-status');
  if (formStatus) {
    formStatus.textContent = '';
    formStatus.style.color = '';
  }
  
  document.body.style.overflow = 'auto';
  currentSelectedCar = null;
  restoreModalFocus();
}

// UPDATE BOOKING TOTAL
function updateBookingTotal() {
  if (!currentSelectedCar) return;
  const start = new Date(document.getElementById('book-pickup-date').value);
  const end = new Date(document.getElementById('book-dropoff-date').value);

  if (isNaN(start) || isNaN(end) || end <= start) {
    document.getElementById('booking-total-display').textContent = '₹0';
    document.getElementById('booking-total').value = '0';
    return;
  }

  const days = Math.ceil((end - start) / (1000 * 60 * 60 * 24));
  let total = (Number(currentSelectedCar.pricePerDay) || Number(currentSelectedCar.price)) * days;
  if (document.getElementById('driver-service')?.checked) total += 1500 * days;
  if (document.getElementById('gps-service')?.checked) total += 500 * days;
  if (document.getElementById('insurance-service')?.checked) total += 500 * days;

  document.getElementById('booking-total-display').textContent = `₹${total.toLocaleString()}`;
  document.getElementById('booking-total').value = total;
}

// POPUP MESSAGE
function showPopupMessage(message, type = 'info') {
    // Remove any existing popup messages
    const existingPopups = document.querySelectorAll('.popup-message');
    existingPopups.forEach(popup => popup.remove());
    
    const popup = document.createElement('div');
    popup.className = `popup-message popup-${type}`;
    popup.textContent = message;
    
    document.body.appendChild(popup);
    
    // Trigger the visible state
    setTimeout(() => {
        popup.classList.add('visible');
    }, 10);

    // Remove after 3.5 seconds for success messages, 3 seconds for others
    const duration = type === 'success' ? 3500 : 3000;
    setTimeout(() => {
        popup.classList.remove('visible');
        setTimeout(() => {
            if (popup.parentNode) {
                popup.parentNode.removeChild(popup);
            }
        }, 300);
    }, duration);
}

// THEME
function initializeTheme() {
  const savedTheme = localStorage.getItem('drivenova-theme');
  isDarkMode = savedTheme ? savedTheme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  updateTheme();
  const themeSwitch = document.getElementById('theme-switch');
  const mobileThemeSwitch = document.getElementById('mobile-theme-switch');
  if (themeSwitch) themeSwitch.checked = isDarkMode;
  if (mobileThemeSwitch) mobileThemeSwitch.checked = isDarkMode;
}

function toggleTheme() {
  isDarkMode = !isDarkMode;
  updateTheme();
  localStorage.setItem('drivenova-theme', isDarkMode ? 'dark' : 'light');
  const themeSwitch = document.getElementById('theme-switch');
  const mobileThemeSwitch = document.getElementById('mobile-theme-switch');
  if (themeSwitch) themeSwitch.checked = isDarkMode;
  if (mobileThemeSwitch) mobileThemeSwitch.checked = isDarkMode;
}

function updateTheme() {
  document.documentElement.setAttribute('data-color-scheme', isDarkMode ? 'dark' : 'light');
}

// SCROLL EFFECTS
function setupScrollEffects() {
  const header = document.getElementById('header');
  window.addEventListener('scroll', () => {
    header?.classList.toggle('scrolled', window.scrollY > 100);
  });
}

function setupScrollAnimations() {
  const animateElements = document.querySelectorAll('[data-animate]');
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) entry.target.classList.add('animate');
    });
  }, { threshold: 0.1 });
  animateElements.forEach(el => observer.observe(el));
}

// DATE DEFAULTS
function setDefaultDates() {
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const format = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const pickup = document.getElementById('book-pickup-date');
  const dropoff = document.getElementById('book-dropoff-date');
  if (pickup && dropoff) {
    pickup.value = format(today);
    pickup.min = format(today);
    dropoff.value = format(tomorrow);
    dropoff.min = format(tomorrow);
  }
}

// SEARCH BAR
function setupSearch(inputId, resultsId, buttonId) {
  const input = document.getElementById(inputId);
  const resultsContainer = document.getElementById(resultsId);
  let debounceTimer;

  if (!input || !resultsContainer) return;

  function showSuggestions(query) {
    if (!query) {
      resultsContainer.style.display = 'none';
      return;
    }
    const filteredCars = (fleetCarsCache || []).filter((car) =>
      String(car.name || '').toLowerCase().includes(query.toLowerCase())
    );

    resultsContainer.innerHTML = '';
    if (filteredCars.length > 0) {
      filteredCars.forEach(car => {
        const item = document.createElement('div');
        item.className = 'search-result-item';
        item.textContent = car.name;

        item.addEventListener('click', () => {
          input.value = car.name;
          resultsContainer.style.display = 'none';

          const carCard = Array.from(document.querySelectorAll('.car-card')).find(card => card.dataset.carName === car.name);
          if (carCard) {
            carCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            carCard.classList.add('highlight');
            setTimeout(() => carCard.classList.remove('highlight'), 3000);
          }
        });
        resultsContainer.appendChild(item);
      });
      resultsContainer.style.display = 'block';
    } else {
      resultsContainer.style.display = 'none';
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      showSuggestions(input.value.trim());
    }, 300);
  });

  input.addEventListener('focus', () => {
    if (input.value.trim()) {
      showSuggestions(input.value.trim());
    }
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.search-container')) {
      resultsContainer.style.display = 'none';
    }
  });

  getFleetCars()
    .then(() => {
      if (input.value.trim()) showSuggestions(input.value.trim());
    })
    .catch((error) => console.error('Failed to load cars for search:', error));
}

// SMOOTH SCROLL FOR FOOTER AND NAV LINKS (MOBILE)
function setupSmoothScroll() {
  const scrollLinks = document.querySelectorAll('a[href^="#"]');
  const mobileNav = document.getElementById('nav-menu-mobile');
  const hamburger = document.getElementById('nav-hamburger');

  scrollLinks.forEach(link => {
    link.addEventListener('click', function (e) {
      e.preventDefault();
      const targetId = this.getAttribute('href');
      const targetElement = document.querySelector(targetId);
      if (targetElement) {

        if (mobileNav && mobileNav.classList.contains('active')) {
          mobileNav.classList.remove('active');
          hamburger.classList.remove('active');
        }
        const headerOffset = window.innerWidth <= 1024 ? 60 : 60;
        const elementPosition = targetElement.getBoundingClientRect().top;
        const offsetPosition = elementPosition + window.pageYOffset - headerOffset;

        window.scrollTo({
          top: offsetPosition,
          behavior: "smooth"
        });
      }
    });
  });
}
