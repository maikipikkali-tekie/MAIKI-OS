// Entry for the staff portal (index.html).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/plus-jakarta-sans/wght.css";
import "./index.css";
import "./i18n";
import { ToastProvider } from "./components/toast";
import { applyMotionPref } from "./components/underwater";
import { applyThemePref } from "./components/theme";
import { PortalApp } from "./apps/portal/PortalApp";

applyThemePref(); // light / dark: saved choice, or follow the device
applyMotionPref(); // honour "Reduce motion" from My account before the first paint

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <PortalApp />
    </ToastProvider>
  </StrictMode>,
);
