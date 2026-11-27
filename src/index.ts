import { lobsterRenderers } from "./render.ts";

// shortcut: the one method of pi's ExtensionAPI this package uses, so it installs without the host as a
// dependency. Upgrade to `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"` if it grows.
interface HostAPI {
	/** Absent in pi versions without tool-renderer resolvers; Lobster's rows then stay as the host draws them. */
	registerToolRenderer?(resolver: typeof lobsterRenderers): void;
}

export default function piLobster(pi: HostAPI): void {
	pi.registerToolRenderer?.(lobsterRenderers);
}
