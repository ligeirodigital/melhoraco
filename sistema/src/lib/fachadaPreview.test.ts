import { describe, expect, it } from "vitest";
import {
  fachadaSvg,
  parsePreviewName,
  previewUrl,
  renderPreviewCaption,
} from "../../supabase/functions/_shared/fachadaPreview";

describe("parsePreviewName", () => {
  it("lê número, tamanho e cor do nome do arquivo", () => {
    expect(parsePreviewName("866-15-bege.jpg")).toEqual({ numero: "866", size: 15, cor: "bege" });
    expect(parsePreviewName("1045-30-grafite.jpg")).toEqual({ numero: "1045", size: 30, cor: "grafite" });
  });
  it("usa 15 cm e parede bege quando falta", () => {
    expect(parsePreviewName("7")).toEqual({ numero: "7", size: 15, cor: "bege" });
    expect(parsePreviewName("25-20.jpg")).toEqual({ numero: "25", size: 20, cor: "bege" });
  });
  it("recusa o que não é número de casa", () => {
    expect(parsePreviewName("abc.jpg")).toBeNull();
    expect(parsePreviewName("123456-15-bege.jpg")).toBeNull();
    expect(parsePreviewName("12-25-bege.jpg")).toBeNull();
    expect(parsePreviewName("12-15-roxo.jpg")).toBeNull();
    expect(parsePreviewName("../12")).toBeNull();
  });
});

describe("previewUrl", () => {
  it("termina em .jpg para o WhatsApp tratar como foto", () => {
    expect(previewUrl("https://x.supabase.co/", "866")).toBe(
      "https://x.supabase.co/functions/v1/melhoraco-fachada-preview/866-15-bege.jpg",
    );
    expect(previewUrl("https://x.supabase.co", "12", 30, "grafite")).toMatch(/\/12-30-grafite\.jpg$/);
    expect(previewUrl("https://x.supabase.co", "12", 25)).toMatch(/\/12-15-bege\.jpg$/);
  });
});

describe("renderPreviewCaption", () => {
  it("troca {numero} e {tamanho}", () => {
    expect(renderPreviewCaption("Prévia do *{numero}* de {tamanho} cm", "866", 20)).toBe("Prévia do *866* de 20 cm");
  });
});

describe("fachadaSvg", () => {
  it("desenha um contorno por algarismo, a parede e a régua", () => {
    const svg = fachadaSvg("1045", 30, "grafite", "data:image/jpeg;base64,AA");
    expect(svg.startsWith("<svg")).toBe(true);
    const num = svg.slice(svg.indexOf('<g id="num">'), svg.indexOf("</g>", svg.indexOf('<g id="num">')));
    expect(num.match(/<path /g)).toHaveLength(4);
    expect(svg).toContain('href="data:image/jpeg;base64,AA"');
    expect(svg).toContain("#e8edf2"); // régua clara em parede escura
  });
  it("número comprido continua dentro da imagem", () => {
    const svg = fachadaSvg("88888", 30, "bege", "x");
    const xs = [...svg.matchAll(/translate\(([\d.]+) /g)].map((m) => Number(m[1]));
    expect(Math.min(...xs)).toBeGreaterThan(0);
    expect(Math.max(...xs)).toBeLessThan(1080);
  });
});
