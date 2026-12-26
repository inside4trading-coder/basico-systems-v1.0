-- La tasa no está vieja si ya se conoce la siguiente.
--
-- current_rate() marcaba la tasa como vieja al pasar más de un día hábil, así
-- que en cada feriado bancario salía el aviso «La tasa no está al día» con la
-- tasa correcta. El BCV publica por adelantado la próxima tasa con su fecha
-- valor: si ya la tenemos y rige después de hoy, la actual sigue vigente.
--
-- Solo vale si se consultó sin interrupción entre una y otra. Tras una caída
-- pudo haber tasas intermedias que nunca se leyeron, y ahí el aviso se queda.

create or replace function app.current_rate()
returns table (rate numeric, source text, effective_date date, fetched_at timestamptz, stale boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := app.current_tenant_id();
  v_today date := (now() at time zone 'America/Caracas')::date;
  t public.tenants;
  c record;
  v_stale boolean;
  v_last_seen timestamptz;
  v_next_seen timestamptz;
begin
  if v_tenant is null then
    raise exception 'Sin negocio activo' using errcode = 'insufficient_privilege';
  end if;

  select * into c from app.rate_at(v_tenant);
  if not found then
    return;
  end if;

  -- Lunes a viernes el BCV publica cada día; un fin de semana no deja la tasa vieja.
  v_stale := (v_today - c.effective_date) > case extract(isodow from v_today) when 1 then 3 when 7 then 2 else 1 end;

  if v_stale and c.source <> 'manual' then
    select * into t from public.tenants where id = v_tenant;
    if exists (
      select 1 from public.exchange_rates e
      where e.base_currency = t.base_currency and e.quote_currency = t.local_currency and e.effective_date > v_today
    ) then
      -- Última vez que una fuente dio la tasa actual y primera vez que dio la siguiente.
      select max(e.fetched_at) into v_last_seen
      from public.exchange_rates e
      where e.base_currency = t.base_currency and e.quote_currency = t.local_currency and e.effective_date = c.effective_date;
      select min(l.created_at) into v_next_seen
      from public.rate_fetch_log l
      where l.ok and l.mode <> 'test' and l.effective_date > v_today;
      v_stale := coalesce(v_next_seen - v_last_seen > interval '6 hours', true);
    end if;
  end if;

  return query select c.rate, c.source, c.effective_date, c.fetched_at, v_stale;
end;
$$;
