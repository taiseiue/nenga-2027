// 四柱推命。src/index.ts が export を外して ticket.html に埋め込み、ブラウザの中だけで動く（テストは import する）。
// 出生時刻は聞かないので時柱は無く、年・月・日の三柱で占う。干支は 0=甲子 … 59=癸亥。
export const KAN = "甲乙丙丁戊己庚辛壬癸";
export const SHI = "子丑寅卯辰巳午未申酉戌亥";
const GOGYO = "木火土金水";
const ZOKAN = [9, 5, 0, 1, 4, 2, 3, 5, 6, 7, 4, 8]; // 地支の蔵干（本気）
const TSUHEN = ["比肩", "劫財", "食神", "傷官", "偏財", "正財", "偏官", "正官", "偏印", "印綬"];
const JUNIUN = ["長生", "沐浴", "冠帯", "建禄", "帝旺", "衰", "病", "死", "墓", "絶", "胎", "養"];
const CHOSEI = [11, 6, 2, 9, 2, 9, 5, 0, 8, 3]; // 日干ごとの「長生」の地支
const TOSHI = 2027; // 占う年

const mod = (a, n) => ((a % n) + n) % n;

// 年月日 → ユリウス通日（その日の正午 UTC）
const julian = (y, m, d) => Date.UTC(y, m - 1, d) / 864e5 + 2_440_588;

// その日の正午（日本時間）の節月。0=寅月（立春〜）… 11=丑月。太陽黄経の略算式（誤差 約0.01°）で節入りを決める
// shortcut: 時刻を聞かないので、節入り当日の生まれは正午で区切る。時柱を足すときに出生時刻で判定する
function setsugetsu(jd) {
	const r = Math.PI / 180,
		t = (jd - 0.375 - 2_451_545) / 36_525,
		m = (357.52911 + 35_999.05029 * t) * r,
		lon =
			280.46646 +
			36_000.76983 * t +
			(1.914602 - 0.004817 * t) * Math.sin(m) +
			0.019993 * Math.sin(2 * m) +
			0.000289 * Math.sin(3 * m) -
			0.00569 -
			0.00478 * Math.sin((125.04 - 1934.136 * t) * r);
	return Math.floor(mod(lon - 315, 360) / 30);
}

// 日干から見た五行の関係: 0=同じ 1=生む 2=剋す 3=剋される 4=生まれる
const relation = (day, kan) => mod((kan >> 1) - (day >> 1), 5);
const tsuhen = (day, kan) => TSUHEN[relation(day, kan) * 2 + ((day ^ kan) & 1)];
const juniun = (day, shi) => JUNIUN[mod(day % 2 ? CHOSEI[day] - shi : shi - CHOSEI[day], 12)];

// y-m-d 生まれ、male = 男命か（大運の順逆と、恋愛の星が変わる）
export function shichuSuimei(y, m, d, male) {
	const jd = julian(y, m, d),
		setsu = setsugetsu(jd),
		year = mod(y - 4 - (m <= 2 && setsu >= 10 ? 1 : 0), 60), // 立春より前は前の年
		month = mod((year % 5) * 12 + 2 + setsu, 60),
		day = mod(jd + 49, 60),
		me = day % 10,
		dayShi = day % 12;
	const pillar = (n) => ({
		kanshi: KAN[n % 10] + SHI[n % 12],
		tsuhen: tsuhen(me, n % 10),
		zokan: tsuhen(me, ZOKAN[n % 12]),
		juniun: juniun(me, n % 12),
	});

	// 五行の数と、日主の強さ（味方 = 同じ五行か、自分を生む五行。生まれ月の地支は倍に数える）
	const kans = [year, month, day].flatMap((n) => [n % 10, ZOKAN[n % 12]]),
		gogyo = [0, 0, 0, 0, 0];
	for (const k of kans) {
		gogyo[k >> 1]++;
	}
	const ally = (kan) => relation(me, kan) % 4 === 0,
		others = [year % 10, month % 10, ZOKAN[year % 12], ZOKAN[dayShi]],
		strong = others.filter(ally).length + (ally(ZOKAN[month % 12]) ? 2 : 0) >= 3,
		// 強ければ力を使う五行、弱ければ支えてくれる五行が吉
		luck = (kan) => (ally(kan) === strong ? -1 : 1);

	// 大運: 陽年の男・陰年の女は順行、ほかは逆行。節入りまでの日数 ÷ 3 が始まる年齢
	const dir = (year % 2 === 0) === male ? 1 : -1;
	let days = 0;
	while (setsugetsu(jd + dir * (days + 1)) === setsu) {
		days++;
	}
	const start = Math.round((days + 0.5) / 3), // 節入りは days 日後と翌日の間
		step = Math.floor((TOSHI - y - start) / 10) + 1, // 0 = まだ大運の前（月柱のまま）
		taiun = step > 0 ? mod(month + dir * step, 60) : month,
		from = start + (step - 1) * 10;

	// 今年の干支と、命式・大運との相性
	const now = mod(TOSHI - 4, 60),
		gap = mod((now % 12) - dayShi, 12),
		clash = gap === 6, // 冲
		bond = mod((now % 12) + dayShi, 12) === 1 || gap === 4 || gap === 8, // 支合・三合
		score =
			luck(now % 10) +
			luck(ZOKAN[now % 12]) +
			(luck(taiun % 10) + luck(ZOKAN[taiun % 12])) / 2 +
			(mod(now - me, 10) === 5 ? 1 : 0) + // 干合
			(bond ? 1 : 0) -
			(clash ? 1 : 0);

	// 運の星 1〜5: その運をつかさどる星が、命式と今年にあるか
	const stars = (rels, extra = 0) => {
		const has = (list) => (list.some((k) => rels.includes(relation(me, k))) ? 1 : 0);
		return Math.max(
			1,
			Math.min(
				5,
				2 +
					has([year % 10, month % 10, ...[year, month, day].map((n) => ZOKAN[n % 12])]) +
					has([now % 10, ZOKAN[now % 12]]) +
					(score > 0 ? 1 : 0) +
					extra,
			),
		);
	};
	// 足りない五行のうち、吉となるものを補う
	const lucky = [0, 1, 2, 3, 4]
		.filter((g) => luck(g * 2) > 0)
		.reduce((a, b) => (gogyo[b] < gogyo[a] ? b : a));

	return {
		pillars: [pillar(year), pillar(month), { ...pillar(day), tsuhen: "日主" }],
		nisshu: me,
		gogyo: GOGYO.split("").map((name, i) => ({ name, n: gogyo[i] })),
		strong,
		taiun: { ...pillar(taiun), from: step > 0 ? from : 0, to: step > 0 ? from + 9 : start - 1 },
		toshi: { ...pillar(now), score, clash, bond },
		unsei:
			["大吉", "吉", "中吉", "小吉", "末吉"][[2, 1, 0, -1, -2].findIndex((n) => score >= n)] ??
			"凶",
		stars: {
			仕事: stars([3, 4]),
			金運: stars([1, 2]),
			// 男命は財星、女命は官星が縁の星
			恋愛: stars([male ? 2 : 3], (bond ? 1 : 0) - (clash ? 1 : 0)),
		},
		lucky,
	};
}
