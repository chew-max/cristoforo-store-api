import { describe, it, expect, vi, afterEach } from 'vitest';
import { discoverPaymentTransaction } from '../src/payments/reconciliation.js';

const env = { PAYMENT_ENV: 'sandbox', GP_APP_ID: 'test-app', GP_APP_KEY: 'test-key' };
const reference = 'order-test123';
const transaction = { id: 'TRN_test123', reference };

function mockResponse(data, status = 200) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ token: 'test-token' }), { status: 200 })).mockResolvedValueOnce(new Response(JSON.stringify(data), { status }));
}

describe('Payment transaction discovery', () => {
  afterEach(() => vi.restoreAllMocks());
  it('rejects invalid references', async () => { expect(await discoverPaymentTransaction(env, '')).toEqual({ action: 'INVALID_INPUT' }); });
  it('recognizes a complete empty response', async () => { mockResponse({ total_record_count: 0, transactions: [] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'NOT_FOUND' }); });
  it('rejects missing transaction arrays', async () => { mockResponse({}); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('rejects malformed transaction arrays', async () => { mockResponse({ transactions: {} }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('handles provider failures', async () => { mockResponse({}, 500); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('discovers a matching transaction', async () => { mockResponse({ total_record_count: 1, transactions: [transaction] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'FOUND', transactionId: transaction.id }); });
  it('rejects ambiguous transactions', async () => { mockResponse({ total_record_count: 2, transactions: [transaction, { ...transaction, id: 'TRN_test456' }] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'AMBIGUOUS' }); });
  it('rejects matching transactions without IDs', async () => { mockResponse({ total_record_count: 1, transactions: [{ reference }] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('rejects incomplete results', async () => { mockResponse({ total_record_count: 2, transactions: [transaction] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('accepts consistent pagination', async () => { mockResponse({ total_record_count: 1, current_page_size: 1, paging: { page: 1 }, transactions: [transaction] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'FOUND', transactionId: transaction.id }); });
  it('rejects inconsistent page size', async () => { mockResponse({ total_record_count: 1, current_page_size: 2, transactions: [transaction] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('rejects subsequent pages', async () => { mockResponse({ total_record_count: 1, paging: { page: 2 }, transactions: [transaction] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
  it('rejects missing total count', async () => { mockResponse({ transactions: [] }); expect(await discoverPaymentTransaction(env, reference)).toEqual({ action: 'UNVERIFIED' }); });
});
