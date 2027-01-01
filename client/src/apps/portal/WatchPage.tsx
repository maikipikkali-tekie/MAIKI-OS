// Movies & series for staff: the property's on-demand films and series, watched in the portal. Shown in the menu only
// where the property has switched it on for staff (TV & media > TV settings).
import { get, isApiError } from "../../api/client";
import type { WatchList } from "../../api/types";
import { Empty, LoadError, Loading, PageHeader } from "../../components/ui";
import { Watch } from "../../components/watch";
import { useAsync } from "../../hooks";
import { usePortal } from "./context";

export function WatchPage() {
  const { pid, propertyName } = usePortal();
  const w = useAsync(() => get<WatchList>(`/v1/properties/${pid}/media/watch`), [pid], { live: (e) => e.type === "media" && e.propertyId === pid });
  const off = w.error && isApiError(w.error) && w.error.status === 404;
  return (
    <div className="watch-page">
      <PageHeader eyebrow="Maiki Media" title="Movies & series" sub={`${propertyName || "This property"}${w.data ? ` · ${w.data.titles.filter((x) => x.kind === "film").length} films, ${new Set(w.data.titles.filter((x) => x.kind === "episode").map((x) => x.series || x.title)).size} series` : ""}`} />
      {off ? <Empty>Movies & series is switched off. It is switched on for staff in TV & media → TV settings.</Empty>
        : w.error ? <LoadError error={w.error} />
        : !w.data ? <Loading />
        : <Watch titles={w.data.titles} rating={w.data.rating} />}
    </div>
  );
}
