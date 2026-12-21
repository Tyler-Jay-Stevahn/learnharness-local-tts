/** Plugin Settings page: Kokoro model manager, Voice picker + previews, Speed, Prefetch, and Inline buttons. */
import type {
	PluginBadgeProps,
	PluginButtonProps,
	PluginPopoverProps,
	PluginUi,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import { ICON_CHEVRON_DOWN, ICON_LOADER, ICON_PLAY, ICON_STOP } from "./icons.ts";
import {
	clampTtsPrefetchCount,
	DEFAULT_TTS_VOLUME,
	formatTtsVolume,
	isTtsSpeed,
	isTtsVoiceId,
	parseTtsVolumeInput,
	TTS_PREFETCH_COUNT_MAX,
	TTS_PREFETCH_COUNT_MIN,
	TTS_SPEEDS,
	TTS_VOICES,
	TTS_VOLUME_MAX,
	TTS_VOLUME_MIN,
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
const PLUGIN_VERSION = "0.4.3";
const TESTED_LEARNHARNESS_BUILD = "LearnHarness v0.9.3 (721c1c04)";

function formatMb(bytes: number): string {
	return `${Math.round(bytes / 1_000_000)} MB`;
}

export interface SettingsViewDeps {
	ui: PluginUi;
	getStatus: () => Promise<LocalTtsStatus>;
	downloadModel: () => Promise<LocalTtsStatus>;
	cancelDownload: () => Promise<LocalTtsStatus>;
	removeModel: () => Promise<LocalTtsStatus>;
	saveSettings: (patch: Partial<TtsPluginSettings>) => Promise<TtsPluginSettings>;
	subscribeStatus: (listener: (status: LocalTtsStatus) => void) => () => void;
	controller: TtsController;
}

function previewButtonProps(
	voiceId: TtsVoiceId,
	modelReady: boolean,
	snap: TtsSnapshot,
	size: "icon-sm" | "icon-xs",
	baseVariant: "outline" | "ghost",
	onClick: () => void,
): PluginButtonProps {
	const voice = ttsVoiceById(voiceId);
	const id = `${PREVIEW_PREFIX}${voice.id}`;
	const isMine = snap.activeId === id;
	const loading = isMine && snap.phase === "loading";
	const playing = isMine && snap.phase === "playing";
	const err = snap.errorId === id ? snap.error : null;

	const title = !modelReady
		? "Download Kokoro v1.0 to preview voices"
		: err
			? `${err} — click to retry`
			: loading
				? `Generating preview for ${voice.label}…`
				: playing
					? `Stop ${voice.label} preview`
					: `Preview ${voice.label}`;

	return {
		label: title,
		icon: loading ? ICON_LOADER : playing ? ICON_STOP : ICON_PLAY,
		iconOnly: true,
		variant: err ? "destructive" : loading || playing ? "secondary" : baseVariant,
		size,
		disabled: !modelReady,
		title,
		onClick,
	};
}

export function mountSettingsView(container: HTMLElement, signal: AbortSignal, deps: SettingsViewDeps): () => void {
	const { ui } = deps;
	let status: LocalTtsStatus | null = null;
	let actionBusy = false;
	let saving = false;
	let errorText: string | null = null;
	let volumeDraft = formatTtsVolume(DEFAULT_TTS_VOLUME);
	let volumeDirty = false;
	let countDraft = "5";
	let countDirty = false;
	let voicePopoverHandle: PluginWidgetHandle<PluginPopoverProps> | null = null;
	let renderVoicePopoverRows: (() => void) | null = null;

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

	const modelControls = document.createElement("div");
	modelControls.className = "lh-tts-row-controls";
	const modelBadgeSlot = document.createElement("span");
	const modelActionSlot = document.createElement("span");
	modelControls.append(modelBadgeSlot, modelActionSlot);
	modelRow.append(modelLabelWrap, modelControls);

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
	const voiceHint = document.createElement("span");
	voiceHint.className = "lh-tts-hint";
	voiceHint.textContent = "Pick an English voice or click Play to hear a short sample";
	voiceLabelWrap.append(voiceTitle, voiceHint);

	const voiceControls = document.createElement("div");
	voiceControls.className = "lh-tts-row-controls";
	const currentPreviewSlot = document.createElement("span");
	const voiceTriggerSlot = document.createElement("span");
	voiceControls.append(currentPreviewSlot, voiceTriggerSlot);
	voiceRow.append(voiceLabelWrap, voiceControls);

	// ─── Row 3: Speed ───
	const speedRow = document.createElement("div");
	speedRow.className = "lh-tts-row";
	const speedLabelWrap = document.createElement("div");
	speedLabelWrap.className = "lh-tts-row-label";
	const speedTitle = document.createElement("span");
	speedTitle.textContent = "Speed";
	speedLabelWrap.append(speedTitle);
	const speedSlot = document.createElement("span");
	speedRow.append(speedLabelWrap, speedSlot);

	// ─── Row 4: Volume ───
	const volumeRow = document.createElement("div");
	volumeRow.className = "lh-tts-row";
	const volumeLabelWrap = document.createElement("div");
	volumeLabelWrap.className = "lh-tts-row-label";
	const volumeTitle = document.createElement("span");
	volumeTitle.textContent = "Volume";
	const volumeHint = document.createElement("span");
	volumeHint.className = "lh-tts-hint";
	volumeHint.textContent = `Enter ${TTS_VOLUME_MIN}% (muted) to ${TTS_VOLUME_MAX}% (maximum). Default is ${DEFAULT_TTS_VOLUME}%.`;
	volumeLabelWrap.append(volumeTitle, volumeHint);
	const volumeControls = document.createElement("div");
	volumeControls.className = "lh-tts-row-controls";
	const volumeInputSlot = document.createElement("div");
	volumeInputSlot.className = "lh-tts-volume-slot";
	const volumeSaveSlot = document.createElement("span");
	volumeControls.append(volumeInputSlot, volumeSaveSlot);
	volumeRow.append(volumeLabelWrap, volumeControls);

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
	const prefetchSlot = document.createElement("span");
	prefetchRow.append(prefetchLabelWrap, prefetchSlot);

	// ─── Row 5: Keep recent clips ───
	const countRow = document.createElement("div");
	countRow.className = "lh-tts-row";
	const countLabelWrap = document.createElement("div");
	countLabelWrap.className = "lh-tts-row-label";
	const countTitle = document.createElement("span");
	countTitle.textContent = "Keep recent clips";
	const countHint = document.createElement("span");
	countHint.className = "lh-tts-hint";
	countHint.textContent = `Newest hits the front of the line; oldest drops off (${TTS_PREFETCH_COUNT_MIN}–${TTS_PREFETCH_COUNT_MAX})`;
	countLabelWrap.append(countTitle, countHint);
	const countControls = document.createElement("div");
	countControls.className = "lh-tts-row-controls";
	const countInputSlot = document.createElement("div");
	countInputSlot.className = "lh-tts-number-slot";
	const countSaveSlot = document.createElement("span");
	countControls.append(countInputSlot, countSaveSlot);
	countRow.append(countLabelWrap, countControls);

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
	const inlineSlot = document.createElement("span");
	inlineRow.append(inlineLabelWrap, inlineSlot);

	// ─── Footer & error ───
	const note = document.createElement("p");
	note.className = "lh-tts-footnote";
	note.textContent = "Speech is generated locally on the machine running LearnHarness using Kokoro v1.0 (~366 MB one-time download, Apache-2.0), without any cloud service.";

	const versionNote = document.createElement("p");
	versionNote.className = "lh-tts-footnote";
	versionNote.textContent = `Local Text-to-Speech v${PLUGIN_VERSION} · Built and verified for ${TESTED_LEARNHARNESS_BUILD}.`;

	const errorBanner = document.createElement("p");
	errorBanner.className = "lh-tts-error";
	errorBanner.setAttribute("role", "alert");
	errorBanner.hidden = true;

	root.append(modelRow, progressBar, voiceRow, speedRow, volumeRow, prefetchRow, countRow, inlineRow, note, versionNote, errorBanner);

	function currentVoiceId(): TtsVoiceId {
		const voice = status?.settings.voice;
		return voice && isTtsVoiceId(voice) ? voice : "af_heart";
	}

	function currentSpeedValue(): TtsSpeed {
		const speed = status?.settings.speed;
		return speed !== undefined && isTtsSpeed(speed) ? speed : 1.0;
	}

	function triggerPreview(voiceId: TtsVoiceId) {
		if (status?.model.state !== "ready") return;
		const voice = ttsVoiceById(voiceId);
		const speed = currentSpeedValue();
		deps.controller.warm();
		void deps.controller.toggle(`${PREVIEW_PREFIX}${voice.id}`, voicePreviewText(voice), {
			prepared: true,
			voice: voice.id,
			speed,
		});
	}

	async function commitPatch(patch: Partial<TtsPluginSettings>) {
		if (saving) return;
		saving = true;
		errorText = null;
		render();
		try {
			const updated = await deps.saveSettings(patch);
			if (status) status = { ...status, settings: updated };
			if (patch.volume !== undefined) {
				volumeDraft = formatTtsVolume(updated.volume);
				volumeDirty = false;
			}
			if (patch.prefetchCount !== undefined) {
				countDraft = String(updated.prefetchCount);
				countDirty = false;
			}
		} catch (error) {
			errorText = error instanceof Error ? error.message : "Could not save settings";
		} finally {
			saving = false;
			render();
		}
	}

	function commitVolume() {
		const current = status?.settings.volume ?? DEFAULT_TTS_VOLUME;
		const parsed = parseTtsVolumeInput(volumeDraft);
		if (parsed === undefined) {
			volumeDraft = formatTtsVolume(current);
			volumeDirty = false;
			render();
			return;
		}
		volumeDraft = formatTtsVolume(parsed);
		volumeDirty = false;
		if (parsed !== current) {
			void commitPatch({ volume: parsed });
		} else {
			render();
		}
	}

	function commitCount() {
		const current = status?.settings.prefetchCount ?? 5;
		const parsed = Number(countDraft.trim());
		const clamped = clampTtsPrefetchCount(parsed);
		if (clamped === undefined) {
			countDraft = String(current);
			countDirty = false;
			render();
			return;
		}
		countDraft = String(clamped);
		countDirty = false;
		if (clamped !== current) {
			void commitPatch({ prefetchCount: clamped });
		} else {
			render();
		}
	}

	function toggleVoicePopover() {
		if (signal.aborted || saving || !status?.settings) return;
		voicePopoverHandle = ui.openPopover(
			voiceTriggerSlot,
			{
				title: "Choose a voice",
				align: "right",
				onClose() {
					voicePopoverHandle = null;
					renderVoicePopoverRows = null;
				},
				content(popoverContainer, popupSignal) {
					const list = document.createElement("div");
					list.className = "lh-tts-voice-list";
					popoverContainer.appendChild(list);

					const optionHandles = new Map<TtsVoiceId, PluginWidgetHandle<PluginButtonProps>>();
					const previewHandles = new Map<TtsVoiceId, PluginWidgetHandle<PluginButtonProps>>();

					for (const voice of TTS_VOICES) {
						const row = document.createElement("div");
						row.className = "lh-tts-voice-item";
						const optSlot = document.createElement("div");
						optSlot.className = "lh-tts-voice-option-slot";
						const prevSlot = document.createElement("span");
						row.append(optSlot, prevSlot);
						list.appendChild(row);

						const optHandle = ui.mountButton(
							optSlot,
							{
								label: voice.label,
								variant: "ghost",
								size: "sm",
								onClick() {
									voicePopoverHandle?.dispose();
									voicePopoverHandle = null;
									renderVoicePopoverRows = null;
									void commitPatch({ voice: voice.id });
								},
							},
							{ signal: popupSignal },
						);

						const prevHandle = ui.mountButton(
							prevSlot,
							previewButtonProps(
								voice.id,
								status?.model.state === "ready",
								deps.controller.getSnapshot(),
								"icon-xs",
								"ghost",
								() => triggerPreview(voice.id),
							),
							{ signal: popupSignal },
						);

						optionHandles.set(voice.id, optHandle);
						previewHandles.set(voice.id, prevHandle);
					}

					const syncPopover = () => {
						if (popupSignal.aborted) return;
						const selectedVoice = currentVoiceId();
						const modelReady = status?.model.state === "ready";
						const disabled = saving || !status?.settings;
						const snap = deps.controller.getSnapshot();
						for (const voice of TTS_VOICES) {
							const selected = voice.id === selectedVoice;
							optionHandles.get(voice.id)?.update({
								label: selected ? `${voice.label} ✓` : voice.label,
								variant: selected ? "secondary" : "ghost",
								disabled,
							});
							previewHandles.get(voice.id)?.update(
								previewButtonProps(voice.id, modelReady, snap, "icon-xs", "ghost", () => triggerPreview(voice.id)),
							);
						}
					};

					renderVoicePopoverRows = syncPopover;
					syncPopover();

					return () => {
						if (renderVoicePopoverRows === syncPopover) {
							renderVoicePopoverRows = null;
						}
						for (const handle of optionHandles.values()) handle.dispose();
						for (const handle of previewHandles.values()) handle.dispose();
						list.remove();
					};
				},
			},
			{ signal },
		);
	}

	// ─── Native ctx.ui widget mounts ───
	const modelBadge = ui.mountBadge(modelBadgeSlot, { text: "Checking…" }, { signal });

	const modelActionBtn = ui.mountButton(
		modelActionSlot,
		{
			label: "Download",
			variant: "outline",
			size: "sm",
			disabled: true,
			async onClick() {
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
			},
		},
		{ signal },
	);

	const currentPreviewBtn = ui.mountButton(
		currentPreviewSlot,
		previewButtonProps("af_heart", false, deps.controller.getSnapshot(), "icon-sm", "outline", () => {
			triggerPreview(currentVoiceId());
		}),
		{ signal },
	);

	const voiceTriggerBtn = ui.mountButton(
		voiceTriggerSlot,
		{
			label: ttsVoiceById("af_heart").label,
			icon: ICON_CHEVRON_DOWN,
			variant: "outline",
			size: "sm",
			disabled: true,
			title: "Choose a voice",
			onClick: toggleVoicePopover,
		},
		{ signal },
	);

	const speedSelect = ui.mountSelect(
		speedSlot,
		{
			label: "Speed",
			value: "1",
			options: TTS_SPEEDS.map((speed) => ({ value: String(speed), label: ttsSpeedLabel(speed) })),
			disabled: true,
			onChange(nextValue) {
				const parsed = Number(nextValue);
				if (isTtsSpeed(parsed)) {
					void commitPatch({ speed: parsed });
				}
			},
		},
		{ signal },
	);

	const volumeInput = ui.mountInput(
		volumeInputSlot,
		{
			label: "Speech volume percentage",
			type: "text",
			placeholder: formatTtsVolume(DEFAULT_TTS_VOLUME),
			value: volumeDraft,
			disabled: true,
			onChange(value) {
				volumeDraft = value;
				volumeDirty = true;
				render();
			},
		},
		{ signal },
	);

	volumeInputSlot.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				commitVolume();
			}
		},
		{ signal },
	);

	const volumeSaveBtn = ui.mountButton(
		volumeSaveSlot,
		{
			label: "Save",
			variant: "outline",
			size: "sm",
			disabled: true,
			onClick: commitVolume,
		},
		{ signal },
	);

	const prefetchToggle = ui.mountToggle(
		prefetchSlot,
		{
			label: "Pre-synthesize audio",
			checked: false,
			disabled: true,
			onChange(checked) {
				void commitPatch({ prefetch: checked });
			},
		},
		{ signal },
	);

	const countInput = ui.mountInput(
		countInputSlot,
		{
			label: "Number of recent clips to pre-synthesize",
			type: "number",
			min: TTS_PREFETCH_COUNT_MIN,
			max: TTS_PREFETCH_COUNT_MAX,
			step: 1,
			value: countDraft,
			disabled: true,
			onChange(value) {
				countDraft = value;
				countDirty = true;
				render();
			},
		},
		{ signal },
	);

	const countSaveBtn = ui.mountButton(
		countSaveSlot,
		{
			label: "Save",
			variant: "outline",
			size: "sm",
			disabled: true,
			onClick: commitCount,
		},
		{ signal },
	);

	const inlineToggle = ui.mountToggle(
		inlineSlot,
		{
			label: "Inline speaker buttons",
			checked: true,
			disabled: true,
			onChange(checked) {
				void commitPatch({ inlineButtons: checked });
			},
		},
		{ signal },
	);

	function render() {
		if (signal.aborted) return;
		const model = status?.model;
		const settings = status?.settings;
		const modelReady = model?.state === "ready";
		const controlsDisabled = saving || !settings;

		if (!model) {
			modelHint.textContent = "Checking model…";
			modelBadge.update({ text: "Checking…", color: undefined } satisfies Partial<PluginBadgeProps>);
			modelActionSlot.hidden = true;
			progressBar.hidden = true;
		} else {
			modelActionSlot.hidden = false;
			const actionDisabled = actionBusy || (status !== null && !status.runtimeReady && model.state === "missing");
			if (model.state === "downloading") {
				modelHint.textContent = `Downloading ${formatMb(model.receivedBytes)} of ${formatMb(model.totalBytes)}…`;
				modelBadge.update({ text: "Downloading", color: "#d97706" });
				modelActionBtn.update({ label: "Cancel", variant: "outline", disabled: actionDisabled });
				progressBar.hidden = false;
				progressBar.max = model.totalBytes;
				progressBar.value = model.receivedBytes;
			} else if (model.state === "ready") {
				modelHint.textContent = `On-device model ready · ${formatMb(model.totalBytes)}`;
				modelBadge.update({ text: "Ready", color: "#16a34a" });
				modelActionBtn.update({ label: "Remove", variant: "outline", disabled: actionDisabled });
				progressBar.hidden = true;
			} else {
				modelHint.textContent = `One-time download · ${formatMb(model.totalBytes)}`;
				modelBadge.update({ text: "Not downloaded", color: undefined });
				modelActionBtn.update({ label: "Download", variant: "outline", disabled: actionDisabled });
				progressBar.hidden = true;
			}
		}

		const currentVoice = currentVoiceId();
		const currentSpeed = currentSpeedValue();

		voiceTriggerBtn.update({
			label: ttsVoiceById(currentVoice).label,
			disabled: controlsDisabled,
		});

		speedSelect.update({
			value: String(currentSpeed),
			disabled: controlsDisabled,
		});

		const savedVolume = settings?.volume ?? DEFAULT_TTS_VOLUME;
		if (!volumeDirty) {
			volumeDraft = formatTtsVolume(savedVolume);
		}
		const parsedVolume = parseTtsVolumeInput(volumeDraft);
		const canSaveVolume = !controlsDisabled && parsedVolume !== undefined && parsedVolume !== savedVolume;
		volumeInput.update({
			value: volumeDraft,
			disabled: controlsDisabled,
		});
		volumeSaveBtn.update({
			disabled: !canSaveVolume,
		});

		const prefetchEnabled = settings?.prefetch ?? false;
		prefetchToggle.update({
			checked: prefetchEnabled,
			disabled: controlsDisabled,
		});

		const savedCount = settings?.prefetchCount ?? 5;
		if (!countDirty) {
			countDraft = String(savedCount);
		}
		const trimmedDraft = countDraft.trim();
		const clampedDraft = trimmedDraft ? clampTtsPrefetchCount(Number(trimmedDraft)) : undefined;
		const canSaveCount = !controlsDisabled && prefetchEnabled && clampedDraft !== undefined && clampedDraft !== savedCount;

		countRow.classList.toggle("is-dimmed", !prefetchEnabled);
		countInput.update({
			value: countDraft,
			disabled: controlsDisabled || !prefetchEnabled,
		});
		countSaveBtn.update({
			disabled: !canSaveCount,
		});

		inlineToggle.update({
			checked: settings?.inlineButtons ?? true,
			disabled: controlsDisabled,
		});

		const snap = deps.controller.getSnapshot();
		currentPreviewBtn.update(
			previewButtonProps(currentVoice, modelReady, snap, "icon-sm", "outline", () => {
				triggerPreview(currentVoiceId());
			}),
		);
		renderVoicePopoverRows?.();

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
		voicePopoverHandle?.dispose();
		voicePopoverHandle = null;
		renderVoicePopoverRows = null;
		modelBadge.dispose();
		modelActionBtn.dispose();
		currentPreviewBtn.dispose();
		voiceTriggerBtn.dispose();
		speedSelect.dispose();
		volumeInput.dispose();
		volumeSaveBtn.dispose();
		prefetchToggle.dispose();
		countInput.dispose();
		countSaveBtn.dispose();
		inlineToggle.dispose();
		unsubStatus();
		unsubPlayer();
		if (deps.controller.getSnapshot().activeId?.startsWith(PREVIEW_PREFIX)) {
			deps.controller.stop();
		}
		root.remove();
	};
}
