import { describe, expect, it } from "vitest";
import { hingePreviewPose } from "../src/wear/hingePreview";
import { jawHingeOrigin } from "../src/wear/hingeReference";
import type { Vec3 } from "../src/wear/crownRows";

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
});
