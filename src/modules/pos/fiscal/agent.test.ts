import { describe, expect, it, vi } from "vitest";
import {
  agentInvoice,
  agentReportX,
  agentStatus,
  buildAgentInvoice,
  FiscalError,
  normalizeAgentUrl,
  readPairing,
  savePairing,
  taxCode,
  type FiscalInvoicePayload,
} from "./agent";

const payload = (over: Partial<FiscalInvoicePayload> = {}): FiscalInvoicePayload => ({
  sale_id: "11111111-1111-1111-1111-111111111111",
  number: "V-000001",
  fiscal_status: "pending",
  fiscal_number: null,
  fiscal_serial: null,
  currency: "VES",
  rate: 880,
  total: 18374.4,
  igtf: 0,
  payments: 1,
  customer: { doc: " V-12345678 ", name: "Cliente de prueba" },
  lines: [{ tax_rate: 16, price: 7920, qty: 2, description: "Filtro" }],
  ...over,
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("taxCode", () => {
  it("lleva cada tasa de IVA a la tasa de la impresora", () => {
    expect(taxCode(0)).toBe("exento");
    expect(taxCode(16)).toBe("general");
    expect(taxCode(8)).toBe("reducida");
    expect(taxCode(31)).toBe("adicional");
  });

  it("rechaza una tasa que la impresora no tiene", () => {
    expect(() => taxCode(12)).toThrow("no tiene la tasa de 12 %");
  });
});

describe("buildAgentInvoice", () => {
  it("arma la factura del agente con un solo pago por el total", () => {
    expect(buildAgentInvoice(payload())).toEqual({
      sale_id: "11111111-1111-1111-1111-111111111111",
      cliente: { rif: "V-12345678", nombre: "Cliente de prueba" },
      lineas: [{ tasa: "general", precio: 7920, cantidad: 2, desc: "Filtro" }],
      pagos: [{ medio: "01", monto: 18374.4 }],
    });
  });

  it("deja el cliente vacío para que el agente use consumidor final", () => {
    expect(buildAgentInvoice(payload({ customer: { doc: null, name: null } })).cliente).toEqual({ rif: "", nombre: "" });
  });

  it("no imprime todavía ventas con IGTF", () => {
    expect(() => buildAgentInvoice(payload({ igtf: 10 }))).toThrow(FiscalError);
  });

  it("no imprime todavía ventas con varios medios de pago", () => {
    expect(() => buildAgentInvoice(payload({ payments: 2 }))).toThrow("varios medios de pago");
  });

  it("rechaza una línea que queda en cero", () => {
    expect(() => buildAgentInvoice(payload({ lines: [{ tax_rate: 16, price: 0, qty: 1, description: "Regalo" }] }))).toThrow("línea 1");
  });
});

describe("emparejamiento", () => {
  it("solo acepta el agente de esta PC", () => {
    expect(normalizeAgentUrl("http://127.0.0.1:7357/")).toBe("http://127.0.0.1:7357");
    expect(normalizeAgentUrl("http://localhost:7357")).toBe("http://localhost:7357");
    expect(normalizeAgentUrl("")).toBe("http://127.0.0.1:7357");
    expect(() => normalizeAgentUrl("http://192.168.1.5:7357")).toThrow("esta PC");
    expect(() => normalizeAgentUrl("https://127.0.0.1:7357")).toThrow("esta PC");
  });

  it("guarda y borra el emparejamiento por negocio", () => {
    const storage = memoryStorage();
    savePairing("t1", { url: "http://127.0.0.1:7357/", key: " abc " }, storage);
    expect(readPairing("t1", storage)).toEqual({ url: "http://127.0.0.1:7357", key: "abc" });
    expect(readPairing("t2", storage)).toBeNull();
    savePairing("t1", null, storage);
    expect(readPairing("t1", storage)).toBeNull();
  });
});

describe("llamadas al agente", () => {
  const pairing = { url: "http://127.0.0.1:7357", key: "clave" };

  it("manda la clave y el JSON de la factura", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ok: true, numero: "00000012", serial: "Z1", repetida: false }), { status: 200 }));
    const printed = await agentInvoice(pairing, buildAgentInvoice(payload()), fetcher as unknown as typeof fetch);
    expect(printed.numero).toBe("00000012");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:7357/factura");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-Agent-Key"]).toBe("clave");
  });

  it("la impresión de prueba pide el reporte X, nunca el Z ni una factura", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, reporte: "X" }), { status: 200 }));
    await agentReportX({ url: "http://127.0.0.1:7357", key: "clave" }, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("http://127.0.0.1:7357/reporte-x");
    expect(fetcher.mock.calls[0][1].method).toBe("POST");
  });

  it("convierte la respuesta de error del agente en FiscalError", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "sin_impresora", mensaje: "No responde." }), { status: 503 }));
    await expect(agentStatus(pairing, fetcher as unknown as typeof fetch)).rejects.toMatchObject({ code: "sin_impresora", status: 503, message: "No responde." });
  });

  it("explica cuando el agente no está corriendo", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(agentStatus(pairing, fetcher as unknown as typeof fetch)).rejects.toMatchObject({ code: "sin_agente" });
  });
});
