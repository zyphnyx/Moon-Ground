# Moon Ground

Moon Ground is a full-stack Gunpla reservation and inventory-management prototype. It combines a customer storefront with account membership, reservation history, payment-proof uploads, and a role-protected admin area.

The project was built as an academic web application and is published as a portfolio artifact. It demonstrates an end-to-end server-rendered flow; it is not a production payment or commerce platform.

## Features

### Customer

- Register and sign in with bcrypt-hashed passwords
- Choose General membership or submit a payment slip for VIP membership
- Browse products with price and current stock
- Reserve an in-stock product
- Review reservation history from the profile page
- Change the current password
- Upgrade an existing General account to VIP

### Admin

- Add, edit, and remove products
- Manage product price, inventory, description, and image URL
- View registered users and membership types
- Review recent reservations and search by customer
- See the five most frequently reserved products

## Stack

- Node.js and Express 5
- EJS server-rendered templates
- PostgreSQL through `pg`
- `express-session` authentication state
- bcrypt password hashing
- Multer image uploads
- Bootstrap and custom CSS

## Project structure

```text
.
├── app.js                 # Express middleware, routes, and application rules
├── db.js                  # PostgreSQL pool configured from environment variables
├── schema.sql             # Database tables, constraints, and indexes
├── views/                 # EJS customer and admin pages
├── public/css/            # Shared visual styles
└── public/uploads/        # Runtime files; contents are excluded from Git
```

## Local setup

Requirements: Node.js 20 or newer and PostgreSQL.

1. Install dependencies.

   ```bash
   npm install
   ```

2. Create a PostgreSQL database and apply the schema.

   ```bash
   createdb moon_ground
   psql -d moon_ground -f schema.sql
   ```

3. Copy `.env.example` to `.env` and replace its development values. Generate a session secret with:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

4. Start the development server.

   ```bash
   npm run dev
   ```

5. Open `http://localhost:3000`, register an account, then promote it to admin when admin access is needed:

   ```sql
   UPDATE users SET role = 'admin' WHERE email = 'you@example.com';
   ```

The payment page reads its QR image from `PAYMENT_QR_URL`. Keep the real QR asset outside Git. If this value is empty, the page shows a configuration placeholder.

## Environment variables

The app accepts either `DATABASE_URL` or the individual `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` values. Set `DATABASE_SSL=true` when the PostgreSQL provider requires SSL.

`SESSION_SECRET` is required and must contain at least 32 characters. Set `NODE_ENV=production` behind HTTPS to enable secure session cookies.

## Validation

```bash
npm test
```

The current test command performs JavaScript syntax checks. A future iteration should add route, database-integration, and browser tests.

## Publication and privacy

- Database credentials and the session secret are loaded from environment variables.
- Uploaded payment slips and the real payment QR are intentionally excluded from Git.
- The repository contains no database dump or real customer records.
- Reservations reduce stock inside a PostgreSQL transaction to avoid overselling during concurrent requests.
- Logout and product deletion use POST requests rather than state-changing GET links.

## Prototype limitations

- Session data uses Express's in-memory store and should move to a persistent store before deployment.
- Uploaded files use local disk storage and are publicly served by URL; production needs private object storage and controlled access.
- The password-recovery flow verifies email and full name only. Production requires expiring, single-use reset tokens delivered through a verified channel.
- The application does not yet include CSRF protection, rate limiting, an approval workflow for payment slips, or comprehensive automated tests.
- A real deployment should add request validation, structured logging, monitoring, backups, and a complete payment provider integration.
