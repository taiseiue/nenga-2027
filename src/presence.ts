import { DurableObject } from "cloudflare:workers";

// 同時参拝者の位置を中継する部屋。位置は保存しない。
// 足跡だけは境内を W×H の区画に分けて、通った回数を SQLite に貯める（全員共有・永続）。
// ponytail: 全員が一つの部屋（一つのDO）。混み合ったら getByName のキーで分割する。
const MAX_PEERS = 64;
const MIN_INTERVAL_MS = 50;
// 区画は x∈[-14,14] × z∈[-30,14]（社殿基準）。クライアントの FOOT_W/FOOT_H と一致させる。
export const FOOT_W = 32;
export const FOOT_H = 48;
// 歩く速さ(3.2m/s)で区画(約0.9m)をまたぐ間隔より少し短く。床を塗りつぶす連打を防ぐ。
const FOOT_INTERVAL_MS = 200;

const clamp = (n: number, a: number) => Math.max(-a, Math.min(a, n)).toFixed(2);

// "x,y,z" を検証して範囲内に丸める。不正なら null。
export function parsePos(msg: string): string | null {
	if (msg.length > 64) {
		return null;
	}
	const v = msg.split(",").map(Number);
	if (v.length !== 3 || !v.every(Number.isFinite)) {
		return null;
	}
	return `${clamp(v[0], 20)},${clamp(v[1], 5)},${clamp(v[2], 40)}`;
}

export function parseFoot(msg: string): number | null {
	const c = Number(msg.slice(2));
	return msg.startsWith("f,") && Number.isInteger(c) && c >= 0 && c < FOOT_W * FOOT_H ? c : null;
}

export class Presence extends DurableObject {
	// メモリ上のレート制限。ハイバネーションで消えても困らない。
	last = new WeakMap<WebSocket, number>();
	lastFoot = new WeakMap<WebSocket, number>();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.storage.sql.exec(
			"CREATE TABLE IF NOT EXISTS heat (cell INTEGER PRIMARY KEY, n INTEGER NOT NULL)",
		);
	}

	fetch(req: Request): Response {
		if (req.headers.get("upgrade") !== "websocket") {
			return new Response("Expected websocket", { status: 426 });
		}
		if (this.ctx.getWebSockets().length >= MAX_PEERS) {
			return new Response("Full", { status: 503 });
		}
		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment(crypto.randomUUID().slice(0, 8));
		// 接続直後にこれまでの足跡を全部渡す: "h,cell:n,cell:n,..."
		const rows = this.ctx.storage.sql
			.exec<{ cell: number; n: number }>("SELECT cell, n FROM heat")
			.toArray();
		server.send(`h${rows.map((r) => `,${r.cell}:${r.n}`).join("")}`);
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): void {
		const now = Date.now();
		if (typeof msg !== "string") {
			return;
		}
		const cell = parseFoot(msg);
		if (cell !== null) {
			if (now - (this.lastFoot.get(ws) ?? 0) < FOOT_INTERVAL_MS) {
				return;
			}
			this.lastFoot.set(ws, now);
			const { n } = this.ctx.storage.sql
				.exec<{ n: number }>(
					"INSERT INTO heat (cell, n) VALUES (?, 1) ON CONFLICT(cell) DO UPDATE SET n = n + 1 RETURNING n",
					cell,
				)
				.one();
			this.broadcast(null, `f,${cell},${n}`);
			return;
		}
		if (now - (this.last.get(ws) ?? 0) < MIN_INTERVAL_MS) {
			return;
		}
		const pos = parsePos(msg);
		if (!pos) {
			return;
		}
		this.last.set(ws, now);
		this.broadcast(ws, `${String(ws.deserializeAttachment())},${pos}`);
	}

	reset(): void {
		this.ctx.storage.sql.exec("DELETE FROM heat");
	}

	webSocketClose(ws: WebSocket): void {
		this.broadcast(ws, String(ws.deserializeAttachment()));
	}

	broadcast(from: WebSocket | null, data: string): void {
		for (const s of this.ctx.getWebSockets()) {
			if (s !== from) {
				try {
					s.send(data);
				} catch {
					// 切断済み
				}
			}
		}
	}
}
