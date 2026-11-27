// Prints the rows for the recorded replies: `node test/preview.ts [width] [expanded]`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lobsterRenderers } from "../src/render.ts";

const width = Number(process.argv[2] ?? 80);
const expanded = process.argv[3] === "expanded";
const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };
for (const name of ["with-headline", "lobster-1.3.0"]) {
	console.log(`== ${name} at ${width}${expanded ? ", expanded" : ""}`);
	const calls = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "replies", `${name}.json`), "utf8"));
	for (const call of calls) {
		const r = lobsterRenderers(call.tool, () => ({ renderResult: () => ({ render: () => ["(host's own row)"], invalidate() {} }) }))!;
		const ctx = { args: call.args, state: {}, executionStarted: false, isError: call.result.isError === true, invalidate() {} };
		const callRow = r.renderCall!(call.args, theme, ctx);
		const resultRow = r.renderResult!(call.result, { expanded, isPartial: false }, theme, ctx);
		for (const line of [...callRow.render(width), ...resultRow.render(width)]) console.log(`|${line}`);
	}
}
