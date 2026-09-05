import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { recordAuditEvent as RecordAuditEventFn } from './audit-log.service';
import type { AuditEvent as AuditEventModel } from '../models/audit-event.model';

let recordAuditEvent: typeof RecordAuditEventFn;
let AuditEvent: typeof AuditEventModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('audit-log-service');

  ({ recordAuditEvent } = await import('./audit-log.service.js'));
  ({ AuditEvent } = await import('../models/audit-event.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

test('recordAuditEvent persists a fully-populated event', async () => {
  const merchantId = new Types.ObjectId();
  const orderId = new Types.ObjectId();
  const offerId = new Types.ObjectId();
  const customerId = new Types.ObjectId();

  await recordAuditEvent({
    merchantId,
    orderId,
    offerId,
    customerId,
    eventType: 'OFFER_CREATED',
    actor: { type: 'SYSTEM' },
    summary: 'Offer created for a test.',
    decision: 'DIRECT',
    policyResult: { passed: true, violations: [] },
    metadata: { finalAmount: 100000 },
  });

  const stored = await AuditEvent.findOne({ merchantId });
  assert.ok(stored);
  assert.strictEqual(stored?.orderId?.toString(), orderId.toString());
  assert.strictEqual(stored?.offerId?.toString(), offerId.toString());
  assert.strictEqual(stored?.customerId?.toString(), customerId.toString());
  assert.strictEqual(stored?.eventType, 'OFFER_CREATED');
  assert.strictEqual(stored?.actor.type, 'SYSTEM');
  assert.strictEqual(stored?.summary, 'Offer created for a test.');
  assert.strictEqual(stored?.decision, 'DIRECT');
  assert.strictEqual(stored?.policyResult?.passed, true);
  assert.deepStrictEqual(stored?.metadata, { finalAmount: 100000 });
});

test('recordAuditEvent works with only the required fields', async () => {
  const merchantId = new Types.ObjectId();

  await recordAuditEvent({
    merchantId,
    eventType: 'INTENT_RECEIVED',
    actor: { type: 'CUSTOMER' },
    summary: 'Customer intent received.',
  });

  const stored = await AuditEvent.findOne({ merchantId, eventType: 'INTENT_RECEIVED' });
  assert.ok(stored);
  assert.strictEqual(stored?.orderId, undefined);
  assert.deepStrictEqual(stored?.metadata, {});
});
