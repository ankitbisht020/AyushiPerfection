const Cart = require('../models/Cart');
const Product = require('../models/Product');
const Order = require('../models/Order');
const ApiError = require('../utils/ApiError');

/**
 * Checkout / place order.
 *
 * This is the ONLY place inventory is reduced (see README "Inventory
 * Thinking Question"). Cart additions never touch product.stock.
 *
 * Two-phase approach:
 *
 * Phase 1 (read-only revalidation): re-check every cart line against the
 * CURRENT product state (exists, active, enough stock). If ANY line
 * fails, reject the whole order (409) with an itemized `problems[]` list
 * so the client can fix everything in one round trip. Nothing is
 * mutated in this phase.
 *
 * Phase 2 (atomic commit): only reached if phase 1 passed. Decrements
 * stock for each line using a single atomic conditional update —
 * `findOneAndUpdate({_id, isActive: true, stock: {$gte: qty}}, {$inc:
 * {stock: -qty}})` — which re-checks the condition and mutates in one
 * round trip to MongoDB, so a concurrent checkout that snuck in between
 * phase 1 and phase 2 can't oversell. If any line's atomic decrement
 * loses that race, every line already decremented in this phase is
 * compensated (stock incremented back) and the order is rejected with
 * 409, itemizing which line(s) lost the race.
 *
 * Note on transactions: MongoDB multi-document ACID transactions require
 * a replica set, which a bare `mongod --dbpath ...` standalone instance
 * (the "localhost MongoDB" used for this assignment) does not provide.
 * The atomic-conditional-update + compensating-rollback pattern above is
 * the standard way to get equivalent correctness on a standalone
 * instance; if this were deployed against a replica set, phase 2 could
 * instead be wrapped in a single `session.withTransaction(...)` for true
 * all-or-nothing atomicity across the Product decrements + Order insert
 * + Cart clear.
 */
async function checkout(userId) {
  const cart = await Cart.findOne({ userId });
  if (!cart || cart.items.length === 0) {
    throw new ApiError(400, 'Cart is empty');
  }

  // Phase 1: revalidate against current product state.
  const productIds = cart.items.map((i) => i.productId);
  const products = await Product.find({ _id: productIds });
  const productsById = new Map(products.map((p) => [p._id.toString(), p]));

  const problems = [];
  for (const item of cart.items) {
    const product = productsById.get(item.productId.toString());
    if (!product) {
      problems.push({ productId: item.productId, reason: 'PRODUCT_NOT_FOUND' });
    } else if (!product.isActive) {
      problems.push({ productId: item.productId, reason: 'PRODUCT_INACTIVE' });
    } else if (product.stock < item.quantity) {
      problems.push({
        productId: item.productId,
        reason: 'INSUFFICIENT_STOCK',
        available: product.stock,
        requested: item.quantity,
      });
    }
  }

  if (problems.length > 0) {
    throw new ApiError(409, 'Some items in your cart are no longer available', {
      problems,
    });
  }

  // Phase 2: atomic commit with compensation on race loss.
  const committed = [];
  const raceLostProblems = [];

  for (const item of cart.items) {
    const product = productsById.get(item.productId.toString());
    const decremented = await Product.findOneAndUpdate(
      { _id: item.productId, isActive: true, stock: { $gte: item.quantity } },
      { $inc: { stock: -item.quantity } },
      { new: true }
    );

    if (!decremented) {
      const fresh = await Product.findById(item.productId);
      raceLostProblems.push({
        productId: item.productId,
        reason: 'INSUFFICIENT_STOCK',
        available: fresh ? fresh.stock : 0,
        requested: item.quantity,
      });
      break; // stop attempting further lines once one has failed
    }

    committed.push({
      productId: product._id,
      name: product.name,
      price: product.price,
      quantity: item.quantity,
      subtotal: round2(product.price * item.quantity),
    });
  }

  if (raceLostProblems.length > 0) {
    // Roll back every line we already decremented in this phase.
    await Promise.all(
      committed.map((c) =>
        Product.updateOne({ _id: c.productId }, { $inc: { stock: c.quantity } })
      )
    );
    throw new ApiError(
      409,
      'Stock changed while placing your order, please review your cart',
      { problems: raceLostProblems }
    );
  }

  const totalAmount = round2(committed.reduce((sum, i) => sum + i.subtotal, 0));

  const order = await Order.create({
    userId,
    items: committed,
    totalAmount,
    status: 'CONFIRMED',
  });

  cart.items = [];
  await cart.save();

  return order;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = { checkout };
