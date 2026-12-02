import { test, expect } from "./source-fixture.mjs";

test("startup saves read only the value being patched after importing the version 2 budget", async ({
  page,
  context,
  sourceOrigin,
}) => {
  const url = `${sourceOrigin}/startup-persistence-test`;
  await context.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { createHeadPersistence, MAX_BYTES } = await import(
      "/src/features/relay/persistence.ts"
    );
    const relay = "https://example.org";
    const scope = `viewer-a:${relay}`;
    const otherScope = `viewer-b:${relay}`;
    const otherMirror = `${otherScope}:profiles`;
    const mb = 1024 * 1024;
    const large = (size) => "x".repeat(size * mb);
    const roster = (size) => ({
      discovery: {
        savedAt: Date.now(),
        relayAuthor: "relay-author",
        events: [{ content: large(size) }],
      },
    });
    const row = (key, data) => ({
      key,
      data,
      bytes: JSON.stringify(data).length,
      savedAt: Date.now(),
    });
    const v2 = async (work) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("buzz-channel-heads-v1", 2);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("heads", { keyPath: "key" });
          request.result.createObjectStore("startup", { keyPath: "key" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction("startup", "readwrite");
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
          work(tx.objectStore("startup"));
        });
      } finally {
        db.close();
      }
    };
    await v2((store) => {
      store.put(row(scope, roster(2)));
      store.put(row(otherScope, roster(2)));
      store.put(row(otherMirror, [large(2)]));
    });

    const persistence = createHeadPersistence("viewer-a", relay);
    const other = createHeadPersistence("viewer-b", relay);
    const measure = async (save) => {
      const reads = [];
      const prototype = IDBObjectStore.prototype;
      const methods = ["get", "getAll", "openCursor"];
      const originals = methods.map((method) => prototype[method]);
      for (const [index, method] of methods.entries()) {
        prototype[method] = function (...args) {
          const request = originals[index].apply(this, args);
          if (this.name === "startup")
            request.addEventListener("success", () => {
              const value = request.result;
              const rows =
                method === "getAll" ? value : [value?.value ?? value];
              for (const row of rows)
                if (row?.data && Object.keys(row.data).length)
                  reads.push(row.key);
            });
          return request;
        };
      }
      try {
        await save();
        return reads.sort();
      } finally {
        for (const [index, method] of methods.entries())
          prototype[method] = originals[index];
      }
    };
    try {
      const startup = () =>
        persistence.writeStartup({ verifiedProfiles: null });
      const importReads = await measure(startup);
      const startupReads = await measure(startup);
      const mirrorReads = await measure(() =>
        persistence.writeProfiles(["required"]),
      );

      await v2((store) => {
        store.delete(otherScope);
        store.delete(otherMirror);
      });
      const clearedReads = await measure(() =>
        persistence.writeProfiles(["required"], [large(5)]),
      );
      const afterClear = (await persistence.readProfiles()).map(
        (value) => value.length,
      );

      await other.writeStartup(roster(2));
      await other.writeProfiles(["other"]);
      const scopedClearReads = await measure(() => other.clear());
      const clearedStartup = await other.readStartup();
      const clearedProfiles = await other.readProfiles();
      const afterScopedClearReads = await measure(() =>
        persistence.writeProfiles(["required"]),
      );

      await v2((store) => {
        // Version 2 writes the existing key and prunes from the full store.
        store.put(row(scope, roster(6)));
        const rows = store.getAll();
        rows.onsuccess = () => {
          let total = 0;
          const mirror = (row) => Number(row.key.endsWith(":profiles"));
          for (const row of rows.result.sort(
            (a, b) => mirror(a) - mirror(b) || b.savedAt - a.savedAt,
          )) {
            total += row.bytes;
            if (total > MAX_BYTES) store.delete(row.key);
          }
        };
      });
      const rebuildReads = await measure(() =>
        persistence.writeProfiles(["required"], [large(3)]),
      );
      return {
        importReads,
        startupReads,
        mirrorReads,
        clearedReads,
        afterClear,
        scopedClearReads,
        clearedStartup,
        clearedProfiles,
        afterScopedClearReads,
        rebuildReads,
        profiles: await persistence.readProfiles(),
        startupSize: (await persistence.readStartup()).discovery.events[0]
          .content.length,
      };
    } finally {
      persistence.close();
      other.close();
    }
  });
  const scope = "viewer-a:https://example.org";
  const otherScope = "viewer-b:https://example.org";
  expect(result.importReads).toEqual([
    scope,
    otherScope,
    `${otherScope}:profiles`,
  ]);
  expect(result.startupReads).toEqual([scope]);
  expect(result.mirrorReads).toEqual([]);
  expect(result.clearedReads).toEqual([]);
  expect(result.afterClear).toEqual([8, 5 * 1024 * 1024]);
  expect(result.scopedClearReads).toEqual([]);
  expect(result.clearedStartup).toBeUndefined();
  expect(result.clearedProfiles).toEqual([]);
  expect(result.afterScopedClearReads).toEqual([]);
  expect(result.rebuildReads).toEqual([scope]);
  expect(result.profiles).toEqual(["required"]);
  expect(result.startupSize).toBe(6 * 1024 * 1024);
});

test("an unchanged sidebar refresh recovers preferences cleared by another connection", async ({
  page,
  context,
  sourceOrigin,
}) => {
  const url = `${sourceOrigin}/sidebar-cache-test`;
  await context.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { createHeadPersistence } = await import(
      "/src/features/relay/persistence.ts"
    );
    const { createSidebarPreferencesStore } = await import(
      "/src/features/relay/sidebar-preferences-store.ts"
    );
    const relay = "https://example.org";
    const scope = `viewer:${relay}`;
    const persistence = createHeadPersistence("viewer", relay);
    const peer = createHeadPersistence("viewer", relay);
    const data = {
      sections: [{ id: "work", name: "Work", order: 0 }],
      assignments: { alpha: "work" },
      starred: [],
      muted: [],
    };
    const live = createSidebarPreferencesStore({
      available: true,
      read: async () => structuredClone(data),
      persistence,
    });
    let legacy;
    const startup = (mode, run) =>
      new Promise((resolve, reject) => {
        const tx = legacy.transaction("startup", mode);
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        run(tx.objectStore("startup"));
      });
    const measureRefresh = async () => {
      const prototype = IDBObjectStore.prototype;
      const readMethods = ["get", "getAll", "openCursor"];
      const writeMethods = ["put", "add", "delete", "clear"];
      const methods = [...readMethods, ...writeMethods];
      const originals = methods.map((method) => prototype[method]);
      let reads = 0;
      let writes = 0;
      for (const [index, method] of methods.entries()) {
        prototype[method] = function (...args) {
          if (this.name === "startup") {
            if (writeMethods.includes(method)) writes++;
            else if (method !== "get" || args[0] !== "!budget:profiles")
              reads++;
          }
          return originals[index].apply(this, args);
        };
      }
      try {
        await live.queries.refresh();
        await startup("readonly", (store) => store.getKey(scope));
        return { reads, writes };
      } finally {
        for (const [index, method] of methods.entries())
          prototype[method] = originals[index];
      }
    };
    try {
      await live.queries.refresh();
      const before = (await peer.readStartup())?.preferences;
      legacy = await new Promise((resolve, reject) => {
        const request = indexedDB.open("buzz-channel-heads-v1", 2);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const healthy = await measureRefresh();

      const newer = {
        preferences: {
          savedAt: before.savedAt + 1,
          data: { ...data, assignments: { beta: "work" } },
        },
      };
      await startup("readwrite", (store) => {
        store.put({
          key: scope,
          data: newer,
          bytes: JSON.stringify(newer).length,
          savedAt: newer.preferences.savedAt,
        });
        // Version 2 eviction drops the oversized budget row.
        store.delete("!budget:profiles");
      });
      const fallback = await measureRefresh();
      const afterLegacyWrite = (await peer.readStartup())?.preferences;

      await peer.clear();
      await live.queries.refresh();
      const afterClear = (await peer.readStartup())?.preferences?.data
        .assignments;

      await peer.clear();
      await peer.writeStartup({ verifiedProfiles: null });
      await live.queries.refresh();
      const afterRecreate = await peer.readStartup();
      return {
        before: before.data.assignments,
        healthy,
        fallback,
        afterLegacyWrite,
        newer: newer.preferences,
        afterClear,
        afterRecreate,
      };
    } finally {
      legacy?.close();
      live.dispose();
      persistence.close();
      peer.close();
    }
  });
  expect(result.before).toEqual({ alpha: "work" });
  expect(result.healthy).toEqual({ reads: 0, writes: 0 });
  expect(result.fallback).toEqual({ reads: 1, writes: 0 });
  expect(result.afterLegacyWrite).toEqual(result.newer);
  expect(result.afterClear).toEqual({ alpha: "work" });
  expect(result.afterRecreate).toMatchObject({
    verifiedProfiles: null,
    preferences: { data: { assignments: { alpha: "work" } } },
  });
});

test("cached heads preserve the budget through an aborted save and version 2 cleanup", async ({
  page,
  context,
  sourceOrigin,
}) => {
  const url = `${sourceOrigin}/relay-head-persistence-test`;
  await context.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { createHeadPersistence } = await import(
      "/src/features/relay/persistence.ts"
    );
    const relay = "https://example.org";
    const viewers = ["viewer-a", "viewer-b"];
    const now = Date.now();
    const head = (i) => ({
      channelId: `channel-${i}`,
      events: [{ content: `message-${i}` }],
      profiles: [],
      savedAt: now - 100 + i,
    });
    const scopes = viewers.map((viewer) => `${viewer}:${relay}`);
    const openV2 = () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("buzz-channel-heads-v1", 2);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("heads", { keyPath: "key" });
          request.result.createObjectStore("startup", { keyPath: "key" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const writeV2 = async (names, write) => {
      const db = await openV2();
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(names, "readwrite");
          write(tx);
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    };
    await writeV2("heads", (tx) => {
      for (let i = 0; i < 64; i++) {
        const row = head(i);
        const scope = scopes[i % 2];
        tx.objectStore("heads").put({
          ...row,
          scope,
          key: `${scope}:${row.channelId}`,
          bytes: JSON.stringify(row).length,
        });
      }
    });

    let stores = viewers.map((viewer) => createHeadPersistence(viewer, relay));
    const snapshot = () => Promise.all(stores.map((store) => store.read()));
    await stores[1].write(head(63));
    const initialized = await snapshot();
    const prototype = IDBObjectStore.prototype;
    const methods = ["get", "getAll", "openCursor"];
    const read = methods.map((method) => prototype[method]);
    const remove = prototype.delete;
    let saving = false;
    let fullHeadReads = 0;
    let abortSave = true;
    let overlappingRemove;
    for (const [i, method] of methods.entries()) {
      prototype[method] = function (...args) {
        const query = args[0];
        if (
          saving &&
          this.name === "heads" &&
          !Array.isArray(query) &&
          !Array.isArray(query?.lower)
        )
          fullHeadReads++;
        return read[i].apply(this, args);
      };
    }
    prototype.delete = function (key) {
      const request = remove.call(this, key);
      if (this.name === "heads" && key === `${scopes[0]}:channel-0`) {
        if (abortSave) queueMicrotask(() => this.transaction.abort());
        else overlappingRemove = stores[1].remove("channel-63");
      }
      return request;
    };
    try {
      const retry = head(64);
      const aborted = await stores[0].write(retry).then(
        () => false,
        () => true,
      );
      const rolledBack = await snapshot();
      abortSave = false;
      saving = true;
      await stores[0].write(retry);
      await overlappingRemove;
      // A removed head must free its slot in the shared budget.
      await stores[0].write(head(65));
      saving = false;
      for (const store of stores) store.close();
      stores = viewers.map((viewer) => createHeadPersistence(viewer, relay));
      const reopened = await snapshot();
      // A version 2 point delete removes the history but leaves its metadata.
      await writeV2("heads", (tx) => {
        tx.objectStore("heads").delete(`${scopes[1]}:channel-59`);
      });
      const replacement = head(66);
      await stores[1].write(replacement);
      saving = true;
      await stores[1].write(replacement);
      saving = false;
      const refilled = await snapshot();
      const legacyOverwrite = {
        ...head(65),
        events: [{ content: "saved by version 2" }],
      };
      let legacyVisible;
      await writeV2("heads", (tx) => {
        const heads = tx.objectStore("heads");
        const rows = heads.getAll();
        rows.onsuccess = () => {
          // A v2 reader restores recent rows. Its next write prunes expired
          // rows, including any metadata the current build added.
          const cutoff = Date.now() - 24 * 60 * 60 * 1000;
          legacyVisible = scopes.map((scope) =>
            rows.result
              .filter((row) => row.scope === scope && row.savedAt > cutoff)
              .sort((a, b) => b.savedAt - a.savedAt)
              .slice(0, 64),
          );
          heads.put({
            ...legacyOverwrite,
            key: `${scopes[0]}:channel-65`,
            scope: scopes[0],
            bytes: JSON.stringify(legacyOverwrite).length,
          });
          for (const row of rows.result)
            if (row.savedAt <= cutoff) heads.delete(row.key);
        };
      });
      const ordinaryReads = fullHeadReads;
      saving = true;
      await stores[1].write(replacement);
      const rebuildReads = fullHeadReads - ordinaryReads;
      fullHeadReads = ordinaryReads;
      await stores[1].write(replacement);
      saving = false;
      const rebuilt = await snapshot();
      await Promise.all(
        stores.map((store) => store.writeProfiles(["profile"])),
      );
      for (const store of stores) store.close();

      await writeV2(["heads", "startup"], (tx) => {
        // The shipped version 2 clear removes these startup keys and all
        // stored heads for the selected viewer and community.
        const startup = tx.objectStore("startup");
        startup.delete(scopes[0]);
        startup.delete(`${scopes[0]}:profiles`);
        const heads = tx.objectStore("heads");
        // Leave an orphan in the other scope for the current clear to remove.
        heads.delete(`${scopes[1]}:channel-61`);
        const rows = heads.getAll();
        rows.onsuccess = () => {
          for (const row of rows.result)
            if (row.scope === scopes[0]) heads.delete(row.key);
        };
      });
      stores = viewers.map((viewer) => createHeadPersistence(viewer, relay));
      const afterLegacyClear = await snapshot();
      const profiles = await Promise.all(
        stores.map((store) => store.readProfiles()),
      );
      await stores[1].clear();
      const inspection = await openV2();
      const remaining = await new Promise((resolve, reject) => {
        const tx = inspection.transaction("heads");
        const count = tx.objectStore("heads").count();
        tx.oncomplete = () => resolve(count.result);
        tx.onabort = () => reject(tx.error);
      });
      inspection.close();
      const content = "x".repeat(3 * 1024 * 1024);
      for (const i of [67, 68, 69])
        await stores[i % 2].write({ ...head(i), events: [{ content }] });
      const underByteLimit = (await snapshot()).map((rows) =>
        rows.map((row) => row.channelId),
      );
      return {
        initialized,
        rolledBack,
        aborted,
        fullHeadReads,
        reopened,
        refilled,
        legacyVisible,
        rebuilt,
        rebuildReads,
        afterLegacyClear,
        profiles,
        remaining,
        underByteLimit,
      };
    } finally {
      for (const [i, method] of methods.entries()) prototype[method] = read[i];
      prototype.delete = remove;
      for (const store of stores) store.close();
    }
  });
  expect(result.initialized.map((rows) => rows.length)).toEqual([32, 32]);
  expect(result.initialized[0][0].events).toEqual([{ content: "message-62" }]);
  expect(result.initialized[1][0].events).toEqual([{ content: "message-63" }]);
  expect(result.aborted).toBe(true);
  expect(result.rolledBack).toEqual(result.initialized);
  expect(result.reopened[0].slice(0, 2).map((row) => row.channelId)).toEqual([
    "channel-65",
    "channel-64",
  ]);
  expect(result.reopened[0].slice(2)).toEqual(
    result.initialized[0].slice(0, -1),
  );
  expect(result.reopened[1]).toEqual(result.initialized[1].slice(1));
  expect(result.refilled[0]).toEqual(result.reopened[0]);
  expect(result.refilled[1][0].channelId).toBe("channel-66");
  expect(result.refilled[1].slice(1)).toEqual(
    result.reopened[1].filter((row) => row.channelId !== "channel-59"),
  );
  expect(result.legacyVisible).toEqual(result.refilled);
  expect(result.rebuildReads).toBe(1);
  expect(result.rebuilt[0][0].events).toEqual([
    { content: "saved by version 2" },
  ]);
  expect(result.rebuilt[0].slice(1)).toEqual(result.refilled[0].slice(1));
  expect(result.rebuilt[1]).toEqual(result.refilled[1]);
  expect(result.fullHeadReads).toBe(0);
  expect(result.afterLegacyClear).toEqual([
    [],
    result.refilled[1].filter((row) => row.channelId !== "channel-61"),
  ]);
  expect(result.profiles).toEqual([[], ["profile"]]);
  expect(result.remaining).toBe(0);
  expect(result.underByteLimit).toEqual([["channel-68"], ["channel-69"]]);
});
