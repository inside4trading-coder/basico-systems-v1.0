-- Impresora fiscal: la venta con factura queda pendiente, el servidor arma los
-- montos en moneda local y el resultado del agente queda guardado.

begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select no_plan();

insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000002', 'cajero-a@test.local', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'owner-b@test.local', 'authenticated', 'authenticated');
insert into public.tenants (id, name, slug) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'Tienda A', 'tienda-a'),
  ('bbbbbbbb-1111-1111-1111-111111111111', 'Tienda B', 'tienda-b');
insert into public.tenant_members (tenant_id, user_id, role) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000002', 'cajero'),
  ('bbbbbbbb-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000001', 'owner');
insert into public.locations (id, tenant_id, name, code) values
  ('aaaaaaaa-2222-2222-2222-222222222222', 'aaaaaaaa-1111-1111-1111-111111111111', 'Tienda', 'T1');
insert into public.registers (id, tenant_id, location_id, name, code) values
  ('aaaaaaaa-3333-3333-3333-333333333333', 'aaaaaaaa-1111-1111-1111-111111111111', 'aaaaaaaa-2222-2222-2222-222222222222', 'Caja 1', 'C1');
insert into public.products (id, tenant_id, name) values
  ('aaaaaaaa-4444-4444-4444-444444444441', 'aaaaaaaa-1111-1111-1111-111111111111', 'Filtro');
insert into public.variants (id, tenant_id, product_id, sku, price, cost) values
  ('aaaaaaaa-5555-5555-5555-555555555551', 'aaaaaaaa-1111-1111-1111-111111111111', 'aaaaaaaa-4444-4444-4444-444444444441', 'FA', 10, 4);
insert into public.stocks (tenant_id, variant_id, location_id, on_hand) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'aaaaaaaa-5555-5555-5555-555555555551', 'aaaaaaaa-2222-2222-2222-222222222222', 10);
insert into public.exchange_rates (source, base_currency, quote_currency, rate, effective_date) values
  ('bcv', 'USD', 'VES', 880, current_date - 1);

select is(app.entitlement_defaults() -> 'impresora_fiscal', 'false'::jsonb, 'la impresora fiscal viene apagada');

set local role authenticated;
select set_config('request.headers', '{"x-tenant-id":"aaaaaaaa-1111-1111-1111-111111111111"}', true);
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000002","role":"authenticated"}', true);
select set_config('test.session', public.open_cash_session('aaaaaaaa-3333-3333-3333-333333333333') ->> 'session_id', true);
select set_config('test.cash', (select id::text from public.payment_methods where code = 'cash_base'), true);

-- Sin la función: la venta no va a la impresora.
select set_config('test.off', (public.register_sale('fiscal-venta-0000', current_setting('test.session')::uuid,
  '[{"variant_id":"aaaaaaaa-5555-5555-5555-555555555551","qty":1}]',
  jsonb_build_array(jsonb_build_object('payment_method_id', current_setting('test.cash'), 'amount', 11.60))) ->> 'sale_id'), true);
select is((select fiscal_status from public.sales where id = current_setting('test.off')::uuid), null, 'sin la función la venta no queda pendiente');
select throws_ok(
  format($$ select public.fiscal_invoice(%L) $$, current_setting('test.off')),
  '23514', 'Esta venta no va a la impresora fiscal', 'sin la función no hay factura fiscal'
);

reset role;
insert into public.tenant_entitlements (tenant_id, key, value) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'impresora_fiscal', 'true');
set local role authenticated;

-- Con la función: 2 filtros de 10 con 2 de descuento en la línea, IVA 16 %.
select set_config('test.sale', (public.register_sale('fiscal-venta-0001', current_setting('test.session')::uuid,
  '[{"variant_id":"aaaaaaaa-5555-5555-5555-555555555551","qty":2,"discount":2}]',
  jsonb_build_array(jsonb_build_object('payment_method_id', current_setting('test.cash'), 'amount', 20.88))) ->> 'sale_id'), true);
select is((select fiscal_status from public.sales where id = current_setting('test.sale')::uuid), 'pending', 'la factura nace pendiente');

select is(public.fiscal_invoice(current_setting('test.sale')::uuid) -> 'lines',
  '[{"tax_rate": 16, "price": 7920.00, "qty": 2, "description": "Filtro"}]'::jsonb,
  'precio unitario sin IVA en moneda local, con descuento');
select is((public.fiscal_invoice(current_setting('test.sale')::uuid) ->> 'total')::numeric, 18374.40, 'total en moneda local');
select is(public.fiscal_invoice(current_setting('test.sale')::uuid) ->> 'currency', 'VES', 'moneda local');

-- Nota de entrega: no va a la impresora.
select set_config('test.note', (public.register_sale('fiscal-venta-0002', current_setting('test.session')::uuid,
  '[{"variant_id":"aaaaaaaa-5555-5555-5555-555555555551","qty":1}]',
  jsonb_build_array(jsonb_build_object('payment_method_id', current_setting('test.cash'), 'amount', 10)),
  p_document_kind => 'delivery_note') ->> 'sale_id'), true);
select is((select fiscal_status from public.sales where id = current_setting('test.note')::uuid), null, 'la nota de entrega no va a la impresora');

-- El navegador no puede marcarla impresa por su cuenta.
select throws_ok(
  format($$ update public.sales set fiscal_status = 'printed' where id = %L $$, current_setting('test.sale')),
  '42501', null, 'el estado fiscal solo cambia por fiscal_mark'
);

-- Falla: sigue pendiente con el error.
select is(public.fiscal_mark(current_setting('test.sale')::uuid, false, p_error => 'Sin papel') ->> 'fiscal_status', 'pending', 'el error deja la venta pendiente');
select results_eq(
  format($$ select fiscal_error, fiscal_attempts from public.sales where id = %L $$, current_setting('test.sale')),
  $$ values ('Sin papel'::text, 1) $$,
  'guarda el error y cuenta el intento'
);

-- Éxito: número, serial y hora.
select is(public.fiscal_mark(current_setting('test.sale')::uuid, true, '00000012', 'Z1A0000001') ->> 'fiscal_number', '00000012', 'guarda el número fiscal');
select results_eq(
  format($$ select fiscal_status, fiscal_serial, fiscal_error, fiscal_printed_at is not null from public.sales where id = %L $$, current_setting('test.sale')),
  $$ values ('printed'::text, 'Z1A0000001'::text, null::text, true) $$,
  'queda impresa con su serial'
);

-- Impresa no vuelve atrás ni cambia de número.
select is(public.fiscal_mark(current_setting('test.sale')::uuid, false, p_error => 'otro') ->> 'fiscal_status', 'printed', 'un error tardío no la regresa');
select is(public.fiscal_mark(current_setting('test.sale')::uuid, true, '00000099') ->> 'fiscal_number', '00000012', 'no se pisa el número');

-- Otro negocio no la ve.
select set_config('request.headers', '{"x-tenant-id":"bbbbbbbb-1111-1111-1111-111111111111"}', true);
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-0000-0000-000000000001","role":"authenticated"}', true);
select throws_ok(
  format($$ select public.fiscal_invoice(%L) $$, current_setting('test.sale')),
  'P0002', 'Venta no encontrada', 'otro negocio no lee la factura'
);
select throws_ok(
  format($$ select public.fiscal_mark(%L, true, '1') $$, current_setting('test.sale')),
  'P0002', 'Venta no encontrada', 'otro negocio no la marca'
);

select * from finish();
rollback;
