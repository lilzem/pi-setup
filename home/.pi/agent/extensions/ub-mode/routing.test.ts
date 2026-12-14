import { test } from "node:test";
import assert from "node:assert/strict";
import { routingFor } from "./routing.ts";

test("the top-level session gets the dispatch decision tree", () => {
	const routing = routingFor({});
	assert.match(routing.systemPrompt, /dispatch `scout`/);
	assert.match(routing.crapHint, /dispatch `worker`/);
	assert.match(routing.dedupeHint, /dispatch `worker` to dedupe/);
});

test("a subagent child gets gate rules without dispatch routing", () => {
	const routing = routingFor({ PI_SUBAGENT_BUDGET: "{}" });
	assert.doesNotMatch(routing.systemPrompt, /dispatch/);
	assert.doesNotMatch(routing.crapHint, /dispatch/);
	assert.match(routing.systemPrompt, /HARD-ENFORCED at git commit/);
	assert.match(routing.crapHint, /split or test it yourself/);
	assert.match(routing.dedupeHint, /dedupe it yourself/);
});
