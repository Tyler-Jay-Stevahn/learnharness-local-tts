/** LearnHarness Local Text-to-Speech frontend entrypoint. */
import type { PluginFrontendContext, PluginSessionViewContext } from "learnharness-plugin-api";
import { ICON_LOADER, ICON_STOP, ICON_VOLUME } from "./icons.ts";
import { createSessionDomBridge } from "./session-dom.ts";
import { mountSettingsView } from "./settings-ui.ts";
import {
	DEFAULT_TTS_SETTINGS,
	deserializeSessionSpeechData,
	sessionIdFromPathname,
	type LocalTtsStatus,
	type SerializedSessionSpeechData,
	type SessionSpeechData,
	type SynthesizeSegmentResponse,
	type TtsPluginSettings,
} from "./shared.ts";
import { createTtsController } from "./tts-player.ts";

export function activate(ctx: PluginFrontendContext) {
	let cachedSettings: TtsPluginSettings = { ...DEFAULT_TTS_SETTINGS };
	let latestData: SessionSpeechData | null = null;
	let activeLiveViewReader: (() => PluginSessionViewContext | undefined) | null = null;
	const statusListeners = new Set<(status: LocalTtsStatus) => void>();
	const settingsListeners = new Set<(settings: TtsPluginSettings) => void>();
	const speechDataListeners = new Set<() => void>();

	const controller = createTtsController({
		synthesizeSegment: (input) => ctx.call<SynthesizeSegmentResponse>("synthesizeSegment", input),
		cancelSynthesis: async (requestKey) => {
			await ctx.call("cancelSynthesis", requestKey ? { requestKey } : {});
		},
	});
	controller.setVolume(cachedSettings.volume);

	const notifyStatus = (status: LocalTtsStatus) => {
		cachedSettings = status.settings;
		controller.setVolume(cachedSettings.volume);
		for (const listener of statusListeners) listener(status);
		for (const listener of settingsListeners) listener(status.settings);
	};

	const notifySettings = (settings: TtsPluginSettings) => {
		cachedSettings = settings;
		controller.setVolume(cachedSettings.volume);
		for (const listener of settingsListeners) listener(settings);
	};

	const openSettings = () => {
		ctx.app.openSettings();
	};

	// Activation-scoped session DOM bridge: stays active even when the Top Bar overflows into "...".
	const domBridge = createSessionDomBridge({
		getSessionId: () => sessionIdFromPathname(ctx.app.pathname()),
		readLiveView: () => activeLiveViewReader?.(),
		async fetchSessionSpeech(sessionId) {
			const raw = await ctx.call<SerializedSessionSpeechData | null>("getSessionSpeech", { sessionId });
			return raw ? deserializeSessionSpeechData(raw) : null;
		},
		getSettings: () => cachedSettings,
		controller,
		onMissingModel: openSettings,
		onSpeechDataChange(data) {
			latestData = data;
			for (const listener of speechDataListeners) listener();
		},
	});

	let lastPrefetchCount = cachedSettings.prefetchCount;
	const onSettingsChange = (next: TtsPluginSettings) => {
		if (next.prefetchCount !== lastPrefetchCount) {
			lastPrefetchCount = next.prefetchCount;
			domBridge.invalidateSession();
		} else {
			domBridge.refresh();
		}
	};
	settingsListeners.add(onSettingsChange);

	ctx.onNotification((event) => {
		if (event.topic === "status" && event.data && typeof event.data === "object" && "model" in event.data && "settings" in event.data) {
			notifyStatus(event.data as LocalTtsStatus);
		} else if (event.topic === "settings" && event.data && typeof event.data === "object" && "voice" in event.data) {
			notifySettings(event.data as TtsPluginSettings);
		}
	});

	ctx.onAppEvent((event) => {
		if (event.type !== "turn-settled" && event.type !== "record-changed") return;
		const activeSessionId = sessionIdFromPathname(ctx.app.pathname());
		if (activeSessionId && event.chatId !== activeSessionId) return;
		domBridge.invalidateSession();
	});

	ctx.onResync(() => {
		void ctx.call<LocalTtsStatus>("getStatus").then(notifyStatus).catch(() => {});
		domBridge.invalidateSession();
	});

	// Warm initial settings snapshot on activation.
	void ctx.call<TtsPluginSettings>("getSettings").then(notifySettings).catch(() => {});

	// 1. Plugin Settings page
	ctx.registerSettings((container, signal) => mountSettingsView(container, signal, {
		ui: ctx.ui,
		getStatus: async () => {
			const s = await ctx.call<LocalTtsStatus>("getStatus");
			notifyStatus(s);
			return s;
		},
		downloadModel: async () => {
			const s = await ctx.call<LocalTtsStatus>("downloadModel");
			notifyStatus(s);
			return s;
		},
		cancelDownload: async () => {
			const s = await ctx.call<LocalTtsStatus>("cancelDownload");
			notifyStatus(s);
			return s;
		},
		removeModel: async () => {
			const s = await ctx.call<LocalTtsStatus>("removeModel");
			notifyStatus(s);
			return s;
		},
		saveSettings: async (patch) => {
			const next = await ctx.call<TtsPluginSettings>("saveSettings", patch);
			notifySettings(next);
			return next;
		},
		subscribeStatus(listener) {
			statusListeners.add(listener);
			return () => { statusListeners.delete(listener); };
		},
		controller,
	}));

	// 2. Selection toolbar action ("Read aloud" beside Ask and Cite)
	ctx.registerSelectionAction({
		id: "read-selection",
		name: "Read aloud",
		icon: ICON_VOLUME,
		run(selection) {
			const text = selection.text.trim();
			if (!text) return;
			controller.warm();
			void controller.toggle(`selection:${selection.sessionId}:${text.slice(0, 64)}`, text, {
				voice: cachedSettings.voice,
				speed: cachedSettings.speed,
				onMissingModel: openSettings,
			});
		},
	});

	// 3. Session Top Bar item (may mount directly in the bar or inside the "..." overflow menu)
	ctx.registerTopBarItem({
		id: "tts-session-controls",
		label: "Read aloud",
		width: 84,
		sessions: ["teaching", "practice"],
		mount(container, context) {
			const { signal } = context;

			const liveReader = () => {
				const actionCtx = context.readContext();
				return actionCtx?.surface === "session" ? actionCtx.view : undefined;
			};
			activeLiveViewReader = liveReader;

			const slot = document.createElement("div");
			slot.className = "lh-tts-topbar-slot";
			container.appendChild(slot);

			const topBarBtn = ctx.ui.mountButton(
				slot,
				{
					label: "Read",
					icon: ICON_VOLUME,
					variant: "outline",
					size: "sm",
					disabled: true,
					title: "No explanation or question to read yet",
					onClick() {
						const snap = controller.getSnapshot();
						if (snap.phase !== "idle") {
							controller.stop();
							return;
						}
						const target = latestData?.pendingQuestion?.revealed
							? latestData.pendingQuestion
							: latestData?.latestExplanation ?? null;
						if (!target) return;
						controller.warm();
						void controller.toggle(target.id, target.text, {
							prepared: !!target.prepared,
							voice: cachedSettings.voice,
							speed: cachedSettings.speed,
							onMissingModel: openSettings,
						});
					},
				},
				{ signal },
			);

			const updateTopBar = () => {
				if (signal.aborted) return;
				const snap = controller.getSnapshot();
				const active = snap.phase !== "idle";
				const loading = snap.phase === "loading";
				const target = latestData?.pendingQuestion?.revealed
					? latestData.pendingQuestion
					: latestData?.latestExplanation ?? null;

				topBarBtn.update({
					disabled: !active && !target,
					icon: loading ? ICON_LOADER : active ? ICON_STOP : ICON_VOLUME,
					label: loading ? "Loading…" : active ? "Stop" : "Read",
					variant: active ? "secondary" : "outline",
					title: active
						? "Stop reading aloud"
						: target
							? "Read latest explanation or question aloud"
							: "No explanation or question to read yet",
				});
			};

			const unsubPlayer = controller.subscribe(updateTopBar);
			speechDataListeners.add(updateTopBar);
			domBridge.refresh();
			updateTopBar();

			const cleanup = () => {
				if (activeLiveViewReader === liveReader) {
					activeLiveViewReader = null;
				}
				speechDataListeners.delete(updateTopBar);
				unsubPlayer();
				topBarBtn.dispose();
				slot.remove();
			};
			signal.addEventListener("abort", cleanup, { once: true });
			return cleanup;
		},
	});

	ctx.cleanup(() => {
		activeLiveViewReader = null;
		settingsListeners.delete(onSettingsChange);
		speechDataListeners.clear();
		domBridge.dispose();
		controller.stop();
		controller.clearPrefetch();
		statusListeners.clear();
		settingsListeners.clear();
	});
}
