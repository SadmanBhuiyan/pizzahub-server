# PizzaHub Server

Express + MongoDB REST API for PizzaHub, a pizza ordering platform where local
vendors list pizzas, customers order them and admins keep the marketplace tidy.

The whole server lives in **one file** (`index.js`) on purpose: routes,
middleware, uploads, Stripe webhooks, admin bootstrap and the seed script all
live together so the assignment project stays easy to follow.

## Features

- Public menu browsing with search, category filters and sorting
- JWT verification against the Better Auth JWKS endpoint
- Role middleware for customers, vendors and admins
- Vendor menu management with a 3-item limit on the free plan
- ImgBB image uploads (with a local `/uploads` fallback for development)
- Customer checkout that creates one order per cart item
- Duplicate active order protection for the same item and delivery date
- Vendor accept / reject order actions and dashboard statistics
- Admin user blocking, menu approval and transaction views
- Stripe Premium subscription checkout with a verified webhook
- Seed command for demo customers, vendors, an admin and a full menu

## Tech stack

- Node.js + Express 5
- MongoDB (official `mongodb` driver)
- Better Auth JWTs verified with `jose`
- Stripe subscriptions
- Multer + ImgBB for image uploads
- `cors` and `dotenv`

## Install and run

```bash
npm install
cp .env.example .env      # then fill in the values
npm run dev               # http://localhost:8000
```

For production:

```bash
npm start
```

### Seed demo data

Start the client first (`npm run dev` in the client repo) so Better Auth can
create the demo accounts, then run:

```bash
npm run seed
```

Default accounts created by the seed:

| Role     | Email                 | Password       |
| -------- | --------------------- | -------------- |
| Admin    | admin@pizzahub.test   | Admin@1234     |
| Vendor   | slice@pizzahub.test   | Vendor@1234    |
| Vendor   | crust@pizzahub.test   | Vendor@1234    |
| Customer | eater@pizzahub.test   | Customer@1234  |

Change `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` before seeding to use your
own admin credentials. Seeding is disabled on Vercel and should be run locally.

### Stripe webhook

Register `POST /api/payments/webhook` in the Stripe dashboard (or with the
Stripe CLI) and put the signing secret in `STRIPE_WEBHOOK_SECRET`. Premium is
only activated after a verified `checkout.session.completed` event.

```bash
stripe listen --forward-to localhost:8000/api/payments/webhook
```

## Environment variables

| Name                    | Purpose                                      |
| ----------------------- | -------------------------------------------- |
| `PORT`                  | Server port (defaults to 8000)               |
| `MONGODB_URI`           | MongoDB connection string                    |
| `BETTER_AUTH_URL`       | Client URL used to fetch the JWT JWKS        |
| `CLIENT_URL`            | Client URL for CORS and Stripe redirects     |
| `SERVER_URL`            | Public URL of this API (used for uploads)    |
| `ADMIN_EMAIL`           | Email for the seeded admin account           |
| `ADMIN_PASSWORD`        | Password for the seeded admin account        |
| `STRIPE_SECRET_KEY`     | Stripe secret key                            |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret                |
| `IMGBB_API_KEY`         | ImgBB API key for menu image uploads         |

## Links

- Live API: `https://pizzahub-server.vercel.app`
- Live client: `https://pizzahub-client.vercel.app`
- Client repo: `https://github.com/tigermursa/pizzahub-client`
- Server repo: `https://github.com/tigermursa/pizzahub-server`

## API overview

| Method | Route                              | Access          |
| ------ | ---------------------------------- | --------------- |
| GET    | `/api/menu`                        | Public          |
| GET    | `/api/menu/featured`               | Public          |
| GET    | `/api/menu/:id`                    | Public          |
| GET    | `/api/profile`                     | Signed in       |
| PATCH  | `/api/profile`                     | Signed in       |
| GET    | `/api/wishlist`                    | Signed in       |
| POST   | `/api/wishlist/:itemId`            | Customer        |
| POST   | `/api/orders`                      | Customer        |
| GET    | `/api/customer/orders`             | Customer        |
| GET    | `/api/customer/overview`           | Customer        |
| PATCH  | `/api/orders/:id/cancel`           | Customer        |
| GET    | `/api/vendor/menu`                 | Vendor          |
| POST   | `/api/vendor/menu`                 | Vendor          |
| PATCH  | `/api/vendor/menu/:id`             | Vendor          |
| PATCH  | `/api/vendor/menu/:id/availability`| Vendor          |
| DELETE | `/api/vendor/menu/:id`             | Vendor          |
| GET    | `/api/vendor/orders`               | Vendor          |
| GET    | `/api/vendor/overview`             | Vendor          |
| PATCH  | `/api/orders/:id/accept`           | Vendor          |
| PATCH  | `/api/orders/:id/reject`           | Vendor          |
| GET    | `/api/admin/overview`              | Admin           |
| GET    | `/api/admin/users`                 | Admin           |
| PATCH  | `/api/admin/users/:id/block`       | Admin           |
| GET    | `/api/admin/menu`                  | Admin           |
| PATCH  | `/api/admin/menu/:id/status`       | Admin           |
| DELETE | `/api/admin/menu/:id`              | Admin           |
| GET    | `/api/admin/transactions`          | Admin           |
| POST   | `/api/payments/checkout`           | Vendor          |
| GET    | `/api/payments/status`             | Vendor          |
| POST   | `/api/payments/webhook`            | Stripe (public) |
| POST   | `/api/uploads`                     | Vendor / Admin  |
