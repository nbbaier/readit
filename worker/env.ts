import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { Website } from "../alchemy.run.ts";

export type CloudflareEnv = Cloudflare.InferEnv<typeof Website>;

declare global {
	type Env = CloudflareEnv;
}

declare module "cloudflare:workers" {
	namespace Cloudflare {
		export interface Env extends CloudflareEnv {}
	}
}
