/** Plugin Settings page: Kokoro model manager, Voice picker + previews, Speed, Prefetch, and Inline buttons. */
import { ICON_CHEVRON_DOWN, ICON_LOADER, ICON_PLAY, ICON_STOP } from "./icons.ts";
import {
	clampTtsPrefetchCount,
	isTtsSpeed,
	isTtsVoiceId,
	TTS_PREFETCH_COUNT_MAX,
	TTS_PREFETCH_COUNT_MIN,
	TTS_SPEEDS,
	TTS_VOICES,
	ttsSpeedLabel,
	ttsVoiceById,
	voicePreviewText,
	type LocalTtsStatus,
	type TtsPluginSettings,
	type TtsSpeed,
	type TtsVoiceId,
} from "./shared.ts";
import type { TtsController, TtsSnapshot } from "./tts-player.ts";

const PREVIEW_PREFIX = "local-tts-preview:";

function formatMb(bytes: number): string {
	return `${Math.round(bytes / 1_000_000)} MB`;
}

export interface SettingsViewDeps {
	getStatus: () => Promise<LocalTtsStatus>;
	downloadModel: () => Promise<LocalTtsStatus>;
	cancelDownload: () => Promise<LocalTtsStatus>;
	removeModel: () => Promise<LocalTtsStatus>;
	saveSettings: (patch: Partial<TtsPluginSettings>) => Promise<TtsPluginSettings>;
	subscribeStatus: (listener: (status: LocalTtsStatus) => void) => () => void;
	controller: TtsController;
}

export function mountSettingsView(container: HTMLElement, signal: AbortSignal, deps: SettingsViewDeps): () => void {
	let status: LocalTtsStatus | null = null;
	let actionBusy = false;
	let saving = false;
	let errorText: string | null = null;
	let openMenu: "voice" | "speed" | null = null;

	const root = document.createElement("div");
	root.className = "lh-tts-settings";
	container.appendChild(root);

	// ─── Row 1: Kokoro model ───
	const modelRow = document.createElement("div");
	modelRow.className = "lh-tts-row";
	const modelLabelWrap = document.createElement("div");
	modelLabelWrap.className = "lh-tts-row-label";
	const modelTitle = document.createElement("span");
	modelTitle.textContent = "Kokoro v1.0";
	const modelHint = document.createElement("span");
	modelHint.className = "lh-tts-hint";
	modelLabelWrap.append(modelTitle, modelHint);
	const modelActionBtn = document.createElement("button");
	modelActionBtn.type = "button";
	modelActionBtn.className = "lh-tts-action-btn";
	modelRow.append(modelLabelWrap, modelActionBtn);

	const progressBar = document.createElement("progress");
	progressBar.className = "lh-tts-progress";
	progressBar.setAttribute("aria-label", "Kokoro v1.0 download progress");
	progressBar.hidden = true;

	// ─── Row 2: Voice + Preview ───
	const voiceRow = document.createElement("div");
	voiceRow.className = "lh-tts-row";
	const voiceLabelWrap = document.createElement("div");
	voiceLabelWrap.className = "lh-tts-row-label";
	const voiceTitle = document.createElement("span");
	voiceTitle.textContent = "Voice";
	voiceLabelWrap.append(voiceTitle);

	const voiceControls = document.createElement("div");
	voiceControls.className = "lh-tts-voice-controls";

	const currentPreviewBtn = document.createElement("button");
	currentPreviewBtn.type = "button";
	currentPreviewBtn.className = "lh-tts-preview-btn lh-tts-preview-bordered";
	currentPreviewBtn.innerHTML = ICON_PLAY;

	const voiceMenuWrap = document.createElement("div");
	voiceMenuWrap.className = "lh-tts-menu-wrap";
	const voiceTrigger = document.createElement("button");
	voiceTrigger.type = "button";
	voiceTrigger.className = "lh-tts-select-trigger";
	const voiceTriggerLabel = document.createElement("span");
	voiceTriggerLabel.className = "lh-tts-truncate";
	const voiceChevron = document.createElement("span");
	voiceChevron.className = "lh-tts-chevron";
	voiceChevron.innerHTML = ICON_CHEVRON_DOWN;
	voiceTrigger.append(voiceTriggerLabel, voiceChevron);

	const voicePopover = document.createElement("div");
	voicePopover.className = "lh-tts-menu-popover";
	voicePopover.hidden = true;

	const rowPreviewButtons = new Map<TtsVoiceId, HTMLButtonElement>();
	const rowOptionButtons = new Map<TtsVoiceId, HTMLButtonElement>();
	for (const voice of TTS_VOICES) {
		const item = document.createElement("div");
		item.className = "lh-tts-menu-row";

		const optBtn = document.createElement("button");
		optBtn.type = "button";
		optBtn.className = "lh-tts-menu-option";
		optBtn.dataset.voiceId = voice.id;
		optBtn.addEventListener("click", () => {
			openMenu = null;
			syncMenuVisibility();
			void commitPatch({ voice: voice.id });
		});

		const previewBtn = document.createElement("button");
		previewBtn.type = "button";
		previewBtn.className = "lh-tts-preview-btn";
		previewBtn.innerHTML = ICON_PLAY;
		previewBtn.addEventListener("click", (event) => {
			event.stopPropagation();
			triggerPreview(voice.id);
		});

		rowOptionButtons.set(voice.id, optBtn);
		rowPreviewButtons.set(voice.id, previewBtn);
		item.append(optBtn, previewBtn);
		voicePopover.append(item);
	}

	voiceMenuWrap.append(voiceTrigger, voicePopover);
	voiceControls.append(currentPreviewBtn, voiceMenuWrap);
	voiceRow.append(voiceLabelWrap, voiceControls);

	// ─── Row 3: Speed ───
	const speedRow = document.createElement("div");
	speedRow.className = "lh-tts-row";
	const speedLabelWrap = document.createElement("div");
	speedLabelWrap.className = "lh-tts-row-label";
	const speedTitle = document.createElement("span");
	speedTitle.textContent = "Speed";
	speedLabelWrap.append(speedTitle);

	const speedMenuWrap = document.createElement("div");
	speedMenuWrap.className = "lh-tts-menu-wrap";
	const speedTrigger = document.createElement("button");
	speedTrigger.type = "button";
	speedTrigger.className = "lh-tts-select-trigger";
	const speedTriggerLabel = document.createElement("span");
	speedTriggerLabel.className = "lh-tts-truncate";
	const speedChevron = document.createElement("span");
	speedChevron.className = "lh-tts-chevron";
	speedChevron.innerHTML = ICON_CHEVRON_DOWN;
	speedTrigger.append(speedTriggerLabel, speedChevron);

	const speedPopover = document.createElement("div");
	speedPopover.className = "lh-tts-menu-popover lh-tts-menu-popover-narrow";
	speedPopover.hidden = true;
	const speedOptionButtons = new Map<TtsSpeed, HTMLButtonElement>();
	for (const speed of TTS_SPEEDS) {
		const optBtn = document.createElement("button");
		optBtn.type = "button";
		optBtn.className = "lh-tts-menu-option";
		optBtn.addEventListener("click", () => {
			openMenu = null;
			syncMenuVisibility();
			void commitPatch({ speed });
		});
		speedOptionButtons.set(speed, optBtn);
		speedPopover.append(optBtn);
	}
	speedMenuWrap.append(speedTrigger, speedPopover);
	speedRow.append(speedLabelWrap, speedMenuWrap);

	// ─── Row 4: Pre-synthesize audio ───
	const prefetchRow = document.createElement("div");
	prefetchRow.className = "lh-tts-row";
	const prefetchLabelWrap = document.createElement("div");
	prefetchLabelWrap.className = "lh-tts-row-label";
	const prefetchTitle = document.createElement("span");
	prefetchTitle.textContent = "Pre-synthesize audio";
	const prefetchHint = document.createElement("span");
	prefetchHint.className = "lh-tts-hint";
	prefetchHint.textContent = "Generate recent explanations, questions, and thinking in the background";
	prefetchLabelWrap.append(prefetchTitle, prefetchHint);
	const prefetchToggle = document.createElement("input");
	prefetchToggle.type = "checkbox";
	prefetchToggle.className = "lh-tts-checkbox";
	prefetchToggle.setAttribute("aria-label", "Pre-synthesize audio");
	prefetchRow.append(prefetchLabelWrap, prefetchToggle);

	// ─── Row 5: Keep recent clips ───
	const countRow = document.createElement("div");
	countRow.className = "lh-tts-row";
	const countLabelWrap = document.createElement("div");
	countLabelWrap.className = "lh-tts-row-label";
	const countTitle = document.createElement("span");
	countTitle.textContent = "Keep recent clips";
	const countHint = document.createElement("span");
	countHint.className = "lh-tts-hint";
	countHint.textContent = "Newest hits the front of the line; oldest drops off";
	countLabelWrap.append(countTitle, countHint);
	const countInput = document.createElement("input");
	countInput.type = "number";
	countInput.className = "lh-tts-number";
	countInput.min = String(TTS_PREFETCH_COUNT_MIN);
	countInput.max = String(TTS_PREFETCH_COUNT_MAX);
	countInput.step = "1";
	countInput.setAttribute("aria-label", "Number of recent clips to pre-synthesize");
	countRow.append(countLabelWrap, countInput);

	// ─── Row 6: Inline speaker buttons ───
	const inlineRow = document.createElement("div");
	inlineRow.className = "lh-tts-row";
	const inlineLabelWrap = document.createElement("div");
	inlineLabelWrap.className = "lh-tts-row-label";
	const inlineTitle = document.createElement("span");
	inlineTitle.textContent = "Inline speaker buttons";
	const inlineHint = document.createElement("span");
	inlineHint.className = "lh-tts-hint";
	inlineHint.textContent = "Show speaker icons next to explanations, pending questions, and thinking headers";
	inlineLabelWrap.append(inlineTitle, inlineHint);
	const inlineToggle = document.createElement("input");
	inlineToggle.type = "checkbox";
	inlineToggle.className = "lh-tts-checkbox";
	inlineToggle.setAttribute("aria-label", "Inline speaker buttons");
	inlineRow.append(inlineLabelWrap, inlineToggle);

	// ─── Footer & error ───
	const note = document.createElement("p");
	note.className = "lh-tts-footnote";
	note.textContent = "Speech is generated locally on the machine running LearnHarness using Kokoro v1.0, without a cloud service.";

	const errorBanner = document.createElement("p");
	errorBanner.className = "lh-tts-error";
	errorBanner.setAttribute("role", "alert");
	errorBanner.hidden = true;

	root.append(modelRow, progressBar, voiceRow, speedRow, prefetchRow, countRow, inlineRow, note, errorBanner);

	function syncMenuVisibility() {
		voicePopover.hidden = openMenu !== "voice";
		voiceTrigger.setAttribute("aria-expanded", String(openMenu === "voice"));
		speedPopover.hidden = openMenu !== "speed";
		speedTrigger.setAttribute("aria-expanded", String(openMenu === "speed"));
	}

	function triggerPreview(voiceId: TtsVoiceId) {
		if (status?.model.state !== "ready") return;
		const voice = ttsVoiceById(voiceId);
		const speed = status?.settings.speed ?? 1.0;
		deps.controller.warm();
		void deps.controller.toggle(`${PREVIEW_PREFIX}${voice.id}`, voicePreviewText(voice), {
			prepared: true,
			voice: voice.id,
			speed,
		});
	}

	function renderPreviewButton(btn: HTMLButtonElement, voiceId: TtsVoiceId, modelReady: boolean, snap: TtsSnapshot) {
		const voice = ttsVoiceById(voiceId);
		const id = `${PREVIEW_PREFIX}${voice.id}`;
		const isMine = snap.activeId === id;
		const loading = isMine && snap.phase === "loading";
		const playing = isMine && snap.phase === "playing";
		const err = snap.errorId === id ? snap.error : null;

		btn.disabled = !modelReady;
		btn.dataset.ttsState = loading ? "loading" : playing ? "playing" : err ? "error" : "idle";
		btn.innerHTML = loading ? ICON_LOADER : playing ? ICON_STOP : ICON_PLAY;
		const title = !modelReady
			? "Download Kokoro v1.0 to preview voices"
			: err
				? `${err} — click to retry`
				: loading
					? `Generating preview for ${voice.label}…`
					: playing
						? `Stop ${voice.label} preview`
						: `Preview ${voice.label}`;
		btn.title = title;
		btn.setAttribute("aria-label", title);
		btn.setAttribute("aria-pressed", String(loading || playing));
	}

	function render() {
		if (signal.aborted) return;
		const model = status?.model;
		const settings = status?.settings;
		const modelReady = model?.state === "ready";
		const controlsDisabled = saving || !settings;

		if (!model) {
			modelHint.textContent = "Checking model…";
			modelActionBtn.hidden = true;
			progressBar.hidden = true;
		} else {
			modelActionBtn.hidden = false;
			modelActionBtn.disabled = actionBusy || (status !== null && !status.runtimeReady && model.state === "missing");
			if (model.state === "downloading") {
				modelHint.textContent = `Downloading ${formatMb(model.receivedBytes)} of ${formatMb(model.totalBytes)}…`;
				modelActionBtn.textContent = "Cancel";
				progressBar.hidden = false;
				progressBar.max = model.totalBytes;
				progressBar.value = model.receivedBytes;
			} else if (model.state === "ready") {
				modelHint.textContent = `Ready · ${formatMb(model.totalBytes)}`;
				modelActionBtn.textContent = "Remove";
				progressBar.hidden = true;
			} else {
				modelHint.textContent = `Download · ${formatMb(model.totalBytes)}`;
				modelActionBtn.textContent = "Download";
				progressBar.hidden = true;
			}
		}

		const currentVoice: TtsVoiceId = settings && isTtsVoiceId(settings.voice) ? settings.voice : "af_heart";
		const currentSpeed: TtsSpeed = settings && isTtsSpeed(settings.speed) ? settings.speed : 1.0;

		voiceTriggerLabel.textContent = ttsVoiceById(currentVoice).label;
		voiceTrigger.disabled = controlsDisabled;
		for (const voice of TTS_VOICES) {
			const optBtn = rowOptionButtons.get(voice.id)!;
			const selected = voice.id === currentVoice;
			optBtn.classList.toggle("is-selected", selected);
			optBtn.innerHTML = `<span class="lh-tts-truncate">${voice.label}</span>${selected ? '<span aria-hidden="true">✓</span>' : ""}`;
		}

		speedTriggerLabel.textContent = ttsSpeedLabel(currentSpeed);
		speedTrigger.disabled = controlsDisabled;
		for (const speed of TTS_SPEEDS) {
			const optBtn = speedOptionButtons.get(speed)!;
			const selected = speed === currentSpeed;
			optBtn.classList.toggle("is-selected", selected);
			optBtn.innerHTML = `<span class="lh-tts-truncate">${ttsSpeedLabel(speed)}</span>${selected ? '<span aria-hidden="true">✓</span>' : ""}`;
		}

		const prefetchEnabled = settings?.prefetch ?? false;
		prefetchToggle.checked = prefetchEnabled;
		prefetchToggle.disabled = controlsDisabled;

		countRow.classList.toggle("is-dimmed", !prefetchEnabled);
		countInput.disabled = controlsDisabled || !prefetchEnabled;
		if (document.activeElement !== countInput) {
			countInput.value = String(settings?.prefetchCount ?? 5);
		}

		inlineToggle.checked = settings?.inlineButtons ?? true;
		inlineToggle.disabled = controlsDisabled;

		const snap = deps.controller.getSnapshot();
		renderPreviewButton(currentPreviewBtn, currentVoice, modelReady, snap);
		for (const [voiceId, btn] of rowPreviewButtons.entries()) {
			renderPreviewButton(btn, voiceId, modelReady, snap);
		}

		const displayError = errorText
			?? status?.runtimeError
			?? (model?.state === "missing" ? model.error : undefined);
		if (displayError) {
			errorBanner.textContent = displayError;
			errorBanner.hidden = false;
		} else {
			errorBanner.hidden = true;
		}
	}

	async function commitPatch(patch: Partial<TtsPluginSettings>) {
		if (saving) return;
		saving = true;
		errorText = null;
		render();
		try {
			const updated = await deps.saveSettings(patch);
			if (status) status = { ...status, settings: updated };
		} catch (error) {
			errorText = error instanceof Error ? error.message : "Could not save settings";
		} finally {
			saving = false;
			render();
		}
	}

	function commitCount() {
		const clamped = clampTtsPrefetchCount(Number(countInput.value.trim()));
		const current = status?.settings.prefetchCount ?? 5;
		if (clamped === undefined) {
			countInput.value = String(current);
			return;
		}
		countInput.value = String(clamped);
		if (clamped !== current) {
			void commitPatch({ prefetchCount: clamped });
		}
	}

	modelActionBtn.addEventListener("click", async () => {
		if (!status || actionBusy) return;
		actionBusy = true;
		errorText = null;
		render();
		try {
			if (status.model.state === "missing") {
				status = await deps.downloadModel();
			} else if (status.model.state === "downloading") {
				status = await deps.cancelDownload();
			} else {
				status = await deps.removeModel();
			}
		} catch (error) {
			errorText = error instanceof Error ? error.message : "Could not update Kokoro model";
		} finally {
			actionBusy = false;
			render();
		}
	});

	currentPreviewBtn.addEventListener("click", () => {
		const voice = status?.settings.voice ?? "af_heart";
		triggerPreview(voice);
	});

	voiceTrigger.addEventListener("click", () => {
		openMenu = openMenu === "voice" ? null : "voice";
		syncMenuVisibility();
	});

	speedTrigger.addEventListener("click", () => {
		openMenu = openMenu === "speed" ? null : "speed";
		syncMenuVisibility();
	});

	prefetchToggle.addEventListener("change", () => {
		void commitPatch({ prefetch: prefetchToggle.checked });
	});

	countInput.addEventListener("blur", commitCount);
	countInput.addEventListener("keydown", (event) => {
		if (event.key === "Enter") {
			event.preventDefault();
			commitCount();
			countInput.blur();
		}
	});

	inlineToggle.addEventListener("change", () => {
		void commitPatch({ inlineButtons: inlineToggle.checked });
	});

	const onDocPointerDown = (event: PointerEvent) => {
		if (!openMenu) return;
		const target = event.target;
		if (!(target instanceof Node)) return;
		if (!voiceMenuWrap.contains(target) && !speedMenuWrap.contains(target)) {
			openMenu = null;
			syncMenuVisibility();
		}
	};
	const onDocKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape" && openMenu) {
			openMenu = null;
			syncMenuVisibility();
		}
	};
	document.addEventListener("pointerdown", onDocPointerDown);
	document.addEventListener("keydown", onDocKeyDown);

	const unsubStatus = deps.subscribeStatus((next) => {
		status = next;
		render();
	});
	const unsubPlayer = deps.controller.subscribe(() => {
		render();
	});

	render();
	void deps.getStatus().then((initial) => {
		if (signal.aborted) return;
		status = initial;
		render();
	}).catch((error) => {
		if (signal.aborted) return;
		errorText = error instanceof Error ? error.message : "Could not check Kokoro model";
		render();
	});

	return () => {
		document.removeEventListener("pointerdown", onDocPointerDown);
		document.removeEventListener("keydown", onDocKeyDown);
		unsubStatus();
		unsubPlayer();
		if (deps.controller.getSnapshot().activeId?.startsWith(PREVIEW_PREFIX)) {
			deps.controller.stop();
		}
		root.remove();
	};
}
