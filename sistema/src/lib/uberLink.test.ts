import { describe, expect, it } from "vitest";
import { buildUberLink, geocodeQueries } from "./uberLink";

describe("link do Uber", () => {
  it("leva latitude e longitude do destino", () => {
    const url = buildUberLink("Rua A 10, Itaitinga", "Entrega Ana", { lat: -3.97, lng: -38.53 });
    const q = new URL(url).searchParams;
    expect(q.get("dropoff[latitude]")).toBe("-3.97");
    expect(q.get("dropoff[longitude]")).toBe("-38.53");
    expect(q.get("dropoff[formatted_address]")).toBe("Rua A 10, Itaitinga");
    expect(q.get("pickup")).toBe("my_location");
  });
  it("tenta endereço inteiro, rua + cidade e CEP", () => {
    expect(geocodeQueries("Rua J 819, Barberia, Parque Santo Antônio, Itaitinga, 61880207")).toEqual([
      "Rua J 819, Barberia, Parque Santo Antônio, Itaitinga, Ceará, Brasil",
      "Rua J 819, Itaitinga, Ceará, Brasil",
      "61880-207, Brasil",
    ]);
  });
});
