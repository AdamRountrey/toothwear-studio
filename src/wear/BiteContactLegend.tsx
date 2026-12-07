import type { BiteContactMap } from "./protocol";
import { contactMetricLabels, contactPalette, isMechanismMetric, repeatLegend, type BiteContactMetric, type BiteContactSelection } from "./biteContactDisplay";

const measurement = (n: number) => Number(n.toPrecision(4)).toLocaleString(undefined, { maximumSignificantDigits: 4 });

export function BiteContactLegend({ map, metric, maximum, pick, unit }: {
  map: BiteContactMap; metric: BiteContactMetric; maximum: number; pick: BiteContactSelection | null; unit: string;
}) {
  const data = pick && map[pick.row];
  if (isMechanismMetric(metric)) return <div className="wear-contact-key" aria-label="Wear map legend">
    <strong>{contactMetricLabels[metric]} <span>· Through bite {map.bite.toLocaleString()}</span></strong>
    {maximum > 0 ? <div className="wear-contact-range"><span>0</span>
      <i style={{background: `linear-gradient(to right, ${contactPalette.join(", ")})`}} />
      <span>{measurement(maximum)} mm³/cell</span></div>
      : <span>No material removed by this mechanism on the displayed caps.</span>}
    <span aria-live="polite">{pick && data
      ? `${pick.row === "upper" ? "Upper" : "Lower"} cell · Food ${measurement(data.foodWear?.[pick.index] ?? 0)} mm³ · Direct ${measurement(data.directWear?.[pick.index] ?? 0)} mm³`
      : maximum > 0 ? "Click a colored cell to inspect removal by both mechanisms." : ""}</span>
  </div>;
  const peak = data && pick ? data.pressure[pick.index] : undefined;
  return <div className="wear-contact-key" aria-label="Contact map legend">
    <strong>{contactMetricLabels[metric]} <span>· {metric === "repeats" ? "Through bite" : "Bite"} {map.bite.toLocaleString()}</span></strong>
    {metric === "repeats" ? <div className="wear-contact-bins">{repeatLegend.map(bin =>
      <span key={bin.label}><i style={{ background: bin.color }} />{bin.label}</span>)}</div>
      : metric === "pressureWear" && maximum === 0 ? <span>No pressure-driven loss on the displayed surfaces this bite.</span>
      : <div className="wear-contact-range"><span>0</span><i style={{background: `linear-gradient(to right, ${contactPalette.join(", ")})`}} />
        <span>{measurement(maximum)} {metric === "pressure" ? `N/${unit}²` : unit}</span></div>}
    <span aria-live="polite">{pick && data && peak !== undefined
      ? <><b>{pick.row === "upper" ? "Upper" : "Lower"} patch</b> · {peak > 0
        ? `${measurement(peak)} N/${unit}² peak · ${data.unresolved[pick.index] ? "sliding estimate incomplete" : `${measurement(data.slip[pick.index])} ${unit} sliding`}`
        : "Unloaded on this bite"} · {measurement(data.pressureWear[pick.index])} {unit} pressure-driven loss
        {" · "}{data.repeats[pick.index].toLocaleString()} high-pressure, low-slip bites</>
      : metric === "pressureWear" && maximum === 0 ? "Pressure wear must be enabled for this map to show loss."
      : "Click a colored patch to inspect its contact and wear measurements."}</span>
  </div>;
}
