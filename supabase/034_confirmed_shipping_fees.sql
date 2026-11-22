-- Confirmed delivery rates: HK/Macao HK$50, USA/Canada HK$380, other destinations HK$180.
-- Preserve free Hong Kong delivery from HK$500 and free office pickup.
begin;

update public.shipping_rate_rules
set shipping_fee_cents = 5000, free_shipping_threshold_cents = 50000
where country = 'Hong Kong' and currency = 'HKD';

update public.discount_rules
set minimum_subtotal_cents = 50000, name = 'Free shipping over HK$500.00'
where discount_type = 'shipping' and calculation_type = 'free_shipping'
  and currency = 'HKD' and (country = 'Hong Kong' or country is null);

update public.site_settings
set setting_value = '180'::jsonb
where setting_key = 'outside_hk_shipping_fee_hkd';

create or replace function public.get_checkout_discount_quote(
  p_subtotal_cents integer,
  p_shipping_country text,
  p_shipping_region text,
  p_currency text,
  p_referral_code text
)
returns table (
  shipping_cents integer,
  discount_cents integer,
  total_cents integer,
  discount_details jsonb
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  base_shipping_cents integer;
  calculated_discount_cents integer := 0;
  calculated_shipping_cents integer;
  details jsonb := '[]'::jsonb;
  referral_is_valid boolean := false;
  rule_amount_cents integer;
  selected_rule public.discount_rules%rowtype;
begin
  if p_subtotal_cents < 0 then
    raise exception 'Subtotal cannot be negative.';
  end if;

  if nullif(trim(p_shipping_country), '') is null then
    raise exception 'Shipping country is required.';
  end if;

  p_shipping_country := case lower(trim(p_shipping_country))
    when 'hong kong' then 'Hong Kong'
    else trim(p_shipping_country)
  end;

  if p_shipping_country <> 'Hong Kong' then
    if upper(p_currency) <> 'HKD' then
      raise exception 'Outside Hong Kong shipping is priced in HKD.';
    end if;
    base_shipping_cents := case
      when lower(trim(p_shipping_country)) in ('macao', 'macau') then 5000
      when lower(trim(p_shipping_country)) in ('united states', 'usa', 'canada') then 38000
      else round(public.get_site_setting_numeric(
        'outside_hk_shipping_fee_hkd', 180
      ) * 100)::integer
    end;
    if base_shipping_cents < 0 then
      raise exception 'Outside Hong Kong shipping fee cannot be negative.';
    end if;
  else
    select shipping_rate_rules.shipping_fee_cents
    into base_shipping_cents
    from public.shipping_rate_rules
    where shipping_rate_rules.country = p_shipping_country
      and shipping_rate_rules.currency = upper(p_currency)
      and shipping_rate_rules.is_active = true
      and (
        shipping_rate_rules.region is null
        or lower(shipping_rate_rules.region) = lower(coalesce(p_shipping_region, ''))
      )
    order by
      case
        when lower(coalesce(shipping_rate_rules.region, '')) =
          lower(coalesce(p_shipping_region, '')) then 0
        else 1
      end
    limit 1;

    if not found then
      raise exception 'No active shipping rate is available for this address.';
    end if;

  end if;

  calculated_shipping_cents := base_shipping_cents;

  select discount_rules.*
  into selected_rule
  from public.discount_rules
  where p_shipping_country = 'Hong Kong'
    and discount_rules.discount_type = 'shipping'
    and discount_rules.calculation_type = 'free_shipping'
    and discount_rules.is_active = true
    and discount_rules.currency = upper(p_currency)
    and discount_rules.minimum_subtotal_cents <= p_subtotal_cents
    and (
      discount_rules.country is null
      or discount_rules.country = p_shipping_country
    )
  order by
    discount_rules.minimum_subtotal_cents desc,
    discount_rules.priority desc,
    discount_rules.created_at asc
  limit 1;

  if found then
    calculated_shipping_cents := 0;
    details := details || jsonb_build_array(jsonb_build_object(
      'rule_id', selected_rule.id,
      'name', selected_rule.name,
      'type', selected_rule.discount_type,
      'amount_cents', base_shipping_cents
    ));
  end if;

  referral_is_valid := nullif(trim(p_referral_code), '') is not null
    and exists (
      select 1
      from public.members
      where upper(members.referral_code) = upper(trim(p_referral_code))
    );

  if referral_is_valid then
    select discount_rules.*
    into selected_rule
    from public.discount_rules
    where discount_rules.discount_type = 'referral'
      and discount_rules.is_active = true
      and discount_rules.currency = upper(p_currency)
      and discount_rules.minimum_subtotal_cents <= p_subtotal_cents
    order by
      case
        when discount_rules.calculation_type = 'fixed' then discount_rules.value
        else round(p_subtotal_cents::numeric * discount_rules.value / 10000)::integer
      end desc,
      discount_rules.priority desc,
      discount_rules.created_at asc
    limit 1;

    if found then
      rule_amount_cents := case
        when selected_rule.calculation_type = 'fixed' then selected_rule.value
        else round(p_subtotal_cents::numeric * selected_rule.value / 10000)::integer
      end;
      rule_amount_cents := least(rule_amount_cents, p_subtotal_cents);
      calculated_discount_cents := rule_amount_cents;
      details := details || jsonb_build_array(jsonb_build_object(
        'rule_id', selected_rule.id,
        'name', selected_rule.name,
        'type', selected_rule.discount_type,
        'amount_cents', rule_amount_cents
      ));
    end if;
  end if;

  select discount_rules.*
  into selected_rule
  from public.discount_rules
  where discount_rules.discount_type = 'minimum_order'
    and discount_rules.is_active = true
    and discount_rules.currency = upper(p_currency)
    and discount_rules.minimum_subtotal_cents <= p_subtotal_cents
  order by
    discount_rules.minimum_subtotal_cents desc,
    discount_rules.priority desc,
    discount_rules.created_at asc
  limit 1;

  if found and calculated_discount_cents < p_subtotal_cents then
    rule_amount_cents := case
      when selected_rule.calculation_type = 'fixed' then selected_rule.value
      else round(p_subtotal_cents::numeric * selected_rule.value / 10000)::integer
    end;
    rule_amount_cents := least(
      rule_amount_cents,
      p_subtotal_cents - calculated_discount_cents
    );
    calculated_discount_cents := calculated_discount_cents + rule_amount_cents;
    details := details || jsonb_build_array(jsonb_build_object(
      'rule_id', selected_rule.id,
      'name', selected_rule.name,
      'type', selected_rule.discount_type,
      'amount_cents', rule_amount_cents
    ));
  end if;

  return query
  select
    calculated_shipping_cents,
    calculated_discount_cents,
    p_subtotal_cents + calculated_shipping_cents - calculated_discount_cents,
    details;
end;
$$;

revoke all on function public.get_checkout_discount_quote(
  integer,
  text,
  text,
  text,
  text
) from public, anon, authenticated;

grant execute on function public.get_checkout_discount_quote(
  integer,
  text,
  text,
  text,
  text
) to service_role;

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

commit;
