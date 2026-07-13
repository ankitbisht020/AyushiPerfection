# E-commerce Add to Cart — Backend Assignment

Node.js + Express + MongoDB (Mongoose) backend for cart management.

## Setup

Prerequisites: Node.js and a MongoDB server running locally (default
expected at `mongodb://localhost:27017`).

```bash
npm install
npm start
```

By default the app connects to `mongodb://localhost:27017/ecommerce_cart`.
Override with an environment variable if your local Mongo runs elsewhere:

```bash
MONGODB_URI="mongodb://localhost:27017/ecommerce_cart" npm start
```

Server runs on `http://localhost:3000`. On boot it connects to MongoDB and
seeds five products **only if the `products` collection is empty**
(including one out-of-stock and one inactive product, to make edge cases
testable immediately) — `GET /products` lists them with their ids.
Restarting the server does not reset stock counts already sold down
during testing; to start fully fresh, drop the database:
`mongosh ecommerce_cart --eval "db.dropDatabase()"`.

## Database schema (MongoDB / Mongoose)

Three collections, chosen to mirror how this data is actually used:

**`products`** (`src/models/Product.js`)
```
{ _id, name, price, stock, isActive, createdAt, updatedAt }
```

**`carts`** (`src/models/Cart.js`) — one document per user, cart items
embedded as a subdocument array (not a separate `cart_items` collection):
```
{
  _id, userId (unique),
  items: [{ productId (ref Product), quantity, priceAtAdd }],
  createdAt, updatedAt, __v
}
```
Why embedded, not a join collection: a cart is always read and written as
a whole (view cart, add/update/remove one line, clear all), it's owned by
exactly one user, and it's small and bounded (nobody has thousands of
cart lines) — the classic "embed when the child is always accessed
through the parent" case. This also makes per-user cart operations a
single-document update, which is what lets Mongoose's
`optimisticConcurrency` (the `__v` field) guard against concurrent
modification races without needing multi-document transactions (see
Concurrency section below).

**`orders`** (`src/models/Order.js`) — order items are also embedded, but
unlike cart items they **snapshot** `name` and `price` at purchase time
(not just a `productId` reference), since an order must stay accurate
forever even if the product is later renamed, repriced, or deleted:
```
{
  _id, userId,
  items: [{ productId, name, price, quantity, subtotal }],
  totalAmount, status ('CONFIRMED' | 'CANCELLED'),
  createdAt, updatedAt
}
```

Indexes: `carts.userId` (unique — one cart per user, and doubles as the
lookup index for every cart route) and `orders.userId` (lookup index,
not unique — a user has many orders).

## Auth (assumption)

Full auth (JWT/sessions) is out of scope. A user is identified by the
`x-user-id` header. Missing header → `401 Unauthorized`. Every cart
route requires it. This keeps per-user cart isolation demonstrable
without building a login system; swapping in real auth later only
touches `src/middleware/auth.js`.

## API

All cart/order routes require header: `x-user-id: <any-string>`

### List products
```
GET /products
```

### View cart
```
GET /cart
```
```json
{
  "userId": "u1",
  "items": [
    {
      "productId": "...",
      "name": "Wireless Mouse",
      "quantity": 2,
      "price": 799,
      "subtotal": 1598,
      "priceAtAdd": 799,
      "priceChanged": false,
      "availableStock": 5,
      "isAvailable": true,
      "issue": null
    }
  ],
  "totalItems": 1,
  "totalQuantity": 2,
  "totalAmount": 1598,
  "hasIssues": false
}
```

### Add product to cart
```
POST /cart/items
Body: { "productId": "<id>", "quantity": 2 }
```
- 404 if product doesn't exist
- 409 if product inactive / out of stock / requested (or merged) quantity exceeds stock
- 400 if quantity isn't a positive integer
- If the product is already in the cart, quantities are **merged** (no duplicate rows); the merged total is what gets validated against stock.

### Update cart item quantity
```
PATCH /cart/items/:productId
Body: { "quantity": 3 }
```
- Sets the **absolute** quantity for that line (not incremental).
- `quantity: 0` removes the item (see decision below).
- 409 if new quantity exceeds current stock.
- 404 if the item isn't in the cart.

### Remove item from cart
```
DELETE /cart/items/:productId
```
404 if the item isn't in the cart.

### Clear cart
```
DELETE /cart
```

### Checkout (place order)
```
POST /orders/checkout
```
Revalidates every cart line against **current** stock/active status.
- If every line is still valid → decrements stock, creates the order, clears the cart, returns `201` with the order.
- If **any** line is invalid → rejects the whole request with `409` and a `problems[]` array describing exactly which lines failed and why (stale stock, inactive, not found). Nothing is decremented (all-or-nothing).

## curl examples

```bash
# list products, grab an id
curl -s localhost:3000/products | jq

MOUSE_ID=$(curl -s localhost:3000/products | jq -r '.[] | select(.name=="Wireless Mouse") | .id')

# add to cart
curl -s -X POST localhost:3000/cart/items \
  -H 'Content-Type: application/json' -H 'x-user-id: alice' \
  -d "{\"productId\":\"$MOUSE_ID\",\"quantity\":3}"

# view cart
curl -s localhost:3000/cart -H 'x-user-id: alice'

# update quantity
curl -s -X PATCH localhost:3000/cart/items/$MOUSE_ID \
  -H 'Content-Type: application/json' -H 'x-user-id: alice' \
  -d '{"quantity":5}'

# remove item
curl -s -X DELETE localhost:3000/cart/items/$MOUSE_ID -H 'x-user-id: alice'

# clear cart
curl -s -X DELETE localhost:3000/cart -H 'x-user-id: alice'

# checkout
curl -s -X POST localhost:3000/orders/checkout -H 'x-user-id: alice'
```

## Design decisions

### 1. Inventory Thinking Question — when should stock be reduced?

**Chosen answer: B/C — at order placement, gated by a final revalidation
(and reduced again at payment confirmation if a separate async payment
step exists).** Not A.

- Adding to cart only expresses *interest*, not a reservation — reducing
  stock there would let an idle cart starve other buyers of inventory
  that isn't actually being bought (the classic "abandoned cart locks
  the warehouse" problem).
- Cart operations only **validate** against current stock; they never
  mutate `product.stock`.
- `POST /orders/checkout` re-checks every line against **live** stock
  (because time has passed since add-to-cart) and only then decrements
  it, atomically with order creation. If checkout fails, nothing is
  decremented.
- If a real payment gateway were involved, I'd split this into "place
  order (status = PENDING_PAYMENT, stock optimistically reserved with a
  short TTL)" → "payment succeeds (status = CONFIRMED)" / "payment fails
  or times out (release reservation)". That's a reasonable extension but
  out of scope for "bare minimum"; the current implementation reduces
  stock at order placement, which satisfies the assignment's core
  requirement (cart never touches inventory).

### 2. Pricing — live price vs. price-at-add

The cart **stores** `priceAtAdd` (captured when the item was added) but
**displays totals using the current live product price**, and flags
`priceChanged: true` per line when the two differ.

Why: the cart total should reflect what the user will actually be
charged at checkout, not a stale number — showing an outdated total and
then surprising the user at checkout is worse than showing the live
price with a visible "price changed" flag. Keeping `priceAtAdd` around
costs nothing and gives a clean signal for that flag (and would let a
future UI show "price dropped since you added this!"). Checkout itself
always uses the live price at the time of order creation, since that's
the authoritative number regardless of what the cart displayed.

### 3. Quantity update: `0` → remove vs. reject

`PATCH /cart/items/:id` with `quantity: 0` is treated as **removing the
item**, rather than rejected.

Why: from a REST/UX standpoint, "set quantity to zero" and "I don't want
this in my cart anymore" are the same user intent — most storefronts
(e.g. Amazon) implement the quantity stepper this way, and rejecting it
would just push the client to immediately call `DELETE` anyway. Negative
quantities are still rejected (`400`) since they have no sensible
meaning. The explicit `DELETE /cart/items/:id` route still exists for
clients that prefer to model removal separately.

### 4. Duplicate product handling

Adding the same product twice never creates a second cart row. The
existing line's quantity and the new quantity are **summed first**, and
*that merged total* is what gets validated against stock — matching the
assignment's example exactly (3 in cart + 4 more = 7 requested → reject
if stock is 5, even though 4 alone would be under 5).

### 5. Checkout is all-or-nothing

If a cart has 3 items and only 1 has a stock problem, checkout rejects
the **whole** order (409, with a `problems[]` list identifying every bad
line) rather than partially fulfilling it. This avoids surprising the
user with a partially-shipped order and mirrors typical checkout UX
("please review your cart") — the client can show all problems at once
instead of retrying one item at a time. Nothing is decremented unless
every line passes.

### 6. Concurrency

Data now lives in MongoDB, accessed over real I/O (`await`), so requests
genuinely interleave — there is no single-threaded shortcut here. Two
mechanisms handle this:

**Stock decrement at checkout** (`src/services/orderService.js`): after
a read-only revalidation pass, each line is committed with a single
atomic conditional update —
`Product.findOneAndUpdate({ _id, isActive: true, stock: { $gte: qty } }, { $inc: { stock: -qty } })` —
which checks-and-mutates in one round trip to MongoDB. If a concurrent
checkout snuck in between the revalidation pass and this update and took
the last unit, this call simply returns `null` for that line; any lines
already decremented earlier in the same checkout are compensated (stock
incremented back) and the whole order is rejected with `409`. This
reproduces the assignment's example exactly: User A and User B both cart
the last 5 units, User B's checkout runs the atomic decrement first and
wins, User A's checkout then fails the atomic decrement (stock is
already 0) and is rejected — verified live, see test output below.

**Cart mutation** (`src/services/cartService.js`): the `Cart` schema
uses Mongoose's `optimisticConcurrency` (backed by the `__v` version
key). Two near-simultaneous requests against the *same user's* cart
(e.g. a double-clicked "add to cart") race to `save()`; the loser's
save fails with a `VersionError` because the version it read is stale,
and `mutateCart()` catches that and retries with a fresh read (up to 5
attempts) instead of silently overwriting the winner's change.

**Why not multi-document transactions:** MongoDB transactions require a
replica set. A bare standalone `mongod` (the simplest "local MongoDB"
setup, and what this assignment assumes) doesn't support them. The
atomic-conditional-update + compensating-rollback pattern above gets
equivalent correctness for this use case on a standalone instance. If
deployed against a replica set, checkout's phase 2 could instead wrap
the Product decrements + Order insert + Cart clear in one
`session.withTransaction(...)` for true all-or-nothing atomicity — noted
as a possible improvement below.

## Edge cases handled

| Case | Behavior |
|---|---|
| Product not found | `404` on add / checkout |
| Product inactive | `409` on add / update / checkout |
| Product out of stock | `409` on add |
| Requested qty exceeds stock | `409`, message states available count |
| Same product added twice | Merged into one line, merged qty validated |
| Cart item not found | `404` on update / remove |
| Empty cart | `GET /cart` returns empty `items: []`; checkout on empty cart → `400` |
| Unauthorized user | `401` if `x-user-id` header missing |
| Price changed after add | Cart shows live price + `priceChanged: true` flag |
| Stock changed after add | Cart shows `issue: "INSUFFICIENT_STOCK"` / `OUT_OF_STOCK`; checkout revalidates and rejects if still bad |
| Concurrent add/checkout requests | Safe — see Concurrency section |
| Stale/unavailable products at checkout | Checkout revalidates every line; rejects with itemized `problems[]` if any fail, decrements nothing |

## Assumptions

- No real authentication system — `x-user-id` header stands in for a logged-in user.
- MongoDB runs standalone (not a replica set), so multi-document ACID transactions aren't available — see Concurrency section for how correctness is still guaranteed.
- Products persist across restarts; only seeded once (when the collection is empty), so repeated `npm start` runs don't reset stock or duplicate the catalog.
- One cart per user (no multi-cart / saved-for-later concept).
- No guest cart, coupons, or cart expiry — out of scope for "bare minimum" (listed as bonus items in the brief).
- "Update quantity" is absolute (`PATCH { quantity: N }` sets it to `N`), not incremental — incrementing is what `POST /cart/items` (add) already does.
- Order placement (`POST /orders/checkout`) is treated as the confirmation point that reduces stock; no separate async payment step is modeled.

## Possible future improvements (not implemented — bare minimum scope)

- Deploy MongoDB as a replica set and wrap checkout's Product/Order/Cart writes in a single `session.withTransaction(...)` instead of the compensating-rollback pattern.
- Guest cart (session-based) merging into user cart on login.
- Cart expiry / TTL for abandoned carts.
- Coupon/discount support in cart total calculation.
- Unit tests (Jest/Vitest) for service-layer business rules.
- Order status lifecycle (`PENDING_PAYMENT` → `CONFIRMED`/`CANCELLED`) for real payment integration.
