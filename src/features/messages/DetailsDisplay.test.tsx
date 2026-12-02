// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { RelaySession } from "../relay/session";
import { type DetailsState, DetailsMessage } from "./DetailsMessage";
import { setDetailsDisplayPreference } from "./details-preference";
import { MessageRow } from "./MessageRow";

afterEach(() => {
  cleanup();
  localStorage.clear();
  setDetailsDisplayPreference("open");
});

const details = (
  content: string,
  latestOwn: boolean,
  kept?: Map<string, DetailsState>,
) => (
  <DetailsMessage
    messageId="root"
    kept={kept}
    latestOwn={latestOwn}
    preview={
      <div>
        {content.split("\n\n").map((block) => (
          <p key={block}>{block}</p>
        ))}
      </div>
    }
  />
);
const long = "Findings brief\n\nMore of the findings follow.";

it("opens your agent's latest details message whole, and folds it in place", () => {
  render(details(long, true));
  const less = screen.getByRole("button", { name: "Show less" });
  expect(less).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(less);
  const more = screen.getByRole("button", { name: "Show more" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(more);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
});

it("keeps it open when a newer message arrives", () => {
  const view = render(details(long, true));
  view.rerender(details(long, false));
  expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
});

it("collapses earlier details messages, and the latest when set to", () => {
  const view = render(details(long, false));
  const more = screen.getByRole("button", { name: "Show more" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  // In a channel as in a thread, it expands in place, not in a dialog.
  fireEvent.click(more);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
  view.unmount();
  setDetailsDisplayPreference("collapsed");
  render(details(long, true));
  expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();
  // Changed back while on screen, it opens.
  act(() => setDetailsDisplayPreference("open"));
  expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
});

it("comes back as it was left when a list remounts it", () => {
  const kept = new Map<string, DetailsState>();
  const first = render(details(long, true, kept));
  fireEvent.click(screen.getByRole("button", { name: "Show less" }));
  first.unmount();
  // Still the latest, it stays folded; no longer the latest, it stays open.
  const second = render(details(long, true, kept));
  expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();
  second.unmount();
  kept.clear();
  render(details(long, true, kept)).unmount();
  render(details(long, false, kept));
  expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
});

it("offers no toggle on an open details message that is only its brief", () => {
  render(details("Only a brief.", true));
  expect(screen.getByText("Only a brief.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
});

const subscribe = () => () => {};
const noProfiles = new Map();
const session = (owner: string) =>
  ({
    channels: {
      list: () => ({ channels: [], status: "ready" }),
      subscribeList: subscribe,
    },
    messages: {},
    profiles: {
      subscribe,
      snapshot: () => noProfiles,
      owner: () => owner,
      ensure: async () => {},
    },
  }) as unknown as RelaySession;
const row = (viewer: string, latest: boolean) => (
  <MessageRow
    row={{
      id: "root",
      channelId: "channel",
      authorId: "agent",
      audience: "details",
      content: long,
      createdAt: 1,
      mentions: [],
      participants: [],
      attachments: [],
      reactions: [],
      replyCount: 0,
    }}
    profile={{ name: "Quinn", isAgent: true }}
    session={session("owner")}
    viewer={viewer}
    latest={latest}
    stackPrevious
    media={(url) => url}
    onOpenLink={() => false}
    day={false}
    retry={undefined}
  />
);

it.each([
  {
    case: "the latest, from the viewer's agent",
    viewer: "owner",
    latest: true,
    open: true,
  },
  {
    case: "the latest, from someone else's agent",
    viewer: "other",
    latest: true,
    open: false,
  },
  {
    case: "an earlier one, from the viewer's agent",
    viewer: "owner",
    latest: false,
    open: false,
  },
])("opens a details row only when it is $case", ({ viewer, latest, open }) => {
  render(row(viewer, latest));
  expect(
    screen.getByRole("button", { name: open ? "Show less" : "Show more" }),
  ).toBeInTheDocument();
});
