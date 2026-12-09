import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAgentPairing, useFiscalEnabled, usePrintFiscal, useSaleFiscal } from "./api";

/**
 * Estado fiscal de una venta en el recibo. Con `auto`, la venta recién cobrada
 * se manda sola al agente una vez; si falla queda «Pendiente fiscal» con el
 * botón para reintentar.
 */
export default function FiscalBlock({ saleId, auto = false }: { saleId: string; auto?: boolean }) {
  const enabled = useFiscalEnabled();
  const { pairing } = useAgentPairing();
  const fiscal = useSaleFiscal(enabled ? saleId : null);
  const print = usePrintFiscal();
  const sent = useRef<string | null>(null);

  const status = fiscal.data?.fiscal_status ?? null;
  const send = () => {
    if (!pairing) return;
    print.mutate(
      { saleId, pairing },
      {
        onSuccess: (r) => {
          toast.success(r.number ? `Factura fiscal ${r.number}` : "Factura fiscal impresa");
          if (r.warning) toast.warning(r.warning);
        },
        onError: (err) => toast.error("No salió la factura fiscal", { description: err.message }),
      },
    );
  };

  useEffect(() => {
    if (!auto || !pairing || status !== "pending" || sent.current === saleId) return;
    sent.current = saleId;
    send();
    // send solo depende de saleId y pairing, que ya están en la lista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, pairing, status, saleId]);

  if (!enabled || !fiscal.data || status === null) return null;

  if (status === "printed") {
    return (
      <p className="flex items-center justify-center gap-2 text-sm" role="status">
        <Badge>Fiscal</Badge>
        Factura fiscal <span className="mono">{fiscal.data.fiscal_number ?? "impresa (número en el papel)"}</span>
      </p>
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-dashed p-3 text-sm" role="status">
      <p className="flex items-center gap-2">
        <Badge variant="outline">Pendiente fiscal</Badge>
        {print.isPending ? "Imprimiendo en la impresora fiscal…" : "La factura fiscal no se ha impreso."}
      </p>
      {!print.isPending && fiscal.data.fiscal_error && <p className="text-xs text-muted-foreground">Último intento: {fiscal.data.fiscal_error}</p>}
      {pairing ? (
        <Button variant="outline" className="w-full" disabled={print.isPending} onClick={send}>
          Reimprimir fiscal
        </Button>
      ) : (
        <p className="text-xs text-muted-foreground">Esta caja no está emparejada con la impresora fiscal (Configuración → Impresora fiscal).</p>
      )}
    </div>
  );
}
