import { createRoot } from "react-dom/client";
import { HelmetProvider } from "react-helmet-async";
import App from "./App.tsx";
import "./index.css";

// Depois de uma publicação nova, a aba aberta ainda aponta para os arquivos antigos e a tela quebra
// ("Failed to fetch dynamically imported module"). Recarrega uma vez para pegar a versão nova.
window.addEventListener("vite:preloadError", (event) => {
  const key = "melhoraco-reloaded-at";
  const last = Number(sessionStorage.getItem(key) || 0);
  if (Date.now() - last < 60_000) return; // já recarregou há pouco: deixa a tela de erro aparecer
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById("root")!).render(
  <HelmetProvider>
    <App />
  </HelmetProvider>
);
