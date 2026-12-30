/* Persistent Browser WebAssembly Clang 22.1.8 C++17 Compiler Worker (CacheStorage + bits/stdc++.h PCH) */

const CLANG_PKG_BASE = "https://cdn.jsdelivr.net/npm/@live-codes/clang-wasm@0.3.0/";
const CLANG_IIFE_URL = CLANG_PKG_BASE + "dist/clang-wasm-toolchain.global.js";
const CLANG_ASSETS_URL = CLANG_PKG_BASE + "assets/";
const CPP_CACHE_NAME = "liteoj-clang-wasm-v1";

const origFetch = self.fetch.bind(self);
self.fetch = async function cachedFetch(input, init) {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  if (
    typeof self.caches !== "undefined" &&
    url.startsWith("https://cdn.jsdelivr.net/npm/@live-codes/clang-wasm@") &&
    (!init || !init.method || init.method === "GET")
  ) {
    try {
      const cache = await self.caches.open(CPP_CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) return hit.clone();
      const resp = await origFetch(input, init);
      if (resp && resp.ok && resp.status === 200) {
        cache.put(url, resp.clone()).catch(() => {});
      }
      return resp;
    } catch (_) {
      return origFetch(input, init);
    }
  }
  return origFetch(input, init);
};

const OI_BITS_STDCPP_H = `#ifndef _LITEOJ_BITS_STDCPP_H
#define _LITEOJ_BITS_STDCPP_H
#include <algorithm>
#include <array>
#include <bitset>
#include <cassert>
#include <cctype>
#include <cerrno>
#include <cfloat>
#include <chrono>
#include <climits>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <functional>
#include <iomanip>
#include <iostream>
#include <iterator>
#include <limits>
#include <list>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <queue>
#include <random>
#include <set>
#include <sstream>
#include <stack>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
#endif
`;

const CC1_BASE_FLAGS = [
  "-cc1",
  "-triple",
  "wasm32-wasi",
  "-disable-free",
  "-isysroot",
  "/",
  "-resource-dir",
  "/lib/clang/22",
  "-internal-isystem",
  "/include/c++/v1",
  "-internal-isystem",
  "/lib/clang/22/include",
  "-internal-isystem",
  "/include/wasm32-wasi",
  "-internal-isystem",
  "/include",
  "-O2",
  "-std=gnu++17",
  "-DONLINE_JUDGE",
  "-fgnuc-version=4.2.1",
  "-ferror-limit",
  "12",
];

let initPromise = null;
let tcInstance = null;
let clangMod = null;
let lldMod = null;
let pchReady = false;

function cleanCompilerLog(raw) {
  const noAnsi = String(raw || "").replace(/\x1b\[[0-9;]*m/g, "");
  const lines = noAnsi
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => {
      const t = l.trim();
      if (!t) return false;
      if (t.startsWith("> clang ") || t.startsWith("> wasm-ld ")) return false;
      if (t === "Error: process exited with code 1.") return false;
      return true;
    });
  return lines.join("\n").trim();
}

async function ensureCppToolchain() {
  if (tcInstance && clangMod && lldMod) return tcInstance;
  if (!initPromise) {
    initPromise = (async () => {
      self.postMessage({
        type: "status",
        lang: "cpp17",
        phase: "loading",
        text: "正在加载本地 C++17 Wasm 编译器...",
      });
      importScripts(CLANG_IIFE_URL);
      const tc = await self.clangWasmToolchain.createToolchain({
        baseUrl: CLANG_ASSETS_URL,
        onProgress(v) {
          const pct = Math.min(99, Math.max(1, Math.round((Number(v) || 0) * 100)));
          self.postMessage({
            type: "status",
            lang: "cpp17",
            phase: "loading",
            text: `正在缓存 C++17 Wasm 引擎 (${pct}%)...`,
          });
        },
      });
      tc.addFile("include/bits/stdc++.h", OI_BITS_STDCPP_H);

      self.postMessage({
        type: "status",
        lang: "cpp17",
        phase: "loading",
        text: "正在初始化 Clang 22 与 LLD 模块...",
      });
      clangMod = await tc.runtime.getModule(tc.runtime.assetUrls.clang);
      lldMod = await tc.runtime.getModule(tc.runtime.assetUrls.lld);
      tcInstance = tc;

      self.postMessage({
        type: "status",
        lang: "cpp17",
        phase: "loading",
        text: "正在本地预编译万能头 PCH...",
      });
      tc.runtime.memfs.addFile("bits.pch", new Uint8Array(0));
      const pchRes = await tc.lock(() =>
        tc.captureCompilerOutput(() =>
          tc.runtime.run(
            clangMod,
            true,
            "clang",
            ...CC1_BASE_FLAGS,
            "-Iinclude",
            "-emit-pch",
            "-x",
            "c++-header",
            "include/bits/stdc++.h",
            "-o",
            "bits.pch"
          )
        )
      );
      if (!pchRes.error && tc.runtime.memfs.getFileContents("bits.pch").byteLength > 0) {
        pchReady = true;
      }

      self.postMessage({
        type: "status",
        lang: "cpp17",
        phase: "ready",
        text: "本地 Wasm C++17 就绪",
      });
      return tc;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

const FORBIDDEN_PATTERNS = [
  [/#\s*include\s*[<"]\s*\//, "禁止在 #include 中引用绝对路径"],
  [/#\s*include\s*[<"][^>"]*\.\./, "禁止在 #include 中使用父目录跳转 (..)"],
  [/\.incbin\b/, "禁止使用内联汇编 .incbin 指令"],
  [/#\s*embed\b/, "禁止使用 #embed 预编译指令"],
];

async function compileCppToWasm(code) {
  for (const [re, reason] of FORBIDDEN_PATTERNS) {
    if (re.test(code)) {
      return { ok: false, compile_msg: `Compile Policy Error: ${reason}` };
    }
  }
  const tc = await ensureCppToolchain();
  const usesBits = /#\s*include\s*[<"]\s*bits\/stdc\+\+\.h\s*[>"]/.test(code);

  return await tc.lock(async () => {
    tc.runtime.memfs.addFile("main.cpp", code);
    tc.runtime.memfs.addFile("main.o", new Uint8Array(0));
    tc.runtime.memfs.addFile("main.wasm", new Uint8Array(0));

    const extraPch = usesBits && pchReady ? ["-include-pch", "bits.pch"] : [];
    const comp = await tc.captureCompilerOutput(async () => {
      try {
        await tc.runtime.run(
          clangMod,
          true,
          "clang",
          ...CC1_BASE_FLAGS,
          "-Iinclude",
          ...extraPch,
          "-emit-obj",
          "-x",
          "c++",
          "main.cpp",
          "-o",
          "main.o"
        );
      } catch (err) {
        if (tc.runtime.memfs.getFileContents("main.o").byteLength === 0) {
          throw err;
        }
      }
      await tc.runtime.run(
        lldMod,
        true,
        "wasm-ld",
        "--gc-sections",
        "-z",
        "stack-size=8388608",
        "-Llib/wasm32-wasi/noeh",
        "-Llib/wasm32-wasi",
        "lib/wasm32-wasi/crt1.o",
        "main.o",
        "-lc",
        "-lc++",
        "-lc++abi",
        "-lm",
        "-Llib/clang/22/lib/wasi",
        "-lclang_rt.builtins-wasm32",
        "-o",
        "main.wasm"
      );
    });

    const wasmBytes = Uint8Array.from(tc.runtime.memfs.getFileContents("main.wasm"));
    if (comp.error || wasmBytes.byteLength === 0) {
      const diag =
        cleanCompilerLog(comp.raw) ||
        String((comp.error && comp.error.message) || "C++17 编译失败");
      return { ok: false, compile_msg: diag };
    }
    return { ok: true, wasmBytes, compile_msg: "" };
  });
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const reqId = msg.reqId;
  try {
    if (msg.type === "warmup") {
      await ensureCppToolchain();
      self.postMessage({ type: "warmup_done", reqId, ok: true });
      return;
    }
    if (msg.type === "compile") {
      const t0 = performance.now();
      const res = await compileCppToWasm(msg.code || "");
      const compileMs = Math.round(performance.now() - t0);
      if (!res.ok) {
        self.postMessage({
          type: "compile_result",
          reqId,
          ok: false,
          compile_ms: compileMs,
          compile_msg: res.compile_msg,
        });
      } else {
        self.postMessage(
          {
            type: "compile_result",
            reqId,
            ok: true,
            compile_ms: compileMs,
            wasmBuffer: res.wasmBytes.buffer,
          },
          [res.wasmBytes.buffer]
        );
      }
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      reqId,
      error: String((err && err.message) || err || "C++17 Wasm 编译器异常"),
    });
  }
};
