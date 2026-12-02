import {
  AlarmIcon,
  BellIcon,
  BrowserIcon,
  ChatsCircleIcon,
  NoteIcon,
  GearIcon,
  LightningIcon,
  RobotIcon,
  SendIcon,
} from "../../shared/design-system/icons/index";
import type { RegisteredPage } from "../../features/pages/service";

// Shell-owned presentation keeps plugin content independent of navigation chrome.
// Add page identities here; unknown plugins inherit a consistent layout default.
export const shellPresentation = {
  settings: { label: "Settings", icon: GearIcon, tone: "lavender" },
  channels: { label: "Messages", icon: ChatsCircleIcon, tone: "lime" },
} as const;

// Navigation order is host policy, never plugin activation timing. Match full
// contribution keys so an external page's local ID cannot claim a bundled slot.
const bundledOrder = [
  "buzz.channels/channels",
  "buzz.inbox/inbox",
  "buzz.drafts-and-sent/drafts-sent",
  "buzz.reminders/reminders",
  "buzz.bestie/bestie",
];
export function orderPages(pages: readonly RegisteredPage[]) {
  const rank = (page: RegisteredPage) => {
    const slot = bundledOrder.indexOf(page.key);
    return slot === -1 ? bundledOrder.length : slot;
  };
  return [...pages].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      pagePresentation(a).label.localeCompare(
        pagePresentation(b).label,
        "en",
      ) ||
      a.key.localeCompare(b.key, "en"),
  );
}

const bundledIcons = new Map<string, typeof BrowserIcon>([
  ["buzz.inbox/inbox", BellIcon],
  ["buzz.drafts-and-sent/drafts-sent", SendIcon],
  ["buzz.reminders/reminders", AlarmIcon],
  ["buzz.agents/agents", RobotIcon],
  ["buzz.workflows/workflows", LightningIcon],
  ["buzz.relay-notes/notes", NoteIcon],
  ["buzz.docs/docs", NoteIcon],
]);
/** Every primary app is a row in the Messages sidebar's Plugins card,
 * whatever placement it registered. Messages itself is the sidebar, so it
 * needs no row. */
export function listsInSidebar(page: RegisteredPage) {
  return Boolean(page.primary) && page.key !== "buzz.channels/channels";
}

/** The app whose navigation lists a destination: the shell shows that app's
 * sidebar unless the page supplies its own. Pages listed in
 * the Messages sidebar belong to Messages while it is registered;
 * conversations already select the Messages page. Every other destination,
 * including Settings and unlisted pages, owns itself. */
export function navigationOwner(
  pages: readonly RegisteredPage[],
  selected: string,
) {
  const messages = "buzz.channels/channels";
  const page = pages.find((page) => page.key === selected);
  return page &&
    (page.conversationNavigation || listsInSidebar(page)) &&
    pages.some((page) => page.key === messages)
    ? messages
    : selected;
}

type PagePresentation = Readonly<{
  label: string;
  icon: typeof BrowserIcon;
  tone: string;
  image?: string;
}>;
export function pagePresentation(page: RegisteredPage): PagePresentation {
  if (page.key === "buzz.channels/channels") return shellPresentation.channels;
  const tone = page.layout === "workspace" ? "lime" : "sky";
  const bundledIcon = bundledIcons.get(page.key);
  if (bundledIcon) return { label: page.title, icon: bundledIcon, tone };
  return {
    label: page.title,
    icon: BrowserIcon,
    tone,
    ...(page.icon === undefined ? {} : { image: page.icon }),
  };
}

/** Visibility compatibility for callers of AppShell predating registered sidebar contexts. */
export function legacySidebarAvailable(
  pages: readonly RegisteredPage[],
  selected: string,
) {
  return (
    navigationOwner(pages, selected) === "buzz.channels/channels" ||
    pages.some((page) => page.key === selected && !!page.sidebar)
  );
}
