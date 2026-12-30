import { DurableObject } from "cloudflare:workers";

// 同時参拝者の位置を中継するだけの部屋。保存はしない。
// ponytail: 全員が一つの部屋（一つのDO）。混み合ったら getByName のキーで分割する。
const MAX_PEERS = 64;
const MIN_INTERVAL_MS = 50;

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

export class Presence extends DurableObject {
	// メモリ上のレート制限。ハイバネーションで消えても困らない。
	last = new WeakMap<WebSocket, number>();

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
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): void {
		const now = Date.now();
		if (typeof msg !== "string" || now - (this.last.get(ws) ?? 0) < MIN_INTERVAL_MS) {
			return;
		}
		const pos = parsePos(msg);
		if (!pos) {
			return;
		}
		this.last.set(ws, now);
		this.broadcast(ws, `${String(ws.deserializeAttachment())},${pos}`);
	}

	webSocketClose(ws: WebSocket): void {
		this.broadcast(ws, String(ws.deserializeAttachment()));
	}

	broadcast(from: WebSocket, data: string): void {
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
