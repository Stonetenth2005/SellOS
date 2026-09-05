import mongoose from 'mongoose';

/**
 * Connects to a real local MongoDB using a scratch database unique to this
 * test file's process — matching razorpay-webhook.middleware.test.ts's
 * pattern of setting env vars before importing modules that read them
 * eagerly (env.config.ts). Each *.test.ts file runs in its own node:test
 * child process, so `process.pid` alone is enough to avoid collisions
 * between test files or with a concurrent run of the same suite.
 */
export async function connectTestDatabase(suffix: string): Promise<void> {
  process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/sellos-test-${suffix}-${process.pid}`;
  process.env.RAZORPAY_WEBHOOK_SECRET ??= 'whsec_test_secret_for_webhook_tests';

  const { connectDatabase } = await import('../../config/database.js');
  await connectDatabase();
}

export async function disconnectTestDatabase(): Promise<void> {
  await mongoose.connection.dropDatabase();
  const { disconnectDatabase } = await import('../../config/database.js');
  await disconnectDatabase();
}
