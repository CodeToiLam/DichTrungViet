/* VietLens 3.2 — IndexedDB Persistent Binary Dictionary Snapshot Cache
 * Stores pre-filtered, pre-normalized CompactTrie binary ArrayBuffers (`VLTR` CSR format)
 * directly in IndexedDB so Chrome Extension MV3 Service Workers wake up in ~50-150ms
 * without re-decompressing `.tsv.gz` files or rebuilding millions of Trie nodes.
 *
 * Gracefully degrades to no-op in Node.js tests or restricted/incognito contexts.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensDictCache = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DB_NAME = "VietLensDictCacheDB";
  const DB_VERSION = 2;
  const STORE_NAME = "dictSnapshots";
  const DEFAULT_SCHEMA_VERSION = "vl-dict-v3.3";

  let cachedDbPromise = null;

  function isIndexedDbAvailable() {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  }

  function openDb(dbName) {
    if (!isIndexedDbAvailable()) return Promise.resolve(null);
    if (cachedDbPromise) return cachedDbPromise;

    cachedDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName || DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "key" });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            try {
              db.close();
            } catch (_e) {}
            cachedDbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          cachedDbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          resolve(null);
        };
      } catch (_e) {
        cachedDbPromise = null;
        resolve(null);
      }
    });
    return cachedDbPromise;
  }

  function encodeBinary(str) {
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(String(str || ""));
    }
    return String(str || "");
  }

  function decodeBinary(val) {
    if (typeof val === "string") return val;
    if (val instanceof ArrayBuffer) {
      if (typeof TextDecoder === "function") {
        return new TextDecoder("utf-8").decode(val);
      }
      return "";
    }
    if (ArrayBuffer.isView(val)) {
      if (typeof TextDecoder === "function") {
        return new TextDecoder("utf-8").decode(val);
      }
      return "";
    }
    return "";
  }

  /**
   * Read a compiled binary dictionary snapshot (zero-copy `CompactTrie` ArrayBuffers + UTF-8 HV/LN)
   * OR legacy TSV binary buffers from IndexedDB.
   */
  async function loadSnapshot(schemaVersion) {
    const version = schemaVersion || DEFAULT_SCHEMA_VERSION;
    const db = await openDb(DB_NAME);
    if (!db) return null;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(version);
        req.onsuccess = () => {
          const rec = req.result;
          if (!rec || rec.key !== version || !rec.payload) {
            resolve(null);
            return;
          }
          const p = rec.payload;
          if (p.format === "csr-v1") {
            resolve({
              version: rec.key,
              savedAt: rec.savedAt || 0,
              format: "csr-v1",
              namesOverrideBin: p.namesOverrideBin || null,
              thuanVietBin: p.thuanVietBin || null,
              namesBin: p.namesBin || null,
              vpSmoothBin: p.vpSmoothBin || null,
              vietPhraseBin: p.vietPhraseBin || null,
              hvTsv: decodeBinary(p.hv),
              lnRaw: decodeBinary(p.ln)
            });
            return;
          }
          resolve({
            version: rec.key,
            savedAt: rec.savedAt || 0,
            format: "tsv-v1",
            vpTsv: decodeBinary(p.vp),
            lnRaw: decodeBinary(p.ln),
            hvTsv: decodeBinary(p.hv),
            namesTsv: decodeBinary(p.names),
            namesOverrideTsv: decodeBinary(p.namesOverride),
            vpSmoothTsv: decodeBinary(p.vpSmooth),
            thuanVietTsv: decodeBinary(p.thuanViet)
          });
        };
        req.onerror = () => resolve(null);
      } catch (_e) {
        resolve(null);
      }
    });
  }

  /**
   * Persist either compiled CSR `CompactTrie` binary buffers (`format: "csr-v1"`)
   * or pre-filtered UTF-8 TSV binary buffers into IndexedDB.
   */
  async function saveSnapshot(pack, schemaVersion) {
    const version = schemaVersion || DEFAULT_SCHEMA_VERSION;
    const db = await openDb(DB_NAME);
    if (!db || !pack) return false;

    const payload =
      pack.format === "csr-v1"
        ? {
            format: "csr-v1",
            namesOverrideBin: pack.namesOverrideBin || null,
            thuanVietBin: pack.thuanVietBin || null,
            namesBin: pack.namesBin || null,
            vpSmoothBin: pack.vpSmoothBin || null,
            vietPhraseBin: pack.vietPhraseBin || null,
            hv: encodeBinary(pack.hvTsv),
            ln: encodeBinary(pack.lnRaw)
          }
        : {
            format: "tsv-v1",
            vp: encodeBinary(pack.vpTsv),
            ln: encodeBinary(pack.lnRaw),
            hv: encodeBinary(pack.hvTsv),
            names: encodeBinary(pack.namesTsv),
            namesOverride: encodeBinary(pack.namesOverrideTsv),
            vpSmooth: encodeBinary(pack.vpSmoothTsv),
            thuanViet: encodeBinary(pack.thuanVietTsv)
          };

    const record = {
      key: version,
      savedAt: Date.now(),
      payload
    };

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_e) {
        resolve(false);
      }
    });
  }

  async function clearSnapshots() {
    const db = await openDb(DB_NAME);
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_e) {
        resolve(false);
      }
    });
  }

  return {
    DB_NAME,
    STORE_NAME,
    DEFAULT_SCHEMA_VERSION,
    isIndexedDbAvailable,
    loadSnapshot,
    saveSnapshot,
    clearSnapshots,
    encodeBinary,
    decodeBinary
  };
});
