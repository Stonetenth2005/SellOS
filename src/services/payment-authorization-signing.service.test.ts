import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type {
  signAuthorization as SignFn,
  verifyAuthorizationSignature as VerifyFn,
  AuthorizationSigningFields,
} from './payment-authorization-signing.service';

let signAuthorization: typeof SignFn;
let verifyAuthorizationSignature: typeof VerifyFn;

before(async () => {
  ({ signAuthorization, verifyAuthorizationSignature } = await import('./payment-authorization-signing.service.js'));
});

const SECRET = 'test_agent_authorization_secret';

function baseFields(): AuthorizationSigningFields {
  return {
    authorizationId: 'auth_ABC123',
    customerRef: 'cust-priya-sharma',
    agentId: 'sellos-negotiation-agent-v1',
    allowedMerchantIds: ['507f1f77bcf86cd799439012', '507f1f77bcf86cd799439013'],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: '2026-12-31T00:00:00.000Z',
  };
}

test('signAuthorization produces a signature that verifyAuthorizationSignature accepts', () => {
  const fields = baseFields();
  const signature = signAuthorization(fields, SECRET);

  assert.strictEqual(typeof signature, 'string');
  assert.ok(signature.length > 0);
  assert.strictEqual(verifyAuthorizationSignature(fields, signature, SECRET), true);
});

test('verifyAuthorizationSignature rejects a signature if any field is tampered with', () => {
  const fields = baseFields();
  const signature = signAuthorization(fields, SECRET);

  const tampered = { ...fields, maxAmount: 999999999 };
  assert.strictEqual(verifyAuthorizationSignature(tampered, signature, SECRET), false);
});

test('verifyAuthorizationSignature rejects a signature computed with a different secret', () => {
  const fields = baseFields();
  const signature = signAuthorization(fields, 'wrong_secret');

  assert.strictEqual(verifyAuthorizationSignature(fields, signature, SECRET), false);
});

test('verifyAuthorizationSignature rejects a garbage/malformed signature without throwing', () => {
  const fields = baseFields();

  assert.strictEqual(verifyAuthorizationSignature(fields, 'not-a-real-signature', SECRET), false);
  assert.strictEqual(verifyAuthorizationSignature(fields, '', SECRET), false);
});

test('allowedMerchantIds order does not affect the signature (canonically sorted)', () => {
  const fields = baseFields();
  const reordered: AuthorizationSigningFields = {
    ...fields,
    allowedMerchantIds: [...fields.allowedMerchantIds].reverse(),
  };

  const signature = signAuthorization(fields, SECRET);
  assert.strictEqual(verifyAuthorizationSignature(reordered, signature, SECRET), true);
});

test('changing the set of allowedMerchantIds invalidates the signature', () => {
  const fields = baseFields();
  const signature = signAuthorization(fields, SECRET);

  const changed = { ...fields, allowedMerchantIds: ['507f1f77bcf86cd799439099'] };
  assert.strictEqual(verifyAuthorizationSignature(changed, signature, SECRET), false);
});
