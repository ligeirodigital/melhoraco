// Fotos que os clientes mandaram depois do pós-venda ou da reativação (pasta privada), para usar nos anúncios.
import { useQuery } from "@tanstack/react-query";
import { Camera, Download } from "lucide-react";
import { format } from "date-fns";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";

interface Photo {
  id: string;
  storage_path: string;
  caption: string | null;
  created_at: string;
  contact_phone: string;
  client: { name: string } | null;
  url: string | null;
}

export function CustomerPhotos() {
  const photos = useQuery({
    queryKey: ["customer-photos"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_photos")
        .select("id, storage_path, caption, created_at, contact_phone, client:clients(name)")
        .order("created_at", { ascending: false })
        .limit(120);
      if (error) throw error;
      const rows = (data ?? []) as unknown as Omit<Photo, "url">[];
      if (!rows.length) return [] as Photo[];
      // Links temporários (1h): a pasta é privada.
      const { data: signed } = await supabase.storage.from("fotos-clientes").createSignedUrls(rows.map((r) => r.storage_path), 3600);
      const byPath = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
      return rows.map((r) => ({ ...r, url: byPath.get(r.storage_path) ?? null }));
    },
  });

  if (photos.isLoading) return <div className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-square" />)}</div>;
  if (photos.error) return <div className="p-6 text-sm text-destructive">Não foi possível carregar as fotos.</div>;
  if (!photos.data?.length) {
    return (
      <div className="p-10 text-center text-sm text-muted-foreground">
        <Camera className="w-10 h-10 mx-auto mb-3 opacity-30" />
        Nenhuma foto ainda. Quando um cliente responder o pós-venda ou a reativação com a foto do número instalado, ela aparece aqui.
      </div>
    );
  }
  return (
    <div className="p-4 space-y-3">
      <p className="text-xs text-muted-foreground">Use em anúncios só as fotos de quem autorizou na conversa (“se deixar, a gente posta”).</p>
      <ul className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {photos.data.map((p) => (
          <li key={p.id} className="rounded-2xl border bg-white overflow-hidden">
            {p.url ? <img src={p.url} alt={`Foto de ${p.client?.name ?? "cliente"}`} className="aspect-square w-full object-cover" loading="lazy" /> : <div className="aspect-square bg-slate-100" />}
            <div className="p-2 flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold truncate">{p.client?.name ?? p.contact_phone}</div>
                <div className="text-[11px] text-muted-foreground">{format(new Date(p.created_at), "dd/MM/yyyy")}</div>
              </div>
              {p.url && (
                <a href={p.url} download target="_blank" rel="noreferrer" className="p-1.5 rounded hover:bg-slate-100" aria-label="Baixar foto">
                  <Download className="w-4 h-4" />
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
