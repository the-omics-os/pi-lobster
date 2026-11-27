// Draws calls to Lobster's MCP tools (`lobster mcp --stdio`) as short rows in pi. The model still
// gets the reply's JSON unchanged; this only changes what the transcript shows.
//
// Lobster AI 1.3.2 and later put a one-line `headline` first in every reply. A reply without it (1.3.1
// and earlier, or an error line) falls through to the renderer the host would have used. The types
// below are the structural subset of pi's `ToolRenderers` this file needs, and `Lines` is its own component, so nothing here imports the
// host or its terminal UI library.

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

function wrap(text: string, width: number): string[] {
	const out: string[] = [];
	let line = "";
	let used = 0;
	for (const ch of text) {
		const w = cellsOf(ch.codePointAt(0)!);
		if (used + w > width && line) {
			out.push(line);
			line = "";
			used = 0;
		}
		line += ch;
		used += w;
	}
	out.push(line);
	return out;
}

// Arguments and replies come from a model and an engine: drop control characters (ANSI escapes, tabs,
// newlines) so they cannot move the cursor or break a one-line row.
const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/ {2,}/g, " ").trim();

class Lines implements Component {
	private readonly draw: (width: number) => string[];
	constructor(draw: (width: number) => string[]) {
		this.draw = draw;
	}
	render(width: number): string[] {
		return this.draw(Math.max(1, width));
	}
	invalidate(): void {}
}

const shortRun = (id: unknown) => (typeof id === "string" ? id.replace(/^(run_[0-9a-f]{8})[0-9a-f]+$/, "$1") : "");
const quoted = (text: unknown) => (typeof text === "string" && text ? `"${text}"` : "");
const shown = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));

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

function elapsed(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h${String(Math.floor(s / 60) % 60).padStart(2, "0")}m`;
}

/** The reply's JSON object when it carries a `headline`; undefined for older replies and error lines. */
export function headlined(result: ToolResult, isError: boolean): { headline: string; reply: Record<string, unknown> } | undefined {
	if (isError) return undefined;
	const text = result.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
	if (!text.startsWith("{")) return undefined;
	try {
		const reply = JSON.parse(text);
		return reply && typeof reply.headline === "string" ? { headline: oneLine(reply.headline), reply } : undefined;
	} catch {
		return undefined;
	}
}

class FallThrough extends Error {
	constructor() {
		super("No Lobster headline: the host draws this result as text.");
	}
}

function renderers(tool: string, downstream: ToolRenderers | undefined): ToolRenderers {
	return {
		renderShell: "default",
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
				const clock = running() && state.lobsterStarted !== undefined ? ` · ${elapsed(Date.now() - state.lobsterStarted)}` : "";
				const room = width - cells(MARK) - cells(tool) - cells(clock);
				if (room < 0) return [fit(`${MARK}${tool}`, width)];
				const middle = detail && room > 3 ? fit(` · ${detail}`, room) : "";
				return [`${MARK}${theme.fg("toolTitle", theme.bold(tool))}${theme.fg("toolOutput", middle)}${theme.fg("muted", clock)}`];
			});
		},
		renderResult(result, options, theme, context) {
			context.state.lobsterDone = true;
			const found = headlined(result, context.isError);
			if (!found) {
				if (downstream?.renderResult) return downstream.renderResult(result, options, theme, context);
				// Both hosts catch a throwing result renderer and draw the reply's text as they would without one.
				throw new FallThrough();
			}
			const colour = COLOURS[[...found.headline][0] ?? ""] ?? "toolOutput";
			// JSON.stringify escapes C0 controls but not DEL and C1 (U+0080–U+009F, which include a CSI).
			const full = JSON.stringify(found.reply, null, 2).replace(/[\u007f-\u009f]/g, " ").split("\n");
			return new Lines((width) => {
				const head = theme.fg(colour, fit(found.headline, width));
				if (!options.expanded) return [head];
				return [head, ...full.flatMap((line) => wrap(line, width)).map((line) => theme.fg("toolOutput", line))];
			});
		},
	};
}

/** Resolver for `pi.registerToolRenderer`: Lobster's tools get the short rows, every other tool keeps `next()`. */
export function lobsterRenderers(toolName: string, next: () => ToolRenderers | undefined): ToolRenderers | undefined {
	const tool = LOBSTER_TOOL.exec(toolName)?.[1];
	return tool ? renderers(tool, next()) : next();
}
