import { describe, expect, it } from "vitest";
import { BoxGeometry } from "three";
import { advanceWear, extractWearSurface, prepareWear, type WearGeometry } from "../src/wear/engine";
import { advanceHingeWear, hingeSnapshot, hingeWorldGeometry, prepareHingeWear } from "../src/wear/hingeClosure";
import type { Vec3 } from "../src/wear/crownRows";
import { nextGeometricWearRequest, type GeometricRunSettings } from "../src/wear/runControl";

function block(x0: number, x1: number, y0: number, y1: number, z0 = -1, z1 = 1): WearGeometry {
  const mesh = new BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return { positions: new Float32Array(mesh.attributes.position.array), indices: new Uint32Array(mesh.index!.array) };
}

const reference: Vec3 = [0, 0, 0];
const settings = { distance: 100, offset: 0 };
const lower = block(0, 20, -5, 0);
const pitch = 0.25;

describe("geometric closure about a posterior Z hinge", () => {
  it("batches continuous hinged runs and keeps Step at one increment", () => {
    const state = prepareHingeWear(block(0, 20, 0, 5), lower, { spacing: pitch }, settings, reference);
    const snapshot = hingeSnapshot(state);
    const run: GeometricRunSettings = { jawMotion: "hinge", target: 2.1, step: .25, share: .5, pullTarget: 0, pullStep: 0 };
    expect(nextGeometricWearRequest(snapshot, run, true)).toEqual({ type: "hinge-run", target: 2.1, step: .25, share: .5 });
    expect(nextGeometricWearRequest(snapshot, run, false)).toMatchObject({ type: "advance", target: .25 });
    expect(nextGeometricWearRequest(snapshot, { ...run, jawMotion: "closing" }, true)).toMatchObject({ type: "advance", target: .25 });
    expect(nextGeometricWearRequest({ ...snapshot, closure: run.target }, run, true)).toBeNull();
  });

  it("uses radius-dependent travel and physical sector volumes, including equal sharing and nonpenetration", () => {
    const upper = block(0, 20, 0, 5);
    const state = prepareHingeWear(upper, lower, { spacing: pitch }, settings, reference);
    expect(state.firstContactClosure).toBeCloseTo(0, 10);
    advanceHingeWear(state, 0.5, 0.5);
    const snapshot = hingeSnapshot(state);
    // Along a flat contact plane y=0, each strip of width dr closes by
    // r*0.005 radians. Integrate over x=100..120 and z=-1..1.
    const volumePerRow = 0.5 * 0.005 * 2 * (120 ** 2 - 100 ** 2) / 2;
    expect(snapshot.removedUpperVolume).toBeCloseTo(volumePerRow, 5);
    expect(snapshot.removedLowerVolume).toBeCloseTo(volumePerRow, 5);
    expect(snapshot.contactArea).toBeCloseTo(40, 8);
    for (const c of state.columns) {
      if (c.upperStart < c.upper.length && c.lowerEnd >= 0)
        expect(c.upper[c.upperStart].min - state.closure - c.lower[c.lowerEnd].max).toBeGreaterThanOrEqual(-1e-8);
    }
    advanceHingeWear(state, state.closure, 0.5);
    expect(hingeSnapshot(state).removedLowerVolume).toBe(snapshot.removedLowerVolume);
  });

  it("finds first touch at the anterior end and seats by one rigid rotation without wear", () => {
    const upper = block(0, 20, 1, 6);
    const state = prepareHingeWear(upper, lower, { spacing: pitch }, settings, reference);
    // The upper face is y=1 so its intersection angle is asin(1/r).
    const outerSample = 120 - pitch * (1 - 0.500013);
    expect(state.firstContactClosure).toBeCloseTo(100 * Math.asin(1 / outerSample), 8);
    const seated = prepareHingeWear(upper, lower, { spacing: pitch, startingGap: 0.1 }, settings, reference);
    expect(seated.initialOpening).toBeCloseTo(0.1 - state.firstContactClosure, 8);
    advanceHingeWear(seated, 0.099, 0.7);
    expect(hingeSnapshot(seated).removedUpperVolume).toBe(0);
    expect(hingeSnapshot(seated).removedLowerVolume).toBe(0);
    const before = hingeWorldGeometry(seated, extractWearSurface(seated, "lower"), "lower");
    const upperBefore = hingeWorldGeometry(seated, extractWearSurface(seated, "upper"), "upper");
    advanceHingeWear(seated, 0.1, 0.7);
    const after = hingeWorldGeometry(seated, extractWearSurface(seated, "lower"), "lower");
    expect(after.positions.length).toBe(before.positions.length);
    const angle = 0.001 / 100;
    for (let i = 0; i < before.positions.length; i += 81) {
      const x = before.positions[i] + 100, y = before.positions[i + 1];
      expect(after.positions[i]).toBeCloseTo(-100 + x * Math.cos(angle) - y * Math.sin(angle), 4);
      expect(after.positions[i + 1]).toBeCloseTo(x * Math.sin(angle) + y * Math.cos(angle), 4);
    }
    expect(hingeWorldGeometry(seated, extractWearSurface(seated, "upper"), "upper").positions).toEqual(upperBefore.positions);
  });

  it("agrees across increments and tends to Y translation for a distant hinge", () => {
    const upper = block(0, 20, 0, 5);
    const options = { spacing: 0.5 }, far = { distance: 100_000, offset: 0 };
    const once = prepareHingeWear(upper, lower, options, far, reference);
    const stepped = prepareHingeWear(upper, lower, options, far, reference);
    const translated = prepareWear(upper, lower, options);
    advanceHingeWear(once, 0.5, 0.2);
    for (const target of [0.1, 0.25, 0.5]) advanceHingeWear(stepped, target, 0.2);
    const linear = advanceWear(translated, 0.5, 0.2);
    for (const key of ["removedUpperVolume", "removedLowerVolume"] as const) {
      expect(once[key]).toBeCloseTo(stepped[key], 9);
      expect(once[key]).toBeCloseTo(linear[key], 2);
    }
  });

  it("stops at the requested distance after a fractional approach and tolerates the same target twice", () => {
    const state = prepareWear(block(0, 4, 0, 20), block(0, 4, -20, 0),
      { spacing: 1, startingGap: 0.168480001533168 });
    expect(advanceWear(state, 10.1).closure).toBe(10.1);
    const loss = state.removedUpperVolume;
    expect(advanceWear(state, 10.1).removedUpperVolume).toBe(loss);
  });

  it("preserves lateral movement from a vertical joint offset", () => {
    // Vertical paths never meet, whereas conservation of radius lets these two
    // separated X ranges coincide through a small positive rotation.
    const a = block(0.55, 1.55, 1.5, 2.5), b = block(-0.5, 0.5, -0.5, 0.5);
    const state = prepareHingeWear(a, b, { spacing: 0.05 }, { distance: 10, offset: 8 }, reference);
    advanceHingeWear(state, state.firstContactClosure + 0.2, 0.5);
    expect(state.removedUpperVolume).toBeGreaterThan(0);
    expect(state.removedLowerVolume).toBeCloseTo(state.removedUpperVolume, 10);
    expect(() => prepareWear(a, b, { spacing: 0.05 })).toThrow(/no opposing/);
  });

  it.each([0, 0.3, 0.5, 1])("spreads wear in radius and Z and removes the requested physical volume share %s", upperShare => {
    // Facing caps at angle zero overlap in just one radial bin and one Z slice.
    const upper = block(0, 4, 0, 2, -2, 1), lower = block(3, 7, -2, 0, 0, 3);
    const hinge = { distance: 10, offset: 0 };
    const prepare = (contactSpread?: number) => prepareHingeWear(upper, lower, { spacing: 1, contactSpread }, hinge, reference);
    const spread = prepare(0.5), exact = prepare();
    advanceHingeWear(spread, 0.2, upperShare);
    advanceHingeWear(exact, 0.2, upperShare);
    const cell = (state: typeof spread, radius: number, z: number) => {
      const i = Math.floor(radius - state.grid.originX), j = Math.floor(z - state.grid.originZ);
      return state.columns[j * state.grid.nx + i];
    };
    const capLoss = (state: typeof spread, row: "upper" | "lower", radius: number, z: number) => {
      const cap = cell(state, radius, z)[row][0];
      return row === "upper" ? cap.min - cap.initialMin : cap.initialMax - cap.max;
    };
    for (const [row, radius, z] of [
      ["upper", 12.5, 0.5], ["upper", 13.5, -0.5], ["lower", 14.5, 0.5], ["lower", 13.5, 1.5],
    ] as const) {
      expect(capLoss(exact, row, radius, z)).toBe(0);
      const share = row === "upper" ? upperShare : 1 - upperShare;
      if (share > 0) expect(capLoss(spread, row, radius, z)).toBeGreaterThan(0);
      else expect(capLoss(spread, row, radius, z)).toBe(0);
    }
    expect(capLoss(spread, "upper", 10.5, 0.5)).toBe(0);
    expect(capLoss(spread, "lower", 16.5, 0.5)).toBe(0);

    let upperVolume = 0, lowerVolume = 0;
    for (const [i, column] of spread.columns.entries()) {
      const { originX, nx, spacing } = spread.grid;
      const radius = originX + ((i % nx) + 0.5) * spacing;
      const sectorVolumePerTravel = spacing ** 2 * radius / spread.hinge.referenceRadius;
      for (const cap of column.upper) upperVolume += (cap.min - cap.initialMin) * sectorVolumePerTravel;
      for (const cap of column.lower) lowerVolume += (cap.initialMax - cap.max) * sectorVolumePerTravel;
      const a = column.upper[column.upperStart], b = column.lower[column.lowerEnd];
      if (a && b) expect(a.min - spread.closure - b.max).toBeGreaterThanOrEqual(-1e-10);
    }
    const snapshot = hingeSnapshot(spread);
    expect(snapshot.contactSpread).toBe(0.5);
    expect(snapshot.removedUpperVolume).toBeCloseTo(upperVolume, 12);
    expect(snapshot.removedLowerVolume).toBeCloseTo(lowerVolume, 12);
    expect(upperVolume / (upperVolume + lowerVolume)).toBeCloseTo(upperShare, 12);
  });

  it("preserves exact wear at zero spread and checks Gaussian footprint limits before sampling", () => {
    const upper = block(0, 4, 0, 2);
    const prepare = (contactSpread?: number) => prepareHingeWear(upper, lower, { spacing: pitch, contactSpread }, settings, reference);
    const exact = prepare(), zero = prepare(0);
    advanceHingeWear(exact, 0.31, 0.4);
    advanceHingeWear(zero, 0.31, 0.4);
    expect(zero.columns).toEqual(exact.columns);
    expect(hingeSnapshot(zero)).toEqual(hingeSnapshot(exact));
    for (const sigma of [-1, Infinity, NaN, 6 * pitch])
      expect(() => prepare(sigma)).toThrow(/contact spread/i);
  });
});
