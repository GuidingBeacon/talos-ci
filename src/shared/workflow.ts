import { isMap, isSeq, parse, parseDocument } from "yaml";

export interface WorkflowInput {
  name: string;
  description?: string;
  required: boolean;
  default?: string | number | boolean;
  type: "string" | "boolean" | "choice" | "environment";
  options?: string[];
}

export interface WorkflowStep {
  name: string;
  uses?: string;
  run?: string;
  id?: string;
  if?: string;
}

export interface WorkflowJob {
  id: string;
  name: string;
  needs: string[];
  condition?: string;
  matrix?: unknown;
  runsOn?: unknown;
  steps: WorkflowStep[];
  reusableWorkflow?: string;
}

export interface WorkflowDefinition {
  id: string;
  projectId?: string;
  projectName?: string;
  name: string;
  path: string;
  description: string;
  triggers: string[];
  dispatchable: boolean;
  inputs: WorkflowInput[];
  reusableInputs: WorkflowInput[];
  jobs: WorkflowJob[];
  environments: string[];
  permissions: Record<string, string> | string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function triggerEntries(value: unknown): [string, unknown][] {
  if (typeof value === "string") return [[value, {}]];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").map((item) => [item, {}]);
  return Object.entries(asRecord(value));
}

export function parseWorkflow(source: string, path: string): WorkflowDefinition {
  const document = asRecord(parse(source));
  const triggers = triggerEntries(document.on);
  const dispatch = asRecord(triggers.find(([event]) => event === "workflow_dispatch")?.[1]);
  const reusable = asRecord(triggers.find(([event]) => event === "workflow_call")?.[1]);
  const parseInputs = (rawInputs: unknown): WorkflowInput[] => Object.entries(asRecord(rawInputs)).map(([name, value]): WorkflowInput => {
    const input = asRecord(value);
    const rawType = input.type;
    const type = rawType === "boolean" || rawType === "choice" || rawType === "environment" ? rawType : "string";
    return {
      name,
      description: typeof input.description === "string" ? input.description : undefined,
      required: input.required === true,
      default: ["string", "number", "boolean"].includes(typeof input.default) ? input.default as string | number | boolean : undefined,
      type,
      options: Array.isArray(input.options) ? input.options.filter((option): option is string => typeof option === "string") : undefined,
    };
  });
  const inputs = parseInputs(dispatch.inputs);
  const reusableInputs = parseInputs(reusable.inputs);
  const rawJobs = asRecord(document.jobs);
  const jobs = Object.entries(rawJobs).map(([id, value]): WorkflowJob => {
    const job = asRecord(value);
    const rawSteps = Array.isArray(job.steps) ? job.steps : [];
    const steps = rawSteps.map((value, index) => {
      const step = asRecord(value);
      return {
        name: text(step.name, text(step.uses, `Step ${index + 1}`)),
        uses: typeof step.uses === "string" ? step.uses : undefined,
        run: typeof step.run === "string" ? step.run : undefined,
        id: typeof step.id === "string" ? step.id : undefined,
        if: typeof step.if === "string" ? step.if : undefined,
      };
    });
    const needs = Array.isArray(job.needs) ? job.needs.filter((item): item is string => typeof item === "string") : typeof job.needs === "string" ? [job.needs] : [];
    const reusableWorkflow = typeof job.uses === "string" ? job.uses : undefined;
    return {
      id,
      name: text(job.name, id),
      needs,
      condition: typeof job.if === "string" ? job.if : undefined,
      matrix: asRecord(job.strategy).matrix,
      runsOn: job["runs-on"],
      steps,
      reusableWorkflow,
    };
  });
  const permissions = document.permissions;
  const environmentNames = new Set<string>();
  for (const job of Object.values(rawJobs).map(asRecord)) {
    const env = job.environment;
    if (typeof env === "string" && !env.includes("${{")) environmentNames.add(env);
    else if (typeof asRecord(env).name === "string" && !(asRecord(env).name as string).includes("${{")) environmentNames.add(asRecord(env).name as string);
  }

  const workflowName = text(document.name, path.split("/").at(-1)?.replace(/\.ya?ml$/i, "") ?? path);
  return {
    id: path,
    name: workflowName,
    path,
    description: "Discovered from the repository workflow definition.",
    triggers: triggers.map(([event]) => event),
    dispatchable: triggers.some(([event]) => event === "workflow_dispatch"),
    inputs,
    reusableInputs,
    jobs,
    environments: [...environmentNames],
    permissions: typeof permissions === "string" || permissions === null ? permissions ?? null : Object.fromEntries(Object.entries(asRecord(permissions)).map(([key, value]) => [key, String(value)])),
  };
}

export function addWorkflowDispatchTrigger(source: string): string {
  const document = parseDocument(source);
  if (document.errors.length > 0) throw new Error(`Workflow YAML is invalid: ${document.errors[0]?.message ?? "parse error"}`);
  const triggers = document.get("on");
  if (isMap(document.get("on", true))) {
    const triggerMap = document.get("on", true);
    if (isMap(triggerMap) && triggerMap.has("workflow_dispatch")) throw new Error("This workflow already declares workflow_dispatch.");
    if (isMap(triggerMap)) triggerMap.set("workflow_dispatch", {});
  } else if (isSeq(triggers)) {
    const events = triggers.items.map((item) => typeof item === "string" ? item : item && typeof item === "object" && "value" in item ? String(item.value) : "").filter(Boolean);
    if (events.includes("workflow_dispatch")) throw new Error("This workflow already declares workflow_dispatch.");
    document.set("on", Object.fromEntries([...events.map((event) => [event, {}]), ["workflow_dispatch", {}]]));
  } else if (typeof triggers === "string") {
    if (triggers === "workflow_dispatch") throw new Error("This workflow already declares workflow_dispatch.");
    document.set("on", { [triggers]: {}, workflow_dispatch: {} });
  } else if (triggers === undefined || triggers === null) {
    document.set("on", { workflow_dispatch: {} });
  } else {
    throw new Error("The workflow has an unsupported trigger declaration and was not changed.");
  }
  return document.toString();
}
