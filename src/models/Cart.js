const mongoose = require('mongoose');

const cartItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 1 },
    // Price captured at the moment this line was first added. Kept for a
    // "price changed since you added this" comparison; totals shown to the
    // user are always recomputed from the product's CURRENT price (see
    // README "Pricing decision").
    priceAtAdd: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const cartSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    items: { type: [cartItemSchema], default: [] },
  },
  {
    timestamps: true,
    // Guards concurrent modifications to the SAME user's cart (e.g. two
    // rapid-fire add-to-cart clicks): save() fails with a VersionError if
    // another request already saved a change since we read this doc, so
    // the service layer can retry against fresh data instead of silently
    // overwriting it. See cartService.mutateCart.
    optimisticConcurrency: true,
  }
);

module.exports = mongoose.model('Cart', cartSchema);
