import { discoverPaymentTransaction, reconcileCapturedPayment } from './reconciliation.js';

export async function recoverCheckout(env, order) {
  if (!order?.id || !order?.order_reference) return { action: 'INVALID_INPUT' };
  if (order.payment_status === 'PAID') return { action: 'PAID' };
  if (order.payment_status === 'FAILED') return { action: 'FAILED' };
  if (order.payment_status !== 'PENDING' || order.transaction_id != null) return { action: 'UNVERIFIED' };
  try {
    const discovery = await discoverPaymentTransaction(env, order.order_reference);
    if (discovery.action === 'NOT_FOUND') return { action: 'PENDING' };
    if (discovery.action !== 'FOUND') return { action: 'UNVERIFIED' };
    const result = await reconcileCapturedPayment(env, { order, transactionId: discovery.transactionId });
    if (['MARKED_PAID', 'ALREADY_PAID'].includes(result.action)) return { action: 'PAID' };
    return { action: 'UNVERIFIED' };
  } catch (error) {
    return { action: 'UNVERIFIED' };
  }
}
