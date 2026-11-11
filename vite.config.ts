import { defineConfig } from "vite";
import type { ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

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
  plugins: [react()],
  server: {
    proxy: Object.fromEntries(["/api", "/auth", "/events", "/webhooks"].map((path) => [path, apiProxy])),
  },
});
