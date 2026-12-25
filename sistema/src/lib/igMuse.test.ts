import { describe, expect, it } from "vitest";
import { igMuseAttribution, igMuseCodeFromUtm, parseIgMuseCode, shouldApplyIgMuse } from "./igMuse";

describe("parseIgMuseCode", () => {
  it("reconhece código de post/direct/story com data, em qualquer caixa", () => {
    expect(parseIgMuseCode("Olá! Código: IG-MUSE-POST-20261226. Meu número é 245")).toBe("IG-MUSE-POST-20261226");
    expect(parseIgMuseCode("vim do instagram ig-muse-direct-20261226")).toBe("IG-MUSE-DIRECT-20261226");
    expect(parseIgMuseCode("Código: IG-MUSE-STORY-20261226")).toBe("IG-MUSE-STORY-20261226");
  });
  it("reconhece código da bio e código puro", () => {
    expect(parseIgMuseCode("Código: IG-MUSE-BIO")).toBe("IG-MUSE-BIO");
    expect(parseIgMuseCode("IG-MUSE")).toBe("IG-MUSE");
  });
  it("não inventa código onde não há", () => {
    expect(parseIgMuseCode("Quero orçamento do número 245")).toBeNull();
    expect(parseIgMuseCode("Referência: MZ-ABCDEF")).toBeNull();
    expect(parseIgMuseCode("")).toBeNull();
    expect(parseIgMuseCode(null)).toBeNull();
    expect(parseIgMuseCode(undefined)).toBeNull();
  });
  it("pega o primeiro código quando há mais de um (primeiro toque)", () => {
    expect(parseIgMuseCode("IG-MUSE-POST-20261226 depois IG-MUSE-STORY-20261227")).toBe("IG-MUSE-POST-20261226");
  });
});

describe("igMuseCodeFromUtm", () => {
  it("deriva o código do utm_content da campanha do Muse", () => {
    expect(igMuseCodeFromUtm("muse_instagram", "bio")).toBe("IG-MUSE-BIO");
    expect(igMuseCodeFromUtm("muse_instagram", "story_20261226")).toBe("IG-MUSE-STORY-20261226");
    expect(igMuseCodeFromUtm("muse_instagram", "post_20261226")).toBe("IG-MUSE-POST-20261226");
    expect(igMuseCodeFromUtm("muse_instagram", null)).toBe("IG-MUSE");
  });
  it("fora da campanha do Muse não gera código", () => {
    expect(igMuseCodeFromUtm("natal2026", "bio")).toBeNull();
    expect(igMuseCodeFromUtm(null, "bio")).toBeNull();
  });
});

describe("igMuseAttribution / primeiro toque", () => {
  it("monta os campos attr_* do plano", () => {
    expect(igMuseAttribution("IG-MUSE-POST-20261226")).toEqual({
      attr_channel: "Instagram orgânico (Muse)",
      attr_campaign: "muse_instagram",
      attr_click_ref: "IG-MUSE-POST-20261226",
      attr_method: "codigo_mensagem",
    });
    expect(igMuseAttribution("sem código")).toBeNull();
  });
  it("não sobrescreve atribuição com evidência nem manual", () => {
    expect(shouldApplyIgMuse(null)).toBe(true);
    expect(shouldApplyIgMuse("sem_evidencia")).toBe(true);
    expect(shouldApplyIgMuse("origem_registrada")).toBe(true);
    expect(shouldApplyIgMuse("manual")).toBe(false);
    expect(shouldApplyIgMuse("lead")).toBe(false);
    expect(shouldApplyIgMuse("codigo_mensagem")).toBe(false);
  });
});
