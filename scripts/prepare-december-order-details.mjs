// Read-only source export. Writes a transactional, metadata-only AINETT backfill.
// Run: node --env-file=.env.local scripts/prepare-december-order-details.mjs
import { writeFileSync } from 'node:fs';
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error('Missing Harmony Lab Supabase configuration');
async function read(table, params) {
  const target = new URL(`/rest/v1/${table}`, url);
  for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
  const response = await fetch(target, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!response.ok) throw new Error(`Source read failed: ${response.status}`);
  return response.json();
}
const orders = [];
for (let offset = 0; ; offset += 500) {
  const batch = await read('orders', { select: 'id,order_number', and: '(created_at.gte.2026-12-01T00:00:00+08:00,created_at.lt.2027-01-01T00:00:00+08:00)', order: 'id.asc', limit: '500', offset: String(offset) });
  orders.push(...batch);
  if (batch.length < 500) break;
}
const rows = [];
for (const order of orders) {
  const items = [];
  for (let offset = 0; ; offset += 500) {
    const batch = await read('order_items', { select: 'product_name,quantity', order_id: `eq.${order.id}`, order: 'id.asc', limit: '500', offset: String(offset) });
    items.push(...batch);
    if (batch.length < 500) break;
  }
  rows.push({ external_order_id: order.id, order_number: order.order_number, order_items: items });
}
const json = JSON.stringify(rows).replaceAll("'", "''");
const sql = `-- December 2026 orders by creation date, Asia/Hong_Kong.
-- Existing reward records only. No reward creation or balance updates.
begin;
create temporary table december_order_details on commit drop as
select * from jsonb_to_recordset('${json}'::jsonb)
as x(external_order_id text, order_number text, order_items jsonb);
update public.harmony_lab_order_rewards h
set payload = coalesce(h.payload, '{}'::jsonb) || jsonb_build_object('order_number', d.order_number, 'order_items', d.order_items),
    order_number = d.order_number
from december_order_details d where h.external_order_id = d.external_order_id;
update public.referral_earnings e
set metadata = coalesce(e.metadata, '{}'::jsonb) || jsonb_build_object('order_number', d.order_number, 'order_items', d.order_items)
from public.harmony_lab_order_rewards h join december_order_details d on d.external_order_id = h.external_order_id
where e.id = h.earning_id;
select count(*) as matched_rewards,
count(*) filter (where e.metadata->'order_items' = d.order_items and e.metadata->>'order_number' = d.order_number) as verified_earnings
from december_order_details d join public.harmony_lab_order_rewards h on h.external_order_id = d.external_order_id
left join public.referral_earnings e on e.id = h.earning_id;
commit;
`;
const output = '/tmp/ainett-december-2026-order-details.sql';
writeFileSync(output, sql, { mode: 0o600 });
console.log(JSON.stringify({ orders: rows.length, items: rows.reduce((n, r) => n + r.order_items.length, 0), output }));
