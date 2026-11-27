import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { elapsed, headlineOf } from "../src/headline.ts";

// Reply payloads and the headline the engine's mcp_headline.py gave each, written by running the
// engine over the payloads of its tests/unit/mcp/test_headline.py plus edge cases.
type Pair = { kind: string; tool: string; reply: Record<string, unknown>; headline: string };
const PAIRS: Pair[] = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "headlines.json"), "utf8"));

describe("headline for replies without one", () => {
	it("matches the engine's headline for every recorded payload", () => {
		for (const pair of PAIRS) assert.equal(headlineOf(pair.tool, pair.reply), pair.headline, pair.kind);
	});

	it("covers every status and reply shape the engine reports", () => {
		const kinds = new Set(PAIRS.map((p) => p.kind));
		for (const kind of ["starting", "running", "cancelling", "timed_out", "needs_decision", "completed", "failed", "cancelled", "answered", "cancel", "other"]) {
			assert.ok(kinds.has(kind), kind);
		}
		const tools = new Set(PAIRS.filter((p) => p.kind === "other").map((p) => p.tool));
		for (const tool of ["lobster_overview", "lobster_docs"]) assert.ok(tools.has(tool), tool);
		const completed = PAIRS.find((p) => p.kind === "completed")!.headline;
		for (const part of ["file", "plot", "warning"]) assert.ok(completed.includes(part), completed);
	});

	it("reads seconds, minutes and hours like the engine", () => {
		assert.deepEqual([elapsed(42), elapsed(252), elapsed(3780), elapsed(-3), elapsed("5"), elapsed(true)], ["42s", "4m12s", "1h03m", "0s", "", ""]);
	});
});
