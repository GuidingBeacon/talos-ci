import { formatApplicationVersion } from "./version.mjs";

declare const __TALOS_BUILD_ID__: string;
declare const __TALOS_BUILD_VERSION__: string;

// Replaced with the same identifier in both production bundles by the build script.
export const applicationBuildId = typeof __TALOS_BUILD_ID__ === "string" ? __TALOS_BUILD_ID__ : "development";
export const applicationVersion = typeof __TALOS_BUILD_VERSION__ === "string" ? __TALOS_BUILD_VERSION__ : formatApplicationVersion();

export interface ApplicationVersion { version: string; timezone: "PST"; buildId: string; instanceId: string }

export function isApplicationVersion(value: unknown): value is ApplicationVersion {
  if (!value || typeof value !== "object") return false;
  const fields = value as Record<string, unknown>;
  return typeof fields.version === "string" && /^(?:0[1-9]|1[0-2])\.(?:0[1-9]|[12]\d|3[01])\.\d{4}-(?:[01]\d|2[0-3])-[0-5]\d$/.test(fields.version) && fields.timezone === "PST" && typeof fields.buildId === "string" && fields.buildId.length > 0 && fields.buildId.length <= 200 && typeof fields.instanceId === "string" && fields.instanceId.length > 0 && fields.instanceId.length <= 200;
}
