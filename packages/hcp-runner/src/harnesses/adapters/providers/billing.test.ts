import assert from "node:assert/strict";
import {it} from "node:test";
import {claudeAuthStatus} from "./claude.js";
import {codexBillingHint} from "./codex.js";

it("recognizes Codex status on either stream and drops ambiguous output and key fragments", () => {
  assert.deepEqual(codexBillingHint("", "Logged in using ChatGPT\n"), {billingHint: "subscription"});
  assert.deepEqual(codexBillingHint("Logged in using an API key - sk-xxx", ""), {billingHint: "api_key"});
  assert.deepEqual(codexBillingHint("Logged in using an API key", "Logged in using ChatGPT"), {});
  assert.deepEqual(codexBillingHint("Signed in", ""), {});
});

it("requires explicit Claude evidence and never forwards the profile", () => {
  const probe = (authMethod: string, apiProvider = "firstParty", subscriptionType?: string) =>
    claudeAuthStatus(JSON.stringify({loggedIn: true, email: "private", authMethod, apiProvider, subscriptionType}));
  assert.deepEqual(probe("claude.ai", "firstParty", "team"), {loggedIn: true, billingHint: "subscription"});
  assert.deepEqual(probe("claude.ai"), {loggedIn: true});
  assert.deepEqual(probe("api_key"), {loggedIn: true, billingHint: "api_key"});
  assert.deepEqual(probe("api_key", "vertex"), {loggedIn: true, billingHint: "cloud_provider"});
  assert.deepEqual(probe("api_key", "unknown"), {loggedIn: true});
});
