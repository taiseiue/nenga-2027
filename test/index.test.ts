import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { snowflake } from "../src/index.ts";

const BASE = "https://nenga.example";
const auth = { authorization: `Basic ${btoa("admin:test-pass")}` };
const post = (path: string, body: Record<string, string>) =>
	exports.default.fetch(`${BASE}${path}`, {
		method: "POST",
		headers: { ...auth, origin: BASE },
		body: new URLSearchParams(body),
		redirect: "manual",
	});

it("snowflake ids are increasing and time-ordered", () => {
	const a = BigInt(snowflake(Date.UTC(2027, 0, 1)));
	const b = BigInt(snowflake(Date.UTC(2027, 0, 1) + 1));
	expect(b > a).toBe(true);
	expect(Number((a >> 22n) + 1_767_225_600_000n)).toBe(Date.UTC(2027, 0, 1));
});

it("admin requires the password", async () => {
	expect((await exports.default.fetch(`${BASE}/admin`)).status).toBe(401);
	const bad = { authorization: `Basic ${btoa("admin:nope")}` };
	expect((await exports.default.fetch(`${BASE}/admin`, { headers: bad })).status).toBe(401);
	expect((await exports.default.fetch(`${BASE}/admin`, { headers: auth })).status).toBe(200);
});

it("rejects cross-site admin posts", async () => {
	const res = await exports.default.fetch(`${BASE}/admin/lots`, {
		method: "POST",
		headers: { ...auth, origin: "https://evil.example" },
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
	const lots = await exports.default
		.fetch(`${BASE}/admin`, { headers: auth })
		.then((r) => r.text());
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

	expect((await exports.default.fetch(`${BASE}/ticket/123`)).status).toBe(404);
});
