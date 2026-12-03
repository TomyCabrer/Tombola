import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, loadConfig } from "../src/config";

test("environment overrides apply between defaults and explicit overrides", () => {
  assert.equal(loadConfig(undefined, { RESEARCH_MODEL: "some-model", KEENABLE_BUDGET: "12" }).keenable.budget, 12);
  assert.equal(loadConfig(undefined, { KEENABLE_BUDGET: "abc" }).keenable.budget, defaultConfig.keenable.budget);
  assert.equal(loadConfig({ model: "explicit" }, { RESEARCH_MODEL: "from-env" }).model, "explicit");
});

test("a rubric override changes one threshold and keeps the rest", () => {
  const config = loadConfig({ rubric: { targetGrossMargin: 0.5, maxGoalShare: { TAM: 0.05 } } }, {});
  assert.equal(config.rubric.targetGrossMargin, 0.5);
  assert.deepEqual(config.rubric.maxGoalShare, { TAM: 0.05, SAM: 0.1, SOM: 1 });
  assert.equal(config.rubric.crowdedAt, defaultConfig.rubric.crowdedAt);
  assert.equal(defaultConfig.rubric.targetGrossMargin, 0.7);
});
