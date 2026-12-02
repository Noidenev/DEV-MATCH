const test = require('node:test');
const assert = require('node:assert/strict');

test('allows the demo Vercel origin and rejects unlisted origins', async () => {
  globalThis.Deno = {env: {get: () => ''}};
  const {getCorsHeaders} = await import('../supabase/functions/_shared/registration.mjs');

  assert.equal(
    getCorsHeaders('https://devmatch-demo.vercel.app')['Access-Control-Allow-Origin'],
    'https://devmatch-demo.vercel.app'
  );
  assert.equal(getCorsHeaders('https://unlisted.example'), null);
});
