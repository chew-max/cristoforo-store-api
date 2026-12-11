import { it, expect, vi, beforeAll, afterEach } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext, applyD1Migrations } from 'cloudflare:test';
import worker from '../src';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
afterEach(() => vi.restoreAllMocks());
const testEnv = { ...env, APP_ENV: 'sandbox', PAYMENT_ENV: 'sandbox' };

async function seed(status = 'PENDING') {
  const reference = 'order-' + crypto.randomUUID();
  const token = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO orders (order_reference,email,subtotal,total,currency,payment_status,customer_status_token) VALUES (?,?,?,?,?,?,?)').bind(reference,'test@example.com',2500,2500,'USD',status,token).run();
  return { reference, token };
}

async function recover(token) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request('http://example.com/api/checkout/recover', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statusToken: token }) }), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  return { status: response.status, body: await response.json() };
}

function mockProvider(transactions, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.includes('/accesstoken')) return Response.json({ token: 'test-token' });
    if (url.includes('/transactions?')) return Response.json({ total_record_count: transactions.length, transactions }, { status });
    throw new Error('Unexpected provider request');
  });
}

it.each([null, 'short', 'unknown-private-status-token-123456789'])('rejects invalid or unknown token %s', async token => {
  const spy = mockProvider([]);
  expect(await recover(token)).toEqual({ status: 404, body: { action: 'ORDER_NOT_FOUND' } });
  expect(spy).not.toHaveBeenCalled();
});

it.each(['PAID', 'FAILED'])('returns existing terminal status %s', async status => {
  const order = await seed(status);
  const spy = mockProvider([]);
  expect(await recover(order.token)).toEqual({ status: 200, body: { action: status, orderReference: order.reference } });
  expect(spy).not.toHaveBeenCalled();
});

it.each([['empty',2500,200,'PENDING'],['captured',2500,200,'PAID'],['wrong amount',2499,200,'UNVERIFIED'],['provider failure',2500,500,'UNVERIFIED']])('handles %s recovery', async (scenario, amount, status, expected) => {
  const order = await seed();
  const transaction = { id: 'TRN_RECOVERY_TEST_001', reference: order.reference, amount, currency: 'USD', status: 'CAPTURED' };
  mockProvider(scenario === 'empty' ? [] : [transaction], status);
  expect(await recover(order.token)).toEqual({ status: 200, body: { action: expected, orderReference: order.reference } });
  if (expected === 'PAID') expect((await recover(order.token)).body.action).toBe('PAID');
  const row = await env.DB.prepare('SELECT id,payment_status,transaction_id,fulfillment_status,fulfillment_attempts FROM orders WHERE order_reference = ?').bind(order.reference).first();
  expect(row.payment_status).toBe(expected === 'PAID' ? 'PAID' : 'PENDING');
  expect(row.transaction_id).toBe(expected === 'PAID' ? transaction.id : null);
  expect(row.fulfillment_status).toBe('PENDING');
  expect(row.fulfillment_attempts).toBe(0);
  const notifications = await env.DB.prepare('SELECT COUNT(*) AS count FROM order_notifications WHERE order_id = ?').bind(row.id).first();
  expect(notifications.count).toBe(0);
});

it('handles concurrent recovery requests', async () => {
  const order = await seed();
  const transaction = { id: 'TRN_CONCURRENT_RECOVERY_001', reference: order.reference, amount: 2500, currency: 'USD', status: 'CAPTURED' };
  mockProvider([transaction]);
  const results = await Promise.all([recover(order.token), recover(order.token), recover(order.token)]);
  for (const result of results) {
    expect(result.status).toBe(200);
    expect(result.body.action).toBe('PAID');
    expect(result.body.orderReference).toBe(order.reference);
  }
  const row = await env.DB.prepare('SELECT id,payment_status,transaction_id,fulfillment_attempts FROM orders WHERE order_reference = ?').bind(order.reference).first();
  expect(row.payment_status).toBe('PAID');
  expect(row.transaction_id).toBe(transaction.id);
  expect(row.fulfillment_attempts).toBe(0);
  const notifications = await env.DB.prepare('SELECT COUNT(*) AS count FROM order_notifications WHERE order_id = ?').bind(row.id).first();
  expect(notifications.count).toBe(0);
});
