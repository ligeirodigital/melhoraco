import { describe, expect, it } from "vitest";
import { deliveryArea } from "./deliveryArea";

describe("área de entrega", () => {
  it("região metropolitana: só Caucaia, Maracanaú e Eusébio (com ou sem acento)", () => {
    expect(deliveryArea("Rua A 10, Maracanaú")).toBe("metro");
    expect(deliveryArea("Caucaia")).toBe("metro");
    expect(deliveryArea("Av. B, Eusebio, CE")).toBe("metro");
  });
  it("Fortaleza e fora da entrega local", () => {
    expect(deliveryArea("Rua C, Aldeota, Fortaleza")).toBe("fortaleza");
    expect(deliveryArea("Pacatuba")).toBeNull();
    expect(deliveryArea("")).toBeNull();
  });
});
