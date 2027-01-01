import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { verifyAccessJwt } from "../src/access.ts";
import { cleanEma, snowflake } from "../src/index.ts";
import { parseFoot, parsePos } from "../src/presence.ts";
import { shichuSuimei } from "../src/shichu.js";

const BASE = "https://nenga.example";
const post = (path: string, body: Record<string, string>) =>
	exports.default.fetch(`${BASE}${path}`, {
		method: "POST",
		headers: { origin: BASE },
		body: new URLSearchParams(body),
		redirect: "manual",
	});

it("snowflake ids are increasing and time-ordered", () => {
	const a = BigInt(snowflake(Date.UTC(2027, 0, 1)));
	const b = BigInt(snowflake(Date.UTC(2027, 0, 1) + 1));
	expect(b > a).toBe(true);
	expect(Number((a >> 22n) + 1_767_225_600_000n)).toBe(Date.UTC(2027, 0, 1));
});

const enc = (o: object) =>
	btoa(JSON.stringify(o)).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");

it("verifies Cloudflare Access JWTs", async () => {
	const team = "team.cloudflareaccess.com";
	const aud = "aud-tag";
	const now = 1_800_000_000;
	const pair = await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	);
	if (!("privateKey" in pair)) {
		throw new Error("expected a key pair");
	}
	const { privateKey, publicKey } = pair;
	const exported = await crypto.subtle.exportKey("jwk", publicKey);
	if (!("kty" in exported)) {
		throw new TypeError("expected a JWK");
	}
	const jwk = { ...exported, kid: "k1" };
	const keys = async () => ({ keys: [jwk] });
	const sign = async (payload: object, kid = "k1") => {
		const data = `${enc({ alg: "RS256", kid })}.${enc(payload)}`;
		const sig = new Uint8Array(
			await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(data)),
		);
		return `${data}.${btoa(String.fromCharCode(...sig))
			.replaceAll("=", "")
			.replaceAll("+", "-")
			.replaceAll("/", "_")}`;
	};
	const good = { aud: [aud], iss: `https://${team}`, exp: now + 60 };
	const check = (t: string, a = aud) => verifyAccessJwt(t, team, a, keys, now);

	expect(await check(await sign(good))).toBe(true);
	expect(await check(await sign(good), "other-aud")).toBe(false);
	expect(await check(await sign({ ...good, exp: now - 1 }))).toBe(false);
	expect(await check(await sign({ ...good, iss: "https://evil.cloudflareaccess.com" }))).toBe(
		false,
	);
	expect(await check(await sign(good, "unknown-kid"))).toBe(false);
	const t = await sign(good);
	expect(await check(t.slice(0, -4) + "AAAA")).toBe(false);
	expect(await check("")).toBe(false);
	expect(await verifyAccessJwt(t, "", "", keys, now)).toBe(false);
});

it("rejects cross-site admin posts", async () => {
	const res = await exports.default.fetch(`${BASE}/admin/lots`, {
		method: "POST",
		headers: { origin: "https://evil.example" },
		body: new URLSearchParams({ name: "x" }),
	});
	expect(res.status).toBe(403);
});

it("lots, tickets and swapping a lot work end to end", async () => {
	expect(
		(await post("/admin/lots", { name: "当たり", is_win: "1", gift_url: "javascript:alert(1)" }))
			.status,
	).toBe(400);
	expect(
		(
			await post("/admin/lots", {
				name: "ギフト500円",
				is_win: "1",
				gift_url: "https://gift.example/abc",
			})
		).status,
	).toBe(303);
	expect((await post("/admin/lots", { name: "残念", is_win: "0" })).status).toBe(303);
	const adminRes = await exports.default.fetch(`${BASE}/admin`);
	// "no-referrer" makes browsers send `Origin: null` on form posts, which the origin check rejects.
	expect(adminRes.headers.get("referrer-policy")).toBe("same-origin");
	const lots = await adminRes.text();
	const ids = [...lots.matchAll(/<option value="(\d{10,})"/g)].map((m) => m[1]);
	expect(ids).toHaveLength(2);

	const created = await post("/admin/tickets", {
		recipient: "山田</script>",
		message: "賀正 $&",
		lot_id: ids[1],
	});
	expect(created.status).toBe(303);
	const tid = created.headers.get("location")!.split("/").pop()!;

	let page = await exports.default.fetch(`${BASE}/ticket/${tid}`).then((r) => r.text());
	expect(page).toContain('"win":false');
	expect(page).not.toContain("山田</script>");
	expect(page).toContain('"message":"賀正 $&"');
	expect(page).toContain(String.raw`山田\u003c/script>`);

	expect(
		(await post(`/admin/tickets/${tid}`, { recipient: "山田", message: "賀正", lot_id: ids[0] }))
			.status,
	).toBe(303);
	page = await exports.default.fetch(`${BASE}/ticket/${tid}`).then((r) => r.text());
	expect(page).toContain('"url":"https://gift.example/abc"');

	expect(page).toContain('"knots":{"count":0,"mine":null}');

	// 神木に結ぶ: 1御札1本、2回目は増えない。他サイトからは結べない。
	const knot = (id: string, origin = BASE) =>
		exports.default.fetch(`${BASE}/ticket/${id}/knot`, { method: "POST", headers: { origin } });
	expect((await knot(tid, "https://evil.example")).status).toBe(403);
	expect(await (await knot(tid)).json()).toEqual({ count: 1, mine: 0, tied: true });
	expect(await (await knot(tid)).json()).toEqual({ count: 1, mine: 0, tied: false });
	expect((await knot("123")).status).toBe(404);
	page = await exports.default.fetch(`${BASE}/ticket/${tid}`).then((r) => r.text());
	expect(page).toContain('"knots":{"count":1,"mine":0}');

	// 絵馬: 受け取った人が書くと送り主の管理画面に届く。書き直しは上書き。
	expect(page).toContain('"ema":{"count":0,"mine":null,"body":null}');
	const ema = (id: string, body: unknown, origin = BASE) =>
		exports.default.fetch(`${BASE}/ticket/${id}/ema`, {
			method: "POST",
			headers: { origin, "content-type": "application/json" },
			body: JSON.stringify({ body }),
		});
	expect((await ema(tid, "ありがとう", "https://evil.example")).status).toBe(403);
	expect((await ema(tid, "   ")).status).toBe(400);
	expect((await ema(tid, 42)).status).toBe(400);
	expect((await ema("123", "ありがとう")).status).toBe(404);
	expect(await (await ema(tid, "最初の絵馬")).json()).toEqual({
		count: 1,
		mine: 0,
		body: "最初の絵馬",
	});
	expect(await (await ema(tid, "今年も<b>よろしく</b>")).json()).toMatchObject({ count: 1 });
	const adminHtml = await exports.default.fetch(`${BASE}/admin`).then((r) => r.text());
	expect(adminHtml).toContain("今年も&#60;b&#62;よろしく&#60;/b&#62;");
	expect(adminHtml).not.toContain("最初の絵馬");
	page = await exports.default.fetch(`${BASE}/ticket/${tid}`).then((r) => r.text());
	expect(page).toContain(String.raw`"body":"今年も\u003cb>よろしく\u003c/b>"`);

	// 神々の星空: 1御札1つ。位置はサーバーが決め、二度目は動かない。御札IDは返さない。
	expect(page).toContain('"stars":{"mine":null,"list":[]}');
	const star = (id: string, hue: unknown, origin = BASE) =>
		exports.default.fetch(`${BASE}/ticket/${id}/star`, {
			method: "POST",
			headers: { origin, "content-type": "application/json" },
			body: JSON.stringify({ hue }),
		});
	expect((await star(tid, 10, "https://evil.example")).status).toBe(403);
	expect((await star(tid, 256)).status).toBe(400);
	expect((await star(tid, "1")).status).toBe(400);
	expect((await star("123", 10)).status).toBe(404);
	const s1 = await (await star(tid, 10)).json<{ mine: number; list: Array<[number, number]> }>();
	expect(s1.list).toEqual([[s1.mine, 10]]);
	expect(await (await star(tid, 99)).json()).toEqual(s1);
	expect(
		(
			await exports.default.fetch(`${BASE}/ticket/${tid}/constructor`, {
				method: "POST",
				headers: { origin: BASE },
			})
		).status,
	).toBe(404);

	// リセット: みくじ・星は消え、御札・くじ・絵馬は残る
	expect((await post("/admin/reset", {})).status).toBe(303);
	page = await exports.default.fetch(`${BASE}/ticket/${tid}`).then((r) => r.text());
	expect(page).toContain('"knots":{"count":0,"mine":null}');
	expect(page).toContain('"stars":{"mine":null,"list":[]}');
	expect(page).toContain('"url":"https://gift.example/abc"');
	expect(page).toContain("よろしく");

	expect((await exports.default.fetch(`${BASE}/ticket/123`)).status).toBe(404);
});

it("presence relays validated positions to other visitors", async () => {
	expect(parsePos("1,2,3")).toBe("1.00,2.00,3.00");
	expect(parsePos("999,-9,0")).toBe("20.00,-5.00,0.00");
	expect(parsePos("1,2")).toBeNull();
	expect(parsePos("1,NaN,3")).toBeNull();
	expect(parseFoot("f,0")).toBe(0);
	expect(parseFoot("f,1536")).toBeNull();
	expect(parseFoot("f,1.5")).toBeNull();
	expect(parseFoot("1,2,3")).toBeNull();

	expect(
		(
			await exports.default.fetch(`${BASE}/presence`, {
				headers: { upgrade: "websocket", origin: "https://evil.example" },
			})
		).status,
	).toBe(403);
	const open = async () => {
		const res = await exports.default.fetch(`${BASE}/presence`, {
			headers: { upgrade: "websocket" },
		});
		const ws = res.webSocket;
		if (!ws) {
			throw new Error("no websocket");
		}
		ws.accept();
		return ws;
	};
	const a = await open();
	const b = await open();
	const got = new Promise<string>((resolve) => {
		b.addEventListener("message", (e) => {
			if (!String(e.data).startsWith("h")) {
				resolve(String(e.data));
			}
		});
	});
	a.send("not,a,pos,really");
	a.send("1.5,0,-7.5");
	expect(await got).toMatch(/^[\w-]{8},1\.50,0\.00,-7\.50$/);

	// 足跡: 送った本人を含む全員に回数が配られ、後から来た人には累計が渡る
	const foot = new Promise<string>((resolve) => {
		b.addEventListener("message", (e) => {
			if (String(e.data).startsWith("f,")) {
				resolve(String(e.data));
			}
		});
	});
	a.send("f,99999");
	a.send("f,40");
	expect(await foot).toBe("f,40,1");
	const c = await open();
	const snap = new Promise<string>((resolve) => {
		c.addEventListener("message", (e) => resolve(String(e.data)));
	});
	expect(await snap).toBe("h,40:1");
	a.close();
	b.close();
	c.close();
});

it("cleanEma trims, strips control chars and limits length", () => {
	expect(cleanEma("  あけおめ\u0007\n\n\n\nことよろ  ")).toBe("あけおめ\n\nことよろ");
	expect(cleanEma("")).toBeNull();
	expect(cleanEma("あ".repeat(200))).toHaveLength(200);
	expect(cleanEma("あ".repeat(201))).toBeNull();
	expect(cleanEma("👨‍👩‍👧".repeat(200))).not.toBeNull();
});

it("guests can visit without a ticket and leave a star, knot and ema", async () => {
	// 見に来ただけでは記帳されず、Cookie の ID が配られる
	const res = await exports.default.fetch(`${BASE}/`);
	expect(res.status).toBe(200);
	const gid = /nenga_guest=(\d+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
	expect(gid).toBeTruthy();
	expect(await res.text()).toContain(`"id":"${gid}","guest":true`);
	const cookie = `nenga_guest=${gid}`;
	const again = await exports.default.fetch(`${BASE}/`, { headers: { cookie } });
	expect(await again.text()).toContain(`"id":"${gid}"`);

	const call = (path: string, body?: object, origin = BASE) =>
		exports.default.fetch(`${BASE}${path}`, {
			method: "POST",
			headers: { origin, cookie, "content-type": "application/json" },
			body: body ? JSON.stringify(body) : undefined,
		});
	expect((await call(`/ticket/${gid}/star`, { hue: 3 })).status).toBe(404);
	expect((await call("/guest", undefined, "https://evil.example")).status).toBe(403);
	expect(await (await call("/guest")).json()).toEqual({ id: gid });
	expect((await call(`/ticket/${gid}/star`, { hue: 3 })).status).toBe(200);
	expect((await call(`/ticket/${gid}/knot`)).status).toBe(200);
	expect((await call(`/ticket/${gid}/ema`, { body: "匿名です" })).status).toBe(200);

	// 参拝者は /ticket/:id では開けず、管理画面の御札一覧にも出ない。絵馬は「参拝者より」で届く。
	expect((await exports.default.fetch(`${BASE}/ticket/${gid}`)).status).toBe(404);
	const admin = await exports.default.fetch(`${BASE}/admin`).then((r) => r.text());
	expect(admin).toContain("匿名です");
	expect(admin).toContain("参拝者より");
	expect(admin).not.toContain(`/ticket/${gid}"`);
	expect((await post(`/admin/emas/${gid}/delete`, {})).status).toBe(303);
	expect(await exports.default.fetch(`${BASE}/admin`).then((r) => r.text())).not.toContain(
		"匿名です",
	);

	// 本物の御札の ID を Cookie に入れても参拝者にはなれない
	const created = await post("/admin/tickets", { recipient: "本物", message: "" });
	const tid = created.headers.get("location")!.split("/").pop()!;
	const forged = await exports.default.fetch(`${BASE}/`, {
		headers: { cookie: `nenga_guest=${tid}` },
	});
	expect(await forged.text()).not.toContain(`"id":"${tid}"`);
	expect(
		(
			await exports.default.fetch(`${BASE}/guest`, {
				method: "POST",
				headers: { origin: BASE, cookie: `nenga_guest=${tid}` },
			})
		).status,
	).toBe(409);
});

const pillars = (y: number, m: number, d: number) =>
	shichuSuimei(y, m, d, true)
		.pillars.map((p) => p.kanshi)
		.join(" ");

it("shichuSuimei derives the three pillars, taiun and a fortune", async () => {
	expect(pillars(2000, 1, 1)).toBe("己卯 丙子 戊午");
	expect(pillars(2005, 10, 12)).toBe("乙酉 丙戌 己巳");
	// 立春（1990年は2月4日）で年と月が変わる
	expect(pillars(1990, 2, 3)).toBe("己巳 丁丑 己亥");
	expect(pillars(1990, 2, 5)).toBe("庚午 戊寅 辛丑");

	// 1998-07-15 は陽年: 女命は逆行（小暑から8日 → 3歳）、男命は順行（立秋まで24日 → 8歳）
	expect(shichuSuimei(1998, 7, 15, false).taiun).toMatchObject({
		kanshi: "丙辰",
		from: 23,
		to: 32,
	});
	expect(shichuSuimei(1998, 7, 15, true).taiun).toMatchObject({ kanshi: "壬戌", from: 28, to: 37 });
	// 大運が始まる前の子ども
	expect(shichuSuimei(2026, 12, 31, true).taiun.from).toBe(0);

	const page = await exports.default.fetch(`${BASE}/`).then((r) => r.text());
	expect(page).toContain("function shichuSuimei(");
	expect(page).not.toContain("__SHICHU__");
	expect(page).not.toMatch(/^export /m);
});
