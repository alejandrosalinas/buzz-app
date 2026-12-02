import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  BACKGROUND_UPDATE_CHECK_INTERVAL_MS,
  createUpdates,
  UPDATE_DOWNLOAD_TIMEOUT_MS,
  type UpdateHandle,
  type UpdatePlatform,
  type Updates,
} from "./updates";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function handle(version = "1.2.3") {
  const download = deferred();
  const install = deferred();
  const update: UpdateHandle & {
    download: ReturnType<typeof vi.fn>;
    install: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  } = {
    version,
    download: vi.fn(() => download.promise),
    install: vi.fn(() => install.promise),
    close: vi.fn(async () => {}),
  };
  return { update, download, install };
}

let checks: ReturnType<typeof deferred<UpdateHandle | null>>[];
let platform: UpdatePlatform & {
  check: ReturnType<typeof vi.fn>;
  relaunch: ReturnType<typeof vi.fn>;
};
let updates: Updates | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  checks = [];
  platform = {
    desktop: true,
    check: vi.fn(() => {
      const check = deferred<UpdateHandle | null>();
      checks.push(check);
      return check.promise;
    }),
    relaunch: vi.fn(async () => {}),
  };
});

afterEach(() => {
  updates?.dispose();
  updates = undefined;
  vi.useRealTimers();
});

const start = () => {
  updates = createUpdates(platform);
  return updates;
};
const state = () => updates?.snapshot().state;
/** The native check starts after the previous handle is released. */
async function check(index: number) {
  // Flush microtasks only: fake-timer vi.waitFor would also advance the clock.
  for (let i = 0; i < 10 && !checks[index]; i++) await Promise.resolve();
  const pending = checks[index];
  if (!pending) throw new Error(`Update check ${index} did not start`);
  return pending;
}

it("downloads a background update, offers restart, then installs the newest release and relaunches", async () => {
  const updates = start();
  expect(state()).toBe("idle");
  const { update, download } = handle();
  (await check(0)).resolve(update);
  await vi.waitFor(() => expect(state()).toBe("downloading"));
  // The native download carries its own deadline; the check's does not apply.
  expect(update.download).toHaveBeenCalledWith(undefined, {
    timeout: UPDATE_DOWNLOAD_TIMEOUT_MS,
  });
  download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));

  // A newer release shipped while the ready one waited for a restart.
  const installing = updates.installAndRelaunch();
  expect(state()).toBe("installing");
  void updates.installAndRelaunch();
  const newer = handle("1.2.4");
  (await check(1)).resolve(newer.update);
  newer.download.resolve();
  newer.install.resolve();
  await installing;
  expect(update.close).toHaveBeenCalledOnce();
  expect(update.install).not.toHaveBeenCalled();
  expect(newer.update.install).toHaveBeenCalledOnce();
  expect(platform.relaunch).toHaveBeenCalledOnce();
});

it("installs the ready download unless the refresh downloads a newer release", async () => {
  const updates = start();
  const { update, download, install } = handle();
  (await check(0)).resolve(update);
  download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  // A stale feed can still offer a release older than the ready download.
  const older = handle("1.2.3-beta.4");
  const newer = handle("1.2.4");
  newer.download.reject(new Error("download interrupted"));
  platform.check
    .mockRejectedValueOnce(new Error("network down"))
    .mockResolvedValueOnce(older.update)
    .mockResolvedValueOnce(newer.update);
  install.reject(new Error("signature mismatch"));
  await updates.installAndRelaunch();
  await updates.installAndRelaunch();
  update.install.mockResolvedValueOnce(undefined);
  await updates.installAndRelaunch();
  expect(older.update.download).not.toHaveBeenCalled();
  expect(older.update.close).toHaveBeenCalledOnce();
  expect(newer.update.close).toHaveBeenCalledOnce();
  expect(update.install).toHaveBeenCalledTimes(3);
  expect(platform.relaunch).toHaveBeenCalledOnce();
});

it("reports a refused restart and stays running", async () => {
  platform.relaunch.mockRejectedValueOnce(
    "Agent shutdown incomplete; restart Buzz to finish the update: busy",
  );
  const updates = start();
  const { update, download, install } = handle();
  (await check(0)).resolve(update);
  download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  platform.check.mockResolvedValueOnce(null);
  install.resolve();
  await updates.installAndRelaunch();
  expect(updates.snapshot()).toEqual({
    state: "error",
    message:
      "Agent shutdown incomplete; restart Buzz to finish the update: busy",
  });
});

it("keeps quiet background results out of status but reports manual ones", async () => {
  const updates = start();
  const background = await check(0);
  background.resolve(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(state()).toBe("idle");

  const manual = updates.checkForUpdate();
  (await check(1)).resolve(null);
  await manual;
  expect(state()).toBe("up-to-date");

  const failing = updates.checkForUpdate();
  (await check(2)).reject(new Error("network down"));
  await failing;
  expect(updates.snapshot()).toEqual({
    state: "error",
    message: "network down",
  });
});

it("surfaces a manual check requested while a background check is in flight", async () => {
  const updates = start();
  const background = await check(0);
  void updates.checkForUpdate();
  expect(state()).toBe("checking");
  background.resolve(null);
  await vi.waitFor(() => expect(state()).toBe("up-to-date"));
});

it("keeps a downloading or ready update when a manual check is requested", async () => {
  const updates = start();
  const { update, download } = handle();
  (await check(0)).resolve(update);
  await vi.waitFor(() => expect(state()).toBe("downloading"));
  await updates.checkForUpdate();
  expect(state()).toBe("downloading");
  download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  await updates.checkForUpdate();
  expect(state()).toBe("ready");
  expect(platform.check).toHaveBeenCalledOnce();
  expect(update.download).toHaveBeenCalledOnce();
  expect(update.close).not.toHaveBeenCalled();
});

it("reports builds without the native updater as unavailable", async () => {
  const updates = start();
  (await check(0)).reject("plugin updater not found");
  await vi.advanceTimersByTimeAsync(0);
  expect(state()).toBe("idle");
  const manual = updates.checkForUpdate();
  (await check(1)).reject(new Error("plugin updater not found"));
  await manual;
  expect(state()).toBe("unavailable");
});

it("does not reach the native updater outside the desktop app", async () => {
  platform.desktop = false;
  const updates = start();
  await updates.checkForUpdate();
  expect(state()).toBe("unavailable");
  expect(platform.check).not.toHaveBeenCalled();
});

it("repeats background checks on the interval unless an update is in progress", async () => {
  start();
  (await check(0)).resolve(null);
  await vi.advanceTimersByTimeAsync(BACKGROUND_UPDATE_CHECK_INTERVAL_MS - 1);
  expect(platform.check).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(platform.check).toHaveBeenCalledTimes(2);

  const { update, download } = handle();
  (await check(1)).resolve(update);
  download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  await vi.advanceTimersByTimeAsync(BACKGROUND_UPDATE_CHECK_INTERVAL_MS);
  expect(platform.check).toHaveBeenCalledTimes(2);
  expect(update.close).not.toHaveBeenCalled();
});

it("reports download and install failures and retires a retry when the channel changes", async () => {
  platform.channels = async () => channels;
  const updater = createUpdates(platform, channelStorage().host);
  updates = updater;
  const first = handle();
  const closing = deferred();
  first.update.close.mockImplementation(() => closing.promise);
  (await check(0)).resolve(first.update);
  await vi.waitFor(() => expect(state()).toBe("downloading"));
  first.download.reject(new Error("download interrupted"));
  await vi.waitFor(() =>
    expect(updater.snapshot()).toEqual({
      state: "error",
      message: "download interrupted",
    }),
  );

  const second = handle("1.2.4");
  platform.check.mockResolvedValueOnce(second.update);
  const retiredRetry = updater.checkForUpdate();
  try {
    expect(first.update.close).toHaveBeenCalledOnce();
    updater.selectChannel("beta");
  } finally {
    closing.resolve();
    await retiredRetry;
  }
  expect(state()).toBe("idle");
  expect(platform.check).toHaveBeenCalledOnce();

  await updater.checkForUpdate();
  expect(platform.check).toHaveBeenLastCalledWith("beta");
  second.download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));

  platform.check.mockResolvedValueOnce(null);
  const installing = updater.installAndRelaunch();
  second.install.reject(new Error("signature mismatch"));
  await installing;
  expect(updater.snapshot()).toEqual({
    state: "error",
    message: "signature mismatch",
  });
  expect(platform.relaunch).not.toHaveBeenCalled();

  // A failed install keeps the handle; errors do not block the next background check.
  await vi.advanceTimersByTimeAsync(BACKGROUND_UPDATE_CHECK_INTERVAL_MS);
  expect(platform.check).toHaveBeenCalledTimes(4);
  expect(second.update.close).toHaveBeenCalledOnce();
});

it("stops background checks on dispose without closing an in-flight download", async () => {
  const updates = start();
  const { update } = handle();
  (await check(0)).resolve(update);
  await vi.waitFor(() => expect(state()).toBe("downloading"));
  updates.dispose();
  // An in-flight download keeps its handle until it settles.
  expect(update.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(BACKGROUND_UPDATE_CHECK_INTERVAL_MS);
  expect(platform.check).toHaveBeenCalledOnce();
});

const channels = {
  default: "stable",
  channels: [
    { id: "stable", label: "Stable" },
    { id: "beta", label: "Beta" },
  ],
};

function channelStorage(saved: string | null = null) {
  const storage = {
    getItem: vi.fn(() => saved),
    setItem: vi.fn((_key: string, value: string) => {
      saved = value;
    }),
  };
  return { storage, host: { localStorage: storage } as unknown as Window };
}

it("saves the channel, discards a ready update, and restores the choice on restart", async () => {
  const { host } = channelStorage();
  platform.channels = async () => channels;
  updates = createUpdates(platform, host);
  const first = handle();
  (await check(0)).resolve(first.update);
  first.download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  expect(platform.check).toHaveBeenLastCalledWith("stable");

  updates.selectChannel("beta");
  expect(state()).toBe("idle");
  expect(first.update.close).toHaveBeenCalledOnce();
  await updates.installAndRelaunch();
  expect(first.update.install).not.toHaveBeenCalled();
  expect(platform.relaunch).not.toHaveBeenCalled();
  expect(platform.check).toHaveBeenCalledOnce();

  updates.dispose();
  updates = createUpdates(platform, host);
  const next = await check(1);
  expect(platform.check).toHaveBeenLastCalledWith("beta");
  next.resolve(null);
  await vi.advanceTimersByTimeAsync(0);
});

it.each(["found", "failed"])(
  "retires a %s check from the old channel and honors a new manual check",
  async (result) => {
    platform.channels = async () => channels;
    updates = createUpdates(platform, channelStorage().host);
    const old = await check(0);
    updates.selectChannel("beta");
    await updates.checkForUpdate();
    const stale = handle();
    if (result === "found") old.resolve(stale.update);
    else old.reject(new Error("Old feed is offline"));
    const current = await check(1);
    expect(platform.check).toHaveBeenLastCalledWith("beta");
    expect(stale.update.download).not.toHaveBeenCalled();
    if (result === "found") expect(stale.update.close).toHaveBeenCalledOnce();
    current.resolve(null);
    await vi.waitFor(() => expect(state()).toBe("up-to-date"));
  },
);

it("keeps the channel fixed while downloading or installing", async () => {
  const { host, storage } = channelStorage();
  platform.channels = async () => channels;
  updates = createUpdates(platform, host);
  const pending = handle();
  try {
    (await check(0)).resolve(pending.update);
    await vi.waitFor(() => expect(state()).toBe("downloading"));
    updates.selectChannel("beta");
    expect(updates.channelSnapshot().selected).toBe("stable");
    expect(storage.setItem).not.toHaveBeenCalled();
    pending.download.resolve();
    await vi.waitFor(() => expect(state()).toBe("ready"));
    const install = updates.installAndRelaunch();
    updates.selectChannel("beta");
    expect(updates.channelSnapshot().selected).toBe("stable");
    expect(storage.setItem).not.toHaveBeenCalled();
    (await check(1)).resolve(null);
    pending.install.resolve();
    await install;
  } finally {
    pending.download.resolve();
    pending.install.resolve();
  }
});

it("keeps the active channel and ready update on a failed save, then retries", async () => {
  const { host, storage } = channelStorage();
  platform.channels = async () => channels;
  updates = createUpdates(platform, host);
  const ready = handle();
  (await check(0)).resolve(ready.update);
  ready.download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  storage.setItem.mockImplementationOnce(() => {
    throw new Error("Disk full");
  });
  updates.selectChannel("beta");
  expect(updates.channelSnapshot()).toMatchObject({
    selected: "stable",
    error: expect.any(String),
  });
  expect(state()).toBe("ready");
  expect(ready.update.close).not.toHaveBeenCalled();
  updates.selectChannel("beta");
  expect(updates.channelSnapshot()).toMatchObject({
    selected: "beta",
    error: null,
  });
  expect(ready.update.close).toHaveBeenCalledOnce();
});

it.each(["removed", "unreadable"])(
  "pauses checks for a %s saved channel until the user chooses one",
  async (problem) => {
    const { host, storage } = channelStorage("retired");
    if (problem === "unreadable")
      storage.getItem.mockImplementation(() => {
        throw new Error("Storage unavailable");
      });
    platform.channels = async () => channels;
    updates = createUpdates(platform, host);
    await vi.waitFor(() =>
      expect(updates?.channelSnapshot().error).toBeTruthy(),
    );
    expect(updates.channelSnapshot().selected).toBe("");
    expect(platform.check).not.toHaveBeenCalled();
    updates.selectChannel("beta");
    const manual = updates.checkForUpdate();
    (await check(0)).resolve(null);
    await manual;
    expect(platform.check).toHaveBeenLastCalledWith("beta");
    expect(updates.channelSnapshot().error).toBeNull();
  },
);

it("keeps fixed-feed builds independent of a saved channel", async () => {
  const { host, storage } = channelStorage("beta");
  platform.channels = async () => null;
  updates = createUpdates(platform, host);
  (await check(0)).resolve(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(platform.check).toHaveBeenLastCalledWith(undefined);
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(updates.channelSnapshot().channels).toEqual([]);
});

it("does not let a late old-handle close failure replace the new channel's result", async () => {
  platform.channels = async () => channels;
  updates = createUpdates(platform, channelStorage().host);
  const ready = handle();
  const closing = deferred();
  ready.update.close.mockImplementation(() => closing.promise);
  (await check(0)).resolve(ready.update);
  ready.download.resolve();
  await vi.waitFor(() => expect(state()).toBe("ready"));
  updates.selectChannel("beta");
  const manual = updates.checkForUpdate();
  (await check(1)).resolve(null);
  await manual;
  closing.reject(new Error("Resource already closed"));
  await closing.promise.catch(() => {});
  expect(state()).toBe("up-to-date");
});
