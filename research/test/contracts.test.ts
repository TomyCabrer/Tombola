import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ZodError } from "zod";
import { EmptyIdeaError, NotConfirmedError, parseIdeaProfile } from "../src/contracts";

const fixture = () => JSON.parse(readFileSync(new URL("../fixtures/idea-profile.json", import.meta.url), "utf8"));

test("the fixture profile parses", () => {
  const profile = parseIdeaProfile(fixture());
  assert.equal(profile.name, "ShiftSwap");
  assert.equal(profile.round, 1);
  assert.equal(profile.unit_costs[0]?.cost_per_unit, 3.5);
});

test("fields block A adds later are kept, not rejected", () => {
  const profile = parseIdeaProfile({ ...fixture(), team_size: 2, target_customer: { segment: "smb", age: "25-40" } });
  assert.equal(profile.team_size, 2);
  assert.equal(profile.target_customer.age, "25-40");
  assert.deepEqual(profile.target_customer.geography, []);
});

test("a minimal confirmed profile gets defaults", () => {
  const profile = parseIdeaProfile({ one_liner: "A thing", confirmed_by_user: true });
  assert.equal(profile.round, 1);
  assert.equal(profile.stage, "idea");
  assert.deepEqual(profile.unit_costs, []);
  assert.deepEqual(profile.founder_expectations.competitors, []);
});

test("an unconfirmed profile is refused", () => {
  assert.throws(() => parseIdeaProfile({ ...fixture(), confirmed_by_user: false }), NotConfirmedError);
  const { confirmed_by_user: _, ...withoutFlag } = fixture();
  assert.throws(() => parseIdeaProfile(withoutFlag), NotConfirmedError);
});

test("a profile with nothing to research is refused", () => {
  assert.throws(() => parseIdeaProfile({ name: "X", confirmed_by_user: true }), EmptyIdeaError);
});

test("a wrongly typed field is a contract error", () => {
  assert.throws(() => parseIdeaProfile({ ...fixture(), round: "two" }), ZodError);
});
