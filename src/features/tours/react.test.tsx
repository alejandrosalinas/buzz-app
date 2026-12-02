// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useTourTurn } from "./react";
import type { Tours } from "./service";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("steps aside while a modal is open, then comes back", async () => {
  const tours: Tours = {
    declare: () => () => {},
    request: () => () => {},
    current: () => "buzz.channels/sidebar",
    end: () => {},
    subscribe: () => () => {},
  };
  const { result } = renderHook(() =>
    useTourTurn(tours, "buzz.channels/sidebar"),
  );
  expect(result.current).toBe(true);
  const modal = document.createElement("div");
  modal.setAttribute("aria-modal", "true");
  await act(async () => {
    document.body.append(modal);
  });
  expect(result.current).toBe(false);
  await act(async () => {
    modal.remove();
  });
  expect(result.current).toBe(true);
});
