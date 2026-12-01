// Build the browser solver: solver/postflop-rs -> WASM + JS glue.
//   node scripts/build-wasm.mjs
// Needs rustup's stable toolchain with the wasm32-unknown-unknown target and
// wasm-bindgen-cli matching the wasm-bindgen version in Cargo.lock.
// Outputs: src/lib/gto/wasm/postflop_rs.js (glue, committed) and
// public/wasm/postflop_rs_bg.wasm (served as a static file).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const crate = join(root, "solver/postflop-rs");
const rustup = ["/opt/homebrew/opt/rustup/bin/rustup", "rustup"].find((p) => p === "rustup" || existsSync(p));
const bindgen = [join(homedir(), ".cargo/bin/wasm-bindgen"), "wasm-bindgen"].find(
  (p) => p === "wasm-bindgen" || existsSync(p),
);
// rustup's proxies first on PATH, so cargo picks rustup's rustc (which has
// the wasm32 standard library) rather than a system rustc.
const env = { ...process.env, PATH: `${dirname(rustup)}:${process.env.PATH}` };
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit", env });

run(rustup, [
  "run", "stable", "cargo", "build", "--release", "--lib",
  "--target", "wasm32-unknown-unknown", "--no-default-features", "--features", "wasm",
], crate);
const out = join(root, "src/lib/gto/wasm");
run(bindgen, [
  "--target", "web", "--no-typescript", "--out-dir", out,
  join(crate, "target/wasm32-unknown-unknown/release/postflop_rs.wasm"),
]);
renameSync(join(out, "postflop_rs_bg.wasm"), join(root, "public/wasm/postflop_rs_bg.wasm"));
// The wasm is served from public/, and callers always pass its URL. Drop the
// glue's default `new URL('postflop_rs_bg.wasm', import.meta.url)`, which
// bundlers would try (and fail) to resolve as a module next to the glue.
const glue = join(out, "postflop_rs.js");
const src = readFileSync(glue, "utf8");
const dflt = "module_or_path = new URL('postflop_rs_bg.wasm', import.meta.url);";
if (!src.includes(dflt)) throw new Error("wasm-bindgen glue changed: default wasm URL not found");
writeFileSync(
  glue,
  src.replace(dflt, 'throw new Error("postflop_rs: pass the wasm URL (served from /wasm/postflop_rs_bg.wasm)");'),
);
console.log("wasm: src/lib/gto/wasm/postflop_rs.js + public/wasm/postflop_rs_bg.wasm");
