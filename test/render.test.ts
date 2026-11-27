import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, mock } from "node:test";
import { cells, lobsterRenderers, type RenderContext, type ToolRenderers, type ToolResult } from "../src/render.ts";

// Replies recorded from `lobster mcp --stdio` on the replay model (plan gate → answer → completed), local
// paths replaced: from a build with `headline` first, and from the released 1.3.0, which has none.
type Recorded = { tool: string; args: Record<string, unknown>; result: ToolResult & { isError?: boolean } };
const recorded = (name: string): Recorded[] =>
	JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "replies", `${name}.json`), "utf8"));
const NEW = recorded("with-headline");
const OLD = recorded("lobster-1.3.0");
const text = (reply: object): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(reply) }] });
// The two statuses the replay run does not reach, with the engine's headline strings.
const FAILED = text({ headline: "✗ failed · provider_key_rejected", status: "failed", run_id: "run_0123456789abcdef", error: { code: "provider_key_rejected" } });
const CANCELLED = text({ headline: "■ cancelled · cancel", status: "cancelled", run_id: "run_0123456789abcdef" });

const plain = { fg: (_c: string, t: string) => t, bold: (t: string) => t };
const tagged = { fg: (c: string, t: string) => `<${c}>${t}</${c}>`, bold: (t: string) => t };
const strip = (s: string) => s.replace(/<\/?[a-zA-Z]+>/g, "");
const context = (over: Partial<RenderContext> = {}): RenderContext & { invalidations: number } => {
	const ctx = { args: {}, state: {}, executionStarted: false, isError: false, invalidations: 0, invalidate: () => { ctx.invalidations++; }, ...over };
	return ctx;
};
const renderersFor = (name: string, next?: ToolRenderers) => lobsterRenderers(name, () => next)!;

describe("tool names", () => {
	it("takes Lobster's tools as pi-mcp-adapter and pi's built-in MCP name them", () => {
		for (const name of ["lobster_run", "lobster_lobster_wait", "mcp__lobster__lobster_answer", "lobster_overview", "lobster_docs"]) {
			assert.equal(renderersFor(name).renderShell, "default", name);
		}
	});
	it("returns next() untouched for every other tool", () => {
		const theirs: ToolRenderers = {};
		for (const name of ["bash", "lobster_frobnicate", "mcp__other__lobster_run", "lobster_run_x", "xlobster_run"]) {
			assert.equal(lobsterRenderers(name, () => theirs), theirs, name);
		}
	});
});

describe("rows at widths 80 and 40", () => {
	for (const width of [80, 40]) {
		it(`every recorded call is one line that fits ${width} cells`, () => {
			for (const call of NEW) {
				const tool = call.tool.replace("lobster_", "");
				const lines = renderersFor(call.tool).renderCall!(call.args, plain, context({ args: call.args })).render(width);
				assert.equal(lines.length, 1, call.tool);
				assert.ok(cells(lines[0]) <= width, `${call.tool}: ${lines[0]}`);
				assert.ok(lines[0].startsWith(`🦞 ${tool}`), lines[0]);
			}
		});

		it(`every recorded reply collapses to its headline within ${width} cells, expands to the full JSON`, () => {
			for (const call of NEW.filter((c) => !c.result.isError)) {
				const reply = JSON.parse(call.result.content[0].text!);
				const r = renderersFor(call.tool);
				const [line, ...rest] = r.renderResult!(call.result, { expanded: false, isPartial: false }, plain, context()).render(width);
				assert.deepEqual(rest, []);
				assert.ok(cells(line) <= width, line);
				assert.ok(reply.headline.startsWith(line.replace(/…$/, "")), `${line} vs ${reply.headline}`);

				const open = r.renderResult!(call.result, { expanded: true, isPartial: false }, plain, context()).render(width);
				assert.equal(open[0], line);
				for (const l of open) assert.ok(cells(l) <= width, l);
				assert.equal(open.slice(1).join(""), JSON.stringify(reply, null, 2).replace(/\n/g, ""));
			}
		});
	}

	it("shows the question, the run and the answer", () => {
		const call = (tool: string, args: object) => renderersFor(`lobster_${tool}`).renderCall!(args, plain, context()).render(200)[0];
		assert.equal(call("run", { question: "Run QC" }), '🦞 run · "Run QC"');
		assert.equal(call("wait", { run_id: "run_15b77a398cb642f68327f02c1c49d166" }), "🦞 wait · run_15b77a39");
		assert.equal(call("wait", { run_id: "run_15b77a398cb642f68327f02c1c49d166", timeout_s: 50 }), "🦞 wait · run_15b77a39 · ≤50s");
		assert.equal(call("answer", { answer: "Go ahead", source: "human" }), "🦞 answer · Go ahead (human)");
		assert.equal(call("answer", { answer: { selected: ["a"] } }), '🦞 answer · {"selected":["a"]}');
		assert.equal(call("continue", { instruction: "Now cluster" }), '🦞 continue · "Now cluster"');
		assert.equal(call("docs", { query: "mcp" }), '🦞 docs · "mcp"');
		assert.equal(call("overview", {}), "🦞 overview");
	});

	it("keeps control characters and wide text out of the row", () => {
		const question = "Run \u001b[31mQC\u001b[0m\non 数据集 🧬🧬🧬 with\ttabs \u009b2J and a long tail of words";
		for (const width of [80, 40, 12, 3]) {
			const [line] = renderersFor("lobster_run").renderCall!({ question }, plain, context()).render(width);
			assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f]/);
			assert.ok(cells(line) <= width, `${width}: ${line}`);
		}
		const sneaky = text({ headline: "✓ done\u001b]0;title\u0007", status: "completed", note: "a\u009bb" });
		const lines = renderersFor("lobster_wait").renderResult!(sneaky, { expanded: true, isPartial: false }, plain, context()).render(80);
		for (const l of lines) assert.doesNotMatch(l, /[\u0000-\u001f\u007f-\u009f]/);
	});

	it("counts cells like a terminal, never too few", () => {
		assert.equal(cells("🦞 run"), 6);
		assert.equal(cells("⏳ x"), 4);
		assert.equal(cells("✓ x"), 3);
		assert.equal(cells("数据"), 4);
		assert.equal(cells("é"), 1);
	});
});

describe("status colours", () => {
	const colourOf = (result: ToolResult) => {
		const [line] = renderersFor("lobster_wait").renderResult!(result, { expanded: false, isPartial: false }, tagged, context()).render(80);
		return /^<([a-zA-Z]+)>/.exec(line)?.[1];
	};
	const byHeadline = (start: string) => NEW.find((c) => c.result.content[0].text!.startsWith(`{"headline": "${start}`))!.result;
	it("colours each status", () => {
		assert.equal(colourOf(byHeadline("⏳")), "accent");
		assert.equal(colourOf(byHeadline("?")), "warning");
		assert.equal(colourOf(byHeadline("↳")), "success");
		assert.equal(colourOf(byHeadline("✓")), "success");
		assert.equal(colourOf(byHeadline("ℹ")), "muted");
		assert.equal(colourOf(FAILED), "error");
		assert.equal(colourOf(CANCELLED), "muted");
	});
	it("fits failed and cancelled at 40 cells", () => {
		for (const result of [FAILED, CANCELLED]) {
			const [line] = renderersFor("lobster_status").renderResult!(result, { expanded: false, isPartial: false }, tagged, context()).render(40);
			assert.ok(cells(strip(line)) <= 40);
		}
	});
});

describe("fall-through", () => {
	it("hands a 1.3.0 reply and an error line to the renderer the host would use", () => {
		const seen: ToolResult[] = [];
		const theirs: ToolRenderers = { renderResult: (result) => { seen.push(result); return { render: () => ["theirs"], invalidate() {} }; } };
		for (const call of OLD) {
			const ctx = context({ isError: call.result.isError === true });
			const lines = renderersFor(call.tool, theirs).renderResult!(call.result, { expanded: false, isPartial: false }, plain, ctx).render(40);
			assert.deepEqual(lines, ["theirs"], call.tool);
		}
		const error = NEW.find((c) => c.result.isError)!;
		renderersFor(error.tool, theirs).renderResult!(error.result, { expanded: false, isPartial: false }, plain, context({ isError: true }));
		assert.equal(seen.length, OLD.length + 1);
	});
	it("throws when nothing is downstream, so the host draws the text itself", () => {
		const reply = OLD.find((c) => c.tool === "lobster_wait")!.result;
		assert.throws(() => renderersFor("lobster_wait").renderResult!(reply, { expanded: false, isPartial: false }, plain, context()), /host draws/);
	});
	it("draws the 1.3.0 call row too: the arguments did not change", () => {
		const call = OLD.find((c) => c.tool === "lobster_run")!;
		const [line] = renderersFor(call.tool).renderCall!(call.args, plain, context()).render(40);
		assert.ok(line.startsWith('🦞 run · "Run QC'), line);
	});
});

describe("elapsed time", () => {
	it("ticks once a second while the call runs and stops at the result", () => {
		mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 });
		try {
			const r = renderersFor("lobster_wait");
			const ctx = context({ executionStarted: true, args: { run_id: "run_15b77a398cb642f68327f02c1c49d166" } });
			const row = r.renderCall!(ctx.args, plain, ctx);
			assert.equal(row.render(80)[0], "🦞 wait · run_15b77a39 · 0s");
			mock.timers.tick(3000);
			assert.equal(ctx.invalidations, 3);
			assert.equal(row.render(80)[0], "🦞 wait · run_15b77a39 · 3s");
			mock.timers.tick(62_000);
			assert.equal(row.render(80)[0], "🦞 wait · run_15b77a39 · 1m05s");

			// As the host does on the result: the call row first, then the result, then both draw.
			const last = r.renderCall!(ctx.args, plain, ctx);
			r.renderResult!(NEW.at(-2)!.result, { expanded: false, isPartial: false }, plain, ctx);
			assert.equal(last.render(80)[0], "🦞 wait · run_15b77a39");
			assert.equal(row.render(80)[0], "🦞 wait · run_15b77a39");
			const before = ctx.invalidations;
			mock.timers.tick(5000);
			assert.equal(ctx.invalidations, before);
			assert.equal(ctx.state.lobsterTimer, undefined);
		} finally {
			mock.timers.reset();
		}
	});
	it("does not tick for a row drawn from history", () => {
		const ctx = context({ executionStarted: false });
		const [line] = renderersFor("lobster_status").renderCall!({ run_id: "run_1" }, plain, ctx).render(80);
		assert.equal(line, "🦞 status · run_1");
		assert.equal(ctx.state.lobsterTimer, undefined);
	});
});
