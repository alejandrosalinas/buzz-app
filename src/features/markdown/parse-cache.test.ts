import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it, vi } from "vitest";
import { guardDocument } from "./guard";
import {
  isMarkdownTooDeep,
  parseCommonMark,
  parseGfm,
  parseGfmTable,
  remarkCachedTree,
  remarkSingletonGfm,
} from "./parse-cache";
import type { MarkdownProfile } from "./profiles";

const GFM_PROFILE: MarkdownProfile = {
  syntax: [remarkGfm],
  transforms: [],
  html: "omit",
};

vi.mock("mdast-util-from-markdown", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("mdast-util-from-markdown")>();
  return { ...actual, fromMarkdown: vi.fn(actual.fromMarkdown) };
});

describe("markdown parse cache", () => {
  it("memoizes CommonMark, GFM, and GFM-table parses by content and invalidates on edits", () => {
    const content = "**hello** [link](https://example.com/cache-test-1)";
    const edited = "**hello** [link](https://example.com/cache-test-2)";
    vi.mocked(fromMarkdown).mockClear();

    const firstCm = parseCommonMark(content);
    const secondCm = parseCommonMark(content);
    expect(secondCm).toBe(firstCm);
    expect(fromMarkdown).toHaveBeenCalledTimes(1);

    const editedCm = parseCommonMark(edited);
    expect(editedCm).not.toBe(firstCm);
    expect(fromMarkdown).toHaveBeenCalledTimes(2);

    const firstGfm = parseGfm(content);
    const secondGfm = parseGfm(content);
    expect(secondGfm).toBe(firstGfm);
    expect(fromMarkdown).toHaveBeenCalledTimes(3);

    const tableDoc = "| a | b |\n| --- | --- |\n| 1 || 2 |";
    const firstTable = parseGfmTable(tableDoc);
    const secondTable = parseGfmTable(tableDoc);
    expect(secondTable).toBe(firstTable);
    expect(fromMarkdown).toHaveBeenCalledTimes(4);
  });

  it("isolates cached ASTs when remarkCachedTree supplies a tree to a mutating pipeline", () => {
    const content = "Paragraph with **bold** and `code` for clone test";
    const parsed = parseGfm(content);
    const snapshot = JSON.stringify(parsed.tree);
    const processor: { parser?: () => Root } = {};
    remarkCachedTree.call(processor, parsed.tree);
    const copy = processor.parser?.();
    expect(copy).toBeDefined();
    if (!copy) return;
    copy.children.length = 0;
    expect(JSON.stringify(parsed.tree)).toBe(snapshot);
    expect(parseGfm(content).tree.children.length).toBeGreaterThan(0);
  });

  it("bounds deeply nested GFM input before recursive autolink transforms overflow the stack", () => {
    const deep = `${"> ".repeat(20_000)}deep`;
    vi.mocked(fromMarkdown).mockClear();
    const first = parseGfm(deep);
    expect(first.tooDeep).toBe(true);
    expect(first.tableCells).toBe(0);
    expect(parseGfm(deep)).toBe(first);
    expect(fromMarkdown).toHaveBeenCalledTimes(1);
  });

  it("enforces MAX_MARKDOWN_DEPTH consistently at length 100 and on GFM-only extra depth", () => {
    const len100 = `${">".repeat(99)}a`;
    expect(len100).toHaveLength(100);
    expect(parseCommonMark(len100).tooDeep).toBe(true);
    expect(parseGfm(len100).tooDeep).toBe(true);
    expect(guardDocument(len100, GFM_PROFILE, { chars: 100_000 })).toBe(false);

    const gfmAutolinkDeep = `${"> ".repeat(98)}www.example.com`;
    expect(parseGfm(gfmAutolinkDeep).tooDeep).toBe(true);
    const processor: { parser?: (text: string) => Root } = {};
    remarkSingletonGfm.call(processor);
    let caught: unknown;
    try {
      processor.parser?.(gfmAutolinkDeep);
    } catch (error) {
      caught = error;
    }
    expect(isMarkdownTooDeep(caught)).toBe(true);
  });

  it("evicts old entries once the byte budget is exceeded and skips oversized, node-dense, or too-deep scans", () => {
    const probe = "**eviction-probe-unique**";
    parseCommonMark(probe);
    vi.mocked(fromMarkdown).mockClear();
    parseCommonMark(probe);
    expect(fromMarkdown).toHaveBeenCalledTimes(0);

    // Fill past the 512 KB budget with ~30 KB plain-paragraph bodies (each under 64 KB cap).
    const filler = "x".repeat(30_000);
    for (let i = 0; i < 20; i++) parseCommonMark(`**fill-${i}** ${filler}`);
    vi.mocked(fromMarkdown).mockClear();
    parseCommonMark(probe);
    expect(fromMarkdown).toHaveBeenCalledTimes(1);

    // Oversized body (>64 KB) must not evict probe or stay cached.
    const oversized = `**huge** ${"y".repeat(70_000)}`;
    parseCommonMark(oversized);
    vi.mocked(fromMarkdown).mockClear();
    parseCommonMark(probe);
    expect(fromMarkdown).toHaveBeenCalledTimes(0);
    parseCommonMark(oversized);
    expect(fromMarkdown).toHaveBeenCalledTimes(1);

    // Small source with thousands of AST nodes must be rejected by node-count weight.
    const denseMarkup = "*a* ".repeat(500);
    expect(denseMarkup.length).toBeLessThan(4_000);
    parseCommonMark(denseMarkup);
    parseGfm(denseMarkup);
    vi.mocked(fromMarkdown).mockClear();
    parseCommonMark(probe);
    expect(fromMarkdown).toHaveBeenCalledTimes(0);
    parseCommonMark(denseMarkup);
    parseGfm(denseMarkup);
    expect(fromMarkdown).toHaveBeenCalledTimes(2);

    // Too-deep CommonMark scans stop descending at MAX_MARKDOWN_DEPTH and must
    // never be cached, even when their unwalked subtree holds thousands of nodes
    // while source length stays well under the 64 KiB cache cap.
    const deepDense = `${">".repeat(102)}${"*a* ".repeat(500)}`;
    expect(deepDense.length).toBeLessThan(4_000);
    const firstDeep = parseCommonMark(deepDense);
    expect(firstDeep.tooDeep).toBe(true);
    vi.mocked(fromMarkdown).mockClear();
    parseCommonMark(probe);
    expect(fromMarkdown).toHaveBeenCalledTimes(0);
    const secondDeep = parseCommonMark(deepDense);
    expect(secondDeep).not.toBe(firstDeep);
    expect(fromMarkdown).toHaveBeenCalledTimes(1);
  });
});
