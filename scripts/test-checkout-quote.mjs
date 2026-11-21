import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, dependencies = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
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
