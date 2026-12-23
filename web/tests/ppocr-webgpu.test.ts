import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.resolve(import.meta.dirname, "../../VietLensExtension");
const PPOCR_DIR = path.join(EXT_DIR, "ocr/ppocr");

function loadPipelineInSandbox(opts: {
  hasGpu?: boolean;
  adapter?: any;
  createSession?: (bytes: Uint8Array, options: any) => Promise<any>;
  crossOriginIsolated?: boolean;
}) {
  const ctx: Record<string, any> = {
    console: { info() {}, warn() {}, error() {}, log() {} },
    Uint8Array,
    ArrayBuffer,
    TextDecoder,
    URL,
    crossOriginIsolated: Boolean(opts.crossOriginIsolated),
    navigator: opts.hasGpu
      ? { gpu: { requestAdapter: async () => opts.adapter ?? null } }
      : {},
    fetch: async (url: string) => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      text: async () => "a\nb\n"
    }),
    ort: {
      env: { versions: { web: "1.31.1" }, wasm: {} },
      InferenceSession: {
        create: async (bytes: Uint8Array, options: any) => {
          if (opts.createSession) return opts.createSession(bytes, options);
          return { inputNames: ["x"], outputNames: ["y"], run: async () => ({}) };
        }
      }
    }
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  const src = fs.readFileSync(path.join(EXT_DIR, "ocr/ppocrv5-pipeline.js"), "utf8");
  vm.runInNewContext(src, ctx);
  return { api: ctx.VietLensPpocrV5, ort: ctx.ort };
}

test("offscreen.html loads ort.webgpu.min.js 1.31.1 with matching asyncify mjs/wasm runtime files", () => {
  const html = fs.readFileSync(path.join(EXT_DIR, "offscreen.html"), "utf8");
  assert.match(html, /ocr\/ppocr\/ort\.webgpu\.min\.js/);
  assert.doesNotMatch(html, /ort\.wasm\.min\.js/);

  const bundlePath = path.join(PPOCR_DIR, "ort.webgpu.min.js");
  assert.ok(fs.existsSync(bundlePath), "ort.webgpu.min.js must exist");
  assert.ok(fs.existsSync(path.join(PPOCR_DIR, "ort-wasm-simd-threaded.asyncify.mjs")));
  assert.ok(fs.existsSync(path.join(PPOCR_DIR, "ort-wasm-simd-threaded.asyncify.wasm")));
  assert.equal(fs.existsSync(path.join(PPOCR_DIR, "ort.wasm.min.js")), false);
  assert.equal(fs.existsSync(path.join(PPOCR_DIR, "ort-wasm-simd-threaded.mjs")), false);

  const bundleSrc = fs.readFileSync(bundlePath, "utf8");
  assert.match(bundleSrc, /"1\.31\.1"/);
  assert.match(bundleSrc, /\("webgpu",/);
  assert.match(bundleSrc, /\("wasm",/);
  assert.match(bundleSrc, /ort-wasm-simd-threaded\.asyncify\.mjs/);

  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  assert.match(manifest.content_security_policy.extension_pages, /wasm-unsafe-eval/);
});

test("ppocrv5-pipeline sets explicit asyncify wasmPaths and skips webgpu when navigator.gpu is absent", async () => {
  const calls: any[] = [];
  const { api, ort } = loadPipelineInSandbox({
    hasGpu: false,
    crossOriginIsolated: false,
    createSession: async (_bytes, options) => {
      calls.push(options);
      return { inputNames: ["x"], outputNames: ["y"], run: async () => ({}) };
    }
  });

  await api.ensureCoreSessions({ baseUrl: "chrome-extension://test/ocr/ppocr/" });
  assert.deepEqual(JSON.parse(JSON.stringify(ort.env.wasm.wasmPaths)), {
    mjs: "chrome-extension://test/ocr/ppocr/ort-wasm-simd-threaded.asyncify.mjs",
    wasm: "chrome-extension://test/ocr/ppocr/ort-wasm-simd-threaded.asyncify.wasm"
  });
  assert.equal(ort.env.wasm.numThreads, 1);
  assert.equal(calls.length, 2);
  for (const opt of calls) {
    assert.deepEqual(JSON.parse(JSON.stringify(opt.executionProviders)), ["wasm"]);
  }
  const info = api.getBackendInfo();
  assert.equal(info.webgpuAvailable, false);
  assert.equal(info.crossOriginIsolated, false);
  assert.match(info.webgpuReason, /navigator\.gpu/);
});

test("ppocrv5-pipeline uses webgpu+wasm with enableMemPattern:false and falls back cleanly on session error", async () => {
  const calls: any[] = [];
  const { api } = loadPipelineInSandbox({
    hasGpu: true,
    adapter: { info: { vendor: "test-vendor", architecture: "test-arch" } },
    createSession: async (_bytes, options) => {
      calls.push(options);
      if (options.executionProviders[0] === "webgpu" && calls.length === 1) {
        throw new Error("enableMemPattern not supported on test adapter");
      }
      return { inputNames: ["x"], outputNames: ["y"], run: async () => ({}) };
    }
  });

  await api.ensureCoreSessions({ baseUrl: "chrome-extension://test/ocr/ppocr/" });
  assert.ok(calls.some((o) => o.executionProviders[0] === "webgpu" && o.enableMemPattern === false));
  assert.ok(calls.some((o) => o.executionProviders.length === 1 && o.executionProviders[0] === "wasm"));
  const info = api.getBackendInfo();
  assert.equal(info.webgpuAvailable, true);
  assert.match(info.sessions.det.fallbackReason, /enableMemPattern/);
  assert.deepEqual(JSON.parse(JSON.stringify(info.sessions.rec.requestedProviders)), ["webgpu", "wasm"]);
});

test("content.js batches IDB writes, defers narrow inline fixes, and adapts concurrency for offline text", () => {
  const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  assert.match(contentSrc, /flushIdbWriteQueue/);
  assert.match(contentSrc, /scheduleNarrowInlineFix/);
  assert.match(contentSrc, /var MAX_CONCURRENCY = 4;/);
  assert.match(contentSrc, /var maxItems = isOfflineOnly \? 48 : 22;/);
  assert.match(contentSrc, /rootMargin: "600px 0px 900px 0px"/);
});

test("globalThis.__vietlensOrtInitLock serializes concurrent det + rec + MT WebGPU session creation with zero overlap and preserves wasmPaths", async () => {
  const adapterCalls: any[] = [];
  const events: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const seenProviders: string[][] = [];
  const seenWasmMjs: string[] = [];

  const ctx: Record<string, any> = {
    console: { info() {}, warn() {}, error() {}, log() {} },
    Uint8Array,
    ArrayBuffer,
    TextDecoder,
    URL,
    setTimeout,
    crossOriginIsolated: false,
    navigator: {
      gpu: {
        requestAdapter: async (...args: any[]) => {
          adapterCalls.push(args);
          return { info: { vendor: "mock-gpu", architecture: "mock-arch" } };
        }
      }
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      text: async () => "a\nb\n"
    }),
    ort: {
      env: { versions: { web: "1.31.1" }, wasm: {} },
      InferenceSession: {
        create: async (bytes: Uint8Array, options: any) => {
          const tag = bytes[0] === 1 ? "det" : bytes[0] === 2 ? "rec" : "mt";
          inFlight++;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          if (inFlight > 1) {
            throw new Error("another WebGPU EP inference session is being created.");
          }
          events.push(`start:${tag}`);
          seenProviders.push(JSON.parse(JSON.stringify(options.executionProviders)));
          seenWasmMjs.push(ctx.ort.env.wasm.wasmPaths?.mjs || "");
          await new Promise((r) => setTimeout(r, tag === "det" ? 25 : 10));
          events.push(`end:${tag}`);
          inFlight--;
          return { inputNames: ["x"], outputNames: ["y"], run: async () => ({}) };
        }
      }
    }
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  const src = fs.readFileSync(path.join(EXT_DIR, "ocr/ppocrv5-pipeline.js"), "utf8");
  vm.runInNewContext(src, ctx);

  const api = ctx.VietLensPpocrV5;
  const baseUrl = "chrome-extension://test/ocr/ppocr/";
  const probe = await api.probeWebGpuCapability();
  await api.probeWebGpuCapability();

  // Cached & called without powerPreference option
  assert.equal(adapterCalls.length, 1);
  assert.equal(adapterCalls[0].length, 0);

  // Fire det, rec, and a competing MT-like task that modifies wasmPaths ALL at once via Promise.all
  const mtTask = api.runWithOrtInitLock(async () => {
    const prev = ctx.ort.env.wasm.wasmPaths;
    try {
      ctx.ort.env.wasm.wasmPaths = {
        mjs: "chrome-extension://test/mt/ort-wasm-simd-threaded.asyncify.mjs",
        wasm: "chrome-extension://test/mt/ort-wasm-simd-threaded.asyncify.wasm"
      };
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      events.push("start:mt");
      await new Promise((r) => setTimeout(r, 15));
      events.push("end:mt");
      inFlight--;
    } finally {
      ctx.ort.env.wasm.wasmPaths = prev;
    }
  });

  const [detSess, recSess] = await Promise.all([
    api.createOptimizedSession(ctx.ort, new Uint8Array([1]), probe, "det", baseUrl),
    api.createOptimizedSession(ctx.ort, new Uint8Array([2]), probe, "rec", baseUrl),
    mtTask
  ]);

  assert.ok(detSess && recSess);
  assert.equal(maxInFlight, 1, "mutex must strictly prevent overlapping WebGPU session creation");
  assert.deepEqual(events, ["start:mt", "end:mt", "start:det", "end:det", "start:rec", "end:rec"]);
  assert.deepEqual(seenProviders, [
    ["webgpu", "wasm"],
    ["webgpu", "wasm"]
  ]);
  assert.deepEqual(seenWasmMjs, [
    `${baseUrl}ort-wasm-simd-threaded.asyncify.mjs`,
    `${baseUrl}ort-wasm-simd-threaded.asyncify.mjs`
  ]);
  const info = api.getBackendInfo();
  assert.deepEqual(JSON.parse(JSON.stringify(info.sessions.det.requestedProviders)), ["webgpu", "wasm"]);
  assert.deepEqual(JSON.parse(JSON.stringify(info.sessions.rec.requestedProviders)), ["webgpu", "wasm"]);

  // Verify a failing session never deadlocks the mutex for subsequent sessions
  await assert.rejects(() =>
    api.runWithOrtInitLock(async () => {
      throw new Error("simulated init failure");
    })
  );
  const afterErr = await api.runWithOrtInitLock(async () => "recovered");
  assert.equal(afterErr, "recovered");

  // Source-level checks: sequential det/rec in ensureCoreSessions & shared lock in mt-runner.js
  assert.doesNotMatch(src, /const \[detSess, recSess\] = await Promise\.all/);
  assert.doesNotMatch(src, /powerPreference/);
  const mtSrc = fs.readFileSync(path.join(EXT_DIR, "mt/mt-runner.js"), "utf8");
  assert.match(mtSrc, /__vietlensOrtInitLock/);
  assert.doesNotMatch(mtSrc, /powerPreference/);
});

function createMockCanvas(width: number, height: number, hasContrast: boolean) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const isInk = hasContrast && x >= 8 && x <= 40 && y >= 10 && y <= 24;
      const v = isInk ? 10 : 255;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  const makeCtx = (buf: Uint8ClampedArray, cw: number, ch: number) => ({
    fillStyle: "#ffffff",
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    fillRect() {
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 255;
        buf[i + 1] = 255;
        buf[i + 2] = 255;
        buf[i + 3] = 255;
      }
    },
    translate() {},
    rotate() {},
    drawImage(src: any) {
      if (src && src.__rgba) {
        const len = Math.min(buf.length, src.__rgba.length);
        buf.set(src.__rgba.subarray(0, len));
      }
    },
    putImageData(imgData: any) {
      if (imgData && imgData.data) {
        const len = Math.min(buf.length, imgData.data.length);
        buf.set(imgData.data.subarray(0, len));
      }
    },
    getImageData() {
      return { data: buf, width: cw, height: ch };
    }
  });
  return {
    width,
    height,
    __rgba: rgba,
    getContext() {
      return makeCtx(rgba, width, height);
    }
  };
}

function loadFullPipelineSandbox(opts: {
  dict?: string;
  createSession: (bytes: Uint8Array, options: any) => Promise<any>;
}) {
  const logs: { info: any[][]; warn: any[][]; error: any[][] } = { info: [], warn: [], error: [] };
  const ctx: Record<string, any> = {
    console: {
      info: (...args: any[]) => logs.info.push(args),
      warn: (...args: any[]) => logs.warn.push(args),
      error: (...args: any[]) => logs.error.push(args),
      log: () => {}
    },
    Uint8Array,
    Uint8ClampedArray,
    Float32Array,
    Int32Array,
    ArrayBuffer,
    TextDecoder,
    URL,
    Date,
    Math,
    crossOriginIsolated: false,
    document: {
      createElement(tag: string) {
        assert.equal(tag, "canvas");
        let w = 64;
        let h = 64;
        let buf = new Uint8ClampedArray(w * h * 4);
        const ensureBuf = () => {
          const need = Math.max(1, w) * Math.max(1, h) * 4;
          if (buf.length !== need) buf = new Uint8ClampedArray(need);
        };
        return {
          get width() {
            return w;
          },
          set width(v: number) {
            w = v;
            ensureBuf();
          },
          get height() {
            return h;
          },
          set height(v: number) {
            h = v;
            ensureBuf();
          },
          get __rgba() {
            return buf;
          },
          getContext() {
            return {
              fillStyle: "#ffffff",
              imageSmoothingEnabled: true,
              imageSmoothingQuality: "high",
              fillRect() {
                for (let i = 0; i < buf.length; i += 4) {
                  buf[i] = 255;
                  buf[i + 1] = 255;
                  buf[i + 2] = 255;
                  buf[i + 3] = 255;
                }
              },
              translate() {},
              rotate() {},
              drawImage(src: any) {
                if (src && src.__rgba) {
                  const len = Math.min(buf.length, src.__rgba.length);
                  buf.set(src.__rgba.subarray(0, len));
                }
              },
              putImageData(imgData: any) {
                if (imgData && imgData.data) {
                  const len = Math.min(buf.length, imgData.data.length);
                  buf.set(imgData.data.subarray(0, len));
                }
              },
              getImageData() {
                return { data: buf, width: w, height: h };
              }
            };
          }
        };
      }
    },
    ImageData: class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    },
    navigator: {
      gpu: {
        requestAdapter: async () => ({ info: { vendor: "mock", architecture: "win-d3d12" } })
      }
    },
    fetch: async (url: string) => {
      const marker = url.includes("det") ? 1 : url.includes("rec") ? 2 : 3;
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array([marker, 2, 3, 4]).buffer,
        text: async () => opts.dict ?? "你\n好\n"
      };
    },
    ort: {
      env: { versions: { web: "1.31.1" }, wasm: {} },
      Tensor: class {
        type: string;
        data: any;
        dims: number[];
        constructor(type: string, data: any, dims: number[]) {
          this.type = type;
          this.data = data;
          this.dims = dims;
        }
        dispose() {}
      },
      InferenceSession: {
        create: (bytes: Uint8Array, options: any) => opts.createSession(bytes, options)
      }
    }
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  const src = fs.readFileSync(path.join(EXT_DIR, "ocr/ppocrv5-pipeline.js"), "utf8");
  vm.runInNewContext(src, ctx);
  return { api: ctx.VietLensPpocrV5, ort: ctx.ort, logs };
}

function makeDetProbMap(w: number, h: number, value: number | "rect"): Float32Array {
  const arr = new Float32Array(w * h);
  if (value === "rect") {
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x < 50; x++) {
        arr[y * w + x] = 0.9;
      }
    }
  } else {
    arr.fill(value);
  }
  return arr;
}

function makeRecLogits(seqLen: number, vocabSize: number, targetIdx: number): Float32Array {
  const arr = new Float32Array(seqLen * vocabSize);
  for (let t = 0; t < seqLen; t++) {
    arr[t * vocabSize + (t === 0 ? targetIdx : 0)] = 0.95;
    if (t !== 0) arr[t * vocabSize + targetIdx] = 0.01;
  }
  return arr;
}

test("readTensorData awaits GPU tensor getData() without touching throwing synchronous .data", async () => {
  const { api } = loadFullPipelineSandbox({
    createSession: async () => ({ inputNames: ["x"], outputNames: ["y"], run: async () => ({}) })
  });
  let syncGetterTouched = false;
  const gpuTensor = {
    location: "gpu-buffer",
    get data() {
      syncGetterTouched = true;
      throw new Error("Tensor data is on GPU");
    },
    async getData() {
      return new Float32Array([0.25, 0.75]);
    }
  };
  const out = await api.readTensorData(gpuTensor);
  assert.equal(syncGetterTouched, false);
  assert.deepEqual(Array.from(out), [0.25, 0.75]);
});

test("det.run() failure on WebGPU rebuilds det on WASM, retries once, and sets sticky forceWasmFallback", async () => {
  const createCalls: Array<{ model: string; providers: string[] }> = [];
  let detWebGpuRuns = 0;
  let detWasmRuns = 0;

  const { api, ort, logs } = loadFullPipelineSandbox({
    createSession: async (bytes, options) => {
      const model = bytes[0] === 1 ? "det" : "rec";
      const providers = Array.from(options.executionProviders) as string[];
      createCalls.push({ model, providers });
      const isWebGpu = providers[0] === "webgpu";
      return {
        inputNames: ["x"],
        outputNames: ["y"],
        release: async () => {},
        run: async (feeds: any) => {
          if (model === "det") {
            if (isWebGpu) {
              detWebGpuRuns++;
              throw new Error("WebGPU buffer read failed");
            }
            detWasmRuns++;
            const ph = feeds.x.dims[2];
            const pw = feeds.x.dims[3];
            return {
              y: {
                dims: [1, 1, ph, pw],
                location: "cpu",
                getData: async () => makeDetProbMap(pw, ph, "rect")
              }
            };
          }
          // rec
          return {
            y: {
              dims: [1, 2, 3],
              location: "cpu",
              getData: async () => makeRecLogits(2, 3, 1)
            }
          };
        }
      };
    }
  });

  const canvas = createMockCanvas(64, 64, true);
  const res = await api.runPpocrV5OnCanvas(canvas, { baseUrl: "chrome-extension://test/ocr/ppocr/" });
  assert.equal(detWebGpuRuns, 1);
  assert.equal(detWasmRuns, 1);
  assert.ok(res.src.length >= 1);
  assert.equal(res.src[0].text, "你");
  assert.equal(api.getBackendInfo().forceWasmFallback, true);
  assert.equal(api.getBackendInfo().sessions.det.activeProvider, "wasm");
  assert.ok(createCalls.some((c) => c.model === "det" && c.providers[0] === "wasm"));
  assert.ok(logs.error.length >= 1);

  // Subsequent session creations must skip WebGPU because sticky flag is set
  const probe = await api.probeWebGpuCapability();
  await api.createOptimizedSession(ort, new Uint8Array([3]), probe, "yolo", "chrome-extension://test/ocr/ppocr/");
  const lastCall = createCalls[createCalls.length - 1];
  assert.deepEqual(lastCall.providers, ["wasm"]);
});

test("det NaN and all-zero-on-contrast trigger single WASM fallback, while blank white page does not", async () => {
  // Case A: NaN output on WebGPU
  {
    let detWasmRuns = 0;
    const { api } = loadFullPipelineSandbox({
      createSession: async (bytes, options) => {
        const model = bytes[0] === 1 ? "det" : "rec";
        const isWebGpu = options.executionProviders[0] === "webgpu";
        return {
          inputNames: ["x"],
          outputNames: ["y"],
          run: async (feeds: any) => {
            if (model === "det") {
              const ph = feeds.x.dims[2];
              const pw = feeds.x.dims[3];
              if (isWebGpu) {
                return { y: { dims: [1, 1, ph, pw], getData: async () => makeDetProbMap(pw, ph, Number.NaN) } };
              }
              detWasmRuns++;
              return { y: { dims: [1, 1, ph, pw], getData: async () => makeDetProbMap(pw, ph, "rect") } };
            }
            return { y: { dims: [1, 2, 3], getData: async () => makeRecLogits(2, 3, 1) } };
          }
        };
      }
    });
    const res = await api.runPpocrV5DetOnly(createMockCanvas(64, 64, true), {
      baseUrl: "chrome-extension://test/ocr/ppocr/"
    });
    assert.equal(detWasmRuns, 1);
    assert.ok(res.length >= 1);
    assert.equal(api.getBackendInfo().forceWasmFallback, true);
  }

  // Case B: all-zero probMap on contrasting page triggers WASM fallback
  {
    let detWasmRuns = 0;
    const { api } = loadFullPipelineSandbox({
      createSession: async (bytes, options) => {
        const model = bytes[0] === 1 ? "det" : "rec";
        const isWebGpu = options.executionProviders[0] === "webgpu";
        return {
          inputNames: ["x"],
          outputNames: ["y"],
          run: async (feeds: any) => {
            if (model === "det") {
              const ph = feeds.x.dims[2];
              const pw = feeds.x.dims[3];
              if (isWebGpu) {
                return { y: { dims: [1, 1, ph, pw], getData: async () => makeDetProbMap(pw, ph, 0) } };
              }
              detWasmRuns++;
              return { y: { dims: [1, 1, ph, pw], getData: async () => makeDetProbMap(pw, ph, "rect") } };
            }
            return { y: { dims: [1, 2, 3], getData: async () => makeRecLogits(2, 3, 1) } };
          }
        };
      }
    });
    const res = await api.runPpocrV5DetOnly(createMockCanvas(64, 64, true), {
      baseUrl: "chrome-extension://test/ocr/ppocr/"
    });
    assert.equal(detWasmRuns, 1);
    assert.ok(res.length >= 1);
    assert.equal(api.getBackendInfo().forceWasmFallback, true);
  }

  // Case C: all-zero probMap on solid blank white page MUST NOT trigger false WASM fallback
  {
    let detWasmRuns = 0;
    const { api } = loadFullPipelineSandbox({
      createSession: async (bytes, options) => {
        const model = bytes[0] === 1 ? "det" : "rec";
        const isWebGpu = options.executionProviders[0] === "webgpu";
        return {
          inputNames: ["x"],
          outputNames: ["y"],
          run: async (feeds: any) => {
            const ph = feeds.x.dims[2];
            const pw = feeds.x.dims[3];
            if (model === "det" && !isWebGpu) detWasmRuns++;
            return { y: { dims: [1, 1, ph, pw], getData: async () => makeDetProbMap(pw, ph, 0) } };
          }
        };
      }
    });
    const res = await api.runPpocrV5DetOnly(createMockCanvas(64, 64, false), {
      baseUrl: "chrome-extension://test/ocr/ppocr/"
    });
    assert.equal(detWasmRuns, 0);
    assert.equal(res.length, 0);
    assert.equal(api.getBackendInfo().forceWasmFallback, false);
  }
});

test("rec.run() failure on WebGPU rebuilds rec on WASM, retries once, and propagates diagnostics", async () => {
  let recWebGpuRuns = 0;
  let recWasmRuns = 0;
  const { api } = loadFullPipelineSandbox({
    createSession: async (bytes, options) => {
      const model = bytes[0] === 1 ? "det" : "rec";
      const isWebGpu = options.executionProviders[0] === "webgpu";
      return {
        inputNames: ["x"],
        outputNames: ["y"],
        run: async (feeds: any) => {
          if (model === "det") {
            const ph = feeds.x.dims[2];
            const pw = feeds.x.dims[3];
            return { y: { dims: [1, 1, ph, pw], getData: async () => makeDetProbMap(pw, ph, "rect") } };
          }
          if (isWebGpu) {
            recWebGpuRuns++;
            throw new Error("rec WebGPU shader crash");
          }
          recWasmRuns++;
          return { y: { dims: [1, 2, 3], getData: async () => makeRecLogits(2, 3, 2) } };
        }
      };
    }
  });

  const res = await api.runPpocrV5OnCanvas(createMockCanvas(64, 64, true), {
    baseUrl: "chrome-extension://test/ocr/ppocr/"
  });
  assert.equal(recWebGpuRuns, 1);
  assert.equal(recWasmRuns, 1);
  assert.ok(res.src.length >= 1);
  assert.equal(res.src[0].text, "好");
  assert.equal(api.getBackendInfo().forceWasmFallback, true);
  assert.equal(api.getBackendInfo().sessions.rec.activeProvider, "wasm");

  const offscreenSrc = fs.readFileSync(path.join(EXT_DIR, "offscreen.js"), "utf8");
  assert.match(offscreenSrc, /withTimeout\(v5\.ensureCoreSessions\(\{\}\), 30000, "PP-OCRv5 load"\)/);
  assert.match(offscreenSrc, /\[VietLens\]\[OCR\] PP-OCRv5 failed, falling back to Tesseract:/);
  assert.match(offscreenSrc, /ppocrError: ppocrError \|\| undefined/);

  const bgSrc = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
  assert.match(bgSrc, /ocrWarning/);
  assert.match(bgSrc, /\[VietLens\]\[OCR\] vl:translate-image failed:/);

  const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  assert.match(contentSrc, /\[VietLens\]\[OCR\]\[ResponseError\]/);
  assert.match(contentSrc, /\[VietLens\]\[OCR\]\[RenderImageError\]/);
  assert.match(contentSrc, /OCR gặp lỗi: /);
});

test("YOLO run() failure on WebGPU falls back once to WASM even under concurrent calls, and dumpDebugState/setForceWasm work", async () => {
  let yoloWasmCreates = 0;
  let yoloReleases = 0;
  const { api } = loadFullPipelineSandbox({
    createSession: async (bytes, options) => {
      const marker = bytes[0];
      const model = marker === 1 ? "det" : marker === 2 ? "rec" : "yolo";
      const isWebGpu = options.executionProviders[0] === "webgpu";
      if (model === "yolo" && !isWebGpu) yoloWasmCreates++;
      return {
        inputNames: ["x"],
        outputNames: ["y"],
        release: async () => {
          if (model === "yolo") yoloReleases++;
        },
        run: async () => {
          if (model === "yolo") {
            if (isWebGpu) {
              throw new Error("YOLO WebGPU dispatch error");
            }
            const numAnchors = 1;
            const out0 = new Float32Array(37 * numAnchors);
            out0[0] = 512; // cx
            out0[1] = 512; // cy
            out0[2] = 512; // bw (50% width -> 32px on 64px canvas)
            out0[3] = 400; // bh (39% height -> 25px on 64px canvas)
            out0[4] = 0.92; // score
            return {
              output0: { dims: [1, 37, numAnchors], location: "cpu", getData: async () => out0 }
            };
          }
          return {
            y: { dims: [1, 1, 128, 128], location: "cpu", getData: async () => makeDetProbMap(128, 128, "rect") }
          };
        }
      };
    }
  });

  const canvas = createMockCanvas(64, 64, true);
  // Preload YOLO session on WebGPU first, then trigger two concurrent detectYoloBubbles() calls
  await api.ensureYoloSession({ baseUrl: "chrome-extension://test/ocr/ppocr/" });
  const [resA, resB] = await Promise.all([
    api.detectYoloBubbles(canvas, 64, 64, { baseUrl: "chrome-extension://test/ocr/ppocr/" }),
    api.detectYoloBubbles(canvas, 64, 64, { baseUrl: "chrome-extension://test/ocr/ppocr/" })
  ]);

  assert.equal(yoloWasmCreates, 1, "concurrent YOLO run() failures must deduplicate into a single WASM rebuild");
  assert.equal(yoloReleases, 1, "old WebGPU YOLO session should be released exactly once");
  assert.ok(resA.length >= 1 && resB.length >= 1);

  const dbg = api.dumpDebugState();
  const roundTripped = JSON.parse(JSON.stringify(dbg));
  assert.equal(roundTripped.ortVersion, "1.31.1");
  assert.equal(roundTripped.forceWasmFallback, true);
  assert.equal(roundTripped.sessions.yolo.provider, "wasm");
  assert.match(roundTripped.lastError.message, /YOLO WebGPU dispatch error/);
  assert.equal(roundTripped.lastRunStats.yoloProvider, "wasm");
  assert.ok(roundTripped.lastRunStats.yoloBubbles >= 1);

  // Manual toggle via Console helper
  const offState = api.setForceWasm(false);
  assert.equal(offState.forceWasmFallback, false);
  const onState = api.setForceWasm(true, "manual test");
  assert.equal(onState.forceWasmFallback, true);
  assert.equal(onState.fallbackReason, "manual test");

  // Verify mt-runner and timeout alignment hardening
  const mtSrc = fs.readFileSync(path.join(EXT_DIR, "mt/mt-runner.js"), "utf8");
  assert.match(mtSrc, /ucb\.location !== "gpu-buffer"/);
  assert.match(mtSrc, /forceWasmFromOcr/);
  assert.match(mtSrc, /delete wasmCfg\.wasmPaths/);

  const offscreenSrc = fs.readFileSync(path.join(EXT_DIR, "offscreen.js"), "utf8");
  assert.match(offscreenSrc, /15000,\s*"YOLO bubble detect"/);
  assert.match(offscreenSrc, /dark-card crop OCR failed/);
  assert.match(offscreenSrc, /missed-bubble crop OCR failed/);
  assert.match(offscreenSrc, /direct-crop rec failed/);

  const bgSrc = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
  assert.match(bgSrc, /imageSceneMode\s*\},\s*60000\s*\)/);
  assert.match(bgSrc, /vl:offscreen-yolo-bubbles.*?\},\s*16000\s*\)/);
});

test("background opts ReferenceError is fixed, det/rec shapes are bucketed, PERF logs emit, and listeners catch sync errors", async () => {
  const bgSrc = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
  assert.doesNotMatch(bgSrc, /!\(opts\s*&&\s*opts\.preferLayer1Polish\)/);
  assert.match(bgSrc, /!\(options\s*&&\s*options\.preferLayer1Polish\)/);
  // Confirm the extracted expression executes cleanly with only `options` in scope (no `opts`)
  const exprMatch = bgSrc.match(/const isComicVisionFirst =\s*([\s\S]*?);/);
  assert.ok(exprMatch, "expected isComicVisionFirst declaration in background.js");
  const evalVisionFirst = new Function(
    "imageSceneMode",
    "useLayer2AI",
    "sourceLang",
    "options",
    `return (${exprMatch[1]});`
  );
  assert.equal(evalVisionFirst("comic", true, "zh", { preferLayer1Polish: false }), true);
  assert.equal(evalVisionFirst("comic", true, "zh", { preferLayer1Polish: true }), false);
  assert.equal(evalVisionFirst("comic", true, "zh", undefined), true);

  // Confirm PERF logs and listener outer try/catch hardening
  assert.match(bgSrc, /\[VietLens\]\[PERF\] inpaint\/mask:/);
  assert.match(bgSrc, /getOrCreateDeviceId\(\)[\s\S]{0,120}\.catch\(/);
  assert.match(bgSrc, /background onMessage sync error:/);

  const offscreenSrc = fs.readFileSync(path.join(EXT_DIR, "offscreen.js"), "utf8");
  assert.match(offscreenSrc, /offscreen onMessage sync error:/);

  const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  assert.match(contentSrc, /"\[VietLens\]\[OCR\]\[ResponseError\]",\s*JSON\.stringify\(/);

  const mtSrc = fs.readFileSync(path.join(EXT_DIR, "mt/mt-runner.js"), "utf8");
  assert.match(mtSrc, /\[VietLens\]\[PERF\] mt_total:/);

  // Test runtime det 128px padding + rec width bucketing + white right-side padding + PERF logs
  const seenDetShapes: number[][] = [];
  const seenRecShapes: number[][] = [];
  const seenRecRightPixel: number[] = [];
  const { api, logs } = loadFullPipelineSandbox({
    createSession: async (bytes) => {
      const model = bytes[0] === 1 ? "det" : "rec";
      return {
        inputNames: ["x"],
        outputNames: ["y"],
        run: async (feeds: any) => {
          if (model === "det") {
            const dims = feeds.x.dims;
            seenDetShapes.push([...dims]);
            return {
              y: { dims: [1, 1, dims[2], dims[3]], getData: async () => makeDetProbMap(dims[3], dims[2], "rect") }
            };
          }
          const dims = feeds.x.dims;
          seenRecShapes.push([...dims]);
          const data: Float32Array = feeds.x.data;
          // Right-most pixel of channel 0 should be white normalized: (255/255 - 0.5)/0.5 = +1.0
          seenRecRightPixel.push(data[dims[3] - 1]);
          return { y: { dims: [1, 2, 3], getData: async () => makeRecLogits(2, 3, 1) } };
        }
      };
    }
  });

  await api.runPpocrV5OnCanvas(createMockCanvas(200, 150, true), { baseUrl: "chrome-extension://test/ocr/ppocr/" });
  assert.deepEqual(seenDetShapes[0], [1, 3, 256, 256], "200x150 must pad to 256x256 (multiple of 128)");
  assert.ok(seenRecShapes.length >= 1);
  const allowedBuckets = new Set([160, 320, 480, 640, 960, 1280, 1920, 2048]);
  for (const s of seenRecShapes) {
    assert.ok(allowedBuckets.has(s[3]), `unexpected unbucketed rec width: ${s[3]}`);
  }
  assert.ok(Math.abs(seenRecRightPixel[0] - 1.0) < 1e-4, "right-side padding must be white (+1.0 normalized)");

  const infoLines = logs.info.map((args) => args.join(" "));
  assert.ok(infoLines.some((l) => l.includes("[VietLens][PERF] load_det:")));
  assert.ok(infoLines.some((l) => l.includes("[VietLens][PERF] load_rec:")));
  assert.ok(infoLines.some((l) => l.includes("[VietLens][PERF] det_run:")));
  assert.ok(infoLines.some((l) => l.includes("[VietLens][PERF] rec_total:") && l.includes("rec_count=")));
  assert.ok((api.dumpDebugState().lastRunStats.recCount ?? 0) >= 1);
});
