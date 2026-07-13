const Product = require('../models/Product');

// Seeds a fixed catalog only if the products collection is empty, so
// restarting the server never duplicates data or resets stock counts that
// have already been sold down during testing. Includes one out-of-stock
// and one inactive product so those edge cases are testable immediately.
async function seedProducts() {
  const count = await Product.countDocuments();
  if (count > 0) return;

  await Product.insertMany([
    { name: 'Wireless Mouse', price: 799, stock: 5, isActive: true },
    { name: 'Mechanical Keyboard', price: 3499, stock: 3, isActive: true },
    { name: 'USB-C Hub', price: 1299, stock: 0, isActive: true },
    { name: 'Discontinued Webcam', price: 999, stock: 10, isActive: false },
    { name: '27" Monitor', price: 15999, stock: 8, isActive: true },
  ]);
  console.log('Seeded product catalog');
}

module.exports = seedProducts;
