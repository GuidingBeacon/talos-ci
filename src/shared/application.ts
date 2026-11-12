declare const __TALOS_BUILD_ID__: string;

// Replaced with the same identifier in both production bundles by the build script.
export const applicationBuildId = typeof __TALOS_BUILD_ID__ === "string" ? __TALOS_BUILD_ID__ : "development";

export interface ApplicationVersion { buildId: string; instanceId: string }

export function isApplicationVersion(value: unknown): value is ApplicationVersion {
  if (!value || typeof value !== "object") return false;
  const fields = value as Record<string, unknown>;
  return typeof fields.buildId === "string" && fields.buildId.length > 0 && fields.buildId.length <= 200 && typeof fields.instanceId === "string" && fields.instanceId.length > 0 && fields.instanceId.length <= 200;
}
