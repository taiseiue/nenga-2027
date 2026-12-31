import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
	// taiseiue.jp のゾーンがあるアカウント（ログイン中のアカウントが複数あるため明示）
	accountId: "ff732382e7bbd30b3cb572bd1f9847b9",
	worker: {
		name: "nenga-2027",
		domains: ["nenga27.taiseiue.jp"],
		// 配布済みの workers.dev の御札URLも使えるよう残す（domains を書くと既定で無効になる）
		workersDev: true,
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
			// 御札なしの参拝者が新しく記帳できる回数（IPごと）。星・みくじ・絵馬の荒らし止め。
			GUEST_LIMIT: bindings.rateLimit({ namespace: "2027", simple: { limit: 3, period: 60 } }),
			ADMIN_AUTH: bindings.text(mode === "development" || mode === "test" ? "off" : "access"),
		},
	},
}));
