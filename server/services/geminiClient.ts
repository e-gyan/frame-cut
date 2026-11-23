import { GoogleGenAI, ThinkingLevel, type GenerateContentParameters } from '@google/genai';

/**
 * Central latest fast Gemini 4 model used across all FrameCut generations
 * (clip discovery, URL/transcript segmentation, trim sync, clip expansion, and sentiment analysis).
 */
export const LATEST_FAST_GEMINI_MODEL = 'gemini-4-hydrogen';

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
 * Streams a structured JSON response from the latest fast Gemini 4 model (`gemini-4-hydrogen`)
 * with `ThinkingLevel.LOW` for minimum latency, emitting live text progress as chunks arrive
 * and supporting instant mid-stream cancellation when the user clicks Stop.
 */
export async function streamGenerateJson<T>(options: {
  contents: GenerateContentParameters['contents'];
  responseSchema: Record<string, unknown>;
  tools?: NonNullable<GenerateContentParameters['config']>['tools'];
  thinkingLevel?: ThinkingLevel;
  onChunkAccumulated?: (accumulatedText: string) => void;
  shouldAbort?: () => boolean;
}): Promise<T> {
  const ai = getGeminiClient();

  const rawText = await withGeminiRetry(async () => {
    const stream = await ai.models.generateContentStream({
      model: LATEST_FAST_GEMINI_MODEL,
      contents: options.contents,
      config: {
        ...(options.tools ? { tools: options.tools } : {}),
        responseMimeType: 'application/json',
        responseSchema: options.responseSchema,
        thinkingConfig: {
          thinkingLevel: options.thinkingLevel ?? ThinkingLevel.LOW,
        },
      },
    });

    let accumulated = '';
    for await (const chunk of stream) {
      if (options.shouldAbort?.()) {
        throw new Error('PIPELINE_ABORTED');
      }
      const piece = chunk.text;
      if (piece) {
        accumulated += piece;
        options.onChunkAccumulated?.(accumulated);
      }
    }
    return accumulated;
  });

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
