import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import NoAccountsNotice, { ACCOUNTS_TAB_PATH } from "./NoAccountsNotice";

function renderNotice(action: "cobros" | "pagos") {
  return render(
    <MemoryRouter>
      <NoAccountsNotice action={action} />
    </MemoryRouter>,
  );
}

describe("NoAccountsNotice", () => {
  it("explains why collections are blocked", () => {
    renderNotice("cobros");
    expect(screen.getByRole("status")).toHaveTextContent("Para registrar cobros necesitas al menos una cuenta activa");
  });

  it("explains why payments are blocked", () => {
    renderNotice("pagos");
    expect(screen.getByRole("status")).toHaveTextContent("Para registrar pagos necesitas al menos una cuenta activa");
  });

  it("links straight to the accounts tab", () => {
    renderNotice("pagos");
    expect(screen.getByRole("link", { name: "Crear cuenta" })).toHaveAttribute("href", ACCOUNTS_TAB_PATH);
  });

  it("points at the accounts tab of Administración", () => {
    expect(ACCOUNTS_TAB_PATH).toBe("/administracion?tab=accounts");
  });
});
