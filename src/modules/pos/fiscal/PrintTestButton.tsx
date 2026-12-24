import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { AgentPairing } from "./agent";
import { useReportX } from "./api";

/** Impresión de prueba: un reporte X. Sale en papel, no es fiscal y no cierra el día. */
export default function PrintTestButton({ pairing }: { pairing: AgentPairing }) {
  const report = useReportX();
  return (
    <Button
      type="button"
      variant="outline"
      disabled={report.isPending}
      onClick={() =>
        report.mutate(pairing, {
          onSuccess: () => toast.success("Prueba enviada", { description: "Revisa que haya salido el reporte X en papel." }),
          onError: (err) => toast.error("No salió la prueba", { description: err.message }),
        })
      }
    >
      {report.isPending ? "Imprimiendo…" : "Imprimir prueba"}
    </Button>
  );
}
