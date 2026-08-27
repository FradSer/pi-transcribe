import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalLanguage,
  getCatalogModel,
  modelMatchesLanguage,
  modelSupportsLanguage,
  type CatalogModel,
} from "./catalog.js";
import { DEFAULT_SHORTCUT, normalizeShortcut } from "./shortcut-core.js";

const SETTINGS_VERSION = 1;

export const DEFAULT_ONLINE_PROVIDER = "openai" as const;
export const DEFAULT_ONLINE_MODEL = "gpt-4o-mini-transcribe";
export const DEFAULT_ONLINE_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_ONLINE_API_KEY_ENV = "OPENAI_API_KEY";

export type MicrophoneSetting =
  | { type: "system-default" }
  | { type: "device"; name: string; occurrence: number };

export const DEFAULT_MICROPHONE: MicrophoneSetting = { type: "system-default" };

export type ChineseOutput = "simplified" | "traditional-taiwan" | "traditional-hong-kong";

function defaultChineseOutput(): ChineseOutput {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale;
  const subtags = locale.toLowerCase().split("-");
  if (subtags.includes("hk") || subtags.includes("mo")) return "traditional-hong-kong";
  if (subtags.includes("tw") || subtags.includes("hant")) return "traditional-taiwan";
  return "simplified";
}

/** "auto" asks a capable model to detect the language; otherwise this is a language code. */
export type TranscriptionLanguage = string;

export type CommonTranscribeSettings = {
  version: 1;
  shortcut: string;
  preferredLanguages: string[];
  transcriptionLanguage: TranscriptionLanguage;
  chineseOutput: ChineseOutput;
  microphone: MicrophoneSetting;
};

export type LocalTranscribeSettings = CommonTranscribeSettings & {
  backend: { type: "transcribe-cpp" };
  model: {
    source: "catalog";
    id: string;
    path: string;
  };
};

export type OnlineTranscribeSettings = CommonTranscribeSettings & {
  backend: {
    type: "online";
    provider: "openai";
    model: string;
    baseUrl: string;
    apiKeyEnv: string;
  };
};

export type TranscribeSettings = LocalTranscribeSettings | OnlineTranscribeSettings;

type SettingsReadResult = {
  settings?: TranscribeSettings;
  warning?: string;
};

function settingsPath(): string {
  return join(getAgentDir(), "pi-transcribe.json");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLanguages(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((language) => typeof language === "string")) {
    return undefined;
  }
  const languages = [...new Set(value.map(canonicalLanguage).filter(Boolean))];
  return languages.length > 0 ? languages : undefined;
}

function validateChineseOutput(value: unknown): ChineseOutput {
  return value === "simplified" ||
    value === "traditional-taiwan" ||
    value === "traditional-hong-kong"
    ? value
    : defaultChineseOutput();
}

function validateMicrophone(value: unknown): MicrophoneSetting | undefined {
  if (!isObject(value)) return undefined;
  if (value.type === "system-default") return { type: "system-default" };
  if (
    value.type !== "device" ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    !Number.isInteger(value.occurrence) ||
    (value.occurrence as number) < 0
  ) {
    return undefined;
  }
  return { type: "device", name: value.name, occurrence: value.occurrence as number };
}

function normalizeOnlineBaseUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    return undefined;
  }
  if (url.hash || url.search) return undefined;
  return url.toString().replace(/\/+$/, "");
}

function normalizeApiKeyEnv(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return undefined;
  return value;
}

export function isLocalSettings(settings: TranscribeSettings): settings is LocalTranscribeSettings {
  return settings.backend.type === "transcribe-cpp";
}

export function isOnlineSettings(settings: TranscribeSettings): settings is OnlineTranscribeSettings {
  return settings.backend.type === "online";
}

function defaultTranscriptionLanguage(
  model: CatalogModel,
  preferredLanguages: readonly string[] = [],
): TranscriptionLanguage {
  if (model.capabilities.languageDetection) return "auto";
  const preferred = preferredLanguages.find((language) => modelMatchesLanguage(model, language));
  return (
    model.languages.find(
      (language) => preferred && canonicalLanguage(language) === canonicalLanguage(preferred),
    ) ??
    model.languages[0] ??
    "en"
  );
}

/** Keep an exact model language when possible; otherwise choose a safe default. */
export function transcriptionLanguageForModel(
  value: unknown,
  model: CatalogModel,
  preferredLanguages: readonly string[] = [],
): TranscriptionLanguage {
  if (typeof value === "string") {
    if (value === "auto" && model.capabilities.languageDetection) return value;
    if (value !== "auto" && modelSupportsLanguage(model, value)) return value;
  }
  return defaultTranscriptionLanguage(model, preferredLanguages);
}

function validateSettings(value: unknown): TranscribeSettings | undefined {
  if (!isObject(value) || value.version !== SETTINGS_VERSION) return undefined;
  const shortcut =
    typeof value.shortcut === "string" ? normalizeShortcut(value.shortcut) : undefined;
  if (!shortcut) return undefined;

  const preferredLanguages = normalizeLanguages(value.preferredLanguages);
  const microphone = validateMicrophone(value.microphone);
  if (!preferredLanguages || !microphone) return undefined;

  if (isObject(value.backend) && value.backend.type === "online") {
    const backendKeys = Object.keys(value.backend).sort().join(",");
    if (backendKeys !== "apiKeyEnv,baseUrl,model,provider,type") return undefined;
    if (
      value.backend.provider !== DEFAULT_ONLINE_PROVIDER ||
      typeof value.backend.model !== "string" ||
      !value.backend.model.trim() ||
      "model" in value
    ) {
      return undefined;
    }
    const baseUrl = normalizeOnlineBaseUrl(value.backend.baseUrl);
    const apiKeyEnv = normalizeApiKeyEnv(value.backend.apiKeyEnv);
    if (!baseUrl || !apiKeyEnv) return undefined;
    return {
      version: SETTINGS_VERSION,
      backend: {
        type: "online",
        provider: "openai",
        model: value.backend.model.trim(),
        baseUrl,
        apiKeyEnv,
      },
      shortcut,
      preferredLanguages,
      transcriptionLanguage:
        typeof value.transcriptionLanguage === "string" && value.transcriptionLanguage.trim()
          ? value.transcriptionLanguage.trim()
          : "auto",
      chineseOutput: validateChineseOutput(value.chineseOutput),
      microphone,
    };
  }

  if (!isObject(value.backend) || value.backend.type !== "transcribe-cpp") return undefined;
  if (!isObject(value.model) || value.model.source !== "catalog") return undefined;
  if (typeof value.model.id !== "string") return undefined;
  const model = getCatalogModel(value.model.id);
  if (!model) return undefined;
  if (typeof value.model.path !== "string" || value.model.path.length === 0) return undefined;

  return {
    version: SETTINGS_VERSION,
    backend: { type: "transcribe-cpp" },
    shortcut,
    preferredLanguages,
    transcriptionLanguage: transcriptionLanguageForModel(
      value.transcriptionLanguage,
      model,
      preferredLanguages,
    ),
    chineseOutput: validateChineseOutput(value.chineseOutput),
    microphone,
    model: {
      source: "catalog",
      id: value.model.id,
      path: value.model.path,
    },
  };
}

export async function readSettings(): Promise<SettingsReadResult> {
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsPath(), "utf8"));
    const settings = validateSettings(parsed);
    return settings
      ? { settings }
      : { warning: `Invalid settings in ${settingsPath()}; configuration is required.` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    return {
      warning: `Could not read ${settingsPath()}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function writeSettings(settings: TranscribeSettings): Promise<void> {
  const path = settingsPath();
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  const content = `${JSON.stringify(settings, null, 2)}\n`;

  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

type CommonSettingsOptions = {
  shortcut?: string;
  preferredLanguages?: readonly string[];
  transcriptionLanguage?: TranscriptionLanguage;
  chineseOutput?: ChineseOutput;
  microphone?: MicrophoneSetting;
};

type ModelSettingsOptions = CommonSettingsOptions;

export function settingsForModel(
  modelId: string,
  modelPath: string,
  options: ModelSettingsOptions = {},
): LocalTranscribeSettings {
  const model = getCatalogModel(modelId);
  if (!model) throw new Error(`Unknown catalog model: ${modelId}`);
  const preferredLanguages = [
    ...new Set((options.preferredLanguages ?? ["en"]).map(canonicalLanguage)),
  ];
  return {
    version: SETTINGS_VERSION,
    backend: { type: "transcribe-cpp" },
    shortcut: options.shortcut ?? DEFAULT_SHORTCUT,
    preferredLanguages,
    transcriptionLanguage: transcriptionLanguageForModel(
      options.transcriptionLanguage,
      model,
      preferredLanguages,
    ),
    chineseOutput: options.chineseOutput ?? defaultChineseOutput(),
    microphone: { ...(options.microphone ?? DEFAULT_MICROPHONE) },
    model: { source: "catalog", id: modelId, path: modelPath },
  };
}

export type OnlineSettingsOptions = CommonSettingsOptions & {
  provider?: "openai";
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
};

export function settingsForOnline(options: OnlineSettingsOptions = {}): OnlineTranscribeSettings {
  const preferredLanguages = [
    ...new Set((options.preferredLanguages ?? ["en"]).map(canonicalLanguage)),
  ];
  const model = options.model?.trim() || DEFAULT_ONLINE_MODEL;
  const baseUrl = normalizeOnlineBaseUrl(options.baseUrl ?? DEFAULT_ONLINE_BASE_URL);
  const apiKeyEnv = normalizeApiKeyEnv(options.apiKeyEnv ?? DEFAULT_ONLINE_API_KEY_ENV);
  if (!baseUrl) throw new Error(`Invalid online transcription base URL: ${options.baseUrl}`);
  if (!apiKeyEnv) throw new Error(`Invalid online transcription API key environment variable: ${options.apiKeyEnv}`);
  if (options.provider && options.provider !== DEFAULT_ONLINE_PROVIDER) {
    throw new Error(`Unsupported online transcription provider: ${options.provider}`);
  }
  return {
    version: SETTINGS_VERSION,
    backend: {
      type: "online",
      provider: DEFAULT_ONLINE_PROVIDER,
      model,
      baseUrl,
      apiKeyEnv,
    },
    shortcut: options.shortcut ?? DEFAULT_SHORTCUT,
    preferredLanguages,
    transcriptionLanguage: options.transcriptionLanguage?.trim() || "auto",
    chineseOutput: options.chineseOutput ?? defaultChineseOutput(),
    microphone: { ...(options.microphone ?? DEFAULT_MICROPHONE) },
  };
}
