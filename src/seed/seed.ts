import { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../config';
import { logger } from '../utils/logger';
import { Merchant, Product, Customer, MerchantPolicy, Offer, Order, type ProductAttrs } from '../models';
import { findBestMatchingProduct } from '../services/catalog-search.service';
import {
  MERCHANT_CATALOG_SEEDS,
  MerchantCatalogSeed,
  PRODUCT_SEEDS,
  CUSTOMER_SEEDS,
  HISTORICAL_ORDER_SEEDS,
  DEMO_CUSTOMER_REF,
  RECOMMENDED_DEMO_PROMPTS,
} from './seed-data';

async function seedMerchant(seed: MerchantCatalogSeed['merchant']) {
  const merchant = await Merchant.findOneAndUpdate(
    { merchantCode: seed.merchantCode },
    { $set: seed },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  logger.info(`Merchant ready: ${merchant.name} (${merchant._id.toString()})`);
  return merchant;
}

async function seedMerchantPolicy(merchantId: Types.ObjectId, seed: MerchantCatalogSeed['policy']) {
  const policy = await MerchantPolicy.findOneAndUpdate(
    { merchantId, isActive: true },
    { $set: { merchantId, ...seed } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  logger.info(`MerchantPolicy ready: ${policy._id.toString()}`);
  return policy;
}

async function seedProducts(merchantId: Types.ObjectId, seeds: MerchantCatalogSeed['products']): Promise<Map<string, Types.ObjectId>> {
  const skuToId = new Map<string, Types.ObjectId>();

  for (const seed of seeds) {
    const doc: Omit<ProductAttrs, 'complementaryProducts' | 'substituteProducts'> = {
      merchantId,
      sku: seed.sku,
      name: seed.name,
      description: seed.description,
      category: seed.category,
      attributes: seed.attributes,
      price: seed.price,
      cost: seed.cost,
      inventory: seed.inventory,
      isActive: seed.isActive,
    };

    const product = await Product.findOneAndUpdate(
      { merchantId, sku: seed.sku },
      { $set: doc },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    skuToId.set(seed.sku, product._id as Types.ObjectId);
  }

  logger.info(`Products ready: ${skuToId.size}`);
  return skuToId;
}

async function resolveProductRelationships(seeds: MerchantCatalogSeed['products'], skuToId: Map<string, Types.ObjectId>): Promise<void> {
  for (const seed of seeds) {
    const productId = skuToId.get(seed.sku);
    if (!productId) {
      throw new Error(`Product not found for SKU ${seed.sku} while resolving relationships`);
    }

    const complementaryProducts = seed.complementarySkus.map((sku) => {
      const id = skuToId.get(sku);
      if (!id) {
        throw new Error(`Complementary SKU ${sku} referenced by ${seed.sku} was not seeded`);
      }
      return id;
    });

    const substituteProducts = seed.substituteSkus.map((sku) => {
      const id = skuToId.get(sku);
      if (!id) {
        throw new Error(`Substitute SKU ${sku} referenced by ${seed.sku} was not seeded`);
      }
      return id;
    });

    await Product.updateOne({ _id: productId }, { $set: { complementaryProducts, substituteProducts } });
  }

  logger.info('Product relationships resolved');
}

async function seedCustomers(merchantId: Types.ObjectId): Promise<Map<string, Types.ObjectId>> {
  const refToId = new Map<string, Types.ObjectId>();

  for (const seed of CUSTOMER_SEEDS) {
    const customer = await Customer.findOneAndUpdate(
      { merchantId, customerRef: seed.customerRef },
      { $set: { merchantId, customerRef: seed.customerRef, displayName: seed.displayName } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    refToId.set(seed.customerRef, customer._id as Types.ObjectId);
  }

  logger.info(`Customers ready: ${refToId.size}`);
  return refToId;
}

async function seedHistoricalOffersAndOrders(
  merchantId: Types.ObjectId,
  policyId: Types.ObjectId,
  skuToId: Map<string, Types.ObjectId>,
  customerRefToId: Map<string, Types.ObjectId>,
): Promise<{ created: number; skipped: number }> {
  let created = 0;
  let skipped = 0;

  for (const seed of HISTORICAL_ORDER_SEEDS) {
    const existingOrder = await Order.findOne({ 'razorpay.orderId': seed.seedKey });
    if (existingOrder) {
      skipped += 1;
      continue;
    }

    const customerId = customerRefToId.get(seed.customerRef);
    if (!customerId) {
      throw new Error(`Customer ref ${seed.customerRef} not found for historical order ${seed.seedKey}`);
    }

    const lineItems = seed.items.map((item) => {
      const product = PRODUCT_SEEDS.find((p) => p.sku === item.sku);
      if (!product) {
        throw new Error(`SKU ${item.sku} not found in PRODUCT_SEEDS for historical order ${seed.seedKey}`);
      }
      const productId = skuToId.get(item.sku);
      if (!productId) {
        throw new Error(`Product id for SKU ${item.sku} not resolved for historical order ${seed.seedKey}`);
      }

      return {
        productId,
        name: product.name,
        quantity: item.quantity,
        unitPrice: item.unitPriceOverride ?? product.price,
        unitCost: item.unitCostOverride ?? product.cost,
      };
    });

    const originalAmount = lineItems.reduce((sum, li) => sum + li.unitPrice * li.quantity, 0);
    const discountAmount = Math.round((originalAmount * seed.discountPercentage) / 100);
    const finalAmount = originalAmount - discountAmount;
    const totalCost = lineItems.reduce((sum, li) => sum + li.unitCost * li.quantity, 0);
    const expectedMarginAmount = finalAmount - totalCost;
    const expectedMarginPercent = finalAmount === 0 ? 0 : (expectedMarginAmount / finalAmount) * 100;

    const createdAt = new Date(seed.createdAt);

    const offer = new Offer({
      merchantId,
      customerId,
      policyId,
      strategy: seed.strategy,
      lineItems,
      originalAmount,
      discountAmount,
      finalAmount,
      expectedMarginAmount,
      expectedMarginPercent,
      explanation: seed.explanation,
      policyValidation: { passed: true, violations: [], checkedAt: createdAt },
      status: 'ACCEPTED',
      createdAt,
      updatedAt: createdAt,
    });
    await offer.save({ timestamps: false });

    const order = new Order({
      merchantId,
      customerId,
      offerId: offer._id,
      lineItems,
      amount: finalAmount,
      currency: 'INR',
      orderStatus: seed.orderStatus,
      paymentStatus: seed.paymentStatus,
      razorpay: { orderId: seed.seedKey, paymentId: seed.seedKey.replace('seed-order-', 'seed-payment-') },
      createdAt,
      updatedAt: createdAt,
    });
    await order.save({ timestamps: false });

    created += 1;
  }

  logger.info(`Historical offers/orders: ${created} created, ${skipped} already present`);
  return { created, skipped };
}

async function recomputeCustomerStats(merchantId: Types.ObjectId, customerRefToId: Map<string, Types.ObjectId>): Promise<void> {
  for (const [, customerId] of customerRefToId) {
    const [agg] = await Order.aggregate<{
      _id: null;
      totalOrders: number;
      totalSpend: number;
      firstOrderAt: Date;
      lastOrderAt: Date;
    }>([
      { $match: { merchantId, customerId } },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalSpend: { $sum: '$amount' },
          firstOrderAt: { $min: '$createdAt' },
          lastOrderAt: { $max: '$createdAt' },
        },
      },
    ]);

    if (!agg) {
      continue;
    }

    await Customer.updateOne(
      { _id: customerId },
      {
        $set: {
          stats: {
            totalOrders: agg.totalOrders,
            totalSpend: agg.totalSpend,
            firstOrderAt: agg.firstOrderAt,
            lastOrderAt: agg.lastOrderAt,
          },
        },
      },
    );
  }

  logger.info('Customer stats recomputed from historical orders');
}

/**
 * Read-only proof, using the EXISTING (unmodified) catalog-search service —
 * never a new matching mechanism — that Merchant A's and Merchant B's
 * identically-named "SoundMax Wireless Headphones" never cross-resolve.
 * Throws (failing the seed run loudly) if isolation is ever violated.
 */
async function verifyTenantIsolation(merchantAId: Types.ObjectId, merchantBId: Types.ObjectId): Promise<void> {
  const query = { query: 'SoundMax Wireless Headphones', maxBudget: 500000, quantity: 1, preferences: [] };

  const fromA = await findBestMatchingProduct({ merchantId: merchantAId, ...query });
  const fromB = await findBestMatchingProduct({ merchantId: merchantBId, ...query });

  if (!fromA || !fromB) {
    throw new Error('Tenant isolation check failed: expected both merchants to have a matching "SoundMax Wireless Headphones" product.');
  }
  if (fromA.productId.equals(fromB.productId)) {
    throw new Error('Tenant isolation VIOLATED: the same product id resolved for two different merchants.');
  }
  if (fromA.price === fromB.price) {
    throw new Error('Tenant isolation check inconclusive: both merchants priced this product identically — seed data should differ.');
  }

  logger.info(
    `Tenant isolation verified: Merchant A resolves "${fromA.name}" at ₹${(fromA.price / 100).toFixed(2)} ` +
      `(${fromA.productId.toString()}); Merchant B resolves a DIFFERENT product at ₹${(fromB.price / 100).toFixed(2)} ` +
      `(${fromB.productId.toString()}).`,
  );
}

function printRecommendedPrompts(): void {
  logger.info('--- Recommended natural-language demo prompts (run against DEMO_MERCHANT_ID = Merchant A) ---');
  for (const entry of RECOMMENDED_DEMO_PROMPTS) {
    logger.info(`${entry.label}: "${entry.prompt}"`);
    if (entry.note) {
      logger.info(`  note: ${entry.note}`);
    }
  }
}

async function main(): Promise<void> {
  await connectDatabase();

  const merchantIds: Types.ObjectId[] = [];
  let demoMerchantId: Types.ObjectId | undefined;
  let demoPolicyId: Types.ObjectId | undefined;
  let demoSkuToId: Map<string, Types.ObjectId> | undefined;

  for (const catalog of MERCHANT_CATALOG_SEEDS) {
    const merchant = await seedMerchant(catalog.merchant);
    const merchantId = merchant._id as Types.ObjectId;
    merchantIds.push(merchantId);

    const policy = await seedMerchantPolicy(merchantId, catalog.policy);
    const skuToId = await seedProducts(merchantId, catalog.products);
    await resolveProductRelationships(catalog.products, skuToId);

    if (catalog === MERCHANT_CATALOG_SEEDS[0]) {
      demoMerchantId = merchantId;
      demoPolicyId = policy._id as Types.ObjectId;
      demoSkuToId = skuToId;
    }
  }

  if (!demoMerchantId || !demoPolicyId || !demoSkuToId) {
    throw new Error('MERCHANT_CATALOG_SEEDS must contain at least one merchant (the primary/demo merchant).');
  }

  // Customers, historical orders, and stats are scoped to the primary demo
  // merchant only — Merchant B exists purely to prove tenant isolation.
  const customerRefToId = await seedCustomers(demoMerchantId);
  await seedHistoricalOffersAndOrders(demoMerchantId, demoPolicyId, demoSkuToId, customerRefToId);
  await recomputeCustomerStats(demoMerchantId, customerRefToId);

  if (merchantIds.length >= 2) {
    await verifyTenantIsolation(merchantIds[0], merchantIds[1]);
  }

  const demoCustomerId = customerRefToId.get(DEMO_CUSTOMER_REF);

  logger.info('--- Seed summary ---');
  logger.info(`Merchant A ID (DEMO_MERCHANT_ID): ${merchantIds[0].toString()}`);
  if (merchantIds[1]) {
    logger.info(`Merchant B ID (tenant-isolation only, not DEMO_MERCHANT_ID): ${merchantIds[1].toString()}`);
  }
  logger.info(`Demo Customer ID (${DEMO_CUSTOMER_REF}): ${demoCustomerId?.toString() ?? 'NOT FOUND'}`);
  for (const [sku, id] of demoSkuToId) {
    logger.info(`  Product ${sku} -> ${id.toString()}`);
  }

  printRecommendedPrompts();

  logger.info('Seed complete');
}

main()
  .catch((error) => {
    logger.error('Seed failed', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void disconnectDatabase();
  });
