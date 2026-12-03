import { GoogleGenAI, ThinkingLevel, type GenerateContentParameters } from '@google/genai';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  GEMINI_MODEL_OPTIONS,
  resolveCompatibleThinkingLevel,
  type GeminiModelId,
  type GeminiThinkingLevel,
} from '../../shared/types.ts';

/**
 * Default Gemini model and thinking level used when a request does not specify overrides.
 */
export const LATEST_FAST_GEMINI_MODEL: GeminiModelId = DEFAULT_GEMINI_MODEL;
export const DEFAULT_CLIP_THINKING_LEVEL: GeminiThinkingLevel = DEFAULT_GEMINI_THINKING_LEVEL;

const ALLOWED_MODELS = new Set<GeminiModelId>(GEMINI_MODEL_OPTIONS.map((m) => m.id));

function resolveSafeModel(requested?: GeminiModelId): GeminiModelId {
  if (requested && ALLOWED_MODELS.has(requested)) {
    return requested;
  }
  return LATEST_FAST_GEMINI_MODEL;
}

function toSdkThinkingLevel(level: GeminiThinkingLevel): ThinkingLevel {
  switch (level) {
    case 'MINIMAL':
      return ThinkingLevel.MINIMAL;
    case 'LOW':
      return ThinkingLevel.LOW;
    case 'HIGH':
      return ThinkingLevel.HIGH;
    case 'XHIGH':
      return ThinkingLevel.XHIGH;
    case 'MEDIUM':
    default:
      return ThinkingLevel.MEDIUM;
  }
}

export interface GeminiCallUsage {
  model: string;
  thinkingLevel: GeminiThinkingLevel;
  durationMs: number;
  promptTokens: number;
  thinkingTokens: number;
  outputTokens: number;
  totalTokens: number;
}

let cachedClient: GoogleGenAI | null = null;

/**
 * Returns a shared server-side GoogleGenAI instance configured with required telemetry headers.
 */
export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets.'
    );
  }

  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

/**
 * Executes an async Gemini operation with exponential backoff on transient failures.
 */
export async function withGeminiRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isNonRetryable =
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('PIPELINE_ABORTED') ||
        msg.includes('400') ||
        msg.includes('403') ||
        msg.includes('404');

      if (isNonRetryable || attempt === maxAttempts) {
        throw formatGeminiError(err);
      }

      const delayMs = 600 * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw formatGeminiError(lastError);
}

/**
 * Streams a structured JSON response from the selected Gemini model and thinking level
 * (defaulting to `gemini-4-hydrogen` at `MEDIUM`), emitting live text progress and exact
 * token/latency usage metrics while supporting instant mid-stream cancellation.
 */
export async function streamGenerateJson<T>(options: {
  contents: GenerateContentParameters['contents'];
  responseSchema: Record<string, unknown>;
  tools?: NonNullable<GenerateContentParameters['config']>['tools'];
  model?: GeminiModelId;
  thinkingLevel?: GeminiThinkingLevel;
  onChunkAccumulated?: (accumulatedText: string) => void;
  onUsage?: (usage: GeminiCallUsage) => void;
  shouldAbort?: () => boolean;
}): Promise<T> {
  const ai = getGeminiClient();
  const resolvedModel = resolveSafeModel(options.model);
  const resolvedLevel = resolveCompatibleThinkingLevel(resolvedModel, options.thinkingLevel);
  const sdkThinkingLevel = toSdkThinkingLevel(resolvedLevel);
  const startedAtMs = Date.now();

  const { rawText, usage } = await withGeminiRetry(async () => {
    const stream = await ai.models.generateContentStream({
      model: resolvedModel,
      contents: options.contents,
      config: {
        ...(options.tools ? { tools: options.tools } : {}),
        responseMimeType: 'application/json',
        responseSchema: options.responseSchema,
        thinkingConfig: {
          thinkingLevel: sdkThinkingLevel,
        },
      },
    });

    let accumulated = '';
    let promptTokens = 0;
    let thinkingTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;

    for await (const chunk of stream) {
      if (options.shouldAbort?.()) {
        throw new Error('PIPELINE_ABORTED');
      }
      const piece = chunk.text;
      if (piece) {
        accumulated += piece;
        options.onChunkAccumulated?.(accumulated);
      }
      const meta = chunk.usageMetadata;
      if (meta) {
        if (typeof meta.promptTokenCount === 'number') promptTokens = meta.promptTokenCount;
        if (typeof meta.thoughtsTokenCount === 'number') thinkingTokens = meta.thoughtsTokenCount;
        if (typeof meta.candidatesTokenCount === 'number') outputTokens = meta.candidatesTokenCount;
        if (typeof meta.totalTokenCount === 'number') totalTokens = meta.totalTokenCount;
      }
    }

    const computedTotal =
      totalTokens > 0 ? totalTokens : promptTokens + thinkingTokens + outputTokens;

    return {
      rawText: accumulated,
      usage: {
        model: resolvedModel,
        thinkingLevel: resolvedLevel,
        durationMs: Math.max(1, Date.now() - startedAtMs),
        promptTokens,
        thinkingTokens,
        outputTokens,
        totalTokens: computedTotal,
      } satisfies GeminiCallUsage,
    };
  });

  options.onUsage?.(usage);

  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    return {} as T;
  }

  return JSON.parse(cleaned) as T;
}

export function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('PIPELINE_ABORTED')) {
    return err instanceof Error ? err : new Error(raw);
  }
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID')) {
    return new Error(
      'Gemini API authentication failed. Please verify GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return new Error(
      'Gemini API rate limit reached. Please wait a moment and try again.'
    );
  }
  return err instanceof Error ? err : new Error(raw);
}
