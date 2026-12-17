// Bottom of the sidebar: is this property's Maiki server reachable, and which internet link is it using?
// Honest: it says what we can check (server health, active link), nothing about cloud sync.
import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { get } from "../../api/client";
import type { IspLink } from "../../api/types";
import { StatusPill } from "../../components/ui";
import { usePortal } from "./context";

export function StatusCard() {
  const { pid } = usePortal();
  const [server, setServer] = useState<"up" | "down" | "checking">("checking");
  const [link, setLink] = useState<IspLink | null>(null);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (!navigator.onLine) { if (alive) setServer("down"); return; }
      try { await get("/v1/health"); if (alive) setServer("up"); } catch { if (alive) setServer("down"); }
    };
    void check();
    const id = window.setInterval(check, 30000);
    const on = () => void check();
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => { alive = false; window.clearInterval(id); window.removeEventListener("online", on); window.removeEventListener("offline", on); };
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => get<{ links: IspLink[] }>(`/v1/properties/${pid}/network/links`).then(
      (r) => { if (alive) setLink(r.links.find((l) => l.is_primary) || null); },
      () => { /* not allowed or offline: just leave it out */ },
    );
    void load();
    const id = window.setInterval(load, 120000);
    return () => { alive = false; window.clearInterval(id); };
  }, [pid]);

  return (
    <div className="rounded-2xl border border-edge/[0.06] bg-abyss/40 p-3.5">
      {server === "down" ? (
        <StatusPill tone="red">Connection lost</StatusPill>
      ) : (
        <StatusPill tone={server === "up" ? "green" : "mute"} pulse={server === "up"}>{server === "up" ? "Edge node online" : "Checking…"}</StatusPill>
      )}
      <p className="mt-2.5 text-[12.5px] leading-snug text-mute">
        {server === "down" ? "Your changes may not save until the connection returns." : "Runs on-site. Keeps working without the cloud."}
      </p>
      {link && server !== "down" && (
        <a href="#/network" className="mt-2 flex items-center gap-1.5 text-[12.5px] text-fg/80 no-underline hover:text-fg">
          <Globe className="size-3.5 text-aqua" />
          <span className="truncate">Internet via <b className="font-semibold">{link.label}</b></span>
        </a>
      )}
    </div>
  );
}
