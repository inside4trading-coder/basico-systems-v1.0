import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useAgentPairing, useFiscalEnabled, useReportZ } from "./api";

/** Reporte Z de la impresora fiscal de esta caja (cierra el día fiscal). */
export default function ReportZButton() {
  const enabled = useFiscalEnabled();
  const { pairing } = useAgentPairing();
  const report = useReportZ();
  const [confirming, setConfirming] = useState(false);

  if (!enabled || !pairing) return null;

  return (
    <>
      <Button type="button" variant="outline" className="h-12 w-full" disabled={report.isPending} onClick={() => setConfirming(true)}>
        {report.isPending ? "Imprimiendo reporte Z…" : report.isSuccess ? "Reporte Z impreso" : "Reporte Z"}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Imprimir el reporte Z?</AlertDialogTitle>
            <AlertDialogDescription>
              El reporte Z cierra el día fiscal de la impresora y no se puede deshacer. Hazlo una sola vez, al final del día, después de la
              última factura.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                report.mutate(pairing, {
                  onSuccess: () => toast.success("Reporte Z impreso"),
                  onError: (err) => toast.error("No salió el reporte Z", { description: err.message }),
                })
              }
            >
              Imprimir reporte Z
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
