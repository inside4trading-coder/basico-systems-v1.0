import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import PrintTestButton from "./PrintTestButton";

// api.ts crea el cliente de Supabase al importarse; aquí no hace falta.
vi.mock("@/core/supabase", () => ({ supabase: {} }));

const pairing = { url: "http://127.0.0.1:7357", key: "clave" };

function renderButton() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PrintTestButton pairing={pairing} />
    </QueryClientProvider>,
  );
  return screen.getByRole("button", { name: "Imprimir prueba" });
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PrintTestButton", () => {
  it("pide un solo reporte X aunque se pulse dos veces", async () => {
    let finish: (r: Response) => void = () => undefined;
    const fetcher = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>((resolve) => (finish = resolve)));
    vi.stubGlobal("fetch", fetcher);
    const success = vi.spyOn(toast, "success");

    const button = renderButton();
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("http://127.0.0.1:7357/reporte-x");

    finish(reply({ ok: true, reporte: "X" }));
    await waitFor(() => expect(success).toHaveBeenCalled());
    expect(button).toBeEnabled();
  });

  it("muestra el motivo si la impresora no responde", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ ok: false, error: "sin_impresora", mensaje: "La impresora no responde." }, 503)));
    const error = vi.spyOn(toast, "error");
    fireEvent.click(renderButton());
    await waitFor(() => expect(error).toHaveBeenCalledWith("No salió la prueba", { description: "La impresora no responde." }));
  });
});
