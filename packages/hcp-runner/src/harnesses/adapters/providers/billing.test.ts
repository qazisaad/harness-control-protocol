import assert from "node:assert/strict";
import {it} from "node:test";
import {antigravityBillingHint} from "./antigravity.js";
import {claudeAuthStatus} from "./claude.js";
import {codexAccountBilling} from "./codex-models.js";
import {codexBillingHint} from "./codex.js";

it("recognizes Codex status on either stream and drops ambiguous output and key fragments", () => {
  assert.deepEqual(codexBillingHint("", "Logged in using ChatGPT\n"), {billingHint: "account_plan"});
  assert.deepEqual(codexBillingHint("", "API key configured - sk-xxx\nAuthentication is checked when you send a request."), {billingHint: "api_key"});
  assert.deepEqual(codexBillingHint("API key configured - sk-xxx", "Logged in using ChatGPT"), {});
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

it("distinguishes Google sign-in from paid subscription evidence without publishing the identity", () => {
  const login = "Signed in as person@example.org (Google OAuth).";
  assert.deepEqual(antigravityBillingHint("", login), {billingHint: "account_plan"});
  assert.deepEqual(antigravityBillingHint(login, "key configured"), {});
  assert.deepEqual(antigravityBillingHint("Signed in", ""), {});
});

it("reports the Codex runtime method without treating usage-based or free accounts as subscriptions", () => {
  const read = (type: string, planType?: string, requiresOpenaiAuth = true) =>
    codexAccountBilling({account: {type, planType, email: "private"}, requiresOpenaiAuth});
  assert.deepEqual(read("chatgpt", "self_serve_business_prolite"), {billingHint: "subscription"});
  for (const plan of ["free", "self_serve_business_usage_based", "unknown", undefined])
    assert.deepEqual(read("chatgpt", plan), {billingHint: "account_plan"});
  assert.deepEqual(read("chatgpt", "plus", false), {});
  assert.deepEqual(read("apiKey"), {billingHint: "api_key"});
  assert.deepEqual(read("gcp"), {billingHint: "cloud_provider"});
  assert.deepEqual(read("amazonBedrock"), {billingHint: "cloud_provider"});
  assert.deepEqual(read("unrecognized"), {});
});
