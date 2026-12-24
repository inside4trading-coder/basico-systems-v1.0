import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/core/supabase";
import { useTenant } from "@/core/tenant-context";
import { useEntitlements } from "@/core/useEntitlements";
import {
  agentInvoice,
  agentReportX,
  agentReportZ,
  buildAgentInvoice,
  FiscalError,
  readPairing,
  savePairing,
  type AgentPairing,
  type AgentPrinted,
  type FiscalInvoicePayload,
} from "./agent";

function asError(error: { message?: string } | null): Error {
  return new Error(error?.message ?? "Error desconocido");
}

/** El negocio tiene la impresora fiscal encendida (función del plan). */
export function useFiscalEnabled(): boolean {
  return useEntitlements().impresora_fiscal;
}

/** Emparejamiento de esta caja con su agente fiscal (guardado en el dispositivo). */
export function useAgentPairing() {
  const { active } = useTenant();
  const tenantId = active?.tenant.id ?? null;
  const [version, setVersion] = useState(0);
  const pairing = useMemo(() => (tenantId && version >= 0 ? readPairing(tenantId) : null), [tenantId, version]);
  const save = useCallback(
    (next: AgentPairing | null) => {
      if (!tenantId) return;
      savePairing(tenantId, next);
      setVersion((v) => v + 1);
    },
    [tenantId],
  );
  return { pairing, save };
}

export async function fetchFiscalInvoice(saleId: string): Promise<FiscalInvoicePayload> {
  const { data, error } = await supabase.rpc("fiscal_invoice", { p_sale_id: saleId });
  if (error) throw asError(error);
  return data as FiscalInvoicePayload;
}

async function markFiscal(saleId: string, result: { ok: true; printed: AgentPrinted } | { ok: false; error: string }) {
  const { error } = await supabase.rpc(
    "fiscal_mark",
    result.ok
      ? { p_sale_id: saleId, p_ok: true, p_number: result.printed.numero, p_serial: result.printed.serial }
      : { p_sale_id: saleId, p_ok: false, p_error: result.error },
  );
  if (error) throw asError(error);
}

export interface FiscalPrintResult {
  number: string | null;
  warning?: string;
}

/**
 * Manda la venta al agente y guarda el resultado. Si el agente ya la había
 * impreso (reintento), devuelve el mismo número sin imprimir otra vez.
 */
export async function printFiscal(saleId: string, pairing: AgentPairing): Promise<FiscalPrintResult> {
  const payload = await fetchFiscalInvoice(saleId);
  if (payload.fiscal_status === "printed") return { number: payload.fiscal_number };
  let printed: AgentPrinted;
  try {
    printed = await agentInvoice(pairing, buildAgentInvoice(payload));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markFiscal(saleId, { ok: false, error: message }).catch(() => undefined);
    throw err instanceof FiscalError ? err : new FiscalError("agente", message);
  }
  await markFiscal(saleId, { ok: true, printed });
  return { number: printed.numero, warning: printed.advertencia };
}

export interface SaleFiscalState {
  fiscal_status: "pending" | "printed" | null;
  fiscal_number: string | null;
  fiscal_error: string | null;
  document_kind: string;
  status: string;
}

export function useSaleFiscal(saleId: string | null) {
  return useQuery({
    enabled: Boolean(saleId),
    queryKey: ["pos", "fiscal", saleId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("fiscal_status, fiscal_number, fiscal_error, document_kind, status")
        .eq("id", saleId as string)
        .single();
      if (error) throw asError(error);
      return data as SaleFiscalState;
    },
  });
}

export function usePrintFiscal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ saleId, pairing }: { saleId: string; pairing: AgentPairing }) => printFiscal(saleId, pairing),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ["pos", "fiscal", vars.saleId] });
      qc.invalidateQueries({ queryKey: ["pos", "sales"] });
    },
  });
}

export function useReportX() {
  return useMutation({ mutationFn: (pairing: AgentPairing) => agentReportX(pairing) });
}

export function useReportZ() {
  return useMutation({ mutationFn: (pairing: AgentPairing) => agentReportZ(pairing) });
}
