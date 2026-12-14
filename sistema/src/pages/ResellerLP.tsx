import { Helmet } from "react-helmet-async";
import { MessageCircle, Package, CreditCard, Truck, ChevronDown } from "lucide-react";
import logo from "@/assets/logo.jfif";
import { FAQ_DATA, MIN_ORDER, PRICING_DATA, RESELLER_WHATSAPP_LINK } from "@/components/reseller/ResellerData";

const brl = (v: number) => `R$${v.toLocaleString("pt-BR", { minimumFractionDigits: 0 })}`;
const lowest = PRICING_DATA[PRICING_DATA.length - 1];
const PRODUCT_PHOTO =
  "https://wogunbzijppmeuleitjq.supabase.co/storage/v1/object/public/temp-images/7140f98a-d6dc-439d-9633-98de4e3c68f3.png";

/** Botão de WhatsApp da revenda (mesmo link em toda a página). */
const BuyButton = ({ label = "Fazer pedido no WhatsApp", className = "" }: { label?: string; className?: string }) => (
  <a
    href={RESELLER_WHATSAPP_LINK}
    target="_blank"
    rel="noopener noreferrer"
    className={`inline-flex items-center justify-center gap-2 rounded-xl bg-green-600 px-6 h-14 text-base font-bold text-white shadow-lg hover:bg-green-500 transition-colors ${className}`}
  >
    <MessageCircle className="w-5 h-5" /> {label}
  </a>
);

/**
 * Página de revendedores: direto ao ponto — quanto custa, pedido mínimo e como comprar.
 */
const ResellerLP = () => (
  <div className="min-h-screen bg-white text-slate-900">
    <Helmet>
      <title>Revenda Melhoraço | Números de casa em inox no atacado</title>
      <meta
        name="description"
        content={`Números de casa em inox para revenda a partir de ${brl(lowest.face)} por número. Pedido mínimo de ${MIN_ORDER} números. Compra pelo WhatsApp, direto da fábrica em Fortaleza.`}
      />
    </Helmet>

    <header className="sticky top-0 z-40 bg-white/90 backdrop-blur border-b border-slate-100">
      <div className="mx-auto max-w-5xl px-4 h-16 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <img src={logo} alt="Melhoraço" width={36} height={36} className="rounded-lg" decoding="async" />
          <span className="font-black tracking-tight">MELHORAÇO</span>
          <span className="hidden sm:inline text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Revenda</span>
        </div>
        <a href="#precos" className="text-sm font-bold text-slate-600 hover:text-slate-900">Ver preços</a>
      </div>
    </header>

    <main>
      {/* 1 · Resumo: o que é, a partir de quanto, mínimo e como comprar */}
      <section className="mx-auto max-w-5xl px-4 pt-10 pb-12 grid md:grid-cols-2 gap-10 items-center">
        <div className="space-y-6">
          <h1 className="text-4xl md:text-5xl font-black leading-tight tracking-tight">
            Números de casa em inox para revenda
          </h1>
          <p className="text-lg text-slate-600">
            Compre direto da fábrica em Fortaleza, no atacado, e revenda com margem.
          </p>
          <ul className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <li className="rounded-xl border border-slate-200 p-4">
              <span className="block text-xs font-bold uppercase tracking-widest text-slate-400">A partir de</span>
              <span className="block text-2xl font-black">{brl(lowest.face)}</span>
              <span className="block text-xs text-slate-500">por número</span>
            </li>
            <li className="rounded-xl border border-slate-200 p-4">
              <span className="block text-xs font-bold uppercase tracking-widest text-slate-400">Pedido mínimo</span>
              <span className="block text-2xl font-black">{MIN_ORDER}</span>
              <span className="block text-xs text-slate-500">números (dígitos)</span>
            </li>
            <li className="rounded-xl border border-slate-200 p-4">
              <span className="block text-xs font-bold uppercase tracking-widest text-slate-400">Como comprar</span>
              <span className="block text-2xl font-black">WhatsApp</span>
              <span className="block text-xs text-slate-500">Pix ou cartão até 12x</span>
            </li>
          </ul>
          <BuyButton className="w-full sm:w-auto" />
        </div>
        <img
          src={PRODUCT_PHOTO}
          alt="Números de casa em inox polido Melhoraço"
          className="w-full rounded-2xl border border-slate-100 shadow-xl"
          width={1200}
          height={800}
          decoding="async"
        />
      </section>

      {/* 2 · Preços */}
      <section id="precos" className="bg-slate-50 border-y border-slate-100 scroll-mt-16">
        <div className="mx-auto max-w-5xl px-4 py-14 space-y-6">
          <div>
            <h2 className="text-3xl font-black tracking-tight">Preço por número</h2>
            <p className="text-slate-600 mt-1">Quanto mais números no pedido, menor o preço de cada um. Inox polido, 15 cm.</p>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <p className="font-black">Chapa recortada</p>
              <p className="text-sm text-slate-600">Só a frente do número, recortada na chapa de inox, sem relevo.</p>
            </div>
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <p className="font-black">Letra caixa 3D</p>
              <p className="text-sm text-slate-600">Número com relevo (laterais), mais destaque na fachada.</p>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <table className="w-full text-left">
              <thead className="bg-slate-900 text-white text-xs uppercase tracking-widest">
                <tr>
                  <th className="p-4 font-bold">Pedido</th>
                  <th className="p-4 font-bold text-right">Chapa recortada</th>
                  <th className="p-4 font-bold text-right">Letra caixa 3D</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {PRICING_DATA.map((row, i) => (
                  <tr key={row.qty} className={i === PRICING_DATA.length - 1 ? "bg-green-50" : ""}>
                    <td className="p-4 font-semibold text-slate-700">{row.qty}</td>
                    <td className="p-4 text-right text-lg font-black">{brl(row.face)}</td>
                    <td className="p-4 text-right text-lg font-black">{brl(row.caixa)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-sm text-slate-600">
            <strong>Exemplo:</strong> 20 números em letra caixa 3D = 20 × {brl(PRICING_DATA[1].caixa)} ={" "}
            <strong>{brl(20 * PRICING_DATA[1].caixa)}</strong>. Valores por número; frete à parte.
          </p>
        </div>
      </section>

      {/* 3 · Como comprar */}
      <section className="mx-auto max-w-5xl px-4 py-14 space-y-8">
        <h2 className="text-3xl font-black tracking-tight">Como comprar</h2>
        <ol className="grid md:grid-cols-3 gap-4">
          {[
            { icon: MessageCircle, title: "Chame no WhatsApp", text: `Mande os números que você precisa (mínimo ${MIN_ORDER}) e o modelo: chapa recortada ou letra caixa 3D.` },
            { icon: CreditCard, title: "Receba o valor e pague", text: "Passamos o total com o frete. Você paga no Pix ou no cartão em até 12x." },
            { icon: Truck, title: "Produzimos e enviamos", text: "Produção em 3 a 5 dias úteis. Enviamos para todo o Brasil." },
          ].map(({ icon: Icon, title, text }, i) => (
            <li key={title} className="rounded-2xl border border-slate-200 p-5 space-y-2">
              <div className="flex items-center gap-3">
                <span className="w-8 h-8 rounded-full bg-slate-900 text-white grid place-items-center text-sm font-black">{i + 1}</span>
                <Icon className="w-5 h-5 text-slate-400" />
              </div>
              <p className="font-black text-lg">{title}</p>
              <p className="text-sm text-slate-600">{text}</p>
            </li>
          ))}
        </ol>
        <BuyButton className="w-full sm:w-auto" />
      </section>

      {/* 4 · Dúvidas rápidas */}
      <section className="bg-slate-50 border-t border-slate-100">
        <div className="mx-auto max-w-3xl px-4 py-14 space-y-4">
          <h2 className="text-3xl font-black tracking-tight">Dúvidas rápidas</h2>
          <div className="space-y-2">
            {FAQ_DATA.map((item) => (
              <details key={item.question} className="group rounded-xl bg-white border border-slate-200">
                <summary className="flex items-center justify-between gap-3 p-4 cursor-pointer list-none font-bold">
                  {item.question}
                  <ChevronDown className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180" />
                </summary>
                <p className="px-4 pb-4 text-slate-600">{item.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* 5 · Fechamento */}
      <section className="mx-auto max-w-5xl px-4 py-14 text-center space-y-5">
        <Package className="w-10 h-10 mx-auto text-slate-300" />
        <h2 className="text-3xl font-black tracking-tight">Pronto para fazer seu pedido?</h2>
        <p className="text-slate-600">
          A partir de {brl(lowest.face)} por número · mínimo de {MIN_ORDER} números · resposta pelo WhatsApp.
        </p>
        <BuyButton />
      </section>
    </main>

    <footer className="border-t border-slate-100 py-8 px-4 text-center text-xs text-slate-400">
      Melhoraço · Fábrica em Fortaleza, CE · desde 2011 · CNPJ 14.113.210/0001-09
    </footer>

    {/* Botão fixo no celular */}
    <div className="sm:hidden fixed bottom-0 inset-x-0 z-40 p-3 bg-white/95 border-t border-slate-200 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
      <BuyButton className="w-full" />
    </div>
    <div className="sm:hidden h-24" aria-hidden />
  </div>
);

export default ResellerLP;
