import { convertChineseOutput, isChineseLanguage } from "./chinese.js";
import type { TranscriptionOptions } from "./transcription.js";

export type OnlineBackendConfig = {
  provider?: "openai";
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
};

const SAMPLE_RATE = 16_000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

function onlineError(message: string): Error {
  return new Error(`Online transcription failed: ${message}`);
}

function normalizeBaseUrl(config: OnlineBackendConfig): string {
  return config.baseUrl.trim().replace(/\/+$/, "");
}

function languageCode(language: string | undefined): string | undefined {
  if (!language || language === "auto") return undefined;
  const code = language.trim().toLowerCase().split("-", 1)[0];
  return code || undefined;
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

function pcmWav(pcm: Float32Array): Uint8Array {
  const dataLength = pcm.length * (BITS_PER_SAMPLE / 8);
  const wav = new ArrayBuffer(44 + dataLength);
  const view = new DataView(wav);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, CHANNELS, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8), true);
  view.setUint16(32, CHANNELS * (BITS_PER_SAMPLE / 8), true);
  view.setUint16(34, BITS_PER_SAMPLE, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataLength, true);

  for (let index = 0; index < pcm.length; index += 1) {
    const sample = Number.isFinite(pcm[index]) ? Math.max(-1, Math.min(1, pcm[index]!)) : 0;
    const integer = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
    view.setInt16(44 + index * 2, integer, true);
  }
  return new Uint8Array(wav);
}

async function responseError(response: Response): Promise<Error> {
  let detail = `${response.status} ${response.statusText}`.trim();
  const body = await response.text().catch(() => "");
  if (body) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
        const error = parsed.error;
        if (typeof error === "string") detail = error;
        else if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
          detail = error.message;
        }
      } else {
        detail = body.slice(0, 500);
      }
    } catch {
      detail = body.slice(0, 500);
    }
  }
  return onlineError(`request failed (${detail})`);
}

export class OpenAITranscriptionBackend {
  constructor(
    private readonly config: OnlineBackendConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async prepare(): Promise<void> {}

  async transcribe(pcm: Float32Array, options: TranscriptionOptions = {}): Promise<string> {
    options.signal?.throwIfAborted();
    const apiKeyEnv = this.config.apiKeyEnv?.trim() || "OPENAI_API_KEY";
    const apiKey = process.env[apiKeyEnv]?.trim();
    if (!apiKey) throw onlineError(`missing API key in ${apiKeyEnv}`);
    const model = this.config.model.trim();
    if (!model) throw onlineError("an online model is required");
    if (pcm.length === 0) throw new Error("No audio samples were provided");

    const wav = pcmWav(pcm);
    if (wav.byteLength > MAX_UPLOAD_BYTES) {
      throw onlineError(
        "audio exceeds the 25 MiB upload limit; split or compress the audio and retry",
      );
    }
    const form = new FormData();
    form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");
    form.append("model", model);
    form.append("response_format", "json");
    const language = languageCode(options.language);
    if (language) {
      if (model === "gpt-transcribe") form.append("languages", JSON.stringify([language]));
      else form.append("language", language);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${normalizeBaseUrl(this.config)}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      throw onlineError(error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) throw await responseError(response);
    options.signal?.throwIfAborted();

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw onlineError("endpoint returned invalid JSON");
    }
    if (typeof body !== "object" || body === null || !("text" in body) || typeof body.text !== "string") {
      throw onlineError("endpoint returned an invalid transcription response");
    }
    const text = body.text.trim();
    const responseLanguage = languageCode(options.language);
    return isChineseLanguage(responseLanguage ?? "")
      ? convertChineseOutput(text, options.chineseOutput ?? "simplified")
      : text;
  }

  async dispose(): Promise<void> {}
}

export function createOpenAITranscriptionBackend(
  config: OnlineBackendConfig,
): OpenAITranscriptionBackend {
  return new OpenAITranscriptionBackend(config);
}
