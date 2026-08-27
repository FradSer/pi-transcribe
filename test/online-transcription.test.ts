import assert from "node:assert/strict";
import test from "node:test";
import { OpenAITranscriptionBackend } from "../src/online-transcription.js";

const config = {
  provider: "openai" as const,
  baseUrl: "https://example.test/v1/",
  model: "gpt-4o-mini-transcribe",
  apiKeyEnv: "PI_TRANSCRIBE_TEST_KEY",
};

test("online transcription posts a PCM WAV multipart request", async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.PI_TRANSCRIBE_TEST_KEY;
  process.env.PI_TRANSCRIBE_TEST_KEY = "test-key";
  let request: RequestInit | undefined;
  try {
    globalThis.fetch = async (_input, init) => {
      request = init;
      return new Response(JSON.stringify({ text: " hello online " }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const text = await new OpenAITranscriptionBackend(config).transcribe(
      Float32Array.of(-1, 0, 1),
      { language: "en-US" },
    );
    assert.equal(text, "hello online");
    assert.equal(request?.method, "POST");
    assert.deepEqual(request?.headers, { Authorization: "Bearer test-key" });
    const form = request?.body as FormData;
    assert.equal(form.get("model"), config.model);
    assert.equal(form.get("response_format"), "json");
    assert.equal(form.get("language"), "en");
    const file = form.get("file");
    assert.ok(file instanceof Blob);
    assert.equal(file.type, "audio/wav");
    const bytes = new Uint8Array(await file.arrayBuffer());
    assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), "RIFF");
    assert.equal(new TextDecoder().decode(bytes.slice(8, 12)), "WAVE");
    assert.equal(bytes.length, 50);
    assert.deepEqual([...bytes.slice(44)], [0, 128, 0, 0, 255, 127]);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.PI_TRANSCRIBE_TEST_KEY;
    else process.env.PI_TRANSCRIBE_TEST_KEY = previousKey;
  }
});

test("online transcription omits language for auto detection and rejects missing keys", async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.PI_TRANSCRIBE_TEST_KEY;
  delete process.env.PI_TRANSCRIBE_TEST_KEY;
  let calls = 0;
  try {
    globalThis.fetch = async (_input, init) => {
      calls += 1;
      const form = init?.body as FormData;
      assert.equal(form.get("language"), null);
      return new Response(JSON.stringify({ text: "ok" }), { status: 200 });
    };
    await assert.rejects(
      new OpenAITranscriptionBackend(config).transcribe(Float32Array.of(0)),
      /Online transcription failed: missing API key in PI_TRANSCRIBE_TEST_KEY/,
    );
    process.env.PI_TRANSCRIBE_TEST_KEY = "test-key";
    assert.equal(
      await new OpenAITranscriptionBackend(config).transcribe(Float32Array.of(0), { language: undefined }),
      "ok",
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.PI_TRANSCRIBE_TEST_KEY;
    else process.env.PI_TRANSCRIBE_TEST_KEY = previousKey;
  }
});

test("online transcription rejects oversized WAV payloads before fetch", async () => {
  const previousKey = process.env.PI_TRANSCRIBE_TEST_KEY;
  process.env.PI_TRANSCRIBE_TEST_KEY = "test-key";
  let calls = 0;
  try {
    const backend = new OpenAITranscriptionBackend(config, async () => {
      calls += 1;
      return new Response(JSON.stringify({ text: "unexpected" }));
    });
    await assert.rejects(
      backend.transcribe(new Float32Array(13_107_201)),
      /25 MiB upload limit; split or compress/,
    );
    assert.equal(calls, 0);
  } finally {
    if (previousKey === undefined) delete process.env.PI_TRANSCRIBE_TEST_KEY;
    else process.env.PI_TRANSCRIBE_TEST_KEY = previousKey;
  }
});

test("online transcription includes provider error details without the key", async () => {
  const previousKey = process.env.PI_TRANSCRIBE_TEST_KEY;
  process.env.PI_TRANSCRIBE_TEST_KEY = "secret-key";
  try {
    const backend = new OpenAITranscriptionBackend(config, async () =>
      new Response(JSON.stringify({ error: { message: "quota exceeded" } }), { status: 429 }),
    );
    await assert.rejects(
      backend.transcribe(Float32Array.of(0)),
      (error) => error instanceof Error && /quota exceeded/.test(error.message) && !error.message.includes("secret-key"),
    );
  } finally {
    if (previousKey === undefined) delete process.env.PI_TRANSCRIBE_TEST_KEY;
    else process.env.PI_TRANSCRIBE_TEST_KEY = previousKey;
  }
});

test("online transcription preserves an AbortSignal reason", async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.PI_TRANSCRIBE_TEST_KEY;
  process.env.PI_TRANSCRIBE_TEST_KEY = "test-key";
  const controller = new AbortController();
  const reason = new Error("request cancelled");
  try {
    globalThis.fetch = async (_input, init) => {
      await new Promise<void>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
      return new Response(JSON.stringify({ text: "never" }), { status: 200 });
    };
    const result = new OpenAITranscriptionBackend(config).transcribe(Float32Array.of(0), {
      signal: controller.signal,
    });
    controller.abort(reason);
    await assert.rejects(result, (error) => error === reason);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.PI_TRANSCRIBE_TEST_KEY;
    else process.env.PI_TRANSCRIBE_TEST_KEY = previousKey;
  }
});
