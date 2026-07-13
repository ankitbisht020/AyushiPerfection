const express = require('express');
const orderService = require('../services/orderService');
const requireUser = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');

const router = express.Router();

router.use(requireUser);

// Checkout: revalidate stock and place order (reduces inventory)
router.post(
  '/checkout',
  asyncHandler(async (req, res) => {
    const order = await orderService.checkout(req.userId);
    res.status(201).json(order);
  })
);

module.exports = router;
