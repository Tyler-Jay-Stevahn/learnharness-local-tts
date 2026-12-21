/**
 * Pure, browser- and Node-safe TTS vocabulary, speech-text preparation,
 * sentence segmentation, and LearnHarness session extraction helpers.
 */
import type { PluginSessionViewContext } from "learnharness-plugin-api";

type SessionMessages = PluginSessionViewContext["messages"];
type SessionTranscript = PluginSessionViewContext["transcript"];
type SessionParts = SessionTranscript[number]["parts"];

export const TTS_VOICES = [
	{ id: "af_heart", sid: 3, label: "Heart (US)", accent: "us" },
	{ id: "af_bella", sid: 2, label: "Bella (US)", accent: "us" },
	{ id: "af_nicole", sid: 6, label: "Nicole (US)", accent: "us" },
	{ id: "af_nova", sid: 7, label: "Nova (US)", accent: "us" },
	{ id: "af_sarah", sid: 9, label: "Sarah (US)", accent: "us" },
	{ id: "af_sky", sid: 10, label: "Sky (US)", accent: "us" },
	{ id: "am_adam", sid: 11, label: "Adam (US)", accent: "us" },
	{ id: "am_echo", sid: 12, label: "Echo (US)", accent: "us" },
	{ id: "am_fenrir", sid: 14, label: "Fenrir (US)", accent: "us" },
	{ id: "am_liam", sid: 15, label: "Liam (US)", accent: "us" },
	{ id: "am_michael", sid: 16, label: "Michael (US)", accent: "us" },
	{ id: "am_puck", sid: 18, label: "Puck (US)", accent: "us" },
	{ id: "bf_emma", sid: 21, label: "Emma (UK)", accent: "gb" },
	{ id: "bf_isabella", sid: 22, label: "Isabella (UK)", accent: "gb" },
	{ id: "bm_daniel", sid: 24, label: "Daniel (UK)", accent: "gb" },
	{ id: "bm_george", sid: 26, label: "George (UK)", accent: "gb" },
	{ id: "bm_lewis", sid: 27, label: "Lewis (UK)", accent: "gb" },
] as const;

export type TtsVoice = (typeof TTS_VOICES)[number];
export type TtsVoiceId = TtsVoice["id"];
export const DEFAULT_TTS_VOICE: TtsVoiceId = "af_heart";

export function isTtsVoiceId(value: unknown): value is TtsVoiceId {
	return TTS_VOICES.some((voice) => voice.id === value);
}

export function ttsVoiceById(id: TtsVoiceId): TtsVoice {
	return TTS_VOICES.find((voice) => voice.id === id) ?? TTS_VOICES[0];
}

export const TTS_SPEEDS = [0.8, 0.9, 1.0, 1.15, 1.25, 1.5] as const;
export type TtsSpeed = (typeof TTS_SPEEDS)[number];
export const DEFAULT_TTS_SPEED: TtsSpeed = 1.0;

export function isTtsSpeed(value: unknown): value is TtsSpeed {
	return typeof value === "number" && (TTS_SPEEDS as readonly number[]).includes(value);
}

export function ttsSpeedLabel(speed: TtsSpeed): string {
	return speed === 1 ? "1.0×" : `${speed}×`;
}

export const TTS_MAX_TEXT_CHARS = 20_000;
export const DEFAULT_TTS_VOLUME = 100;
export const TTS_VOLUME_MIN = 0;
export const TTS_VOLUME_MAX = 300;
export const DEFAULT_TTS_PREFETCH = false;
export const DEFAULT_TTS_PREFETCH_COUNT = 5;
export const TTS_PREFETCH_COUNT_MIN = 1;
export const TTS_PREFETCH_COUNT_MAX = 50;
export const DEFAULT_INLINE_BUTTONS = true;

export interface TtsPluginSettings {
	voice: TtsVoiceId;
	speed: TtsSpeed;
	volume: number;
	prefetch: boolean;
	prefetchCount: number;
	inlineButtons: boolean;
}

export const DEFAULT_TTS_SETTINGS: TtsPluginSettings = {
	voice: DEFAULT_TTS_VOICE,
	speed: DEFAULT_TTS_SPEED,
	volume: DEFAULT_TTS_VOLUME,
	prefetch: DEFAULT_TTS_PREFETCH,
	prefetchCount: DEFAULT_TTS_PREFETCH_COUNT,
	inlineButtons: DEFAULT_INLINE_BUTTONS,
};

export type LocalTtsModelState =
	| { state: "missing"; totalBytes: number; error?: string }
	| { state: "downloading"; receivedBytes: number; totalBytes: number }
	| { state: "ready"; totalBytes: number };

export interface LocalTtsStatus {
	model: LocalTtsModelState;
	settings: TtsPluginSettings;
	runtimeReady: boolean;
	runtimeError?: string;
}

export interface SynthesizeSegmentResponse {
	sampleRate: number;
	pcm16Base64: string;
}

export function isTtsVolume(value: unknown): value is number {
	return typeof value === "number"
		&& Number.isInteger(value)
		&& value >= TTS_VOLUME_MIN
		&& value <= TTS_VOLUME_MAX;
}

export function clampTtsVolume(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	const rounded = Math.round(value);
	if (rounded < TTS_VOLUME_MIN) return TTS_VOLUME_MIN;
	if (rounded > TTS_VOLUME_MAX) return TTS_VOLUME_MAX;
	return rounded;
}

export function parseTtsVolumeInput(raw: string): number | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*%?$/.exec(trimmed);
	if (!match) return undefined;
	return clampTtsVolume(Number(match[1]));
}

export function formatTtsVolume(volume: number): string {
	const clamped = clampTtsVolume(volume) ?? DEFAULT_TTS_VOLUME;
	return `${clamped}%`;
}

export function isTtsPrefetchCount(value: unknown): value is number {
	return typeof value === "number"
		&& Number.isInteger(value)
		&& value >= TTS_PREFETCH_COUNT_MIN
		&& value <= TTS_PREFETCH_COUNT_MAX;
}

export function clampTtsPrefetchCount(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	const rounded = Math.trunc(value);
	if (rounded < TTS_PREFETCH_COUNT_MIN) return TTS_PREFETCH_COUNT_MIN;
	if (rounded > TTS_PREFETCH_COUNT_MAX) return TTS_PREFETCH_COUNT_MAX;
	return rounded;
}

export function voicePreviewText(voice: TtsVoice): string {
	const name = voice.label.split(" ")[0] ?? "this voice";
	return `Hi, I am ${name}. This is how I sound when reading your lessons.`;
}

// ─── Number & symbol verbalization ──────────────────────────────────────────

const ONES = [
	"zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
	"ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = ["", "thousand", "million", "billion", "trillion"];

const ORDINAL_ONES: Record<string, string> = {
	one: "first", two: "second", three: "third", four: "fourth", five: "fifth",
	six: "sixth", seven: "seventh", eight: "eighth", nine: "ninth", ten: "tenth",
	eleven: "eleventh", twelve: "twelfth", thirteen: "thirteenth", fourteen: "fourteenth",
	fifteen: "fifteenth", sixteen: "sixteenth", seventeen: "seventeenth", eighteen: "eighteenth",
	nineteen: "nineteenth",
};

function underThousandToWords(n: number): string {
	const parts: string[] = [];
	const hundreds = Math.floor(n / 100);
	const rem = n % 100;
	if (hundreds > 0) parts.push(`${ONES[hundreds]} hundred`);
	if (rem >= 20) {
		const t = Math.floor(rem / 10);
		const o = rem % 10;
		parts.push(o > 0 ? `${TENS[t]} ${ONES[o]}` : TENS[t]!);
	} else if (rem > 0) {
		parts.push(ONES[rem]!);
	}
	return parts.join(" ");
}

export function integerToWords(value: number): string {
	if (!Number.isFinite(value) || !Number.isInteger(value)) return String(value);
	if (value === 0) return "zero";
	if (value < 0) return `minus ${integerToWords(Math.abs(value))}`;
	if (value >= 1e15) {
		return String(value).split("").map((d) => ONES[Number(d)] ?? d).join(" ");
	}
	const groups: string[] = [];
	let rem = value;
	let scaleIdx = 0;
	while (rem > 0) {
		const chunk = rem % 1000;
		if (chunk > 0) {
			const words = underThousandToWords(chunk);
			const scale = SCALES[scaleIdx];
			groups.unshift(scale ? `${words} ${scale}` : words);
		}
		rem = Math.floor(rem / 1000);
		scaleIdx++;
	}
	return groups.join(" ");
}

function toOrdinalWords(n: number): string {
	const base = integerToWords(n);
	const words = base.split(" ");
	const last = words.pop()!;
	if (ORDINAL_ONES[last]) {
		words.push(ORDINAL_ONES[last]!);
	} else if (last.endsWith("y")) {
		words.push(`${last.slice(0, -1)}ieth`);
	} else {
		words.push(`${last}th`);
	}
	return words.join(" ");
}

const DECADE_PLURALS = [
	"hundreds", "tens", "twenties", "thirties", "forties",
	"fifties", "sixties", "seventies", "eighties", "nineties",
] as const;

function decadeToWords(century: number, tensDigit: number): string {
	if (century === 10 && tensDigit === 0) return "one thousands";
	if (century === 20 && tensDigit === 0) return "two thousands";
	const decadeWord = DECADE_PLURALS[tensDigit]!;
	const centuryWord = century < 20 ? ONES[century]! : underThousandToWords(century);
	return `${centuryWord} ${decadeWord}`;
}

function decimalToWords(wholeStr: string, fracStr: string): string {
	const negative = wholeStr.startsWith("-");
	const whole = Math.abs(Number(wholeStr.replace(/,/g, "")));
	const digits = fracStr.split("").map((d) => ONES[Number(d)] ?? d).join(" ");
	return `${negative ? "minus " : ""}${integerToWords(whole)} point ${digits}`;
}

const GREEK_WORDS: Record<string, string> = {
	alpha: "alpha", beta: "beta", gamma: "gamma", delta: "delta", epsilon: "epsilon",
	varepsilon: "epsilon", zeta: "zeta", eta: "eta", theta: "theta", vartheta: "theta",
	iota: "iota", kappa: "kappa", lambda: "lambda", mu: "mu", nu: "nu", xi: "xi",
	pi: "pi", rho: "rho", sigma: "sigma", tau: "tau", upsilon: "upsilon", phi: "phi",
	varphi: "phi", chi: "chi", psi: "psi", omega: "omega",
	Gamma: "gamma", Delta: "delta", Theta: "theta", Lambda: "lambda", Xi: "xi",
	Pi: "pi", Sigma: "sigma", Phi: "phi", Psi: "psi", Omega: "omega",
};

const UNICODE_SYMBOL_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
	[/α/g, " alpha "], [/β/g, " beta "], [/γ/g, " gamma "], [/δ/g, " delta "],
	[/ε/g, " epsilon "], [/θ/g, " theta "], [/λ/g, " lambda "], [/μ/g, " mu "],
	[/π/g, " pi "], [/σ/g, " sigma "], [/τ/g, " tau "], [/φ/g, " phi "],
	[/ψ/g, " psi "], [/ω/g, " omega "], [/Δ/g, " delta "], [/Σ/g, " sigma "], [/Ω/g, " omega "],
	[/∞/g, " infinity "], [/≈/g, " approximately "], [/≠/g, " not equal to "],
	[/≤/g, " less than or equal to "], [/≥/g, " greater than or equal to "],
	[/±/g, " plus or minus "], [/×/g, " times "], [/÷/g, " divided by "],
	[/→|⇒|⟶/g, " to "], [/←|⇐/g, " from "], [/↔|⇔/g, " if and only if "],
	[/∈/g, " in "], [/∉/g, " not in "], [/⊂|⊆/g, " subset of "],
	[/∪/g, " union "], [/∩/g, " intersection "], [/∀/g, " for all "], [/∃/g, " there exists "],
	[/·/g, " "], [/—|–/g, ", "],
];

function cleanLatexMath(expr: string): string {
	let s = expr;
	s = s.replace(/\^\s*\{\s*\\circ\s*\}|\^\s*\\circ|\\circ\b/g, "°");
	for (let i = 0; i < 3; i++) {
		s = s.replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, "$1 over $2");
	}
	s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, "square root of $1");
	s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|mathcal|mathbb)\s*\{([^{}]+)\}/g, "$1");
	s = s.replace(/\\(?:times|cdot|ast)\b/g, " times ");
	s = s.replace(/\\div\b/g, " divided by ");
	s = s.replace(/\\pm\b/g, " plus or minus ");
	s = s.replace(/\\mp\b/g, " minus or plus ");
	s = s.replace(/\\(?:leq|le)\b/g, " less than or equal to ");
	s = s.replace(/\\(?:geq|ge)\b/g, " greater than or equal to ");
	s = s.replace(/\\(?:neq|ne)\b/g, " not equal to ");
	s = s.replace(/\\approx\b/g, " approximately ");
	s = s.replace(/\\equiv\b/g, " equivalent to ");
	s = s.replace(/\\sim\b/g, " similar to ");
	s = s.replace(/\\infty\b/g, " infinity ");
	s = s.replace(/\\(?:rightarrow|to|implies|Rightarrow)\b/g, " goes to ");
	s = s.replace(/\\(?:leftarrow|Leftarrow)\b/g, " from ");
	s = s.replace(/\\(?:leftrightarrow|iff|Leftrightarrow)\b/g, " if and only if ");
	s = s.replace(/\\in\b/g, " in ");
	s = s.replace(/\\notin\b/g, " not in ");
	s = s.replace(/\\subset(?:eq)?\b/g, " subset of ");
	s = s.replace(/\\cup\b/g, " union ");
	s = s.replace(/\\cap\b/g, " intersection ");
	s = s.replace(/\\sum\b/g, " sum ");
	s = s.replace(/\\prod\b/g, " product ");
	s = s.replace(/\\int\b/g, " integral ");
	s = s.replace(/\\partial\b/g, " partial ");
	s = s.replace(/\\nabla\b/g, " del ");
	s = s.replace(/\\forall\b/g, " for all ");
	s = s.replace(/\\exists\b/g, " there exists ");
	s = s.replace(/\\(?:sin|cos|tan|log|ln|exp|lim|max|min|det|dim)\b/g, (m) => ` ${m.slice(1)} `);
	s = s.replace(/\\([A-Za-z]+)\b/g, (_, name: string) => (GREEK_WORDS[name] ? ` ${GREEK_WORDS[name]} ` : " "));
	s = s.replace(/\^\s*\{?\s*2\s*\}?(?![\w])/g, " squared ");
	s = s.replace(/\^\s*\{?\s*3\s*\}?(?![\w])/g, " cubed ");
	s = s.replace(/\^\s*\{([^{}]+)\}/g, " to the power of $1 ");
	s = s.replace(/\^\s*([A-Za-z0-9-]+)/g, " to the power of $1 ");
	s = s.replace(/_\s*\{([^{}]+)\}/g, " sub $1 ");
	s = s.replace(/_\s*([A-Za-z0-9]+)/g, " sub $1 ");
	s = s.replace(/[{}\\]/g, " ");
	return s;
}

const UNIT_AFTER_NUMBER: ReadonlyArray<readonly [RegExp, string]> = [
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*kPa\b/g, "$1 kilopascals"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*MPa\b/g, "$1 megapascals"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*GPa\b/g, "$1 gigapascals"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*Pa\b/g, "$1 pascals"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*kHz\b/g, "$1 kilohertz"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*MHz\b/g, "$1 megahertz"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*GHz\b/g, "$1 gigahertz"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*Hz\b/g, "$1 hertz"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*kW\b/g, "$1 kilowatts"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*MW\b/g, "$1 megawatts"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*mW\b/g, "$1 milliwatts"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*mA\b/g, "$1 milliamps"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*kV\b/g, "$1 kilovolts"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*mV\b/g, "$1 millivolts"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*km\/h\b/gi, "$1 kilometers per hour"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*m\/s\b/g, "$1 meters per second"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*kg\b/g, "$1 kilograms"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*mg\b/g, "$1 milligrams"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*cm\b/g, "$1 centimeters"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*mm\b/g, "$1 millimeters"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*nm\b/g, "$1 nanometers"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*[μµ]m\b/g, "$1 micrometers"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*mL\b/g, "$1 milliliters"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*ms\b/g, "$1 milliseconds"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*ns\b/g, "$1 nanoseconds"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*[μµ]s\b/g, "$1 microseconds"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*°\s*C\b/g, "$1 degrees Celsius"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*°\s*F\b/g, "$1 degrees Fahrenheit"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*atm\b/gi, "$1 atmospheres"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*psi\b/gi, "$1 P S I"],
	[/\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*rpm\b/gi, "$1 R P M"],
];

function verbalizeNumbersAndSymbols(text: string): string {
	let s = text.replace(/[’‘]/g, "'");
	s = s.replace(
		/(?<![\w.])(\d+(?:,\d{3})*(?:\.\d+)?'?s?)\s*–\s*(\d+(?:,\d{3})*(?:\.\d+)?'?s?)(?!\w)/g,
		"$1 to $2",
	);
	for (const [pattern, replacement] of UNIT_AFTER_NUMBER) {
		s = s.replace(pattern, replacement);
	}
	for (const [pattern, replacement] of UNICODE_SYMBOL_WORDS) {
		s = s.replace(pattern, replacement);
	}
	// 4-digit decades & centuries: 1930s, 1970's, 1800s, 1900s, 2000s, 2020s
	s = s.replace(/\b(1\d|2\d)(\d)0'?s\b/g, (_, century: string, tens: string) =>
		decadeToWords(Number(century), Number(tens)),
	);
	// Short decades: '30s, '70's, the 30s, mid-70s, early 90s
	s = s.replace(/(?<!\w)'([2-9])0'?s\b/g, (_, tens: string) => DECADE_PLURALS[Number(tens)]!);
	s = s.replace(
		/\b(the|early|mid|late|my|your|his|her|their|our)([\s-]+)([2-9])0'?s\b/gi,
		(_, prefix: string, sep: string, tens: string) => `${prefix}${sep}${DECADE_PLURALS[Number(tens)]!}`,
	);
	s = s.replace(/(?<![\w.])(-?(?:\d{1,3}(?:,\d{3})+|\d+))\.(\d+)%/g, (_, w: string, f: string) => `${decimalToWords(w, f)} percent`);
	s = s.replace(/(?<![\w.])(-?(?:\d{1,3}(?:,\d{3})+|\d+))%/g, (_, n: string) => `${integerToWords(Number(n.replace(/,/g, "")))} percent`);
	s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_, n: string) => toOrdinalWords(Number(n)));
	s = s.replace(/(?<![\w.])(-?(?:\d{1,3}(?:,\d{3})+|\d+))\.(\d+)(?!\.\d)/g, (_, w: string, f: string) => decimalToWords(w, f));
	s = s.replace(/(?<![\w.]|\d\.)(-?(?:\d{1,3}(?:,\d{3})+|\d+))(?!\w|\.\d)/g, (_match, n: string, offset: number, full: string) => {
		if (n.startsWith("-") && offset > 0 && /[\w)\]}]/.test(full[offset - 1]!)) {
			return `-${integerToWords(Number(n.slice(1).replace(/,/g, "")))}`;
		}
		return integerToWords(Number(n.replace(/,/g, "")));
	});
	// Safety net: verbalize any remaining decimals or digits inside alphanumeric tokens (e.g., CO2, v1.0, 3D, 2x)
	s = s.replace(/(\d+)\.(\d+)/g, (_, w: string, f: string) => ` ${decimalToWords(w, f)} `);
	s = s.replace(/\d+/g, (digits: string) => ` ${integerToWords(Number(digits))} `);
	s = s.replace(/\s*\+\s*/g, " plus ");
	s = s.replace(/\s*=\s*/g, " equals ");
	s = s.replace(/\s*&\s*/g, " and ");
	s = s.replace(/%/g, " percent ");
	return s;
}

/** Convert Markdown + LaTeX learning prose into clean spoken English text. */
export function prepareTextForSpeech(markdown: string): string {
	let s = markdown.replace(/\r\n?/g, "\n");
	s = s.replace(/```([^\n]*)\n[\s\S]*?```/g, (_, info: string) => {
		const lang = info.trim().toLowerCase();
		return lang === "mermaid" ? "\nSee the diagram.\n" : "\nSee the code block.\n";
	});
	s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => ` ${cleanLatexMath(expr)} `);
	s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr: string) => ` ${cleanLatexMath(expr)} `);
	s = s.replace(/(?<!\\)\$([^$\n]+?)\$/g, (_, expr: string) => ` ${cleanLatexMath(expr)} `);
	s = s.replace(/\\\((.+?)\\\)/g, (_, expr: string) => ` ${cleanLatexMath(expr)} `);
	s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "");
	s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
	s = s.replace(/https?:\/\/\S+/g, "");
	s = s.replace(/`([^`]+)`/g, "$1");
	s = s.replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/gm, "");
	s = s.replace(/^\s*\|(.+)\|\s*$/gm, (_, row: string) =>
		row.split("|").map((cell) => cell.trim()).filter(Boolean).join(", ") + ".",
	);
	s = s.replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*$/gm, (_, heading: string) =>
		/[.!?]$/.test(heading) ? heading : `${heading}.`,
	);
	s = s.replace(/^\s*(?:[-*_]\s*){3,}$/gm, "");
	s = s.replace(/^\s*>\s?/gm, "");
	s = s.replace(/^\s*[-*+]\s+/gm, "");
	s = s.replace(/^\s*\d+[.)]\s+/gm, "");
	s = s.replace(/(\*\*|__|~~)(.*?)\1/g, "$2");
	s = s.replace(/(?<!\w)(\*|_)(?!\s)(.*?)(?<!\s)\1(?!\w)/g, "$2");
	s = s.replace(/<\/?[a-zA-Z][^>]*>/g, " ");
	s = verbalizeNumbersAndSymbols(s);
	s = s.replace(/\n{2,}/g, ". ");
	s = s.replace(/\n+/g, " ");
	s = s.replace(/\s+([.,!?;:])/g, "$1");
	s = s.replace(/([.!?])[.,]+/g, "$1");
	s = s.replace(/\s{2,}/g, " ").trim();
	return s.length > TTS_MAX_TEXT_CHARS ? s.slice(0, TTS_MAX_TEXT_CHARS) : s;
}

/** Split prepared spoken text into sentence-sized segments for fast first-audio streaming. */
export function splitSpeechSegments(preparedText: string, maxChars = 260): string[] {
	const normalized = preparedText.replace(/\s+/g, " ").trim();
	if (!normalized) return [];
	const rawSentences = (normalized.match(/[^.!?]+(?:[.!?]+["'”’)\]]*|$)/g) ?? [normalized])
		.map((s) => s.trim())
		.filter(Boolean);

	const segments: string[] = [];
	for (const sentence of rawSentences) {
		if (sentence.length <= maxChars) {
			segments.push(sentence);
			continue;
		}
		// Break oversized sentences at clause boundaries or spaces.
		let remaining = sentence;
		while (remaining.length > maxChars) {
			let cut = remaining.lastIndexOf(", ", maxChars);
			if (cut < Math.floor(maxChars * 0.4)) cut = remaining.lastIndexOf("; ", maxChars);
			if (cut < Math.floor(maxChars * 0.4)) cut = remaining.lastIndexOf(" ", maxChars);
			if (cut <= 0) cut = maxChars;
			else cut += 1;
			const part = remaining.slice(0, cut).trim();
			if (part) segments.push(part);
			remaining = remaining.slice(cut).trim();
		}
		if (remaining) segments.push(remaining);
	}
	return segments;
}

// ─── LearnHarness deterministic question formatting ─────────────────────────

interface NormalizedOption {
	label: string;
	value: string;
	description?: string;
}

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function seededRandom(seed: string): () => number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	let a = h >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function shuffleOptions<T>(options: readonly T[], rand: () => number): T[] {
	const out = [...options];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		const a = out[i]!;
		const b = out[j]!;
		out[i] = b;
		out[j] = a;
	}
	return out;
}

function normalizeOptions(raw: unknown): NormalizedOption[] {
	let list = raw;
	if (typeof list === "string") {
		try {
			const parsed: unknown = JSON.parse(list);
			if (Array.isArray(parsed)) list = parsed;
		} catch { /* ignore */ }
	}
	if (!Array.isArray(list)) return [];
	const out: NormalizedOption[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const label = typeof rec.label === "string" ? rec.label.trim() : "";
		if (!label) continue;
		const value = typeof rec.value === "string" && rec.value.trim() ? rec.value.trim() : label;
		const description = typeof rec.description === "string" && rec.description.trim() ? rec.description.trim() : undefined;
		out.push({ label, value, description });
	}
	return out;
}

const NATIVE_QUESTION_TOOLS = new Set(["quiz", "probe", "ask_user_question", "explain", "recall"]);
const ANSWERED_QUESTION_TYPES = new Set([
	"tool-quiz", "tool-probe", "tool-ask_user_question", "tool-explain", "tool-recall",
]);

interface PosedPluginQuestionSnapshot {
	questionId: string;
	pluginId: string;
	typeId: string;
	question: string;
	payload: Record<string, unknown> | null;
}

function isPluginQuestionResultDetails(details: unknown): boolean {
	if (!details || typeof details !== "object") return false;
	const kind = (details as { kind?: unknown }).kind;
	return kind === "plugin-question" || kind === "plugin-question-cancelled";
}

function extractPosedPluginSnapshot(raw: unknown): PosedPluginQuestionSnapshot | null {
	if (!raw || typeof raw !== "object") return null;
	const rec = raw as Record<string, unknown>;
	const snap = rec.status === "posed" && rec.snapshot && typeof rec.snapshot === "object"
		? (rec.snapshot as Record<string, unknown>)
		: typeof rec.questionId === "string" && rec.input && typeof rec.input === "object"
			? rec
			: null;
	if (!snap) return null;
	const questionId = typeof snap.questionId === "string" ? snap.questionId : "";
	const input = snap.input && typeof snap.input === "object" ? (snap.input as Record<string, unknown>) : null;
	const question = typeof input?.question === "string" ? input.question.trim() : "";
	if (!questionId || !question) return null;
	const payload = input?.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
		? (input.payload as Record<string, unknown>)
		: null;
	return {
		questionId,
		pluginId: typeof snap.pluginId === "string" ? snap.pluginId : "",
		typeId: typeof snap.typeId === "string" ? snap.typeId : "",
		question,
		payload,
	};
}

function hashFnv1a(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

function shufflePluginChoiceOptions(questionId: string, options: readonly string[]): string[] {
	const copy = [...options];
	let state = hashFnv1a(questionId) || 1;
	for (let i = copy.length - 1; i > 0; i--) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		const j = (state >>> 0) % (i + 1);
		const tmp = copy[i]!;
		copy[i] = copy[j]!;
		copy[j] = tmp;
	}
	return copy;
}

/** Format a pending plugin question for speech — question (and MC options) only, never reference answer/explanation. */
export function formatPluginQuestionForSpeech(snapshot: PosedPluginQuestionSnapshot): string {
	const segments: string[] = [snapshot.question];
	const rawOptions = snapshot.payload?.options;
	if (Array.isArray(rawOptions)) {
		const options = rawOptions
			.filter((o): o is string => typeof o === "string" && o.trim().length > 0)
			.map((o) => o.trim());
		if (options.length > 0) {
			const displayed = shufflePluginChoiceOptions(snapshot.questionId, options);
			for (const [i, opt] of displayed.entries()) {
				const letter = OPTION_LETTERS[i] ?? String(i + 1);
				segments.push(`Option ${letter}: ${opt}`);
			}
		}
	}
	return prepareTextForSpeech(segments.join("\n\n"));
}

function extractAnsweredPluginReference(snapshot: PosedPluginQuestionSnapshot): string | null {
	const payload = snapshot.payload;
	if (!payload) return null;
	if (typeof payload.explanation === "string" && payload.explanation.trim()) {
		return payload.explanation.trim();
	}
	if (typeof payload.correctAnswer === "string" && payload.correctAnswer.trim()) {
		return payload.correctAnswer.trim();
	}
	return null;
}

export function formatQuestionForSpeech(toolName: string, toolCallId: string, input: unknown): string {
	if (!NATIVE_QUESTION_TOOLS.has(toolName) || !input || typeof input !== "object") return "";
	const rec = input as Record<string, unknown>;
	const question = typeof rec.question === "string" ? rec.question.trim() : "";
	if (!question) return "";
	const details = typeof rec.details === "string" ? rec.details.trim() : "";
	const kind = toolName === "quiz" || toolName === "probe"
		? "quiz"
		: toolName === "explain" || toolName === "recall"
			? "explain"
			: "ask";

	const parsedOptions = kind === "explain" ? [] : normalizeOptions(rec.options);
	const displayed = kind === "quiz" ? shuffleOptions(parsedOptions, seededRandom(toolCallId)) : parsedOptions;

	const segments: string[] = [question];
	if (details) segments.push(details);
	if (displayed.length > 0) {
		for (const [i, opt] of displayed.entries()) {
			const letter = OPTION_LETTERS[i] ?? String(i + 1);
			const desc = kind !== "quiz" && opt.description ? `. ${opt.description}` : "";
			segments.push(`Option ${letter}: ${opt.label}${desc}`);
		}
	}
	return prepareTextForSpeech(segments.join("\n\n"));
}

// ─── LearnHarness session transcript & side-segment extraction ──────────────

export interface TtsPrefetchTarget {
	id: string;
	text: string;
	prepared?: boolean;
}

export interface SpeechItem {
	id: string;
	text: string;
	prepared?: boolean;
}

export interface SessionSpeechData {
	knownSegmentIds: Set<string>;
	explanationsBySegmentId: Map<string, SpeechItem>;
	latestExplanation: SpeechItem | null;
	pendingQuestion: (SpeechItem & { revealed: boolean }) | null;
	agentThinking: Array<SpeechItem & { streaming: boolean }>;
	userThinking: Array<SpeechItem>;
	answeredReferences: Array<SpeechItem>;
	prefetchTargets: TtsPrefetchTarget[];
}

function scanSideSegments(messages: SessionMessages): Map<string, string | null> {
	let segment: string | null = null;
	const byMessage = new Map<string, string | null>();
	for (const message of messages) {
		const m = message as unknown as {
			id?: string;
			role?: string;
			toolName?: string;
			isError?: boolean;
			customType?: string;
			details?: unknown;
		};
		const id = typeof m.id === "string" ? m.id : "";
		if (
			m.role === "user"
			|| (
				m.role === "toolResult"
				&& !m.isError
				&& (
					(typeof m.toolName === "string" && NATIVE_QUESTION_TOOLS.has(m.toolName))
					|| isPluginQuestionResultDetails(m.details)
				)
			)
			|| (m.role === "custom" && (m.customType === "practice-thinking" || m.customType === "practice-next" || m.customType === "plugin-question-answer" || m.customType === "plugin-problem-submission"))
		) {
			segment = null;
		} else if (m.role === "assistant" && id) {
			segment ??= id;
		}
		if (id) byMessage.set(id, segment);
	}
	return byMessage;
}

export function sideEntryPoints(
	messages: SessionMessages,
	transcript: SessionTranscript,
): Map<string, Map<number, string>> {
	const byMessage = scanSideSegments(messages);
	const out = new Map<string, Map<number, string>>();
	for (const msg of transcript) {
		if (msg.role !== "assistant") continue;
		const entries = new Map<number, string>();
		let source: string | null = null;
		let visible = false;
		for (const [index, part] of msg.parts.entries()) {
			const p = part as unknown as Record<string, unknown>;
			if (p.type === "step-start") {
				const srcId = typeof p.sourceMessageId === "string" ? p.sourceMessageId : "";
				const next = byMessage.get(srcId) ?? null;
				if (next !== source) {
					if (source && visible && !source.startsWith("c_")) entries.set(index, source);
					source = next;
					visible = false;
				}
			}
			const typeStr = typeof p.type === "string" ? p.type : "";
			visible ||= (typeStr === "text" && typeof p.text === "string" && !!p.text.trim())
				|| !!p.pluginQuestion
				|| !!p.pluginProblem
				|| typeStr === "tool-problem"
				|| (typeStr.startsWith("tool-") && NATIVE_QUESTION_TOOLS.has(typeStr.slice(5)));
		}
		if (source && visible && !source.startsWith("c_")) entries.set(msg.parts.length, source);
		out.set(msg.id, entries);
	}
	return out;
}

export function segmentSpeechText(
	parts: SessionParts,
	entries: ReadonlyMap<number, string> | undefined,
	boundaryIndex: number,
): string {
	if (!entries?.has(boundaryIndex)) return "";
	let start = 0;
	for (const index of entries.keys()) {
		if (index < boundaryIndex && index > start) start = index;
	}
	const chunks: string[] = [];
	for (let i = start; i < boundaryIndex && i < parts.length; i++) {
		const part = parts[i] as unknown as { type?: string; text?: string };
		if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
			chunks.push(part.text.trim());
		}
	}
	return chunks.join("\n\n");
}

type PendingQuestionMatch =
	| { kind: "native"; tool: string; toolCallId: string; input: unknown }
	| { kind: "plugin"; toolCallId: string; snapshot: PosedPluginQuestionSnapshot };

function findPendingQuestion(transcript: SessionTranscript): PendingQuestionMatch | null {
	for (let mi = transcript.length - 1; mi >= 0; mi--) {
		const msg = transcript[mi]!;
		for (let pi = 0; pi < msg.parts.length; pi++) {
			const part = msg.parts[pi] as unknown as {
				type?: string;
				state?: string;
				toolCallId?: string;
				input?: unknown;
				pluginQuestion?: unknown;
			};
			if (part.state !== "input-available" || typeof part.toolCallId !== "string") continue;
			const pluginSnap = extractPosedPluginSnapshot(part.pluginQuestion);
			if (pluginSnap) {
				return { kind: "plugin", toolCallId: part.toolCallId, snapshot: pluginSnap };
			}
			if (typeof part.type !== "string" || !part.type.startsWith("tool-")) continue;
			const tool = part.type.slice(5);
			if (!NATIVE_QUESTION_TOOLS.has(tool)) continue;
			return { kind: "native", tool, toolCallId: part.toolCallId, input: part.input };
		}
	}
	return null;
}

/** Extract all speech-eligible items and priority-ordered prefetch targets from a session view snapshot. */
export function extractSessionSpeechData(
	view: PluginSessionViewContext,
	prefetchLimit: number,
): SessionSpeechData {
	const sideEntries = sideEntryPoints(view.messages, view.transcript);
	const streaming = view.status === "streaming";

	// 1. Active pending question (built-in or plugin-posed)
	const pendingCall = findPendingQuestion(view.transcript);
	let pendingQuestion: (SpeechItem & { revealed: boolean }) | null = null;
	if (pendingCall) {
		const qText = pendingCall.kind === "plugin"
			? formatPluginQuestionForSpeech(pendingCall.snapshot)
			: formatQuestionForSpeech(pendingCall.tool, pendingCall.toolCallId, pendingCall.input);
		if (qText) {
			const inputRec = view.input as unknown as { type?: string; revealed?: unknown };
			const revealed = (inputRec.type === "answer" || inputRec.type === "plugin-question-answer")
				? inputRec.revealed !== false
				: true;
			pendingQuestion = {
				id: `question:${pendingCall.toolCallId}`,
				text: qText,
				prepared: true,
				revealed,
			};
		}
	}

	// 2. Explanations by side-segment ID, agent thinking, user thinking, and answered plugin references in document order.
	const knownSegmentIds = new Set<string>();
	const explanationsBySegmentId = new Map<string, SpeechItem>();
	let latestExplanation: SpeechItem | null = null;
	const agentThinking: Array<SpeechItem & { streaming: boolean }> = [];
	const userThinking: Array<SpeechItem> = [];
	const answeredReferences: Array<SpeechItem> = [];

	for (let mi = 0; mi < view.transcript.length; mi++) {
		const msg = view.transcript[mi]!;
		const isStreamingTail = streaming && mi === view.transcript.length - 1;

		if (msg.role === "user") {
			for (let pi = 0; pi < msg.parts.length; pi++) {
				const part = msg.parts[pi] as unknown as { type?: string; data?: { text?: unknown } };
				if (part.type === "data-practice-thinking" && typeof part.data?.text === "string" && part.data.text.trim()) {
					userThinking.push({
						id: `practice-thinking:${msg.id || mi}:${pi}`,
						text: part.data.text.trim(),
					});
				}
			}
			continue;
		}
		if (msg.role !== "assistant") continue;

		const entries = sideEntries.get(msg.id);
		if (entries) {
			for (const [boundary, sourceId] of entries.entries()) {
				const isTailBoundary = isStreamingTail && boundary === msg.parts.length;
				if (isTailBoundary) continue;
				knownSegmentIds.add(sourceId);
				const prose = segmentSpeechText(msg.parts, entries, boundary);
				if (prose.trim()) {
					const item: SpeechItem = { id: `explanation:${sourceId}`, text: prose };
					explanationsBySegmentId.set(sourceId, item);
					latestExplanation = item;
				}
			}
		}

		for (let pi = 0; pi < msg.parts.length; pi++) {
			const part = msg.parts[pi] as unknown as {
				type?: string;
				text?: string;
				state?: string;
				toolCallId?: string;
				pluginQuestion?: unknown;
				output?: { thinking?: unknown; note?: unknown; readingThinking?: unknown };
				result?: { details?: { thinking?: unknown; note?: unknown; readingThinking?: unknown } };
			};
			if (part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
				const isLastPart = pi === msg.parts.length - 1;
				agentThinking.push({
					id: `reasoning:${msg.id || mi}:${pi}`,
					text: part.text.trim(),
					streaming: isStreamingTail && isLastPart,
				});
			} else if (part.state === "output-available") {
				const pluginSnap = extractPosedPluginSnapshot(part.pluginQuestion);
				const isNativeAnswered = typeof part.type === "string" && ANSWERED_QUESTION_TYPES.has(part.type);
				if (isNativeAnswered || pluginSnap) {
					const ans = part.output ?? part.result?.details;
					const callId = part.toolCallId ?? `${msg.id || mi}:${pi}`;
					if (typeof ans?.readingThinking === "string" && ans.readingThinking.trim()) {
						userThinking.push({
							id: `reading-thinking:${callId}`,
							text: ans.readingThinking.trim(),
						});
					}
					const answerThinking = ans?.thinking ?? ans?.note;
					if (typeof answerThinking === "string" && answerThinking.trim()) {
						userThinking.push({
							id: `answer-thinking:${callId}`,
							text: answerThinking.trim(),
						});
					}
					if (pluginSnap) {
						const refText = extractAnsweredPluginReference(pluginSnap);
						if (refText) {
							answeredReferences.push({
								id: `reference:${pluginSnap.questionId}`,
								text: refText,
							});
						}
					}
				}
			}
		}
	}

	// 3. Priority-ordered prefetch targets (front of line = index 0):
	//    pending question first (even before reveal), then newest -> oldest explanations, references & thinking.
	const cap = Math.max(0, Math.min(TTS_PREFETCH_COUNT_MAX, Math.trunc(prefetchLimit)));
	const prefetchTargets: TtsPrefetchTarget[] = [];
	const seen = new Set<string>();
	const pushTarget = (target: SpeechItem) => {
		if (prefetchTargets.length >= cap || seen.has(target.id)) return;
		const spoken = target.prepared ? target.text.trim() : prepareTextForSpeech(target.text);
		if (!spoken) return;
		seen.add(target.id);
		prefetchTargets.push({ id: target.id, text: spoken, prepared: true });
	};

	if (pendingQuestion) pushTarget(pendingQuestion);

	for (let mi = view.transcript.length - 1; mi >= 0 && prefetchTargets.length < cap; mi--) {
		const m = view.transcript[mi]!;
		const isStreamingTail = streaming && mi === view.transcript.length - 1;
		if (m.role === "user") {
			for (let pi = m.parts.length - 1; pi >= 0 && prefetchTargets.length < cap; pi--) {
				const part = m.parts[pi] as unknown as { type?: string; data?: { text?: unknown } };
				if (part.type === "data-practice-thinking" && typeof part.data?.text === "string" && part.data.text.trim()) {
					pushTarget({ id: `practice-thinking:${m.id || mi}:${pi}`, text: part.data.text });
				}
			}
			continue;
		}
		if (m.role !== "assistant") continue;

		const entries = sideEntries.get(m.id);
		const stepBoundaries: number[] = [0];
		for (let pi = 1; pi < m.parts.length; pi++) {
			if ((m.parts[pi] as unknown as { type?: string }).type === "step-start") stepBoundaries.push(pi);
		}
		stepBoundaries.push(m.parts.length);

		for (let si = stepBoundaries.length - 2; si >= 0 && prefetchTargets.length < cap; si--) {
			const start = stepBoundaries[si]!;
			const end = stepBoundaries[si + 1]!;
			const isLastStep = si === stepBoundaries.length - 2;
			if (isStreamingTail && isLastStep) continue;

			const boundarySourceId = entries?.get(end);
			if (boundarySourceId) {
				const prose = segmentSpeechText(m.parts, entries, end);
				if (prose.trim()) pushTarget({ id: `explanation:${boundarySourceId}`, text: prose });
			}

			for (let pi = end - 1; pi >= start && prefetchTargets.length < cap; pi--) {
				const part = m.parts[pi] as unknown as {
					type?: string;
					text?: string;
					state?: string;
					toolCallId?: string;
					pluginQuestion?: unknown;
					output?: { thinking?: unknown; note?: unknown; readingThinking?: unknown };
					result?: { details?: { thinking?: unknown; note?: unknown; readingThinking?: unknown } };
				};
				if (part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
					pushTarget({ id: `reasoning:${m.id || mi}:${pi}`, text: part.text });
				} else if (part.state === "output-available") {
					const pluginSnap = extractPosedPluginSnapshot(part.pluginQuestion);
					const isNativeAnswered = typeof part.type === "string" && ANSWERED_QUESTION_TYPES.has(part.type);
					if (isNativeAnswered || pluginSnap) {
						const ans = part.output ?? part.result?.details;
						const callId = part.toolCallId ?? `${m.id || mi}:${pi}`;
						if (pluginSnap) {
							const refText = extractAnsweredPluginReference(pluginSnap);
							if (refText) pushTarget({ id: `reference:${pluginSnap.questionId}`, text: refText });
						}
						const answerThinking = ans?.thinking ?? ans?.note;
						if (typeof answerThinking === "string" && answerThinking.trim()) {
							pushTarget({ id: `answer-thinking:${callId}`, text: answerThinking });
						}
						if (typeof ans?.readingThinking === "string" && ans.readingThinking.trim()) {
							pushTarget({ id: `reading-thinking:${callId}`, text: ans.readingThinking });
						}
					}
				}
			}
		}
	}

	return {
		knownSegmentIds,
		explanationsBySegmentId,
		latestExplanation,
		pendingQuestion,
		agentThinking,
		userThinking,
		answeredReferences,
		prefetchTargets,
	};
}

/** JSON-serializable SessionSpeechData returned by the backend getSessionSpeech operation. */
export interface SerializedSessionSpeechData {
	knownSegmentIds?: string[];
	explanationsBySegmentId: Array<[string, SpeechItem]>;
	latestExplanation: SpeechItem | null;
	pendingQuestion: (SpeechItem & { revealed: boolean }) | null;
	agentThinking: Array<SpeechItem & { streaming: boolean }>;
	userThinking: Array<SpeechItem>;
	answeredReferences?: Array<SpeechItem>;
	prefetchTargets: TtsPrefetchTarget[];
}

export function serializeSessionSpeechData(data: SessionSpeechData): SerializedSessionSpeechData {
	return {
		knownSegmentIds: [...data.knownSegmentIds],
		explanationsBySegmentId: [...data.explanationsBySegmentId.entries()],
		latestExplanation: data.latestExplanation,
		pendingQuestion: data.pendingQuestion,
		agentThinking: data.agentThinking,
		userThinking: data.userThinking,
		answeredReferences: data.answeredReferences,
		prefetchTargets: data.prefetchTargets,
	};
}

export function deserializeSessionSpeechData(raw: SerializedSessionSpeechData): SessionSpeechData {
	return {
		knownSegmentIds: new Set(
			Array.isArray(raw.knownSegmentIds)
				? raw.knownSegmentIds
				: raw.explanationsBySegmentId.map(([id]) => id),
		),
		explanationsBySegmentId: new Map(raw.explanationsBySegmentId),
		latestExplanation: raw.latestExplanation,
		pendingQuestion: raw.pendingQuestion,
		agentThinking: raw.agentThinking,
		userThinking: raw.userThinking,
		answeredReferences: Array.isArray(raw.answeredReferences) ? raw.answeredReferences : [],
		prefetchTargets: raw.prefetchTargets,
	};
}

/** Extract the active LearnHarness session ID from a pathname like "/chat/<id>". */
export function sessionIdFromPathname(pathname: string): string | null {
	const match = /^\/chat\/([^/?#]+)$/.exec(pathname);
	if (!match) return null;
	const raw = match[1]!;
	if (!raw || raw === "new") return null;
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/**
 * Project persisted ChatRecord.messages (LhMessage[]) into speech data.
 * Used as an activation-scoped fallback whenever the Top Bar item is overflowed
 * into LearnHarness's "More plugin actions" (...) menu and thus not mounted.
 */
export function extractSessionSpeechDataFromRecord(
	messages: readonly unknown[],
	prefetchLimit: number,
): SessionSpeechData {
	const outputErrors = new Set<string>();
	for (const raw of messages) {
		const m = raw as { role?: unknown; toolName?: unknown; isError?: unknown; toolCallId?: unknown };
		if (m.role === "toolResult" && m.toolName === "send_to_user" && m.isError === true && typeof m.toolCallId === "string") {
			outputErrors.add(m.toolCallId);
		}
	}

	type ProjectedPart = Record<string, unknown>;
	type ProjectedMsg = { id: string; role: "user" | "assistant"; parts: ProjectedPart[] };
	const transcript: ProjectedMsg[] = [];

	const findToolPart = (toolCallId: string): ProjectedPart | undefined => {
		for (let i = transcript.length - 1; i >= 0; i--) {
			const parts = transcript[i]!.parts;
			for (let p = parts.length - 1; p >= 0; p--) {
				const part = parts[p]!;
				if (typeof part.type === "string" && part.type.startsWith("tool-") && part.toolCallId === toolCallId) {
					return part;
				}
			}
		}
		return undefined;
	};

	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		const id = typeof m.id === "string" ? m.id : "";
		const role = typeof m.role === "string" ? m.role : "";

		if (role === "user") {
			transcript.push({ id, role: "user", parts: [] });
			continue;
		}

		if (role === "custom") {
			const customType = typeof m.customType === "string" ? m.customType : "";
			if (customType === "practice-thinking") {
				transcript.push({
					id,
					role: "user",
					parts: [{ type: "data-practice-thinking", id: `pt_${id}`, data: m.details }],
				});
			} else if (
				customType === "graph-context"
				|| customType === "probe-handoff"
				|| customType === "subagent-steer"
				|| customType === "subagent-abort"
				|| customType === "plugin-problem-submission"
				|| customType === "practice-next"
			) {
				// Breaks consecutive assistant grouping just like LearnHarness's projectView.
				transcript.push({ id, role: "user", parts: [] });
			}
			continue;
		}

		if (role === "toolResult") {
			const toolCallId = typeof m.toolCallId === "string" ? m.toolCallId : "";
			if (!toolCallId) continue;
			const part = findToolPart(toolCallId);
			if (!part) continue;
			const toolName = typeof part.type === "string" && part.type.startsWith("tool-") ? part.type.slice(5) : "";
			const isPlaceholderTool = NATIVE_QUESTION_TOOLS.has(toolName) || toolName === "problem" || Boolean(part.pluginQuestion);
			if (m.isError === true) {
				part.state = "output-error";
			} else if (isPlaceholderTool && m.details == null) {
				part.state = "input-available";
			} else {
				part.state = "output-available";
				part.output = m.details;
			}
			continue;
		}

		if (role === "assistant") {
			const content = Array.isArray(m.content) ? m.content : [];
			const stopReason = typeof m.stopReason === "string" ? m.stopReason : "";
			const lhQuestions = m.lhQuestions && typeof m.lhQuestions === "object" && !Array.isArray(m.lhQuestions)
				? (m.lhQuestions as Record<string, unknown>)
				: null;
			const reasoning: ProjectedPart[] = [];
			const rest: ProjectedPart[] = [];
			let textN = 0;
			let reasoningN = 0;

			for (const [contentIndex, rawBlock] of content.entries()) {
				if (!rawBlock || typeof rawBlock !== "object") continue;
				const block = rawBlock as Record<string, unknown>;
				if (block.type === "text" && typeof block.text === "string") {
					rest.push({ type: "text", id: `${id}-t${textN++}`, text: block.text, state: "done" });
				} else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
					reasoning.push({ type: "reasoning", id: `${id}-r${reasoningN++}`, text: block.thinking, state: "done" });
				} else if (block.type === "toolCall" && typeof block.name === "string") {
					const callId = typeof block.id === "string" ? block.id : "";
					if (block.name === "send_to_user") {
						if (stopReason === "error" || stopReason === "aborted") continue;
						if (callId && outputErrors.has(callId)) continue;
						const args = block.arguments && typeof block.arguments === "object"
							? (block.arguments as { message?: unknown })
							: null;
						if (typeof args?.message === "string" && args.message.trim()) {
							rest.push({ type: "text", id: `${id}-t${textN++}`, text: args.message, state: "done" });
						}
						continue;
					}
					const part: ProjectedPart = {
						type: `tool-${block.name}`,
						toolCallId: callId,
						input: block.arguments,
						state: "input-available",
					};
					const pqRaw = lhQuestions?.[String(contentIndex)];
					if (pqRaw && typeof pqRaw === "object") {
						const pqRec = pqRaw as Record<string, unknown>;
						if (typeof pqRec.questionId === "string") {
							part.pluginQuestion = { status: "posed", snapshot: pqRec };
						} else {
							part.pluginQuestion = { status: "attempt", attempt: pqRec };
						}
						part.sourceMessageId = id;
						part.sourceContentIndex = contentIndex;
					} else if (NATIVE_QUESTION_TOOLS.has(block.name)) {
						part.sourceMessageId = id;
						part.sourceContentIndex = contentIndex;
					}
					rest.push(part);
				}
			}

			const parts = [...reasoning, ...rest];
			if (parts.length === 0) continue;
			const last = transcript[transcript.length - 1];
			if (last && last.role === "assistant") {
				last.parts.push({ type: "step-start", sourceMessageId: id }, ...parts);
			} else {
				transcript.push({ id, role: "assistant", parts: [{ type: "step-start", sourceMessageId: id }, ...parts] });
			}
		}
	}

	const syntheticView = {
		sessionId: "",
		kind: "teaching",
		title: "",
		status: "idle",
		messages,
		transcript,
		input: { type: "text", revealed: true },
	} as unknown as PluginSessionViewContext;

	return extractSessionSpeechData(syntheticView, prefetchLimit);
}
