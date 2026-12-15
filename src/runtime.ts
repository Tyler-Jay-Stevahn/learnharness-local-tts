/** Isolated Kokoro child-process runtime manager. */
import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import { TTS_MAX_TEXT_CHARS } from "./shared.ts";

export const LOCAL_TTS_IDLE_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const STOP_TIMEOUT_MS = 10_000;
const GRACEFUL_CANCEL_MS = 2_000;
export const LOCAL_TTS_CRASHED = "On-device text-to-speech stopped unexpectedly";

/** No provider keys, credential paths, or desktop API secrets enter the worker. */
export function synthesizerEnv(env: Record<string, string | undefined>, hostRoot: string): NodeJS.ProcessEnv {
	const out: Record<string, string | undefined> = { LH_TTS_HOST_ROOT: hostRoot };
	for (const name of ["ELECTRON_RUN_AS_NODE", "PATH", "Path", "SystemRoot", "TMPDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "NODE_ENV"]) {
		if (env[name] !== undefined) out[name] = env[name];
	}
	return out as NodeJS.ProcessEnv;
}

interface WorkerReply {
	id?: number;
	sampleRate?: number;
	pcm16?: Uint8Array;
	cancelled?: boolean;
	error?: string;
}

interface PendingTask {
	id: number;
	cancelTimer?: ReturnType<typeof setTimeout>;
	resolve: (result: { sampleRate: number; pcm16: Uint8Array }) => void;
	reject: (error: Error) => void;
}

interface Worker {
	proc: ChildProcess;
	closed: Promise<void>;
	stopping: boolean;
	pending?: PendingTask;
}

export interface LocalSynthesizerOptions {
	workerPath: string;
	hostRoot?: string;
	idleMs?: number;
	timeoutMs?: number;
	stopTimeoutMs?: number;
	gracefulCancelMs?: number;
	forkImpl?: (modulePath: string, args: readonly string[], options: ForkOptions) => ChildProcess;
}

export interface SynthesizeRequest {
	dir: string;
	text: string;
	sid: number;
	speed: number;
	accent: "us" | "gb";
}

function waitForClose(worker: Worker, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		worker.closed.then(() => {
			signal.removeEventListener("abort", abort);
			resolve();
		});
	});
}

function waitForSettled(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		promise.finally(() => {
			signal.removeEventListener("abort", abort);
			resolve();
		});
	});
}

function clearTaskTimer(task: PendingTask | undefined) {
	if (task?.cancelTimer) {
		clearTimeout(task.cancelTimer);
		task.cancelTimer = undefined;
	}
}

export function createLocalSynthesizer(options: LocalSynthesizerOptions) {
	const workerPath = options.workerPath;
	const hostRoot = options.hostRoot ?? process.cwd();
	const spawn = options.forkImpl ?? fork;
	let worker: Worker | null = null;
	let nextId = 1;
	let activeRun: { requestKey?: string; controller: AbortController; done: Promise<void> } | null = null;
	let stopping = false;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;

	function clearIdle() {
		clearTimeout(idleTimer);
		idleTimer = undefined;
	}

	function terminate(current: Worker, error: Error) {
		if (current.stopping) return;
		current.stopping = true;
		clearTaskTimer(current.pending);
		current.pending?.reject(error);
		current.pending = undefined;
		current.proc.kill("SIGKILL");
	}

	function start(): Worker {
		const proc = spawn(workerPath, [], {
			env: synthesizerEnv(process.env, hostRoot),
			execArgv: [],
			serialization: "advanced",
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		let close!: () => void;
		const current: Worker = { proc, stopping: false, closed: new Promise<void>((resolve) => { close = resolve; }) };
		proc.on("message", (message: WorkerReply) => {
			const waiter = current.pending;
			if (current.stopping || !waiter || message?.id !== waiter.id) return;
			clearTaskTimer(waiter);
			current.pending = undefined;
			if (typeof message.error === "string") {
				waiter.reject(new Error(message.error.slice(0, 300)));
			} else if (message.cancelled) {
				waiter.reject(new Error("On-device speech synthesis cancelled"));
			} else if (typeof message.sampleRate === "number" && message.pcm16 instanceof Uint8Array) {
				waiter.resolve({ sampleRate: message.sampleRate, pcm16: message.pcm16 });
			} else {
				waiter.reject(new Error("Invalid on-device speech synthesis response"));
			}
		});
		proc.on("error", () => terminate(current, new Error(LOCAL_TTS_CRASHED)));
		proc.on("exit", () => {
			current.stopping = true;
			clearTaskTimer(current.pending);
			current.pending?.reject(new Error(LOCAL_TTS_CRASHED));
			current.pending = undefined;
		});
		proc.once("close", () => {
			current.stopping = true;
			clearTaskTimer(current.pending);
			current.pending?.reject(new Error(LOCAL_TTS_CRASHED));
			current.pending = undefined;
			if (worker === current) worker = null;
			close();
		});
		worker = current;
		return current;
	}

	return {
		/** Synthesize one segment to raw PCM16 bytes; cancels previous active synthesis gracefully while keeping the model warm. */
		async synthesizePcm(
			req: SynthesizeRequest,
			signal: AbortSignal,
			requestKey?: string,
		): Promise<{ sampleRate: number; pcm16: Uint8Array }> {
			signal.throwIfAborted();
			const trimmed = req.text.trim();
			if (!trimmed || trimmed.length > TTS_MAX_TEXT_CHARS) {
				throw new Error("Invalid text for speech synthesis");
			}
			if (stopping) throw new Error("On-device text-to-speech is stopping");
			if (activeRun) {
				activeRun.controller.abort(new Error("Superseded by a newer speech request"));
				await waitForSettled(activeRun.done, signal);
				signal.throwIfAborted();
				if (stopping) throw new Error("On-device text-to-speech is stopping");
			}
			clearIdle();
			const controller = new AbortController();
			const deadline = AbortSignal.any([
				signal,
				controller.signal,
				AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
			]);
			let finish!: () => void;
			const done = new Promise<void>((resolve) => { finish = resolve; });
			const currentRun = { requestKey, controller, done };
			activeRun = currentRun;
			try {
				if (worker?.stopping) await waitForClose(worker, deadline);
				deadline.throwIfAborted();
				if (stopping) throw new Error("On-device text-to-speech is stopping");
				const current = worker ?? start();
				const id = nextId++;
				const abort = () => {
					if (current.stopping || current.pending?.id !== id) return;
					try { current.proc.send({ id, type: "cancel" }); } catch { /* ignore */ }
					const task = current.pending;
					if (task && !task.cancelTimer) {
						task.cancelTimer = setTimeout(() => {
							terminate(current, new Error("On-device speech synthesis cancelled or timed out"));
						}, options.gracefulCancelMs ?? GRACEFUL_CANCEL_MS);
						task.cancelTimer.unref?.();
					}
				};
				deadline.addEventListener("abort", abort, { once: true });
				return await new Promise<{ sampleRate: number; pcm16: Uint8Array }>((resolve, reject) => {
					current.pending = { id, resolve, reject };
					try {
						current.proc.send({ id, type: "synthesize-pcm", ...req, text: trimmed }, (error) => {
							if (error && current.pending?.id === id) terminate(current, new Error(LOCAL_TTS_CRASHED));
						});
					} catch {
						terminate(current, new Error(LOCAL_TTS_CRASHED));
					}
				}).finally(() => {
					deadline.removeEventListener("abort", abort);
				});
			} finally {
				if (activeRun === currentRun) activeRun = null;
				finish();
				if (!activeRun && worker && !worker.stopping) {
					const current = worker;
					idleTimer = setTimeout(
						() => terminate(current, new Error("On-device text-to-speech idle")),
						options.idleMs ?? LOCAL_TTS_IDLE_MS,
					);
					idleTimer.unref?.();
				}
			}
		},

		/** Cancel current synthesis gracefully (keeping the Kokoro worker warm). */
		cancel(requestKey?: string) {
			if (!activeRun) return;
			if (requestKey && activeRun.requestKey && activeRun.requestKey !== requestKey) return;
			activeRun.controller.abort(new Error("On-device speech synthesis cancelled"));
		},

		/** Abort current inference and wait for the worker child process to exit cleanly. */
		async stop(): Promise<void> {
			clearIdle();
			stopping = true;
			activeRun?.controller.abort(new Error("On-device text-to-speech stopped"));
			try {
				const current = worker;
				if (!current) return;
				terminate(current, new Error("On-device text-to-speech stopped"));
				await waitForClose(current, AbortSignal.timeout(options.stopTimeoutMs ?? STOP_TIMEOUT_MS));
			} finally {
				stopping = false;
			}
		},
	};
}

export type LocalSynthesizer = ReturnType<typeof createLocalSynthesizer>;
