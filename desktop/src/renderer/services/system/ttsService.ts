import { useTTSSettingsStore } from '../../stores/audio/ttsSettingsStore';

const MAX_UTTERANCE_LENGTH = 200;
const MAX_QUEUE_SIZE = 3;
const MIN_INTERVAL_MS = 2000;
const MAX_TRACKED_SENDERS = 256;
const ANONYMOUS_SENDER_KEY = '__anonymous__';
export const TTS_PREVIEW_TEXT = 'This is a preview of text-to-speech in Concord Voice.';

let queuedUtteranceCount = 0;
let ttsGeneration = 0;
const lastSpeakBySender = new Map<string, number>();

function recordSenderSpeak(senderKey: string, now: number): void {
  lastSpeakBySender.delete(senderKey);
  lastSpeakBySender.set(senderKey, now);
  if (lastSpeakBySender.size > MAX_TRACKED_SENDERS) {
    const oldest = lastSpeakBySender.keys().next().value;
    if (oldest !== undefined) lastSpeakBySender.delete(oldest);
  }
}

function isRateLimited(senderName: string | undefined, now: number): boolean {
  if (senderName !== undefined && senderName.trim() !== '') {
    const senderKey = senderName.trim().toLowerCase();
    const prev = lastSpeakBySender.get(senderKey);
    if (prev !== undefined && now - prev < MIN_INTERVAL_MS) return true;
    recordSenderSpeak(senderKey, now);
    return false;
  }
  const prevAnon = lastSpeakBySender.get(ANONYMOUS_SENDER_KEY);
  if (prevAnon !== undefined && now - prevAnon < MIN_INTERVAL_MS && queuedUtteranceCount > 0) {
    return true;
  }
  recordSenderSpeak(ANONYMOUS_SENDER_KEY, now);
  return false;
}

function resetQueueTracking(): void {
  ttsGeneration += 1;
  queuedUtteranceCount = 0;
}

interface UtteranceSettings {
  voiceURI: string | null;
  rate: number;
  volume: number;
}

export interface TTSPreviewOptions {
  voiceURI?: string | null;
  rate?: number;
  volume?: number;
  onEnd?: () => void;
  onError?: () => void;
}

function createConfiguredUtterance(
  text: string,
  settings: UtteranceSettings,
  voices = globalThis.speechSynthesis?.getVoices() ?? []
): SpeechSynthesisUtterance {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = settings.rate;
  utterance.volume = settings.volume;

  if (settings.voiceURI) {
    const match = voices.find((v) => v.voiceURI === settings.voiceURI);
    if (match) {
      utterance.voice = match;
    }
  }

  return utterance;
}

/**
 * Speak text aloud using the Web Speech API.
 * Respects the user's TTS settings (voice, rate, volume).
 * Rate-limited: max 1 utterance per 2 seconds, queue of 3.
 */
export function speak(text: string, senderName?: string): void {
  if (!globalThis.speechSynthesis) return;

  const { ttsEnabled, ttsVoice, ttsRate, ttsVolume } = useTTSSettingsStore.getState();
  if (!ttsEnabled) return;

  if (queuedUtteranceCount >= MAX_QUEUE_SIZE) return;

  const now = Date.now();
  if (isRateLimited(senderName, now)) return;

  // Truncate long messages
  let utteranceText = text;
  if (senderName) {
    utteranceText = `${senderName} says: ${text}`;
  }
  if (utteranceText.length > MAX_UTTERANCE_LENGTH) {
    utteranceText = utteranceText.slice(0, MAX_UTTERANCE_LENGTH - 3) + '...';
  }

  const utterance = createConfiguredUtterance(utteranceText, {
    voiceURI: ttsVoice,
    rate: ttsRate,
    volume: ttsVolume,
  });

  const generation = ttsGeneration;
  let settled = false;
  const releaseSlot = () => {
    if (settled || generation !== ttsGeneration) return;
    settled = true;
    queuedUtteranceCount = Math.max(0, queuedUtteranceCount - 1);
  };
  utterance.onend = releaseSlot;
  utterance.onerror = releaseSlot;

  queuedUtteranceCount += 1;
  try {
    globalThis.speechSynthesis.speak(utterance);
  } catch (err) {
    releaseSlot();
    throw err;
  }
}

/**
 * Speak a fixed preview phrase from Settings.
 * Bypasses the TTS enabled gate and message rate limit because this is user-initiated.
 */
export function preview(options: TTSPreviewOptions = {}): boolean {
  const synthesis = globalThis.speechSynthesis;
  if (!synthesis) return false;

  const voices = synthesis.getVoices();
  if (voices.length === 0) return false;

  const { ttsVoice, ttsRate, ttsVolume } = useTTSSettingsStore.getState();
  const voiceURI = options.voiceURI === undefined ? ttsVoice : options.voiceURI;
  const rate = options.rate ?? ttsRate;
  const volume = options.volume ?? ttsVolume;

  const utterance = createConfiguredUtterance(
    TTS_PREVIEW_TEXT,
    {
      voiceURI: voiceURI ?? null,
      rate,
      volume,
    },
    voices
  );
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = () => options.onError?.();

  resetQueueTracking();
  synthesis.cancel();
  synthesis.speak(utterance);
  return true;
}

/**
 * Stop all current and queued TTS speech.
 */
export function stop(): void {
  resetQueueTracking();
  if (!globalThis.speechSynthesis) return;
  globalThis.speechSynthesis.cancel();
}

/**
 * Clear queue counters and per-sender rate-limit state on account reset/logout.
 */
export function resetTTSState(): void {
  lastSpeakBySender.clear();
  stop();
}

/** Current count of queued/speaking utterances tracked locally. */
export function getQueuedUtteranceCount(): number {
  return queuedUtteranceCount;
}

/**
 * Get available TTS voices.
 */
export function getVoices(): SpeechSynthesisVoice[] {
  if (!globalThis.speechSynthesis) return [];
  return globalThis.speechSynthesis.getVoices();
}

/**
 * Check if TTS is currently speaking.
 */
export function isSpeaking(): boolean {
  if (!globalThis.speechSynthesis) return false;
  return globalThis.speechSynthesis.speaking;
}
