import { describe, expect, it } from "vitest";
import { summarizeItems } from "./payLink";

describe("summarizeItems", () => {
  it("junta os dígitos do mesmo tamanho numa linha", () => {
    expect(summarizeItems([
      { name: "Números de inox 15 cm (7)", quantity: 1 },
      { name: "Números de inox 15 cm (0)", quantity: 1 },
      { name: "Instalação", quantity: 1 },
      { name: "Placa", quantity: 2 },
    ])).toEqual(["Números de inox 15 cm: 7, 0", "Instalação", "2× Placa"]);
  });
});
