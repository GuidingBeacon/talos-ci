import "dotenv/config";
import { createLogger, defineConfig } from "vite";
import type { ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { LogStore, logDirectory } from "./src/server/logging.js";
import { redactLogText } from "./src/shared/debug.js";
import { formatApplicationVersion } from "./src/shared/version.mjs";

const webLogs = new LogStore(logDirectory, "web");
const logger = createLogger();
for (const method of ["info", "warn", "warnOnce", "error"] as const) {
  const original = logger[method].bind(logger);
  logger[method] = (message, options) => {
    webLogs.append(method === "warnOnce" ? "warn" : method, "web", message);
    original(redactLogText(message), options);
  };
}

const apiProxy: ProxyOptions = {
  target: "http://localhost:3001",
  configure(proxy) {
    proxy.on("error", (_error, _request, response) => {
      webLogs.append("error", "proxy", "API proxy connection failed", { method: _request.method, path: _request.url?.split("?")[0], error: _error });
      if (!response || !("writeHead" in response) || response.headersSent || response.writableEnded) return;
      response.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "3" }).end(JSON.stringify({ error: "Talos is restarting or temporarily unavailable. We’ll reconnect when the server is ready.", code: "TALOS_UNAVAILABLE" }));
    });
    // Preserve the actual browser address so network clients cannot use local-only setup.
    proxy.on("proxyReq", (proxyRequest, request) => {
      const address = request.socket.remoteAddress ?? "unknown";
      proxyRequest.setHeader("X-Talos-Client-Address", address);
      proxyRequest.setHeader("X-Relay-Client-Address", address);
    });
  },
};

export default defineConfig(({ mode }) => ({
  customLogger: logger,
  base: mode === "pages" ? "./" : "/",
  build: {
    outDir: mode === "pages" ? "dist-pages" : "dist",
    rollupOptions: { input: mode === "pages" ? resolve("index.html") : { main: resolve("index.html"), debug: resolve("debug.html") } },
  },
  define: { __TALOS_STATIC_DEMO__: mode === "pages", __TALOS_BUILD_ID__: JSON.stringify(process.env.TALOS_BUILD_ID ?? "development"), __TALOS_BUILD_VERSION__: JSON.stringify(process.env.TALOS_BUILD_VERSION ?? formatApplicationVersion()) },
  plugins: [react(), {
    name: "talos-application-updates",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        const [path, query] = (request.url ?? "").split("?");
        if (path === "/debug" || path === "/debug/") request.url = "/debug.html" + (query ? `?${query}` : "");
        next();
      });
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(resolve("src/client") + "/") && !file.startsWith(resolve("src/shared") + "/") && file !== resolve("index.html") && file !== resolve("debug.html")) return;
      // Show the update screen before replacing any workspace modules. A fresh
      // entry at / restores Overview instead of preserving an old feature page.
      server.moduleGraph.invalidateAll();
      server.ws.send({ type: "custom", event: "talos:updating", data: {} });
      return [];
    },
  }],
  server: {
    proxy: Object.fromEntries(["/api", "/auth", "/events", "/webhooks", "/hello"].map((path) => [path, apiProxy])),
  },
}));
