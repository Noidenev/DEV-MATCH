import {getCorsHeaders, jsonResponse} from '../_shared/registration.mjs';
import {PaymentError, sandboxGateway} from './midtrans.mjs';
import {paymentService} from './service.mjs';
import {supabasePaymentStore} from './store.mjs';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const store = supabaseUrl && serviceKey ? supabasePaymentStore(supabaseUrl, serviceKey) : null;
const gateway = sandboxGateway({
  serverKey: Deno.env.get('MIDTRANS_SERVER_KEY'),
  clientKey: Deno.env.get('MIDTRANS_CLIENT_KEY'),
  signatureSecret: Deno.env.get('MIDTRANS_SIGNATURE_SECRET') || undefined
});
const service = store && paymentService(store, gateway);

async function readBody(request: Request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !request.body) {
    throw new PaymentError(415, 'Use Content-Type application/json.');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let content = '';
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 32768) {
      await reader.cancel();
      throw new PaymentError(413, 'The request body is too large.');
    }
    content += decoder.decode(value, {stream: true});
  }
  try {
    const body = JSON.parse(content + decoder.decode());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError();
    return body;
  } catch {
    throw new PaymentError(400, 'The JSON request body is invalid.');
  }
}

Deno.serve(async request => {
  const origin = request.headers.get('origin');
  const cors = getCorsHeaders(origin);
  const webhook = new URL(request.url).pathname.endsWith('/payment-api/webhook');
  try {
    if (request.method === 'OPTIONS') return new Response(null, {status: cors ? 204 : 403, headers: cors || {}});
    if (request.method !== 'POST') throw new PaymentError(405, 'This request method is not supported.');
    if (!store || !service) throw new PaymentError(503, 'Payment configuration is unavailable.');
    if (webhook) {
      await service.webhook(await readBody(request));
      return jsonResponse({received: true}, 200, null);
    }
    if (origin && !cors) throw new PaymentError(403, 'This payment request origin is not allowed.');
    const user = await store.user(request.headers.get('authorization'));
    if (!user) throw new PaymentError(401, 'Log in to DEV-MATCH to access payments.');
    const data = await service.handle(user, await readBody(request), request.headers.get('authorization'));
    return jsonResponse({data}, 200, cors);
  } catch (error) {
    if (error instanceof PaymentError) return jsonResponse({error: error.message}, error.status, cors);
    console.error('Payment API error', error instanceof Error ? error.name : typeof error);
    return jsonResponse({error: 'The payment service is temporarily unavailable.'}, 500, cors);
  }
});
