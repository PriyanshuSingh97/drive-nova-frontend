# DriveNova public website

This is the public website for my DriveNova car-rental project. It is made with HTML, CSS and regular JavaScript, so there is no frontend build step.

## What is here

- `index.html` holds the website sections and booking/contact forms.
- `style.css` controls the layout, responsive design, animations and dark mode.
- `app.js` handles the car list, search, login, booking and contact requests. It also handles My Bookings, email verification and password reset links.
- `config.js` contains the backend API address used by the website.
- `fonts/` contains the custom font used in the design.

## Run it locally

1. Start the backend on `http://localhost:5000`.
2. Open this folder in VS Code.
3. Use the Live Server extension to open `index.html` on port `5500`.

`config.js` automatically points to localhost when I run the website from localhost. On the live website it uses `https://drivenova-backend.onrender.com`.

## Booking changes

A customer must sign in before booking. The site sends the selected car ID, customer details, rental dates and chosen services to the backend. The price shown on the page is only an estimate; the backend checks the actual car price and calculates the final amount again.

Once the backend saves the booking, it marks it confirmed and sends the confirmation emails to the customer and owner right away. If the email provider is unavailable, the booking is still saved and the admin panel shows which email needs to be retried.

## Sign-in

Email/password, Google and GitHub sign-in still use the backend. Email/password users can verify their address and reset a forgotten password from the login window. Verification is optional and does not stop a customer from booking. Google and GitHub now return a one-time code to the site, and the site exchanges that code for its API token. The long-lived token is not placed in the address bar.

## Deploy it

The public website is in its own `drive-nova-frontend` GitHub repository and currently runs on Render. It is a static HTML/CSS/JS site, so it should use a Render Static Site with the repository root as the publish directory and no build command. Keep the existing service if it is already set up that way.

If the backend address ever changes, update `config.js` and push the frontend repository.
 