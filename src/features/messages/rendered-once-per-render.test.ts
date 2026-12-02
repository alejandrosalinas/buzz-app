import { describe, expect, it, vi } from "vitest";
import { renderedOncePerRender } from "./rendered-once-per-render";

describe("renderedOncePerRender", () => {
  it("returns the same element when Virtua asks for an index again", () => {
    const render = vi.fn((row: string, index: number) => ({ row, index }));
    const child = renderedOncePerRender(render);
    const first = child("a", 0);
    expect(child("a", 0)).toBe(first);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("renders each index once and only the indices asked for", () => {
    const render = vi.fn((row: string, _index: number) => ({ row }));
    const child = renderedOncePerRender(render);
    child("a", 0);
    child("c", 2);
    child("c", 2);
    expect(render.mock.calls.map(([, index]) => index)).toEqual([0, 2]);
  });

  it("builds fresh elements after a new render of the timeline", () => {
    const render = (row: string) => ({ row });
    const before = renderedOncePerRender(render)("a", 0);
    const after = renderedOncePerRender(render)("a", 0);
    expect(after).not.toBe(before);
    expect(after).toEqual(before);
  });
});
