import * as Tooltip from "@radix-ui/react-tooltip";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import App from "./App";
import { I18nProvider } from "./lib/i18n";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <Tooltip.Provider delayDuration={280}>
        <App />
        <Toaster
          theme="dark"
          position="bottom-right"
          toastOptions={{
            style: {
              background: "#171615",
              border: "1px solid #2b2927",
              borderRadius: "6px",
              color: "#eceae6",
              fontSize: "12px",
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.55)",
            },
          }}
        />
      </Tooltip.Provider>
    </I18nProvider>
  </StrictMode>,
);
