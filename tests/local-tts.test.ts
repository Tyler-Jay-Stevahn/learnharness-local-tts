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
	clampTtsVolume,
	DEFAULT_TTS_SETTINGS,
	deserializeSessionSpeechData,
	extractSessionSpeechData,
	extractSessionSpeechDataFromRecord,
	formatQuestionForSpeech,
	formatTtsVolume,
	parseTtsVolumeInput,
	prepareTextForSpeech,
	serializeSessionSpeechData,
	sessionIdFromPathname,
	splitSpeechSegments,
} from "../src/shared.ts";
import { createTtsController, createWebAudioPlayer, pcm16Base64ToFloat32, type TtsAudioPlayer } from "../src/tts-player.ts";

function encodePcm16Base64(sampleCount: number): string {
	const buf = Buffer.alloc(sampleCount * 2);
	for (let i = 0; i < sampleCount; i++) {
		buf.writeInt16LE(1000, i * 2);
	}
	return buf.toString("base64");
}

function createFakePlayer(): { player: TtsAudioPlayer; enqueued: number[]; stopped: number; finished: number; volumes: number[] } {
	const state = { enqueued: [] as number[], stopped: 0, finished: 0, volumes: [] as number[] };
	const player: TtsAudioPlayer = {
		warm() {},
		setVolume(volumePercent) {
			state.volumes.push(volumePercent);
		},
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
	return {
		player,
		...state,
		get enqueued() { return state.enqueued; },
		get stopped() { return state.stopped; },
		get finished() { return state.finished; },
		get volumes() { return state.volumes; },
	};
}

test("prepareTextForSpeech handles units, LaTeX, and sentence-ending integers", () => {
	const text = prepareTextForSpeech(
		"During a climb, coolant drops to **101 kPa** on Day 1. Meanwhile, $\\frac{1}{2} + 2^2 = 4.5$.",
	);
	assert.match(text, /one hundred one kilopascals/);
	assert.match(text, /Day one\./);
	assert.match(text, /one over two plus two squared equals four point five\./);
});

test("prepareTextForSpeech verbalizes decades, ranges, LaTeX temperatures, negatives, and embedded digits", () => {
	const text = prepareTextForSpeech(
		"Oklahoma's reservoirs were built between the 1930s and 1970's, spanning 1800s, 1900s, 1910s, 2000s, 2010s, 2020s, the '30s, mid-70s, and 1950s–1970s. Extremes hit $+115^\\circ\\text{F}$ to $-15^\\circ\\text{F}$, rainfall $50\\text{–}56\\text{ inches}$, $-0.5$, CO2, H2O, 3D, and v1.0.",
	);
	assert.match(text, /between the nineteen thirties and nineteen seventies/);
	assert.match(text, /eighteen hundreds, nineteen hundreds, nineteen tens, two thousands, twenty tens, twenty twenties/);
	assert.match(text, /the thirties, mid-seventies, and nineteen fifties to nineteen seventies/);
	assert.match(text, /plus one hundred fifteen degrees Fahrenheit to minus fifteen degrees Fahrenheit/);
	assert.match(text, /fifty to fifty six inches/);
	assert.match(text, /minus zero point five/);
	assert.match(text, /CO two, H two O, three D, and v one point zero/);
	assert.doesNotMatch(text, /\d/);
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
		assert.equal(store.read().volume, 100);

		const saved = store.patch({ voice: "bm_daniel", speed: 1.25, volume: 450, prefetch: true, prefetchCount: 99, inlineButtons: false });
		assert.equal(saved.voice, "bm_daniel");
		assert.equal(saved.speed, 1.25);
		assert.equal(saved.volume, 300);
		assert.equal(saved.prefetch, true);
		assert.equal(saved.prefetchCount, 50);
		assert.equal(saved.inlineButtons, false);

		const muted = store.patch({ volume: -20 });
		assert.equal(muted.volume, 0);

		const boosted = store.patch({ volume: 175 });
		assert.equal(boosted.volume, 175);

		const reloaded = createSettingsStore(dir).read();
		assert.deepEqual(reloaded, boosted);
		assert.equal(clampTtsPrefetchCount(0), 1);
		assert.equal(clampTtsVolume(0), 0);
		assert.equal(clampTtsVolume(301), 300);
		assert.equal(parseTtsVolumeInput("0"), 0);
		assert.equal(parseTtsVolumeInput("0%"), 0);
		assert.equal(parseTtsVolumeInput(" 225 % "), 225);
		assert.equal(parseTtsVolumeInput("150.4%"), 150);
		assert.equal(parseTtsVolumeInput("500%"), 300);
		assert.equal(parseTtsVolumeInput("-10%"), 0);
		assert.equal(parseTtsVolumeInput(""), undefined);
		assert.equal(parseTtsVolumeInput("abc"), undefined);
		assert.equal(parseTtsVolumeInput("150px"), undefined);
		assert.equal(formatTtsVolume(150), "150%");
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

	// Second click hits cache without re-synthesizing even after changing volume
	controller.setVolume(225);
	assert.deepEqual(fake.volumes, [225]);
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

test("extractSessionSpeechDataFromRecord projects persisted ChatRecord messages accurately", () => {
	assert.equal(sessionIdFromPathname("/chat/abc-123"), "abc-123");
	assert.equal(sessionIdFromPathname("/chat/new"), null);
	assert.equal(sessionIdFromPathname("/settings"), null);

	const persistedMessages = [
		{ id: "u1", role: "user", content: "How does an engine breathe?" },
		{
			id: "m1",
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "Plan the intake explanation." },
				{ type: "text", text: "First explanation about intake." },
				{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "What opens first?" } },
			],
		},
		{
			id: "tr1",
			role: "toolResult",
			toolCallId: "q1",
			toolName: "quiz",
			isError: false,
			details: { answer: "Intake valve", readingThinking: "I think intake opens.", thinking: "Downward stroke pulls air." },
		},
		{
			id: "m2",
			role: "assistant",
			content: [
				{ type: "toolCall", id: "su1", name: "send_to_user", arguments: { message: "Second explanation via send_to_user." } },
				{ type: "toolCall", id: "q2", name: "ask_user_question", arguments: { question: "Why does pressure drop?" } },
			],
		},
		{
			id: "tr2",
			role: "toolResult",
			toolCallId: "q2",
			toolName: "ask_user_question",
			isError: false,
			details: null,
		},
	];

	const data = extractSessionSpeechDataFromRecord(persistedMessages, 5);
	const roundTripped = deserializeSessionSpeechData(serializeSessionSpeechData(data));

	assert.equal(roundTripped.explanationsBySegmentId.get("m1")?.text, "First explanation about intake.");
	assert.equal(roundTripped.explanationsBySegmentId.get("m2")?.text, "Second explanation via send_to_user.");
	assert.equal(roundTripped.knownSegmentIds.has("m1"), true);
	assert.equal(roundTripped.knownSegmentIds.has("m2"), true);
	assert.equal(roundTripped.pendingQuestion?.id, "question:q2");
	assert.equal(roundTripped.pendingQuestion?.text, "Why does pressure drop?");
	assert.equal(roundTripped.agentThinking.length, 1);
	assert.equal(roundTripped.userThinking.length, 2);
	assert.equal(roundTripped.prefetchTargets[0]?.id, "question:q2");
	assert.equal(roundTripped.prefetchTargets[1]?.id, "explanation:m2");

	// Prose-less probe/question segments are still tracked in knownSegmentIds so fallback DOM polling never loops.
	const probeOnly = [
		{ id: "u0", role: "user", content: "Start" },
		{
			id: "m_probe",
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "Ask a probe first." },
				{ type: "toolCall", id: "p1", name: "probe", arguments: { question: "What do you know already?" } },
			],
		},
		{ id: "tr_p1", role: "toolResult", toolCallId: "p1", toolName: "probe", isError: false, details: { answer: "A bit" } },
	];
	const probeData = deserializeSessionSpeechData(serializeSessionSpeechData(extractSessionSpeechDataFromRecord(probeOnly, 1)));
	assert.equal(probeData.explanationsBySegmentId.has("m_probe"), false);
	assert.equal(probeData.knownSegmentIds.has("m_probe"), true);
});

test("plugin questions support pending read-aloud (question only), side-segment splits, and answered reference answers", () => {
	const pendingFreeRecall = [
		{ id: "u1", role: "user", content: "Teach me top-down planning." },
		{
			id: "m1",
			role: "assistant",
			content: [
				{ type: "text", text: "First explanation before free recall." },
				{
					type: "toolCall",
					id: "pq1",
					name: "adaptive_explain",
					arguments: {
						type: "check",
						nodeId: "n1",
						question: "Why does sizing upstream by machine count inflate demand?",
						payload: { correctAnswer: "SECRET REFERENCE ANSWER THAT MUST NOT BE READ WHILE PENDING" },
					},
				},
			],
			lhQuestions: {
				"1": {
					protocolVersion: 1,
					pluginId: "adaptive-quizzing",
					typeId: "free-recall",
					label: "Recall check",
					variant: "teach",
					questionId: "qid-1",
					contractVersion: 1,
					input: {
						type: "check",
						nodeId: "n1",
						question: "Why does sizing upstream by machine count inflate demand?",
						payload: { correctAnswer: "SECRET REFERENCE ANSWER THAT MUST NOT BE READ WHILE PENDING" },
					},
				},
			},
		},
	];

	const whilePending = extractSessionSpeechDataFromRecord(pendingFreeRecall, 5);
	assert.equal(whilePending.pendingQuestion?.id, "question:pq1");
	assert.ok(whilePending.pendingQuestion?.text.includes("inflate demand"));
	assert.ok(!whilePending.pendingQuestion?.text.includes("SECRET REFERENCE ANSWER"));
	assert.equal(whilePending.answeredReferences.length, 0);

	// Now answer the plugin question and add a follow-up explanation + pending plugin MC question
	const afterAnswered = [
		...pendingFreeRecall,
		{
			id: "tr1",
			role: "toolResult",
			toolCallId: "pq1",
			toolName: "adaptive_explain",
			isError: false,
			details: {
				kind: "plugin-question",
				questionId: "qid-1",
				pluginId: "adaptive-quizzing",
				typeId: "free-recall",
				contractVersion: 1,
				answer: { response: "Because rounding up adds spare capacity.", dontKnow: false },
				readingThinking: "Let me double check the math.",
			},
		},
		{
			id: "m2",
			role: "assistant",
			content: [
				{ type: "text", text: "Follow-up explanation right after free recall." },
				{
					type: "toolCall",
					id: "pq2",
					name: "adaptive_quiz",
					arguments: {
						type: "check",
						nodeId: "n2",
						question: "Which stage sets the demand?",
						payload: {
							options: ["Final target", "Raw ore"],
							correctAnswer: "Final target",
							explanation: "HIDDEN EXPLANATION UNTIL ANSWERED",
						},
					},
				},
			],
			lhQuestions: {
				"1": {
					protocolVersion: 2,
					requiresGrading: true,
					pluginId: "adaptive-quizzing",
					typeId: "multiple-choice",
					label: "Multiple choice",
					variant: "teach",
					questionId: "qid-2",
					contractVersion: 1,
					input: {
						type: "check",
						nodeId: "n2",
						question: "Which stage sets the demand?",
						payload: {
							options: ["Final target", "Raw ore"],
							correctAnswer: "Final target",
							explanation: "HIDDEN EXPLANATION UNTIL ANSWERED",
						},
					},
				},
			},
		},
	];

	const data = deserializeSessionSpeechData(serializeSessionSpeechData(extractSessionSpeechDataFromRecord(afterAnswered, 6)));
	assert.equal(data.explanationsBySegmentId.get("m1")?.text, "First explanation before free recall.");
	assert.equal(data.explanationsBySegmentId.get("m2")?.text, "Follow-up explanation right after free recall.");
	assert.equal(data.answeredReferences.length, 1);
	assert.equal(data.answeredReferences[0]?.id, "reference:qid-1");
	assert.ok(data.answeredReferences[0]?.text.includes("SECRET REFERENCE ANSWER"));
	assert.equal(data.userThinking.length, 1);
	assert.equal(data.pendingQuestion?.id, "question:pq2");
	assert.ok(data.pendingQuestion?.text.includes("Which stage sets the demand"));
	assert.ok(data.pendingQuestion?.text.includes("Option A:"));
	assert.ok(!data.pendingQuestion?.text.includes("HIDDEN EXPLANATION"));
});

test("createWebAudioPlayer routes audio through GainNode and limiter and updates volume live", async () => {
	const originalAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
	const connections: Array<[string, string]> = [];
	const targetCalls: Array<[number, number, number]> = [];
	let gainValue = -1;

	class FakeAudioContext {
		state = "running";
		currentTime = 1.5;
		destination = { name: "destination" };
		createGain() {
			return {
				name: "gain",
				gain: {
					get value() { return gainValue; },
					set value(v: number) { gainValue = v; },
					setTargetAtTime(v: number, start: number, tc: number) {
						gainValue = v;
						targetCalls.push([v, start, tc]);
					},
				},
				connect(dest: { name: string }) { connections.push(["gain", dest.name]); },
			};
		}
		createDynamicsCompressor() {
			return {
				name: "limiter",
				threshold: { value: 0 },
				knee: { value: 0 },
				ratio: { value: 0 },
				attack: { value: 0 },
				release: { value: 0 },
				connect(dest: { name: string }) { connections.push(["limiter", dest.name]); },
			};
		}
		createBuffer(_channels: number, length: number, sampleRate: number) {
			return {
				duration: length / sampleRate,
				copyToChannel() {},
			};
		}
		createBufferSource() {
			return {
				buffer: null as unknown,
				onended: null as (() => void) | null,
				connect(dest: { name: string }) { connections.push(["source", dest.name]); },
				start() {},
				stop() {},
				disconnect() {},
			};
		}
		resume() { return Promise.resolve(); }
	}

	(globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
	try {
		const player = createWebAudioPlayer(150);
		const session = player.start(() => {});
		await session.enqueue(new Float32Array([0.2, -0.2]), 24_000);
		assert.equal(gainValue, 1.5);
		assert.deepEqual(connections, [
			["gain", "limiter"],
			["limiter", "destination"],
			["source", "gain"],
		]);

		player.setVolume?.(0);
		assert.equal(gainValue, 0);
		player.setVolume?.(450);
		assert.equal(gainValue, 3);
		assert.equal(targetCalls.length, 2);
		session.stop();
	} finally {
		if (originalAudioContext === undefined) {
			delete (globalThis as { AudioContext?: unknown }).AudioContext;
		} else {
			(globalThis as { AudioContext?: unknown }).AudioContext = originalAudioContext;
		}
	}
});
