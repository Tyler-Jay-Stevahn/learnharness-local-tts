/**
 * Attaches quiet inline speaker buttons to LearnHarness's live session DOM:
 * 1) Teacher explanations (beside [data-testid="side-conversation-button"])
 * 2) Pending questions (inside [data-testid="stats-bar"] between Dictate and Model)
 * 3) Thinking sections (Agent's thinking and Your thinking headers without reparenting React nodes)
 *
 * Runs at plugin activation scope (never torn down when the Top Bar overflows into "...").
 * Prefers the live top-bar session snapshot when mounted, and falls back to the backend's
 * ctx.learning.getSession(sessionId) projection whenever the Top Bar item is overflowed.
 */
import type { PluginSessionViewContext } from "learnharness-plugin-api";
import { ICON_LOADER, ICON_STOP, ICON_VOLUME } from "./icons.ts";
import { extractSessionSpeechData, type SessionSpeechData, type TtsPluginSettings } from "./shared.ts";
import type { TtsController, TtsSnapshot } from "./tts-player.ts";

const OWNED_ATTR = "data-lh-tts-owned";
const REL_CLASS = "lh-tts-rel";
const FALLBACK_REFETCH_COOLDOWN_MS = 1200;

interface ManagedButton {
	button: HTMLButtonElement;
	id: string;
	text: string;
	prepared: boolean;
	label: string;
}

export interface SessionDomBridgeOptions {
	getSessionId: () => string | null;
	readLiveView: () => PluginSessionViewContext | undefined;
	fetchSessionSpeech: (sessionId: string) => Promise<SessionSpeechData | null>;
	getSettings: () => TtsPluginSettings;
	controller: TtsController;
	onMissingModel: () => void;
	onSpeechDataChange?: (data: SessionSpeechData | null) => void;
}

function updateButtonState(entry: ManagedButton, snapshot: TtsSnapshot) {
	const { button, id, label } = entry;
	const isMine = snapshot.activeId === id;
	const loading = isMine && snapshot.phase === "loading";
	const playing = isMine && snapshot.phase === "playing";
	const error = snapshot.errorId === id ? snapshot.error : null;

	const state = loading ? "loading" : playing ? "playing" : error ? "error" : "idle";
	const tooltip = error
		? `${error} — click to retry`
		: loading
			? "Synthesizing speech… (click to cancel)"
			: playing
				? "Stop reading"
				: label;

	if (button.dataset.ttsState !== state) {
		button.dataset.ttsState = state;
		button.innerHTML = loading ? ICON_LOADER : playing ? ICON_STOP : ICON_VOLUME;
	}
	button.setAttribute("aria-label", tooltip);
	button.setAttribute("aria-pressed", String(loading || playing));
	button.title = tooltip;
}

function createSpeakerButton(
	variant: "quiet" | "dock" | "inline" | "inline-card",
	testId: string,
	onClick: (event: MouseEvent) => void,
): HTMLButtonElement {
	const btn = document.createElement("button");
	btn.type = "button";
	btn.setAttribute(OWNED_ATTR, "true");
	btn.dataset.testid = testId;
	btn.className = `lh-tts-btn lh-tts-btn-${variant}`;
	btn.innerHTML = ICON_VOLUME;
	btn.addEventListener("click", onClick);
	return btn;
}

function isVisibleElement(el: Element): boolean {
	return el.getClientRects().length > 0 && !el.closest("[hidden]");
}

function applyLiveRevealState(data: SessionSpeechData): SessionSpeechData {
	if (!data.pendingQuestion) return data;
	const revealEl = Array.from(document.querySelectorAll('[data-testid="teach-check-reveal"]')).find(isVisibleElement);
	const revealPending = Boolean(revealEl);
	const revealed = !revealPending;
	if (data.pendingQuestion.revealed === revealed) return data;
	return {
		...data,
		pendingQuestion: { ...data.pendingQuestion, revealed },
	};
}

export function createSessionDomBridge(options: SessionDomBridgeOptions) {
	const managed = new Map<HTMLButtonElement, ManagedButton>();
	const relOwners = new Set<HTMLElement>();
	let lastSessionId: string | null = null;
	let rafHandle: number | null = null;
	let disposed = false;

	// Cached backend fallback data for when the Top Bar item is overflowed into "...".
	let fallbackSessionId: string | null = null;
	let fallbackData: SessionSpeechData | null = null;
	let fallbackInFlightFor: string | null = null;
	let fallbackNeedsRefetch = false;
	let fallbackLastFetchedAt = 0;
	const fallbackCheckedSegments = new Set<string>();

	function visibleSideButtons(): HTMLButtonElement[] {
		return Array.from(
			document.querySelectorAll<HTMLButtonElement>('button[data-testid="side-conversation-button"][data-side-segment-id]'),
		).filter(isVisibleElement);
	}

	function handleButtonClick(button: HTMLButtonElement, event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		button.blur();
		const entry = managed.get(button);
		if (!entry) return;
		options.controller.warm();
		const settings = options.getSettings();
		void options.controller.toggle(entry.id, entry.text, {
			prepared: entry.prepared,
			voice: settings.voice,
			speed: settings.speed,
			onMissingModel: options.onMissingModel,
		});
	}

	function removeAllOwned() {
		for (const btn of managed.keys()) {
			btn.remove();
		}
		managed.clear();
		for (const el of relOwners) {
			el.classList.remove(REL_CLASS);
		}
		relOwners.clear();
	}

	function pruneDetached() {
		for (const btn of [...managed.keys()]) {
			if (!btn.isConnected) managed.delete(btn);
		}
		for (const el of [...relOwners]) {
			if (!el.isConnected) relOwners.delete(el);
		}
	}

	function syncButtonStates(snapshot: TtsSnapshot) {
		for (const entry of managed.values()) {
			updateButtonState(entry, snapshot);
		}
	}

	function requestFallbackFetch(sessionId: string, force = false) {
		if (disposed) return;
		if (fallbackInFlightFor === sessionId) {
			if (force) fallbackNeedsRefetch = true;
			return;
		}
		const now = Date.now();
		if (!force && fallbackSessionId === sessionId && now - fallbackLastFetchedAt < FALLBACK_REFETCH_COOLDOWN_MS) {
			return;
		}
		fallbackInFlightFor = sessionId;
		fallbackNeedsRefetch = false;
		fallbackLastFetchedAt = now;
		const snapshotSegIds = visibleSideButtons()
			.map((btn) => btn.getAttribute("data-side-segment-id"))
			.filter((id): id is string => Boolean(id));
		void options.fetchSessionSpeech(sessionId).then((fetched) => {
			if (disposed) return;
			const currentId = options.getSessionId();
			if (currentId !== sessionId) return;
			if (fallbackSessionId !== sessionId) {
				fallbackCheckedSegments.clear();
			}
			fallbackSessionId = sessionId;
			fallbackData = fetched;
			for (const id of snapshotSegIds) {
				fallbackCheckedSegments.add(id);
			}
			scheduleReconcile();
		}).catch(() => {
			// Ignore transient errors while a chat is loading or shutting down.
		}).finally(() => {
			if (fallbackInFlightFor === sessionId) {
				fallbackInFlightFor = null;
			}
			if (!disposed && fallbackNeedsRefetch && options.getSessionId() === sessionId) {
				fallbackNeedsRefetch = false;
				requestFallbackFetch(sessionId, true);
			}
		});
	}

	function domHasUnmatchedSegments(data: SessionSpeechData | null): boolean {
		const sideButtons = visibleSideButtons();
		if (!data) {
			return sideButtons.length > 0
				|| Array.from(document.querySelectorAll('[data-testid="stats-bar"]')).some(isVisibleElement);
		}
		for (const sideBtn of sideButtons) {
			const segId = sideBtn.getAttribute("data-side-segment-id");
			if (
				segId
				&& !data.knownSegmentIds.has(segId)
				&& !data.explanationsBySegmentId.has(segId)
				&& !fallbackCheckedSegments.has(segId)
			) {
				return true;
			}
		}
		return false;
	}

	function syncExplanations(data: SessionSpeechData, snapshot: TtsSnapshot) {
		const seen = new Set<HTMLButtonElement>();
		const sideButtons = visibleSideButtons();
		for (const sideBtn of sideButtons) {
			const segId = sideBtn.getAttribute("data-side-segment-id");
			const parent = sideBtn.parentElement;
			if (!segId || !parent) continue;
			const item = data.explanationsBySegmentId.get(segId);
			const existing = parent.querySelector<HTMLButtonElement>(`button[${OWNED_ATTR}="true"][data-lh-tts-kind="explanation"]`);
			if (!item || !item.text.trim()) {
				if (existing) {
					managed.delete(existing);
					existing.remove();
				}
				continue;
			}
			let btn = existing;
			if (!btn) {
				btn = createSpeakerButton("quiet", "tts-explanation-button", (e) => handleButtonClick(btn!, e));
				btn.dataset.lhTtsKind = "explanation";
				parent.insertBefore(btn, sideBtn);
			}
			const entry: ManagedButton = {
				button: btn,
				id: item.id,
				text: item.text,
				prepared: !!item.prepared,
				label: "Read explanation aloud",
			};
			managed.set(btn, entry);
			updateButtonState(entry, snapshot);
			seen.add(btn);
		}
		for (const [btn] of [...managed.entries()]) {
			if (btn.dataset.lhTtsKind === "explanation" && !seen.has(btn)) {
				managed.delete(btn);
				btn.remove();
			}
		}
	}

	function syncPendingQuestion(data: SessionSpeechData, snapshot: TtsSnapshot) {
		const existingAll = document.querySelectorAll<HTMLButtonElement>(`button[${OWNED_ATTR}="true"][data-lh-tts-kind="question"]`);
		const statsBar = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="stats-bar"]')).find(isVisibleElement) ?? null;
		const pending = data.pendingQuestion;
		if (!statsBar || !pending || !pending.revealed || !pending.text.trim()) {
			for (const el of existingAll) {
				managed.delete(el);
				el.remove();
			}
			return;
		}
		let btn = statsBar.querySelector<HTMLButtonElement>(`button[${OWNED_ATTR}="true"][data-lh-tts-kind="question"]`);
		for (const el of existingAll) {
			if (el !== btn) {
				managed.delete(el);
				el.remove();
			}
		}
		if (!btn) {
			btn = createSpeakerButton("dock", "tts-question-button", (e) => handleButtonClick(btn!, e));
			btn.dataset.lhTtsKind = "question";
			// Place between Stats/Dictate and ModelControl (last element in StatsBar).
			const anchor = statsBar.lastElementChild;
			if (anchor) statsBar.insertBefore(btn, anchor);
			else statsBar.appendChild(btn);
		}
		const entry: ManagedButton = {
			button: btn,
			id: pending.id,
			text: pending.text,
			prepared: true,
			label: "Read question aloud",
		};
		managed.set(btn, entry);
		updateButtonState(entry, snapshot);
	}

	function syncThinkingHeaders(data: SessionSpeechData, snapshot: TtsSnapshot) {
		const seen = new Set<HTMLButtonElement>();
		const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")).filter(isVisibleElement);
		let agentIdx = 0;
		let userIdx = 0;

		for (const trigger of buttons) {
			if (trigger.hasAttribute(OWNED_ATTR)) continue;
			const rawLabel = (trigger.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
			const isAgent = rawLabel === "agent's thinking" || rawLabel === "agent’s thinking" || rawLabel === "thinking";
			const isUser = rawLabel === "your thinking" || rawLabel === "reading thinking" || rawLabel === "thinking before answering";
			if (!isAgent && !isUser) continue;

			const parent = trigger.parentElement;
			if (!parent) continue;

			const item = isAgent ? data.agentThinking[agentIdx++] : data.userThinking[userIdx++];
			const kind = isAgent ? "reasoning" : "thinking";
			const existing = parent.querySelector<HTMLButtonElement>(`:scope > button[${OWNED_ATTR}="true"][data-lh-tts-kind="${kind}"]`);

			if (!item || !item.text.trim() || ("streaming" in item && item.streaming)) {
				if (existing) {
					managed.delete(existing);
					existing.remove();
				}
				continue;
			}

			parent.classList.add(REL_CLASS);
			relOwners.add(parent);
			let btn = existing;
			if (!btn) {
				const variant = isUser ? "inline-card" : "inline";
				const testId = isAgent ? "tts-reasoning-button" : "tts-thinking-button";
				btn = createSpeakerButton(variant, testId, (e) => handleButtonClick(btn!, e));
				btn.dataset.lhTtsKind = kind;
				parent.insertBefore(btn, trigger.nextSibling);
			}
			const entry: ManagedButton = {
				button: btn,
				id: item.id,
				text: item.text,
				prepared: false,
				label: isAgent ? "Read agent's thinking aloud" : "Read your thinking aloud",
			};
			managed.set(btn, entry);
			updateButtonState(entry, snapshot);
			seen.add(btn);
		}

		for (const [btn] of [...managed.entries()]) {
			if ((btn.dataset.lhTtsKind === "reasoning" || btn.dataset.lhTtsKind === "thinking") && !seen.has(btn)) {
				managed.delete(btn);
				btn.remove();
			}
		}
	}

	function syncAnsweredReferences(data: SessionSpeechData, snapshot: TtsSnapshot) {
		const seen = new Set<HTMLButtonElement>();
		const summaries = Array.from(
			document.querySelectorAll<HTMLElement>('[data-testid="plugin-question-answered"] details > summary'),
		).filter(isVisibleElement);
		let refIdx = 0;

		for (const summary of summaries) {
			const rawLabel = (summary.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
			if (rawLabel !== "reference answer" && rawLabel !== "explanation") continue;
			const detailsEl = summary.parentElement;
			if (!detailsEl) continue;

			const item = data.answeredReferences[refIdx++];
			const existing = detailsEl.querySelector<HTMLButtonElement>(`:scope > button[${OWNED_ATTR}="true"][data-lh-tts-kind="reference"]`);
			if (!item || !item.text.trim()) {
				if (existing) {
					managed.delete(existing);
					existing.remove();
				}
				continue;
			}

			detailsEl.classList.add(REL_CLASS);
			relOwners.add(detailsEl);
			let btn = existing;
			if (!btn) {
				btn = createSpeakerButton("inline-card", "tts-reference-button", (e) => handleButtonClick(btn!, e));
				btn.dataset.lhTtsKind = "reference";
				detailsEl.insertBefore(btn, summary.nextSibling);
			}
			const entry: ManagedButton = {
				button: btn,
				id: item.id,
				text: item.text,
				prepared: false,
				label: rawLabel === "explanation" ? "Read explanation aloud" : "Read reference answer aloud",
			};
			managed.set(btn, entry);
			updateButtonState(entry, snapshot);
			seen.add(btn);
		}

		for (const [btn] of [...managed.entries()]) {
			if (btn.dataset.lhTtsKind === "reference" && !seen.has(btn)) {
				managed.delete(btn);
				btn.remove();
			}
		}
	}

	function reconcileNow() {
		if (disposed) return;
		pruneDetached();

		const liveView = options.readLiveView();
		const sessionId = liveView?.sessionId ?? options.getSessionId();

		if (!sessionId) {
			if (lastSessionId !== null) {
				options.controller.stop();
				options.controller.clearPrefetch();
			}
			lastSessionId = null;
			fallbackSessionId = null;
			fallbackData = null;
			fallbackCheckedSegments.clear();
			removeAllOwned();
			options.onSpeechDataChange?.(null);
			return;
		}

		if (lastSessionId !== null && lastSessionId !== sessionId) {
			options.controller.stop();
			options.controller.clearPrefetch();
			fallbackSessionId = null;
			fallbackData = null;
			fallbackCheckedSegments.clear();
			removeAllOwned();
		}
		lastSessionId = sessionId;

		const settings = options.getSettings();
		let data: SessionSpeechData | null = null;
		if (liveView && liveView.sessionId === sessionId) {
			data = extractSessionSpeechData(liveView, settings.prefetchCount);
			fallbackSessionId = sessionId;
			fallbackData = data;
		} else {
			if (fallbackSessionId !== sessionId) {
				requestFallbackFetch(sessionId, true);
			} else if (domHasUnmatchedSegments(fallbackData)) {
				requestFallbackFetch(sessionId, false);
			}
			data = fallbackSessionId === sessionId && fallbackData ? applyLiveRevealState(fallbackData) : null;
		}

		options.onSpeechDataChange?.(data);

		if (!data) {
			removeAllOwned();
			return;
		}

		if (settings.prefetch) {
			options.controller.syncPrefetch(data.prefetchTargets, {
				voice: settings.voice,
				speed: settings.speed,
				limit: settings.prefetchCount,
			});
		} else {
			options.controller.clearPrefetch();
		}

		if (!settings.inlineButtons) {
			removeAllOwned();
			return;
		}

		const snapshot = options.controller.getSnapshot();
		syncExplanations(data, snapshot);
		syncPendingQuestion(data, snapshot);
		syncThinkingHeaders(data, snapshot);
		syncAnsweredReferences(data, snapshot);
	}

	function scheduleReconcile() {
		if (disposed || rafHandle !== null) return;
		rafHandle = requestAnimationFrame(() => {
			rafHandle = null;
			reconcileNow();
		});
	}

	const isOwnedNode = (node: Node): boolean => node instanceof Element && node.hasAttribute(OWNED_ATTR);

	const observer = new MutationObserver((records) => {
		for (const rec of records) {
			const target = rec.target instanceof Element ? rec.target : null;
			if (target?.hasAttribute(OWNED_ATTR)) continue;
			if (rec.type === "childList") {
				const addedAllOwned = Array.from(rec.addedNodes).every(isOwnedNode);
				const removedAllOwned = Array.from(rec.removedNodes).every(isOwnedNode);
				if (addedAllOwned && removedAllOwned) continue;
			}
			scheduleReconcile();
			return;
		}
	});
	observer.observe(document.body, { childList: true, subtree: true });

	const onPopState = () => {
		scheduleReconcile();
	};
	window.addEventListener("popstate", onPopState);

	const unsubscribe = options.controller.subscribe((snapshot) => {
		syncButtonStates(snapshot);
	});

	reconcileNow();

	return {
		refresh: scheduleReconcile,
		invalidateSession() {
			if (disposed) return;
			fallbackCheckedSegments.clear();
			const sessionId = options.getSessionId();
			if (sessionId && !options.readLiveView()) {
				requestFallbackFetch(sessionId, true);
			}
			scheduleReconcile();
		},
		dispose() {
			disposed = true;
			if (rafHandle !== null) {
				cancelAnimationFrame(rafHandle);
				rafHandle = null;
			}
			window.removeEventListener("popstate", onPopState);
			observer.disconnect();
			unsubscribe();
			removeAllOwned();
			options.controller.stop();
			options.controller.clearPrefetch();
			options.onSpeechDataChange?.(null);
		},
	};
}
