# pi-transcribe

Speech-to-text dictation for Pi with local or online backends.

## Install

Install directly from GitHub:

```bash
pi install ssh://git@github.com/earendil-works/pi-transcribe
```

After the first npm release, it can also be installed with:

```bash
pi install npm:@earendil-works/pi-transcribe
```

## Usage

The extension registers:

- a configurable terminal shortcut (`Ctrl+Alt+Z` by default) to start and stop recording;
- a `transcribe_file` tool that the agent can use to transcribe local audio or video files;
- `/transcribe` for preferred languages, model, transcription language, microphone, and shortcut settings.

To develop or run it from a checkout:

```bash
npm install --ignore-scripts
pi -e /absolute/path/to/pi-transcribe
```

While iterating on setup, enable the debug-only onboarding command when starting Pi:

```bash
PI_TRANSCRIBE_DEBUG=1 pi -e /absolute/path/to/pi-transcribe
```

Then run `/transcribe-onboarding` to replay the complete onboarding flow. The command is not registered unless `PI_TRANSCRIBE_DEBUG=1`. Canceling before selecting a model leaves the current configuration unchanged; model selections are applied immediately.

Press the shortcut while Pi has focus, speak, then press it again. A live level meter appears above the editor while recording. `Esc` cancels. Audio is transcribed with the configured backend and inserted at the editor cursor. Streaming-capable local models process roughly 500 ms audio chunks while recording; the online backend and other local models use the complete recording after it stops. The shortcut is a Pi terminal binding, not a global OS hotkey.

## Backends, endpoints, and privacy

Use `/transcribe` in Pi's interactive TUI to choose or switch between backends and edit backend settings:

- **Local (`transcribe.cpp`)** keeps transcription on this device. The selected model is downloaded from Hugging Face after confirmation; transcription itself makes no network requests.
- **Online (OpenAI-compatible)** sends audio to the configured endpoint. The defaults are `https://api.openai.com/v1`, model `gpt-4o-mini-transcribe`, and API key environment variable `OPENAI_API_KEY`. The endpoint receives `POST /audio/transcriptions` and must return JSON containing a `text` string.

Set the API key in the environment before starting Pi. pi-transcribe stores only the environment variable name, never the key itself:

```bash
export OPENAI_API_KEY=your-api-key
```

Online microphone dictation records on this device, then uploads one complete clip when recording stops; it does not provide live streaming partial results. `transcribe_file` accepts local paths only and still requires local FFmpeg to decode audio or video. With the online backend, decoding happens locally and the resulting audio is uploaded to the endpoint. The same two-operation queue, one-decoder limit, and 128 MiB (about 35 minutes at 16 kHz mono) decoded-audio limit apply.

## File transcription and FFmpeg

The agent can call `transcribe_file` for local audio or video files. Transcription jobs share one loaded model; queued files reuse it, while microphone dictation runs before waiting file jobs after any active job finishes. To bound memory use, at most two file operations are admitted at once, only one FFmpeg decoder runs at a time, and decoded audio is limited to 128 MiB (about 35 minutes). File decoding requires the `ffmpeg` executable; microphone dictation does not. Install FFmpeg with your system package manager:

```bash
# macOS with Homebrew
brew install ffmpeg

# Debian or Ubuntu
sudo apt install ffmpeg

# Windows with winget
winget install Gyan.FFmpeg
```

If FFmpeg is installed outside `PATH`, point pi-transcribe at it before starting Pi:

```bash
export PI_TRANSCRIBE_FFMPEG_PATH=/path/to/ffmpeg
```

When FFmpeg is unavailable, `transcribe_file` reports platform-specific guidance to the agent. The agent should ask before running a package-manager command. Model setup is still explicit: run `/transcribe` once in the interactive TUI to choose and, after confirmation, download a local model.
