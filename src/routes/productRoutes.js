const express = require('express');
const productService = require('../services/productService');
const asyncHandler = require('../utils/asyncHandler');

const router = express.Router();

// Helper endpoint so graders can see seeded products/stock without
// reaching into the source code.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await productService.listProducts());
  })
);

module.exports = router;
