# Third-Party Licenses & Notices

Study Guide bundles or serves the following open-source components to compile
and run code locally in the browser without an external execution service.

## C++ Browser Compiler (Phase A)

- **`@live-codes/clang-wasm`** (`^0.3.0`) — **MIT License**
  - Drives Clang 22 and LLD compiled to WebAssembly (`wasm32-wasi`).
- **LLVM / Clang 22.1.8 (`clang.wasm.gz`) & LLD (`lld.wasm.gz`)** — **Apache-2.0 WITH LLVM-exception**
  - Revision `ca7933e47d3a3451d81e72ac174dcb5aa28b59d1`.
- **In-memory filesystem (`memfs.wasm.gz`)** — **Apache-2.0 WITH LLVM-exception**, plus `stb_sprintf.h` (**Unlicense / MIT**)
  - Rebuilt and modified from `binji/llvm-project`'s `binji/memfs.c` (per Apache-2.0 section 4(b) notice from `@live-codes/clang-wasm`: `MAX_NODES` raised to 4096, WASI API header renames, `abort()` replaced with `__builtin_trap()`).
- **Sysroot (`sysroot.tar.gz`)** — LLVM `libc++` (**Apache-2.0 WITH LLVM-exception**) and `wasi-libc` (**Apache-2.0 WITH LLVM-exception**, **Apache-2.0**, **MIT**, **BSD-2-Clause**, **BSD-3-Clause**, **CC0-1.0**).
- **Bundled toolchain dependencies** (inside `clang-wasm-toolchain.global.js`):
  - `@wasm-idle/llvm-core` — **MIT AND Apache-2.0 WITH LLVM-exception**
  - `@bjorn3/browser_wasi_shim` — **MIT OR Apache-2.0**
  - `fflate` — **MIT**
- **Compatibility header (`bits/stdc++.h`)** — Generated locally for LLVM `libc++` (not copied from GCC / libstdc++).

## Java Browser Compiler (Phase B)

- **TeaVM & `teavm-javac`** (`https://github.com/konsoletyper/teavm-javac`, `https://teavm.org`) — **Apache License 2.0**
  - Self-hosted WebAssembly GC compiler & runtime (`compiler.wasm`, `compiler.wasm-runtime.js`, `compile-classlib-teavm.bin`, `runtime-classlib-teavm.bin`).
- **OpenJDK `javac` (bundled inside `teavm-javac` `compiler.wasm`)** — **GPL-2.0 WITH Classpath-exception-2.0**
  - Compiles Java source code to JVM bytecode locally inside the browser sandbox before TeaVM emits WebAssembly GC bytes.

## Python Browser Runtime (Phase C)

- **Pyodide (`pyodide` `^314.0.8`)** — **Mozilla Public License 2.0 (MPL-2.0)**
  - Self-hosted WebAssembly build of CPython (`pyodide.mjs`, `pyodide.asm.mjs`, `pyodide.asm.wasm`, `python_stdlib.zip`, `pyodide-lock.json`) served from `/pyodide-assets/`.
- **CPython 3.14 & Python Standard Library** — **Python Software Foundation License Version 2 (PSF-2.0)**

## Editor & Core Frontend Libraries

- **Monaco Editor (`monaco-editor`)** — **MIT License** (self-hosted from `/monaco/vs`)
- **Babel Standalone (`@babel/standalone`)** — **MIT License** (JavaScript Dry Run instrumentation)
- **Yjs (`yjs`, `y-monaco`, `y-protocols`)** — **MIT License** (Study Together CRDT sync)
- **React & React Router** — **MIT License**
