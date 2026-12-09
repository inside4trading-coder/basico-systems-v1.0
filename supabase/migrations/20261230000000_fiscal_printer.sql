-- Impresora fiscal (función "impresora_fiscal", apagada por defecto).
--
-- La impresora está conectada a la PC de la caja y la maneja un agente local
-- (HTTP en 127.0.0.1). El navegador de la caja le pasa la factura y después
-- informa aquí el resultado.
--
--   * sales.fiscal_status: null (no va a la impresora), 'pending' o 'printed'.
--     Una venta con factura nace 'pending' si el negocio tiene la función.
--   * fiscal_invoice(sale_id): la factura lista para el agente, con los montos
--     en moneda local convertidos en el servidor con la tasa de la venta.
--   * fiscal_mark(...): guarda el número fiscal o el error del intento. Una
--     venta impresa no vuelve a 'pending'.

create or replace function app.entitlement_defaults()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'pos', true, 'inventario', true, 'administracion', true, 'reportes', true,
    'fichaje', false, 'estudio', false, 'cashea', false, 'beto', false,
    'impresora_fiscal', false,
    'can_export', true,
    'max_locations', 1, 'max_registers', 2, 'max_users', 5, 'estudio_images_per_month', 0,
    'beto_messages_per_month', 300
  )
$$;

alter table public.sales
  add column fiscal_status text check (fiscal_status in ('pending', 'printed')),
  add column fiscal_number text,
  add column fiscal_serial text,
  add column fiscal_printed_at timestamptz,
  add column fiscal_error text,
  add column fiscal_attempts integer not null default 0;
create index sales_fiscal_pending_idx on public.sales (tenant_id, sold_at) where fiscal_status = 'pending';

-- La venta con factura de un negocio con la función nace pendiente de imprimir.
create or replace function app.sales_fiscal_default()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.document_kind = 'invoice' and coalesce((app.entitled(new.tenant_id, 'impresora_fiscal'))::boolean, false) then
    new.fiscal_status := 'pending';
  else
    new.fiscal_status := null;
  end if;
  new.fiscal_number := null;
  new.fiscal_serial := null;
  new.fiscal_printed_at := null;
  new.fiscal_error := null;
  new.fiscal_attempts := 0;
  return new;
end;
$$;
revoke all on function app.sales_fiscal_default() from public;
create trigger sales_fiscal_default before insert on public.sales
  for each row execute function app.sales_fiscal_default();

-- Venta del negocio que va a la impresora fiscal.
create or replace function app.fiscal_sale(p_sale_id uuid)
returns public.sales
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.sales;
begin
  select * into s from public.sales where id = p_sale_id;
  if not found or s.tenant_id not in (select app.auth_tenant_ids()) then
    raise exception 'Venta no encontrada' using errcode = 'no_data_found';
  end if;
  perform app.require_module(s.tenant_id, 'pos', 'Punto de venta');
  if s.fiscal_status is null then
    raise exception 'Esta venta no va a la impresora fiscal' using errcode = 'check_violation';
  end if;
  return s;
end;
$$;
revoke all on function app.fiscal_sale(uuid) from public;

create or replace function app.fiscal_invoice(p_sale_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.sales;
  v_lines jsonb;
begin
  s := app.fiscal_sale(p_sale_id);
  if s.status <> 'completed' then
    raise exception 'La venta está anulada' using errcode = 'check_violation';
  end if;
  if s.local_currency is null or s.rate is null or s.rate <= 0 then
    raise exception 'La venta no tiene tasa de cambio' using errcode = 'check_violation';
  end if;

  -- Precio unitario sin IVA en moneda local, ya con los descuentos de la línea
  -- y del carrito. La impresora suma el IVA según la tasa de cada línea.
  select jsonb_agg(jsonb_build_object(
           'tax_rate', i.tax_rate,
           'price', round((i.line_total - i.tax_amount) * s.rate / i.qty, 2),
           'qty', i.qty,
           'description', i.description
         ) order by i.line)
    into v_lines
  from public.sale_items i
  where i.sale_id = s.id;

  return jsonb_build_object(
    'sale_id', s.id,
    'number', s.number,
    'fiscal_status', s.fiscal_status,
    'fiscal_number', s.fiscal_number,
    'fiscal_serial', s.fiscal_serial,
    'currency', s.local_currency,
    'rate', s.rate,
    'total', round(s.total * s.rate, 2),
    'igtf', round(coalesce(s.igtf_total, 0) * s.rate, 2),
    'payments', (select count(*) from public.sale_payments p where p.sale_id = s.id),
    'customer', jsonb_build_object('doc', s.customer_doc, 'name', s.customer_name),
    'lines', coalesce(v_lines, '[]'::jsonb)
  );
end;
$$;
revoke all on function app.fiscal_invoice(uuid) from public;
grant execute on function app.fiscal_invoice(uuid) to authenticated;

create or replace function app.fiscal_mark(
  p_sale_id uuid, p_ok boolean, p_number text default null, p_serial text default null, p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.sales;
begin
  s := app.fiscal_sale(p_sale_id);
  select * into s from public.sales where id = s.id for update;

  -- Ya impresa: no se pisa el número ni vuelve a pendiente.
  if s.fiscal_status = 'printed' then
    return jsonb_build_object('fiscal_status', s.fiscal_status, 'fiscal_number', s.fiscal_number);
  end if;

  if p_ok then
    update public.sales set
      fiscal_status = 'printed',
      fiscal_number = left(nullif(trim(p_number), ''), 20),
      fiscal_serial = left(nullif(trim(p_serial), ''), 30),
      fiscal_printed_at = now(),
      fiscal_error = null,
      fiscal_attempts = fiscal_attempts + 1
    where id = s.id
    returning * into s;
  else
    update public.sales set
      fiscal_error = left(coalesce(nullif(trim(p_error), ''), 'Error desconocido'), 300),
      fiscal_attempts = fiscal_attempts + 1
    where id = s.id
    returning * into s;
  end if;
  return jsonb_build_object('fiscal_status', s.fiscal_status, 'fiscal_number', s.fiscal_number);
end;
$$;
revoke all on function app.fiscal_mark(uuid, boolean, text, text, text) from public;
grant execute on function app.fiscal_mark(uuid, boolean, text, text, text) to authenticated;

create function public.fiscal_invoice(p_sale_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select app.fiscal_invoice(p_sale_id)
$$;
revoke all on function public.fiscal_invoice(uuid) from public, anon;
grant execute on function public.fiscal_invoice(uuid) to authenticated;

create function public.fiscal_mark(
  p_sale_id uuid, p_ok boolean, p_number text default null, p_serial text default null, p_error text default null
)
returns jsonb language sql security invoker set search_path = '' as $$
  select app.fiscal_mark(p_sale_id, p_ok, p_number, p_serial, p_error)
$$;
revoke all on function public.fiscal_mark(uuid, boolean, text, text, text) from public, anon;
grant execute on function public.fiscal_mark(uuid, boolean, text, text, text) to authenticated;
