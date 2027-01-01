import { env, exports } from "cloudflare:workers";
import { verifyAccessJwt } from "./access.ts";
import { adminPage, ticketEditPage } from "./admin.ts";
import shichuJs from "./shichu.js?raw";
import ticketHtml from "./ticket.html?raw";

export { Presence } from "./presence.ts";

// 四柱推命の計算はブラウザで行う（生年月日をサーバーに送らない）。普通の <script> に入れるので export は外す
const ticketPage = ticketHtml.replace("/*__SHICHU__*/", () =>
	shichuJs.replaceAll(/^export /gm, ""),
);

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
	// 1 = 御札なしで参拝した人（/ から来た匿名の参拝者）。宛名・メッセージは空。
	guest: number;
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
			"CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, recipient TEXT NOT NULL, message TEXT NOT NULL, lot_id TEXT REFERENCES lots(id) ON DELETE SET NULL, guest INTEGER NOT NULL DEFAULT 0)",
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
	]).then(async () => {
		// guest 列がなかった頃に作られた tickets へ足す
		const cols = await env.DB.prepare("SELECT name FROM pragma_table_info('tickets')").all<{
			name: string;
		}>();
		if (!cols.results.some((c) => c.name === "guest")) {
			await env.DB.prepare("ALTER TABLE tickets ADD COLUMN guest INTEGER NOT NULL DEFAULT 0").run();
		}
	});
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
		if (kind === "emas" && id && action === "delete") {
			await d.prepare("DELETE FROM emas WHERE ticket_id = ?").bind(id).run();
			return redirect("/admin#emas");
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
				.prepare(
					"UPDATE tickets SET recipient = ?, message = ?, lot_id = ? WHERE id = ? AND guest = 0",
				)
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
				"SELECT t.*, e.body AS ema, e.at AS ema_at FROM tickets t LEFT JOIN emas e ON e.ticket_id = t.id WHERE t.guest = 0 OR e.body IS NOT NULL ORDER BY CAST(t.id AS INTEGER) DESC",
			)
			.all<Ticket>(),
	]);
	const origin = new URL(req.url).origin;
	if (path[0] === "tickets" && path[1]) {
		const real = tickets.results.filter((x) => !x.guest);
		const t = real.find((x) => x.id === path[1]);
		return t ? html(ticketEditPage(t, lots.results, real, origin)) : html("Not found", 404);
	}
	if (path.length === 0) {
		return html(adminPage(tickets.results, lots.results, origin));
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
			"SELECT t.id, t.recipient, t.message, l.name AS lot_name, l.is_win, l.gift_url FROM tickets t LEFT JOIN lots l ON l.id = t.lot_id WHERE t.id = ? AND t.guest = 0",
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
	return page({
		id: t.id,
		recipient: t.recipient,
		message: t.message,
		lot:
			t.lot_name === null
				? null
				: { name: t.lot_name, win: t.is_win === 1, url: t.is_win === 1 ? t.gift_url : null },
		...(await shared(t.id)),
	});
}

// 神木・星空・絵馬の、全体の様子とこの人の分
async function shared(id: string) {
	return {
		knots: await knots(id),
		stars: await sky(id),
		ema: {
			...(await rank("emas", id)),
			body:
				(
					await env.DB.prepare("SELECT body FROM emas WHERE ticket_id = ?")
						.bind(id)
						.first<{ body: string }>()
				)?.body ?? null,
		},
	};
}

function page(data: object, headers: Record<string, string> = {}): Response {
	// Escape "<" so user text can't close the <script> tag.
	const json = JSON.stringify(data).replaceAll("<", String.raw`\u003c`);
	const res = html(ticketPage.replace(/\/\*__TICKET__\*\/\s*null/, () => json));
	for (const [k, v] of Object.entries(headers)) {
		res.headers.set(k, v);
	}
	return res;
}

// 御札なしの参拝。参拝者の ID は Cookie に入れ、同じ端末ならまた同じ神に会える。
// 行を作るのは星・みくじ・絵馬を残すとき（POST /guest）だけなので、見に来ただけでは D1 に何も書かない。
const GUEST_COOKIE = "nenga_guest";
// 御札なしの人へのひとこと。ID で選ぶので同じ人にはいつも同じ言葉。
const GUEST_MESSAGES = [
	"あけましておめでとうございます。\nようこそお参りくださいました。今年があなたにとってよい一年になりますように。",
	"謹んで新春のお慶びを申し上げます。\nここで会えたのも何かのご縁。あなたの一年が穏やかでありますように。",
	"あけましておめでとうございます。\n見知らぬあなたにも、福がたくさん届きますように。",
	"新年あけましておめでとうございます。\n寒い日が続きますが、どうぞお体に気をつけて。いい一年にしましょう。",
	"あけましておめでとうございます。\n遠いところからのお参り、ありがとうございます。今年もたくさん笑えますように。",
];
const guestId = (req: Request) =>
	/(?:^|;\s*)nenga_guest=(\d{1,20})(?:;|$)/.exec(req.headers.get("cookie") ?? "")?.[1] ?? null;

async function visit(req: Request): Promise<Response> {
	db();
	await schema;
	let id = guestId(req);
	// 本物の御札の ID が入っていたら使わない（御札の持ち主は /ticket/:id から来る）
	if (id && (await isTicket(id))) {
		id = null;
	}
	id ??= snowflake();
	return page(
		{
			id,
			guest: true,
			recipient: "",
			message: GUEST_MESSAGES[Number(BigInt(id) % BigInt(GUEST_MESSAGES.length))],
			lot: null,
			...(await shared(id)),
		},
		{
			"set-cookie": `${GUEST_COOKIE}=${id}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`,
			"cache-control": "private, no-store",
		},
	);
}

const isTicket = async (id: string) =>
	(await env.DB.prepare("SELECT 1 FROM tickets WHERE id = ? AND guest = 0").bind(id).first()) !==
	null;

// 参拝者を記帳する。ここから先は /ticket/:id/{star,knot,ema} をそのまま使う。
async function signIn(req: Request): Promise<Response> {
	if (!sameOrigin(req)) {
		return new Response("Bad origin", { status: 403 });
	}
	const id = guestId(req);
	if (!id) {
		return Response.json({ error: "no guest" }, { status: 400 });
	}
	db();
	await schema;
	if (await isTicket(id)) {
		return Response.json({ error: "not a guest" }, { status: 409 });
	}
	const known = await env.DB.prepare("SELECT 1 FROM tickets WHERE id = ?").bind(id).first();
	if (!known) {
		const ip = req.headers.get("cf-connecting-ip") ?? "local";
		if (!(await env.GUEST_LIMIT.limit({ key: ip })).success) {
			return Response.json({ error: "少し待ってからお参りください" }, { status: 429 });
		}
		await env.DB.prepare(
			"INSERT INTO tickets (id, recipient, message, guest) VALUES (?, '', '', 1) ON CONFLICT DO NOTHING",
		)
			.bind(id)
			.run();
	}
	return Response.json({ id });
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
		if (parts.length === 0 && req.method === "GET") {
			return visit(req);
		}
		if (parts[0] === "guest" && parts.length === 1 && req.method === "POST") {
			return signIn(req);
		}
		return html("Not found", 404);
	},
} satisfies ExportedHandler;
