import test from "node:test";
import assert from "node:assert/strict";
import { parseRepositoryUrl } from "./repository.js";

test("parses supported GitHub clone URL formats", () => {
  for (const input of [
    "https://github.com/acme/widget.git",
    "http://github.com/acme/widget",
    "git@github.com:acme/widget.git",
    "ssh://git@github.com/acme/widget.git",
  ]) {
    assert.deepEqual(parseRepositoryUrl(input), { owner: "acme", name: "widget", fullName: "acme/widget" });
  }
});

test("rejects hosts, malformed paths, and URL parameters", () => {
  for (const input of ["https://example.com/a/b", "git@github.com:a/b/c", "https://github.com/a/b?x=1", "github.com/a/b"]) {
    assert.throws(() => parseRepositoryUrl(input));
  }
});
