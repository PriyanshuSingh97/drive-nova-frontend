# DriveNova

A full-stack car rental website I built with plain HTML, CSS, and JavaScript. No frontend build step is needed.

- **Live site:** https://drivenova.onrender.com
- **API:** https://drivenova-backend.onrender.com
- **Backend repo:** https://github.com/PriyanshuSingh97/drivenova-backend

## What's inside

- Browse and filter cars by category (Luxury, Electric, SUVs, Sedans) with live search.
- Email/password sign-up and login, plus Google and GitHub OAuth.
- Optional email verification and forgot-password reset flow.
- Real-time booking modal with pickup/drop-off dates, 12 Indian cities, optional add-ons, and live price estimate (final price is always verified on the server).
- **My Bookings** modal where logged-in users can check their reservations and status.
- **Built-in Admin panel** — log in from the **Admin** tab inside the Login modal to view stats, update booking statuses, retry failed emails, manage the fleet with Cloudinary uploads, and read contact messages.
- Dark and light themes with a floating glass navbar.

## Files

- `index.html` — page sections, modals, and forms
- `style.css` — layout, light/dark themes, responsive styles, and modals
- `app.js` — fleet loading, search, auth, booking, contact form, and admin panel
- `config.js` — switches between `http://localhost:5000` locally and the Render API in production
- `fonts/` — local font asset

## Running locally

1. Start the backend on `http://localhost:5000`.
2. Open this folder in VS Code and launch `index.html` with Live Server on port `5500`.

## Deployment

Hosted as a static site on Render from the `drive-nova-frontend` repo. Publish directory is `.` with no build command. If the API URL changes, update `config.js` and push.
