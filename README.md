# nenga-2027

今年はサイバー年賀状 ── **電脳初詣**

Cloudflare Workers + D1 で動くデジタル年賀状。

- `/admin` 社務所（管理画面, Basic認証）: くじの登録、御札（チケット）の発行・編集・くじの付け替え
- `/ticket/:id` 参拝画面: id は snowflake

## 開発

```sh
echo 'ADMIN_PASSWORD=dev-pass' > .dev.vars
pnpm dev     # http://localhost:8787/admin （ユーザー名は任意）
pnpm test
```

## デプロイ

```sh
pnpm deploy                                                   # D1 は自動作成
npx wrangler secret put ADMIN_PASSWORD --name nenga-2027
```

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
