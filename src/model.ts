/** Managed Kokoro v1.0 (FP32) TTS model with pinned SHA-256 verification. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LocalTtsModelState } from "./shared.ts";

export interface LocalTtsModelFile {
	name: string;
	size: number;
	sha256: string;
}

export interface LocalTtsModelSpec {
	id: string;
	label: string;
	repo: string;
	revision: string;
	files: readonly LocalTtsModelFile[];
}

/** Kokoro-82M v1.0 (Apache-2.0), full-precision FP32 export by the sherpa-onnx project. */
export const KOKORO_V1_0: LocalTtsModelSpec = {
	id: "kokoro-multi-lang-v1_0",
	label: "Kokoro v1.0",
	repo: "csukuangfj/kokoro-multi-lang-v1_0",
	revision: "f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b",
	files: [
		{ name: "tokens.txt", size: 687, sha256: "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425" },
		{ name: "lexicon-us-en.txt", size: 5_956_885, sha256: "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14" },
		{ name: "lexicon-gb-en.txt", size: 6_366_635, sha256: "c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7" },
		{ name: "voices.bin", size: 28_200_960, sha256: "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29" },
		{ name: "model.onnx", size: 325_560_556, sha256: "b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11" },
	],
};

export function ttsModelFileUrl(spec: LocalTtsModelSpec, name: string): string {
	return `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${encodeURIComponent(name)}`;
}

export function ttsModelBytes(spec: LocalTtsModelSpec): number {
	return spec.files.reduce((total, file) => total + file.size, 0);
}

export const TTS_DOWNLOAD_CANCELLED = "Download cancelled";
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
const DOWNLOAD_STALL_MS = 60_000;

interface ActiveDownload {
	receivedBytes: number;
	controller: AbortController;
	promise: Promise<void>;
}

export interface LocalTtsModelOptions {
	spec: LocalTtsModelSpec;
	dir: string;
	fetchImpl?: typeof fetch;
	stallMs?: number;
	timeoutMs?: number;
	onStateChange?: (state: LocalTtsModelState) => void;
}

export function createLocalTtsModel(options: LocalTtsModelOptions) {
	const { spec, dir } = options;
	const partial = `${dir}.partial`;
	const request = options.fetchImpl ?? fetch;
	const totalBytes = ttsModelBytes(spec);
	let active: ActiveDownload | null = null;
	let lastError: string | undefined;
	let lastEmitAt = 0;

	const installed = () => {
		try {
			if (!fs.lstatSync(dir).isDirectory()) return false;
			return spec.files.every((file) => {
				const stat = fs.lstatSync(path.join(dir, file.name));
				return stat.isFile() && stat.size === file.size;
			});
		} catch {
			return false;
		}
	};

	const status = (): LocalTtsModelState => {
		if (active) return { state: "downloading", receivedBytes: active.receivedBytes, totalBytes };
		if (installed()) return { state: "ready", totalBytes };
		return lastError ? { state: "missing", totalBytes, error: lastError } : { state: "missing", totalBytes };
	};

	const notify = (force = false) => {
		if (!options.onStateChange) return;
		const now = Date.now();
		if (!force && now - lastEmitAt < 250) return;
		lastEmitAt = now;
		try { options.onStateChange(status()); } catch { /* ignore observer errors */ }
	};

	async function fetchFile(file: LocalTtsModelFile, target: string, download: ActiveDownload) {
		const signal = download.controller.signal;
		let timer: ReturnType<typeof setTimeout>;
		function resetStallTimer() {
			clearTimeout(timer);
			timer = setTimeout(() => download.controller.abort(new Error("Model download stalled")), options.stallMs ?? DOWNLOAD_STALL_MS);
			timer.unref?.();
		}
		resetStallTimer();
		try {
			const res = await request(ttsModelFileUrl(spec, file.name), { signal, redirect: "follow" });
			if (!res.ok || !res.body) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`Download failed: HTTP ${res.status}`);
			}
			const hash = createHash("sha256");
			let fileBytes = 0;
			const counter = new Transform({
				transform(chunk: Buffer, _encoding, done) {
					resetStallTimer();
					fileBytes += chunk.length;
					if (fileBytes > file.size) return done(new Error("Download is larger than expected"));
					download.receivedBytes += chunk.length;
					hash.update(chunk);
					notify(false);
					done(null, chunk);
				},
			});
			await pipeline(
				Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
				counter,
				fs.createWriteStream(target, { flags: "wx" }),
				{ signal },
			);
			if (fileBytes !== file.size) throw new Error("Download ended early");
			if (hash.digest("hex") !== file.sha256) throw new Error("Model integrity check failed (checksum mismatch)");
		} finally {
			clearTimeout(timer!);
		}
	}

	async function run(download: ActiveDownload) {
		const signal = download.controller.signal;
		const timer = setTimeout(() => download.controller.abort(new Error("Model download timed out")), options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
		timer.unref?.();
		try {
			fs.rmSync(partial, { recursive: true, force: true });
			fs.mkdirSync(partial, { recursive: true });
			for (const file of spec.files) await fetchFile(file, path.join(partial, file.name), download);
			signal.throwIfAborted();
			fs.rmSync(dir, { recursive: true, force: true });
			fs.renameSync(partial, dir);
		} finally {
			clearTimeout(timer);
			fs.rmSync(partial, { recursive: true, force: true });
		}
	}

	function download(): Promise<void> {
		if (active) return active.promise;
		if (installed()) return Promise.resolve();
		lastError = undefined;
		const current: ActiveDownload = { receivedBytes: 0, controller: new AbortController(), promise: Promise.resolve() };
		active = current;
		notify(true);
		current.promise = run(current).catch((error: unknown) => {
			const reason = current.controller.signal.aborted ? current.controller.signal.reason : error;
			const message = reason instanceof Error ? reason.message : "Download failed";
			if (message !== TTS_DOWNLOAD_CANCELLED) lastError = message.slice(0, 300);
			throw new Error(message);
		}).finally(() => {
			active = null;
			notify(true);
		});
		return current.promise;
	}

	async function cancelDownload(): Promise<void> {
		if (!active) return;
		active.controller.abort(new Error(TTS_DOWNLOAD_CANCELLED));
		await active.promise.catch(() => {});
		notify(true);
	}

	return {
		spec,
		status,
		directory(): string | null {
			return !active && installed() ? dir : null;
		},
		download,
		cancelDownload,
		async remove(): Promise<void> {
			await cancelDownload();
			lastError = undefined;
			fs.rmSync(dir, { recursive: true, force: true });
			fs.rmSync(partial, { recursive: true, force: true });
			notify(true);
		},
	};
}

export type LocalTtsModel = ReturnType<typeof createLocalTtsModel>;
