const Cart = require('../models/Cart');
const Product = require('../models/Product');
const { getProductOrThrow } = require('./productService');
const ApiError = require('../utils/ApiError');

function assertValidQuantity(quantity) {
  if (
    typeof quantity !== 'number' ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    throw new ApiError(400, 'quantity must be a positive integer');
  }
}

function assertProductPurchasable(product, requestedFinalQuantity) {
  if (!product.isActive) {
    throw new ApiError(409, `Product "${product.name}" is not available`, {
      productId: product.id,
    });
  }
  if (product.stock <= 0) {
    throw new ApiError(409, `Product "${product.name}" is out of stock`, {
      productId: product.id,
    });
  }
  if (requestedFinalQuantity > product.stock) {
    throw new ApiError(
      409,
      `Only ${product.stock} unit(s) of "${product.name}" available, cannot satisfy quantity ${requestedFinalQuantity}`,
      { productId: product.id, available: product.stock, requested: requestedFinalQuantity }
    );
  }
}

async function getOrCreateCart(userId) {
  let cart = await Cart.findOne({ userId });
  if (cart) return cart;

  try {
    return await new Cart({ userId, items: [] }).save();
  } catch (err) {
    // Two concurrent first-time requests for the same brand-new user can
    // both race past the findOne above and try to create the cart; the
    // unique index on userId makes exactly one of them win (E11000 on the
    // loser), so the loser just re-reads the winner's document.
    if (err.code === 11000) {
      return Cart.findOne({ userId });
    }
    throw err;
  }
}

/**
 * Re-reads the cart, runs `mutator` against it, and saves.
 * Cart uses Mongoose optimistic concurrency (see model), so if another
 * request modified the same cart between our read and our save, `save()`
 * throws a VersionError and we retry with a fresh read instead of
 * silently overwriting the other request's change. Business-rule
 * failures thrown by `mutator` (ApiError) are NOT retried — they
 * propagate immediately.
 */
async function mutateCart(userId, mutator) {
  const MAX_ATTEMPTS = 5;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const cart = await getOrCreateCart(userId);
    await mutator(cart);
    try {
      await cart.save();
      return cart;
    } catch (err) {
      if (err.name === 'VersionError' && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
  throw new ApiError(409, 'Cart is being updated by another request, please retry');
}

/**
 * Add a product to the user's cart.
 * - Validates product exists / is active / quantity is valid.
 * - If the product is already in the cart, quantities are merged
 *   (no duplicate rows) and the MERGED quantity is validated against stock.
 * - Never mutates product.stock — cart only reflects intent.
 */
async function addToCart(userId, productId, quantity) {
  assertValidQuantity(quantity);

  await mutateCart(userId, async (cart) => {
    const product = await getProductOrThrow(productId); // fresh read every attempt
    const existingItem = cart.items.find((i) => i.productId.toString() === productId);
    const finalQuantity = (existingItem ? existingItem.quantity : 0) + quantity;

    assertProductPurchasable(product, finalQuantity);

    if (existingItem) {
      existingItem.quantity = finalQuantity;
      // priceAtAdd intentionally left untouched (see README pricing decision).
    } else {
      cart.items.push({ productId, quantity, priceAtAdd: product.price });
    }
  });

  return buildCartView(userId);
}

/**
 * Sets a cart item to an absolute quantity (PATCH semantics).
 * quantity === 0 is treated as "remove item" (see README for reasoning).
 */
async function updateQuantity(userId, productId, quantity) {
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 0) {
    throw new ApiError(400, 'quantity must be a non-negative integer');
  }

  await mutateCart(userId, async (cart) => {
    const item = cart.items.find((i) => i.productId.toString() === productId);
    if (!item) {
      throw new ApiError(404, 'Cart item not found', { productId });
    }

    if (quantity === 0) {
      cart.items = cart.items.filter((i) => i.productId.toString() !== productId);
      return;
    }

    const product = await getProductOrThrow(productId);
    assertProductPurchasable(product, quantity);
    item.quantity = quantity;
  });

  return buildCartView(userId);
}

async function removeItem(userId, productId) {
  await mutateCart(userId, async (cart) => {
    const exists = cart.items.some((i) => i.productId.toString() === productId);
    if (!exists) {
      throw new ApiError(404, 'Cart item not found', { productId });
    }
    cart.items = cart.items.filter((i) => i.productId.toString() !== productId);
  });

  return buildCartView(userId);
}

async function clearCart(userId) {
  await mutateCart(userId, async (cart) => {
    cart.items = [];
  });

  return buildCartView(userId);
}

/**
 * Builds the cart response using LIVE product price/stock (see README
 * "Pricing decision"). Flags are added per line so a client can warn the
 * user about price/stock drift without the server silently mutating the
 * cart on a read. Read-only: does not create a cart document as a
 * side effect if the user has never added anything.
 */
async function buildCartView(userId) {
  const cart = await Cart.findOne({ userId }).lean();
  const rawItems = cart ? cart.items : [];

  const products = await Product.find({
    _id: rawItems.map((i) => i.productId),
  }).lean();
  const productsById = new Map(products.map((p) => [p._id.toString(), p]));

  const items = rawItems.map((item) => {
    const product = productsById.get(item.productId.toString());

    if (!product) {
      // Product was deleted entirely from the catalog after being added.
      return {
        productId: item.productId,
        name: '(product no longer exists)',
        quantity: item.quantity,
        price: null,
        subtotal: 0,
        priceAtAdd: item.priceAtAdd,
        isAvailable: false,
        issue: 'PRODUCT_DELETED',
      };
    }

    const isAvailable = product.isActive && product.stock >= item.quantity;
    let issue = null;
    if (!product.isActive) issue = 'PRODUCT_INACTIVE';
    else if (product.stock <= 0) issue = 'OUT_OF_STOCK';
    else if (product.stock < item.quantity) issue = 'INSUFFICIENT_STOCK';

    return {
      productId: product._id,
      name: product.name,
      quantity: item.quantity,
      price: product.price,
      subtotal: round2(product.price * item.quantity),
      priceAtAdd: item.priceAtAdd,
      priceChanged: item.priceAtAdd !== product.price,
      availableStock: product.stock,
      isAvailable,
      issue,
    };
  });

  const totalAmount = round2(items.reduce((sum, i) => sum + i.subtotal, 0));
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);

  return {
    userId,
    items,
    totalItems: items.length,
    totalQuantity,
    totalAmount,
    hasIssues: items.some((i) => !i.isAvailable),
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = {
  addToCart,
  updateQuantity,
  removeItem,
  clearCart,
  buildCartView,
};
