-- La tasa vigente no se marca vieja en un feriado si ya se conoce la siguiente.
-- Fechas relativas a hoy: a 5 días, la tasa es vieja cualquier día de la semana.

begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select no_plan();

insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'owner-a@test.local', 'authenticated', 'authenticated');
-- Moneda propia de la prueba, para no mezclarse con tasas reales.
insert into public.tenants (id, name, slug, base_currency, local_currency) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'Tienda A', 'tienda-a', 'USD', 'XTS');
insert into public.tenant_members (tenant_id, user_id, role) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner');
delete from public.rate_fetch_log;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated"}', true);
select set_config('request.headers', '{"x-tenant-id":"aaaaaaaa-1111-1111-1111-111111111111"}', true);
select set_config('test.today', ((now() at time zone 'America/Caracas')::date)::text, true);

select is_empty($$ select 1 from app.current_rate() $$, 'sin tasa no devuelve filas');

insert into public.exchange_rates (source, base_currency, quote_currency, rate, effective_date, fetched_at) values
  ('bcv', 'USD', 'XTS', 900, current_setting('test.today')::date - 5, now() - interval '2 days');
select results_eq(
  $$ select rate, stale from app.current_rate() $$, $$ values (900::numeric, true) $$,
  'sin una tasa siguiente, la de hace 5 días está vieja'
);

insert into public.exchange_rates (source, base_currency, quote_currency, rate, effective_date) values
  ('bcv', 'USD', 'XTS', 910, current_setting('test.today')::date + 1);
insert into public.rate_fetch_log (mode, ok, source, rate, effective_date, created_at) values
  ('test', true, 'bcv', 910, current_setting('test.today')::date + 1, now() - interval '47 hours');
select results_eq(
  $$ select rate, stale from app.current_rate() $$, $$ values (900::numeric, true) $$,
  'una prueba de conexión no cuenta como consulta'
);

insert into public.rate_fetch_log (mode, ok, source, rate, effective_date, created_at) values
  ('cron', true, 'bcv', 910, current_setting('test.today')::date + 1, now() - interval '1 hour');
select results_eq(
  $$ select rate, stale from app.current_rate() $$, $$ values (900::numeric, true) $$,
  'tras una caída de la consulta pudo haber tasas intermedias: sigue vieja'
);

insert into public.rate_fetch_log (mode, ok, source, rate, effective_date, created_at) values
  ('cron', true, 'bcv', 910, current_setting('test.today')::date + 1, now() - interval '47 hours');
select results_eq(
  $$ select rate, stale from app.current_rate() $$, $$ values (900::numeric, false) $$,
  'feriado: con la siguiente ya publicada, la actual sigue vigente y no se adelanta la nueva'
);

set local role authenticated;
select results_eq(
  $$ select rate, stale from public.current_rate() $$, $$ values (900::numeric, false) $$,
  'la app ve lo mismo'
);
reset role;

select * from finish();
rollback;
