import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, mock } from "node:test";
import { cells, lobsterRenderers, type RenderContext, type ToolRenderers, type ToolResult } from "../src/render.ts";

// Replies recorded from `lobster mcp --stdio` on the replay model (plan gate → answer → completed), local
// paths replaced: from a build with `headline` first, and from the released 1.3.0, which has none, like 1.3.1.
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
			assert.equal(renderersFor(name).renderShell, "self", name);
		}
	});
	it("returns next() untouched for every other tool", () => {
		const theirs: ToolRenderers = {};
		for (const name of ["bash", "lobster_frobnicate", "mcp__other__lobster_run", "lobster_run_x", "xlobster_run"]) {
			assert.equal(lobsterRenderers(name, () => theirs), theirs, name);
		}
	});
});

const collapsed = { expanded: false, isPartial: false };
const opened = { expanded: true, isPartial: false };
/** The rows a host draws for one finished call: the call row, then the result row. */
const drawn = (call: Recorded, width: number, options = collapsed, theme = plain) => {
	const r = renderersFor(call.tool);
	const ctx = context({ args: call.args, isError: call.result.isError === true });
	const callRow = r.renderCall!(call.args, theme, ctx);
	const resultRow = r.renderResult!(call.result, options, theme, ctx);
	return [...callRow.render(width), ...resultRow.render(width)];
};
const ok = (calls: Recorded[]) => calls.filter((c) => !c.result.isError);

describe("rows at widths 80 and 40", () => {
	for (const width of [80, 40]) {
		for (const [name, calls] of [["1.3.2", NEW], ["1.3.1", OLD]] as const) {
			it(`${name}: a finished call is one line, a decision at most 4, within ${width} cells and without braces`, () => {
				for (const call of ok(calls)) {
					const lines = drawn(call, width);
					const decision = call.result.content[0].text!.includes('"needs_decision"');
					assert.ok(decision ? lines.length <= 4 && lines.length >= 2 : lines.length === 1, `${call.tool}: ${lines.join(" / ")}`);
					assert.ok(lines[0].startsWith(` 🦞 ${call.tool.replace("lobster_", "")}`), lines[0]);
					for (const l of lines) {
						assert.ok(cells(l) <= width, `${width}: ${l}`);
						assert.doesNotMatch(l, /[{}]/, l);
					}
				}
			});

			it(`${name}: Ctrl+O opens a labelled sheet within ${width} cells, without braces`, () => {
				for (const call of ok(calls)) {
					const lines = drawn(call, width, opened);
					assert.equal(lines[0], drawn(call, width)[0]);
					assert.ok(lines.length > 1, call.tool);
					for (const l of lines) {
						assert.ok(cells(l) <= width, `${width}: ${l}`);
						assert.doesNotMatch(l, /[{}]/, l);
					}
				}
			});
		}
	}

	it("says the same for a 1.3.1 reply as the engine's headline says for 1.3.2", () => {
		const status = (call: Recorded) => drawn(call, 200)[0].split(" · ").slice(1).join(" · ").replace(/run_[0-9a-f]{4}/g, "run").replace(/\d+s/g, "Ns");
		for (const [i, call] of ok(NEW).entries()) assert.equal(status(ok(OLD)[i]), status(call), call.tool);
	});

	it("draws the call and its outcome in one line once the result is in", () => {
		const done = NEW.findLast((c) => c.tool === "lobster_wait")!;
		assert.deepEqual(drawn(done, 200), [" 🦞 wait · run_15b7 · ✓ completed · 43s · 2 files · 1 warning"]);
		const answer = NEW.find((c) => c.tool === "lobster_answer")!;
		assert.deepEqual(drawn(answer, 200), [" 🦞 answer · Go ahead · ↳ answered (human)"]);
	});

	it("gives the status the room first and drops the detail when it does not fit", () => {
		const done = NEW.findLast((c) => c.tool === "lobster_wait")!;
		assert.deepEqual(drawn(done, 40), [" 🦞 wait · ✓ completed · 43s · 2 files …"]);
		const timed = NEW.find((c) => c.tool === "lobster_wait")!;
		assert.deepEqual(drawn(timed, 40), [" 🦞 wait · run_15b7 · ⏳ running · 3s"]);
	});

	it("shows a decision's question below, cut to three lines and pointing at Ctrl+O", () => {
		const question = "Plan: " + "the data expert runs one more check on the loaded input before clustering. ".repeat(4) + "Go ahead?";
		const reply = text({ status: "needs_decision", run_id: "run_15b77a398cb642f68327f02c1c49d166", decision: { question, options: ["Go ahead", "Stop"] } });
		const call: Recorded = { tool: "lobster_wait", args: { run_id: "run_15b77a398cb642f68327f02c1c49d166" }, result: reply };
		const lines = drawn(call, 80);
		assert.equal(lines.length, 4);
		assert.equal(lines[0], " 🦞 wait · run_15b7 · ? needs decision");
		assert.ok(lines[3].endsWith("… (Ctrl+O)"), lines[3]);
		const sheet = drawn(call, 80, opened);
		assert.equal(sheet.filter((l) => l.startsWith("    ") && !l.startsWith("     ")).slice(0, 5).join(" ").replace(/ +/g, " ").includes("Go ahead?"), true);
		assert.ok(sheet.some((l) => /options +Go ahead · Stop/.test(l)), sheet.join("\n"));
	});

	it("lists files by path, category and size, and puts the run last", () => {
		const done = NEW.findLast((c) => c.tool === "lobster_wait")!;
		const sheet = drawn(done, 120, opened);
		assert.ok(sheet.includes("      ·  /work/out-cap-new/result.json · result · 4 kB"), sheet.join("\n"));
		assert.match(sheet[1], /^ {4}summary {2}The check gave 4\./);
		const run = sheet.findIndex((l) => /^ {4}run id {2}run_15b77a398cb642f68327f02c1c49d166$/.test(l));
		assert.ok(run > sheet.findIndex((l) => /^ {4}model source/.test(l)), "the run and its folders come last");
		assert.ok(sheet.slice(run).every((l) => /^ {4}(run id|result path|notebook path|output dir) /.test(l)), sheet.slice(run).join("\n"));
		assert.ok(!sheet.some((l) => /schema version|headline/.test(l)), "result.json and the headline stay out");
	});

	it("draws a reply shape it does not know as labelled lines too", () => {
		const odd = text({ status: "paused", nested: { list: [{ a: 1, b: [2, 3] }, [4, { c: "five" }]], empty: {} }, flag: false });
		const call: Recorded = { tool: "lobster_status", args: { run_id: "run_1" }, result: odd };
		const lines = drawn(call, 40, opened);
		assert.equal(lines[0], " 🦞 status · run_1 · paused");
		for (const l of lines) assert.doesNotMatch(l, /[{}[\]]/, l);
		assert.ok(lines.some((l) => l.includes("a 1 · 2 · 3")), lines.join("\n"));
	});

	it("shows the question, the run and the answer", () => {
		const call = (tool: string, args: object) => renderersFor(`lobster_${tool}`).renderCall!(args, plain, context()).render(200)[0];
		assert.equal(call("run", { question: "Run QC" }), ' 🦞 run · "Run QC"');
		assert.equal(call("wait", { run_id: "run_15b77a398cb642f68327f02c1c49d166" }), " 🦞 wait · run_15b7");
		assert.equal(call("wait", { run_id: "run_15b77a398cb642f68327f02c1c49d166", timeout_s: 50 }), " 🦞 wait · run_15b7 · ≤50s");
		assert.equal(call("answer", { answer: "Go ahead", source: "human" }), " 🦞 answer · Go ahead (human)");
		assert.equal(call("continue", { instruction: "Now cluster" }), ' 🦞 continue · "Now cluster"');
		assert.equal(call("docs", { query: "mcp" }), ' 🦞 docs · "mcp"');
		assert.equal(call("overview", {}), " 🦞 overview");
	});

	it("keeps control characters and wide text out of the row", () => {
		const question = "Run \u001b[31mQC\u001b[0m\non 数据集 🧬🧬🧬 with\ttabs \u009b2J and a long tail of words";
		for (const width of [80, 40, 12, 3]) {
			const [line] = renderersFor("lobster_run").renderCall!({ question }, plain, context()).render(width);
			assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f]/);
			assert.ok(cells(line) <= width, `${width}: ${line}`);
		}
		const sneaky = text({ headline: "✓ done\u001b]0;title\u0007", status: "completed", note: "a\u009bb", decision: { question: "q\u001b[2J" } });
		for (const width of [80, 12, 3]) {
			const lines = renderersFor("lobster_wait").renderResult!(sneaky, opened, plain, context()).render(width);
			for (const l of lines) {
				assert.doesNotMatch(l, /[\u0000-\u001f\u007f-\u009f]/);
				assert.ok(cells(l) <= width, `${width}: ${l}`);
			}
		}
	});

	it("counts cells like a terminal, never too few", () => {
		assert.equal(cells("🦞 run"), 6);
		assert.equal(cells("⏳ x"), 4);
		assert.equal(cells("✓ x"), 3);
		assert.equal(cells("数据"), 4);
		assert.equal(cells("é"), 1);
	});
});

describe("status colours", () => {
	// The colour of the status, the last coloured part of the row.
	const colourOf = (result: ToolResult) => {
		const [line] = renderersFor("lobster_wait").renderResult!(result, collapsed, tagged, context({ args: { run_id: "run_1" } })).render(80);
		return [...line.matchAll(/<([a-zA-Z]+)>/g)].at(-1)?.[1];
	};
	const byHeadline = (start: string) => NEW.find((c) => c.result.content[0].text!.startsWith(`{"headline": "${start}`))!.result;
	it("colours each status and mutes the run", () => {
		assert.equal(colourOf(byHeadline("⏳")), "accent");
		assert.equal(colourOf(byHeadline("?")), "warning");
		assert.equal(colourOf(byHeadline("↳")), "success");
		assert.equal(colourOf(byHeadline("✓")), "success");
		assert.equal(colourOf(byHeadline("ℹ")), "muted");
		assert.equal(colourOf(FAILED), "error");
		assert.equal(colourOf(CANCELLED), "muted");
		const [line] = renderersFor("lobster_wait").renderResult!(FAILED, collapsed, tagged, context({ args: { run_id: "run_15b77a398cb6" } })).render(80);
		assert.match(line, /<muted> · run_15b7<\/muted>/);
	});
	it("fits failed and cancelled at 40 cells", () => {
		for (const result of [FAILED, CANCELLED]) {
			const [line] = renderersFor("lobster_status").renderResult!(result, collapsed, tagged, context()).render(40);
			assert.ok(cells(strip(line)) <= 40);
		}
	});
});

describe("fall-through", () => {
	it("hands an error line to the renderer the host would use, and keeps the call row", () => {
		const seen: ToolResult[] = [];
		const theirs: ToolRenderers = { renderResult: (result) => { seen.push(result); return { render: () => ["theirs"], invalidate() {} }; } };
		const error = NEW.find((c) => c.result.isError)!;
		const ctx = context({ args: error.args, isError: true });
		const r = renderersFor(error.tool, theirs);
		const callRow = r.renderCall!(error.args, plain, ctx);
		assert.deepEqual(r.renderResult!(error.result, collapsed, plain, ctx).render(40), ["theirs"]);
		assert.deepEqual(callRow.render(40), [" 🦞 status · run_nope"]);
		assert.equal(seen.length, 1);
	});
	it("throws when nothing is downstream, so the host draws the text itself", () => {
		const error = NEW.find((c) => c.result.isError)!;
		assert.throws(() => renderersFor(error.tool).renderResult!(error.result, collapsed, plain, context({ isError: true })), /host draws/);
		const notJson: ToolResult = { content: [{ type: "text", text: "plain words" }] };
		assert.throws(() => renderersFor("lobster_wait").renderResult!(notJson, collapsed, plain, context()), /host draws/);
	});
});

describe("Esc and timeouts", () => {
	// The error results pi 1.6.1 makes: agent-loop's createErrorToolResult with the thrown message of pi-mcp's
	// McpAbortError / McpTimeoutError, or "Operation aborted" when Esc comes before the call is sent.
	// pi-mcp-adapter passes on the MCP SDK's messages.
	const error = (message: string): ToolResult => ({ content: [{ type: "text", text: message }] });
	const run = "run_15b77a398cb642f68327f02c1c49d166";
	const row = (tool: string, message: string, args: object = { run_id: run }, durationMs?: number) => {
		const ctx = context({ args, isError: true, durationMs });
		const r = renderersFor(`lobster_${tool}`);
		const callRow = r.renderCall!(args, tagged, ctx);
		const lines = r.renderResult!(error(message), collapsed, tagged, ctx).render(100);
		return [...callRow.render(100), ...lines];
	};

	it("says Lobster keeps working when Esc stops a wait, muted", () => {
		for (const message of ["MCP request aborted", "Operation aborted", "AbortError: This operation was aborted"]) {
			const lines = row("wait", message);
			assert.equal(lines.length, 1, message);
			assert.equal(strip(lines[0]), " 🦞 wait · run_15b7 · ■ stopped watching · Lobster keeps working · ask me to check or cancel");
			assert.match(lines[0], /<muted>■ stopped watching/);
		}
	});

	it("tells a run stopped after it was sent from one never sent", () => {
		assert.match(strip(row("run", "MCP request aborted", { question: "Run QC" })[0]), /· "Run QC" · ■ stopped watching · Lobster keeps working/);
		assert.equal(strip(row("run", "Operation aborted", { question: "Run QC" })[0]), ' 🦞 run · "Run QC" · ■ not started');
	});

	it("shows a timed-out wait as still running, muted, not as an error", () => {
		const lines = row("wait", "MCP request timed out after 60000ms");
		assert.deepEqual(lines.map(strip), [" 🦞 wait · run_15b7 · ⏳ still running · 1m00s"]);
		assert.match(lines[0], /<muted>⏳ still running/);
		assert.equal(strip(row("wait", "MCP error -32001: Request timed out", { run_id: run }, 30_400)[0]), " 🦞 wait · run_15b7 · ⏳ still running · 30s");
	});

	it("keeps every other error with the host's renderer", () => {
		const seen: string[] = [];
		const theirs: ToolRenderers = { renderResult: (result) => { seen.push(result.content[0].text!); return { render: () => ["theirs"], invalidate() {} }; } };
		const cases: [string, string][] = [["wait", "Unknown run_id 'run_nope'"], ["run", "MCP request timed out after 60000ms"], ["status", "MCP request aborted"], ["wait", "MCP server \"lobster\" is shut down"]];
		for (const [tool, message] of cases) {
			const ctx = context({ args: { run_id: run }, isError: true });
			assert.deepEqual(renderersFor(`lobster_${tool}`, theirs).renderResult!(error(message), collapsed, plain, ctx).render(80), ["theirs"], message);
		}
		assert.equal(seen.length, cases.length);
	});
});

describe("elapsed time", () => {
	it("ticks once a second while the call runs, then the result row takes over", () => {
		mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 });
		try {
			const r = renderersFor("lobster_wait");
			const ctx = context({ executionStarted: true, args: { run_id: "run_15b77a398cb642f68327f02c1c49d166" } });
			const row = r.renderCall!(ctx.args, plain, ctx);
			assert.equal(row.render(80)[0], " 🦞 wait · run_15b7 · ⏳ 0s");
			mock.timers.tick(3000);
			assert.equal(ctx.invalidations, 3);
			assert.equal(row.render(80)[0], " 🦞 wait · run_15b7 · ⏳ 3s");
			mock.timers.tick(62_000);
			assert.equal(row.render(80)[0], " 🦞 wait · run_15b7 · ⏳ 1m05s");

			// As the host does on the result: the call row first, then the result, then both draw.
			const last = r.renderCall!(ctx.args, plain, ctx);
			const result = r.renderResult!(NEW.at(-2)!.result, collapsed, plain, ctx);
			assert.deepEqual(last.render(80), []);
			assert.deepEqual(row.render(80), []);
			assert.deepEqual(result.render(80), [" 🦞 wait · run_15b7 · ✓ completed · 43s · 2 files · 1 warning"]);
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
		assert.equal(line, " 🦞 status · run_1");
		assert.equal(ctx.state.lobsterTimer, undefined);
	});
	it("draws nothing for a partial result, so the ticking call row stays", () => {
		const ctx = context({ executionStarted: true, args: { run_id: "run_1" } });
		const r = renderersFor("lobster_wait");
		assert.deepEqual(r.renderResult!(text({ status: "running" }), { expanded: false, isPartial: true }, plain, ctx).render(80), []);
		assert.equal(ctx.state.lobsterDone, undefined);
		clearInterval(r.renderCall!(ctx.args, plain, ctx) && (ctx.state.lobsterTimer as NodeJS.Timeout));
	});
});
