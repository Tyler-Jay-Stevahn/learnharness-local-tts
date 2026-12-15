/** Isolated Kokoro TTS worker. This is the ONLY module that loads sherpa-onnx-node. */
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { loadKokoroLexicon, textToPhonemeCodepoints } from "./g2p.ts";

interface SherpaAudio {
	samples: Float32Array;
	sampleRate: number;
}

interface SherpaOfflineTts {
	sampleRate: number;
	generateAsync(request: Record<string, unknown>): Promise<SherpaAudio>;
}

interface SherpaOnnxModule {
	OfflineTts: {
		createAsync(config: Record<string, unknown>): Promise<SherpaOfflineTts>;
	};
}

interface LoadedBundle {
	key: string;
	bundle: Promise<{
		tts: SherpaOfflineTts;
		lexicon: Map<string, string>;
		validTokens: Set<string>;
	}>;
}

const MAX_TEXT_CHARS = 20_000;
let loaded: LoadedBundle | null = null;
let activeId: number | null = null;
let cancelledId: number | null = null;
let busy = false;

/** Cap ONNX CPU threads to 6 to avoid thread-contention slowdowns on high-core CPUs. */
function optimalThreads(): number {
	const count = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
	return Math.min(6, Math.max(2, Math.floor(count / 2)));
}

function loadSherpaOnnx(): SherpaOnnxModule {
	const hostRoot = process.env.LH_TTS_HOST_ROOT || process.cwd();
	const candidates = [
		() => createRequire(path.join(hostRoot, "package.json"))("sherpa-onnx-node") as SherpaOnnxModule,
		() => createRequire(path.join(process.cwd(), "package.json"))("sherpa-onnx-node") as SherpaOnnxModule,
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		() => require("sherpa-onnx-node") as SherpaOnnxModule,
	];
	let lastError: unknown;
	for (const attempt of candidates) {
		try {
			const mod = attempt();
			if (mod?.OfflineTts) return mod;
		} catch (error) {
			lastError = error;
		}
	}
	const detail = lastError instanceof Error ? lastError.message : String(lastError ?? "not found");
	throw new Error(`Could not load sherpa-onnx-node from LearnHarness runtime (${detail})`);
}

function ttsFor(dir: string, accent: "us" | "gb") {
	const key = `${dir}|${accent === "gb" ? "gb" : "us"}`;
	if (loaded && loaded.key === key) return loaded.bundle;
	const sherpa = loadSherpaOnnx();
	const lexiconUs = path.join(dir, "lexicon-us-en.txt");
	const lexiconGb = path.join(dir, "lexicon-gb-en.txt");
	const lexicon = accent === "gb" ? `${lexiconGb},${lexiconUs}` : `${lexiconUs},${lexiconGb}`;
	const bundle = (async () => {
		const tts = await sherpa.OfflineTts.createAsync({
			model: {
				kokoro: {
					model: path.join(dir, "model.onnx"),
					voices: path.join(dir, "voices.bin"),
					tokens: path.join(dir, "tokens.txt"),
					lexicon,
				},
				numThreads: optimalThreads(),
				provider: "cpu",
				debug: 0,
			},
			maxNumSentences: 1,
		});
		const g2p = loadKokoroLexicon(dir, accent);
		return { tts, lexicon: g2p.lexicon, validTokens: g2p.validTokens };
	})();
	loaded = { key, bundle };
	bundle.catch(() => {
		if (loaded?.bundle === bundle) loaded = null;
	});
	return bundle;
}

function validateArgs(text: unknown, sid: unknown, speed: unknown) {
	if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT_CHARS) {
		throw new Error("Invalid text for speech synthesis");
	}
	return {
		text: text.trim(),
		sid: typeof sid === "number" && Number.isInteger(sid) && sid >= 0 ? sid : 3,
		speed: typeof speed === "number" && Number.isFinite(speed) && speed > 0 ? speed : 1.0,
	};
}

function float32ToPcm16Bytes(samples: Float32Array): Uint8Array {
	const out = new Uint8Array(samples.length * 2);
	const view = new DataView(out.buffer);
	for (let i = 0; i < samples.length; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]!));
		const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
		view.setInt16(i * 2, int16, true);
	}
	return out;
}

function buildGenerateRequest(
	text: string,
	opts: { sid: number; speed: number },
	lexicon: Map<string, string>,
	validTokens: Set<string>,
) {
	const phonemeCodepoints = textToPhonemeCodepoints(text, lexicon, validTokens);
	if (phonemeCodepoints.length > 0) {
		return {
			text: "",
			sid: opts.sid,
			speed: opts.speed,
			generationConfig: {
				sid: opts.sid,
				speed: opts.speed,
				phonemeCodepoints,
			},
		};
	}
	return { text, sid: opts.sid, speed: opts.speed };
}

function reply(message: Record<string, unknown>) {
	if (process.connected && typeof process.send === "function") {
		process.send(message, (error) => {
			if (error) process.exit(1);
		});
	}
}

async function synthesizePcm(id: number, dir: string, rawText: unknown, rawSid: unknown, rawSpeed: unknown, accent: "us" | "gb") {
	const opts = validateArgs(rawText, rawSid, rawSpeed);
	const { tts, lexicon, validTokens } = await ttsFor(dir, accent);
	if (cancelledId === id) {
		reply({ id, cancelled: true });
		return;
	}
	const chunks: Float32Array[] = [];
	let totalSamples = 0;
	const audio = await tts.generateAsync({
		...buildGenerateRequest(opts.text, opts, lexicon, validTokens),
		onProgress(info: { samples?: Float32Array }) {
			if (cancelledId === id) return 0;
			if (info?.samples && info.samples.length > 0) {
				const copy = new Float32Array(info.samples.length);
				copy.set(info.samples);
				chunks.push(copy);
				totalSamples += copy.length;
			}
			return 1;
		},
	});
	if (cancelledId === id) {
		reply({ id, cancelled: true });
		return;
	}
	const sampleRate = audio?.sampleRate || tts.sampleRate || 24_000;
	let merged: Float32Array;
	if (totalSamples > 0) {
		merged = new Float32Array(totalSamples);
		let offset = 0;
		for (const c of chunks) {
			merged.set(c, offset);
			offset += c.length;
		}
	} else if (audio?.samples && audio.samples.length > 0) {
		merged = audio.samples;
	} else {
		throw new Error("Could not synthesize speech for this text");
	}
	reply({ id, sampleRate, pcm16: float32ToPcm16Bytes(merged) });
}

interface WorkerRequest {
	type?: string;
	id?: number;
	dir?: string;
	text?: string;
	sid?: number;
	speed?: number;
	accent?: "us" | "gb";
}

process.on("message", async (message: WorkerRequest) => {
	if (!message) return;
	if (message.type === "cancel") {
		if (activeId === message.id) cancelledId = message.id ?? null;
		return;
	}
	if (message.type !== "synthesize-pcm") return;
	const id = message.id ?? 0;
	if (busy) {
		reply({ id, error: "On-device speech synthesis is busy" });
		return;
	}
	busy = true;
	activeId = id;
	cancelledId = null;
	try {
		await synthesizePcm(id, message.dir ?? "", message.text, message.sid, message.speed, message.accent === "gb" ? "gb" : "us");
	} catch (error) {
		reply({ id, error: error instanceof Error ? error.message : String(error) });
	} finally {
		if (activeId === id) activeId = null;
		if (cancelledId === id) cancelledId = null;
		busy = false;
	}
});

process.on("disconnect", () => process.exit(0));
