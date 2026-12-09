/**
 * Aviso para cuando no hay cuentas (caja o banco) activas: sin una cuenta no
 * se puede registrar un cobro ni un pago, y el botón desactivado solo no dice
 * por qué. Lleva directo a Administración → Cuentas.
 */
import { Wallet } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

export const ACCOUNTS_TAB_PATH = "/administracion?tab=accounts";

export default function NoAccountsNotice({ action }: { action: "cobros" | "pagos" }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
      <Wallet className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-2">
        <p>
          Para registrar {action} necesitas al menos una cuenta activa (caja, banco o billetera). El dinero entra o sale de esa cuenta.
        </p>
        <Button asChild size="sm" variant="outline">
          <Link to={ACCOUNTS_TAB_PATH}>Crear cuenta</Link>
        </Button>
      </div>
    </div>
  );
}
