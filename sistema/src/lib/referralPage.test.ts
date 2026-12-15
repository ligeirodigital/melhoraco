import { describe, expect, it } from "vitest";
import { referralMessage, referrerLabel } from "./referralPage";

describe("página de indicação", () => {
  it("nome de quem indicou", () => {
    expect(referrerLabel("anna")).toBe("Anna");
    expect(referrerLabel("❤️🤍")).toBe("Um amigo");
  });
  it("mensagem pronta com código e número", () => {
    expect(referralMessage("Anna", "ANNA59", "125")).toBe("Oi! Vim pela indicação de Anna (código ANNA59) e quero os números 125");
    expect(referralMessage(null, "AMIGO12", "")).toBe("Oi! Vim pela indicação de um amigo (código AMIGO12)");
  });
});
