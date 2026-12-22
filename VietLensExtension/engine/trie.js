/* VietLens 3.2 — Compact CSR Trie & PrefixTrie (Maximal Matching / Longest Prefix Match)
 * Designed for 1.34M+ CJK dictionary entries inside a Chrome Extension MV3 Service Worker:
 *   - `CompactTrie`: flat TypedArray CSR storage (`nodeFirstEdge`, `edgeChar`, `edgeTarget`,
 *     `nodeValueId` + packed UTF-8 `valBytes` / `valOffsets`). Cuts structural RAM by ~8-10x vs
 *     nested `Object.create(null)` trees and eliminates GC pause pressure.
 *   - Zero-copy binary snapshot (`toBinary()` / `CompactTrie.fromBinary()`) enables sub-100ms
 *     Service Worker wake-up from IndexedDB without re-decompressing or rebuilding the Trie.
 *   - `PrefixTrie`: mutable builder/fallback with identical matching API + `.compact()`.
 *   - Works in Chrome Extension Service Worker (`globalThis.VietLensTrie`) and Node.js (`module.exports`).
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensTrie = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VALUE_KEY = "\u0000";
  const SNAPSHOT_MAGIC = 0x52544c56; // "VLTR" little-endian
  const SNAPSHOT_FORMAT_VERSION = 1;
  const HEADER_BYTES = 32;

  const textEncoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const textDecoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8") : null;

  function encodeUtf8(str) {
    if (textEncoder) return textEncoder.encode(str);
    // Fallback UTF-8 encoder for rare environments without TextEncoder
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        c = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
        bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }

  function decodeUtf8Slice(bytes, start, end) {
    if (end <= start) return "";
    if (textDecoder) {
      return textDecoder.decode(bytes.subarray(start, end));
    }
    let out = "";
    for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  /**
   * Align byte offset up to a multiple of `align` (power of 2).
   */
  function alignUp(offset, align) {
    return (offset + align - 1) & ~(align - 1);
  }

  /**
   * Immutable, flat TypedArray CSR Trie for massive CJK dictionaries.
   * Average memory for 1.1M entries (~2.5M nodes): ~35 MB flat TypedArrays + packed UTF-8 values,
   * vs ~300-400 MB for nested JS objects.
   */
  class CompactTrie {
    constructor(data) {
      this._nodeFirstEdge = data.nodeFirstEdge; // Int32Array(numNodes + 1)
      this._edgeChar = data.edgeChar;           // Uint16Array(numEdges)
      this._edgeTarget = data.edgeTarget;       // Int32Array(numEdges)
      this._nodeValueId = data.nodeValueId;     // Int32Array(numNodes)
      this._valOffsets = data.valOffsets;       // Uint32Array(numValues + 1)
      this._valBytes = data.valBytes;           // Uint8Array(valBytesLen)
      this._numNodes = data.numNodes;
      this._numEdges = data.numEdges;
      this._numValues = data.numValues;
      this._maxDepth = data.maxDepth || 0;
      this._size = data.size || 0;
      // Optional lazy string cache for hot values (bounded to avoid bloat)
      this._strCache = new Map();
    }

    get size() {
      return this._size;
    }

    get maxDepth() {
      return this._maxDepth;
    }

    get nodeCount() {
      return this._numNodes;
    }

    get edgeCount() {
      return this._numEdges;
    }

    get byteLength() {
      return (
        this._nodeFirstEdge.byteLength +
        this._edgeChar.byteLength +
        this._edgeTarget.byteLength +
        this._nodeValueId.byteLength +
        this._valOffsets.byteLength +
        this._valBytes.byteLength
      );
    }

    _decodeValue(valId) {
      const cached = this._strCache.get(valId);
      if (cached !== undefined) return cached;
      const start = this._valOffsets[valId];
      const end = this._valOffsets[valId + 1];
      const s = decodeUtf8Slice(this._valBytes, start, end);
      if (this._strCache.size < 32768) {
        this._strCache.set(valId, s);
      }
      return s;
    }

    /**
     * Find target node along `code` from `nodeIdx` via binary search over sorted CSR edges.
     * Linear scan for very small fan-out (<= 6) avoids branch misprediction overhead.
     */
    _step(nodeIdx, code) {
      const start = this._nodeFirstEdge[nodeIdx];
      const end = this._nodeFirstEdge[nodeIdx + 1];
      if (start >= end) return -1;
      const count = end - start;
      const edgeChar = this._edgeChar;
      if (count <= 8) {
        for (let i = start; i < end; i++) {
          const ec = edgeChar[i];
          if (ec === code) return this._edgeTarget[i];
          if (ec > code) return -1;
        }
        return -1;
      }
      let lo = start;
      let hi = end - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const ec = edgeChar[mid];
        if (ec === code) return this._edgeTarget[mid];
        if (ec < code) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    }

    clear() {
      this._nodeFirstEdge = new Int32Array(2);
      this._edgeChar = new Uint16Array(0);
      this._edgeTarget = new Int32Array(0);
      this._nodeValueId = new Int32Array([-1]);
      this._valOffsets = new Uint32Array(1);
      this._valBytes = new Uint8Array(0);
      this._numNodes = 1;
      this._numEdges = 0;
      this._numValues = 0;
      this._maxDepth = 0;
      this._size = 0;
      this._strCache.clear();
    }

    get(key) {
      if (!key || this._numNodes === 0) return undefined;
      let node = 0;
      for (let i = 0; i < key.length; i++) {
        node = this._step(node, key.charCodeAt(i));
        if (node < 0) return undefined;
      }
      const valId = this._nodeValueId[node];
      return valId >= 0 ? this._decodeValue(valId) : undefined;
    }

    has(key) {
      if (!key || this._numNodes === 0) return false;
      let node = 0;
      for (let i = 0; i < key.length; i++) {
        node = this._step(node, key.charCodeAt(i));
        if (node < 0) return false;
      }
      return this._nodeValueId[node] >= 0;
    }

    /**
     * Longest Prefix Match (Maximal Matching) starting at `startIndex`.
     * Immediately breaks on dead branch (`node < 0`) with zero substring slicing.
     */
    matchLongest(text, startIndex, minLen, stopCharCode) {
      if (this._numNodes === 0) return null;
      const min = minLen || 1;
      const stop = stopCharCode === undefined ? 1 : stopCharCode;
      const textLen = text.length;
      let node = 0;
      let bestValId = -1;
      let bestLen = 0;

      for (let i = startIndex; i < textLen; i++) {
        const code = text.charCodeAt(i);
        if (code === stop || code === 2) break;
        node = this._step(node, code);
        if (node < 0) break;
        const len = i - startIndex + 1;
        if (len >= min) {
          const valId = this._nodeValueId[node];
          if (valId >= 0) {
            bestValId = valId;
            bestLen = len;
          }
        }
      }

      return bestLen > 0 ? { val: this._decodeValue(bestValId), len: bestLen } : null;
    }

    /**
     * Match length only (zero string allocation) for ultra-fast lookahead guards.
     */
    maxMatchLength(text, startIndex, stopCharCode) {
      if (this._numNodes === 0) return 0;
      const stop = stopCharCode === undefined ? 1 : stopCharCode;
      const textLen = text.length;
      let node = 0;
      let bestLen = 0;

      for (let i = startIndex; i < textLen; i++) {
        const code = text.charCodeAt(i);
        if (code === stop || code === 2) break;
        node = this._step(node, code);
        if (node < 0) break;
        if (this._nodeValueId[node] >= 0) {
          bestLen = i - startIndex + 1;
        }
      }
      return bestLen;
    }

    *entries() {
      if (this._numNodes === 0 || this._size === 0) return;
      const stackNode = [0];
      const stackPrefix = [""];
      while (stackNode.length > 0) {
        const n = stackNode.pop();
        const prefix = stackPrefix.pop();
        const valId = this._nodeValueId[n];
        if (valId >= 0) {
          yield [prefix, this._decodeValue(valId)];
        }
        const start = this._nodeFirstEdge[n];
        const end = this._nodeFirstEdge[n + 1];
        for (let i = end - 1; i >= start; i--) {
          stackNode.push(this._edgeTarget[i]);
          stackPrefix.push(prefix + String.fromCharCode(this._edgeChar[i]));
        }
      }
    }

    exportPacked() {
      const lines = [];
      for (const [k, v] of this.entries()) {
        lines.push(k + "\t" + v);
      }
      return lines.join("\n");
    }

    /**
     * Serialize into a single self-contained aligned ArrayBuffer for zero-copy IndexedDB persistence.
     */
    toBinary() {
      const nfeBytes = this._nodeFirstEdge.byteLength;
      const ecBytes = this._edgeChar.byteLength;
      const etBytes = this._edgeTarget.byteLength;
      const nvidBytes = this._nodeValueId.byteLength;
      const voBytes = this._valOffsets.byteLength;
      const vbBytes = this._valBytes.byteLength;

      let off = HEADER_BYTES;
      const offNfe = off; off = alignUp(off + nfeBytes, 4);
      const offEt = off; off = alignUp(off + etBytes, 4);
      const offNvid = off; off = alignUp(off + nvidBytes, 4);
      const offVo = off; off = alignUp(off + voBytes, 4);
      const offEc = off; off = alignUp(off + ecBytes, 2);
      const offVb = off; off = off + vbBytes;

      const buf = new ArrayBuffer(off);
      const hdr = new Uint32Array(buf, 0, HEADER_BYTES / 4);
      hdr[0] = SNAPSHOT_MAGIC;
      hdr[1] = SNAPSHOT_FORMAT_VERSION;
      hdr[2] = this._numNodes;
      hdr[3] = this._numEdges;
      hdr[4] = this._numValues;
      hdr[5] = this._valBytes.byteLength;
      hdr[6] = this._maxDepth;
      hdr[7] = this._size;

      new Int32Array(buf, offNfe, this._numNodes + 1).set(this._nodeFirstEdge);
      new Int32Array(buf, offEt, this._numEdges).set(this._edgeTarget);
      new Int32Array(buf, offNvid, this._numNodes).set(this._nodeValueId);
      new Uint32Array(buf, offVo, this._numValues + 1).set(this._valOffsets);
      new Uint16Array(buf, offEc, this._numEdges).set(this._edgeChar);
      new Uint8Array(buf, offVb, this._valBytes.byteLength).set(this._valBytes);

      return buf;
    }

    /**
     * Zero-copy restore from an ArrayBuffer or Uint8Array slice produced by `.toBinary()`.
     * Runs in O(1) — ideal for Chrome MV3 Service Worker wake-up.
     */
    static fromBinary(input) {
      if (!input) return null;
      let buf;
      let baseOffset = 0;
      if (input instanceof ArrayBuffer) {
        buf = input;
      } else if (ArrayBuffer.isView(input)) {
        if ((input.byteOffset & 3) === 0) {
          buf = input.buffer;
          baseOffset = input.byteOffset;
        } else {
          // Ensure 4-byte alignment for Int32Array / Uint32Array views
          buf = input.slice().buffer;
          baseOffset = 0;
        }
      } else {
        return null;
      }

      if (buf.byteLength - baseOffset < HEADER_BYTES) return null;
      const hdr = new Uint32Array(buf, baseOffset, HEADER_BYTES / 4);
      if (hdr[0] !== SNAPSHOT_MAGIC || hdr[1] !== SNAPSHOT_FORMAT_VERSION) {
        return null;
      }
      const numNodes = hdr[2];
      const numEdges = hdr[3];
      const numValues = hdr[4];
      const valBytesLen = hdr[5];
      const maxDepth = hdr[6];
      const size = hdr[7];

      let off = baseOffset + HEADER_BYTES;
      const offNfe = off; off = alignUp(off + (numNodes + 1) * 4, 4);
      const offEt = off; off = alignUp(off + numEdges * 4, 4);
      const offNvid = off; off = alignUp(off + numNodes * 4, 4);
      const offVo = off; off = alignUp(off + (numValues + 1) * 4, 4);
      const offEc = off; off = alignUp(off + numEdges * 2, 2);
      const offVb = off; off = off + valBytesLen;

      if (off > buf.byteLength) return null;

      return new CompactTrie({
        nodeFirstEdge: new Int32Array(buf, offNfe, numNodes + 1),
        edgeTarget: new Int32Array(buf, offEt, numEdges),
        nodeValueId: new Int32Array(buf, offNvid, numNodes),
        valOffsets: new Uint32Array(buf, offVo, numValues + 1),
        edgeChar: new Uint16Array(buf, offEc, numEdges),
        valBytes: new Uint8Array(buf, offVb, valBytesLen),
        numNodes,
        numEdges,
        numValues,
        maxDepth,
        size
      });
    }

    /**
     * Build a CompactTrie directly from a Map<string, string> or PrefixTrie (BFS order for cache locality).
     * For 1.3M+ entries, prefer `CompactTrie.fromSortedEntries()` to avoid temporary object nodes entirely!
     */
    static fromPrefixTrie(prefixTrie) {
      if (!prefixTrie || prefixTrie.size === 0) {
        return CompactTrie.empty();
      }
      // BFS assigns contiguous node indices and keeps hot depth-1/depth-2 nodes in L1/L2 cache.
      const bfsNodes = [prefixTrie._root];
      const firstEdgeArr = [];
      const edgeCharArr = [];
      const edgeTargetArr = [];
      const nodeValIdArr = [];
      const valChunks = [];
      let valByteTotal = 0;
      let valCount = 0;

      let cursor = 0;
      while (cursor < bfsNodes.length) {
        const node = bfsNodes[cursor++];
        if (Object.prototype.hasOwnProperty.call(node, VALUE_KEY)) {
          nodeValIdArr.push(valCount++);
          const encoded = encodeUtf8(node[VALUE_KEY]);
          valChunks.push(encoded);
          valByteTotal += encoded.byteLength;
        } else {
          nodeValIdArr.push(-1);
        }

        firstEdgeArr.push(edgeCharArr.length);
        const childKeys = [];
        for (const k in node) {
          if (k !== VALUE_KEY) childKeys.push(k);
        }
        if (childKeys.length > 1) {
          childKeys.sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0));
        }
        for (let i = 0; i < childKeys.length; i++) {
          const ch = childKeys[i];
          edgeCharArr.push(ch.charCodeAt(0));
          edgeTargetArr.push(bfsNodes.length);
          bfsNodes.push(node[ch]);
        }
      }
      firstEdgeArr.push(edgeCharArr.length);

      const valOffsets = new Uint32Array(valCount + 1);
      const valBytes = new Uint8Array(valByteTotal);
      let vo = 0;
      for (let i = 0; i < valCount; i++) {
        valOffsets[i] = vo;
        const c = valChunks[i];
        valBytes.set(c, vo);
        vo += c.byteLength;
      }
      valOffsets[valCount] = vo;

      return new CompactTrie({
        nodeFirstEdge: Int32Array.from(firstEdgeArr),
        edgeChar: Uint16Array.from(edgeCharArr),
        edgeTarget: Int32Array.from(edgeTargetArr),
        nodeValueId: Int32Array.from(nodeValIdArr),
        valOffsets,
        valBytes,
        numNodes: bfsNodes.length,
        numEdges: edgeCharArr.length,
        numValues: valCount,
        maxDepth: prefixTrie.maxDepth,
        size: prefixTrie.size
      });
    }

    static empty() {
      return new CompactTrie({
        nodeFirstEdge: new Int32Array(2),
        edgeChar: new Uint16Array(0),
        edgeTarget: new Int32Array(0),
        nodeValueId: new Int32Array([-1]),
        valOffsets: new Uint32Array(1),
        valBytes: new Uint8Array(0),
        numNodes: 1,
        numEdges: 0,
        numValues: 0,
        maxDepth: 0,
        size: 0
      });
    }

    /**
     * Build a CompactTrie directly from a Map<string, string> WITHOUT intermediate PrefixTrie nodes
     * by sorting keys lexicographically in UTF-16 code-unit order and streaming CSR construction.
     * Peak RAM for 1.1M entries stays dramatically lower than nested `Object.create(null)` trees!
     */
    static fromMap(entryMap) {
      if (!entryMap || entryMap.size === 0) return CompactTrie.empty();
      const pairs = new Array(entryMap.size);
      let idx = 0;
      for (const kv of entryMap.entries()) {
        pairs[idx++] = kv;
      }
      return CompactTrie.fromPairs(pairs, true);
    }

    /**
     * Build a CompactTrie directly from an array of `[key, value]` pairs (already deduplicated if `isDeduped`).
     * Uses two-pass or stack-assisted sorted insertion directly into growable TypedArrays —
     * ZERO per-node JS objects allocated!
     */
    static fromPairs(pairs, isDeduped) {
      if (!pairs || pairs.length === 0) return CompactTrie.empty();

      // Sort lexicographically by UTF-16 code units (matches charCodeAt order)
      pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

      // Deduplicate keeping first occurrence if not already deduped
      let uniquePairs = pairs;
      if (!isDeduped) {
        uniquePairs = [];
        let prevKey = null;
        for (let i = 0; i < pairs.length; i++) {
          const p = pairs[i];
          if (!p || !p[0]) continue;
          if (p[0] !== prevKey) {
            uniquePairs.push(p);
            prevKey = p[0];
          }
        }
      }
      if (uniquePairs.length === 0) return CompactTrie.empty();

      // Pre-count exact number of nodes & edges in one linear pass over sorted keys!
      let numNodes = 1; // root = 0
      let maxDepth = 0;
      let prev = "";
      for (let i = 0; i < uniquePairs.length; i++) {
        const key = uniquePairs[i][0];
        const kLen = key.length;
        if (kLen > maxDepth) maxDepth = kLen;
        let lcp = 0;
        const limit = prev.length < kLen ? prev.length : kLen;
        while (lcp < limit && prev.charCodeAt(lcp) === key.charCodeAt(lcp)) {
          lcp++;
        }
        numNodes += kLen - lcp;
        prev = key;
      }
      const numEdges = numNodes - 1;
      const numValues = uniquePairs.length;

      // Encode all values directly into ONE growable Uint8Array using encodeInto (zero 650k+ tiny allocations!)
      const valOffsets = new Uint32Array(numValues + 1);
      let cap = Math.max(256, numValues * 16);
      let valBuf = new Uint8Array(cap);
      let bytePos = 0;

      if (textEncoder && typeof textEncoder.encodeInto === "function") {
        for (let i = 0; i < numValues; i++) {
          valOffsets[i] = bytePos;
          const val = uniquePairs[i][1];
          const maxNeed = val.length * 3 + 4;
          if (bytePos + maxNeed > cap) {
            while (bytePos + maxNeed > cap) cap = cap * 2;
            const next = new Uint8Array(cap);
            next.set(valBuf.subarray(0, bytePos));
            valBuf = next;
          }
          const res = textEncoder.encodeInto(val, valBuf.subarray(bytePos));
          bytePos += res.written || 0;
        }
      } else {
        for (let i = 0; i < numValues; i++) {
          valOffsets[i] = bytePos;
          const enc = encodeUtf8(uniquePairs[i][1]);
          if (bytePos + enc.byteLength > cap) {
            while (bytePos + enc.byteLength > cap) cap = cap * 2;
            const next = new Uint8Array(cap);
            next.set(valBuf.subarray(0, bytePos));
            valBuf = next;
          }
          valBuf.set(enc, bytePos);
          bytePos += enc.byteLength;
        }
      }
      valOffsets[numValues] = bytePos;
      const valBytes = valBuf.slice(0, bytePos);

      // Build exact-sized temporary edge adjacency in sorted order using flat Int32/Uint16 arrays
      // (Since keys are sorted, every node's outgoing edges arrive in strictly increasing charCode order!)
      const childHead = new Int32Array(numNodes).fill(-1);
      const childTail = new Int32Array(numNodes).fill(-1);
      const edgeNext = new Int32Array(numEdges).fill(-1);
      const edgeCharTmp = new Uint16Array(numEdges);
      const edgeTargetTmp = new Int32Array(numEdges);
      const nodeValTmp = new Int32Array(numNodes).fill(-1);

      const pathNodes = new Int32Array(maxDepth + 1);
      pathNodes[0] = 0;
      let nextNodeId = 1;
      let nextEdgeId = 0;
      prev = "";

      for (let i = 0; i < numValues; i++) {
        const key = uniquePairs[i][0];
        const kLen = key.length;
        let lcp = 0;
        const limit = prev.length < kLen ? prev.length : kLen;
        while (lcp < limit && prev.charCodeAt(lcp) === key.charCodeAt(lcp)) {
          lcp++;
        }
        let parent = pathNodes[lcp];
        for (let d = lcp; d < kLen; d++) {
          const nid = nextNodeId++;
          const eid = nextEdgeId++;
          edgeCharTmp[eid] = key.charCodeAt(d);
          edgeTargetTmp[eid] = nid;
          const tail = childTail[parent];
          if (tail < 0) {
            childHead[parent] = eid;
          } else {
            edgeNext[tail] = eid;
          }
          childTail[parent] = eid;
          pathNodes[d + 1] = nid;
          parent = nid;
        }
        nodeValTmp[parent] = i;
        prev = key;
      }

      // Pack into final cache-friendly CSR arrays (BFS ordering or DFS contiguous edge slices)
      const nodeFirstEdge = new Int32Array(numNodes + 1);
      const edgeChar = new Uint16Array(numEdges);
      const edgeTarget = new Int32Array(numEdges);
      let cursor = 0;
      for (let n = 0; n < numNodes; n++) {
        nodeFirstEdge[n] = cursor;
        let eid = childHead[n];
        while (eid >= 0) {
          edgeChar[cursor] = edgeCharTmp[eid];
          edgeTarget[cursor] = edgeTargetTmp[eid];
          cursor++;
          eid = edgeNext[eid];
        }
      }
      nodeFirstEdge[numNodes] = cursor;

      return new CompactTrie({
        nodeFirstEdge,
        edgeChar,
        edgeTarget,
        nodeValueId: nodeValTmp,
        valOffsets,
        valBytes,
        numNodes,
        numEdges,
        numValues,
        maxDepth,
        size: numValues
      });
    }
  }

  /**
   * Mutable Map-backed Prefix Trie for small/dynamic dictionaries (e.g. User Glossary).
   * Call `.compact()` to freeze into a memory-efficient CSR `CompactTrie`.
   */
  class PrefixTrie {
    constructor() {
      this._root = Object.create(null);
      this._size = 0;
      this._maxDepth = 0;
    }

    get size() {
      return this._size;
    }

    get maxDepth() {
      return this._maxDepth;
    }

    clear() {
      this._root = Object.create(null);
      this._size = 0;
      this._maxDepth = 0;
    }

    set(key, value, overwrite) {
      if (!key) return false;
      let node = this._root;
      const len = key.length;
      for (let i = 0; i < len; i++) {
        const ch = key[i];
        let next = node[ch];
        if (next === undefined) {
          next = Object.create(null);
          node[ch] = next;
        }
        node = next;
      }
      const hadValue = Object.prototype.hasOwnProperty.call(node, VALUE_KEY);
      if (hadValue && !overwrite) return false;
      node[VALUE_KEY] = value;
      if (!hadValue) {
        this._size++;
        if (len > this._maxDepth) this._maxDepth = len;
      }
      return true;
    }

    get(key) {
      if (!key) return undefined;
      let node = this._root;
      for (let i = 0; i < key.length; i++) {
        node = node[key[i]];
        if (node === undefined) return undefined;
      }
      return Object.prototype.hasOwnProperty.call(node, VALUE_KEY) ? node[VALUE_KEY] : undefined;
    }

    has(key) {
      return this.get(key) !== undefined;
    }

    matchLongest(text, startIndex, minLen, stopCharCode) {
      const min = minLen || 1;
      const stop = stopCharCode === undefined ? 1 : stopCharCode;
      let node = this._root;
      let bestVal = null;
      let bestLen = 0;
      const textLen = text.length;

      for (let i = startIndex; i < textLen; i++) {
        const code = text.charCodeAt(i);
        if (code === stop || code === 2) break;
        const next = node[text[i]];
        if (next === undefined) break;
        node = next;
        const len = i - startIndex + 1;
        if (len >= min && Object.prototype.hasOwnProperty.call(node, VALUE_KEY)) {
          bestVal = node[VALUE_KEY];
          bestLen = len;
        }
      }

      return bestLen > 0 ? { val: bestVal, len: bestLen } : null;
    }

    maxMatchLength(text, startIndex, stopCharCode) {
      const stop = stopCharCode === undefined ? 1 : stopCharCode;
      let node = this._root;
      let bestLen = 0;
      const textLen = text.length;

      for (let i = startIndex; i < textLen; i++) {
        const code = text.charCodeAt(i);
        if (code === stop || code === 2) break;
        const next = node[text[i]];
        if (next === undefined) break;
        node = next;
        if (Object.prototype.hasOwnProperty.call(node, VALUE_KEY)) {
          bestLen = i - startIndex + 1;
        }
      }
      return bestLen;
    }

    compact() {
      return CompactTrie.fromPrefixTrie(this);
    }

    exportPacked() {
      const lines = [];
      const stack = [{ node: this._root, prefix: "" }];
      while (stack.length > 0) {
        const cur = stack.pop();
        const node = cur.node;
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k === VALUE_KEY) {
            lines.push(cur.prefix + "\t" + node[VALUE_KEY]);
          } else {
            stack.push({ node: node[k], prefix: cur.prefix + k });
          }
        }
      }
      return lines.join("\n");
    }

    loadFromTsv(tsvText, options) {
      if (!tsvText) return 0;
      const overwrite = Boolean(options && options.overwrite);
      const allowEmpty = Boolean(options && options.allowEmpty);
      const minLen = (options && options.minKeyLen) || 1;
      const transformKey = options && typeof options.transformKey === "function" ? options.transformKey : null;
      const transformValue = options && typeof options.transformValue === "function" ? options.transformValue : null;
      const filter = options && typeof options.filter === "function" ? options.filter : null;

      let loaded = 0;
      let pos = 0;
      const total = tsvText.length;

      while (pos < total) {
        let nl = tsvText.indexOf("\n", pos);
        if (nl === -1) nl = total;
        const tab = tsvText.indexOf("\t", pos);
        if (tab > pos && tab < nl) {
          let k = tsvText.slice(pos, tab).trim();
          let v = tsvText.slice(tab + 1, nl);
          if (v.length > 0 && v.charCodeAt(v.length - 1) === 13) {
            v = v.slice(0, -1);
          }
          if (k && (allowEmpty || v)) {
            if (transformKey) k = transformKey(k);
            if (k && k.length >= minLen) {
              if (transformValue) v = transformValue(v, k);
              if (allowEmpty || v) {
                if (!filter || filter(k, v)) {
                  if (this.set(k, v, overwrite)) loaded++;
                }
              }
            }
          }
        }
        pos = nl + 1;
      }
      return loaded;
    }

    *entries() {
      const stack = [{ node: this._root, prefix: "" }];
      while (stack.length > 0) {
        const cur = stack.pop();
        const node = cur.node;
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k === VALUE_KEY) {
            yield [cur.prefix, node[VALUE_KEY]];
          } else {
            stack.push({ node: node[k], prefix: cur.prefix + k });
          }
        }
      }
    }
  }

  /**
   * Compare candidates across an ordered list of tier descriptors.
   * Each tier: `{ trie: PrefixTrie|CompactTrie, tier: string, minLen?: number, priority: number }`
   */
  function matchBestAcrossTiers(text, startIndex, tiers) {
    let best = null;
    for (let t = 0; t < tiers.length; t++) {
      const desc = tiers[t];
      if (!desc || !desc.trie || desc.trie.size === 0) continue;
      const hit = desc.trie.matchLongest(text, startIndex, desc.minLen || 1);
      if (!hit) continue;
      if (
        !best ||
        hit.len > best.len ||
        (hit.len === best.len && desc.priority < best.priority)
      ) {
        best = {
          val: hit.val,
          len: hit.len,
          tier: desc.tier,
          priority: desc.priority
        };
      }
    }
    return best;
  }

  return {
    CompactTrie,
    PrefixTrie,
    matchBestAcrossTiers,
    VALUE_KEY,
    SNAPSHOT_MAGIC,
    SNAPSHOT_FORMAT_VERSION
  };
});
