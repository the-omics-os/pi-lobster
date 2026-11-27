// The one-line headline of a Lobster reply, for replies from Lobster AI 1.3.1 and earlier, which do
// not carry one. The same rules as the engine's lobster/cli_internal/mcp_headline.py, so a 1.3.1
// reply reads like a 1.3.2 one; test/fixtures/headlines.json holds the engine's own output to compare.

export const HEADLINE_MAX_CHARS = 120;

type Reply = Record<string, any>;

const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isObject = (x: unknown): x is Reply => typeof x === "object" && x !== null && !Array.isArray(x);
// Python's truthiness: empty lists and objects are false there, true in JavaScript.
const truthy = (x: unknown) =>
	Array.isArray(x) ? x.length > 0 : isObject(x) ? Object.keys(x).length > 0 : Boolean(x);
// Python's str() for the values a reply holds.
const pyStr = (x: unknown) =>
	x === null || x === undefined ? "None" : x === true ? "True" : x === false ? "False" : String(x);

/** `42s`, `4m12s` or `1h03m`; empty when `seconds` is not a number. */
export function elapsed(seconds: unknown): string {
	if (!isNumber(seconds)) return "";
	const s = Math.max(0, Math.trunc(seconds));
	const two = (n: number) => String(n).padStart(2, "0");
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m${two(s % 60)}s`;
	return `${Math.floor(s / 3600)}h${two(Math.floor((s % 3600) / 60))}m`;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function statusParts(reply: Reply): string[] {
	const status = reply.status;
	const took = elapsed(reply.elapsed_s);
	if (status === "running") {
		const phase = reply.phase;
		const parts = [`⏳ ${phase === "starting" || phase === "cancelling" ? phase : "running"}`];
		if (truthy(reply.step)) parts.push(pyStr(reply.step));
		if (Number.isInteger(reply.steps_done) && reply.steps_done) parts.push(count(reply.steps_done, "step"));
		if (isObject(reply.download) && truthy(reply.download.file)) parts.push(`↓ ${pyStr(reply.download.file)}`);
		return [...parts, took];
	}
	if (status === "needs_decision") {
		const decision = truthy(reply.decision) ? reply.decision : {};
		return ["? needs decision", "question" in decision ? pyStr(decision.question) : ""];
	}
	if (status === "completed") {
		const files = (Array.isArray(reply.files) ? reply.files : []).filter(isObject);
		const plots = Number.isInteger(reply.plots_total)
			? reply.plots_total
			: files.filter((f: Reply) => f.category === "plots").length;
		const warnings = truthy(reply.warnings) ? reply.warnings : [];
		const parts = ["✓ completed", took, count(files.length, "file")];
		if (plots) parts.push(count(plots, "plot"));
		if (warnings.length) parts.push(count(warnings.length, "warning"));
		return parts;
	}
	if (status === "failed") {
		const error = truthy(reply.error) ? reply.error : {};
		const why = truthy(error.code) ? error.code : truthy(reply.summary) ? reply.summary : "";
		return ["✗ failed", pyStr(why), took];
	}
	if (status === "cancelled") {
		return ["■ cancelled", truthy(reply.cancel_reason) ? pyStr(reply.cancel_reason) : "", took];
	}
	return [pyStr(status), took];
}

/** One line of at most HEADLINE_MAX_CHARS code points, without braces. `tool` is e.g. `lobster_run`. */
export function headlineOf(tool: string, reply: Reply): string {
	let parts: string[];
	if ("status" in reply) parts = statusParts(reply);
	else if (reply.outcome === "answered") parts = [`↳ answered (${pyStr(reply.source)})`];
	else if ("outcome" in reply) parts = [`■ cancel · ${pyStr(reply.outcome)}`];
	else parts = [`ℹ ${tool.replace(/^lobster_/, "")}`];
	const text = parts
		.filter((p) => p)
		.join(" · ")
		.replace(/\{/g, "(")
		.replace(/\}/g, ")")
		.split(/\s+/)
		.filter((w) => w)
		.join(" ");
	const points = Array.from(text);
	return points.length > HEADLINE_MAX_CHARS ? points.slice(0, HEADLINE_MAX_CHARS - 1).join("") + "…" : text;
}
