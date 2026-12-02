// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fromMarkdown } from "mdast-util-from-markdown";
import remarkGfm from "remark-gfm";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("mdast-util-from-markdown", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("mdast-util-from-markdown")>();
  return { ...actual, fromMarkdown: vi.fn(actual.fromMarkdown) };
});
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import type { Contribution } from "../../plugins/contributions";
import type { CodeBlockRenderer } from "../conversation/contracts";
import { DOCUMENT_PROFILE, DOCUMENT_RENDER_CELLS } from "./document-profile";
import { guardDocument, parseForGuard } from "./guard";
import { MarkdownDocument, sharedComponents } from "./MarkdownDocument";

afterEach(cleanup);

const diagram: Contribution<CodeBlockRenderer> = {
  id: "diagram",
  key: "test/diagram",
  pluginId: "test",
  revision: "1",
  title: "Diagram",
  matches: (language) => language === "mermaid",
  component: ({ code }) => <figure>{code}</figure>,
};
const renderers = [diagram];
const codeBlocks = { snapshot: () => renderers, subscribe: () => () => {} };

it("renders a document with copy and plugin blocks", () => {
  render(
    <MarkdownDocument
      content={"# Title\n\n- item\n\n```\nplain\n```\n\n```mermaid\ngraph\n```"}
      profile={DOCUMENT_PROFILE}
      components={sharedComponents}
      capabilities={{ codeBlocks, copy: true, openLink: () => false }}
      scale="document"
      className="host"
    />,
    { wrapper: ToastProvider },
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Title");
  expect(screen.getByRole("listitem")).toHaveTextContent("item");
  expect(screen.getByRole("figure")).toHaveTextContent("graph");
  expect(
    screen.getAllByRole("button", { name: "Copy code block" }),
  ).toHaveLength(2);
});

it("leaves code plain without copy or a registry", () => {
  render(
    <MarkdownDocument
      content={"```mermaid\ngraph\n```"}
      profile={DOCUMENT_PROFILE}
      components={sharedComponents}
      scale="inherit"
    />,
  );
  expect(screen.queryByRole("figure")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("graph")).toBeInTheDocument();
});

it("keeps link elements mounted when the per-instance URL policy changes", () => {
  const draw = (base: string) => (
    <MarkdownDocument
      content="[doc](page)"
      profile={DOCUMENT_PROFILE}
      urlTransform={(url) => new URL(url, base).href}
      components={sharedComponents}
      scale="document"
    />
  );
  const view = render(draw("https://a.example/"));
  const link = screen.getByRole("link", { name: "doc" });
  expect(link).toHaveAttribute("href", "https://a.example/page");
  view.rerender(draw("https://b.example/"));
  expect(screen.getByRole("link", { name: "doc" })).toBe(link);
  expect(link).toHaveAttribute("href", "https://b.example/page");
});

it("routes links through the host when it opens them", () => {
  const openLink = vi.fn(() => true);
  render(
    <MarkdownDocument
      content="[site](https://example.com)"
      profile={DOCUMENT_PROFILE}
      components={sharedComponents}
      capabilities={{ openLink }}
      scale="document"
    />,
  );
  screen.getByRole("link", { name: "site" }).click();
  expect(openLink).toHaveBeenCalledWith("https://example.com/");
});

it("guards size, depth and expanded table cells with the profile's syntax", () => {
  const limits = { chars: 1_000_000, cells: DOCUMENT_RENDER_CELLS };
  expect(guardDocument("# fine", DOCUMENT_PROFILE, limits)).toBe(true);
  expect(guardDocument("x".repeat(11), DOCUMENT_PROFILE, { chars: 10 })).toBe(
    false,
  );
  expect(guardDocument(">".repeat(5_000), DOCUMENT_PROFILE, limits)).toBe(
    false,
  );
  const header = `|${" a |".repeat(200)}\n|${" - |".repeat(200)}\n`;
  const sparse = header + "| x |\n".repeat(60);
  expect(guardDocument(sparse, DOCUMENT_PROFILE, limits)).toBe(false);
  expect(guardDocument(sparse, DOCUMENT_PROFILE, { chars: 1e6 })).toBe(true);
  // Syntax comes from the profile: without GFM there is no table to count.
  expect(
    parseForGuard(sparse, { ...DOCUMENT_PROFILE, syntax: [] }).children.some(
      (node) => node.type === "table",
    ),
  ).toBe(false);
  expect(
    parseForGuard(sparse, {
      ...DOCUMENT_PROFILE,
      syntax: [remarkGfm],
    }).children.some((node) => node.type === "table"),
  ).toBe(true);
});

it("shares one GFM parse across guardDocument, MarkdownDocument mount, and capability rerenders", () => {
  const doc =
    "# Shared doc\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n[link](https://example.com/shared)";
  vi.mocked(fromMarkdown).mockClear();

  expect(
    guardDocument(doc, DOCUMENT_PROFILE, {
      chars: 100_000,
      cells: DOCUMENT_RENDER_CELLS,
    }),
  ).toBe(true);
  const view = render(
    <MarkdownDocument
      content={doc}
      profile={DOCUMENT_PROFILE}
      components={sharedComponents}
      capabilities={{ openLink: () => false, copy: true }}
      scale="document"
    />,
    { wrapper: ToastProvider },
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Shared doc",
  );
  // Guard + render share the single GFM parse.
  expect(fromMarkdown).toHaveBeenCalledTimes(1);

  // Re-rendering with a fresh capabilities object must not re-parse.
  for (let i = 0; i < 4; i++) {
    view.rerender(
      <MarkdownDocument
        content={doc}
        profile={DOCUMENT_PROFILE}
        components={sharedComponents}
        capabilities={{ openLink: () => false, copy: i % 2 === 0 }}
        scale="document"
      />,
    );
  }
  expect(fromMarkdown).toHaveBeenCalledTimes(1);

  // Editing content invalidates and renders the updated document.
  view.rerender(
    <MarkdownDocument
      content="# Updated doc"
      profile={DOCUMENT_PROFILE}
      components={sharedComponents}
      capabilities={{ openLink: () => false, copy: true }}
      scale="document"
    />,
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Updated doc",
  );
  expect(fromMarkdown).toHaveBeenCalledTimes(2);
});

it("renders wrapped source instead of blank when an unguarded MarkdownDocument exceeds GFM depth", () => {
  let open = "";
  let close = "";
  for (let i = 0; i < 120; i++) {
    const mark = i % 2 === 0 ? "~" : "~~";
    open += `${mark}x `;
    close = ` x${mark}${close}`;
  }
  const nestedTildes = `${open}deep-doc${close}`;
  const view = render(
    <MarkdownDocument
      content={nestedTildes}
      profile={DOCUMENT_PROFILE}
      components={sharedComponents}
      scale="document"
    />,
  );
  const code = view.container.querySelector("pre > code");
  expect(code).not.toBeNull();
  expect(code?.textContent).toBe(nestedTildes);
});
