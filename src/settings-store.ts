/** Persistent plugin settings stored in ctx.dataDirectory/settings.json. */
import fs from "node:fs";
import path from "node:path";
import {
	clampTtsPrefetchCount,
	clampTtsVolume,
	DEFAULT_TTS_SETTINGS,
	isTtsSpeed,
	isTtsVoiceId,
	type TtsPluginSettings,
} from "./shared.ts";

export function sanitizeSettings(raw: unknown): TtsPluginSettings {
	const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const volume = clampTtsVolume(rec.volume) ?? DEFAULT_TTS_SETTINGS.volume;
	const prefetchCount = clampTtsPrefetchCount(rec.prefetchCount) ?? DEFAULT_TTS_SETTINGS.prefetchCount;
	return {
		voice: isTtsVoiceId(rec.voice) ? rec.voice : DEFAULT_TTS_SETTINGS.voice,
		speed: isTtsSpeed(rec.speed) ? rec.speed : DEFAULT_TTS_SETTINGS.speed,
		volume,
		prefetch: typeof rec.prefetch === "boolean" ? rec.prefetch : DEFAULT_TTS_SETTINGS.prefetch,
		prefetchCount,
		inlineButtons: typeof rec.inlineButtons === "boolean" ? rec.inlineButtons : DEFAULT_TTS_SETTINGS.inlineButtons,
	};
}

export function createSettingsStore(dataDirectory: string) {
	const filePath = path.join(dataDirectory, "settings.json");
	let cached: TtsPluginSettings | null = null;

	function read(): TtsPluginSettings {
		if (cached) return { ...cached };
		try {
			const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
			cached = sanitizeSettings(raw);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
				// Corrupt file: fall back safely to defaults without crashing plugin activation.
			}
			cached = { ...DEFAULT_TTS_SETTINGS };
		}
		return { ...cached };
	}

	function patch(input: unknown): TtsPluginSettings {
		const current = read();
		const incoming = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
		const next = sanitizeSettings({ ...current, ...incoming });
		fs.mkdirSync(dataDirectory, { recursive: true });
		const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
		fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
		fs.renameSync(tmp, filePath);
		cached = next;
		return { ...next };
	}

	return { read, patch };
}
