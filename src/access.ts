// Verifies the Cloudflare Access JWT (Cf-Access-Jwt-Assertion) so /admin stays
// closed even via routes Access doesn't cover (workers.dev, preview URLs).

type Jwks = { keys: Array<JsonWebKey & { kid: string }> };
export type KeyFetcher = (teamDomain: string) => Promise<Jwks>;

// ponytail: per-isolate cache with a fixed TTL; Access rotates keys every ~6 weeks with overlap.
let cache: { at: number; team: string; jwks: Jwks } | undefined;
const fetchKeys: KeyFetcher = async (team) => {
	if (cache && cache.team === team && Date.now() - cache.at < 3_600_000) {
		return cache.jwks;
	}
	const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
	if (!res.ok) {
		throw new Error(`Access certs: ${res.status}`);
	}
	const jwks = await res.json<Jwks>();
	cache = { at: Date.now(), team, jwks };
	return jwks;
};

const b64url = (s: string) =>
	Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const json = (s: string): Map<string, unknown> => {
	const v: unknown = JSON.parse(new TextDecoder().decode(b64url(s)));
	return new Map<string, unknown>(typeof v === "object" && v !== null ? Object.entries(v) : []);
};

export async function verifyAccessJwt(
	token: string,
	teamDomain: string,
	aud: string,
	getKeys: KeyFetcher = fetchKeys,
	now = Date.now() / 1000,
): Promise<boolean> {
	if (!token || !teamDomain || !aud) {
		return false;
	}
	try {
		const [h, p, sig] = token.split(".");
		if (!h || !p || !sig) {
			return false;
		}
		const header = json(h);
		const payload = json(p);
		if (header.get("alg") !== "RS256") {
			return false;
		}
		const claim = payload.get("aud");
		const auds: Array<unknown> = Array.isArray(claim) ? claim : [claim];
		if (!auds.includes(aud) || payload.get("iss") !== `https://${teamDomain}`) {
			return false;
		}
		const exp = payload.get("exp");
		const nbf = payload.get("nbf");
		if (typeof exp !== "number" || exp < now) {
			return false;
		}
		if (typeof nbf === "number" && nbf > now + 60) {
			return false;
		}
		const jwk = (await getKeys(teamDomain)).keys.find((k) => k.kid === header.get("kid"));
		if (!jwk) {
			return false;
		}
		const key = await crypto.subtle.importKey(
			"jwk",
			jwk,
			{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
			false,
			["verify"],
		);
		return await crypto.subtle.verify(
			"RSASSA-PKCS1-v1_5",
			key,
			b64url(sig),
			new TextEncoder().encode(`${h}.${p}`),
		);
	} catch {
		return false;
	}
}
