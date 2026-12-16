/** LearnHarness Local Text-to-Speech frontend entrypoint. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { ICON_LOADER, ICON_STOP, ICON_VOLUME } from "./icons.ts";
import { createSessionDomBridge } from "./session-dom.ts";
import { mountSettingsView } from "./settings-ui.ts";
import {
	DEFAULT_TTS_SETTINGS,
	type LocalTtsStatus,
	type SessionSpeechData,
	type SynthesizeSegmentResponse,
	type TtsPluginSettings,
} from "./shared.ts";
import { createTtsController } from "./tts-player.ts";

export function activate(ctx: PluginFrontendContext) {
	let cachedSettings: TtsPluginSettings = { ...DEFAULT_TTS_SETTINGS };
	const statusListeners = new Set<(status: LocalTtsStatus) => void>();
	const settingsListeners = new Set<(settings: TtsPluginSettings) => void>();

	const controller = createTtsController({
		synthesizeSegment: (input) => ctx.call<SynthesizeSegmentResponse>("synthesizeSegment", input),
		cancelSynthesis: async (requestKey) => {
			await ctx.call("cancelSynthesis", requestKey ? { requestKey } : {});
		},
	});

	const notifyStatus = (status: LocalTtsStatus) => {
		cachedSettings = status.settings;
		for (const listener of statusListeners) listener(status);
		for (const listener of settingsListeners) listener(status.settings);
	};

	const notifySettings = (settings: TtsPluginSettings) => {
		cachedSettings = settings;
		for (const listener of settingsListeners) listener(settings);
	};

	ctx.onNotification((event) => {
		if (event.topic === "status" && event.data && typeof event.data === "object" && "model" in event.data && "settings" in event.data) {
			notifyStatus(event.data as LocalTtsStatus);
		} else if (event.topic === "settings" && event.data && typeof event.data === "object" && "voice" in event.data) {
			notifySettings(event.data as TtsPluginSettings);
		}
	});

	ctx.onResync(() => {
		void ctx.call<LocalTtsStatus>("getStatus").then(notifyStatus).catch(() => {});
	});

	// Warm initial settings snapshot on activation.
	void ctx.call<TtsPluginSettings>("getSettings").then(notifySettings).catch(() => {});

	const openSettings = () => {
		ctx.app.openSettings();
	};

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

	// 3. Session Top Bar item + inline session DOM speaker buttons + background pre-synthesis
	ctx.registerTopBarItem({
		id: "tts-session-controls",
		label: "Read aloud",
		width: 112,
		sessions: ["teaching", "practice"],
		mount(container, context) {
			const { signal } = context;
			let latestData: SessionSpeechData | null = null;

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

			const domBridge = createSessionDomBridge({
				readContext: () => {
					const actionCtx = context.readContext();
					return actionCtx?.surface === "session" ? actionCtx.view : undefined;
				},
				getSettings: () => cachedSettings,
				controller,
				onMissingModel: openSettings,
				onSpeechDataChange(data) {
					latestData = data;
					updateTopBar();
				},
			});

			const unsubPlayer = controller.subscribe(updateTopBar);
			const onSettingsChange = () => { domBridge.refresh(); };
			settingsListeners.add(onSettingsChange);
			const unsubEvents = ctx.onAppEvent(() => { domBridge.refresh(); });

			updateTopBar();

			const cleanup = () => {
				settingsListeners.delete(onSettingsChange);
				unsubPlayer();
				unsubEvents();
				domBridge.dispose();
				topBarBtn.dispose();
				slot.remove();
			};
			signal.addEventListener("abort", cleanup, { once: true });
			return cleanup;
		},
	});

	ctx.cleanup(() => {
		controller.stop();
		controller.clearPrefetch();
		statusListeners.clear();
		settingsListeners.clear();
	});
}
