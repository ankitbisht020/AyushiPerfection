const express = require('express');
const cartService = require('../services/cartService');
const requireUser = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');

const router = express.Router();

router.use(requireUser);

// View current user's cart
router.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await cartService.buildCartView(req.userId));
  })
);

// Add product to cart (merges into existing line if already present)
router.post(
  '/items',
  asyncHandler(async (req, res) => {
    const { productId, quantity } = req.body;
    if (!productId) {
      return res.status(400).json({ error: 'productId is required' });
    }
    const cart = await cartService.addToCart(req.userId, productId, quantity);
    res.status(201).json(cart);
  })
);

// Update quantity of an existing cart item (absolute value)
router.patch(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const { quantity } = req.body;
    const cart = await cartService.updateQuantity(req.userId, req.params.productId, quantity);
    res.json(cart);
  })
);

// Remove a single item from the cart
router.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const cart = await cartService.removeItem(req.userId, req.params.productId);
    res.json(cart);
  })
);

// Clear the entire cart
router.delete(
  '/',
  asyncHandler(async (req, res) => {
    const cart = await cartService.clearCart(req.userId);
    res.json(cart);
  })
);

module.exports = router;
