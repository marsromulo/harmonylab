import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, dependencies = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Response, console, require: (name) => {
    assert(name in dependencies, `Unexpected dependency: ${name}`);
    return dependencies[name];
  }});
  return exports;
}
let quoted;
const { POST } = load('src/app/api/checkout/quote/route.ts', {
  '@/lib/cart': { getCartSummary: async () => ({ lines: [{ product: { currency: 'HKD' } }], subtotalCents: 18000 }) },
  '@/lib/countries': load('src/lib/countries.ts'),
  '@/lib/pickup': load('src/lib/pickup.ts'),
  '@/lib/discounts': { getCheckoutDiscountQuote: async (input) => {
    quoted = input;
    const shippingCents = input.country === 'Macao' ? 5000 : 18000;
    return { shippingCents, discountCents: 0, discountDetails: [], totalCents: input.subtotalCents + shippingCents };
  } },
});
for (const [body, expectedCountry] of [
  [{ deliveryMethod: 'outside_hk', country: 'Macao', region: '' }, 'Macao'],
  [{ deliveryMethod: 'outside_hk', country: 'Canada' }, 'Canada'],
  [{ deliveryMethod: 'outside_hk', country: '' }, 'Outside Hong Kong'],
  [{ deliveryMethod: 'outside_hk', country: {} }, 'Outside Hong Kong'],
  [{ deliveryMethod: 'delivery', country: 'Macao' }, 'Hong Kong'],
  [{ deliveryMethod: 'pickup', country: 'Macao' }, 'Hong Kong'],
]) {
  const response = await POST(new Request('https://example.test/api/checkout/quote', {
    method: 'POST', body: JSON.stringify(body),
  }));
  assert.equal(response.status, 200);
  assert.equal(quoted.country, expectedCountry);
  const result = await response.json();
  if (expectedCountry === 'Macao') {
    assert.equal(result.shippingCents, 5000);
    assert.equal(result.totalCents, 23000);
  }
  if (body.deliveryMethod === 'pickup') assert.equal(result.shippingCents, 0);
}
console.log('PASS: quote uses selected destination, Macau total is HK$230, and pickup stays free.');

const productsQuery = {
  select() { return this; },
  in() { return this; },
  async eq() { return { data: [{ id: 'product', price_cents: 56000, member_price_cents: 50000, currency: 'HKD' }] }; },
};
const { POST: mobilePOST } = load('src/app/api/mobile/checkout/quote/route.ts', {
  '@/lib/countries': load('src/lib/countries.ts'),
  '@/lib/member-pricing': { isMemberUser: async () => false },
  '@/lib/mobile-api': {
    getMobileUser: async () => ({ user: { id: 'test-user' } }),
    getRequiredString: (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '',
    mobileJson: Response.json,
    mobileOptions: () => new Response(null),
  },
  '@/lib/supabase/server': { createSupabaseServiceRoleClient: () => ({ from: () => productsQuery }) },
  '@/lib/discounts': { getCheckoutDiscountQuote: async (input) => {
    quoted = input;
    return { shippingCents: 5000, discountCents: 0, discountDetails: [], totalCents: input.subtotalCents + 5000 };
  } },
});
for (const country of ['Macao', 'Canada', 'United States', 'Philippines', 'Hong Kong']) {
  const response = await mobilePOST(new Request('https://example.test/api/mobile/checkout/quote', {
    method: 'POST', body: JSON.stringify({ items: [{ productId: 'product', quantity: 1 }], country, region: 'Selected region' }),
  }));
  assert.equal(response.status, 200);
  assert.equal(quoted.country, country);
  assert.equal(quoted.region, 'Selected region');
  assert.equal(quoted.subtotalCents, 56000);
}
console.log('PASS: mobile quotes use the selected destination and region, including above HK$500.');
