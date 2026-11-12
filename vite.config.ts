import { defineConfig } from "vite";
import type { ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

const apiProxy: ProxyOptions = {
  target: "http://localhost:3001",
  configure(proxy) {
    // Preserve the actual browser address so network clients cannot use local-only setup.
    proxy.on("proxyReq", (proxyRequest, request) => {
      const address = request.socket.remoteAddress ?? "unknown";
      proxyRequest.setHeader("X-Talos-Client-Address", address);
      proxyRequest.setHeader("X-Relay-Client-Address", address);
    });
  },
};

export default defineConfig({
  define: { __TALOS_BUILD_ID__: JSON.stringify(process.env.TALOS_BUILD_ID ?? "development") },
  plugins: [react(), {
    name: "talos-application-updates",
    apply: "serve",
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(resolve("src/client") + "/") && !file.startsWith(resolve("src/shared") + "/") && file !== resolve("index.html")) return;
      // Show the update screen before replacing any workspace modules. A fresh
      // entry at / restores Overview instead of preserving an old feature page.
      server.moduleGraph.invalidateAll();
      server.ws.send({ type: "custom", event: "talos:updating", data: {} });
      return [];
    },
  }],
  server: {
    proxy: Object.fromEntries(["/api", "/auth", "/events", "/webhooks"].map((path) => [path, apiProxy])),
  },
});
