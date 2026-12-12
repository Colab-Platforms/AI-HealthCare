// Shareholders never get the Shopify card offer (30 days per item); everyone
// else must go through the Shopify offer exactly as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const Shareholder = require('../models/Shareholder');
const ShopifyPurchase = require('../models/ShopifyPurchase');
const { _internal, OfferError } = require('../services/shopifyOfferService');

const { claimAndGrant } = _internal;
const user = { _id: new mongoose.Types.ObjectId(), subscription: { plan: 'free' } };
const purchase = {
    _id: new mongoose.Types.ObjectId(),
    orderName: 'TAKE1',
    lineItems: [{ productId: '111', sku: 'BER', quantity: 2 }],
    refundLines: [],
};

test('shareholder: Shopify offer refused before anything is claimed', async (t) => {
    t.mock.method(Shareholder, 'exists', async () => ({ _id: 'x' }));
    const claim = t.mock.method(ShopifyPurchase, 'findOneAndUpdate', async () => null);

    await assert.rejects(
        claimAndGrant(purchase, user, 'redeem'),
        (err) => err instanceof OfferError && err.code === 'SHAREHOLDER_OFFER_ACTIVE' && err.status === 409,
    );
    assert.equal(claim.mock.callCount(), 0, 'the order must stay unclaimed');
});

test('non-shareholder: Shopify offer goes on to claim the order as before', async (t) => {
    const exists = t.mock.method(Shareholder, 'exists', async () => null);
    const claim = t.mock.method(ShopifyPurchase, 'findOneAndUpdate', async () => null);
    // Claim lost (null) -> existing "already used" path, proving the old code ran.
    t.mock.method(ShopifyPurchase, 'findById', () => ({ lean: async () => ({ redeemedBy: new mongoose.Types.ObjectId() }) }));

    await assert.rejects(
        claimAndGrant(purchase, user, 'redeem'),
        (err) => err instanceof OfferError && err.code === 'ORDER_ALREADY_USED',
    );
    assert.equal(exists.mock.calls[0].arguments[0]['takePlus.userId'], user._id);
    assert.equal(claim.mock.callCount(), 1, 'old claim logic must run for non-shareholders');
});
