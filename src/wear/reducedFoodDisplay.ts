import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DynamicDrawUsage, Group,
  InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, MeshBasicMaterial, Quaternion, Vector3,
} from "three";
import type { ReducedFoodPreview, ReducedFoodPreviewFrame } from "./reducedFoodPreview";

export const reducedFoodColors = {
  footprint: "#b1c8bb",
  unloaded: "#77bfa0",
  loaded: "#ffe083",
  damaged: "#ff9b5e",
  broken: "#ff729c",
};
/** Separate, high-contrast colors make the three initial overlaps identifiable. */
export const reducedFoodFootprintColors = ["#43dfff", "#d49aff", "#ffcc50"] as const;

const colors = {
  unloaded: new Color(reducedFoodColors.unloaded),
  loaded: new Color(reducedFoodColors.loaded),
  damaged: new Color(reducedFoodColors.damaged),
  broken: new Color(reducedFoodColors.broken),
};

/** Draw bounded solver samples without joining them into an inferred sheet.
 * Sample width is enlarged, while centre, axis, thickness and strip endpoints
 * are supplied by the accepted-state preview. */
export function createReducedFoodDisplay(preview: ReducedFoodPreview) {
  const group = new Group();
  group.name = preview.foodLaw === "effective" ? "Effective food contact support" : "Leaf bundle and tensile strips";
  const outlineGeometry = new BufferGeometry().setAttribute("position", new BufferAttribute(preview.leafOutlinePositions, 3));
  const outlineCount = preview.leafOutlinePositions.length / 3;
  const outlineColors = new Float32Array(preview.leafOutlinePositions.length);
  const leafColors = reducedFoodFootprintColors.map(value => new Color(value));
  // The capture emits three closed footprints with equal segment counts.
  for (let i = 0; i < outlineCount; i++) leafColors[Math.min(2, Math.floor(3 * i / outlineCount))].toArray(outlineColors, 3 * i);
  outlineGeometry.setAttribute("color", new BufferAttribute(outlineColors, 3));
  const outlines = new LineSegments(
    outlineGeometry,
    new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .95,
      depthWrite: false, toneMapped: false }),
  );
  outlines.name = "Initial leaf footprints";
  const sites = new InstancedMesh(
    new CylinderGeometry(.5, .5, 1, 8),
    new MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: .78,
      depthWrite: false, toneMapped: false }),
    preview.sampledSites,
  );
  sites.name = "Sampled food compression sites";
  sites.instanceMatrix.setUsage(DynamicDrawUsage);
  sites.count = 0;
  const stripPositions = new BufferAttribute(new Float32Array(preview.sampledStrips * 30), 3).setUsage(DynamicDrawUsage);
  const stripColors = new BufferAttribute(new Float32Array(preview.sampledStrips * 30), 3).setUsage(DynamicDrawUsage);
  const strips = new LineSegments(
    new BufferGeometry().setAttribute("position", stripPositions).setAttribute("color", stripColors),
    new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .98,
      depthWrite: false, toneMapped: false }),
  );
  strips.geometry.setDrawRange(0, 0);
  strips.name = "Sampled tensile strips";
  group.add(outlines, sites, strips);
  for (const object of group.children) {
    object.frustumCulled = false;
    object.userData.excludeFromWearAO = true;
    object.renderOrder = object === outlines ? 6 : object === sites ? 7 : 8;
    object.raycast = () => {};
  }

  const center = new Vector3(), axis = new Vector3(), scale = new Vector3();
  const upper = new Vector3(), lower = new Vector3(), midpoint = new Vector3(), left = new Vector3(), right = new Vector3();
  const up = new Vector3(0, 1, 0), rotation = new Quaternion(), matrix = new Matrix4();
  const width = Math.max(.4, preview.gridSpacingMm * 3);
  let disposed = false;

  function update(frame: ReducedFoodPreviewFrame, showBundle: boolean, showStrips: boolean, xray: boolean) {
    outlines.visible = sites.visible = showBundle;
    strips.visible = showStrips;
    for (const object of [outlines, sites, strips]) object.material.depthTest = !xray;
    let siteCount = 0;
    for (let i = 0; i < Math.min(preview.sampledSites, frame.siteCoverage.length); i++) {
      const coverage = Math.max(0, Math.min(1, frame.siteCoverage[i]));
      if (coverage <= 1e-6) continue;
      center.fromArray(frame.sitePositions, 3 * i);
      axis.fromArray(frame.siteAxis, 3 * i);
      if (![center.x, center.y, center.z, axis.x, axis.y, axis.z].every(Number.isFinite)) continue;
      if (axis.lengthSq() === 0) axis.copy(up);
      rotation.setFromUnitVectors(up, axis.normalize());
      const diameter = width * Math.sqrt(coverage);
      scale.set(diameter, Math.max(1e-6, frame.siteThicknessMm[i]), diameter);
      sites.setMatrixAt(siteCount, matrix.compose(center, rotation, scale));
      sites.setColorAt(siteCount, frame.siteDamage[i] > 1e-6 ? colors.damaged
        : frame.sitePressureMPa[i] > 1e-8 ? colors.loaded : colors.unloaded);
      siteCount++;
    }
    sites.count = siteCount;
    sites.instanceMatrix.needsUpdate = true;
    if (sites.instanceColor) sites.instanceColor.needsUpdate = true;

    let vertex = 0;
    function segment(a: Vector3, b: Vector3, color: Color) {
      stripPositions.setXYZ(vertex, a.x, a.y, a.z);
      stripColors.setXYZ(vertex++, color.r, color.g, color.b);
      stripPositions.setXYZ(vertex, b.x, b.y, b.z);
      stripColors.setXYZ(vertex++, color.r, color.g, color.b);
    }
    for (let i = 0; i < Math.min(preview.sampledStrips, frame.stripDamage.length); i++) {
      if (frame.stripClear && !frame.stripClear[i]) continue;
      upper.fromArray(frame.stripPositions, 6 * i);
      lower.fromArray(frame.stripPositions, 6 * i + 3);
      if (![upper.x, upper.y, upper.z, lower.x, lower.y, lower.z].every(Number.isFinite)) continue;
      const damage = frame.stripDamage[i];
      if (damage >= 1 - 1e-6) {
        // A broken strip retains its support locations as a diagnostic, with
        // a central gap and cross so it cannot look like intact load support.
        left.lerpVectors(upper, lower, .4);
        right.lerpVectors(upper, lower, .6);
        segment(upper, left, colors.broken);
        segment(right, lower, colors.broken);
        midpoint.lerpVectors(upper, lower, .5);
        const radius = width * .24;
        left.set(midpoint.x - radius, midpoint.y - radius, midpoint.z - radius);
        right.set(midpoint.x + radius, midpoint.y + radius, midpoint.z + radius);
        segment(left, right, colors.broken);
        left.set(midpoint.x + radius, midpoint.y - radius, midpoint.z + radius);
        right.set(midpoint.x - radius, midpoint.y + radius, midpoint.z - radius);
        segment(left, right, colors.broken);
        left.set(midpoint.x - radius, midpoint.y + radius, midpoint.z + radius);
        right.set(midpoint.x + radius, midpoint.y - radius, midpoint.z - radius);
        segment(left, right, colors.broken);
      } else {
        segment(upper, lower, damage > 1e-6 ? colors.damaged
          : frame.stripLoadN[i] > 1e-8 ? colors.loaded : colors.unloaded);
      }
    }
    strips.geometry.setDrawRange(0, vertex);
    stripPositions.needsUpdate = stripColors.needsUpdate = true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    group.removeFromParent();
    for (const object of [outlines, sites, strips]) {
      object.geometry.dispose();
      object.material.dispose();
    }
    sites.dispose();
  }
  return { group, sites, strips, outlines, update, dispose };
}
