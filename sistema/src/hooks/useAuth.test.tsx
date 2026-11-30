import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: string, session: unknown) => void;
let listener: Listener | null = null;
const session = { access_token: "t", user: { id: "u1", email: "melhoracooficial@gmail.com" } };

vi.mock("@/integrations/supabase/client", () => ({
  SUPABASE_URL: "https://x.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "k",
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session }, error: null })),
      onAuthStateChange: vi.fn((cb: Listener) => {
        listener = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      signOut: vi.fn(),
    },
  },
}));

import { AuthProvider, useAuth } from "./useAuth";

function Probe({ onRender }: { onRender: (loading: boolean) => void }) {
  const { loading } = useAuth();
  onRender(loading);
  return <span>{loading ? "carregando" : "pronto"}</span>;
}

describe("AuthProvider", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
  });

  it("não volta a mostrar 'carregando' quando o mesmo usuário é avisado de novo (aba volta a ficar visível)", async () => {
    const seen: boolean[] = [];
    render(<AuthProvider><Probe onRender={(l) => seen.push(l)} /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("pronto")).toBeTruthy());
    const before = seen.length;
    act(() => listener?.("SIGNED_IN", session));
    act(() => listener?.("INITIAL_SESSION", session));
    expect(seen.slice(before)).not.toContain(true);
    expect(screen.getByText("pronto")).toBeTruthy();
  });
});
