const mongoose = require('mongoose');
const Product = require('../models/Product');
const ApiError = require('../utils/ApiError');

function listProducts() {
  return Product.find().lean();
}

async function getProductOrThrow(productId) {
  if (!mongoose.Types.ObjectId.isValid(productId)) {
    throw new ApiError(404, 'Product not found', { productId });
  }
  const product = await Product.findById(productId);
  if (!product) {
    throw new ApiError(404, 'Product not found', { productId });
  }
  return product;
}

module.exports = {
  listProducts,
  getProductOrThrow,
};
