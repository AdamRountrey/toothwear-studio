import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, MeshBasicMaterial } from "three";
import type { BiteContactMap, BiteContactMapRow } from "./protocol";

export type BiteContactMetric = "pressure" | "slip" | "repeats" | "pressureWear" | "foodWear" | "directWear";
export const isMechanismMetric = (metric: string): metric is "foodWear" | "directWear" =>
  metric === "foodWear" || metric === "directWear";
export type BiteContactSelection = { row: "upper" | "lower"; index: number };
export const contactMetricLabels: Record<BiteContactMetric, string> = {
  pressure: "Peak contact pressure",
  slip: "Loaded sliding distance",
  repeats: "High-pressure, low-slip bite count",
  pressureWear: "Pressure-driven surface loss",
  foodWear: "Food abrasion",
  directWear: "Direct tooth wear",
};

// Both jaws use one linear scale, even when the user hides a row.
export function contactScaleMaximum(map: BiteContactMap, metric: BiteContactMetric) {
  let maximum = 0;
  for (const row of [map.upper, map.lower]) {
    const values = row[metric];
    if (!values) continue;
    for (let i = 0; i < values.length; i++) {
      if (metric === "slip" && (row.unresolved[i] || row.pressure[i] <= 0)) continue;
      maximum = Math.max(maximum, values[i]);
    }
  }
  return maximum;
}

export const contactPalette = ["#4776bd", "#45b6ab", "#ffdc72"];
const stops = contactPalette.map(hex => new Color(hex));
const neverQualified = new Color("#7993a8");
const repeatBins = [
  { minimum: 0, color: neverQualified, label: "0" },
  { minimum: 1, color: new Color("#ffe38e"), label: "1" },
  { minimum: 2, color: new Color("#fba05c"), label: "2–9" },
  { minimum: 10, color: new Color("#cf5676"), label: "10–99" },
  { minimum: 100, color: new Color("#8d2d69"), label: "100+" },
];
export const repeatLegend = repeatBins.map(({ color, label }) => ({ color: `#${color.getHexString()}`, label }));

/** Each group of four perimeter vertices describes a cap of the actual worn material. */
export function makeBiteContactTiles(data: BiteContactMapRow, metric: BiteContactMetric, maximum: number) {
  const count = data.pressure.length;
  const rgb = new Float32Array(count * 12);
  const indices: number[] = [];
  const patchAtTriangle: number[] = [];
  const color = new Color();
  for (let i = 0; i < count; i++) {
    const value = data[metric]?.[i] ?? 0;
    if (metric === "repeats") {
      color.copy(neverQualified);
      for (const bin of repeatBins) {
        if (bin.minimum > value) break;
        color.copy(bin.color);
      }
    } else {
      // A loaded patch with zero slip gets the low-end color. An inactive
      // patch has no current measurement, so leave its underlying enamel visible.
      if (metric === "pressureWear" || isMechanismMetric(metric)) {
        if (value <= 0) continue;
      } else if (!(data.pressure[i] > 0) || (metric === "slip" && data.unresolved[i])) continue;
      const t = maximum > 0 ? Math.min(1, value / maximum) * 2 : 0;
      const segment = t < 1 ? 0 : 1;
      color.copy(stops[segment]).lerp(stops[segment + 1], t - segment);
    }
    for (let vertex = 0; vertex < 4; vertex++) color.toArray(rgb, i * 12 + vertex * 3);
    const v = i * 4;
    indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    patchAtTriangle.push(i, i);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(data.corners, 3));
  geometry.setAttribute("color", new BufferAttribute(rgb, 3));
  geometry.setIndex(indices);
  const material = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, toneMapped: false, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  const mesh = new Mesh(geometry, material);
  mesh.userData.excludeFromWearAO = true;
  mesh.renderOrder = 3;
  return { mesh, patchAtTriangle };
}
