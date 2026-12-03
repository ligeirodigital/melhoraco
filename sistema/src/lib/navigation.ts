import {
  LayoutDashboard,
  FileSpreadsheet,
  Plus,
  CalendarClock,
  Users,
  Package,
  Settings,
  Store,
  ClipboardList,
  Activity,
  Receipt,
  Wallet,
  ShoppingBag,
  MessageCircle,
  KanbanSquare,
  Hammer,
  HandCoins,
  type LucideIcon,
} from "lucide-react";

export type NavSectionId =
  | "vendas"
  | "dashboard"
  | "novo"
  | "agenda"
  | "clientes"
  | "estoque"
  | "financeiro"
  | "calendario"
  | "loja"
  | "loja-admin"
  | "pagamentos"
  | "diagnosticos"
  | "ajustes"
  | "comissao"
  | "inv-vendas"
  | "inv-dashboard"
  | "whatsapp"
  | "crm"
  | "producao"
  | "cobrancas";

export interface NavItem {
  id: NavSectionId;
  label: string;
  /** Shorter label used on very small screens (bottom nav). */
  shortLabel?: string;
  path: string;
  icon: LucideIcon;
  /** Extra path prefixes that keep this section active. */
  matches?: string[];
  adminOnly?: boolean;
}

export interface NavPermissions {
  isAdmin?: boolean;
  /** Login de investidor (sem ser administrador): navegação reduzida ao painel de comissão. */
  isInvestor?: boolean;
  /** Investidor autorizado a cadastrar pedidos da empresa. */
  canCreateOrders?: boolean;
}

const COMISSAO: NavItem = { id: "comissao", label: "Minha comissão", shortLabel: "Comissão", path: "/investidor", icon: Wallet };
const INV_VENDAS: NavItem = { id: "inv-vendas", label: "Vendas", path: "/investidor/vendas", icon: ShoppingBag };
const INV_DASHBOARD: NavItem = { id: "inv-dashboard", label: "Dashboard", path: "/investidor/dashboard", icon: LayoutDashboard };
const INV_NOVO_PEDIDO: NavItem = { id: "novo", label: "Novo pedido", shortLabel: "Novo", path: "/new", icon: Plus };
const WHATSAPP: NavItem = { id: "whatsapp", label: "WhatsApp", shortLabel: "Zap", path: "/whatsapp", icon: MessageCircle };
const CRM: NavItem = { id: "crm", label: "CRM", path: "/crm", icon: KanbanSquare };
const PRODUCAO: NavItem = { id: "producao", label: "Produção", path: "/producao", icon: Hammer };
const COBRANCAS: NavItem = { id: "cobrancas", label: "Cobranças", path: "/cobrancas", icon: HandCoins };
const INVESTOR_NAV: NavItem[] = [COMISSAO, INV_VENDAS, INV_DASHBOARD];
/** Investidor que cadastra pedidos também atende o WhatsApp (no fim, para não mudar a barra principal). */
const investorNav = (perms: NavPermissions) =>
  perms.canCreateOrders ? [INV_NOVO_PEDIDO, ...INVESTOR_NAV] : INVESTOR_NAV;
const investorSecondary = (perms: NavPermissions) => (perms.canCreateOrders ? [WHATSAPP, CRM] : []);
const investorOnly = (perms: NavPermissions) => !!perms.isInvestor && !perms.isAdmin;

/** Daily-use destinations. */
const PRIMARY: NavItem[] = [
  { id: "vendas", label: "Orçamentos", shortLabel: "Vendas", path: "/", icon: FileSpreadsheet, matches: ["/quotes"] },
  { id: "dashboard", label: "Dashboard", shortLabel: "Painel", path: "/dashboard", icon: LayoutDashboard },
  { id: "novo", label: "Novo orçamento", shortLabel: "Novo", path: "/new", icon: Plus },
  { id: "agenda", label: "Agenda", path: "/agenda", icon: CalendarClock },
];

/** Recurring but secondary destinations (live in the "Mais" sheet on mobile). */
const SECONDARY: NavItem[] = [
  WHATSAPP,
  CRM,
  PRODUCAO,
  COBRANCAS,
  { id: "clientes", label: "Clientes", path: "/clients", icon: Users },
  { id: "estoque", label: "Estoque", path: "/inventory", icon: Package },
  { id: "loja", label: "Loja", path: "/loja", icon: Store },
  { id: "loja-admin", label: "Admin da loja", path: "/admin/loja", icon: ClipboardList, adminOnly: true },
  { id: "ajustes", label: "Ajustes", path: "/settings", icon: Settings },
];

const allowed = (items: NavItem[], perms: NavPermissions) =>
  items.filter((item) => !item.adminOnly || !!perms.isAdmin);

/** Destinations shown directly in the mobile bottom bar (max 4 + "Mais"). */
export function getPrimaryNav(perms: NavPermissions = {}): NavItem[] {
  if (investorOnly(perms)) return investorNav(perms);
  return allowed(PRIMARY, perms);
}

/** Destinations shown inside the mobile "Mais" sheet. */
export function getSecondaryNav(perms: NavPermissions = {}): NavItem[] {
  if (investorOnly(perms)) return investorSecondary(perms);
  return allowed(SECONDARY, perms);
}

/** Desktop sidebar: same information architecture, single list, no "Novo" (it has its own CTA). */
export function getSidebarNav(perms: NavPermissions = {}): NavItem[] {
  if (investorOnly(perms)) return [...investorNav(perms), ...investorSecondary(perms)];
  return [
    ...allowed(PRIMARY, perms).filter((i) => i.id !== "novo"),
    ...allowed(SECONDARY, perms),
  ];
}

/** True when `pathname` belongs to the given nav item (child routes included). */
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  const candidates = [item.path, ...(item.matches ?? [])];
  return candidates.some((base) => {
    if (base === "/") return pathname === "/";
    return pathname === base || pathname.startsWith(`${base}/`);
  });
}

/** Resolves which section is active for a pathname, most specific path wins. */
export function resolveActiveSection(
  pathname: string,
  perms: NavPermissions = {},
): NavSectionId | null {
  const items = [...getPrimaryNav(perms), ...getSecondaryNav(perms)];
  const matched = items.filter((item) => isNavItemActive(item, pathname));
  if (matched.length === 0) return null;
  return matched.sort((a, b) => b.path.length - a.path.length)[0].id;
}
