/**
 * Agente fiscal local: un programa en la PC de la caja que maneja la impresora
 * fiscal por el puerto serie y atiende HTTP en 127.0.0.1. El navegador de la
 * caja le pasa la factura; la base guarda el resultado (fiscal_mark).
 *
 * El emparejamiento (dirección + clave del agente) vive solo en este
 * dispositivo: la clave protege al agente de otras páginas abiertas en la PC.
 */

/** Funciones que esperan la confirmación del protocolo de la impresora. */
export const FISCAL_FEATURES = {
  /** IGTF impreso en la factura (pagos en divisas). */
  igtf: false,
  /** Varios medios de pago en una misma factura. */
  multiplePayments: false,
  /** Nota de crédito fiscal al devolver una venta impresa. */
  creditNote: false,
} as const;

export const DEFAULT_AGENT_URL = "http://127.0.0.1:7357";

export interface AgentPairing {
  url: string;
  key: string;
}

const storageKey = (tenantId: string) => `bsys.fiscal-agent:${tenantId}`;

export function readPairing(tenantId: string, storage: Pick<Storage, "getItem"> = localStorage): AgentPairing | null {
  try {
    const raw = storage.getItem(storageKey(tenantId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<AgentPairing>;
    if (typeof value.url !== "string" || typeof value.key !== "string" || !value.key) return null;
    return { url: value.url, key: value.key };
  } catch {
    return null;
  }
}

export function savePairing(tenantId: string, pairing: AgentPairing | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage) {
  if (!pairing) return storage.removeItem(storageKey(tenantId));
  storage.setItem(storageKey(tenantId), JSON.stringify({ url: normalizeAgentUrl(pairing.url), key: pairing.key.trim() }));
}

/** Solo direcciones de esta misma PC: la factura no sale a la red. */
export function normalizeAgentUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "") || DEFAULT_AGENT_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new FiscalError("direccion_invalida", "La dirección del agente no es válida.");
  }
  if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(parsed.hostname)) {
    throw new FiscalError("direccion_invalida", "El agente fiscal tiene que estar en esta PC (127.0.0.1).");
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export class FiscalError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "FiscalError";
  }
}

/** Tasa de IVA de la venta → tasa programada en la impresora. */
const TAX_CODES: Record<string, AgentTax> = {
  "0": "exento",
  "16": "general",
  "8": "reducida",
  "31": "adicional",
};

export type AgentTax = "exento" | "general" | "reducida" | "adicional";

export function taxCode(rate: number): AgentTax {
  const code = TAX_CODES[String(Number(rate))];
  if (!code) throw new FiscalError("tasa_desconocida", `La impresora fiscal no tiene la tasa de ${rate} %.`);
  return code;
}

/** Factura como la devuelve fiscal_invoice (montos ya en moneda local). */
export interface FiscalInvoicePayload {
  sale_id: string;
  number: string;
  fiscal_status: "pending" | "printed";
  fiscal_number: string | null;
  fiscal_serial: string | null;
  currency: string;
  rate: number;
  total: number;
  igtf: number;
  payments: number;
  customer: { doc: string | null; name: string | null };
  lines: { tax_rate: number; price: number; qty: number; description: string }[];
}

export interface AgentInvoice {
  sale_id: string;
  cliente: { rif: string; nombre: string };
  lineas: { tasa: AgentTax; precio: number; cantidad: number; desc: string }[];
  pagos: { medio: string; monto: number }[];
}

/** Medio de pago de la impresora para el cierre de la factura. */
export const DEFAULT_PAYMENT_MEDIUM = "01";

export function buildAgentInvoice(payload: FiscalInvoicePayload): AgentInvoice {
  if (!payload.lines.length) throw new FiscalError("sin_lineas", "La venta no tiene líneas.");
  if (payload.igtf > 0 && !FISCAL_FEATURES.igtf) {
    throw new FiscalError("igtf_pendiente", "La factura fiscal con IGTF todavía no está disponible.");
  }
  if (payload.payments > 1 && !FISCAL_FEATURES.multiplePayments) {
    throw new FiscalError("pagos_multiples_pendiente", "La factura fiscal con varios medios de pago todavía no está disponible.");
  }
  const lineas = payload.lines.map((line, i) => {
    const precio = Number(line.price);
    if (!(precio > 0)) throw new FiscalError("precio_cero", `La línea ${i + 1} queda en 0 después del descuento.`);
    return { tasa: taxCode(Number(line.tax_rate)), precio, cantidad: Number(line.qty), desc: line.description };
  });
  return {
    sale_id: payload.sale_id,
    cliente: { rif: payload.customer.doc?.trim() ?? "", nombre: payload.customer.name?.trim() ?? "" },
    lineas,
    pagos: [{ medio: DEFAULT_PAYMENT_MEDIUM, monto: Number(payload.total) }],
  };
}

export interface AgentStatus {
  status: number;
  status_texto: string;
  error_impresora: number;
  error_texto: string;
  serial: string | null;
  ultima_factura: string | null;
}

export interface AgentPrinted {
  numero: string | null;
  serial: string | null;
  repetida: boolean;
  advertencia?: string;
}

/** La impresora puede tardar en cerrar una factura larga. */
const TIMEOUT_MS = 120_000;

async function callAgent<T>(pairing: AgentPairing, path: string, body?: unknown, fetcher: typeof fetch = fetch): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetcher(`${normalizeAgentUrl(pairing.url)}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "X-Agent-Key": pairing.key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new FiscalError("sin_respuesta", "El agente fiscal no respondió a tiempo. Revisa el papel antes de reintentar.");
    }
    throw new FiscalError("sin_agente", `No hay conexión con el agente fiscal de esta caja (${(err as Error).message}).`);
  } finally {
    clearTimeout(timer);
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Respuesta sin JSON: se informa por el código HTTP.
  }
  if (!res.ok || data.ok !== true) {
    throw new FiscalError(String(data.error ?? "agente"), String(data.mensaje ?? `El agente respondió ${res.status}.`), res.status);
  }
  return data as T;
}

export const agentStatus = (pairing: AgentPairing, fetcher?: typeof fetch) => callAgent<AgentStatus>(pairing, "/estado", undefined, fetcher);

export const agentInvoice = (pairing: AgentPairing, invoice: AgentInvoice, fetcher?: typeof fetch) =>
  callAgent<AgentPrinted>(pairing, "/factura", invoice, fetcher);

export const agentReportZ = (pairing: AgentPairing, fetcher?: typeof fetch) => callAgent<{ reporte: string }>(pairing, "/reporte-z", { confirmo: true }, fetcher);

export const agentReportX = (pairing: AgentPairing, fetcher?: typeof fetch) => callAgent<{ reporte: string }>(pairing, "/reporte-x", {}, fetcher);
