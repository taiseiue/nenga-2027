import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
	worker: {
		name: "nenga-2027",
		compatibilityDate: "2026-12-17",
		entrypoint,
		exports: {
			// 同時参拝者をオーブとして見せるための WebSocket 中継
			Presence: exports.durableObject({ storage: "sqlite" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		env: {
			DB: bindings.d1({ name: "nenga-2027" }),
			// /admin is protected by Cloudflare Access; the Worker also verifies its JWT.
			// From Zero Trust > Access > Applications "nenga-2027 - Cloudflare Workers" (empty = /admin always 403).
			ACCESS_TEAM_DOMAIN: bindings.text("taiseiue.cloudflareaccess.com"),
			ACCESS_AUD: bindings.text("895c2f721caa02f9a7e35d748fb09b26e94250dbbdc2eb0f47c6e7ffecee3b29"),
			ADMIN_AUTH: bindings.text(mode === "development" || mode === "test" ? "off" : "access"),
		},
	},
}));
