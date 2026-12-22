import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

function workflow(file: string) {
  return parse(readFileSync(`.github/workflows/${file}.yml`, "utf8"));
}

describe("PR metadata", () => {
  const validation = workflow("semantic-pull-requests");
  const labeler = workflow("labeler");
  it.each([validation, labeler])("does not check out or interpolate the contributor's code", (config) => {
    expect(config.on.pull_request).toBeDefined();
    expect(config.on.pull_request_target).toBeUndefined();
    expect(config.permissions).toEqual({});
    for (const job of Object.values<{ steps: { uses?: string; run?: string }[] }>(config.jobs)) {
      for (const step of job.steps) {
        if (step.uses) expect(step.uses).toMatch(/^actions\/labeler@[0-9a-f]{40}$/);
        expect(step.run ?? "").not.toContain("${{");
      }
    }
  });
  it.each([
    ["feat(alcalen): introduce capacity limits", 0],
    ["fix!: change the default", 0],
    ["docs: $(exit 12)", 0],
    ["bad title", 1],
    ["fix:  ", 1],
    ["ci: title\n::warning::unexpected", 1],
  ] as const)("validates the title as data %s", (title, expected) => {
    const { run } = validation.jobs["validate-pr"].steps[0];
    const result = spawnSync("bash", ["-eu", "-c", run], {
      env: { NODE_ENV: "test", PR_TITLE: title },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(expected);
  });
  it("denies fork writes and limits manual labeling to the default branch", () => {
    expect(labeler.jobs.labeler.if).toContain("head.repo.full_name == github.repository");
    expect(labeler.jobs.labeler.if).toContain("github.ref_name == github.event.repository.default_branch");
    expect(labeler.on.workflow_dispatch.inputs.number.required).toBe(true);
  });
});
