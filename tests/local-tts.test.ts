import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PluginSessionViewContext } from "learnharness-plugin-api";
import { phonemizeWord, textToPhonemeCodepoints } from "../src/g2p.ts";
import { createLocalTtsModel, type LocalTtsModelSpec } from "../src/model.ts";
import { createSettingsStore } from "../src/settings-store.ts";
import {
	clampTtsPrefetchCount,
	DEFAULT_TTS_SETTINGS,
	extractSessionSpeechData,
	formatQuestionForSpeech,
	prepareTextForSpeech,
	splitSpeechSegments,
} from "../src/shared.ts";
import { createTtsController, pcm16Base64ToFloat32, type TtsAudioPlayer } from "../src/tts-player.ts";

function encodePcm16Base64(sampleCount: number): string {
	const buf = Buffer.alloc(sampleCount * 2);
	for (let i = 0; i < sampleCount; i++) {
		buf.writeInt16LE(1000, i * 2);
	}
	return buf.toString("base64");
}

function createFakePlayer(): { player: TtsAudioPlayer; enqueued: number[]; stopped: number; finished: number } {
	const state = { enqueued: [] as number[], stopped: 0, finished: 0 };
	const player: TtsAudioPlayer = {
		warm() {},
		start(onIdle) {
			return {
				enqueue(samples) {
					state.enqueued.push(samples.length);
				},
				finish() {
					state.finished++;
					onIdle();
				},
				stop() {
					state.stopped++;
				},
			};
		},
	};
	return { player, ...state, get enqueued() { return state.enqueued; }, get stopped() { return state.stopped; }, get finished() { return state.finished; } };
}

test("prepareTextForSpeech handles units, LaTeX, and sentence-ending integers", () => {
	const text = prepareTextForSpeech(
		"During a climb, coolant drops to **101 kPa** on Day 1. Meanwhile, $\\frac{1}{2} + 2^2 = 4.5$.",
	);
	assert.match(text, /one hundred one kilopascals/);
	assert.match(text, /Day one\./);
	assert.match(text, /one over two plus two squared equals four point five\./);
});

test("splitSpeechSegments splits multi-sentence text cleanly", () => {
	const segments = splitSpeechSegments("First sentence. Second sentence! Third one?");
	assert.deepEqual(segments, ["First sentence.", "Second sentence!", "Third one?"]);
});

test("formatQuestionForSpeech reads question, details, and shuffled quiz options", () => {
	const spoken = formatQuestionForSpeech("quiz", "call_abc", {
		question: "What breaks first?",
		details: "At 101 kPa.",
		options: [
			{ label: "Boiling point drops", value: "a" },
			{ label: "Pump stops", value: "b" },
		],
		correctAnswer: "a",
	});
	assert.match(spoken, /^What breaks first\?/);
	assert.match(spoken, /At one hundred one kilopascals\./);
	assert.match(spoken, /Option A:/);
	assert.match(spoken, /Option B:/);
});

test("g2p phonemizes possessives, plurals, acronyms, and fallback words without dropping", () => {
	const lexicon = new Map<string, string>([
		["engine", "ˈɛnʤᵻn"],
		["cool", "kˈul"],
		["system", "sˈɪstəm"],
		["drop", "dɹˈɑp"],
		["a", "A"],
		["p", "pˈi"],
		["i", "ˈI"],
	]);
	assert.equal(phonemizeWord("engine's", lexicon), "ˈɛnʤᵻnz");
	assert.equal(phonemizeWord("cooling", lexicon), "kˈulɪŋ");
	assert.equal(phonemizeWord("systems", lexicon), "sˈɪstəmz");
	assert.equal(phonemizeWord("API", lexicon), "A pˈi ˈI");
	assert.ok(phonemizeWord("thermoflux", lexicon).length > 0);

	const codepoints = textToPhonemeCodepoints("An engine's cooling systems.", lexicon, new Set());
	assert.equal(codepoints.length, 1);
	assert.ok(codepoints[0]!.length > 5);
});

test("settings store validates, clamps, and persists atomically", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-tts-settings-"));
	try {
		const store = createSettingsStore(dir);
		assert.deepEqual(store.read(), DEFAULT_TTS_SETTINGS);

		const saved = store.patch({ voice: "bm_daniel", speed: 1.25, prefetch: true, prefetchCount: 99, inlineButtons: false });
		assert.equal(saved.voice, "bm_daniel");
		assert.equal(saved.speed, 1.25);
		assert.equal(saved.prefetch, true);
		assert.equal(saved.prefetchCount, 50);
		assert.equal(saved.inlineButtons, false);

		const reloaded = createSettingsStore(dir).read();
		assert.deepEqual(reloaded, saved);
		assert.equal(clampTtsPrefetchCount(0), 1);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("extractSessionSpeechData puts pending question at front of prefetch window and maps segments", () => {
	const view = {
		sessionId: "s1",
		kind: "teaching",
		title: "Cooling",
		status: "ready",
		reconciliation: "ready",
		busy: false,
		compacting: false,
		phase: "teach",
		contextTokens: 100,
		queuedSteers: [],
		composer: { text: "" },
		input: { type: "answer", revealed: true, expanded: true, available: true },
		messages: [
			{ id: "m1", role: "assistant" },
			{ id: "m2", role: "user" },
			{ id: "m3", role: "assistant" },
		],
		transcript: [
			{
				id: "v1",
				role: "assistant",
				parts: [
					{ type: "step-start", sourceMessageId: "m1" },
					{ type: "reasoning", text: "Thinking about pressure." },
					{ type: "text", text: "First explanation." },
					{ type: "step-start", sourceMessageId: "m3" },
					{ type: "text", text: "Second explanation." },
					{
						type: "tool-quiz",
						state: "input-available",
						toolCallId: "q1",
						input: {
							question: "Why does pressure help?",
							options: [{ label: "Raises boiling point", value: "a" }],
							correctAnswer: "a",
						},
					},
				],
			},
		],
	} as unknown as PluginSessionViewContext;

	const data = extractSessionSpeechData(view, 5);
	assert.equal(data.pendingQuestion?.id, "question:q1");
	assert.equal(data.explanationsBySegmentId.get("m1")?.text, "First explanation.");
	assert.equal(data.explanationsBySegmentId.get("m3")?.text, "Second explanation.");
	assert.equal(data.agentThinking.length, 1);
	assert.equal(data.prefetchTargets[0]?.id, "question:q1");
	assert.equal(data.prefetchTargets[1]?.id, "explanation:m3");
});

test("controller streams per-sentence, caches clips, and evicts oldest outside sliding window", async () => {
	const calls: string[] = [];
	const fake = createFakePlayer();
	const controller = createTtsController(
		{
			async synthesizeSegment({ text }) {
				calls.push(text);
				return { sampleRate: 24_000, pcm16Base64: encodePcm16Base64(120) };
			},
			async cancelSynthesis() {},
		},
		fake.player,
		2,
	);

	assert.equal(pcm16Base64ToFloat32(encodePcm16Base64(4)).length, 4);

	await controller.toggle("clip1", "Sentence one. Sentence two.");
	assert.deepEqual(calls, ["Sentence one.", "Sentence two."]);
	assert.equal(controller.cacheSize(), 1);

	// Second click hits cache without re-synthesizing
	await controller.toggle("clip1", "Sentence one. Sentence two.");
	assert.equal(calls.length, 2);

	// Prefetch sliding window of 2 evicts oldest when a 3rd arrives at the front
	controller.syncPrefetch(
		[
			{ id: "n3", text: "Newest clip.", prepared: true },
			{ id: "n2", text: "Middle clip.", prepared: true },
		],
		{ voice: "af_heart", speed: 1.0, limit: 2 },
	);
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(controller.cacheSize(), 2);
	const keys = controller.cachedKeys();
	assert.ok(keys.some((k) => k.endsWith("Newest clip.")));
	assert.ok(keys.some((k) => k.endsWith("Middle clip.")));
	assert.ok(!keys.some((k) => k.endsWith("Sentence one. Sentence two.")));
});

test("model manager verifies SHA-256 and swaps atomically", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-tts-model-"));
	try {
		const payload = Buffer.from("fake-kokoro-weights");
		const sha256 = createHash("sha256").update(payload).digest("hex");
		const spec: LocalTtsModelSpec = {
			id: "test-model",
			label: "Test",
			repo: "example/test",
			revision: "abc123",
			files: [{ name: "model.onnx", size: payload.length, sha256 }],
		};
		const model = createLocalTtsModel({
			spec,
			dir: path.join(dir, "test-model"),
			fetchImpl: async () => new Response(payload, { status: 200 }),
		});
		assert.equal(model.status().state, "missing");
		await model.download();
		assert.equal(model.status().state, "ready");
		assert.ok(model.directory());
		await model.remove();
		assert.equal(model.status().state, "missing");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
