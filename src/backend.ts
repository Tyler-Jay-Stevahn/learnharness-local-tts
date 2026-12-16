/** LearnHarness Local Text-to-Speech backend entrypoint. */
import { createRequire } from "node:module";
import path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { createLocalTtsModel, KOKORO_V1_0 } from "./model.ts";
import { createLocalSynthesizer } from "./runtime.ts";
import { createSettingsStore } from "./settings-store.ts";
import {
	DEFAULT_TTS_SPEED,
	DEFAULT_TTS_VOICE,
	extractSessionSpeechDataFromRecord,
	isTtsSpeed,
	isTtsVoiceId,
	serializeSessionSpeechData,
	TTS_MAX_TEXT_CHARS,
	ttsVoiceById,
	type LocalTtsStatus,
	type SerializedSessionSpeechData,
	type SynthesizeSegmentResponse,
} from "./shared.ts";

function checkSherpaRuntime(): { ready: boolean; error?: string } {
	try {
		const hostRequire = createRequire(path.join(process.cwd(), "package.json"));
		hostRequire.resolve("sherpa-onnx-node");
		return { ready: true };
	} catch {
		try {
			require.resolve("sherpa-onnx-node");
			return { ready: true };
		} catch {
			return {
				ready: false,
				error: "LearnHarness's bundled sherpa-onnx-node runtime was not found. Requires LearnHarness 0.9.0+.",
			};
		}
	}
}

export function activate(ctx: PluginBackendContext) {
	const runtimeCheck = checkSherpaRuntime();
	const settingsStore = createSettingsStore(ctx.dataDirectory);
	const modelDir = path.join(ctx.dataDirectory, "models", KOKORO_V1_0.id);
	const workerPath = path.join(ctx.directory, "worker.cjs");

	const buildStatus = (): LocalTtsStatus => ({
		model: model.status(),
		settings: settingsStore.read(),
		runtimeReady: runtimeCheck.ready,
		...(runtimeCheck.error ? { runtimeError: runtimeCheck.error } : {}),
	});

	const model = createLocalTtsModel({
		spec: KOKORO_V1_0,
		dir: modelDir,
		onStateChange: () => {
			ctx.events.emit("status", buildStatus());
		},
	});

	const synthesizer = createLocalSynthesizer({
		workerPath,
		hostRoot: process.cwd(),
	});

	ctx.cleanup(async () => {
		await model.cancelDownload().catch(() => {});
		await synthesizer.stop().catch(() => {});
	});

	ctx.handle("getStatus", () => buildStatus());

	ctx.handle("getSettings", () => settingsStore.read());

	ctx.handle("saveSettings", (input) => {
		const next = settingsStore.patch(input);
		ctx.events.emit("settings", next);
		ctx.events.emit("status", buildStatus());
		return next;
	});

	ctx.handle("downloadModel", () => {
		void model.download().catch(() => {});
		return buildStatus();
	});

	ctx.handle("cancelDownload", async () => {
		await model.cancelDownload();
		return buildStatus();
	});

	ctx.handle("removeModel", async () => {
		await synthesizer.stop();
		await model.remove();
		return buildStatus();
	});

	ctx.handle("getSessionSpeech", (input): SerializedSessionSpeechData | null => {
		const rec = input && typeof input === "object" ? (input as { sessionId?: unknown }) : {};
		const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
		if (!sessionId) return null;
		try {
			const session = ctx.learning?.getSession(sessionId);
			if (!session || !Array.isArray(session.messages)) return null;
			const saved = settingsStore.read();
			return serializeSessionSpeechData(extractSessionSpeechDataFromRecord(session.messages, saved.prefetchCount));
		} catch {
			return null;
		}
	});

	ctx.handle("cancelSynthesis", (input) => {
		const rec = input && typeof input === "object" ? (input as { requestKey?: unknown }) : {};
		const key = typeof rec.requestKey === "string" ? rec.requestKey : undefined;
		synthesizer.cancel(key);
		return { ok: true };
	});

	ctx.handle("synthesizeSegment", async (input): Promise<SynthesizeSegmentResponse> => {
		if (!runtimeCheck.ready) {
			throw new Error(runtimeCheck.error ?? "sherpa-onnx-node runtime is unavailable");
		}
		const dir = model.directory();
		if (!dir) {
			throw new Error("TTS_MODEL_MISSING: Download the Kokoro v1.0 voice model in Local Text-to-Speech settings first.");
		}
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Invalid synthesis request");
		}
		const rec = input as Record<string, unknown>;
		const rawText = typeof rec.text === "string" ? rec.text.trim() : "";
		if (!rawText || rawText.length > TTS_MAX_TEXT_CHARS) {
			throw new Error("Invalid text for speech synthesis");
		}
		const saved = settingsStore.read();
		const voiceId = isTtsVoiceId(rec.voice) ? rec.voice : saved.voice ?? DEFAULT_TTS_VOICE;
		const speed = isTtsSpeed(rec.speed) ? rec.speed : saved.speed ?? DEFAULT_TTS_SPEED;
		const requestKey = typeof rec.requestKey === "string" ? rec.requestKey : undefined;
		const voice = ttsVoiceById(voiceId);

		const { sampleRate, pcm16 } = await synthesizer.synthesizePcm(
			{ dir, text: rawText, sid: voice.sid, speed, accent: voice.accent },
			ctx.signal,
			requestKey,
		);
		return {
			sampleRate,
			pcm16Base64: Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString("base64"),
		};
	});
}
