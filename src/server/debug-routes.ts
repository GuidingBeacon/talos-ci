import { Router } from "express";
import { canConfigureLocally, requireConfigurationAccess } from "./configuration.js";
import { applicationLogs } from "./logging.js";
import { HttpError } from "./errors.js";
import { applicationBuildId, applicationVersion } from "../shared/application.js";

export const debugRoutes = Router();
debugRoutes.get("/api/debug/access", (request, response) => response.json({ localAccess: canConfigureLocally(request) }));
debugRoutes.get("/api/debug/logs", (request, response) => {
  try { requireConfigurationAccess(request); }
  catch (error) {
    if (error instanceof HttpError) throw new HttpError(error.status, error.code === "CONFIGURATION_ORIGIN_DENIED" ? "Open application diagnostics from the Talos application." : "Application logs require this server’s administrator setup token.", "DEBUG_ACCESS_REQUIRED");
    throw error;
  }
  const limit = request.query.limit === undefined ? 1000 : Number(request.query.limit);
  const after = request.query.after;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000 || (after !== undefined && (typeof after !== "string" || after.length > 100))) throw new HttpError(400, "Use a log limit between 1 and 5,000 and a valid cursor.");
  const all = applicationLogs.read();
  const index = after ? all.findIndex((entry) => entry.id === after) : -1;
  const reset = Boolean(after && index < 0);
  const entries = after && index >= 0 ? all.slice(index + 1, index + 1 + limit) : all.slice(-limit);
  response.json({ entries, cursor: entries.at(-1)?.id ?? (index >= 0 ? after : null), available: all.length, reset, persistent: Boolean(applicationLogs.directory), storageError: applicationLogs.storageError, buildId: applicationBuildId, version: applicationVersion });
});
