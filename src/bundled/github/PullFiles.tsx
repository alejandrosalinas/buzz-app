import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { ArrowSquareOutIcon } from "../../shared/design-system/icons/index";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { DiffViewer, scrollParent } from "../diffs/DiffViewer";
import { parsePatch } from "../diffs/parse";
import type { GitHubDiff } from "./gh";
import { readable } from "./object";
import styles from "./GitHub.module.css";

/** One patch per file, so a file the parser cannot render falls back to raw
 * text without taking the rest of the diff with it. */
export function splitPatch(content: string): string[] {
  return content.split(/^(?=diff --git )/m).filter((part) => part.trim());
}

/** Keeps the reader's place while files above it change height, as they draw
 * near view or swap raw text for highlighted code. WebKit's own scroll
 * anchoring ran away here (each drawn file pushed the view further down), so
 * the list opts out of it and this does the same job in every engine. */
function useHoldPlace(list: RefObject<HTMLElement | null>, parts: unknown) {
  useEffect(() => {
    const element = list.current;
    if (!element || !parts || typeof ResizeObserver === "undefined") return;
    const heights = new WeakMap<Element, number>();
    const observer = new ResizeObserver((entries) => {
      if (!element.getClientRects().length) return;
      const scroller = scrollParent(element);
      const top = scroller?.getBoundingClientRect().top ?? 0;
      let moved = 0;
      let shift = 0;
      // Document order: each file's old bottom is its bottom now, less what
      // it and the files above it grew by.
      for (const entry of [...entries].sort((a, b) =>
        a.target.compareDocumentPosition(b.target) &
        Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
      )) {
        const height = entry.target.getBoundingClientRect().height;
        const before = heights.get(entry.target);
        heights.set(entry.target, height);
        if (before === undefined || height === before) continue;
        moved += height - before;
        if (entry.target.getBoundingClientRect().bottom - moved <= top)
          shift += height - before;
      }
      if (shift) (scroller ?? document.scrollingElement)?.scrollBy(0, shift);
    });
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [list, parts]);
}

/** A pull request's Files changed, read for the base and head it names. */
export function PullFiles({
  url,
  pull,
  diff,
  visible = true,
}: {
  url: string;
  pull: Parameters<GitHubDiff>[0];
  diff: GitHubDiff;
  visible?: boolean | undefined;
}) {
  const { repository, base, head, merged } = pull;
  const [result, setResult] = useState<string | Error>();
  useEffect(() => {
    const controller = new AbortController();
    diff({ repository, base, head, merged }, controller.signal).then(
      (content) => {
        if (!controller.signal.aborted) setResult(content);
      },
      (failure) => {
        if (!controller.signal.aborted) setResult(readable(failure));
      },
    );
    return () => controller.abort();
  }, [diff, repository, base, head, merged]);
  const parts = useMemo(
    () =>
      typeof result === "string"
        ? splitPatch(result).map((content) => ({
            content,
            files: parsePatch(content),
          }))
        : undefined,
    [result],
  );
  const list = useRef<HTMLDivElement>(null);
  useHoldPlace(list, parts);
  return (
    <LoadingRegion
      pending={result === undefined}
      label="Loading changes from GitHub…"
      feedback={
        result instanceof Error ? (
          <div role="alert">
            <p>{result.message}</p>
            <a
              className={styles.external}
              href={`${url}/files`}
              target="_blank"
              rel="noreferrer"
            >
              Open on GitHub <ArrowSquareOutIcon size={14} />
            </a>
          </div>
        ) : undefined
      }
    >
      {parts &&
        (parts.length ? (
          <div ref={list} className={styles.files}>
            {parts.map((part, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: A file's patch can repeat; its place in this diff cannot.
              <div key={index}>
                <DiffViewer
                  content={part.content}
                  files={part.files}
                  visible={visible}
                />
              </div>
            ))}
          </div>
        ) : (
          <p className={styles.files}>No file changes.</p>
        ))}
    </LoadingRegion>
  );
}
