-- Read-only assertions against the actual checkout pricing function.
do $$
declare
  destination text;
  subtotal integer;
  expected_fee integer;
  quote record;
begin
  foreach destination in array array['Hong Kong', 'Macao', 'Macau', 'United States', 'USA', 'Canada', 'Philippines', 'Japan'] loop
    foreach subtotal in array array[18000, 49999, 50000, 50001, 100000] loop
      expected_fee := case
        when destination = 'Hong Kong' and subtotal >= 50000 then 0
        when destination in ('Hong Kong', 'Macao', 'Macau') then 5000
        when destination in ('United States', 'USA', 'Canada') then 38000
        else 18000
      end;
      select * into strict quote from public.get_checkout_discount_quote(subtotal, destination, '', 'HKD', '');
      if quote.shipping_cents <> expected_fee then
        raise exception 'Wrong shipping fee for %, subtotal %: expected %, got %', destination, subtotal, expected_fee, quote.shipping_cents;
      end if;
      if quote.total_cents <> subtotal + expected_fee - quote.discount_cents then
        raise exception 'Wrong total for %', destination;
      end if;
    end loop;
  end loop;
end;
$$;
