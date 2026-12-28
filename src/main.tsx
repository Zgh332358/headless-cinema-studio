import * as Tooltip from "@radix-ui/react-tooltip";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import App from "./App";
import { I18nProvider } from "./lib/i18n";
import { ThemeProvider, useTheme } from "./lib/theme";
import "./index.css";

function ThemedToaster() {
  const { theme } = useTheme();
  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      toastOptions={{
        style: {
          background: "var(--hc-surface)",
          border: "1px solid var(--hc-border-strong)",
          borderRadius: "10px",
          color: "var(--hc-text)",
          fontSize: "12px",
          boxShadow: "var(--hc-popover-shadow)",
        },
      }}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <Tooltip.Provider delayDuration={240}>
          <App />
          <ThemedToaster />
        </Tooltip.Provider>
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>,
);
