import { fromMarkdown } from "mdast-util-from-markdown";
import { expect, it, vi } from "vitest";
import { detailsBrief, messageAudience } from "./audience";

vi.mock("mdast-util-from-markdown", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("mdast-util-from-markdown")>();
  return { ...actual, fromMarkdown: vi.fn(actual.fromMarkdown) };
});

const event = (...tags: string[][]) =>
  ({ tags }) as unknown as Parameters<typeof messageAudience>[0];

it("reads agents and details audiences; anything else is for everyone", () => {
  expect(messageAudience(event(["audience", "agents"]))).toBe("agents");
  expect(messageAudience(event(["audience", "details"]))).toBe("details");
  expect(messageAudience(event(["audience", "everyone"]))).toBeUndefined();
  expect(messageAudience(event(["audience", "detail"]))).toBeUndefined();
  expect(messageAudience(event())).toBeUndefined();
});

it("briefs details as their first paragraph, after a leading heading", () => {
  expect(detailsBrief("\nThe brief.\n\nHidden.\n\nAlso hidden.")).toBe(
    "The brief.",
  );
  expect(detailsBrief("# Title\n\nThe brief.\n\nHidden.")).toBe(
    "# Title\n\nThe brief.",
  );
  expect(detailsBrief("Only a brief.")).toBe("Only a brief.");
  // Markdown blocks end the brief without a blank line, as the chat shows it.
  expect(detailsBrief("Public brief.\n# Appendix\nPRIVATE_DETAIL")).toBe(
    "Public brief.",
  );
  expect(detailsBrief("Brief.\n- hidden item")).toBe("Brief.");
  expect(detailsBrief("Brief.\n```\nhidden\n```")).toBe("Brief.");
  expect(detailsBrief("Two lines\nof one brief.\n\nHidden.")).toBe(
    "Two lines\nof one brief.",
  );
});

it("skips blocks the chat doesn't render when choosing the brief", () => {
  const long = Array.from({ length: 80 }, (_, index) => `w${index}`).join(" ");
  expect(detailsBrief(`<!-- note -->\n\n${long}\n\nHidden.`)).toBe(long);
  expect(detailsBrief("[x]: https://secret.example/token\n\nBrief.")).toBe(
    "Brief.",
  );
  expect(detailsBrief("[^1]: A leading footnote.\n\nBrief.[^1]")).toBe(
    "Brief.[^1]",
  );
  expect(
    detailsBrief("# Title\n\n<!-- note -->\n\nThe brief.\n\nHidden."),
  ).toBe("# Title\n\nThe brief.");
  // Raw HTML the chat shows as text is a block, without its comments.
  expect(detailsBrief("<div><!-- note -->Shown</div>\n\nHidden.")).toBe(
    "<div>Shown</div>",
  );
  expect(detailsBrief("<!-- only a note -->")).toBe("");
});

it("memoizes detailsBrief by content, invalidates on edits, and guards deep nesting", () => {
  const body = "# Memoized details\n\nSummary line.\n\nHidden body.";
  vi.mocked(fromMarkdown).mockClear();
  expect(detailsBrief(body)).toBe("# Memoized details\n\nSummary line.");
  expect(detailsBrief(body)).toBe("# Memoized details\n\nSummary line.");
  expect(fromMarkdown).toHaveBeenCalledTimes(1);

  const edited = "# Memoized details\n\nEdited summary.\n\nHidden body.";
  expect(detailsBrief(edited)).toBe("# Memoized details\n\nEdited summary.");
  expect(fromMarkdown).toHaveBeenCalledTimes(2);

  // Too-deep details messages fall back to their first blank-line-separated block
  // instead of overflowing the stack or going blank.
  const singleDeep = `${"> ".repeat(20_000)}deep`;
  expect(detailsBrief(singleDeep)).toBe(singleDeep);
  expect(detailsBrief(`Summary line.\n\n${singleDeep}`)).toBe("Summary line.");

  let open = "";
  let close = "";
  for (let i = 0; i < 120; i++) {
    const mark = i % 2 === 0 ? "~" : "~~";
    open += `${mark}x `;
    close = ` x${mark}${close}`;
  }
  const nestedTildes = `${open}core${close}`;
  expect(detailsBrief(`${nestedTildes}\n\nHidden.`)).toBe(nestedTildes);
});
