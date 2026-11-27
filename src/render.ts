// Draws calls to Lobster's MCP tools (`lobster mcp --stdio`) as short rows in pi. The model still
// gets the reply's JSON unchanged; this only changes what the transcript shows.
//
// Each call is one line, `🦞 wait · run_1ceb · ✓ completed · 4m12s · 2 files`; a decision adds its question
// below, and Ctrl+O opens the reply as labelled lines, never as JSON. Lobster AI 1.3.2 and later put that
// status line first in every reply (`headline`); for 1.3.1 and earlier, headline.ts builds the same line.
// An error line falls through to the renderer the host would have used. The types below are the
// structural subset of pi's `ToolRenderers` this file needs, and `Lines` is its own component, so nothing
// here imports the host or its terminal UI library.

import { elapsed, headlineOf } from "./headline.ts";

export interface Theme {
	fg(color: string, text: string): string;
	bold(text: string): string;
}
export interface Component {
	render(width: number): string[];
	invalidate(): void;
}
export interface ToolResult {
	content: { type: string; text?: string }[];
	details?: unknown;
}
export interface RenderOptions {
	expanded: boolean;
	isPartial: boolean;
}
export interface RenderContext {
	args: unknown;
	state: any;
	invalidate(): void;
	executionStarted: boolean;
	isError: boolean;
	durationMs?: number;
}
export interface ToolRenderers {
	renderShell?: "default" | "self";
	renderCall?: (args: any, theme: Theme, context: RenderContext) => Component;
	renderResult?: (result: ToolResult, options: RenderOptions, theme: Theme, context: RenderContext) => Component;
}

/** Lobster's tools as pi-mcp-adapter (`lobster_run`, or `lobster_lobster_run` with the server prefix) and pi's built-in MCP (`mcp__lobster__lobster_run`) name them. */
export const LOBSTER_TOOL = /^(?:mcp__lobster__|lobster_)?lobster_(overview|run|status|wait|answer|cancel|continue|inspect|docs)$/;

const MARK = "🦞 ";
const TICK_MS = 1000;
// The headline's first glyph is its status (see the engine's mcp_headline.py).
const COLOURS: Record<string, string> = { "⏳": "accent", "?": "warning", "✓": "success", "↳": "success", "✗": "error", "■": "muted", "ℹ": "muted" };

// Terminal cells per code point. When unsure it says 2, never too few: a line drawn wider than the
// width the host gave breaks the row, a line one cell short does not.
const WIDE: [number, number][] = [
	[0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
	[0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
	[0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
	[0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
	[0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
	[0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0xa4cf],
	[0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f000, 0x3fffd],
];
const ZERO: [number, number][] = [[0x0300, 0x036f], [0x1ab0, 0x1aff], [0x200b, 0x200f], [0x20d0, 0x20ff], [0x2060, 0x2064]];
const within = (cp: number, ranges: [number, number][]) => ranges.some(([a, b]) => cp >= a && cp <= b);
const cellsOf = (cp: number) => (within(cp, ZERO) ? 0 : within(cp, WIDE) ? 2 : 1);

export function cells(text: string): number {
	let n = 0;
	for (const ch of text) n += cellsOf(ch.codePointAt(0)!);
	return n;
}

/** `text` cut to `width` cells, ending in "…" when cut. */
export function fit(text: string, width: number): string {
	if (cells(text) <= width) return text;
	let out = "";
	let used = 0;
	for (const ch of text) {
		const w = cellsOf(ch.codePointAt(0)!);
		if (used + w + 1 > width) break;
		out += ch;
		used += w;
	}
	return width > 0 ? `${out}…` : "";
}

/** Lines of at most `width` cells, broken between words; a word wider than a line is broken inside. */
function wrap(text: string, width: number): string[] {
	const out: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		const next = line ? `${line} ${word}` : word;
		if (cells(next) <= width) {
			line = next;
			continue;
		}
		if (line) out.push(line);
		line = "";
		for (const ch of word) {
			if (cells(line) + cellsOf(ch.codePointAt(0)!) > width && line) {
				out.push(line);
				line = "";
			}
			line += ch;
		}
	}
	out.push(line);
	return out;
}

// Arguments and replies come from a model and an engine: drop control characters (ANSI escapes, tabs,
// newlines) so they cannot move the cursor or break a one-line row.
const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/ {2,}/g, " ").trim();

const PAD = " ";

class Lines implements Component {
	private readonly draw: (width: number) => string[];
	constructor(draw: (width: number) => string[]) {
		this.draw = draw;
	}
	// One column of margin, as pi indents its own text: the rows draw their own shell (`renderShell: "self"`).
	render(width: number): string[] {
		return this.draw(Math.max(1, width - PAD.length)).map((line) => `${PAD}${line}`);
	}
	invalidate(): void {}
}

const shortRun = (id: unknown) => (typeof id === "string" ? id.replace(/^(run_[0-9a-f]{4})[0-9a-f]+$/, "$1") : "");
const quoted = (text: unknown) => (typeof text === "string" && text ? `"${text}"` : "");
const shown = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));
// Run IDs are for matching rows, not for reading: they stay muted.
const ID_TOOLS = new Set(["wait", "status", "cancel"]);

/** What a call is about, in one line: the question, the run, the answer. */
export function callDetail(tool: string, args: Record<string, unknown>): string {
	switch (tool) {
		case "run":
			return quoted(args.question);
		case "continue":
			return quoted(args.instruction);
		case "answer":
			return `${shown(args.answer)}${typeof args.source === "string" ? ` (${args.source})` : ""}`;
		case "wait":
			return `${shortRun(args.run_id)}${typeof args.timeout_s === "number" ? ` · ≤${args.timeout_s}s` : ""}`;
		case "status":
		case "cancel":
			return shortRun(args.run_id);
		case "inspect":
			return shown(args.path);
		case "docs":
			return shown(args.slug) || quoted(args.query);
		default:
			return "";
	}
}

type Reply = Record<string, any>;

/** The reply's JSON object; undefined for error lines and anything that is not one JSON object. */
export function parseReply(result: ToolResult, isError: boolean): Reply | undefined {
	if (isError) return undefined;
	const text = textOf(result);
	if (!text.trimStart().startsWith("{")) return undefined;
	try {
		const reply = JSON.parse(text);
		return reply && typeof reply === "object" && !Array.isArray(reply) ? reply : undefined;
	} catch {
		return undefined;
	}
}

/** What the result row says after the call: the reply's headline, or the same line built from a 1.3.1 reply. */
export function statusLine(tool: string, reply: Reply): string {
	if (reply.status === "needs_decision") return "? needs decision";
	if (tool === "overview") {
		const project = reply.project && typeof reply.project.name === "string" ? reply.project.name : "no project";
		const setup = [reply.provider, reply.model].filter((v) => typeof v === "string" && v);
		return ["ℹ", [project, ...setup].join(" · ")].join(" ");
	}
	return oneLine(typeof reply.headline === "string" ? reply.headline : headlineOf(`lobster_${tool}`, reply));
}

// The sheet Ctrl+O opens: the reply's fields as labelled lines, never braces. Fields that only the model
// needs to answer or poll are left out, and `result`, which is result.json, listed under files; the
// model still gets every field.
const HIDDEN = new Set(["headline", "status", "decision_id", "request_version", "answer_shapes", "fallback_prompt", "poll_after_s", "notes_chars", "question_recorded", "start_lines", "commands", "result"]);
const FIRST = ["summary", "question", "options", "error", "files", "warnings", "answer"];
const LAST = ["run_id", "output_dir", "result_path", "notebook_path"];
type Row = { depth: number; label: string; value: string };

const empty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && v !== null && !Object.keys(v).length);
const scalar = (v: unknown) => v === null || typeof v !== "object";
const size = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1000)} kB` : `${(n / 1e6).toFixed(1)} MB`);
const valueText = (key: string, v: unknown) =>
	key === "size_bytes" && typeof v === "number" ? size(v) : key === "elapsed_s" && typeof v === "number" ? elapsed(v) : String(v);
const labelOf = (key: string) => (key === "elapsed_s" ? "elapsed" : key.replace(/_/g, " "));
const ranked = (keys: string[]) =>
	[...keys].sort((a, b) => {
		const rank = (k: string) => (FIRST.includes(k) ? FIRST.indexOf(k) - 100 : LAST.includes(k) ? LAST.indexOf(k) + 100 : 0);
		return rank(a) - rank(b);
	});

/** One list item on one line: a file as `path  category · size`, anything else as its plain values. */
function itemText(item: unknown): string {
	if (scalar(item)) return String(item);
	if (Array.isArray(item)) return item.filter((v) => !empty(v)).map(itemText).join(" · ");
	const obj = item as Reply;
	if (typeof obj.path === "string") {
		const about = [obj.category, obj.format, typeof obj.size_bytes === "number" ? size(obj.size_bytes) : undefined];
		return [obj.path, ...about.filter((v) => typeof v === "string" && v)].join(" · ");
	}
	return Object.entries(obj)
		.filter(([k, v]) => !HIDDEN.has(k) && !empty(v))
		.map(([k, v]) => (scalar(v) ? `${labelOf(k)} ${valueText(k, v)}` : itemText(v)))
		.join(" · ");
}

function rows(obj: Reply, depth: number): Row[] {
	const out: Row[] = [];
	for (const key of ranked(Object.keys(obj))) {
		const v = obj[key];
		if (HIDDEN.has(key) || empty(v)) continue;
		const label = labelOf(key);
		if (scalar(v)) out.push({ depth, label, value: valueText(key, v) });
		else if (Array.isArray(v) && v.every(scalar)) out.push({ depth, label, value: v.map(String).join(" · ") });
		else if (Array.isArray(v)) {
			out.push({ depth, label, value: "" });
			for (const item of v) out.push({ depth: depth + 1, label: "·", value: itemText(item) });
		} else {
			out.push({ depth, label, value: "" });
			out.push(...rows(v, depth + 1));
		}
	}
	return out;
}

// Indentation gives way in a very narrow terminal: it never takes more than half the line.
const indent = (n: number, width: number) => (n <= width / 2 ? " ".repeat(n) : "");

/** Wrap one row under its label, continuation lines lined up with the value. */
function drawRow(row: Row, width: number, theme: Theme): string[] {
	const lead = indent(3 + 2 * row.depth, width);
	const label = oneLine(row.label);
	const value = oneLine(row.value);
	const start = `${lead}${label}  `;
	const room = width - cells(start);
	if (!value) return [theme.fg("muted", fit(`${lead}${label}`, width))];
	if (room < 12) {
		const deeper = indent(cells(lead) + 2, width);
		return [theme.fg("muted", fit(`${lead}${label}`, width)), ...wrap(value, Math.max(1, width - cells(deeper))).map((l) => `${deeper}${theme.fg("toolOutput", l)}`)];
	}
	const [first, ...more] = wrap(value, room);
	const pad = " ".repeat(cells(start));
	return [`${lead}${theme.fg("muted", label)}  ${theme.fg("toolOutput", first)}`, ...more.map((l) => `${pad}${theme.fg("toolOutput", l)}`)];
}

const DECISION_LINES = 3;
const HINT = " (Ctrl+O)";

/** The decision's question under the row, cut to three lines unless expanded. */
function questionLines(reply: Reply, width: number, expanded: boolean, theme: Theme): string[] {
	const question = oneLine(String(reply.decision?.question ?? ""));
	if (!question) return [];
	const lead = indent(3, width);
	const room = Math.max(1, width - cells(lead));
	let lines = wrap(question, room);
	if (expanded) return lines.map((l) => `${lead}${theme.fg("warning", l)}`);
	const cut = lines.length > DECISION_LINES;
	lines = lines.slice(0, DECISION_LINES);
	const last = lines.length - 1;
	// The hint shows when there is more to see; it never cuts a question that fits.
	let hint = cells(HINT) < room ? HINT : "";
	if (cut) lines[last] = fit(`${lines[last]}  `, room - cells(hint));
	else if (cells(lines[last]) + cells(hint) > room) hint = "";
	return lines.map((l, i) => `${lead}${theme.fg("warning", l)}${i === last ? theme.fg("muted", hint) : ""}`);
}

/** `🦞 tool · detail · status` in one line: the status gets room first, the detail what is left. */
function rowLine(tool: string, detail: string, status: string, statusColour: string, width: number, theme: Theme): string {
	const sep = " · ";
	const head = `${MARK}${tool}`;
	const statusRoom = width - cells(head) - cells(sep);
	if (statusRoom < 2) return fit(head, width);
	const said = fit(status, statusRoom);
	const room = width - cells(head) - cells(sep) - cells(said) - cells(sep);
	const middle = squeeze(detail, room);
	const detailColour = ID_TOOLS.has(tool) ? "muted" : "toolOutput";
	return `${MARK}${theme.fg("toolTitle", theme.bold(tool))}${middle ? theme.fg(detailColour, `${sep}${middle}`) : ""}${sep}${theme.fg(statusColour, said)}`;
}

/** The detail in `room` cells: whole, without its ` · ≤50s` tail, cut when 8 cells or more remain, or nothing. */
function squeeze(detail: string, room: number): string {
	if (cells(detail) <= room) return detail;
	const head = detail.split(" · ")[0];
	if (cells(head) <= room) return head;
	return room >= 8 ? fit(head, room) : "";
}

const textOf = (result: ToolResult) => result.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");

// Esc and the host's request timeout end the tool call, not the run: Lobster keeps working. pi says "MCP request
// aborted" / "Operation aborted" and "MCP request timed out after 60000ms"; pi-mcp-adapter passes on the MCP SDK's
// "This operation was aborted" and "MCP error -32001: Request timed out".
const ABORTED = /\b(request|operation was|operation) aborted\b/i;
const TIMED_OUT = /timed out|-32001/i;

/** The muted line for a wait or run that Esc or a timeout ended; undefined for every other error. */
export function stoppedLine(tool: string, text: string, durationMs: number | undefined): string | undefined {
	if (tool !== "wait" && tool !== "run") return undefined;
	// pi aborts before sending the request when Esc comes first: no run started.
	if (tool === "run" && text.trim() === "Operation aborted") return "■ not started";
	if (ABORTED.test(text)) return "■ stopped watching · Lobster keeps working · ask me to check or cancel";
	if (tool !== "wait" || !TIMED_OUT.test(text)) return undefined;
	const ms = Number(/after (\d+) ?ms/.exec(text)?.[1] ?? durationMs);
	return ["⏳ still running", elapsed(ms / 1000)].filter((p) => p).join(" · ");
}

class FallThrough extends Error {
	constructor() {
		super("Not a Lobster reply: the host draws this result as text.");
	}
}

function renderers(tool: string, downstream: ToolRenderers | undefined): ToolRenderers {
	return {
		// pi's default shell adds a padded box: three empty lines around a one-line row. A spacer is enough.
		renderShell: "self",
		renderCall(args, theme, context) {
			const state = context.state;
			// The row ticks once a second while the call runs; the result (or a later tick after it) stops it.
			// Hosts call renderCall before renderResult in the same update, so drawing decides, not this call.
			const running = () => context.executionStarted && !state.lobsterDone;
			if (running() && !state.lobsterTimer) {
				state.lobsterStarted ??= Date.now();
				const timer = setInterval(() => {
					if (state.lobsterDone) {
						clearInterval(timer);
						state.lobsterTimer = undefined;
					} else context.invalidate();
				}, TICK_MS);
				timer.unref?.();
				state.lobsterTimer = timer;
			}
			const detail = oneLine(callDetail(tool, (args ?? {}) as Record<string, unknown>));
			return new Lines((width) => {
				// Once the result row draws the call and its outcome in one line, this row draws nothing.
				if (state.lobsterMerged) return [];
				const clock = running() && state.lobsterStarted !== undefined ? ` · ⏳ ${elapsed((Date.now() - state.lobsterStarted) / 1000)}` : "";
				const room = width - cells(MARK) - cells(tool) - cells(clock);
				if (room < 0) return [fit(`${MARK}${tool}`, width)];
				const kept = squeeze(detail, room - 3);
				const middle = kept ? ` · ${kept}` : "";
				const detailColour = ID_TOOLS.has(tool) ? "muted" : "toolOutput";
				return [`${MARK}${theme.fg("toolTitle", theme.bold(tool))}${theme.fg(detailColour, middle)}${theme.fg("accent", clock)}`];
			});
		},
		renderResult(result, options, theme, context) {
			const state = context.state;
			if (options.isPartial) return new Lines(() => []);
			state.lobsterDone = true;
			const args = (context.args ?? {}) as Record<string, unknown>;
			const detail = oneLine(tool === "answer" ? shown(args.answer) : callDetail(tool, args));
			const stopped = context.isError ? stoppedLine(tool, textOf(result), context.durationMs) : undefined;
			if (stopped) {
				state.lobsterMerged = true;
				return new Lines((width) => [rowLine(tool, detail, stopped, "muted", width, theme)]);
			}
			const reply = parseReply(result, context.isError);
			if (!reply) {
				state.lobsterMerged = false;
				if (downstream?.renderResult) return downstream.renderResult(result, options, theme, context);
				// Both hosts catch a throwing result renderer and draw the reply's text as they would without one.
				throw new FallThrough();
			}
			state.lobsterMerged = true;
			const status = statusLine(tool, reply);
			// The question is drawn under the row, so the sheet leaves it out.
			const sheet = reply.decision?.question ? { ...reply, decision: { ...reply.decision, question: undefined } } : reply;
			const colour = COLOURS[[...status][0] ?? ""] ?? "toolOutput";
			return new Lines((width) => {
				const lines = [rowLine(tool, detail, status, colour, width, theme), ...questionLines(reply, width, options.expanded, theme)];
				if (!options.expanded) return lines;
				return [...lines, ...rows(sheet, 0).flatMap((row) => drawRow(row, width, theme))];
			});
		},
	};
}

/** Resolver for `pi.registerToolRenderer`: Lobster's tools get the short rows, every other tool keeps `next()`. */
export function lobsterRenderers(toolName: string, next: () => ToolRenderers | undefined): ToolRenderers | undefined {
	const tool = LOBSTER_TOOL.exec(toolName)?.[1];
	return tool ? renderers(tool, next()) : next();
}
