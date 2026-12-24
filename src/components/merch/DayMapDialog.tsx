import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Navigation } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { googleMapsUrl, MAX_MAP_STOPS, pointOf, type MapStop } from "@/lib/day-plan";

const COLOR: Record<string, string> = { completed: "#16a34a", in_progress: "#ea580c", pending: "#d97706", not_done: "#dc2626" };
const color = (status: string) => COLOR[status] || "#2563eb";

function StopsMap({ stops }: { stops: MapStop[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const map = L.map(box.current, { zoomControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap" }).addTo(map);
    const points: [number, number][] = [];
    stops.forEach((s, i) => {
      const at = pointOf(s);
      if (!at) return;
      points.push(at);
      const icon = L.divIcon({
        className: "", iconSize: [28, 28], iconAnchor: [14, 14],
        html: `<div style="width:28px;height:28px;border-radius:50%;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);background:${color(s.status)};color:#fff;font:600 13px/24px sans-serif;text-align:center">${i + 1}</div>`,
      });
      const label = document.createElement("span");
      label.textContent = `${i + 1}. ${s.name}`;
      L.marker(at, { icon, title: s.name }).addTo(map).bindPopup(label);
    });
    if (points.length > 1) L.polyline(points, { color: "#2563eb", weight: 3, opacity: 0.6, dashArray: "6 6" }).addTo(map);
    const fit = () => { map.invalidateSize(); if (points.length) map.fitBounds(L.latLngBounds(points).pad(0.2), { maxZoom: 15, animate: false }); };
    fit();
    // O diálogo abre com animação: o tamanho certo só existe no fim dela.
    const timer = setTimeout(fit, 250);
    return () => { clearTimeout(timer); map.remove(); };
  }, [stops]);
  return <div ref={box} data-testid="day-map" className="h-[45vh] w-full rounded-lg overflow-hidden isolate" />;
}

/** Lojas do dia no mapa, numeradas na ordem do plano. */
export default function DayMapDialog({ title, stops, onClose }: { title: string; stops: MapStop[]; onClose: () => void }) {
  const url = googleMapsUrl(stops);
  const left = stops.filter((s) => ["planned", "in_progress"].includes(s.status)).length;
  const located = stops.some((s) => pointOf(s));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {stops.length > 1 && "A linha mostra a ordem das lojas. "}O caminho pelas ruas abre no Google Maps.{!navigator.onLine && " Sem internet, o fundo do mapa pode não aparecer."}
          </DialogDescription>
        </DialogHeader>
        {located ? <StopsMap stops={stops} /> : <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma destas lojas tem localização cadastrada.</p>}
        <ol className="space-y-1">
          {stops.map((s, i) => (
            <li key={i} className="flex items-center gap-2 text-sm">
              <span className="h-6 w-6 shrink-0 rounded-full text-xs font-semibold text-white flex items-center justify-center" style={{ background: color(s.status) }}>{i + 1}</span>
              <span className="truncate">{s.name}</span>
              {!pointOf(s) && <span className="text-xs text-muted-foreground shrink-0">sem localização</span>}
            </li>
          ))}
        </ol>
        {url && <Button asChild><a href={url} target="_blank" rel="noopener noreferrer"><Navigation className="h-4 w-4 mr-2" /> Traçar rota no Google Maps</a></Button>}
        {left > MAX_MAP_STOPS && <p className="text-xs text-muted-foreground">O Google Maps recebe as próximas {MAX_MAP_STOPS} lojas.</p>}
      </DialogContent>
    </Dialog>
  );
}
