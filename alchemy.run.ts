import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export const Website = Cloudflare.Website.StaticSite("Website", {
	name: "readit",
	command: "bun run build",
	outdir: "dist/client",
	main: "./worker/index.ts",
	compatibility: { date: "2025-04-20", flags: ["nodejs_compat"] },
});

export default Alchemy.Stack(
	"readit",
	{ providers: Cloudflare.providers(), state: Alchemy.localState() },
	Effect.gen(function* () {
		const website = yield* Website;
		return { url: website.url };
	}),
);
