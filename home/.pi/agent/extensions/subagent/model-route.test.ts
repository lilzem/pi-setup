import { test } from "node:test";
import assert from "node:assert/strict";
import { envKey, familyOf, resolveAgentModel } from "./model-route.ts";

test("a Claude lead keeps the agents' Claude defaults", () => {
	assert.equal(resolveAgentModel("scout", "claude-haiku-5-5", "anthropic/claude-opus-5-5", {}), "claude-haiku-5-5");
});

test("an OpenAI or DeepSeek lead does not get a Claude subagent: it inherits the lead model", () => {
	assert.equal(resolveAgentModel("reviewer", "claude-sonnet-5-5", "openai/gpt-5", {}), undefined);
	assert.equal(resolveAgentModel("reviewer", "claude-sonnet-5-5", "deepseek/deepseek-reasoner", {}), undefined);
	assert.equal(resolveAgentModel("worker", "deepseek-chat", "anthropic/claude-opus-5-5", {}), undefined);
	assert.equal(resolveAgentModel("worker", "gpt-5-mini", "openai/gpt-5", {}), "gpt-5-mini");
});

test("an explicit provider/id, an unknown family or an unknown lead keeps the agent model", () => {
	assert.equal(resolveAgentModel("worker", "openai/gpt-5-mini", "anthropic/claude-opus-5-5", {}), "openai/gpt-5-mini");
	assert.equal(resolveAgentModel("worker", "llama-4", "openai/gpt-5", {}), "llama-4");
	assert.equal(resolveAgentModel("worker", "claude-sonnet-5-5", undefined, {}), "claude-sonnet-5-5");
	assert.equal(resolveAgentModel("worker", undefined, "openai/gpt-5", {}), undefined);
});

test("PI_SUBAGENT_MODEL_<AGENT> beats PI_SUBAGENT_MODEL, which beats the frontmatter", () => {
	const env = { PI_SUBAGENT_MODEL: "deepseek/deepseek-chat", PI_SUBAGENT_MODEL_SCOUT: "openai/gpt-5-mini" };
	assert.equal(resolveAgentModel("scout", "claude-haiku-5-5", "anthropic/claude-opus-5-5", env), "openai/gpt-5-mini");
	assert.equal(resolveAgentModel("worker", "claude-sonnet-5-5", "anthropic/claude-opus-5-5", env), "deepseek/deepseek-chat");
	assert.equal(resolveAgentModel("worker", undefined, undefined, env), "deepseek/deepseek-chat");
	assert.equal(envKey("my-agent.v2"), "PI_SUBAGENT_MODEL_MY_AGENT_V2");
});

test("familyOf knows Claude, OpenAI, DeepSeek and Gemini ids", () => {
	assert.deepEqual(["claude-opus-5-5", "gpt-5", "o3", "deepseek-reasoner", "gemini-3-pro", "qwen"].map(familyOf), ["anthropic", "openai", "openai", "deepseek", "google", null]);
});
