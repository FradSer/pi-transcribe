Feature: Switching transcription backends

  Scenario: Local settings continue to use the local model backend
    Given transcription settings use the transcribe-cpp backend and a catalog model path
    When the transcription service transcribes a PCM clip
    Then it creates or reuses a local model backend for that settings entry
    And the transcript is returned without an online request

  Scenario: Online settings submit a completed clip to the configured endpoint
    Given transcription settings use the online OpenAI-compatible backend
    When the transcription service transcribes a PCM clip
    Then it sends a 16 kHz mono PCM WAV multipart file to the configured endpoint
    And it includes the configured model and JSON response format
    And the returned transcript text is returned to the caller

  Scenario: Online cancellation aborts the request
    Given an online transcription request is in flight
    When its AbortSignal is aborted
    Then the request is aborted
    And the transcription promise rejects with the abort reason

  Scenario: Online uploads reject audio over the provider limit
    Given a PCM clip whose WAV payload is larger than 25 MiB
    When online transcription starts
    Then the request is rejected before fetch is called
    And the error explains that the audio must be split or compressed

  Scenario: Online provider errors retain safe diagnostics
    Given the online endpoint returns a non-success response with a provider error body
    When online transcription starts
    Then the provider error is included in the failure
    And the configured API key is not included in the failure

  Scenario: Interactive dictation keeps the batch path for online backends
    Given an online backend has no streaming support
    When a dictation reservation is submitted
    Then the complete PCM clip is sent once after submission
