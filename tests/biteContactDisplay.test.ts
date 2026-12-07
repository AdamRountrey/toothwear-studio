import { describe, expect, it } from "vitest";
import { Raycaster, Vector3 } from "three";
import { contactScaleMaximum, makeBiteContactTiles } from "../src/wear/biteContactDisplay";
import type { BiteContactMap, BiteContactMapRow } from "../src/wear/protocol";

describe("bite contact surface display", () => {
  const row: BiteContactMapRow = {
    corners: Float32Array.from([0, 1, 2].flatMap(x => [x,0,0, x+1,0,0, x+1,1,0, x,1,0])),
    pressure: Float32Array.of(10, 0, 5),
    pressureWear: Float32Array.of(0, 0, .002),
    unresolved: Uint8Array.of(0, 0, 0),
    slip: Float32Array.of(0, 0, .1),
    repeats: Uint32Array.of(4, 7, 0),
  };
  const map: BiteContactMap = { bite: 9, pressureCutoff: 10, upper: row, lower: { ...row, pressure: Float32Array.of(20, 0, 10) } };

  it("uses one physical range for both rows", () => {
    expect(contactScaleMaximum(map, "pressure")).toBe(20);
    expect(contactScaleMaximum(map, "slip")).toBeCloseTo(.1);
  });

  it("maps each cumulative wear mechanism independently on a reopened, unloaded jaw", () => {
    const worn = { ...row, pressure: new Float32Array(3),
      foodWear: Float32Array.of(0,.003,.001), directWear: Float32Array.of(.017,0,.002) };
    for (const [metric,visible,maximum] of [
      ["foodWear",[1,1,2,2],.003], ["directWear",[0,0,2,2],.017]
    ] as const) {
      const scale=contactScaleMaximum({...map,upper:worn},metric);
      expect(scale).toBeCloseTo(maximum,6);
      const tiles=makeBiteContactTiles(worn,metric,scale);
      expect(tiles.patchAtTriangle).toEqual(visible);
      tiles.mesh.geometry.dispose(); tiles.mesh.material.dispose();
    }
  });

  it("colors only actual last-bite pressure loss and preserves the two surfaces' recession depths", () => {
    const lower = { ...row, pressureWear: Float32Array.of(0, 0, .004) };
    const maximum = contactScaleMaximum({ ...map, lower }, "pressureWear");
    expect(maximum).toBeCloseTo(.004, 7);
    const upperTiles = makeBiteContactTiles(row, "pressureWear", maximum);
    const lowerTiles = makeBiteContactTiles(lower, "pressureWear", maximum);
    expect(upperTiles.patchAtTriangle).toEqual([2, 2]);
    expect(upperTiles.mesh.geometry.getAttribute("color").getX(8))
      .not.toBeCloseTo(lowerTiles.mesh.geometry.getAttribute("color").getX(8));
    const off = { ...row, pressureWear: new Float32Array(3) };
    const noWear = makeBiteContactTiles(off, "pressureWear", 0);
    expect(noWear.patchAtTriangle).toHaveLength(0);
    for (const { mesh } of [upperTiles, lowerTiles, noWear]) { mesh.geometry.dispose(); mesh.material.dispose(); }
  });

  it("leaves patches with an unresolved tangent out of both the slip colors and the scale", () => {
    const unresolved = { ...row, unresolved: Uint8Array.of(0, 0, 1) };
    const maximum = contactScaleMaximum({ ...map, upper: unresolved, lower: unresolved }, "slip");
    expect(maximum).toBe(0);
    const { mesh, patchAtTriangle } = makeBiteContactTiles(unresolved, "slip", maximum);
    expect(patchAtTriangle).toEqual([0, 0]);
    mesh.geometry.dispose();
    mesh.material.dispose();
  });

  it("retains loaded zero-slip cells and picks the right patch after hiding historical contacts", () => {
    for (const metric of ["slip", "pressure", "repeats"] as const) {
      const {mesh, patchAtTriangle} = makeBiteContactTiles(row, metric, contactScaleMaximum(map, metric));
      const pick = (x: number) => {
        const ray = new Raycaster(new Vector3(x, .3, 1), new Vector3(0, 0, -1));
        const hit = ray.intersectObject(mesh, false)[0];
        return hit?.faceIndex != null ? patchAtTriangle[hit.faceIndex] : undefined;
      };
      expect(pick(.4)).toBe(0);
      expect(pick(1.4)).toBe(metric === "repeats" ? 1 : undefined);
      expect(pick(2.4)).toBe(2);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  });
});
