// Entry for the TV player (tv.html): room TVs, lobby and restaurant monitors.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { TvApp } from "./apps/tv/TvApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TvApp />
  </StrictMode>,
);
