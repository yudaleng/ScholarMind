import React from "react";
import ReactDOM from "react-dom/client";

import App from "@/App";
import "@/i18n";
import { applyThemePreference, readStoredThemePreference } from "@/lib/theme";
import "@/styles/globals.css";

// Apply locally cached color-scheme override immediately before first paint (CSP-safe).
applyThemePreference(readStoredThemePreference());

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
