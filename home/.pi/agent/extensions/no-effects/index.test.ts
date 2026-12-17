import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import noEffectsExtension from "./index.ts";

type Handler = (event: any, ctx: any) => Promise<any>;

function assertRouting(text: string) {
	for (const name of ["@cfinity/react-compose", ".onUnmount(", "observable-hooks", "useObservable", "useSubscription", "useSubscriptionEffectV2", "RxJS pipelines", "event handlers", "nearby code", "ask the user"]) {
		assert.ok(text.includes(name), name);
	}
}

function load(cwd = process.cwd()) {
	const handlers = new Map<string, Handler>();
	const notes: string[] = [];
	noEffectsExtension({ on: (name: string, handler: Handler) => handlers.set(name, handler) } as any);
	const ctx = { hasUI: true, cwd, ui: { notify: (message: string) => notes.push(message) } };
	return {
		notes,
		start: () => handlers.get("before_agent_start")!({ systemPrompt: "BASE" }, ctx),
		write: (file: string, content: string) => handlers.get("tool_call")!({ toolName: "write", input: { path: file, content } }, ctx),
		edit: (file: string, edits: Array<{ oldText: string; newText: string }>) =>
			handlers.get("tool_call")!({ toolName: "edit", input: { path: file, edits } }, ctx),
	};
}

test("adds the rules to the system prompt", async () => {
	const result = await load().start();
	assert.match(result.systemPrompt, /^BASE/);
	assert.match(result.systemPrompt, /## useEffect and subscribe/);
	assert.match(result.systemPrompt, /useSubscriptionEffectV2/);
	assert.match(result.systemPrompt, /inside a class/);
	assert.match(result.systemPrompt, /useSyncExternalStore or any other hook/);
	assertRouting(result.systemPrompt);
});

test("blocks a plain useEffect call", async () => {
	const ext = load();
	const result = await ext.write("a.tsx", "useEffect(() => {}, []);\n");
	assert.equal(result.block, true);
	assert.match(result.reason, /Do not add React useEffect/);
	assert.match(result.reason, /@cfinity\/react-compose/);
	assertRouting(result.reason);
	assert.deepEqual(ext.notes, ["Blocked useEffect in a.tsx"]);
});

test("blocks React.useEffect, generics and imports", async () => {
	const ext = load();
	assert.equal((await ext.write("a.jsx", "React.useEffect(() => {});"))?.block, true);
	assert.equal((await ext.write("a.ts", "useEffect<void>(() => {});"))?.block, true);
	assert.equal((await ext.write("a.mjs", 'import { useState, useEffect } from "react";'))?.block, true);
	assert.equal((await ext.write("a.cjs", 'import React, { useEffect as fx } from "react";'))?.block, true);
});

test("allows useEffect inside strings and comments", async () => {
	const ext = load();
	assert.equal(await ext.write("a.ts", 'const s = "useEffect(() => {})";\nconst t = ' + "\u0060React.useEffect(x)\u0060" + ";"), undefined);
	assert.equal(await ext.write("a.ts", "const a = 1;\n/* useEffect( */"), undefined);
});

test("allows similar hook names", async () => {
	const ext = load();
	assert.equal(await ext.write("a.tsx", "useSubscriptionEffectV2(() => {}, []);"), undefined);
	assert.equal(await ext.write("a.tsx", "useLayoutEffect(() => {}, []);"), undefined);
	assert.equal(await ext.write("a.tsx", "myuseEffect(); useEffectOnce(); const x = useEffects;"), undefined);
});

test("ignores non-script files", async () => {
	assert.equal(await load().write("a.py", "useEffect(x)\nclass A:\n  def f(self): s.subscribe(x)"), undefined);
	assert.equal(await load().write("a.md", "useEffect(() => {})"), undefined);
});

test("blocks useEffect added by edit newText, not one already in oldText", async () => {
	const ext = load();
	const added = await ext.edit("a.tsx", [{ oldText: "const a = 1;", newText: "const a = 1;\nuseEffect(() => {});" }]);
	assert.equal(added?.block, true);
	const kept = await ext.edit("a.tsx", [{ oldText: "useEffect(() => {}, [a]);", newText: "useEffect(() => {}, [a, b]);" }]);
	assert.equal(kept, undefined);
});

test("blocks .subscribe inside a class body on write", async () => {
	const ext = load();
	const result = await ext.write("store.ts", "export class Store {\n  init() {\n    this.source$.subscribe((v) => this.set(v));\n  }\n}\n");
	assert.equal(result.block, true);
	assert.match(result.reason, /Do not call \.subscribe\(\) inside a class/);
	assertRouting(result.reason);
	assert.deepEqual(ext.notes, ["Blocked .subscribe() inside a class in store.ts"]);
});

test("allows .subscribe in a plain function outside any class", async () => {
	const content = "class A {\n  x = 1;\n}\nfunction listen() {\n  source$.subscribe(console.log);\n}\n";
	assert.equal(await load().write("a.ts", content), undefined);
});

test("allows subscribe inside a string", async () => {
	assert.equal(await load().write("a.ts", 'class A {\n  label = "stream.subscribe(x)";\n}\n'), undefined);
});

test("blocks an edit that adds .subscribe inside a class in the file on disk", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-effects-"));
	fs.writeFileSync(
		path.join(dir, "svc.ts"),
		"export class Svc {\n  start() {\n    this.ready = true;\n  }\n}\n\nexport function free() {\n  return 1;\n}\n",
	);
	const ext = load(dir);
	const inClass = await ext.edit("svc.ts", [{ oldText: "this.ready = true;", newText: "this.ready = true;\n    this.s$.subscribe(this.on);" }]);
	assert.equal(inClass?.block, true);
	const outside = await ext.edit("svc.ts", [{ oldText: "return 1;", newText: "s$.subscribe(log);\n  return 1;" }]);
	assert.equal(outside, undefined);
});

test("edit without locatable context blocks only when the file has a class", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-effects-"));
	fs.writeFileSync(path.join(dir, "withClass.ts"), "class A {}\n");
	fs.writeFileSync(path.join(dir, "plain.ts"), "export const a = 1;\n");
	const ext = load(dir);
	assert.equal((await ext.edit("withClass.ts", [{ oldText: "missing", newText: "s$.subscribe(f);" }]))?.block, true);
	assert.equal(await ext.edit("plain.ts", [{ oldText: "missing", newText: "s$.subscribe(f);" }]), undefined);
});

test("blocks useSyncExternalStore as a mount-effect workaround", async () => {
	const ext = load();
	const result = await ext.write("a.tsx", "useSyncExternalStore(subscribe, () => null);\n");
	assert.equal(result.block, true);
	assert.match(result.reason, /useSyncExternalStore or any other hook, such as useLayoutEffect, useInsertionEffect, useMemo or useState initializers, as a workaround/);
	assertRouting(result.reason);
	assert.deepEqual(ext.notes, ["Blocked useSyncExternalStore in a.tsx"]);
	assert.equal((await ext.write("a.ts", "React.useSyncExternalStore(s, g);"))?.block, true);
	assert.equal((await ext.write("a.ts", 'import { useSyncExternalStore } from "react";'))?.block, true);
	assert.equal((await ext.edit("a.tsx", [{ oldText: "const a = 1;", newText: "const a = useSyncExternalStore(s, g);" }]))?.block, true);
});

test("allows useSyncExternalStore in strings and edits that keep an existing one", async () => {
	const ext = load();
	assert.equal(await ext.write("a.ts", 'const s = "useSyncExternalStore(sub, get)";'), undefined);
	const kept = await ext.edit("a.tsx", [{ oldText: "useSyncExternalStore(s, g)", newText: "useSyncExternalStore(s, g, g)" }]);
	assert.equal(kept, undefined);
	assert.equal(await ext.write("a.tsx", "useLayoutEffect(() => {}, []);"), undefined);
});
