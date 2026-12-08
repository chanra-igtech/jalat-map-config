import type { LngLat } from "./geo";

export type LabelLanguage = "km" | "en" | "bilingual";

export interface StyleEntry {
  id: string;
  name: string;
  base: string;
  language: LabelLanguage;
  url: string;
}

const env = import.meta.env;

export const config = {
  /** Style list published by the map platform (services/styles → nginx /styles/index.json). */
  styleIndexUrl: env.VITE_STYLE_INDEX_URL ?? "/styles/index.json",
  defaultBase: env.VITE_DEFAULT_STYLE ?? "osm-bright",
  defaultLanguage: (env.VITE_DEFAULT_LANGUAGE ?? "bilingual") as LabelLanguage,
  center: [104.916, 11.556] as LngLat, // Phnom Penh
  zoom: 12,
  /** Keeps panning around Cambodia, plus margin. */
  maxBounds: [[100.5, 8.0], [109.0, 15.5]] as [LngLat, LngLat],
};

export async function loadStyleIndex(): Promise<StyleEntry[]> {
  const res = await fetch(config.styleIndexUrl);
  if (!res.ok) throw new Error(`style index: HTTP ${res.status}`);
  const body = (await res.json()) as { styles: StyleEntry[] };
  return body.styles;
}

export function pickStyle(styles: StyleEntry[], base: string, language: LabelLanguage): StyleEntry {
  return (
    styles.find((s) => s.base === base && s.language === language) ??
    styles.find((s) => s.base === base) ??
    styles[0]
  );
}
