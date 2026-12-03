import {PaymentError, matchingAmount, requireCondition, snapCheckoutMinutes} from './midtrans.mjs';
import {agreementPaymentState, applyAction, checkoutOrder, emptyState, paymentSnapshot, reconcile, terminal} from './state.mjs';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const orderPattern = /^devmatch-[0-9a-f-]{36}$/i;

export function paymentService(store, gateway) {
  async function mutate(ref, load, update) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const loaded = await load();
      const {state: stored, role, version} = loaded;
      const state = stored || (ref.agreementId ? agreementPaymentState(loaded.agreement) : emptyState());
      const before = JSON.stringify(state);
      const result = update(state, role);
      if (before === JSON.stringify(state) || await store.save(ref, version, state, result?.newOrderId)) {
        return {state, role, result};
      }
    }
    throw new PaymentError(409, 'The payment room is being updated. Try again.');
  }

  async function sync(ref, load, orderId, event) {
    const time = Date.now();
    if (ref.agreementId && store.processDue) await store.processDue(ref);
    const verified = await gateway.status(orderId);
    await mutate(ref, load, state => reconcile(state, orderId, verified, event, time));
  }

  function checkoutDetails(order) {
    const token = order.snapToken ||
      new URL(order.checkoutUrl).pathname.match(/^\/snap\/v\d+\/redirection\/([\w-]+)\/?$/)?.[1];
    requireCondition(typeof token === 'string' && /^[\w-]+$/.test(token),
      'Midtrans did not return a valid Snap token.', 502);
    return {orderId: order.order_id, kind: order.kind, token, clientKey: gateway.clientKey};
  }

  async function makeCheckout(ref, load, kind, priorOrder) {
    requireCondition(gateway.configured, 'Midtrans Sandbox is not configured.', 503);
    if (priorOrder?.snapToken || priorOrder?.checkoutUrl) await sync(ref, load, priorOrder.order_id);
    const claim = crypto.randomUUID();
    const {result: {order}} = await mutate(ref, load, (state, role) => {
      const result = checkoutOrder(state, role, kind);
      if (result.order.snapToken || result.order.checkoutUrl) return result;
      requireCondition(!result.order.claim || result.order.claim.until <= Date.now(),
        'Checkout is being prepared. Try again shortly.');
      result.order.claim = {id: claim, until: Date.now() + 20000};
      return result;
    });
    if (order.snapToken || order.checkoutUrl) return checkoutDetails(order);

    let checkout;
    try {
      checkout = await gateway.create(order);
    } catch (error) {
      await mutate(ref, () => store.state(ref), state => {
        const saved = state.payments.find(payment => payment.order_id === order.order_id);
        if (saved?.claim?.id === claim) delete saved.claim;
      });
      throw error;
    }

    await mutate(ref, () => store.state(ref), state => {
      const saved = state.payments.find(payment => payment.order_id === order.order_id);
      requireCondition(saved?.claim?.id === claim, 'Checkout changed. Refresh the payment status and try again.');
      saved.snapToken = checkout.token;
      saved.snapCreatedAt = Date.now();
      saved.snapExpiresAt = saved.snapCreatedAt + snapCheckoutMinutes * 60_000;
      delete saved.claim;
    });
    const updated = await load();
    const saved = updated.state?.payments.find(payment => payment.order_id === order.order_id);
    requireCondition(!updated.state?.room?.dispute && saved && !terminal(saved.status),
      'This payment has ended or is on hold because of a dispute.');
    return checkoutDetails(saved);
  }

  function withPaymentState(ref, result) {
    if (!result.state) {
      result.state = ref.agreementId ? agreementPaymentState(result.agreement) : emptyState();
    }
    return result;
  }

  async function paymentResult(user, ref, result, authorization) {
    const snapshot = paymentSnapshot(result.state || emptyState(), result.role, gateway.configured);
    if (ref.agreementId && result.role !== 'reviewer' && store.agreementRatingState) {
      snapshot.room.ratingState = await store.agreementRatingState(user, ref.agreementId, authorization);
    }
    return snapshot;
  }

  return {
    async handle(user, body, authorization = null) {
      const {operation, conversationId, projectId, agreementId} = body;
      if (operation === 'reviews') return store.reviewerRooms(user);
      requireCondition(!Object.hasOwn(body, 'role'), 'The payment role is determined by the room participants.', 400);
      let ref;
      let load;
      if (typeof agreementId === 'string') {
        requireCondition(uuidPattern.test(agreementId), 'The agreement ID is invalid.', 400);
        ref = {agreementId};
        load = async () => {
          const result = await store.context(user, ref);
          requireCondition(['client', 'developer', 'reviewer'].includes(result?.role),
            'You do not have payment access to this agreement.', 403);
          return result;
        };
      } else {
        requireCondition(typeof conversationId === 'string' && uuidPattern.test(conversationId) &&
          typeof projectId === 'string' && /^[\w-]{1,160}$/.test(projectId), 'The room or project ID is invalid.', 400);
        const requested = {conversationId, projectId};
        let canonicalId;
        load = async () => {
          const result = await store.context(user, requested);
          requireCondition(['client', 'developer', 'reviewer'].includes(result?.role),
            'You do not have payment access to this project.', 403);
          requireCondition(!canonicalId || canonicalId === (result.conversationId || conversationId),
            'The payment room is being updated. Try again.');
          return result;
        };
        const result = await load();
        canonicalId = result.conversationId || conversationId;
        ref = {conversationId: canonicalId, projectId};
      }
      let result = withPaymentState(ref, await load());
      if (ref.agreementId) {
        ref.conversationId = result.conversationId;
        if (store.processDue) {
          await store.processDue(ref);
          result = withPaymentState(ref, await load());
        }
      }
      if (operation === 'checkout') {
        requireCondition(result.role === 'client', 'Only the Client can make project payments.', 403);
        const priorOrder = result.state.payments.find(payment =>
          payment.kind === body.kind && !terminal(payment.status));
        return makeCheckout(ref, load, body.kind, priorOrder);
      }
      if (operation === 'apply') {
        const result = await mutate(ref, load, (state, role) => applyAction(state, role, body, user));
        return paymentResult(user, ref, result, authorization);
      }
      requireCondition(['snapshot', 'refresh'].includes(operation), 'The payment action is invalid.', 400);
      if (operation === 'refresh' && gateway.configured) {
        const active = (result.state?.payments || []).filter(payment => !terminal(payment.status));
        await Promise.all(active.map(payment => sync(ref, load, payment.order_id)));
        result = withPaymentState(ref, await load());
      }
      return paymentResult(user, ref, {...result, state: result.state || emptyState()}, authorization);
    },

    async webhook(body) {
      requireCondition(gateway.verify(body), 'The Midtrans signature is invalid.', 401);
      const {order_id: orderId} = body;
      requireCondition(orderPattern.test(orderId) && typeof body.transaction_status === 'string' &&
        body.transaction_status.length <= 32 && typeof body.transaction_id === 'string' &&
        body.transaction_id.length <= 80, 'The Midtrans notification is invalid.', 400);
      const ref = await store.orderRef(orderId);
      requireCondition(ref, 'Order ID was not found.', 404);
      const load = () => store.state(ref);
      const {state} = await load();
      const order = state?.payments.find(payment => payment.order_id === orderId);
      requireCondition(order && matchingAmount(body.gross_amount, order.amount),
        'The payment amount does not match.', 422);
      await sync(ref, load, orderId, body);
    }
  };
}
