import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
	worker: {
		name: "nenga-2027",
		compatibilityDate: "2026-12-17",
		entrypoint,
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		env: {
			DB: bindings.d1({ name: "nenga-2027" }),
			// /admin is protected by Cloudflare Access; the Worker also verifies its JWT.
			// Fill these in from Zero Trust > Access > Applications (empty = /admin always 403).
			ACCESS_TEAM_DOMAIN: bindings.text(""), // e.g. "yourteam.cloudflareaccess.com"
			ACCESS_AUD: bindings.text(""), // Application Audience (AUD) Tag
			ADMIN_AUTH: bindings.text(mode === "development" || mode === "test" ? "off" : "access"),
		},
	},
}));
