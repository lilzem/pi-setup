import { test } from "node:test";
import assert from "node:assert/strict";
import { contentText, providerOf, stripReasoning } from "./message-text.ts";
import { lastAssistantText, reviewMarker, textOf } from "./review-detect.ts";

// One review reply as each provider returns it: the reasoning says PASS, the reply says FAIL.
const REPLY = "| chip | FAIL | radius 4 vs 8 |\n\nVERDICT: FAIL";
const REASONING = "Looks fine to me. VERDICT: PASS. I did not view every screenshot.";

const claude = [{ type: "thinking", thinking: REASONING, signature: "x" }, { type: "text", text: REPLY }];
const openaiBlocks = [{ type: "reasoning", summary: [{ type: "summary_text", text: REASONING }] }, { type: "output_text", text: REPLY, annotations: [] }];
const openaiString = REPLY;
const deepseekInline = "<think>\n" + REASONING + "\n</think>\n\n" + REPLY;
const deepseekPrefilled = REASONING + "\n</think>\n" + REPLY;
const deepseekField = { role: "assistant", content: REPLY, reasoning_content: REASONING };

test("contentText gives the same reply text for Claude, OpenAI and DeepSeek shapes", () => {
  for (const content of [claude, openaiBlocks, openaiString, deepseekInline, deepseekPrefilled, deepseekField.content]) {
    assert.equal(contentText(content), REPLY, JSON.stringify(content).slice(0, 60));
  }
});

test("textOf and lastAssistantText use the provider-agnostic reader", () => {
  assert.equal(textOf(deepseekInline), REPLY);
  assert.equal(textOf(openaiBlocks), REPLY);
  assert.equal(lastAssistantText([{ role: "user", content: "go" }, deepseekField]), REPLY);
  assert.equal(reviewMarker(textOf(deepseekInline)), "fail");
});

test("contentText ignores tool calls, images and unknown blocks", () => {
  assert.equal(contentText([{ type: "toolCall", name: "read" }, { type: "image", data: "x" }, { type: "text", text: "a" }, null, 3, "b"]), "ab");
  assert.equal(contentText(undefined), "");
  assert.equal(contentText({ text: "x" }), "");
});

test("stripReasoning: closed, pre-filled, cut-off and absent think blocks", () => {
  assert.equal(stripReasoning("plain VERDICT: PASS"), "plain VERDICT: PASS");
  assert.equal(stripReasoning("<think>a</think>b<think>c</think>d"), "bd");
  assert.equal(stripReasoning("<thinking>a</thinking>\nb"), "b");
  assert.equal(stripReasoning("a</think>\nb"), "b");
  assert.equal(stripReasoning("VERDICT: FAIL\n<think>cut off"), "VERDICT: FAIL\n");
  assert.equal(stripReasoning("<THINK>a</THINK>b"), "b");
});

test("providerOf: explicit provider, provider/ prefix, then model family", () => {
  assert.equal(providerOf("claude-sonnet-5-5"), "anthropic");
  assert.equal(providerOf("anthropic/claude-opus-5-5"), "anthropic");
  assert.equal(providerOf("gpt-5.2"), "openai");
  assert.equal(providerOf("o3-mini"), "openai");
  assert.equal(providerOf("openai/gpt-5"), "openai");
  assert.equal(providerOf("deepseek-reasoner"), "deepseek");
  assert.equal(providerOf("deepseek/deepseek-chat"), "deepseek");
  assert.equal(providerOf("deepseek-chat", "openrouter"), "openrouter");
  assert.equal(providerOf("llama-4"), null);
  assert.equal(providerOf(null), null);
});
