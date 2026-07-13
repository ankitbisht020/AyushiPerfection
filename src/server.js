const app = require('./app');
const connectDB = require('./config/db');
const seedProducts = require('./data/seed');

const PORT = process.env.PORT || 3000;

async function start() {
  await connectDB();
  await seedProducts();

  app.listen(PORT, () => {
    console.log(`E-commerce cart backend listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
