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
	// 受け取った人から届いた絵馬（emas を LEFT JOIN したときだけ入る）
	ema?: string | null;
	ema_at?: number | null;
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
		// 受け取った人が送り主へ返す絵馬。1御札1枚で、書き直すと上書き。
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS emas (ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, body TEXT NOT NULL, at INTEGER NOT NULL)",
		),
		// 神々の星空: 参拝した人の神が星になる。位置(cell)はサーバーが乱数で決め、御札IDから辿れないようにする。
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS stars (ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, cell INTEGER NOT NULL, hue INTEGER NOT NULL)",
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
		if (kind === "reset" && !id) {
			// 御札・くじ・絵馬は残し、みくじ・星・足跡だけ消す
			await d.batch([d.prepare("DELETE FROM knots"), d.prepare("DELETE FROM stars")]);
			await exports.Presence.getByName("shrine").reset();
			return redirect("/admin");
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
		d
			.prepare(
				"SELECT t.*, e.body AS ema, e.at AS ema_at FROM tickets t LEFT JOIN emas e ON e.ticket_id = t.id ORDER BY CAST(t.id AS INTEGER) DESC",
			)
			.all<Ticket>(),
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

// 全体の数と、この御札の分が何番目か（まだなら null）。神木の結び目と絵馬掛けで共用。
// ponytail: rowid の比較で順位を数える。数万件までは問題ない。
async function rank(
	table: "knots" | "emas",
	id: string,
): Promise<{ count: number; mine: number | null }> {
	const [all, mine] = await env.DB.batch<{ n: number }>([
		env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`),
		env.DB.prepare(
			`SELECT (SELECT COUNT(*) FROM ${table} WHERE rowid < k.rowid) AS n FROM ${table} k WHERE ticket_id = ?`,
		).bind(id),
	]);
	return { count: all.results[0]?.n ?? 0, mine: mine.results[0]?.n ?? null };
}
const knots = (id: string) => rank("knots", id);

const sameOrigin = (req: Request) => req.headers.get("origin") === new URL(req.url).origin;

// 絵馬の本文: 改行以外の制御文字を除き、空行は2行まで、1〜200文字。
export function cleanEma(s: string): string | null {
	const t = s
		.replaceAll(/[^\P{Cc}\n]/gu, "")
		.replaceAll(/\n{3,}/g, "\n\n")
		.trim();
	const n = [...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(t)].length;
	return n >= 1 && n <= 200 ? t : null;
}

async function dedicate(req: Request, id: string): Promise<Response> {
	if (!sameOrigin(req)) {
		return new Response("Bad origin", { status: 403 });
	}
	let raw: unknown = null;
	try {
		raw = await req.json();
	} catch {
		// 下で 400
	}
	const body =
		typeof raw === "object" && raw !== null && "body" in raw && typeof raw.body === "string"
			? cleanEma(raw.body)
			: null;
	if (!body) {
		return Response.json({ error: "絵馬は1〜200文字で書いてください" }, { status: 400 });
	}
	db();
	await schema;
	await env.DB.prepare(
		"INSERT INTO emas (ticket_id, body, at) SELECT id, ?, ? FROM tickets WHERE id = ? ON CONFLICT(ticket_id) DO UPDATE SET body = excluded.body, at = excluded.at",
	)
		.bind(body, Date.now(), id)
		.run();
	const k = await rank("emas", id);
	if (k.mine === null) {
		return Response.json({ error: "not found" }, { status: 404 });
	}
	return Response.json({ ...k, body });
}

async function tie(req: Request, id: string): Promise<Response> {
	if (!sameOrigin(req)) {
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

// 空を SKY_W×SKY_H の区画に分ける（クライアントの SKY_W/SKY_H と一致させる）
export const SKY_W = 48;
export const SKY_H = 16;
// ponytail: 新しい順に最大 SKY_W*SKY_H 個だけ返す。区画数より多い星は重なって見えないので十分。
async function sky(id: string): Promise<{ mine: number | null; list: Array<[number, number]> }> {
	const [all, mine] = await env.DB.batch<{ cell: number; hue: number }>([
		env.DB.prepare("SELECT cell, hue FROM stars ORDER BY rowid DESC LIMIT ?").bind(SKY_W * SKY_H),
		env.DB.prepare("SELECT cell, hue FROM stars WHERE ticket_id = ?").bind(id),
	]);
	return {
		mine: mine.results[0]?.cell ?? null,
		list: all.results.map((r) => [r.cell, r.hue]),
	};
}

async function star(req: Request, id: string): Promise<Response> {
	if (!sameOrigin(req)) {
		return new Response("Bad origin", { status: 403 });
	}
	let raw: unknown = null;
	try {
		raw = await req.json();
	} catch {
		// 下で 400
	}
	const hue = typeof raw === "object" && raw !== null && "hue" in raw ? raw.hue : null;
	if (typeof hue !== "number" || !Number.isInteger(hue) || hue < 0 || hue > 255) {
		return Response.json({ error: "bad hue" }, { status: 400 });
	}
	db();
	await schema;
	await env.DB.prepare(
		"INSERT INTO stars (ticket_id, cell, hue) SELECT id, ?, ? FROM tickets WHERE id = ? ON CONFLICT DO NOTHING",
	)
		.bind(Math.floor(Math.random() * SKY_W * SKY_H), hue, id)
		.run();
	const s = await sky(id);
	if (s.mine === null) {
		return Response.json({ error: "not found" }, { status: 404 });
	}
	return Response.json(s);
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
		stars: await sky(t.id),
		ema: {
			...(await rank("emas", t.id)),
			body:
				(
					await d
						.prepare("SELECT body FROM emas WHERE ticket_id = ?")
						.bind(t.id)
						.first<{ body: string }>()
				)?.body ?? null,
		},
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
		if (parts[0] === "ticket" && parts[1] && parts.length === 3 && req.method === "POST") {
			// Map にするのは "constructor" などのプロトタイプのキーを拾わないため
			const fn = new Map([
				["knot", tie],
				["ema", dedicate],
				["star", star],
			]).get(parts[2]);
			if (fn) {
				return fn(req, parts[1]);
			}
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
