import { describe, expect, it } from "vitest";
import { pixelBounds, regionBetween } from "../src/shared/region";

describe("visible-tab region", () => {
  it("supports reversed drags and clips to the viewport", () => {
    expect(regionBetween(530, 300, -2, 45, 500, 400)).toEqual({
      x:0, y:45, width:500, height:255, viewportWidth:500, viewportHeight:400,
    });
    expect(regionBetween(20, 5, 21, 6, 500, 400)).toBeUndefined();
  });
  it("crops inward on fractional page zoom on a Retina screen", () => {
    const r = regionBetween(10.2, 20.7, 71.5, 80.9, 1000, 600)!;
    expect(pixelBounds(r, 1500, 900)).toEqual({left:16, top:32, width:91, height:89});
  });
  it("rejects invalid and resized crops", () => {
    const r = regionBetween(10, 20, 80, 100, 1000, 600)!;
    expect(() => pixelBounds(r, 800, 600)).toThrow();
    expect(() => pixelBounds({...r, x:-20}, 1000, 600)).toThrow();
    expect(() => pixelBounds({...r, height:NaN}, 1000, 600)).toThrow();
  });
});
