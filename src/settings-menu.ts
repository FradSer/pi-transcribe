import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAvailableMicrophones, testMicrophonePermission } from "./audio.js";
import { displayLanguage, getCatalogModel } from "./catalog.js";
import { chineseOutputSummary, isChineseLanguage } from "./chinese.js";
import {
  chooseLanguages,
  chooseTranscriptionLanguage,
  transcriptionLanguageSummary,
} from "./model-picker.js";
import { runModelSelection } from "./onboarding.js";
import {
  isLocalSettings,
  isOnlineSettings,
  settingsForOnline,
  writeSettings,
  type ChineseOutput,
  type MicrophoneSetting,
  type OnlineTranscribeSettings,
  type TranscribeSettings,
} from "./settings.js";
import { displayShortcut } from "./shortcut-core.js";
import { chooseShortcut } from "./shortcuts.js";

const MACOS_MICROPHONE_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
const SETTING_LABEL_WIDTH = "Transcription language".length;

function settingChoice(
  theme: ExtensionContext["ui"]["theme"],
  label: string,
  value: string,
): string {
  return `${theme.fg("muted", label.padEnd(SETTING_LABEL_WIDTH))}  ${value}`;
}

function preferredLanguagesSummary(languages: readonly string[]): string {
  const names = languages.map(displayLanguage);
  const visible = names.slice(0, 3).join(", ");
  return names.length > 3 ? `${visible} +${names.length - 3}` : visible;
}

function microphoneSummary(microphone: MicrophoneSetting): string {
  if (microphone.type === "system-default") return "System default";
  const duplicate = microphone.occurrence > 0 ? ` · device ${microphone.occurrence + 1}` : "";
  return `${microphone.name}${duplicate}`;
}

function onlineSummary(settings: OnlineTranscribeSettings): string {
  return `${settings.backend.model} · ${settings.backend.baseUrl}`;
}

async function chooseOnlineSettings(
  ctx: ExtensionContext,
  current: OnlineTranscribeSettings,
): Promise<OnlineTranscribeSettings | undefined> {
  const baseUrl = await ctx.ui.input("Online transcription base URL", current.backend.baseUrl);
  if (!baseUrl?.trim()) return undefined;
  const model = await ctx.ui.input("Online transcription model", current.backend.model);
  if (!model?.trim()) return undefined;
  const apiKeyEnv = await ctx.ui.input(
    "API key environment variable (the key itself is never saved)",
    current.backend.apiKeyEnv,
  );
  if (!apiKeyEnv?.trim()) return undefined;
  try {
    return settingsForOnline({
      shortcut: current.shortcut,
      preferredLanguages: current.preferredLanguages,
      transcriptionLanguage: current.transcriptionLanguage,
      chineseOutput: current.chineseOutput,
      microphone: current.microphone,
      baseUrl,
      model,
      apiKeyEnv,
    });
  } catch (error) {
    ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
    return undefined;
  }
}

function replaceSettings(target: TranscribeSettings, updated: TranscribeSettings): void {
  if (isOnlineSettings(updated)) delete (target as { model?: unknown }).model;
  Object.assign(target, updated);
}

async function chooseChineseOutput(
  ctx: ExtensionContext,
  current: ChineseOutput,
): Promise<ChineseOutput | undefined> {
  const options: ChineseOutput[] = [
    "simplified",
    "traditional-taiwan",
    "traditional-hong-kong",
  ];
  const selected = await ctx.ui.select(
    `Chinese output · ${chineseOutputSummary(current)}`,
    options.map(chineseOutputSummary),
  );
  return options.find((option) => chineseOutputSummary(option) === selected);
}

function microphonesEqual(left: MicrophoneSetting, right: MicrophoneSetting): boolean {
  return (
    left.type === right.type &&
    (left.type === "system-default" ||
      (right.type === "device" &&
        left.name === right.name &&
        left.occurrence === right.occurrence))
  );
}

async function chooseMicrophone(
  ctx: ExtensionContext,
  current: MicrophoneSetting,
): Promise<MicrophoneSetting | undefined> {
  let devices: string[];
  try {
    devices = getAvailableMicrophones();
  } catch (error) {
    ctx.ui.notify(
      `Could not list microphones: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return undefined;
  }

  const totals = new Map<string, number>();
  for (const name of devices) totals.set(name, (totals.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const options = devices.map((name) => {
    const occurrence = seen.get(name) ?? 0;
    seen.set(name, occurrence + 1);
    return {
      label: (totals.get(name) ?? 0) > 1 ? `${name} · device ${occurrence + 1}` : name,
      value: { type: "device", name, occurrence } as const,
    };
  });
  const systemDefault = "Use system default";
  const choice = await ctx.ui.select(
    `Microphone input · ${microphoneSummary(current)}`,
    [systemDefault, ...options.map((option) => option.label)],
  );
  if (!choice) return undefined;
  if (choice === systemDefault) return { type: "system-default" };
  return options.find((option) => option.label === choice)?.value;
}

export async function openMacOSMicrophoneSettings(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  if (process.platform !== "darwin") return;
  const result = await pi.exec("open", [MACOS_MICROPHONE_SETTINGS_URL]);
  if (result.code === 0) {
    ctx.ui.notify(
      "Enable microphone access for your terminal app, then return to Pi and try recording. A terminal restart may be required.",
      "info",
    );
  } else {
    ctx.ui.notify(
      "Could not open System Settings. Open Privacy & Security → Microphone manually.",
      "error",
    );
  }
}

export async function offerMacOSPermissionHelp(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  if (process.platform !== "darwin") return;
  const openSettings = await ctx.ui.confirm(
    "Microphone access",
    "Microphone capture failed. Open macOS Privacy & Security → Microphone settings?",
  );
  if (openSettings) await openMacOSMicrophoneSettings(pi, ctx);
}

export async function showSettingsMenu(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  configured: TranscribeSettings,
  registeredShortcut: string,
): Promise<boolean> {
  while (true) {
    const local = isLocalSettings(configured);
    const model = local ? getCatalogModel(configured.model.id) : undefined;
    const micResult = await testMicrophonePermission();
    const theme = ctx.ui.theme;
    let micLine: string;
    if (micResult.status === "granted") {
      micLine = `Microphone: ${theme.fg("success", "✓ Access granted")}`;
    } else if (micResult.status === "denied") {
      micLine = `Microphone: ${theme.fg("error", "✗ Access denied")}`;
    } else if (micResult.status === "not-determined") {
      micLine = `Microphone: ${theme.fg("warning", "⚠ Not yet requested")} — first recording will prompt for access`;
    } else {
      micLine = `Microphone: ${theme.fg("warning", "⚠")} ${micResult.message}`;
    }

    const summary = ["pi-transcribe settings", micLine].join("\n");
    const preferredLanguagesChoice = settingChoice(
      theme,
      "Preferred languages",
      preferredLanguagesSummary(configured.preferredLanguages),
    );
    const backendChoice = settingChoice(
      theme,
      "Backend",
      local ? "Local (transcribe.cpp)" : "Online (OpenAI-compatible)",
    );
    const modelChoice = local && model ? settingChoice(theme, "Model", model.name) : undefined;
    const languageChoice = local && model
      ? settingChoice(
          theme,
          "Transcription language",
          transcriptionLanguageSummary(configured.transcriptionLanguage, model),
        )
      : undefined;
    const chineseOutputChoice = settingChoice(
      theme,
      "Chinese output",
      chineseOutputSummary(configured.chineseOutput),
    );
    const microphoneChoice = settingChoice(
      theme,
      "Microphone",
      microphoneSummary(configured.microphone),
    );
    const shortcutChoice = settingChoice(
      theme,
      "Shortcut",
      displayShortcut(configured.shortcut),
    );
    const showMicFix = micResult.status === "denied";
    const showChineseOutput =
      (configured.transcriptionLanguage !== "auto" &&
        isChineseLanguage(configured.transcriptionLanguage)) ||
      configured.preferredLanguages.some(isChineseLanguage);
    const choices = [
      ...(showMicFix ? ["⚠ Fix: open macOS microphone settings"] : []),
      backendChoice,
      preferredLanguagesChoice,
      ...(modelChoice ? [modelChoice] : []),
      ...(languageChoice ? [languageChoice] : []),
      ...(showChineseOutput ? [chineseOutputChoice] : []),
      microphoneChoice,
      shortcutChoice,
      "Done",
    ];
    const choice = await ctx.ui.select(summary, choices);
    if (!choice || choice === "Done") {
      return configured.shortcut !== registeredShortcut;
    }

    if (choice === "⚠ Fix: open macOS microphone settings") {
      await openMacOSMicrophoneSettings(pi, ctx);
      continue;
    }
    if (choice === backendChoice) {
      const selected = await ctx.ui.select("Transcription backend", [
        "Local transcription (on this device)",
        "Online transcription (OpenAI-compatible)",
      ]);
      if (!selected) continue;
      if (selected === "Online transcription (OpenAI-compatible)") {
        if (isOnlineSettings(configured)) {
          const updated = await chooseOnlineSettings(ctx, configured);
          if (!updated) continue;
          await writeSettings(updated);
          replaceSettings(configured, updated);
          ctx.ui.notify("Online transcription settings saved", "info");
        } else {
          const online = settingsForOnline({
            shortcut: configured.shortcut,
            preferredLanguages: configured.preferredLanguages,
            transcriptionLanguage: configured.transcriptionLanguage,
            chineseOutput: configured.chineseOutput,
            microphone: configured.microphone,
          });
          const updated = await chooseOnlineSettings(ctx, online);
          if (!updated) continue;
          await writeSettings(updated);
          replaceSettings(configured, updated);
          ctx.ui.notify("Online transcription selected", "info");
        }
      } else if (!local) {
        const changed = await runModelSelection(ctx, {
          shortcut: configured.shortcut,
          preferredLanguages: configured.preferredLanguages,
          transcriptionLanguage: configured.transcriptionLanguage,
          chineseOutput: configured.chineseOutput,
          microphone: configured.microphone,
          continueAfterSelection: true,
        });
        if (changed) replaceSettings(configured, changed);
      }
      continue;
    }
    if (choice === preferredLanguagesChoice) {
      // Esc and Continue both save; the picker edits live state.
      const selection = await chooseLanguages(ctx, configured.preferredLanguages);
      const preferredLanguages = selection?.languages;
      if (
        !preferredLanguages ||
        preferredLanguages.join("\0") === configured.preferredLanguages.join("\0")
      ) {
        continue;
      }

      const updated: TranscribeSettings = { ...configured, preferredLanguages };
      await writeSettings(updated);
      Object.assign(configured, updated);
      ctx.ui.notify("Preferred languages saved", "info");
      continue;
    }
    if (choice === modelChoice && local) {
      const changed = await runModelSelection(ctx, {
        shortcut: configured.shortcut,
        preferredLanguages: configured.preferredLanguages,
        transcriptionLanguage: configured.transcriptionLanguage,
        chineseOutput: configured.chineseOutput,
        currentModelId: configured.model.id,
        microphone: configured.microphone,
        onPreferredLanguagesChange: async (preferredLanguages) => {
          const updated: TranscribeSettings = { ...configured, preferredLanguages };
          await writeSettings(updated);
          Object.assign(configured, updated);
          ctx.ui.notify("Preferred languages saved", "info");
        },
      });
      if (changed) Object.assign(configured, changed);
      continue;
    }
    if (choice === languageChoice && local && model) {
      const transcriptionLanguage = await chooseTranscriptionLanguage(
        ctx,
        model,
        configured.transcriptionLanguage,
        configured.preferredLanguages,
      );
      if (!transcriptionLanguage || transcriptionLanguage === configured.transcriptionLanguage) {
        continue;
      }
      const updated: TranscribeSettings = { ...configured, transcriptionLanguage };
      await writeSettings(updated);
      Object.assign(configured, updated);
      ctx.ui.notify(
        `Transcription language saved as ${transcriptionLanguageSummary(transcriptionLanguage, model)}`,
        "info",
      );
      continue;
    }
    if (choice === chineseOutputChoice) {
      const chineseOutput = await chooseChineseOutput(ctx, configured.chineseOutput);
      if (!chineseOutput || chineseOutput === configured.chineseOutput) continue;

      const updated: TranscribeSettings = { ...configured, chineseOutput };
      await writeSettings(updated);
      Object.assign(configured, updated);
      ctx.ui.notify(`Chinese output saved as ${chineseOutputSummary(chineseOutput)}`, "info");
      continue;
    }
    if (choice === microphoneChoice) {
      const microphone = await chooseMicrophone(ctx, configured.microphone);
      if (!microphone || microphonesEqual(microphone, configured.microphone)) continue;

      const updated: TranscribeSettings = { ...configured, microphone };
      await writeSettings(updated);
      Object.assign(configured, updated);
      ctx.ui.notify(`Microphone saved as ${microphoneSummary(microphone)}`, "info");
      continue;
    }
    if (choice === shortcutChoice) {
      const shortcut = await chooseShortcut(ctx);
      if (!shortcut || shortcut === configured.shortcut) continue;

      const updated: TranscribeSettings = { ...configured, shortcut };
      await writeSettings(updated);
      Object.assign(configured, updated);
      ctx.ui.notify(
        `Shortcut saved as ${displayShortcut(shortcut)}. It will apply when the settings menu closes; other open Pi processes must be reloaded separately.`,
        "info",
      );
    }
  }
}
