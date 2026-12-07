import { describe, expect, it } from "vitest";
import { BoxGeometry, Matrix4, Vector3 } from "three";
import { hingePreviewPose, lowerHingeDisplayAngles } from "../src/wear/hingePreview";
import { jawHingeOrigin } from "../src/wear/hingeReference";
import type { Vec3 } from "../src/wear/crownRows";
import { advanceHingeWear, hingeWorldGeometry, prepareHingeWear } from "../src/wear/hingeClosure";
import { extractWearSurface } from "../src/wear/engine";
import { motionPreviewProps, type WearViewportProps } from "../src/wear/WearViewport";

describe("hinged closure motion preview", () => {
  const hinge = { distance: 80, offset: -60 }; // 100-unit rear-tooth radius
  const degrees = (arc: number) => arc / 100 * 180 / Math.PI;

  it("preserves the horizontal setback while changing joint height and arc radius", () => {
    const rear: Vec3 = [12, 5, -3];
    for (const offset of [-60, 0, 60]) {
      const settings = { distance: 80, offset };
      const joint = jawHingeOrigin(rear, settings);
      expect(joint).toEqual([-68, 5 + offset, -3]);
      const radius = Math.hypot(rear[0] - joint[0], rear[1] - joint[1]);
      const arc = hingePreviewPose(1, settings, "total", 10)!;
      expect(arc.angleDegrees * Math.PI / 180 * radius).toBeCloseTo(10, 10);
    }
  });

  it("starts at the configured pose until preparation determines the contact stroke", () => {
    const start = hingePreviewPose(0, hinge, "contact", 10)!;
    expect(start.angleDegrees).toBe(0);
    expect(start.firstContactFraction).toBeNull();
    const end = hingePreviewPose(1, hinge, "contact", 10)!;
    expect(end.travel).toBe(10);
    expect(end.angleDegrees).toBeCloseTo(degrees(10), 10);
  });

  it("adds free travel for a contact-relative stop and includes seating once", () => {
    const prepared = { initialOpening: -4, firstContactClosure: 2 };
    const preview = hingePreviewPose(.5, hinge, "contact", 8, prepared)!;
    expect(preview.totalTravel).toBe(10);
    expect(preview.firstContactFraction).toBe(.2);
    expect(preview.travel).toBe(5);
    expect(preview.angleDegrees).toBeCloseTo(degrees(9), 10);
  });

  it("scrubs a measured bite from its signed open pose to torque reversal", () => {
    const prepared = { initialOpening: 2, firstContactClosure: .1 };
    const range = {start:-4,end:.8};
    const open = hingePreviewPose(0, hinge, "total", 18, prepared,range)!;
    const closed = hingePreviewPose(1, hinge, "total", 18, prepared,range)!;
    expect(open.angleDegrees).toBeCloseTo(degrees(-6));
    expect(closed.angleDegrees).toBeCloseTo(degrees(-1.2));
    expect(closed.firstContactFraction).toBeCloseTo(4.1/4.8);
  });

  it("can scrub backwards from the current closure to an automatically opened start", () => {
    const prepared = { initialOpening: 2, firstContactClosure: .1, closure: 4 };
    const start = hingePreviewPose(0, hinge, "total", 5, prepared)!;
    expect(start.angleDegrees).toBeCloseTo(degrees(-2), 10);
    expect(start.totalTravel).toBe(5);
    const current = hingePreviewPose(prepared.closure / 5, hinge, "total", 5, prepared)!;
    expect(current.angleDegrees).toBeCloseTo(degrees(prepared.closure - prepared.initialOpening), 10);
  });

  it("omits a first-contact marker beyond the stop and rejects undefined motion", () => {
    const prepared = { initialOpening: 0, firstContactClosure: 20, closure: 0 };
    expect(hingePreviewPose(1, hinge, "total", 5, prepared)?.firstContactFraction).toBeNull();
    expect(hingePreviewPose(1, { distance: 0, offset: 0 }, "total", 5)).toBeNull();
    expect(hingePreviewPose(1, hinge, "total", NaN)).toBeNull();
  });

  it("keeps raw setup rotation independent from the rotation already baked into a result", () => {
    expect(lowerHingeDisplayAngles()).toEqual({ absolute: 0, bakedDelta: 0 });
    expect(lowerHingeDisplayAngles(undefined, 4)).toEqual({ absolute: 4, bakedDelta: 0 });
    expect(lowerHingeDisplayAngles(-2)).toEqual({ absolute: -2, bakedDelta: 0 });
    expect(lowerHingeDisplayAngles(-2, 0)).toEqual({ absolute: 0, bakedDelta: 2 });
  });

  it("scrubs the worn lower mesh about the solver hinge and keeps row visibility and the unworn overlay", () => {
    const block = (y: number) => {
      const mesh = new BoxGeometry(8, 2, 2).translate(4, y, 0);
      return { positions: new Float32Array(mesh.attributes.position.array), indices: new Uint32Array(mesh.index!.array) };
    };
    const originalUpper = block(1.3), originalLower = block(-1);
    const state = prepareHingeWear(originalUpper, originalLower,
      { spacing: .5, autoOpen: true, startingGap: .1 }, hinge, [0, 0, 0]);
    advanceHingeWear(state, 2, .5);
    expect(state.initialOpening).not.toBe(0);
    expect(state.removedLowerVolume).toBeGreaterThan(0);
    const upper = hingeWorldGeometry(state, extractWearSurface(state, "upper"), "upper");
    const lowerPolar = extractWearSurface(state, "lower");
    const lower = hingeWorldGeometry(state, lowerPolar, "lower");
    const frameAngle = degrees(state.closure - state.initialOpening);
    const { origin } = state.hinge;
    const props: WearViewportProps = {
      upper, lower, originalUpper, originalLower, upperPoseBaked: true, lowerPoseBaked: true,
      lowerHingeAngle: frameAngle, hinge: { origin, axis: [0, 0, 1], visible: true },
      upperOffsetY: 0, showUpper: false, showLower: true, showOriginal: true, view: "front",
      fitKey: 1, shading: "relief", lightAngle: 45, cavityStrength: .5,
    };
    // Start open, pass the achieved closure, then scrub back to the saved frame.
    for (const travel of [0, 1, 4, 2]) {
      const pose = hingePreviewPose(travel / 4, hinge, "total", 4, state)!;
      const shown = motionPreviewProps({ ...props, hingeMotionPreviewAngle: pose.angleDegrees });
      expect(shown.upper).toBe(upper);
      expect(shown.lower).toBe(lower);
      expect(shown).toMatchObject({ upperPoseBaked: true, lowerPoseBaked: true, showOriginal: true, showUpper: false, showLower: true });
      const { bakedDelta } = lowerHingeDisplayAngles(shown.lowerHingeAngle, shown.hingeMotionPreviewAngle);
      const displayRotation = new Matrix4().makeRotationZ(bakedDelta * Math.PI / 180);
      const worldOrigin = new Vector3(...origin), point = new Vector3(), expected = new Vector3();
      const posed = hingeWorldGeometry({ ...state, closure: travel }, lowerPolar, "lower");
      let maxError = 0;
      for (let i = 0; i < lower.positions.length; i += 3) {
        point.fromArray(lower.positions, i).sub(worldOrigin).applyMatrix4(displayRotation).add(worldOrigin);
        maxError = Math.max(maxError, point.distanceTo(expected.fromArray(posed.positions, i)));
      }
      expect(maxError).toBeLessThan(.00001);
    }
  });
});
