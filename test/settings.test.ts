import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ONLINE_API_KEY_ENV,
  DEFAULT_ONLINE_BASE_URL,
  DEFAULT_ONLINE_MODEL,
  settingsForOnline,
  settingsForModel,
} from "../src/settings.js";

test("online settings use safe defaults and persist only an environment variable name", () => {
  const settings = settingsForOnline();

  assert.deepEqual(settings.backend, {
    type: "online",
    provider: "openai",
    model: DEFAULT_ONLINE_MODEL,
    baseUrl: DEFAULT_ONLINE_BASE_URL,
    apiKeyEnv: DEFAULT_ONLINE_API_KEY_ENV,
  });
  assert.equal("apiKey" in settings.backend, false);
  assert.equal("model" in settings, false);
});

test("switching to online preserves common settings", () => {
  const local = settingsForModel("whisper-base", "/models/whisper-base.bin", {
    shortcut: "ctrl+shift+t",
    preferredLanguages: ["zh-CN"],
    transcriptionLanguage: "zh",
    chineseOutput: "traditional-taiwan",
    microphone: { type: "system-default" },
  });
  const online = settingsForOnline({
    shortcut: local.shortcut,
    preferredLanguages: local.preferredLanguages,
    transcriptionLanguage: local.transcriptionLanguage,
    chineseOutput: local.chineseOutput,
    microphone: local.microphone,
  });

  assert.equal(online.shortcut, local.shortcut);
  assert.deepEqual(online.preferredLanguages, local.preferredLanguages);
  assert.equal(online.transcriptionLanguage, local.transcriptionLanguage);
  assert.equal(online.chineseOutput, local.chineseOutput);
  assert.deepEqual(online.microphone, local.microphone);
});

test("online settings reject credentials embedded in the URL", () => {
  assert.throws(
    () => settingsForOnline({ baseUrl: "https://user:secret@example.com/v1" }),
    /Invalid online transcription base URL/,
  );
  assert.throws(
    () => settingsForOnline({ apiKeyEnv: "not-a-variable" }),
    /Invalid online transcription API key environment variable/,
  );
});
