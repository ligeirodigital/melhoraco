import { useState } from "react";
import { Plus } from "lucide-react";

/** Número da casa em letras e algarismos (ex.: 245, 151A), sem espaços; até 8 caracteres. */
export function normalizeHouseNumber(value: string): string | null {
  const v = value.replace(/\s+/g, "").toUpperCase();
  return /^[0-9A-Z]{1,8}$/.test(v) ? v : null;
}

/**
 * Campo "número da casa" para os tamanhos sob encomenda (20, 30 cm, só face): o número inteiro entra como
 * UM item ("Números de inox 30 cm (245)") com a quantidade de dígitos, e o preço é por dígito.
 */
export function HouseNumberEntry({ onAdd }: { onAdd: (numero: string) => void }) {
  const [value, setValue] = useState("");
  const numero = normalizeHouseNumber(value);
  const invalid = value.trim().length > 0 && !numero;
  const add = () => {
    if (!numero) return;
    onAdd(numero);
    setValue("");
  };
  return (
    <div className="pl-4 space-y-1">
      <div className="flex gap-2">
        <input
          type="text"
          inputMode="text"
          aria-label="Número da casa"
          placeholder="Número da casa (ex.: 245)"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          className="flex-1 h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-black tracking-wider text-slate-900 outline-none focus:border-primary"
        />
        <button
          type="button"
          onClick={add}
          disabled={!numero}
          className="h-11 px-4 rounded-xl bg-primary text-white text-sm font-black flex items-center gap-1 disabled:opacity-40"
        >
          <Plus className="w-4 h-4" /> Adicionar
        </button>
      </div>
      {numero && <p className="text-[11px] font-bold text-slate-500">{numero.length} {numero.length === 1 ? "dígito" : "dígitos"} · entra como um produto só</p>}
      {invalid && <p className="text-[11px] font-bold text-red-500">Use só números e letras (ex.: 151A).</p>}
    </div>
  );
}
