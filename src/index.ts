import { env, exports } from "cloudflare:workers";
import { verifyAccessJwt } from "./access.ts";
import { adminPage, ticketEditPage } from "./admin.ts";
import ticketHtml from "./ticket.html?raw";

export { Presence } from "./presence.ts";

export interface Lot {
	id: string;
	name: string;
	is_win: number;
	gift_url: string | null;
}
export interface Ticket {
	id: string;
	recipient: string;
	message: string;
	lot_id: string | null;
}

// Snowflake: 41bit ms since 2026-01-01 | 22bit random.
// ponytail: random low bits instead of worker-id+sequence; collision odds ~1/4M per same-ms pair, fine for 年賀状 volume.
const EPOCH = 1_767_225_600_000n;
export function snowflake(now = Date.now()): string {
	const rand = crypto.getRandomValues(new Uint32Array(1))[0] & 0x3f_ff_ff;
	return (((BigInt(now) - EPOCH) << 22n) | BigInt(rand)).toString();
}

let schema: Promise<unknown> | undefined;
function db(): D1Database {
	schema ??= env.DB.batch([
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS lots (id TEXT PRIMARY KEY, name TEXT NOT NULL, is_win INTEGER NOT NULL DEFAULT 0, gift_url TEXT)",
		),
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, recipient TEXT NOT NULL, message TEXT NOT NULL, lot_id TEXT REFERENCES lots(id) ON DELETE SET NULL)",
		),
		// 神木に結ばれたおみくじ。1御札1本、結んだ順は rowid。
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS knots (ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE)",
		),
	]);
	return env.DB;
}

const html = (body: string, status = 200) =>
	new Response(body, {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"x-robots-tag": "noindex",
			"referrer-policy": "same-origin",
		},
	});
const redirect = (to: string) => new Response(null, { status: 303, headers: { location: to } });

function authorized(req: Request): Promise<boolean> | boolean {
	if (env.ADMIN_AUTH === "off") {
		return true; // local dev / tests only (see cloudflare.config.ts)
	}
	return verifyAccessJwt(
		req.headers.get("cf-access-jwt-assertion") ?? "",
		env.ACCESS_TEAM_DOMAIN,
		env.ACCESS_AUD,
	);
}

function validUrl(s: string): string | null {
	if (!s) {
		return null;
	}
	try {
		const u = new URL(s);
		return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
	} catch {
		return null;
	}
}

async function admin(req: Request, path: Array<string>): Promise<Response> {
	if (!(await authorized(req))) {
		return new Response("Forbidden", { status: 403 });
	}
	const d = db();
	await schema;

	if (req.method === "POST") {
		// The Access cookie is auto-sent by browsers, so block cross-site form posts.
		const origin = req.headers.get("origin");
		if (origin && origin !== new URL(req.url).origin) {
			return new Response("Bad origin", { status: 403 });
		}
		const f = await req.formData();
		const s = (k: string) => String(f.get(k) ?? "").trim();
		const [kind, id, action] = path;

		if (kind === "lots" && !id) {
			const isWin = s("is_win") === "1";
			const gift = validUrl(s("gift_url"));
			if (!s("name")) {
				return html("くじ名が必要です", 400);
			}
			if (isWin && !gift) {
				return html("当たりくじには http(s) のギフト券URLが必要です", 400);
			}
			await d
				.prepare("INSERT INTO lots (id, name, is_win, gift_url) VALUES (?, ?, ?, ?)")
				.bind(snowflake(), s("name"), isWin ? 1 : 0, isWin ? gift : null)
				.run();
			return redirect("/admin#lots");
		}
		if (kind === "lots" && id && action === "delete") {
			await d.prepare("DELETE FROM lots WHERE id = ?").bind(id).run();
			return redirect("/admin#lots");
		}
		if (kind === "tickets" && !id) {
			if (!s("recipient")) {
				return html("宛名が必要です", 400);
			}
			const tid = snowflake();
			await d
				.prepare("INSERT INTO tickets (id, recipient, message, lot_id) VALUES (?, ?, ?, ?)")
				.bind(tid, s("recipient"), s("message"), s("lot_id") || null)
				.run();
			return redirect(`/admin/tickets/${tid}`);
		}
		if (kind === "tickets" && id && action === "delete") {
			await d.prepare("DELETE FROM tickets WHERE id = ?").bind(id).run();
			return redirect("/admin");
		}
		if (kind === "tickets" && id) {
			if (!s("recipient")) {
				return html("宛名が必要です", 400);
			}
			await d
				.prepare("UPDATE tickets SET recipient = ?, message = ?, lot_id = ? WHERE id = ?")
				.bind(s("recipient"), s("message"), s("lot_id") || null, id)
				.run();
			return redirect(`/admin/tickets/${id}`);
		}
		return html("Not found", 404);
	}

	const [lots, tickets] = await Promise.all([
		d.prepare("SELECT * FROM lots ORDER BY CAST(id AS INTEGER)").all<Lot>(),
		d.prepare("SELECT * FROM tickets ORDER BY CAST(id AS INTEGER) DESC").all<Ticket>(),
	]);
	const origin = new URL(req.url).origin;
	if (path[0] === "tickets" && path[1]) {
		const t = tickets.results.find((x) => x.id === path[1]);
		return t
			? html(ticketEditPage(t, lots.results, tickets.results, origin))
			: html("Not found", 404);
	}
	if (path.length === 0) {
		return html(adminPage(lots.results, tickets.results, origin));
	}
	return html("Not found", 404);
}

// 全体の本数と、この御札の結び目が何本目か（未結びなら null）。
// ponytail: rowid の比較で順位を数える。数万本までは問題ない。
async function knots(id: string): Promise<{ count: number; mine: number | null }> {
	const [all, mine] = await env.DB.batch<{ n: number }>([
		env.DB.prepare("SELECT COUNT(*) AS n FROM knots"),
		env.DB.prepare(
			"SELECT (SELECT COUNT(*) FROM knots WHERE rowid < k.rowid) AS n FROM knots k WHERE ticket_id = ?",
		).bind(id),
	]);
	return { count: all.results[0]?.n ?? 0, mine: mine.results[0]?.n ?? null };
}

async function tie(req: Request, id: string): Promise<Response> {
	const origin = req.headers.get("origin");
	if (origin !== new URL(req.url).origin) {
		return new Response("Bad origin", { status: 403 });
	}
	db();
	await schema;
	const r = await env.DB.prepare(
		"INSERT INTO knots (ticket_id) SELECT id FROM tickets WHERE id = ? ON CONFLICT DO NOTHING",
	)
		.bind(id)
		.run();
	const k = await knots(id);
	if (k.mine === null) {
		return Response.json({ error: "not found" }, { status: 404 });
	}
	return Response.json({ ...k, tied: r.meta.changes > 0 });
}

async function ticket(id: string): Promise<Response> {
	const d = db();
	await schema;
	const t = await d
		.prepare(
			"SELECT t.id, t.recipient, t.message, l.name AS lot_name, l.is_win, l.gift_url FROM tickets t LEFT JOIN lots l ON l.id = t.lot_id WHERE t.id = ?",
		)
		.bind(id)
		.first<{
			id: string;
			recipient: string;
			message: string;
			lot_name: string | null;
			is_win: number | null;
			gift_url: string | null;
		}>();
	if (!t) {
		return html(
			"<!doctype html><meta charset=utf-8><title>404</title><p>この御札は存在しません。",
			404,
		);
	}
	const data = {
		id: t.id,
		recipient: t.recipient,
		message: t.message,
		lot:
			t.lot_name === null
				? null
				: { name: t.lot_name, win: t.is_win === 1, url: t.is_win === 1 ? t.gift_url : null },
		knots: await knots(t.id),
	};
	// Escape "<" so user text can't close the <script> tag.
	const json = JSON.stringify(data).replaceAll("<", String.raw`\u003c`);
	return html(ticketHtml.replace(/\/\*__TICKET__\*\/\s*null/, () => json));
}

export default {
	async fetch(req: Request): Promise<Response> {
		const parts = new URL(req.url).pathname.split("/").filter(Boolean);
		if (parts[0] === "admin") {
			return admin(req, parts.slice(1));
		}
		if (parts[0] === "ticket" && parts[1] && parts.length === 2 && req.method === "GET") {
			return ticket(parts[1]);
		}
		if (
			parts[0] === "ticket" &&
			parts[1] &&
			parts[2] === "knot" &&
			parts.length === 3 &&
			req.method === "POST"
		) {
			return tie(req, parts[1]);
		}
		if (parts[0] === "presence" && parts.length === 1) {
			// 他サイトからの接続は断る（WebSocket は CORS の対象外）
			const origin = req.headers.get("origin");
			if (origin && origin !== new URL(req.url).origin) {
				return new Response("Bad origin", { status: 403 });
			}
			return exports.Presence.getByName("shrine").fetch(req);
		}
		if (parts.length === 0) {
			return html(
				'<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>電脳初詣</title><body style="background:#05030a;color:#e8d9ff;font-family:serif;display:grid;place-items:center;height:100vh;margin:0"><p>電脳初詣 ── 御札のURLからお参りください。</p>',
			);
		}
		return html("Not found", 404);
	},
} satisfies ExportedHandler;
