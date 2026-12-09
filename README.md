# Paper & Pine

**A warm, editorial independent online bookstore built from scratch with zero third-party runtime dependencies.**

Paper & Pine is a full-stack e-commerce web application designed to capture the calm, curated feel of an independent neighborhood bookshop. Built with semantic HTML, modern CSS, vanilla JavaScript, and a lightweight Node.js server, the project demonstrates how to architect a complete storefront—complete with live search, persistent server-side shopping sessions, SQLite storage, and Stripe Checkout integration—relying exclusively on native web standards and built-in Node.js APIs.

---

## Key Features

### Storefront & Discovery
* **Editorial Design & CSS Book Art:** Features a responsive, print-inspired layout with custom CSS-illustrated book covers, hover micro-interactions, and fluid typography across desktop, tablet, and mobile viewports.
* **Live Server-Side Search:** Filters the catalog in real time by book title, author, or category via `/api/books`, using request sequencing on the client to prevent race conditions during rapid typing.
* **Accessible Native Modals:** Uses the HTML `<dialog>` element for the shopping bag and order history drawers, supporting backdrop-click dismissal, keyboard accessibility, and live screen-reader status updates.

### Persistent Shopping Bag & Sessions
* **Cookie-Backed Sessions:** Automatically issues `HttpOnly`, `SameSite=Lax` session cookies (`bookshop_session`) to persist a shopper's cart and order history across page reloads without requiring account creation.
* **Transactional Inventory & Cart Sync:** Supports adding items, dynamically calculating line totals and bag counts, and removing items with optimistic UI feedback and toast notifications.

### Stripe Checkout & Order Management
* **End-to-End Stripe Test Mode Integration:** Creates pending orders in SQLite and redirects customers to a hosted Stripe Checkout session built directly against Stripe's REST API.
* **Dual Payment Verification:** Confirms completed payments both upon redirect return (`/api/checkout/complete`) and asynchronously via a cryptographically verified Stripe webhook endpoint (`/api/stripe/webhook`) using HMAC-SHA256 signatures and timing-safe comparisons.
* **Order History:** Displays itemized past orders with timestamps, line-item pricing, and real-time payment statuses (`payment_pending`, `paid_test`, `checkout_failed`).

---

## Technical Stack

* **Frontend:** Semantic HTML5 (`<dialog>`, ARIA live regions), Custom CSS3 (Grid, Flexbox, CSS Custom Properties, responsive media queries), Vanilla JavaScript (ES6+, Fetch API, URLSearchParams).
* **Backend:** Node.js using native built-in modules (`node:http`, `node:sqlite`, `node:crypto`, `node:fs/promises`, `node:path`) and native `fetch`—requiring zero `npm` packages.
* **Database:** SQLite via Node's built-in `node:sqlite` (`DatabaseSync`), featuring foreign-key constraints, atomic transactions (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`), prepared statements, and automatic schema initialization and catalog seeding.
* **Payments:** Stripe Checkout API & Webhooks (Test Mode).

---

## Project Structure

```text
paper-and-pine/
├── index.html        # Main storefront markup, book grid, and accessible <dialog> modals
├── style.css         # Editorial theme variables, responsive layouts, and CSS book covers
├── script.js         # Client-side state management, live search, cart UI, and Stripe return handling
├── server.js         # HTTP server, REST API routes, SQLite schema/queries, and Stripe integration
└── bookshop.sqlite   # Auto-generated SQLite database (created on first server launch)
```

---

## Setup & Installation

### Prerequisites
* **Node.js v22.5.0 or higher** (required for the built-in `node:sqlite` module).
* A **Stripe account** (for retrieving a test mode secret key).

### 1. Clone the Repository
```bash
git clone [https://github.com/your-username/paper-and-pine.git](https://github.com/your-username/paper-and-pine.git)
cd paper-and-pine
```

### 2. Configure Environment Variables
Paper & Pine enforces Stripe test mode (`sk_test_...`) so no real charges can be processed during checkout. Set your environment variables in your terminal session before starting the server:

**macOS / Linux:**
```bash
export STRIPE_SECRET_KEY="sk_test_your_stripe_test_secret_key"
export STRIPE_WEBHOOK_SECRET="whsec_your_webhook_signing_secret" # Optional: required only for webhook testing
export PORT=3000                                                # Optional: defaults to 3000
export APP_BASE_URL="http://localhost:3000"                     # Optional: defaults to http://localhost:3000
```

**Windows (PowerShell):**
```powershell
$env:STRIPE_SECRET_KEY="sk_test_your_stripe_test_secret_key"
$env:STRIPE_WEBHOOK_SECRET="whsec_your_webhook_signing_secret"
```

### 3. Start the Server
```bash
node server.js
```
Upon startup, the server automatically creates `bookshop.sqlite`, initializes all relational tables, and seeds the initial book catalog. Open **`http://localhost:3000`** in your browser to explore the shop.

### 4. Testing Stripe Webhooks Locally (Optional)
If you want to test asynchronous payment fulfillment via the `/api/stripe/webhook` endpoint, forward events using the [Stripe CLI](https://stripe.com/docs/stripe-cli):
```bash
stripe listen --forward-to localhost:3000/api/stripe/webhook
```
Copy the generated `whsec_...` signing secret into your `STRIPE_WEBHOOK_SECRET` environment variable and restart the server.

---

## API Overview

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/books?q=<query>` | Searches books by title, author, or category. |
| `GET` | `/api/cart` | Retrieves the active session's cart items, item count, and total price. |
| `POST` | `/api/cart/items` | Adds a book (`{ "bookId": "..." }`) to the session's shopping bag. |
| `DELETE` | `/api/cart/items/:bookId` | Removes a specific book from the session's shopping bag. |
| `POST` | `/api/checkout/session` | Validates customer details, creates a pending order, and initializes a Stripe Checkout URL. |
| `GET` | `/api/checkout/complete` | Verifies a completed Stripe session ID and finalizes the order. |
| `POST` | `/api/stripe/webhook` | Receives and verifies signed Stripe payment events (`checkout.session.completed`). |
| `GET` | `/api/orders` | Returns itemized order history for the current session. |
