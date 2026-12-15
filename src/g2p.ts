/**
 * Kokoro English phonemizer with lexicon lookup, Misaki-style morphological
 * inflection (-'s, -s/-es, -ed, -ing, derivational suffixes, productive prefixes,
 * compounds), and a rule-based English G2P fallback so no word is silently dropped.
 */
import fs from "node:fs";
import path from "node:path";

const SIBILANTS = new Set(["s", "z", "ʃ", "ʒ", "ʧ", "ʤ"]);
const VOICELESS_S = new Set(["p", "t", "k", "f", "θ"]);
const VOICELESS_ED = new Set(["p", "k", "f", "s", "ʃ", "ʧ", "θ"]);
const MAX_SENTENCE_TOKENS = 420; // Kokoro hard limit is 510 tokens

const PREFIXES = [
	"counter", "electro", "thermo", "pseudo", "micro", "milli", "multi", "super",
	"inter", "intra", "trans", "hyper", "ultra", "hydro", "photo", "centi", "under",
	"over", "kilo", "mega", "giga", "tera", "nano", "pico", "deci", "anti", "auto",
	"semi", "meta", "post", "down", "pre", "non", "sub", "bio", "geo", "dis", "mis",
	"out", "un", "re", "up",
];

const SUFFIXES = [
	{ ext: "ness", ph: "nəs" },
	{ ext: "ment", ph: "mənt" },
	{ ext: "less", ph: "ləs" },
	{ ext: "ful", ph: "fᵊl" },
	{ ext: "able", ph: "əbᵊl" },
	{ ext: "ible", ph: "əbᵊl" },
	{ ext: "ly", ph: "li" },
	{ ext: "er", ph: "əɹ" },
	{ ext: "est", ph: "ᵻst" },
];

const LETTER_FALLBACK: Record<string, string> = {
	a: "A", b: "bˈi", c: "sˈi", d: "dˈi", e: "ˈi", f: "ˈɛf", g: "ʤˈi",
	h: "ˈAʧ", i: "ˈI", j: "ʤˈA", k: "kˈA", l: "ˈɛl", m: "ˈɛm", n: "ˈɛn",
	o: "ˈO", p: "pˈi", q: "kjˈu", r: "ˈɑɹ", s: "ˈɛs", t: "tˈi", u: "jˈu",
	v: "vˈi", w: "dˈʌbᵊlju", x: "ˈɛks", y: "wˈI", z: "zˈi",
};

function lastPhoneme(ph: string): string {
	const chars = [...ph];
	for (let i = chars.length - 1; i >= 0; i--) {
		const c = chars[i]!;
		if (c !== "ˈ" && c !== "ˌ" && c !== "ː") return c;
	}
	return "";
}

function appendS(ph: string): string {
	const last = lastPhoneme(ph);
	if (SIBILANTS.has(last)) return `${ph}ᵻz`;
	if (VOICELESS_S.has(last)) return `${ph}s`;
	return `${ph}z`;
}

function appendEd(ph: string): string {
	const last = lastPhoneme(ph);
	if (last === "t" || last === "d") return `${ph}ᵻd`;
	if (VOICELESS_ED.has(last)) return `${ph}t`;
	return `${ph}d`;
}

function appendIng(ph: string): string {
	return `${ph}ɪŋ`;
}

function loadLexiconFile(filePath: string, target: Map<string, string>) {
	if (!fs.existsSync(filePath)) return;
	const content = fs.readFileSync(filePath, "utf8");
	for (const line of content.split(/\r?\n/)) {
		if (!line) continue;
		const sep = line.indexOf(" ");
		if (sep <= 0) continue;
		const word = line.slice(0, sep).toLowerCase();
		if (target.has(word)) continue;
		const ph = line.slice(sep + 1).replace(/\s+/g, "");
		if (ph) target.set(word, ph);
	}
}

export function loadKokoroLexicon(dir: string, accent: "us" | "gb"): {
	lexicon: Map<string, string>;
	validTokens: Set<string>;
} {
	const lexicon = new Map<string, string>();
	const primary = path.join(dir, accent === "gb" ? "lexicon-gb-en.txt" : "lexicon-us-en.txt");
	const secondary = path.join(dir, accent === "gb" ? "lexicon-us-en.txt" : "lexicon-gb-en.txt");
	loadLexiconFile(primary, lexicon);
	loadLexiconFile(secondary, lexicon);

	const validTokens = new Set<string>();
	const tokensPath = path.join(dir, "tokens.txt");
	if (fs.existsSync(tokensPath)) {
		for (const line of fs.readFileSync(tokensPath, "utf8").split(/\r?\n/)) {
			if (!line) continue;
			const sep = line.lastIndexOf(" ");
			const tok = sep > 0 ? line.slice(0, sep) : "";
			if (tok) validTokens.add(tok);
		}
	}
	return { lexicon, validTokens };
}

function stemCandidates(base: string): string[] {
	const out = [base];
	if (base.length >= 2 && base[base.length - 1] === base[base.length - 2]) {
		out.push(base.slice(0, -1));
	}
	out.push(`${base}e`);
	if (base.endsWith("i") && base.length > 2) {
		out.push(`${base.slice(0, -1)}y`);
	}
	return out;
}

function lookupMorphology(lower: string, lexicon: ReadonlyMap<string, string>, depth = 0): string | null {
	if (!lower) return null;
	const exact = lexicon.get(lower);
	if (exact) return exact;
	if (depth >= 3) return null;

	if (lower.endsWith("'s") && lower.length > 2) {
		const stem = lookupMorphology(lower.slice(0, -2), lexicon, depth + 1);
		if (stem) return appendS(stem);
	}
	if (lower.endsWith("s'") && lower.length > 2) {
		const plural = lookupMorphology(lower.slice(0, -1), lexicon, depth + 1);
		if (plural) return plural;
	}
	if (lower.endsWith("n't") && lower.length > 3) {
		const stem = lookupMorphology(lower.slice(0, -3), lexicon, depth + 1);
		if (stem) return `${stem}ᵊnt`;
	}
	for (const [ext, ph] of [["'re", "əɹ"], ["'ve", "v"], ["'ll", "ᵊl"], ["'d", "d"], ["'m", "m"]] as const) {
		if (lower.endsWith(ext) && lower.length > ext.length) {
			const stem = lookupMorphology(lower.slice(0, -ext.length), lexicon, depth + 1);
			if (stem) return `${stem}${ph}`;
		}
	}

	const stripped = lower.replace(/^'+|'+$/g, "");
	if (stripped && stripped !== lower) {
		const hit = lookupMorphology(stripped, lexicon, depth + 1);
		if (hit) return hit;
	}

	if (lower.endsWith("ies") && lower.length > 4) {
		const stem = lookupMorphology(`${lower.slice(0, -3)}y`, lexicon, depth + 1);
		if (stem) return appendS(stem);
	}
	if (lower.endsWith("ves") && lower.length > 4) {
		const stem = lookupMorphology(`${lower.slice(0, -3)}f`, lexicon, depth + 1)
			|| lookupMorphology(`${lower.slice(0, -3)}fe`, lexicon, depth + 1);
		if (stem) return `${stem.replace(/f$/, "v")}z`;
	}
	if (lower.endsWith("es") && lower.length > 3) {
		const stemNoEs = lookupMorphology(lower.slice(0, -2), lexicon, depth + 1);
		if (stemNoEs) return appendS(stemNoEs);
		const stemNoS = lookupMorphology(lower.slice(0, -1), lexicon, depth + 1);
		if (stemNoS) return appendS(stemNoS);
	}
	if (lower.endsWith("s") && lower.length > 2 && !lower.endsWith("ss")) {
		const stem = lookupMorphology(lower.slice(0, -1), lexicon, depth + 1);
		if (stem) return appendS(stem);
	}

	if (lower.endsWith("ied") && lower.length > 4) {
		const stem = lookupMorphology(`${lower.slice(0, -3)}y`, lexicon, depth + 1);
		if (stem) return appendEd(stem);
	}
	if (lower.endsWith("ed") && lower.length > 3) {
		for (const cand of stemCandidates(lower.slice(0, -2))) {
			const stem = lookupMorphology(cand, lexicon, depth + 1);
			if (stem) return appendEd(stem);
		}
	}

	if (lower.endsWith("ying") && lower.length > 5) {
		const stem = lookupMorphology(`${lower.slice(0, -4)}ie`, lexicon, depth + 1);
		if (stem) return appendIng(stem);
	}
	if (lower.endsWith("ing") && lower.length > 4) {
		for (const cand of stemCandidates(lower.slice(0, -3))) {
			const stem = lookupMorphology(cand, lexicon, depth + 1);
			if (stem) return appendIng(stem);
		}
	}

	for (const { ext, ph } of SUFFIXES) {
		if (lower.endsWith(ext) && lower.length > ext.length + 2) {
			for (const cand of stemCandidates(lower.slice(0, -ext.length))) {
				const stem = lookupMorphology(cand, lexicon, depth + 1);
				if (stem) return `${stem}${ph}`;
			}
		}
	}

	for (const prefix of PREFIXES) {
		if (lower.startsWith(prefix) && lower.length >= prefix.length + 3) {
			const prefixPh = lexicon.get(prefix);
			if (!prefixPh) continue;
			const restPh = lookupMorphology(lower.slice(prefix.length), lexicon, depth + 1);
			if (restPh) return `${prefixPh.replace(/ˈ/g, "ˌ")}${restPh}`;
		}
	}

	return null;
}

function spellLetters(word: string, lexicon: ReadonlyMap<string, string>): string {
	return [...word.toLowerCase()]
		.map((ch) => lexicon.get(ch) || LETTER_FALLBACK[ch] || "")
		.filter(Boolean)
		.join(" ");
}

function fallbackEnglishG2p(word: string): string {
	const s = word.toLowerCase().replace(/[^a-z]/g, "");
	if (!s) return "";
	let out = "";
	let i = 0;
	while (i < s.length) {
		const rem = s.slice(i);
		const ch = s[i]!;
		const next = s[i + 1] ?? "";

		if (rem.startsWith("tion")) { out += "ʃən"; i += 4; continue; }
		if (rem.startsWith("sion")) { out += "ʒən"; i += 4; continue; }
		if (rem.startsWith("igh")) { out += "I"; i += 3; continue; }
		if (rem.startsWith("tch")) { out += "ʧ"; i += 3; continue; }
		if (rem.startsWith("dge")) { out += "ʤ"; i += 3; continue; }
		if (rem.startsWith("sh")) { out += "ʃ"; i += 2; continue; }
		if (rem.startsWith("ch")) { out += "ʧ"; i += 2; continue; }
		if (rem.startsWith("th")) { out += "θ"; i += 2; continue; }
		if (rem.startsWith("ph")) { out += "f"; i += 2; continue; }
		if (rem.startsWith("ng")) { out += "ŋ"; i += 2; continue; }
		if (rem.startsWith("ck")) { out += "k"; i += 2; continue; }
		if (rem.startsWith("qu")) { out += "kw"; i += 2; continue; }
		if (rem.startsWith("wh")) { out += "w"; i += 2; continue; }
		if (i === 0 && rem.startsWith("kn")) { out += "n"; i += 2; continue; }
		if (i === 0 && rem.startsWith("wr")) { out += "ɹ"; i += 2; continue; }
		if (rem.startsWith("ee") || rem.startsWith("ea")) { out += "i"; i += 2; continue; }
		if (rem.startsWith("oo")) { out += "u"; i += 2; continue; }
		if (rem.startsWith("ai") || rem.startsWith("ay")) { out += "A"; i += 2; continue; }
		if (rem.startsWith("oa") || rem.startsWith("ow")) { out += "O"; i += 2; continue; }
		if (rem.startsWith("oi") || rem.startsWith("oy")) { out += "Y"; i += 2; continue; }
		if (rem.startsWith("ou")) { out += "W"; i += 2; continue; }
		if (rem.startsWith("au") || rem.startsWith("aw")) { out += "ɔ"; i += 2; continue; }
		if (rem.startsWith("ar")) { out += "ɑɹ"; i += 2; continue; }
		if (rem.startsWith("er") || rem.startsWith("ir") || rem.startsWith("ur")) { out += "ɜɹ"; i += 2; continue; }
		if (rem.startsWith("or")) { out += "ɔɹ"; i += 2; continue; }

		if (ch === "e" && i === s.length - 1 && s.length > 2) {
			i++;
			continue;
		}
		if (ch === next && !"aeiou".includes(ch)) {
			i++;
			continue;
		}
		switch (ch) {
			case "a": out += "æ"; break;
			case "e": out += "ɛ"; break;
			case "i": out += "ɪ"; break;
			case "o": out += "ɑ"; break;
			case "u": out += "ʌ"; break;
			case "y": out += i === 0 ? "j" : "i"; break;
			case "c": out += "eiy".includes(next) ? "s" : "k"; break;
			case "g": out += "eiy".includes(next) ? "ʤ" : "ɡ"; break;
			case "r": out += "ɹ"; break;
			case "j": out += "ʤ"; break;
			case "q": out += "k"; break;
			case "x": out += "ks"; break;
			default: out += ch; break;
		}
		i++;
	}
	return out;
}

export function phonemizeWord(rawWord: string, lexicon: ReadonlyMap<string, string>): string {
	const cleaned = rawWord.replace(/[’‘]/g, "'");
	if (!cleaned) return "";

	if (cleaned.includes("-") || cleaned.includes("_")) {
		return cleaned
			.split(/[-_]+/)
			.filter(Boolean)
			.map((part) => phonemizeWord(part, lexicon))
			.filter(Boolean)
			.join(" ");
	}

	const lower = cleaned.toLowerCase();
	if (cleaned === "a") return "ə";

	if (/^[A-Z]{2,5}$/.test(cleaned) && !lexicon.has(lower)) {
		return spellLetters(cleaned, lexicon);
	}

	const hit = lookupMorphology(lower, lexicon, 0);
	if (hit) return hit;

	const camelParts = cleaned.replace(/([a-z])([A-Z])/g, "$1 $2").split(" ");
	if (camelParts.length > 1) {
		return camelParts.map((part) => phonemizeWord(part, lexicon)).filter(Boolean).join(" ");
	}

	if (lower.length <= 4 && !/[aeiouy]/.test(lower)) {
		return spellLetters(lower, lexicon);
	}

	return fallbackEnglishG2p(cleaned);
}

function splitIntoSentences(text: string): string[] {
	const normalized = text.replace(/\s+/g, " ").trim();
	if (!normalized) return [];
	const parts = normalized.match(/[^.!?]+(?:[.!?]+["'”’)\]]*|$)/g) ?? [normalized];
	return parts.map((s) => s.trim()).filter(Boolean);
}

function filterValidTokens(phonemeStr: string, validTokens: ReadonlySet<string>): string {
	if (!validTokens || validTokens.size === 0) return phonemeStr;
	let out = "";
	for (const ch of phonemeStr) {
		if (validTokens.has(ch)) out += ch;
	}
	return out;
}

function chunkPhonemeString(ph: string, maxTokens: number): string[] {
	const chars = [...ph];
	if (chars.length <= maxTokens) return [ph];
	const chunks: string[] = [];
	let start = 0;
	while (start < chars.length) {
		let end = Math.min(start + maxTokens, chars.length);
		if (end < chars.length) {
			let cut = end;
			while (cut > start + Math.floor(maxTokens * 0.5) && chars[cut - 1] !== " " && !",;:—".includes(chars[cut - 1]!)) {
				cut--;
			}
			if (cut > start + Math.floor(maxTokens * 0.5)) end = cut;
		}
		const slice = chars.slice(start, end).join("").trim();
		if (slice) chunks.push(slice);
		start = end;
	}
	return chunks;
}

export function phonemizeSentence(
	sentence: string,
	lexicon: ReadonlyMap<string, string>,
	validTokens: ReadonlySet<string>,
): string {
	const tokens = sentence.match(/[A-Za-z]+(?:['’_-][A-Za-z]+)*['’]?|[^A-Za-z]+/g) ?? [];
	let out = "";
	for (const tok of tokens) {
		if (/^[A-Za-z]/.test(tok)) {
			out += phonemizeWord(tok, lexicon);
		} else {
			out += tok;
		}
	}
	return filterValidTokens(out.replace(/\s+/g, " ").trim(), validTokens);
}

/** Convert prepared English text into Kokoro phonemeCodepoints (number[][]). */
export function textToPhonemeCodepoints(
	text: string,
	lexicon: ReadonlyMap<string, string>,
	validTokens: ReadonlySet<string>,
): number[][] {
	const sentences = splitIntoSentences(text);
	const result: number[][] = [];
	for (const sentence of sentences) {
		const ph = phonemizeSentence(sentence, lexicon, validTokens);
		if (!ph) continue;
		for (const chunk of chunkPhonemeString(ph, MAX_SENTENCE_TOKENS)) {
			const codepoints = [...chunk].map((ch) => ch.codePointAt(0)!);
			if (codepoints.length > 0) result.push(codepoints);
		}
	}
	return result;
}
