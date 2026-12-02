// Prévia da fachada (pública): GET /melhoraco-fachada-preview/866-15-bege.jpg → JPEG 1080×1080.
// Usada pelo robô do WhatsApp (envio por link) e por quem quiser mostrar a prévia no site.
import { initWasm, Resvg } from "npm:@resvg/resvg-wasm@2.6.2";
import jpeg from "npm:jpeg-js@0.4.4";
import { fachadaSvg, parsePreviewName, wallUrl, type WallColor } from "../_shared/fachadaPreview.ts";

const WASM = Deno.env.get("RESVG_WASM_URL") ?? "https://unpkg.com/@resvg/resvg-wasm@2.6.2/index_bg.wasm";
const ready = initWasm(WASM.startsWith("file:") ? Deno.readFile(new URL(WASM)) : fetch(WASM));
const walls = new Map<WallColor, string>();

async function wall(cor: WallColor): Promise<string> {
  const cached = walls.get(cor);
  if (cached) return cached;
  const base = Deno.env.get("FACHADA_WALL_BASE"); // só para teste local
  const src = base ? `${base}/parede-${cor}.jpg` : wallUrl(cor);
  const res = src.startsWith("file:") ? new Response(new Uint8Array(await Deno.readFile(new URL(src))).buffer) : await fetch(src);
  if (!res.ok) throw new Error(`parede ${cor}: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const uri = `data:image/jpeg;base64,${btoa(bin)}`;
  walls.set(cor, uri);
  return uri;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": "*" } });
  const url = new URL(req.url);
  const last = decodeURIComponent(url.pathname.split("/").pop() ?? "");
  const p = parsePreviewName(url.searchParams.get("n")
    ? `${url.searchParams.get("n")}-${url.searchParams.get("s") ?? 15}-${url.searchParams.get("cor") ?? "bege"}`
    : last);
  if (!p) return new Response("número inválido", { status: 400 });
  try {
    await ready;
    const svg = fachadaSvg(p.numero, p.size, p.cor, await wall(p.cor));
    const img = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
    const out = jpeg.encode({ data: img.pixels, width: img.width, height: img.height }, 85).data as Uint8Array;
    img.free();
    return new Response(new Uint8Array(out).buffer, {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Disposition": `inline; filename="melhoraco-${p.numero}-${p.size}cm.jpg"`,
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (e) {
    console.error("fachada-preview", (e as Error).message);
    return new Response("falha ao gerar a prévia", { status: 500 });
  }
});
