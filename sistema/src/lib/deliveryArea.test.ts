import { describe, expect, it } from "vitest";
import { deliveryArea } from "./deliveryArea";

describe("área de entrega", () => {
  it("região metropolitana inteira (com ou sem acento)", () => {
    expect(deliveryArea("Rua A 10, Maracanaú")).toBe("metro");
    expect(deliveryArea("Rua Joaquim Lopes da Costa 819, Parque Santo Antônio, Itaitinga, 61880207")).toBe("metro");
    expect(deliveryArea("Av X 5, Pacatuba - CE")).toBe("metro");
    expect(deliveryArea("Eusebio")).toBe("metro");
  });
  it("Fortaleza, inclusive rua com nome de cidade", () => {
    expect(deliveryArea("Rua C, Aldeota, Fortaleza")).toBe("fortaleza");
    expect(deliveryArea("Rua Caucaia 10, Centro, Fortaleza, 60000000")).toBe("fortaleza");
  });
  it("fora da entrega local", () => {
    expect(deliveryArea("Rua B, Centro, Quixadá")).toBeNull();
    expect(deliveryArea("")).toBeNull();
  });
});
