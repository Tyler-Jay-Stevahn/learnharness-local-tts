/**
 * Browser-side gapless Web Audio streaming controller, sliding-window LRU clip
 * cache, and background pre-synthesis queue with explicit-Play preemption.
 */
import {
	clampTtsVolume,
	DEFAULT_TTS_SPEED,
	DEFAULT_TTS_VOICE,
	DEFAULT_TTS_VOLUME,
	prepareTextForSpeech,
	splitSpeechSegments,
	type SynthesizeSegmentResponse,
	type TtsPrefetchTarget,
	type TtsSpeed,
	type TtsVoiceId,
} from "./shared.ts";

export type TtsPhase = "idle" | "loading" | "playing";

export interface TtsSnapshot {
	activeId: string | null;
	phase: TtsPhase;
	errorId: string | null;
	error: string | null;
}

export interface TtsToggleOptions {
	prepared?: boolean;
	voice?: TtsVoiceId;
	speed?: TtsSpeed;
	onMissingModel?: () => void;
}

export interface TtsPrefetchOptions {
	voice: TtsVoiceId;
	speed: TtsSpeed;
	limit: number;
}

export interface TtsPlaybackSession {
	enqueue: (samples: Float32Array, sampleRate: number) => Promise<void> | void;
	finish: () => void;
	stop: () => void;
}

export interface TtsAudioPlayer {
	warm?: () => void;
	setVolume?: (volumePercent: number) => void;
	start: (onIdle: () => void) => TtsPlaybackSession;
}

export interface TtsRpcClient {
	synthesizeSegment: (input: {
		text: string;
		voice: TtsVoiceId;
		speed: TtsSpeed;
		requestKey: string;
	}) => Promise<SynthesizeSegmentResponse>;
	cancelSynthesis: (requestKey?: string) => Promise<void>;
}

const INITIAL: TtsSnapshot = { activeId: null, phase: "idle", errorId: null, error: null };
const DEFAULT_MAX_CACHE_ENTRIES = 20;
const MAX_CACHED_SAMPLES = 24_000 * 300; // ~5 minutes at 24 kHz

export function pcm16Base64ToFloat32(base64: string): Float32Array {
	const binary = atob(base64);
	const byteLength = binary.length;
	const bytes = new Uint8Array(byteLength);
	for (let i = 0; i < byteLength; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	const sampleCount = Math.floor(byteLength / 2);
	const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
	const out = new Float32Array(sampleCount);
	for (let i = 0; i < sampleCount; i++) {
		out[i] = view.getInt16(i * 2, true) / 32768;
	}
	return out;
}

export function createWebAudioPlayer(initialVolume = DEFAULT_TTS_VOLUME): TtsAudioPlayer {
	let currentVolume = clampTtsVolume(initialVolume) ?? DEFAULT_TTS_VOLUME;
	let sharedCtx: AudioContext | null = null;
	let gainNode: GainNode | null = null;
	let limiterNode: DynamicsCompressorNode | null = null;

	function ensureGraph(): { ctx: AudioContext; destination: AudioNode } {
		if (!sharedCtx || sharedCtx.state === "closed") {
			sharedCtx = new AudioContext();
			gainNode = sharedCtx.createGain();
			gainNode.gain.value = currentVolume / 100;
			if (typeof sharedCtx.createDynamicsCompressor === "function") {
				limiterNode = sharedCtx.createDynamicsCompressor();
				limiterNode.threshold.value = -1;
				limiterNode.knee.value = 6;
				limiterNode.ratio.value = 12;
				limiterNode.attack.value = 0.003;
				limiterNode.release.value = 0.15;
				gainNode.connect(limiterNode);
				limiterNode.connect(sharedCtx.destination);
			} else {
				limiterNode = null;
				gainNode.connect(sharedCtx.destination);
			}
		}
		return { ctx: sharedCtx, destination: gainNode ?? sharedCtx.destination };
	}

	return {
		warm() {
			if (typeof AudioContext === "undefined") return;
			const { ctx } = ensureGraph();
			if (ctx.state === "suspended") void ctx.resume().catch(() => {});
		},
		setVolume(volumePercent: number) {
			const clamped = clampTtsVolume(volumePercent) ?? DEFAULT_TTS_VOLUME;
			currentVolume = clamped;
			if (sharedCtx && sharedCtx.state !== "closed" && gainNode) {
				const gain = clamped / 100;
				if (typeof gainNode.gain.setTargetAtTime === "function") {
					gainNode.gain.setTargetAtTime(gain, sharedCtx.currentTime, 0.015);
				} else {
					gainNode.gain.value = gain;
				}
			}
		},
		start(onIdle: () => void): TtsPlaybackSession {
			const { ctx, destination } = ensureGraph();
			if (ctx.state === "suspended") void ctx.resume().catch(() => {});
			const activeSources = new Set<AudioBufferSourceNode>();
			let nextTime = 0;
			let finished = false;
			let stopped = false;

			return {
				async enqueue(samples: Float32Array, sampleRate: number) {
					if (stopped || samples.length === 0) return;
					if (ctx.state === "suspended") {
						try { await ctx.resume(); } catch { /* ignore */ }
						if (stopped) return;
					}
					const buffer = ctx.createBuffer(1, samples.length, sampleRate);
					const copy = new Float32Array(samples.length);
					copy.set(samples);
					buffer.copyToChannel(copy, 0);
					const source = ctx.createBufferSource();
					source.buffer = buffer;
					source.connect(destination);
					const startAt = Math.max(ctx.currentTime + 0.015, nextTime);
					nextTime = startAt + buffer.duration;
					activeSources.add(source);
					source.onended = () => {
						activeSources.delete(source);
						if (!stopped && finished && activeSources.size === 0) onIdle();
					};
					source.start(startAt);
				},
				finish() {
					finished = true;
					if (!stopped && activeSources.size === 0) onIdle();
				},
				stop() {
					stopped = true;
					for (const source of activeSources) {
						source.onended = null;
						try { source.stop(); } catch { /* ignore */ }
						try { source.disconnect(); } catch { /* ignore */ }
					}
					activeSources.clear();
				},
			};
		},
	};
}

function concatSamples(chunks: readonly Float32Array[], totalLength: number): Float32Array {
	const merged = new Float32Array(totalLength);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.length;
	}
	return merged;
}

function isModelMissingError(error: unknown): boolean {
	return error instanceof Error && error.message.includes("TTS_MODEL_MISSING:");
}

function isCancelledError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const msg = error.message.toLowerCase();
	return error.name === "AbortError" || msg.includes("cancelled") || msg.includes("superseded");
}

function cleanErrorMessage(error: unknown): string {
	if (!(error instanceof Error)) return "Text-to-speech failed";
	return error.message.replace(/^TTS_MODEL_MISSING:\s*/, "");
}

export function createTtsController(
	rpc: TtsRpcClient,
	player: TtsAudioPlayer = createWebAudioPlayer(),
	defaultMaxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
) {
	let snapshot: TtsSnapshot = INITIAL;
	let gen = 0;
	let activeRequestKey: string | null = null;
	let activeSession: TtsPlaybackSession | null = null;
	let explicitStreaming = false;

	let cacheLimit = defaultMaxCacheEntries;
	const cache = new Map<string, { sampleRate: number; samples: Float32Array }>();
	const listeners = new Set<(snap: TtsSnapshot) => void>();

	interface QueuedItem {
		key: string;
		text: string;
		voice: TtsVoiceId;
		speed: TtsSpeed;
	}
	let prefetchQueue: QueuedItem[] = [];
	let pinnedWindowKeys: string[] = [];
	let prefetchInFlight: { key: string; requestKey: string } | null = null;
	let prefetchGen = 0;
	const prefetchFailed = new Set<string>();

	const publish = (next: TtsSnapshot) => {
		snapshot = next;
		for (const listener of listeners) {
			try { listener(snapshot); } catch { /* isolate UI listeners */ }
		}
	};

	function cacheKeyFor(voice: TtsVoiceId, speed: TtsSpeed, spoken: string): string {
		return `${voice}|${speed}|${spoken}`;
	}

	function evictExcess() {
		if (cacheLimit <= 0) {
			cache.clear();
			return;
		}
		if (cache.size <= cacheLimit) return;
		const pinnedSet = new Set(pinnedWindowKeys);
		for (const key of cache.keys()) {
			if (cache.size <= cacheLimit) return;
			if (!pinnedSet.has(key)) cache.delete(key);
		}
		for (let i = pinnedWindowKeys.length - 1; i >= 0 && cache.size > cacheLimit; i--) {
			cache.delete(pinnedWindowKeys[i]!);
		}
		while (cache.size > cacheLimit) {
			const oldest = cache.keys().next().value;
			if (oldest === undefined) break;
			cache.delete(oldest);
		}
	}

	function getCached(key: string) {
		const hit = cache.get(key);
		if (!hit) return undefined;
		cache.delete(key);
		cache.set(key, hit);
		return hit;
	}

	function setCached(key: string, entry: { sampleRate: number; samples: Float32Array }) {
		if (cacheLimit <= 0 || entry.samples.length === 0 || entry.samples.length > MAX_CACHED_SAMPLES) return;
		cache.delete(key);
		cache.set(key, entry);
		evictExcess();
	}

	function cancelPrefetchInFlight() {
		prefetchGen++;
		if (prefetchInFlight) {
			const reqKey = prefetchInFlight.requestKey;
			prefetchInFlight = null;
			void rpc.cancelSynthesis(reqKey).catch(() => {});
		}
	}

	function nextUncachedPrefetch(): QueuedItem | undefined {
		return prefetchQueue.find((item) => !cache.has(item.key) && !prefetchFailed.has(item.key));
	}

	function pumpPrefetch() {
		if (explicitStreaming || prefetchInFlight) return;
		const next = nextUncachedPrefetch();
		if (!next) return;

		const myPrefetchGen = ++prefetchGen;
		const requestKey = `prefetch:${myPrefetchGen}`;
		prefetchInFlight = { key: next.key, requestKey };

		void (async () => {
			try {
				const segments = splitSpeechSegments(next.text);
				let sampleRate = 24_000;
				const collected: Float32Array[] = [];
				let totalSamples = 0;

				for (const segment of segments) {
					if (myPrefetchGen !== prefetchGen || explicitStreaming) return;
					const res = await rpc.synthesizeSegment({
						text: segment,
						voice: next.voice,
						speed: next.speed,
						requestKey,
					});
					if (myPrefetchGen !== prefetchGen || explicitStreaming) return;
					sampleRate = res.sampleRate || sampleRate;
					const samples = pcm16Base64ToFloat32(res.pcm16Base64);
					if (samples.length > 0) {
						if (totalSamples + samples.length <= MAX_CACHED_SAMPLES) collected.push(samples);
						totalSamples += samples.length;
					}
				}
				if (myPrefetchGen !== prefetchGen) return;
				if (totalSamples > 0 && totalSamples <= MAX_CACHED_SAMPLES) {
					setCached(next.key, { sampleRate, samples: concatSamples(collected, totalSamples) });
				} else {
					prefetchFailed.add(next.key);
				}
			} catch (error) {
				if (myPrefetchGen !== prefetchGen) return;
				if (isModelMissingError(error)) {
					prefetchQueue = [];
				} else if (!isCancelledError(error)) {
					prefetchFailed.add(next.key);
				}
			} finally {
				if (prefetchInFlight?.requestKey === requestKey) {
					prefetchInFlight = null;
				}
				if (myPrefetchGen === prefetchGen) {
					pumpPrefetch();
				}
			}
		})();
	}

	function syncPrefetch(targets: readonly TtsPrefetchTarget[], options: TtsPrefetchOptions) {
		const limit = Math.max(1, Math.trunc(options.limit));
		cacheLimit = limit;
		const nextQueue: QueuedItem[] = [];
		const seenKeys = new Set<string>();
		for (const target of targets) {
			if (nextQueue.length >= limit) break;
			const spoken = target.prepared ? target.text.trim() : prepareTextForSpeech(target.text);
			if (!spoken) continue;
			const key = cacheKeyFor(options.voice, options.speed, spoken);
			if (seenKeys.has(key)) continue;
			seenKeys.add(key);
			nextQueue.push({ key, text: spoken, voice: options.voice, speed: options.speed });
		}
		prefetchQueue = nextQueue;
		pinnedWindowKeys = nextQueue.map((item) => item.key);
		evictExcess();

		const headUncached = nextUncachedPrefetch();
		if (prefetchInFlight && (!headUncached || prefetchInFlight.key !== headUncached.key)) {
			cancelPrefetchInFlight();
		}
		pumpPrefetch();
	}

	function clearPrefetch() {
		cancelPrefetchInFlight();
		prefetchQueue = [];
		pinnedWindowKeys = [];
		prefetchFailed.clear();
		cacheLimit = defaultMaxCacheEntries;
		evictExcess();
	}

	function cleanupMedia() {
		if (activeRequestKey) {
			const reqKey = activeRequestKey;
			activeRequestKey = null;
			void rpc.cancelSynthesis(reqKey).catch(() => {});
		}
		explicitStreaming = false;
		if (activeSession) {
			activeSession.stop();
			activeSession = null;
		}
	}

	function stop() {
		gen++;
		cleanupMedia();
		if (snapshot.activeId !== null || snapshot.phase !== "idle") {
			publish(INITIAL);
		}
		pumpPrefetch();
	}

	async function toggle(id: string, rawText: string, options: TtsToggleOptions = {}) {
		if (snapshot.activeId === id && snapshot.phase !== "idle") {
			stop();
			return;
		}
		const spoken = options.prepared ? rawText.trim() : prepareTextForSpeech(rawText);
		if (!spoken) {
			stop();
			return;
		}
		const voice = options.voice ?? DEFAULT_TTS_VOICE;
		const speed = options.speed ?? DEFAULT_TTS_SPEED;
		const cacheKey = cacheKeyFor(voice, speed, spoken);

		const myGen = ++gen;
		cleanupMedia();
		player.warm?.();

		const cached = getCached(cacheKey);
		if (cached) {
			const session = player.start(() => {
				if (myGen !== gen) return;
				activeSession = null;
				publish(INITIAL);
			});
			activeSession = session;
			publish({ activeId: id, phase: "playing", errorId: null, error: null });
			try {
				await session.enqueue(cached.samples, cached.sampleRate);
				if (myGen !== gen) return;
				session.finish();
			} catch (error) {
				if (myGen !== gen) return;
				cleanupMedia();
				publish({
					activeId: null,
					phase: "idle",
					errorId: id,
					error: cleanErrorMessage(error),
				});
			}
			return;
		}

		explicitStreaming = true;
		cancelPrefetchInFlight();
		const requestKey = `play:${myGen}`;
		activeRequestKey = requestKey;
		publish({ activeId: id, phase: "loading", errorId: null, error: null });

		try {
			const segments = splitSpeechSegments(spoken);
			let sampleRate = 24_000;
			let playbackSession: TtsPlaybackSession | null = null;
			const collected: Float32Array[] = [];
			let totalSamples = 0;

			for (const segment of segments) {
				if (myGen !== gen) return;
				const res = await rpc.synthesizeSegment({ text: segment, voice, speed, requestKey });
				if (myGen !== gen) return;
				sampleRate = res.sampleRate || sampleRate;
				const samples = pcm16Base64ToFloat32(res.pcm16Base64);
				if (samples.length === 0) continue;
				if (!playbackSession) {
					playbackSession = player.start(() => {
						if (myGen !== gen) return;
						activeSession = null;
						publish(INITIAL);
					});
					activeSession = playbackSession;
				}
				if (snapshot.phase !== "playing") {
					publish({ activeId: id, phase: "playing", errorId: null, error: null });
				}
				if (totalSamples + samples.length <= MAX_CACHED_SAMPLES) {
					collected.push(samples);
				}
				totalSamples += samples.length;
				await playbackSession.enqueue(samples, sampleRate);
			}

			if (myGen !== gen) return;
			if (!playbackSession || totalSamples === 0) {
				cleanupMedia();
				publish({ activeId: null, phase: "idle", errorId: id, error: "Could not synthesize speech for this text" });
				return;
			}
			if (collected.length > 0 && totalSamples <= MAX_CACHED_SAMPLES) {
				setCached(cacheKey, { sampleRate, samples: concatSamples(collected, totalSamples) });
			}
			activeRequestKey = null;
			playbackSession.finish();
		} catch (error) {
			if (myGen !== gen) return;
			if (isModelMissingError(error)) {
				cleanupMedia();
				publish(INITIAL);
				options.onMissingModel?.();
				return;
			}
			if (isCancelledError(error)) {
				publish(INITIAL);
				return;
			}
			cleanupMedia();
			publish({
				activeId: null,
				phase: "idle",
				errorId: id,
				error: cleanErrorMessage(error),
			});
		} finally {
			if (myGen === gen) {
				explicitStreaming = false;
				if (activeRequestKey === requestKey) activeRequestKey = null;
				pumpPrefetch();
			}
		}
	}

	return {
		toggle,
		stop,
		syncPrefetch,
		clearPrefetch,
		warm: () => player.warm?.(),
		setVolume: (volumePercent: number) => player.setVolume?.(volumePercent),
		cacheSize: () => cache.size,
		cachedKeys: () => [...cache.keys()],
		getSnapshot: () => snapshot,
		subscribe(listener: (snap: TtsSnapshot) => void) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
	};
}

export type TtsController = ReturnType<typeof createTtsController>;
