// Build the browser solver: solver/postflop-rs -> WASM + JS glue.
//   node scripts/build-wasm.mjs
// Needs rustup's stable toolchain with the wasm32-unknown-unknown target, a
// nightly toolchain with rust-src (for the threaded build), and
// wasm-bindgen-cli matching the wasm-bindgen version in Cargo.lock:
//   rustup target add wasm32-unknown-unknown
//   rustup toolchain install nightly --component rust-src --target wasm32-unknown-unknown
// Outputs (all committed): src/lib/gto/wasm/postflop_rs{,_mt}.js (glue) and
// public/wasm/postflop_rs{,_mt}_bg.wasm (served as static files).
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const crate = join(root, "solver/postflop-rs");
const rustup = ["/opt/homebrew/opt/rustup/bin/rustup", "rustup"].find(
  (p) => p === "rustup" || existsSync(p),
);
const bindgen = [
  join(homedir(), ".cargo/bin/wasm-bindgen"),
  "wasm-bindgen",
].find((p) => p === "wasm-bindgen" || existsSync(p));
// rustup's proxies first on PATH, so cargo picks rustup's rustc (which has
// the wasm32 standard library) rather than a system rustc.
const env = { ...process.env, PATH: `${dirname(rustup)}:${process.env.PATH}` };
// CARGO_ENCODED_RUSTFLAGS, if set at all (even empty), takes precedence over
// RUSTFLAGS and would drop the threaded build's flags: never pass it through.
delete env.CARGO_ENCODED_RUSTFLAGS;
const run = (cmd, args, cwd = root, extraEnv = {}) =>
  execFileSync(cmd, args, {
    cwd,
    stdio: "inherit",
    env: { ...env, ...extraEnv },
  });

const out = join(root, "src/lib/gto/wasm");

/** Build one variant, run wasm-bindgen, move the .wasm into public/wasm. */
function build({ name, toolchain, features, rustflags = "", extra = [] }) {
  const targetDir = join(crate, "target", name);
  run(
    rustup,
    [
      "run",
      toolchain,
      "cargo",
      "build",
      "--release",
      "--lib",
      "--target",
      "wasm32-unknown-unknown",
      "--no-default-features",
      "--features",
      features,
      "--target-dir",
      targetDir,
      ...extra,
    ],
    crate,
    // Both variants get exactly these flags (a developer's RUSTFLAGS would
    // otherwise reach only the stable build).
    { RUSTFLAGS: rustflags },
  );
  // wasm-bindgen names its outputs after the input file, so copy it first.
  const wasmIn = join(
    targetDir,
    "wasm32-unknown-unknown/release/postflop_rs.wasm",
  );
  const named = join(targetDir, `${name}.wasm`);
  copyFileSync(wasmIn, named);
  run(bindgen, ["--target", "web", "--no-typescript", "--out-dir", out, named]);
  renameSync(
    join(out, `${name}_bg.wasm`),
    join(root, `public/wasm/${name}_bg.wasm`),
  );
  // The wasm is served from public/, and callers always pass its URL. Drop the
  // glue's default `new URL('<name>_bg.wasm', import.meta.url)`, which
  // bundlers would try (and fail) to resolve as a module next to the glue.
  const glue = join(out, `${name}.js`);
  const src = readFileSync(glue, "utf8");
  const dflt = `module_or_path = new URL('${name}_bg.wasm', import.meta.url);`;
  if (!src.includes(dflt))
    throw new Error("wasm-bindgen glue changed: default wasm URL not found");
  writeFileSync(
    glue,
    src.replace(
      dflt,
      `throw new Error("${name}: pass the wasm URL (served from /wasm/${name}_bg.wasm)");`,
    ),
  );
  console.log(
    `wasm: src/lib/gto/wasm/${name}.js + public/wasm/${name}_bg.wasm`,
  );
}

// Single-threaded: works on any page.
build({ name: "postflop_rs", toolchain: "stable", features: "wasm" });

// Multithreaded (rayon on Web Workers over shared memory): used when the page
// is cross-origin isolated. Needs nightly for build-std with atomics.
build({
  name: "postflop_rs_mt",
  toolchain: "nightly",
  features: "wasm-threads",
  rustflags: [
    "-C target-feature=+atomics,+bulk-memory,+mutable-globals,+simd128",
    "-C link-arg=--shared-memory",
    "-C link-arg=--import-memory",
    "-C link-arg=--max-memory=4294967296",
    "-C link-arg=--export=__wasm_init_tls",
    "-C link-arg=--export=__tls_size",
    "-C link-arg=--export=__tls_align",
    "-C link-arg=--export=__tls_base",
  ].join(" "),
  extra: ["-Z", "build-std=panic_abort,std"],
});
// A threaded build that lost its flags still compiles, but to a module with
// unshared memory whose pool deadlocks: refuse to ship that.
if (
  !readFileSync(join(out, "postflop_rs_mt.js"), "utf8").includes("shared:true")
)
  throw new Error(
    "postflop_rs_mt built without shared memory (check RUSTFLAGS)",
  );
