import { invoke, isTauri } from "@tauri-apps/api/core";
import { check, Update } from "@tauri-apps/plugin-updater";

export type UpdateChannel = { id: string; label: string };
export type UpdateChannelConfig = {
  channels: UpdateChannel[];
  default: string;
};
const CHANNEL_KEY = "buzz-update-channel.v1";

export type UpdateStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "up-to-date" }
  | { state: "unavailable" }
  | { state: "available"; version: string }
  | { state: "downloading" }
  | { state: "installing" }
  | { state: "ready" }
  | { state: "error"; message: string };

/** The subset of the Tauri updater handle this owner uses. */
export type UpdateHandle = {
  version: string;
  download(onEvent: undefined, options: { timeout: number }): Promise<void>;
  install(): Promise<void>;
  close(): Promise<void>;
};

export type UpdatePlatform = {
  desktop: boolean;
  channels?(): Promise<UpdateChannelConfig | null>;
  check(channel?: string): Promise<UpdateHandle | null>;
  relaunch(): Promise<void>;
};

export const BACKGROUND_UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
// Native request deadlines, so a stalled server cannot pin a check or download.
// The updater does not carry the check timeout over to the download.
export const UPDATE_CHECK_TIMEOUT_MS = 30 * 1000;
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
// Neither a background nor a manual check replaces an update in progress.
const CHECK_BLOCKED_STATES = new Set<UpdateStatus["state"]>([
  "available",
  "downloading",
  "installing",
  "ready",
]);

const tauriPlatform: UpdatePlatform = {
  desktop: isTauri(),
  channels: () => invoke("update_channels"),
  check: async (channel) => {
    if (channel) {
      const metadata = await invoke<
        ConstructorParameters<typeof Update>[0] | null
      >("update_channel_check", { channel });
      return metadata ? new Update(metadata) : null;
    }
    return check({
      headers: { "Cache-Control": "no-cache" },
      timeout: UPDATE_CHECK_TIMEOUT_MS,
    });
  },
  // Restarts only after agent shutdown is confirmed, like Quit.
  relaunch: () => invoke("update_restart"),
};

/** SemVer precedence, ignoring build metadata; positive when `a` is newer. */
function compareVersions(a: string, b: string) {
  const parse = (version: string) => {
    const [core = "", pre] = (version.split("+")[0] ?? "").split(/-(.*)/);
    return [core.split("."), pre ? pre.split(".") : []] as const;
  };
  const [coreA, preA] = parse(a);
  const [coreB, preB] = parse(b);
  for (let i = 0; i < 3; i++) {
    const difference = Number(coreA[i] ?? 0) - Number(coreB[i] ?? 0);
    if (difference) return difference;
  }
  // A release outranks its prereleases.
  if (!preA.length || !preB.length) return preB.length - preA.length;
  for (let i = 0; i < Math.max(preA.length, preB.length); i++) {
    const x = preA[i];
    const y = preB[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const numericX = /^\d+$/.test(x);
    const numericY = /^\d+$/.test(y);
    if (numericX && numericY) return Number(x) - Number(y);
    if (numericX !== numericY) return numericX ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

const toErrorMessage = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

// Builds without updater configuration do not register the native plugin.
const isUpdaterUnavailable = (message: string) =>
  message.includes("plugin updater not found") ||
  message.includes("not initialized");

/** App-wide update lifecycle: background checks, download, install and relaunch. */
export function createUpdates(
  platform: UpdatePlatform = tauriPlatform,
  host: Window | undefined = typeof window === "undefined" ? undefined : window,
) {
  let status: UpdateStatus = { state: "idle" };
  let channelsLoaded = false;
  let channelState = {
    channels: [] as UpdateChannel[],
    selected: "",
    error: null as string | null,
  };
  let revision = 0;
  let disposed = false;
  let update: UpdateHandle | null = null;
  let checkInFlight = false;
  let downloadInFlight = false;
  let installInFlight = false;
  let manualResultRequested = false;
  let inlineViews = 0;
  let noticeRecovery = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const setStatus = (next: UpdateStatus) => {
    status = next;
    if (next.state === "ready") noticeRecovery = false;
    notify();
  };

  const closeUpdate = async () => {
    if (downloadInFlight || installInFlight || !update) return;
    const current = update;
    update = null;
    await current.close();
  };

  const download = async () => {
    const current = update;
    if (downloadInFlight || !current) return;
    downloadInFlight = true;
    try {
      setStatus({ state: "downloading" });
      await current.download(undefined, {
        timeout: UPDATE_DOWNLOAD_TIMEOUT_MS,
      });
      setStatus({ state: "ready" });
    } catch (err) {
      setStatus({ state: "error", message: toErrorMessage(err) });
    } finally {
      downloadInFlight = false;
      if (disposed) await closeUpdate();
    }
  };

  const installAndRelaunch = async () => {
    let current = update;
    if (installInFlight || !current) return;
    installInFlight = true;
    try {
      setStatus({ state: "installing" });
      // Background checks pause while an update is ready, so a newer release
      // may have shipped since this one downloaded. If the feed offers nothing
      // newer than the download, or its check or download fails, install the
      // download already on disk.
      const latest = await platform
        .check(channelState.selected || undefined)
        .catch(() => null);
      const newer =
        latest &&
        compareVersions(latest.version, current.version) > 0 &&
        (await latest
          .download(undefined, { timeout: UPDATE_DOWNLOAD_TIMEOUT_MS })
          .then(
            () => true,
            () => false,
          ));
      await (newer ? current : latest)?.close();
      if (newer) update = current = latest;
      await current.install();
      update = null;
      await platform.relaunch();
    } catch (err) {
      noticeRecovery = true;
      setStatus({ state: "error", message: toErrorMessage(err) });
    } finally {
      installInFlight = false;
    }
  };

  const runCheck = async (background: boolean) => {
    if (disposed) return;
    if (!platform.desktop) {
      if (!background) setStatus({ state: "unavailable" });
      return;
    }
    if (checkInFlight) {
      if (!background) {
        manualResultRequested = true;
        setStatus({ state: "checking" });
      }
      return;
    }
    if (CHECK_BLOCKED_STATES.has(status.state)) return;

    checkInFlight = true;
    manualResultRequested = false;
    const started = revision;
    try {
      await closeUpdate();
      if (disposed || started !== revision) return;
      if (!background) setStatus({ state: "checking" });
      if (!channelsLoaded) {
        const config = await platform.channels?.();
        if (disposed) return;
        channelsLoaded = true;
        if (config) {
          channelState = {
            channels: config.channels,
            selected: "",
            error: null,
          };
          try {
            const saved =
              host?.localStorage.getItem(CHANNEL_KEY) ?? config.default;
            if (config.channels.some((channel) => channel.id === saved))
              channelState.selected = saved;
            else
              channelState.error =
                "Your saved update channel is no longer supported. Choose a channel to resume updates.";
          } catch {
            channelState.error =
              "Your update channel could not be read. Choose a channel to resume updates.";
          }
          notify();
        }
      }
      if (channelState.channels.length && !channelState.selected) {
        setStatus({ state: "idle" });
        return;
      }
      const found = await platform.check(channelState.selected || undefined);
      if (disposed || started !== revision) {
        await found?.close();
        return;
      }
      if (found) {
        update = found;
        setStatus({ state: "available", version: found.version });
        void download();
      } else if (!background || manualResultRequested) {
        setStatus({ state: "up-to-date" });
      }
    } catch (err) {
      if (disposed || started !== revision) return;
      const message = toErrorMessage(err);
      if (!background || manualResultRequested || !channelsLoaded)
        setStatus(
          isUpdaterUnavailable(message)
            ? { state: "unavailable" }
            : { state: "error", message },
        );
    } finally {
      const recheck =
        !disposed && started !== revision && manualResultRequested;
      manualResultRequested = false;
      checkInFlight = false;
      if (recheck) void runCheck(false);
    }
  };

  void runCheck(true);
  const interval = setInterval(
    () => void runCheck(true),
    BACKGROUND_UPDATE_CHECK_INTERVAL_MS,
  );

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => status,
    channelSnapshot: () => channelState,
    selectChannel(id: string) {
      if (disposed || downloadInFlight || installInFlight) return;
      if (!channelState.channels.some((channel) => channel.id === id))
        throw new Error("Unsupported update channel");
      if (channelState.selected === id && !channelState.error) return;
      try {
        if (!host) throw new Error("Storage unavailable");
        host.localStorage.setItem(CHANNEL_KEY, id);
      } catch {
        channelState = {
          ...channelState,
          error:
            "The update channel could not be saved. Try again. Your channel has not changed.",
        };
        notify();
        return;
      }
      revision++;
      manualResultRequested = false;
      channelState = { ...channelState, selected: id, error: null };
      noticeRecovery = false;
      setStatus({ state: "idle" });
      const selectedRevision = revision;
      void closeUpdate().catch((error) => {
        if (
          !disposed &&
          selectedRevision === revision &&
          status.state === "idle"
        )
          setStatus({ state: "error", message: toErrorMessage(error) });
      });
    },
    /** Settings shows the same action inline; the toast yields while it is on screen. */
    showInline() {
      inlineViews++;
      notify();
      return () => {
        inlineViews--;
        notify();
      };
    },
    inlineVisible: () => inlineViews > 0,
    dismissNotice() {
      noticeRecovery = false;
      notify();
    },
    /** Keep failed installs and their retry results reachable outside Settings. */
    noticeRecovery: () => noticeRecovery,
    checkForUpdate: () => runCheck(false),
    installAndRelaunch,
    dispose() {
      disposed = true;
      revision++;
      clearInterval(interval);
      void closeUpdate();
    },
  };
}

export type Updates = ReturnType<typeof createUpdates>;
