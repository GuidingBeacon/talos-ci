import test from "node:test";
import assert from "node:assert/strict";
import { addWorkflowDispatchTrigger, parseWorkflow } from "./workflow.js";

test("extracts declared dispatch inputs and workflow structure", () => {
  const workflow = parseWorkflow(`
name: Release
on:
  workflow_dispatch:
    inputs:
      version:
        description: Version to publish
        required: true
        type: choice
        options: [patch, minor]
      dry_run:
        type: boolean
        default: true
  pull_request:
  workflow_call:
    inputs:
      channel:
        description: Release channel
        type: string
        required: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Compile
        run: npm run build
  publish:
    needs: build
    environment: production
    uses: acme/reusable/.github/workflows/publish.yml@main
`, ".github/workflows/release.yml");
  assert.equal(workflow.dispatchable, true);
  assert.deepEqual(workflow.triggers, ["workflow_dispatch", "pull_request", "workflow_call"]);
  assert.deepEqual(workflow.inputs.map(({ name, type, required }) => ({ name, type, required })), [
    { name: "version", type: "choice", required: true },
    { name: "dry_run", type: "boolean", required: false },
  ]);
  assert.equal(workflow.reusableInputs[0]?.name, "channel");
  assert.deepEqual(workflow.jobs[1]?.needs, ["build"]);
  assert.equal(workflow.jobs[1]?.reusableWorkflow, "acme/reusable/.github/workflows/publish.yml@main");
  assert.deepEqual(workflow.environments, ["production"]);
});

test("keeps expression-based environment names out of static environment values", () => {
  const workflow = parseWorkflow("on: push\njobs:\n  deploy:\n    environment: ${{ inputs.stage }}\n    steps: []", "deploy.yml");
  assert.deepEqual(workflow.environments, []);
});

test("adds a manual trigger while preserving existing YAML triggers and comments", () => {
  const source = "# Keep CI on pushes\nname: CI\non:\n  push:\n    branches: [main]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: []\n";
  const updated = addWorkflowDispatchTrigger(source);
  const definition = parseWorkflow(updated, ".github/workflows/ci.yml");
  assert.deepEqual(definition.triggers, ["push", "workflow_dispatch"]);
  assert.match(updated, /# Keep CI on pushes/);
  assert.throws(() => addWorkflowDispatchTrigger(updated), /already declares workflow_dispatch/);
});
