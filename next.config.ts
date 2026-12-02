import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  // Cross-origin isolation: lets the browser solver use SharedArrayBuffer,
  // which its multithreaded WebAssembly build needs (src/lib/gto/solver.worker.ts).
  // Every resource the site loads is same-origin, so require-corp costs nothing.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ],
      },
    ];
  },
};

export default nextConfig;
