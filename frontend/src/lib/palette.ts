/** Literal colours for SVG and chart code that cannot read CSS variables. Keep in step with the @theme tokens in app/globals.css.
 *  Teal is chrome and "informational"; green / amber / red are state only; violet is model reasoning; slate blue is retrieved evidence. */
export const C = {
  nav: "#083844",
  accent: "#0e7570",
  aqua: "#21a29d",
  aquaSoft: "#c9ece8",
  ink: "#10282e",
  muted: "#465d64",
  axis: "#54686e",
  grid: "#e0e8ea",
  line: "#c6d3d6",
  edge: "#a9bfc3",
  tint: "#edf3f3",
  ai: "#7340d6",
  evid: "#2f5f8a",
  ok: "#22b573",
  okInk: "#137539",
  warn: "#f59e0b",
  warnInk: "#965003",
  crit: "#c62828",
  critDeep: "#9b1c1c",
  unknown: "#b8c4c7",
} as const;

/** Health → fill colour, for charts and dots. */
export const HEALTH_FILL: Record<string, string> = { healthy: C.ok, degraded: C.warn, failing: C.crit, unknown: C.unknown };
export const SEVERITY_FILL: Record<string, string> = { critical: C.crit, high: C.warn, medium: C.aqua, low: C.unknown };

export const TOOLTIP_STYLE = { background: "#fff", border: `1px solid ${C.grid}`, borderRadius: 10, fontSize: 12.5, color: C.ink, boxShadow: "0 8px 24px -12px rgba(8,56,68,0.35)" } as const;
