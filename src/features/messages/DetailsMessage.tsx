import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { useDetailsDisplayPreference } from "./details-preference";
import styles from "./Messages.module.css";

const HEADING = /^H[1-6]$/;

/** Whether the chat holds back any of the message: a later block, or a brief
 * longer than its lines. The brief follows a leading heading when an older
 * details message has one. */
function holdsBack(clip: HTMLElement) {
  const text = clip.firstElementChild;
  if (!text) return false;
  const blocks = [...text.children];
  const shown = blocks[0] && HEADING.test(blocks[0].tagName) ? 2 : 1;
  return (
    blocks.length > shown ||
    blocks
      .slice(0, shown)
      .some((block) => block.scrollHeight > block.clientHeight + 1)
  );
}

/** What a details message shows, kept by a list that unmounts rows it scrolls
 * away from, so one comes back as the reader left it. */
export type DetailsState = {
  toggled?: boolean | undefined;
  wasLatest: boolean;
};

/** A details message reads in the chat as its opening brief, and expands and
 * folds in place, in a channel as in a thread. The latest one from the
 * viewer's own agent starts expanded unless the setting says otherwise, and
 * stays so as newer messages arrive. */
export function DetailsMessage({
  messageId,
  preview,
  onExpand,
  onAutoOpen,
  kept,
  latestOwn = false,
}: {
  messageId: string;
  /** The whole message as the chat renders it; only its brief shows until it
   * expands. */
  preview: ReactNode;
  /** Expanding or folding, which is reading intent. */
  onExpand?: (() => void) | undefined;
  /** Drawn expanded as the latest, before the list places it. */
  onAutoOpen?: ((messageId: string) => void) | undefined;
  /** Where a list that unmounts rows keeps what each one shows. */
  kept?: Map<string, DetailsState> | undefined;
  /** The conversation's latest message, from one of the viewer's agents. */
  latestOwn?: boolean | undefined;
}) {
  const opens = useDetailsDisplayPreference().display === "open";
  const saved = kept?.get(messageId);
  // Once the latest, it stays open: a newer message never folds the one
  // being read.
  const [wasLatest, setWasLatest] = useState(latestOwn || !!saved?.wasLatest);
  if (latestOwn && !wasLatest) setWasLatest(true);
  // Until it is folded or expanded, it follows the setting.
  const [toggled, setToggled] = useState(saved?.toggled);
  const expanded = toggled ?? (opens && wasLatest);
  useLayoutEffect(() => {
    if (wasLatest || toggled !== undefined)
      kept?.set(messageId, { toggled, wasLatest });
  }, [kept, messageId, toggled, wasLatest]);
  const autoOpen = expanded && toggled === undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list places it once each time it opens on its own.
  useLayoutEffect(() => {
    if (autoOpen) onAutoOpen?.(messageId);
  }, [autoOpen, messageId]);
  const toggle = (next: boolean) => {
    onExpand?.();
    setToggled(next);
  };
  const clip = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  // Expanded, nothing is held back; the toggle stays for Show less. One that
  // starts expanded offers it when there is more than its brief.
  useLayoutEffect(() => {
    const element = clip.current;
    if (!element) return;
    if (expanded) {
      setClipped((was) => was || holdsBack(element));
      return;
    }
    const measure = () => setClipped(holdsBack(element));
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [expanded]);
  return (
    <div className={styles.detailsPreview} data-clipped={clipped || undefined}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Show more is the keyboard path; this only widens the pointer target. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Show more is the keyboard path; this only widens the pointer target. */}
      <div
        ref={clip}
        className={expanded ? styles.detailsBody : styles.detailsClip}
        onClick={(event) => {
          // Links, mentions and selected text keep their own meaning.
          if (
            !clipped ||
            expanded ||
            (event.target instanceof Element &&
              event.target.closest("a, button, [role=button]")) ||
            !getSelection()?.isCollapsed
          )
            return;
          toggle(true);
        }}
      >
        {preview}
      </div>
      {clipped && (
        <span className={styles.detailsMore}>
          <Button
            variant="link"
            size="inline"
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            {expanded ? "Show less" : "Show more"}
          </Button>
        </span>
      )}
    </div>
  );
}
