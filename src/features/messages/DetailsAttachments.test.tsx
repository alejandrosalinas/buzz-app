// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChannelMessage } from "../relay/contracts";
import { MediaAttachment } from "./MediaAttachment";
import { MessageRow } from "./MessageRow";

const setPaused = (video: HTMLMediaElement, paused: boolean) =>
  Object.defineProperty(video, "paused", { configurable: true, value: paused });

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    setPaused(this, false);
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (this.paused) return;
    setPaused(this, true);
    this.dispatchEvent(new Event("pause"));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const video = {
  kind: "video" as const,
  url: "https://files.test/demo.mp4",
  name: "demo.mp4",
};
const image = (name: string) => ({
  kind: "image" as const,
  url: `https://files.test/${name}.png`,
  name: `${name}.png`,
});
const file = {
  kind: "file" as const,
  url: "https://files.test/report.pdf",
  name: "report.pdf",
};
const audio = {
  kind: "audio" as const,
  url: "https://files.test/voice.mp3",
  name: "voice.mp3",
};
const media = (url: string) =>
  `/api/relay/media?url=${encodeURIComponent(url)}`;

function row(
  attachments: ChannelMessage["attachments"],
  props: Partial<Parameters<typeof MessageRow>[0]> = {},
) {
  return (
    <MessageRow
      row={{
        id: "root",
        channelId: "channel",
        authorId: "author",
        audience: "details",
        content: "Findings brief\n\nMore of the findings follow.",
        createdAt: 1,
        mentions: [],
        participants: [],
        attachments,
        reactions: [],
        replyCount: 0,
      }}
      profile={{ name: "author" }}
      media={media}
      onOpenLink={() => false}
      day={false}
      retry={undefined}
      {...props}
    />
  );
}

it("keeps a details message's attachments under it as it expands in place", () => {
  render(row([video, image("one"), file, audio]));
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText("More of the findings follow.")).toBeInTheDocument();
  // The row's own list, once: nothing draws a second copy.
  expect(screen.getAllByRole("button", { name: "Play video" })).toHaveLength(1);
  expect(screen.getAllByText("report.pdf")).toHaveLength(1);
  expect(document.querySelectorAll("audio")).toHaveLength(1);
  expect(document.querySelectorAll('img[src*="one.png"]')).toHaveLength(1);
});

it("keeps a row mounted while a reader plays its video, to take it back", async () => {
  const release = vi.fn();
  const keepMounted = vi.fn(() => release);
  const chat = render(row([video], { keepMounted }));
  const brief = document.querySelector("video");
  if (!brief) throw new Error("Missing brief video");
  fireEvent.click(screen.getByRole("button", { name: "Play video" }));
  expect(keepMounted).toHaveBeenCalledExactlyOnceWith("root");
  // A pin is released a task after it is dropped.
  const later = () => act(() => new Promise((resolve) => setTimeout(resolve)));

  // The sheet over the composer draws the reader outside the row.
  const reader = render(
    <MediaAttachment
      attachment={video}
      media={media}
      handoff={{ messageId: "root", reader: true }}
    />,
  );
  // The reader shows the row's own player, which plays on.
  expect(reader.container.querySelector("video")).toBe(brief);
  expect(chat.container.contains(brief)).toBe(false);
  expect(brief.paused).toBe(false);
  await later();
  expect(release).not.toHaveBeenCalled();
  reader.unmount();
  expect(chat.container.contains(brief)).toBe(true);
  expect(brief.paused).toBe(false);
  await later();
  expect(release).not.toHaveBeenCalled();
  expect(keepMounted).toHaveBeenCalledOnce();
});

it("lends a reader the video the chat plays, with the message also shown as its thread's root", () => {
  const chat = render(row([video]));
  const played = chat.container.querySelector("video");
  if (!played) throw new Error("Missing brief video");
  // The thread's root draws the message as a second brief, newer than the
  // chat's.
  const thread = render(row([video]));
  fireEvent.click(
    within(chat.container).getByRole("button", { name: "Play video" }),
  );
  const open = () =>
    render(
      <MediaAttachment
        attachment={video}
        media={media}
        handoff={{ messageId: "root", reader: true }}
      />,
    );
  let reader = open();
  expect(reader.container.querySelector("video")).toBe(played);
  expect(played.paused).toBe(false);
  reader.unmount();
  expect(chat.container.contains(played)).toBe(true);

  // Closing the thread leaves the chat's brief to lend.
  thread.unmount();
  reader = open();
  expect(reader.container.querySelector("video")).toBe(played);
  expect(played.paused).toBe(false);
  reader.unmount();
  expect(chat.container.contains(played)).toBe(true);
});

it("opens the reader's media menu on a right-click of the video it borrows", () => {
  // In one tree, as the app draws the sheet over the composer, so React
  // routes the video's events by where it rendered it.
  const reader = (
    <MediaAttachment
      attachment={video}
      media={media}
      handoff={{ messageId: "root", reader: true }}
    />
  );
  const chat = render(<div>{row([video])}</div>);
  chat.rerender(
    <div>
      {row([video])}
      <section aria-label="Reader">{reader}</section>
    </div>,
  );
  const borrowed = screen
    .getByRole("region", { name: "Reader" })
    .querySelector("video");
  if (!borrowed) throw new Error("Missing borrowed video");
  fireEvent.contextMenu(borrowed, { clientX: 10, clientY: 10 });
  expect(
    screen.getByRole("menuitem", { name: "Copy video URL" }),
  ).toBeInTheDocument();
});
