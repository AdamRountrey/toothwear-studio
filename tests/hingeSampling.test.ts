import { BoxGeometry } from "three";
import { describe, expect, it } from "vitest";
import type { WearGeometry } from "../src/wear/engine";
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
