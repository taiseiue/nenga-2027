import type { Lot, Ticket } from "./index.ts";

const esc = (s: string | null | undefined) =>
	String(s ?? "").replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const jst = (ms: number | null | undefined) =>
	ms ? new Date(ms).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "";
const emaCard = (t: Ticket) =>
	`<figure class="ema"><blockquote>${esc(t.ema)}</blockquote><figcaption>${t.guest ? "参拝者より" : `${esc(t.recipient)} 様より`} · ${esc(jst(t.ema_at))}</figcaption>
<form method="post" action="/admin/emas/${esc(t.id)}/delete" onsubmit="return confirm('この絵馬を外しますか？')"><button class="ghost">外す</button></form></figure>`;

const layout = (title: string, body: string) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | 電脳初詣 管理</title>
<style>
:root{color-scheme:dark;--bg:#07050d;--fg:#eadcff;--mut:#8f80a8;--red:#ff3b4f;--cy:#4ff3ff;--line:#2a2140}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 20% -10%,#2a0d2e,transparent 50%),var(--bg);color:var(--fg);font:14px/1.6 ui-monospace,"SF Mono",Menlo,monospace}
main{max-width:1040px;margin:0 auto;padding:24px}
h1{font:600 22px "Hiragino Mincho ProN","Yu Mincho",serif;letter-spacing:.2em;margin:0 0 4px}
h1 small{color:var(--cy);font:12px ui-monospace,monospace;letter-spacing:.1em;margin-left:8px}
h2{font-size:13px;letter-spacing:.3em;color:var(--cy);border-bottom:1px solid var(--line);padding-bottom:6px;margin:32px 0 12px}
a{color:var(--cy)}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--mut);font-weight:400;font-size:12px}
form.card{display:grid;gap:10px;background:#0f0b1a;border:1px solid var(--line);padding:16px;border-radius:6px}
label{display:grid;gap:4px;color:var(--mut);font-size:12px}
input,select,textarea{font:inherit;color:var(--fg);background:#05030a;border:1px solid var(--line);border-radius:4px;padding:8px}
input:focus,select:focus,textarea:focus{outline:2px solid var(--cy);outline-offset:1px}
textarea{min-height:120px;resize:vertical}
button{font:inherit;cursor:pointer;color:#fff;background:var(--red);border:0;border-radius:4px;padding:8px 16px}
button.ghost{background:transparent;border:1px solid var(--line);color:var(--mut)}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.win{color:#ffd76a}.lose{color:var(--mut)}.mono{font-size:12px;color:var(--mut);word-break:break-all}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}
.emas{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.ema{margin:0;padding:22px 18px 14px;background:linear-gradient(#c9a26b,#a97c45);color:#2a1606;clip-path:polygon(50% 0,100% 18%,100% 100%,0 100%,0 18%);border-radius:0 0 6px 6px;font-family:"Hiragino Mincho ProN","Yu Mincho",serif}
.ema blockquote{margin:0 0 10px;white-space:pre-wrap;font-size:15px;line-height:1.7}
.ema figcaption{font:11px ui-monospace,monospace;color:#5a3a1a}
.ema form{margin-top:8px;text-align:right}.ema button.ghost{color:#5a3a1a;border-color:#8a6230;padding:2px 10px;font-size:11px}
</style></head><body><main>${body}</main></body></html>`;

function lotOptions(
	lots: Array<Lot>,
	tickets: Array<Ticket>,
	selected: string | null,
	self?: string,
) {
	const used = new Map(
		tickets.flatMap((t) => (t.lot_id && t.id !== self ? [[t.lot_id, t.recipient] as const] : [])),
	);
	return [
		`<option value="">（くじなし）</option>`,
		...lots.map((l) => {
			const by = used.get(l.id);
			return `<option value="${esc(l.id)}"${l.id === selected ? " selected" : ""}>${l.is_win ? "🎯 当たり" : "はずれ"}｜${esc(l.name)}${by ? `（${esc(by)} 様に割当済）` : ""}</option>`;
		}),
	].join("");
}

export function adminPage(all: Array<Ticket>, lots: Array<Lot>, origin: string): string {
	const lotName = new Map(lots.map((l) => [l.id, l]));
	const emas = all.filter((t) => t.ema).toSorted((a, b) => (b.ema_at ?? 0) - (a.ema_at ?? 0));
	const tickets = all.filter((t) => !t.guest);
	return layout(
		"管理",
		`<h1>電脳初詣 <small>社務所 / ADMIN</small></h1>
<h2 id="emas">届いた絵馬</h2>
${emas.length ? `<div class="emas">${emas.map(emaCard).join("")}</div>` : `<p class="lose">まだ絵馬は届いていません</p>`}
<h2 id="tickets">御札（チケット）</h2>
<table><thead><tr><th>宛名</th><th>くじ</th><th>URL</th><th>絵馬</th><th></th></tr></thead><tbody>
${
	tickets
		.map((t) => {
			const l = t.lot_id ? lotName.get(t.lot_id) : undefined;
			return `<tr><td>${esc(t.recipient)} 様</td><td class="${l?.is_win ? "win" : "lose"}">${l ? esc(l.name) : "—"}</td>
<td class="mono"><a href="/ticket/${esc(t.id)}" target="_blank" rel="noopener">${esc(origin)}/ticket/${esc(t.id)}</a></td>
<td>${t.ema ? "🪵 届きました" : "—"}</td>
<td><a href="/admin/tickets/${esc(t.id)}">編集</a></td></tr>`;
		})
		.join("") || `<tr><td colspan="5" class="lose">まだ御札はありません</td></tr>`
}
</tbody></table>

<div class="grid">
<div><h2>新しい御札</h2>
<form class="card" method="post" action="/admin/tickets">
<label>宛名<input name="recipient" required maxlength="100" placeholder="山田 太郎"></label>
<label>メッセージ<textarea name="message" maxlength="2000" placeholder="あけましておめでとうございます。"></textarea></label>
<label>くじ<select name="lot_id">${lotOptions(lots, tickets, null)}</select></label>
<button>御札を発行</button></form></div>

<div><h2>新しいくじ</h2>
<form class="card" method="post" action="/admin/lots">
<label>くじ名<input name="name" required maxlength="100" placeholder="Amazonギフト券 500円分"></label>
<label>種別<select name="is_win"><option value="0">はずれ</option><option value="1">当たり</option></select></label>
<label>ギフト券URL（当たりのみ）<input name="gift_url" type="url" placeholder="https://..."></label>
<button>くじを登録</button></form></div>
</div>

<h2 id="lots">くじ一覧</h2>
<table><thead><tr><th>くじ名</th><th>種別</th><th>ギフト券URL</th><th>割当</th><th></th></tr></thead><tbody>
${
	lots
		.map((l) => {
			const owners = tickets.flatMap((t) => (t.lot_id === l.id ? [esc(t.recipient) + " 様"] : []));
			return `<tr><td>${esc(l.name)}</td><td class="${l.is_win ? "win" : "lose"}">${l.is_win ? "当たり" : "はずれ"}</td>
<td class="mono">${esc(l.gift_url) || "—"}</td><td>${owners.join("<br>") || "—"}</td>
<td><form method="post" action="/admin/lots/${esc(l.id)}/delete" onsubmit="return confirm('削除しますか？')"><button class="ghost">削除</button></form></td></tr>`;
		})
		.join("") || `<tr><td colspan="5" class="lose">まだくじはありません</td></tr>`
}
</tbody></table>

<h2>リセット</h2>
<form method="post" action="/admin/reset" onsubmit="return confirm('神木のおみくじ・星空・足跡を消しますか？（御札・くじ・絵馬は残ります）')"><button class="ghost">おみくじ・星・足跡をリセット</button></form>`,
	);
}

export function ticketEditPage(
	t: Ticket,
	lots: Array<Lot>,
	tickets: Array<Ticket>,
	origin: string,
): string {
	const url = `${origin}/ticket/${t.id}`;
	return layout(
		`${t.recipient} 様`,
		`<p><a href="/admin">← 一覧へ</a></p>
<h1>${esc(t.recipient)} 様 <small>#${esc(t.id)}</small></h1>
<p class="row"><span class="mono">${esc(url)}</span>
<button class="ghost" type="button" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(url))});this.textContent='コピーしました'">URLをコピー</button>
<a href="/ticket/${esc(t.id)}" target="_blank" rel="noopener">参拝画面を開く ↗</a></p>
<h2>届いた絵馬</h2>
${t.ema ? `<div class="emas">${emaCard(t)}</div>` : `<p class="lose">まだ絵馬は届いていません</p>`}
<h2>編集</h2>
<form class="card" method="post" action="/admin/tickets/${esc(t.id)}">
<label>宛名<input name="recipient" required maxlength="100" value="${esc(t.recipient)}"></label>
<label>メッセージ<textarea name="message" maxlength="2000">${esc(t.message)}</textarea></label>
<label>くじ（付け替え）<select name="lot_id">${lotOptions(lots, tickets, t.lot_id, t.id)}</select></label>
<button>保存</button></form>
<h2>危険な操作</h2>
<form method="post" action="/admin/tickets/${esc(t.id)}/delete" onsubmit="return confirm('この御札を削除しますか？')"><button class="ghost">御札を削除</button></form>`,
	);
}
