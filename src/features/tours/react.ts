import { useEffect, useSyncExternalStore } from "react";
import {
  activeModal,
  observeOverlays,
} from "../../shared/design-system/overlayLayer";
import type { Tours } from "./service";

const never = () => () => {};

/**
 * Whether it's this declared tour's turn to show. It asks for a turn while
 * `ready`, and steps aside while a modal is open. Without the tours service it
 * never gets one. Call `tours.end(key)` when the person finishes or closes it.
 */
export function useTourTurn(
  tours: Tours | undefined,
  key: string,
  ready = true,
) {
  useEffect(() => {
    if (!tours || !ready) return;
    return tours.request(key);
  }, [tours, key, ready]);
  const turn = useSyncExternalStore(
    tours?.subscribe ?? never,
    () => tours?.current() === key,
  );
  const modal = useSyncExternalStore(
    observeOverlays,
    () => !!activeModal(document),
  );
  return turn && !modal;
}
