import { BoxGeometry } from "three";
import { describe, expect, it } from "vitest";
import { sampleSolidColumns, solidIntervalsFromHits, type WearGeometry } from "../src/wear/engine";
import { sampleHingeColumns } from "../src/wear/hingeSampling";

function box(width: number, height: number, x: number): WearGeometry {
  const mesh = new BoxGeometry(width, height, 2).translate(x, 0, 0);
  return { positions: Float32Array.from(mesh.attributes.position.array), indices: Uint32Array.from(mesh.index!.array) };
}

// The radius-10 path is tangent with the Y axis at (10, 0).
// Select that exact radius, and place the Z sample on the slice through the centre.
const grid = { nx: 1, nz: 1, originX: 10 - .500013, originZ: -.500029, spacing: 1 };
const sample = (mesh: WearGeometry) => sampleHingeColumns(mesh, grid, 1e-8, [0, 0, 0], 10, () => {});

describe("sampling tooth solids on circular paths", () => {
  it("captures both derivatives of the original angular cap on a slanted planar face", () => {
    const mesh = box(2, 16, 10);
    for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += .5 * mesh.positions[i + 2];
    // The entering and exiting intersections satisfy r cos(theta) = 9 + 0.5 z.
    const R = 20, root = Math.sqrt(100 - 81);
    const cap = sampleHingeColumns(mesh, grid, 1e-8, [0, 0, 0], R, () => {}, true).columns[0][0];
    expect(cap.initialMinSlope?.[0]).toBeCloseTo(-R * 9 / (10 * root), 10);
    expect(cap.initialMinSlope?.[1]).toBeCloseTo(R * .5 / root, 10);
    expect(cap.initialMaxSlope?.[0]).toBeCloseTo(R * 9 / (10 * root), 10);
    expect(cap.initialMaxSlope?.[1]).toBeCloseTo(-R * .5 / root, 10);
    expect(sample(mesh).columns[0][0].initialMinSlope).toBeUndefined();
  });

  it("captures world X/Z slopes on an isolated straight path only when requested", () => {
    const mesh = box(2, 3, 10);
    for (let i = 0; i < mesh.positions.length; i += 3)
      mesh.positions[i + 1] += 2 * (mesh.positions[i] - 10) - .5 * mesh.positions[i + 2];
    const cap = sampleSolidColumns(mesh, grid, 1e-8, () => {}, true).columns[0][0];
    for (const slope of [cap.initialMinSlope, cap.initialMaxSlope]) {
      expect(slope?.[0]).toBeCloseTo(2, 10);
      expect(slope?.[1]).toBeCloseTo(-.5, 10);
    }
    expect(sampleSolidColumns(mesh, grid, 1e-8, () => {}).columns[0][0].initialMinSlope).toBeUndefined();
  });

  it("retains solid bounds but discards a source slope when coincident faces disagree", () => {
    const { columns, openColumns } = solidIntervalsFromHits([[
      {y: 1, direction: 1, slope: [1, 0]}, {y: 1, direction: 1, slope: [0, 0]},
      {y: 2, direction: -1, slope: [1, 0]}, {y: 2, direction: -1, slope: [1, 0]},
    ]], 1e-8);
    expect(openColumns).toBe(0);
    expect(columns[0][0]).toMatchObject({ min: 1, max: 2, initialMaxSlope: [1, 0] });
    expect(columns[0][0].initialMinSlope).toBeUndefined();
  });

  it("enters and exits the same large planar face at different angles", () => {
    // Both ends of the box's x=9 face lie outside the circle.
    const { columns, openColumns } = sample(box(2, 16, 10));
    const angle = Math.acos(9 / 10);
    expect(openColumns).toBe(0);
    expect(columns[0]).toHaveLength(1);
    expect(columns[0][0].min).toBeCloseTo(-10 * angle, 8);
    expect(columns[0][0].max).toBeCloseTo(10 * angle, 8);
  });

  it("keeps a reversed internal shell as two disjoint solid arcs", () => {
    const outside = box(2, 16, 10), hole = box(1, 2, 10);
    const positions = Float32Array.from([...outside.positions, ...hole.positions]);
    const cavity = Array.from(hole.indices!, v => v + outside.positions.length / 3);
    cavity.reverse();
    const indices = Uint32Array.from([...outside.indices!, ...cavity]);
    const { columns, openColumns } = sample({ positions, indices });
    expect(openColumns).toBe(0);
    expect(columns[0]).toHaveLength(2);
    const innerAngle = Math.asin(1 / 10);
    expect(columns[0][0].max).toBeCloseTo(-10 * innerAngle, 8);
    expect(columns[0][1].min).toBeCloseTo(10 * innerAngle, 8);
  });

  it("collects zero solid length when the arc just touches a face", () => {
    const { columns, openColumns } = sample(box(2, 16, 11));
    expect(openColumns).toBe(0);
    expect(columns[0]).toEqual([]);
  });
});
