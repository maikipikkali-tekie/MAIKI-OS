// Phase 36: the guest's Order tab. The menu, prices and stock come from Maiki POS through Maiki OS (GET /v1/guest/menu);
// an order goes to the guest's own stay only and is paid now by M-PESA into the hotel's POS till (never the room bill); Maiki POS sends it to the kitchen or bar once paid.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChefHat, Clock, Minus, Plus, ShoppingBag, Smartphone, UtensilsCrossed, X } from "lucide-react";
import { errText, get, getBlob, isApiError, post } from "../../api/client";
import { useToast } from "../../components/toast";
import { AsyncButton, Chip, IconTile, Input, Label, Loading, SectionTitle, Textarea } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, cx } from "../../lib/format";
import { t, useLang } from "../../i18n";

interface Choice { id: number; name: string; name_sw: string | null; required: boolean; max: number; options: { id: number; label: string; label_sw: string | null }[] }
interface MenuItem { id: number; name: string; price: number; category: string; place: string; inStock: boolean; image: string | null; choices: Choice[] }
interface Menu { available: boolean; paused?: boolean; open?: boolean; opens?: string; closes?: string; currency?: string; items: MenuItem[] }
interface OrderPart { place: string; total: number; status: string; lines: { name: string; qty: number }[]; reason: string | null }
interface GuestOrder { id: number; at: string; pay: "mpesa" | "room"; total: number; status: string; parts: OrderPart[] }
interface Line { key: string; item: MenuItem; qty: number; mods: number[]; labels: string[] }

const kes = (n: number) => "KES " + Math.round(n).toLocaleString("en-KE");
// Maiki POS sends "YYYY-MM-DD HH:MM:SS" in Nairobi time; an ISO time with a zone is taken as it is.
const orderTime = (at: string) => /(Z|[+-]\d\d:?\d\d)$/i.test(at) ? at : at.replace(" ", "T") + "+03:00";
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const PART_STATUS: Record<string, [string, string]> = {
  received: ["Received", "text-teal"], preparing: ["Being prepared", "text-amber"], ready: ["Ready, on its way", "text-green"], served: ["Served", "text-mute"],
  waiting: ["Waiting for your M-PESA payment", "text-amber"], cancelled: ["Cancelled", "text-red-soft"],
};

const Sheet = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cx("sheet glass my-3 rounded-2xl border p-4", className)}>{children}</div>
);

/** Paying by M-PESA in three steps, the one the guest is on marked: enter the number, approve on the phone, paid. */
function PaySteps({ at }: { at: 1 | 2 | 3 }) {
  const steps = [t("Enter your M-PESA number"), t("Check your phone and enter your PIN"), t("Paid: the kitchen starts")];
  return (
    <div role="list" className="mt-3 grid grid-cols-3 gap-1.5" data-mpesa-steps={at} aria-label={t("Paying with M-PESA")}>
      {steps.map((s, i) => {
        const n = i + 1, done = n < at || at === 3, now = n === at && at !== 3;
        return (
          <div role="listitem" key={n} aria-current={n === at ? "step" : undefined} className={cx("flex min-w-0 flex-col gap-1.5 rounded-xl border p-2 text-[12px] leading-snug", now ? "border-gold bg-gold/10 text-fg" : done ? "border-green/40 text-fg" : "border-line text-mute")}>
            <span className={cx("grid size-6 place-items-center rounded-full text-[12px] font-bold", done ? "bg-green text-ink" : now ? "bg-gold text-ink" : "bg-edge/10")}>{done ? <Check className="size-3.5" /> : n}</span>
            {s}
          </div>
        );
      })}
    </div>
  );
}

/** The choices for a dish, as a sheet from the bottom of the screen: focus stays inside, Esc or a tap outside closes. */
function ChoiceSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose; // set up once: a new onClose each render must not move the focus
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const focusables = () => [...(box.current?.querySelectorAll<HTMLElement>("button, input, [tabindex]:not([tabindex='-1'])") || [])];
    focusables()[0]?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close.current(); }
      if (e.key === "Tab") {
        const f = focusables(); if (!f.length) return;
        const i = f.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener("keydown", key);
    const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = overflow; before?.focus?.(); };
  }, []);
  return (
    <div className="choice-backdrop fixed inset-0 z-[60] flex items-end justify-center bg-black/55" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} id="o-pick" role="dialog" aria-modal="true" aria-labelledby="o-pick-title"
        className="sheet choice-sheet max-h-[85dvh] w-full max-w-[520px] overflow-y-auto rounded-t-3xl border border-b-0 border-line bg-panel p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[var(--shadow-pop)]">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-edge/20" aria-hidden />
        <div className="flex items-start justify-between gap-3">
          <h3 id="o-pick-title" className="font-display text-xl font-bold">{title}</h3>
          <button type="button" onClick={onClose} className="-mt-1 -mr-1 grid size-12 shrink-0 place-items-center rounded-full hover:bg-edge/[0.06]" aria-label={t("Close")}><X className="size-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** An item picture: fetched with the guest's session (pictures are not public), shown once loaded. */
function ItemPicture({ src }: { src: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true, made: string | null = null;
    getBlob(src).then((b) => { if (live) { made = URL.createObjectURL(b); setUrl(made); } }, () => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [src]);
  return url ? <img src={url} alt="" className="size-16 shrink-0 rounded-xl object-cover" /> : <div className="size-16 shrink-0 rounded-xl bg-edge/[0.06]" />;
}

export function OrderTab({ onExpired }: { onExpired: () => void }) {
  const toast = useToast();
  const lang = useLang();
  const load = <T,>(p: string) => async () => { try { return await get<T>(p); } catch (e) { if (isApiError(e) && e.status === 401) onExpired(); throw e; } };
  const menu = useAsync(load<Menu>("/v1/guest/menu"), []);
  const mine = useAsync(load<{ orders: GuestOrder[] }>("/v1/guest/orders"), []);
  const [picked_cat, setCat] = useState<string | null>(null); // null: the first category; "": everything
  const [basket, setBasket] = useState<Line[]>([]);
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [note, setNote] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneErr, setPhoneErr] = useState(false);
  const [nudge, setNudge] = useState(false); // "Add to my order" tapped before a required choice was made
  const [key, setKey] = useState(newKey); // one key per basket: tapping Send twice places one order

  // Orders move along in the kitchen: look again every 20 seconds while there is one not yet served
  useEffect(() => {
    const open = mine.data?.orders.some((o) => o.parts.some((p) => !["served", "cancelled"].includes(p.status)));
    if (!open) return;
    const id = setInterval(() => mine.reload(), 20000);
    return () => clearInterval(id);
  }, [mine.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = menu.data;
  const cats = useMemo(() => [...new Set((m?.items || []).map((i) => i.category))], [m]);
  const cat = picked_cat ?? cats[0] ?? "";
  const shown = (m?.items || []).filter((i) => !cat || i.category === cat);
  const total = basket.reduce((a, l) => a + l.item.price * l.qty, 0);
  const sw = lang === "sw";

  if (!m) return menu.error != null ? <Sheet><p className="err text-red-soft">{errText(menu.error)}</p></Sheet> : <Loading />;
  if (!m.available) return <Sheet><p className="text-sm text-mute">{t("Ordering from your room isn't offered here. Please call reception.")}</p></Sheet>;
  if (m.paused) return <Sheet><p className="text-sm text-amber">{t("Ordering is paused. Please call reception.")}</p></Sheet>;

  const add = (item: MenuItem, mods: number[]) => {
    const labels = item.choices.flatMap((c) => c.options.filter((o) => mods.includes(o.id)).map((o) => (sw && o.label_sw) || o.label));
    const k = item.id + ":" + [...mods].sort().join(",");
    setBasket((b) => b.some((l) => l.key === k) ? b.map((l) => l.key === k ? { ...l, qty: Math.min(20, l.qty + 1) } : l) : [...b, { key: k, item, qty: 1, mods, labels }]);
    setPicking(null); setPicked([]); setNudge(false);
  };
  const tap = (item: MenuItem) => item.choices.length ? (setPicking(item), setPicked([]), setNudge(false)) : add(item, []);
  const closePick = () => { setPicking(null); setNudge(false); };
  const qty = (k: string, d: number) => setBasket((b) => b.map((l) => l.key === k ? { ...l, qty: l.qty + d } : l).filter((l) => l.qty > 0));
  // One-pick groups swap the pick; others take up to their limit
  const toggle = (c: Choice, id: number) => setPicked((p) => {
    if (p.includes(id)) return p.filter((x) => x !== id);
    const inGroup = p.filter((x) => c.options.some((o) => o.id === x));
    if (c.max <= 1) return [...p.filter((x) => !inGroup.includes(x)), id];
    return inGroup.length >= c.max ? p : [...p, id];
  });
  const missing = picking?.choices.find((c) => c.required && !c.options.some((o) => picked.includes(o.id)));

  const send = async () => {
    if (!basket.length) { toast(t("Add something to your order"), true); return; }
    if (phone.replace(/\D/g, "").length < 9) { setPhoneErr(true); document.getElementById("o-phone")?.focus(); return; }
    try {
      const r = await post<{ order: GuestOrder; repeat: boolean }>("/v1/guest/orders", {
        key, pay: "mpesa", note, phone,
        lines: basket.map((l) => ({ id: l.item.id, qty: l.qty, price: l.item.price, ...(l.mods.length ? { mods: l.mods } : {}) })),
      });
      toast(t("Check your phone and enter your M-PESA PIN. We start once it's paid."));
      setBasket([]); setNote(""); setKey(newKey()); void r;
      mine.reload(); menu.reload();
    } catch (x) {
      toast(errText(x), true);
      if (isApiError(x) && x.status === 409) menu.reload(); // prices or stock changed: show the new menu
    }
  };

  return (
    <>
      {!m.open && <Sheet><p className="flex items-center gap-2 text-sm text-amber"><Clock className="size-4" />{t("Room orders are taken from {opens} to {closes}.", { opens: m.opens || "", closes: m.closes || "" })}</p></Sheet>}
      <div className="chips mt-3 flex flex-wrap gap-1.5">
        <button type="button" className="inline-flex min-h-11 items-center" onClick={() => setCat("")} aria-pressed={!cat}><Chip className={cx(!cat && "border-gold text-gold")}>{t("Everything")}</Chip></button>
        {cats.map((c) => <button key={c} type="button" className="inline-flex min-h-11 items-center" onClick={() => setCat(c)} aria-pressed={cat === c}><Chip className={cx(cat === c && "border-gold text-gold")}>{c}</Chip></button>)}
      </div>
      {picking && (
        <ChoiceSheet title={picking.name} onClose={closePick}>
          <p className="text-[14px] text-mute">{kes(picking.price)}</p>
          {picking.choices.map((c) => (
            <div key={c.id} className="mt-4" data-choice={c.id} data-missing={nudge && missing?.id === c.id ? "" : undefined}>
              <div className={cx("text-[15px] font-semibold", nudge && missing?.id === c.id && "text-amber")}>{(sw && c.name_sw) || c.name}{c.required ? <span className="font-normal text-mute"> {t("(choose one)")}</span> : ""}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {c.options.map((o) => (
                  <button key={o.id} type="button" onClick={() => toggle(c, o.id)} aria-pressed={picked.includes(o.id)}
                    className={cx("inline-flex min-h-12 cursor-pointer items-center gap-1.5 rounded-full border px-4 text-[15px]", picked.includes(o.id) ? "border-gold bg-gold/10 text-gold" : "border-line")}>{picked.includes(o.id) && <Check className="size-4" aria-hidden />}{(sw && o.label_sw) || o.label}</button>
                ))}
              </div>
            </div>
          ))}
          {nudge && missing && <p role="alert" className="mt-3 text-[14px] text-amber" data-choice-needed>{t("Choose your {name} first", { name: ((sw && missing.name_sw) || missing.name).toLowerCase() })}</p>}
          <div className="mt-5 flex gap-2">
            <button type="button" className="min-h-12 flex-1 cursor-pointer rounded-full border border-line text-[15px]" onClick={closePick}>{t("Cancel")}</button>
            <button type="button" className={cx("min-h-12 flex-[2] cursor-pointer rounded-full bg-gold text-[15px] font-semibold text-ink", missing && "bg-gold/55")} onClick={() => missing ? setNudge(true) : add(picking, picked)}>{t("Add to my order")}</button>
          </div>
        </ChoiceSheet>
      )}
      {basket.length > 0 && (<div id="o-basket">
        <Sheet className="border-gold/40">
          <SectionTitle className="flex items-center gap-2"><IconTile icon={ShoppingBag} tone="teal" size="sm" />{t("Your order")}</SectionTitle>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            {basket.map((l) => (
              <li key={l.key} className="flex min-w-0 items-center gap-1.5 text-sm">
                <div className="min-w-0 flex-1"><div className="truncate">{l.item.name}</div>{l.labels.length > 0 && <div className="truncate text-[12px] text-mute">{l.labels.join(", ")}</div>}</div>
                <button type="button" aria-label={t("One less")} onClick={() => qty(l.key, -1)} className="grid size-12 shrink-0 cursor-pointer place-items-center rounded-full border border-edge/10"><Minus className="size-4" /></button>
                <b className="w-5 shrink-0 text-center">{l.qty}</b>
                <button type="button" aria-label={t("One more")} onClick={() => qty(l.key, 1)} disabled={l.qty >= 20} className="grid size-12 shrink-0 cursor-pointer place-items-center rounded-full border border-edge/10"><Plus className="size-4" /></button>
                <span className="shrink-0 text-right tabular-nums">{kes(l.item.price * l.qty)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex justify-between border-t border-edge/10 pt-2 font-bold"><span>{t("Total")}</span><span data-total>{kes(total)}</span></div>
          <Label htmlFor="o-note">{t("Note for the kitchen")}</Label>
          <Textarea id="o-note" maxLength={120} placeholder={t("e.g. no onions, extra ice (optional)")} value={note} onChange={(e) => setNote(e.target.value)} />
          <p className="mt-3 flex items-center gap-2 text-[13px] text-mute"><Smartphone className="size-4 shrink-0 text-gold" />{t("You pay now with M-PESA. It isn't added to your room bill.")}</p>
          <PaySteps at={1} />
          <Label htmlFor="o-phone">{t("M-PESA phone number")}</Label><Input id="o-phone" inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" maxLength={16} value={phone} aria-invalid={phoneErr || undefined} aria-describedby={phoneErr ? "o-phone-err" : undefined}
            className={cx(phoneErr && "border-red")} onChange={(e) => { setPhone(e.target.value); if (phoneErr) setPhoneErr(false); }} />
          {phoneErr && <p id="o-phone-err" role="alert" className="mt-1 text-[13px] text-red-soft">{t("Enter the M-PESA phone number")}</p>}
          <AsyncButton size="lg" className="mt-4 w-full" onClick={send} disabled={!m.open}>{t("Pay {total} and order", { total: kes(total) })}</AsyncButton>
        </Sheet>
      </div>)}
      <Sheet>
        <SectionTitle className="flex items-center gap-2"><IconTile icon={UtensilsCrossed} tone="gold" size="sm" />{t("Menu")}</SectionTitle>
        {shown.length === 0 && <p className="text-sm text-mute">{t("Nothing on the menu right now.")}</p>}
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {shown.map((i) => (
            <li key={i.id} data-item={i.id} className="flex items-center gap-3 rounded-xl border border-edge/10 p-2">
              {i.image ? <ItemPicture src={i.image} /> : <div className="grid size-16 shrink-0 place-items-center rounded-xl bg-edge/[0.06]"><ChefHat className="size-6 text-mute" /></div>}
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{i.name}</div>
                <div className="text-[13px] text-mute">{kes(i.price)}{i.place ? " · " + i.place : ""}</div>
              </div>
              {i.inStock && m.open
                ? <button type="button" aria-label={t("Add {name}", { name: i.name })} onClick={() => tap(i)} className="grid size-12 shrink-0 cursor-pointer place-items-center rounded-full bg-gold text-ink"><Plus className="size-5" /></button>
                : <span className="shrink-0 text-[12px] text-mute">{i.inStock ? "" : t("Sold out")}</span>}
            </li>
          ))}
        </ul>
      </Sheet>


      {mine.data && mine.data.orders.length > 0 && (
        <>
          <SectionTitle className="mt-6">{t("Your orders")}</SectionTitle>
          {mine.data.orders.map((o, n) => (
            <Sheet key={o.id}>
              <div className="flex items-center justify-between text-sm"><b>{kes(o.total)}</b><span className="text-mute">{o.pay === "mpesa" ? "M-PESA" : t("Room bill")} · {ago(orderTime(o.at))}</span></div>
              {n === 0 && o.pay === "mpesa" && !o.parts.every((p) => p.status === "cancelled") && <PaySteps at={o.parts.some((p) => p.status === "waiting") ? 2 : 3} />}
              {o.parts.map((p, i) => {
                const [word, tone] = PART_STATUS[p.status] || [p.status, "text-mute"];
                return (
                  <div key={i} className="mt-2 border-t border-edge/10 pt-2 text-[13px]">
                    <div className="flex justify-between"><span>{p.place}</span><b className={tone} data-status={p.status}>{t(word)}</b></div>
                    <div className="text-mute">{p.lines.map((l) => `${l.qty} × ${l.name}`).join(", ")}</div>
                    {p.reason && <div className="text-red-soft">{p.reason}</div>}
                  </div>
                );
              })}
            </Sheet>
          ))}
        </>
      )}
      {basket.length > 0 && (
        <button type="button" data-basket-bar onClick={() => document.getElementById("o-basket")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="fixed inset-x-3 bottom-[calc(var(--guest-tabbar,0px)+0.75rem)] z-30 mx-auto flex min-h-14 max-w-[496px] cursor-pointer items-center justify-between rounded-full bg-gold px-5 font-semibold text-ink shadow-[0_10px_30px_-10px_rgb(0_0_0/0.6)]">
          <span className="flex items-center gap-2"><ShoppingBag className="size-4" />{t("Your order")} · {basket.reduce((a, l) => a + l.qty, 0)}</span><span className="flex items-center gap-2 tabular-nums">{kes(total)}<span className="rounded-full bg-ink/15 px-2.5 py-1 text-[13px]">{t("Review")}</span></span>
        </button>
      )}
    </>
  );
}
