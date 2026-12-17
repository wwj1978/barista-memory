import type { ShotContextRow } from "./db/db.js";
import type { Verdict } from "./dialin.js";
import type { Analysis } from "./anomaly.js";
import type { EventRow } from "./events.js";

/**
 * The facts card of the shot page as plain English lines, for MCP callers.
 * The web UI renders the same fields through its dictionaries; the MCP used
 * to hand over the bare codes (`verdict.code`, `analysis.flags`), which left
 * the caller to rediscover what the page already says. Structured fields stay
 * beside this — it is a reading aid, not a replacement.
 */

const VERDICT_TEXT: Record<string, string> = {
  on_target: "spot on, change nothing",
  too_fast_small: "grind a touch finer",
  too_fast_large: "grind much finer",
  too_slow_small: "grind a touch coarser",
  too_slow_large: "grind much coarser",
  ratio_low: "let it run a little longer",
  ratio_high: "stop a little earlier",
};

const FLAG_TEXT: Record<string, string> = {
  channeling: "channeling: pressure fell 1.5 bar during the main extraction while flow jumped (check distribution and tamping)",
  choked: "choked: nothing in the cup after 20 s (too fine or too much coffee)",
  low_pressure: "low pressure: never passed 5 bar (too coarse or too little coffee)",
  temperature_unstable: "unstable temperature: swung more than 3 °C during the main extraction",
  off_pattern: "off pattern: flow differs more than 35 % from previous shots with the same coffee, grind, dose and profile",
};

const num = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? null : v.toFixed(d));

function duration(seconds: number | null | undefined): string | null {
  if (seconds == null) return null;
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export interface ShotSummaryInput {
  context: ShotContextRow;
  machine: { heating_for_s: number | null; settledness: number | null } | null;
  shot: any;
  era: (EventRow & { shots_since: number }) | null;
  verdict: Verdict;
  analysis: Analysis | null;
}

export function summariseShot({ context: c, machine, shot, era, verdict, analysis }: ShotSummaryInput): Record<string, string> {
  const out: Record<string, string> = {};
  out.bean = c.bean ? `${c.bean}${c.roaster ? ` · ${c.roaster}` : ""}` : "unknown";
  out.grind = `${c.grind_setting ?? "?"}, dose ${c.dose_g ?? "?"} g`;

  const cup = num(c.stable_weight_g);
  const source = c.stable_weight_source === "curve" ? "reconstructed from the curve, not the machine's figure"
    : c.stable_weight_source === "none" ? "no trustworthy weight"
    : "as recorded";
  out.in_cup = cup ? `${cup} g, ratio 1:${num(c.ratio, 2) ?? "?"} (${source})` : "no weight";

  const ex = shot?.summary?.extraction;
  const seconds = c.duration_ms != null ? (c.duration_ms / 1000).toFixed(1) : null;
  if (seconds) out.time = `${seconds} s${ex?.preinfusion_time_seconds != null ? ` (preinfusion ${ex.preinfusion_time_seconds.toFixed(0)} s)` : ""}`;

  const temp = shot?.summary?.temperature;
  if (temp?.average_celsius != null) {
    out.temperature = `${num(temp.average_celsius)} °C${temp.target_average > 0 ? ` · target ${num(temp.target_average)} °C` : ""}`;
  }
  const peak = shot?.summary?.pressure?.max_bar;
  if (peak != null) out.peak_pressure = `${num(peak)} bar (measured to the end of the extraction)`;

  out.era = era ? `${era.kind} "${era.title}" · shot ${era.shots_since} since the change` : "no event recorded before this shot";

  out.machine = machine
    ? `heated ${duration(machine.heating_for_s) ?? "unknown"}, warm-up ${machine.settledness != null ? Math.round(machine.settledness) + " %" : "unknown"}`
      + " (warm-up is the readiness figure; the boiler sensor reaches target long before the group does)"
    : "unknown (state record started after this shot)";

  out.curve = analysis
    ? (analysis.flags.length ? analysis.flags.map((f) => FLAG_TEXT[f] ?? f).join("; ") : "nothing unusual")
      + (analysis.deviation != null ? ` · ${Math.round(analysis.deviation * 100)} % off the previous ${analysis.baseline_shots}` : "")
    : "not analysed yet";

  const key = verdict.code === "too_fast" || verdict.code === "too_slow" ? `${verdict.code}_${verdict.step ?? "small"}` : verdict.code;
  out.next_time = VERDICT_TEXT[key]
    ?? (verdict.coffee ? "no target time/ratio set on the coffee, so no advice" : "no coffee attached to this shot");
  return out;
}
