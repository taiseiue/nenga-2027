# nenga-2027

今年はサイバー年賀状 ── **電脳初詣**

Cloudflare Workers + D1 で動くデジタル年賀状。

- `/admin` 社務所（管理画面, Cloudflare Access）: くじの登録、御札（チケット）の発行・編集・くじの付け替え
- `/ticket/:id` 参拝画面: id は snowflake

## 開発

```sh
pnpm dev     # http://localhost:8787/admin （開発モードでは認証なし）
pnpm test
```

## デプロイ

```sh
pnpm deploy   # D1 は自動作成
```

`/admin` は Cloudflare Access で保護します。

1. Zero Trust > Access > Applications で Self-hosted アプリを作成し、`<ドメイン>/admin` を保護する（`/ticket` は公開のまま）
2. アプリの **Application Audience (AUD) Tag** とチームドメイン（`xxx.cloudflareaccess.com`）を `cloudflare.config.ts` の `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN` に設定して再デプロイ

Worker 側でも `Cf-Access-Jwt-Assertion` を検証するため、Access を通らない経路（workers.dev など）からは 403 になります。未設定のままでも `/admin` は常に 403（fail closed）。

テーブルは初回リクエスト時に `CREATE TABLE IF NOT EXISTS` で作成されます。

## 参拝画面のシェーダー

| 技法             | 用途                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------- |
| SDF・Raymarching | 無限回廊の鳥居、天に逆さに浮かぶ鳥居、変形し続ける御神体                               |
| Feedback         | なぞった軌跡・柏手の残像が空間に蓄積して渦を巻く                                       |
| Curl Noise       | 回廊を漂う粒子、御神体の前で立ちのぼる線香の煙                                         |
| Domain Warping   | 夜空の星雲、鳥居をくぐる瞬間の空間転移                                                 |
| Dithering・ASCII | 起動時・神託時に画面がデコードされる演出                                               |
| Seed付き乱数     | 御札ID → 八百万（8,000,000）通りのシードから神を生成。おみくじ・御守も一人ひとり異なる |

## 同時参拝者のオーブ

`/presence` の WebSocket を Durable Object（`Presence`, 全員で1部屋）が中継し、同時に境内にいる他の参拝者を光るオーブとして描きます。
位置は社殿基準の相対座標のみで、御札IDや宛名は送りません。探索中でない人は御札IDから決まる境内の定位置に浮かびます。

## 神木のおみくじ

境内の左手にある神木の「みくじ掛け」へ探索中に近づくと、自分のおみくじが自動で結ばれます（1御札1本、`POST /ticket/:id/knot`）。
結ばれた本数は全員で共有され（D1 の `knots` テーブル）、縄に紙が並んでいきます。自分の一本だけ光ります。表示は144本まで。

## 参拝者の足跡

探索中に歩いた区画（境内を 32×48 に分割）を `Presence` DO の SQLite に数え、全員で共有します。
床はその回数をテクスチャとして読み、よく通られた道ほど明るく光ります。接続時に累計が配られ、歩くたびにリアルタイムで全員に反映されます。

## 絵馬で返事

受け取った人は、神託画面の「送り主へ絵馬を書く」か、探索中に社殿の右手にある絵馬掛けへ近づくと、送り主へ返事を書けます（1御札1枚・200文字まで・書き直し可、`POST /ticket/:id/ema`）。
届いた絵馬は `/admin` の「届いた絵馬」と各御札の編集画面に表示されます。絵馬掛けには奉納された枚数だけ板が掛かりますが、本文は描かず自分の一枚だけ光ります。
