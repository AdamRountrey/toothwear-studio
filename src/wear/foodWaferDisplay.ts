import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DynamicDrawUsage, Group, InstancedMesh,
  Line, LineBasicMaterial, LineDashedMaterial, LineSegments, Matrix4, MeshBasicMaterial, OctahedronGeometry,
  Quaternion, SphereGeometry, Vector3,
} from "three";
import { sampleFoodWaferPreview, type FoodWaferPreview } from "./waferPreview";

type Sites = ReturnType<typeof sampleFoodWaferPreview>;
export const waferColors = {
  carried: "#9ad66a", loaded: "#ffb345", torn: "#e694cf", upperContact: "#fff2cd", lowerContact: "#6be6e8",
};
const up = new Vector3(0, 1, 0);
const plainRotation = new Quaternion();
const carriedColor = new Color(waferColors.carried), loadedColor = new Color(waferColors.loaded);

/** Default to a sample with identifiable contact during the stroke. Keep that
 * sample selected as travel changes, including the initial unloaded phase. */
export function chooseWaferSample(peak: Sites, mid: Sites) {
  let best = 0, highestPressure = -1;
  for (let i = 0; i < peak.length; i++) {
    const pressure = Math.max(peak[i].pressure, mid[i]?.pressure ?? 0);
    if (pressure > highestPressure) {
      best = i;
      highestPressure = pressure;
    }
  }
  return best;
}

/** Trace the selected sample through the closing stroke. Include the solver's
 * breakpoints so that an early release is visible at the actual tear site. */
export function waferPatchTrail(preview: FoodWaferPreview, index: number) {
  const patch = preview.patches[index];
  if (!patch) return null;
  const closures = new Set([0, preview.peakClosure]);
  for (const k of patch.knots) if (k.closure > 0 && k.closure < preview.peakClosure) closures.add(k.closure);
  if (patch.tear >= 0 && patch.tear < preview.peakClosure) closures.add(patch.tear);
  for (let i = 1; i < 16; i++) closures.add(preview.peakClosure * i / 16);
  const one = { ...preview, patches: [patch] };
  const top: number[] = [], lower: number[] = [];
  for (const c of [...closures].sort((a, b) => a - b)) {
    const s = sampleFoodWaferPreview(one, c)[0];
    top.push(...s.top);
    lower.push(...s.bottom);
    if (s.status === "torn") break;
  }
  return { top: new Float32Array(top), lower: new Float32Array(lower) };
}

/** Glyph width is enlarged for visibility; the two endpoints and separation
 * come from the solver. Each glyph is independent, so empty gaps in a sparse
 * sample are never filled by illustrative sheet triangles. */
export function createWaferDisplay(capacity: number) {
  const makeMaterial = (color: string) => new MeshBasicMaterial({
    color, transparent: true, opacity: .94, depthWrite: false, toneMapped: false,
  });
  const body = new InstancedMesh(new CylinderGeometry(.5, .5, 1, 8), makeMaterial("#ffffff"), capacity);
  const lower = new InstancedMesh(new SphereGeometry(.5, 8, 6), makeMaterial(waferColors.lowerContact), capacity);
  const upper = new InstancedMesh(new OctahedronGeometry(.6), makeMaterial(waferColors.upperContact), capacity);
  const tornPosition = new BufferAttribute(new Float32Array(18 * capacity), 3).setUsage(DynamicDrawUsage);
  const torn = new LineSegments(new BufferGeometry().setAttribute("position", tornPosition), new LineBasicMaterial({
    color: waferColors.torn, transparent: true, depthWrite: false, toneMapped: false,
  }));
  const marks = [];
  for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
    const start = [0, 0, 0], end = [0, 0, 0];
    start[axis] = sign * .58;
    end[axis] = sign;
    marks.push(...start, ...end);
  }
  const selection = new LineSegments(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(marks), 3)),
    new LineBasicMaterial({ color: "#ffffff", transparent: true, depthWrite: false, toneMapped: false }));
  const topTrail = new Line(new BufferGeometry(), new LineBasicMaterial({
    color: waferColors.upperContact, transparent: true, depthWrite: false, toneMapped: false,
  }));
  const lowerTrail = new Line(new BufferGeometry(), new LineDashedMaterial({
    color: waferColors.lowerContact, transparent: true, depthWrite: false, toneMapped: false,
  }));
  const group = new Group();
  group.name = "Sampled food wafer";
  group.add(body, lower, upper, torn, selection, topTrail, lowerTrail);
  for (const object of group.children) {
    object.frustumCulled = false;
    object.userData.excludeFromWearAO = true;
    object.renderOrder = object === body ? 7 : 8;
  }
  for (const mesh of [body, upper, lower]) {
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  }
  torn.geometry.setDrawRange(0, 0);
  selection.visible = false;
  topTrail.visible = lowerTrail.visible = false;
  const bodySites: number[] = [], upperSites: number[] = [], lowerSites: number[] = [];
  const bottom = new Vector3(), top = new Vector3(), direction = new Vector3(), center = new Vector3(), scale = new Vector3();
  const rotation = new Quaternion(), matrix = new Matrix4();

  function setTrail(trail: ReturnType<typeof waferPatchTrail>, spacing: number) {
    for (const [line, points] of [[topTrail, trail?.top], [lowerTrail, trail?.lower]] as const) {
      line.visible = !!points?.length;
      if (!points?.length) continue;
      line.geometry.dispose();
      line.geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(points, 3));
    }
    if (trail) {
      lowerTrail.material.dashSize = .75 * spacing;
      lowerTrail.material.gapSize = .55 * spacing;
      lowerTrail.computeLineDistances();
    }
  }
  function update(sites: Sites, spacing: number, selected: number, xray: boolean, showUpper: boolean, showLower: boolean, isolated = false) {
    bodySites.length = upperSites.length = lowerSites.length = 0;
    let tornVertices = 0;
    // Several cells wide to remain readable when viewing a complete row.
    const width = spacing * 5;
    for (let i = 0; i < sites.length; i++) {
      if (isolated && i !== selected) continue;
      const site = sites[i];
      bottom.fromArray(site.bottom);
      top.fromArray(site.top);
      center.addVectors(top, bottom).multiplyScalar(.5);
      if (site.status === "torn") {
        // Show a cross at release, rather than inventing a fragment trajectory.
        const a = width * .35;
        tornPosition.setXYZ(tornVertices++, top.x - a, top.y - a, top.z - a);
        tornPosition.setXYZ(tornVertices++, top.x + a, top.y + a, top.z + a);
        tornPosition.setXYZ(tornVertices++, top.x + a, top.y - a, top.z + a);
        tornPosition.setXYZ(tornVertices++, top.x - a, top.y + a, top.z - a);
        tornPosition.setXYZ(tornVertices++, top.x - a, top.y + a, top.z + a);
        tornPosition.setXYZ(tornVertices++, top.x + a, top.y - a, top.z - a);
        center.copy(top);
      } else {
        direction.subVectors(top, bottom);
        const thickness = direction.length();
        if (thickness > 0) rotation.setFromUnitVectors(up, direction.divideScalar(thickness));
        else rotation.identity();
        scale.set(width, Math.max(1e-6 * spacing, thickness), width);
        const instance = bodySites.length;
        body.setMatrixAt(instance, matrix.compose(center, rotation, scale));
        body.setColorAt(instance, site.status === "loaded" ? loadedColor : carriedColor);
        bodySites.push(i);
        if (site.status === "loaded") {
          scale.setScalar(width * .75);
          if (showLower) {
            lower.setMatrixAt(lowerSites.length, matrix.compose(bottom, plainRotation, scale));
            lowerSites.push(i);
          }
          if (showUpper && site.upperContact) {
            upper.setMatrixAt(upperSites.length, matrix.compose(top.fromArray(site.upperContact), plainRotation, scale));
            upperSites.push(i);
          }
        }
      }
      if (i === selected) {
        selection.position.copy(center);
        selection.scale.setScalar(width * 1.55);
      }
    }
    selection.visible = selected >= 0 && selected < sites.length;
    body.count = bodySites.length; upper.count = upperSites.length; lower.count = lowerSites.length;
    for (const mesh of [body, upper, lower]) {
      mesh.instanceMatrix.needsUpdate = true;
      // InstancedMesh.raycast() consults the bounds independently of frustum
      // culling. Recompute lazily when the user actually picks a sample.
      mesh.boundingSphere = null;
    }
    if (body.instanceColor) body.instanceColor.needsUpdate = true;
    tornPosition.needsUpdate = true;
    torn.geometry.setDrawRange(0, tornVertices);
    for (const object of [body, upper, lower, torn, selection, topTrail, lowerTrail]) object.material.depthTest = !xray;
  }
  function dispose() {
    group.removeFromParent();
    for (const mesh of [body, upper, lower]) mesh.dispose();
    for (const object of [body, upper, lower, torn, selection, topTrail, lowerTrail]) {
      object.geometry.dispose();
      object.material.dispose();
    }
  }
  return { group, body, upper, lower, bodySites, upperSites, lowerSites, update, setTrail, dispose };
}
