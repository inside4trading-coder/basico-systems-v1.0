import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { agentStatus, DEFAULT_AGENT_URL, normalizeAgentUrl, type AgentStatus } from "@/modules/pos/fiscal/agent";
import { useAgentPairing } from "@/modules/pos/fiscal/api";
import PrintTestButton from "@/modules/pos/fiscal/PrintTestButton";

/**
 * Impresora fiscal en esta caja: se empareja el navegador con el agente local
 * (dirección y clave de agente.ini). Se guarda solo en este dispositivo.
 */
export default function FiscalPrinterSection() {
  const { pairing, save } = useAgentPairing();
  const [url, setUrl] = useState(pairing?.url ?? DEFAULT_AGENT_URL);
  const [key, setKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<AgentStatus | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      const clean = normalizeAgentUrl(url);
      if (!key.trim() && !pairing) return toast.error("Falta la clave del agente");
      save({ url: clean, key: key.trim() || (pairing?.key ?? "") });
      setKey("");
      setStatus(null);
      toast.success("Caja emparejada con el agente fiscal");
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const test = async () => {
    if (!pairing) return;
    setTesting(true);
    setStatus(null);
    try {
      setStatus(await agentStatus(pairing));
    } catch (err) {
      toast.error("El agente no respondió", { description: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card className="space-y-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="mono-cap text-xs text-muted-foreground">Impresora fiscal en esta caja</p>
        {pairing ? <Badge>Emparejada</Badge> : <Badge variant="outline">Sin emparejar</Badge>}
      </div>
      <p className="text-xs text-muted-foreground">
        Las ventas con factura se mandan al agente fiscal instalado en esta PC. La dirección y la clave están en el archivo
        agente.ini del agente. Esto se guarda solo en este dispositivo: hazlo en la PC de cada caja.
      </p>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="fiscal-url">Dirección del agente</Label>
          <Input id="fiscal-url" className="w-56" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={DEFAULT_AGENT_URL} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="fiscal-key">Clave del agente</Label>
          <Input
            id="fiscal-key"
            className="w-56"
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={pairing ? "Guardada" : ""}
          />
        </div>
        <Button type="submit" variant="outline">
          Guardar en esta caja
        </Button>
        {pairing && (
          <>
            <Button type="button" variant="outline" disabled={testing} onClick={test}>
              {testing ? "Probando…" : "Probar conexión"}
            </Button>
            <PrintTestButton pairing={pairing} />
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                save(null);
                setStatus(null);
              }}
            >
              Quitar
            </Button>
          </>
        )}
      </form>
      {pairing && (
        <p className="text-xs text-muted-foreground">
          «Imprimir prueba» saca un reporte X: el resumen del día en papel. No es una factura y no cierra el día fiscal.
        </p>
      )}
      {status && (
        <div className="space-y-1 rounded-lg border p-3 text-sm" role="status">
          <p>
            Impresora conectada · <span className="mono">{status.status_texto || `estado ${status.status}`}</span>
          </p>
          {status.error_impresora !== 0 && <p className="text-destructive">Error {status.error_impresora}: {status.error_texto}</p>}
          <p className="text-xs text-muted-foreground">
            Serial <span className="mono">{status.serial ?? "—"}</span> · Última factura <span className="mono">{status.ultima_factura ?? "—"}</span>
          </p>
        </div>
      )}
    </Card>
  );
}
