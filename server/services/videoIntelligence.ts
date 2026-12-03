import { Type } from '@google/genai';
import { v4 as uuidv4 } from 'uuid';
import type {
  ClipPreferences,
  ClipSentimentAnalysis,
  ClipSentimentMoment,
  ClipSentimentTone,
  ClipTone,
  GenerationUsageStats,
  SocialCopy,
  SocialPlatform,
  TranscriptLine,
  VideoClip,
  VideoProject,
} from '../../shared/types.ts';
import {
  MAX_CLIP_DURATION_SECONDS,
  MIN_CLIP_DURATION_SECONDS,
} from '../../shared/types.ts';
import {
  DEFAULT_CLIP_THINKING_LEVEL,
  LATEST_FAST_GEMINI_MODEL,
  getGeminiClient,
  streamGenerateJson,
  withGeminiRetry,
  type GeminiCallUsage,
} from './geminiClient.ts';

function summarizeGenerationUsage(
  calls: GeminiCallUsage[],
  clipsGenerated: number,
  fallbackPrefs?: Pick<ClipPreferences, 'geminiModel' | 'thinkingLevel'>
): GenerationUsageStats {
  const promptTokens = calls.reduce((sum, c) => sum + c.promptTokens, 0);
  const thinkingTokens = calls.reduce((sum, c) => sum + c.thinkingTokens, 0);
  const outputTokens = calls.reduce((sum, c) => sum + c.outputTokens, 0);
  const totalTokens = calls.reduce((sum, c) => sum + c.totalTokens, 0);
  const durationMs = calls.reduce((sum, c) => sum + c.durationMs, 0);
  const safeClipDivisor = Math.max(1, clipsGenerated);
  const last = calls[calls.length - 1];

  return {
    model: last?.model || fallbackPrefs?.geminiModel || LATEST_FAST_GEMINI_MODEL,
    thinkingLevel: last?.thinkingLevel || fallbackPrefs?.thinkingLevel || DEFAULT_CLIP_THINKING_LEVEL,
    apiCalls: Math.max(1, calls.length),
    clipsGenerated,
    durationMs,
    promptTokens,
    thinkingTokens,
    outputTokens,
    totalTokens,
    avgTokensPerClip: Math.round(totalTokens / safeClipDivisor),
    avgDurationMsPerClip: Math.round(durationMs / safeClipDivisor),
    recordedAt: new Date().toISOString(),
  };
}

export interface GenerationStreamHooks {
  onClipDiscovered?: (count: number, latestTitle: string) => void;
  shouldAbort?: () => boolean;
}

/**
 * Incrementally extracts completed clip titles from the live JSON token stream so
 * the studio can show real-time naming progress as generation is happening.
 */
function createLiveClipProgressTracker(
  onClipDiscovered?: (count: number, latestTitle: string) => void
): ((accumulated: string) => void) | undefined {
  if (!onClipDiscovered) return undefined;
  let lastCount = 0;
  return (accumulated: string) => {
    const matches = accumulated.match(/"title"\s*:\s*"([^"\\]{3,120})"/g);
    if (!matches || matches.length <= lastCount) return;
    lastCount = matches.length;
    const latestMatch = matches[matches.length - 1].match(/"title"\s*:\s*"([^"\\]+)"/);
    const latestTitle = latestMatch?.[1]?.trim() || `Clip ${lastCount}`;
    onClipDiscovered(lastCount, latestTitle);
  };
}

interface GeneratedClipPayload {
  title: string;
  hook: string;
  summary: string;
  topics: string[];
  startSec: number;
  endSec: number;
  recommendedPlatform: SocialPlatform;
  engagementReason: string;
  transcript: TranscriptLine[];
  socialCopy: Array<{
    platform: SocialPlatform;
    caption: string;
    hashtags: string[];
  }>;
}

interface ProducerPlanResponse {
  projectTitle: string;
  estimatedDurationSec?: number;
  clips: GeneratedClipPayload[];
}

const CLIP_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: {
      type: Type.STRING,
      description: 'Content-driven clip title (4-9 words, compelling and specific).',
    },
    hook: {
      type: Type.STRING,
      description: 'Opening 1-sentence hook for the first 3 seconds of the clip.',
    },
    summary: {
      type: Type.STRING,
      description: 'Brief 1-2 sentence summary of the clip value for viewers.',
    },
    topics: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '2-3 concise topic keywords.',
    },
    startSec: {
      type: Type.NUMBER,
      description: 'Start timestamp in seconds from the beginning of the video.',
    },
    endSec: {
      type: Type.NUMBER,
      description: 'End timestamp in seconds. MUST satisfy endSec - startSec <= 300.',
    },
    recommendedPlatform: {
      type: Type.STRING,
      description: 'Best social network: youtube_shorts, tiktok, instagram_reels, linkedin, or x.',
    },
    engagementReason: {
      type: Type.STRING,
      description: 'Why a social content producer would publish this segment.',
    },
    transcript: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: { type: Type.NUMBER },
          endSec: { type: Type.NUMBER },
          text: { type: Type.STRING },
        },
        required: ['startSec', 'endSec', 'text'],
      },
    },
    socialCopy: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          platform: {
            type: Type.STRING,
            description: 'One of: youtube_shorts, tiktok, instagram_reels, linkedin, x.',
          },
          caption: {
            type: Type.STRING,
            description: 'Platform-ready post copy tailored to that network.',
          },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['platform', 'caption', 'hashtags'],
      },
    },
  },
  required: [
    'title',
    'hook',
    'summary',
    'topics',
    'startSec',
    'endSec',
    'recommendedPlatform',
    'engagementReason',
    'transcript',
    'socialCopy',
  ],
};

const CLIP_PLAN_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    projectTitle: {
      type: Type.STRING,
      description: 'Clean, concise editorial title for the source video.',
    },
    estimatedDurationSec: {
      type: Type.NUMBER,
      description: 'Total duration of the source video in seconds.',
    },
    clips: {
      type: Type.ARRAY,
      description: 'High-engagement video segments extracted from the source.',
      items: CLIP_ITEM_SCHEMA,
    },
  },
  required: ['projectTitle', 'clips'],
};

/**
 * Lean schema used when timed source captions/transcript are already available locally.
 * Omitting redundant per-clip transcript lines cuts output tokens by ~45-60% for much faster generation.
 */
const CLIP_ITEM_FAST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: CLIP_ITEM_SCHEMA.properties.title,
    hook: CLIP_ITEM_SCHEMA.properties.hook,
    summary: CLIP_ITEM_SCHEMA.properties.summary,
    topics: CLIP_ITEM_SCHEMA.properties.topics,
    startSec: CLIP_ITEM_SCHEMA.properties.startSec,
    endSec: CLIP_ITEM_SCHEMA.properties.endSec,
    recommendedPlatform: CLIP_ITEM_SCHEMA.properties.recommendedPlatform,
    engagementReason: CLIP_ITEM_SCHEMA.properties.engagementReason,
    socialCopy: CLIP_ITEM_SCHEMA.properties.socialCopy,
  },
  required: [
    'title',
    'hook',
    'summary',
    'topics',
    'startSec',
    'endSec',
    'recommendedPlatform',
    'engagementReason',
    'socialCopy',
  ],
};

const CLIP_PLAN_FAST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    projectTitle: CLIP_PLAN_SCHEMA.properties.projectTitle,
    estimatedDurationSec: CLIP_PLAN_SCHEMA.properties.estimatedDurationSec,
    clips: {
      type: Type.ARRAY,
      description: 'High-engagement video segments extracted from the source.',
      items: CLIP_ITEM_FAST_SCHEMA,
    },
  },
  required: ['projectTitle', 'clips'],
};

const SEGMENT_TRANSCRIPT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    transcript: {
      type: Type.ARRAY,
      description: 'Accurate timed transcript lines covering the exact requested time window.',
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: { type: Type.NUMBER },
          endSec: { type: Type.NUMBER },
          text: { type: Type.STRING },
        },
        required: ['startSec', 'endSec', 'text'],
      },
    },
  },
  required: ['transcript'],
};

const VALID_PLATFORMS: SocialPlatform[] = [
  'youtube_shorts',
  'tiktok',
  'instagram_reels',
  'linkedin',
  'x',
];

/**
 * Parses timestamped transcript text (e.g. "[01:25] Line text" or "1:02:15 - Line text") into structured lines.
 */
export function parseTranscriptLines(rawText?: string): TranscriptLine[] {
  if (!rawText || !rawText.trim()) return [];
  const rawLines = rawText.split(/\r?\n/);
  const parsed: Array<{ startSec: number; text: string }> = [];
  const stampRe = /^\s*\[?(\d{1,2}:)?(\d{1,2}):(\d{2})\]?\s*[-–:]?\s*(.+)$/;

  for (const line of rawLines) {
    const match = line.match(stampRe);
    if (match) {
      const hrs = match[1] ? Number(match[1].replace(':', '')) : 0;
      const mins = Number(match[2]);
      const secs = Number(match[3]);
      const text = match[4].trim();
      if (text) {
        parsed.push({ startSec: hrs * 3600 + mins * 60 + secs, text });
      }
    }
  }

  return parsed.map((item, idx) => {
    const nextStart = parsed[idx + 1]?.startSec;
    const endSec =
      typeof nextStart === 'number' && nextStart > item.startSec
        ? Math.min(nextStart, item.startSec + 18)
        : item.startSec + 6;
    return {
      startSec: item.startSec,
      endSec,
      text: item.text,
    };
  });
}

/**
 * Extracts and clamps transcript lines overlapping a given [startSec, endSec] range.
 */
export function sliceTranscriptWindow(
  lines: TranscriptLine[] | undefined,
  startSec: number,
  endSec: number
): TranscriptLine[] {
  if (!lines || lines.length === 0) return [];
  const overlapping = lines
    .filter((l) => l.endSec > startSec && l.startSec < endSec)
    .map((l) => ({
      startSec: Math.max(startSec, Math.round(l.startSec * 10) / 10),
      endSec: Math.min(endSec, Math.max(startSec + 1, Math.round(l.endSec * 10) / 10)),
      text: l.text.trim(),
    }))
    .filter((l) => l.text.length > 0);

  if (overlapping.length === 0) return [];

  // Merge tiny 2-second YouTube auto-caption fragments into readable ~8-12s blocks
  const merged: TranscriptLine[] = [];
  for (const line of overlapping) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      line.endSec - prev.startSec <= 12 &&
      prev.text.length + line.text.length <= 165
    ) {
      prev.endSec = line.endSec;
      prev.text = `${prev.text} ${line.text}`;
    } else {
      merged.push({ ...line });
    }
  }
  return merged;
}

function formatToneGuidance(preferences: ClipPreferences): string {
  const tones =
    Array.isArray(preferences.tones) && preferences.tones.length > 0
      ? preferences.tones
      : preferences.tone
        ? [preferences.tone]
        : [];
  if (tones.length === 0) {
    return `Editorial tone: Auto-adapt cleanly to the speaker's natural delivery and topic.`;
  }
  return tones.length === 1
    ? `Editorial tone (user-selected): ${tones[0]}. Reflect this voice clearly in titles, hooks, and social copy.`
    : `Editorial tones (user-selected blend): ${tones.join(' + ')}. Reflect this combined voice in clip titles, hooks, and social copy.`;
}

function buildProducerInstruction(
  preferences: ClipPreferences,
  knownDurationSec?: number,
  extraGuidance?: string,
  omitTranscriptInJson = false
): string {
  const hasExplicitMax = typeof preferences.maxClipDurationSec === 'number' && preferences.maxClipDurationSec >= 15;
  const maxAllowed = hasExplicitMax
    ? Math.min(MAX_CLIP_DURATION_SECONDS, Math.max(15, preferences.maxClipDurationSec!))
    : MAX_CLIP_DURATION_SECONDS;

  const durationRule = hasExplicitMax
    ? `HARD LIMIT (user-selected): Every clip duration (endSec - startSec) MUST be <= ${maxAllowed}s (and NEVER > 300s). Aim close to the user's preferred pacing. Minimum 10s.`
    : `HARD LIMIT: Every clip duration (endSec - startSec) MUST be <= 300s (5 minutes). Choose ideal natural length (typically 35s–95s) per moment. Minimum 10s.`;

  const countInstruction =
    preferences.clipCountMode === 'custom'
      ? `Generate exactly ${Math.min(12, Math.max(1, preferences.targetClipCount))} distinct clips.`
      : `Choose 3 to 5 high-impact clips capturing the strongest moments with zero filler.`;

  const durationBound = knownDurationSec
    ? `Total source duration: ${knownDurationSec}s. Keep all startSec/endSec within [0, ${knownDurationSec}].`
    : `Keep all startSec/endSec inside the source timeline.`;

  const framingInstruction = preferences.aspectRatio
    ? `Framing (user-selected): ${preferences.aspectRatio}.`
    : `Framing: Auto-select optimal framing (default 9:16 for vertical social, 16:9 for widescreen demos).`;

  const selectedPlatforms = preferences.targetPlatforms.filter((p) =>
    VALID_PLATFORMS.includes(p)
  );
  const platformsInstruction =
    selectedPlatforms.length > 0
      ? `Target networks (user-selected): ${selectedPlatforms.join(', ')}. Set recommendedPlatform strictly from this list and generate concise socialCopy ONLY for: ${selectedPlatforms.join(', ')}.`
      : `Target networks: Pick the single best recommendedPlatform per clip and output concise socialCopy ONLY for that recommendedPlatform (1 entry per clip to keep output fast).`;

  const trimmedScope = preferences.focusPrompt?.trim();
  const scopeDirective = trimmedScope
    ? `PRIMARY USER SCOPE (STRICT PRIORITY): "${trimmedScope}". Scope EVERY selected clip directly around what the user asked for—prioritize matching moments, speakers, themes, quotes, or timestamps, and reflect this angle in every clip title, hook, and caption.`
    : `Focus on standalone insights, hooks, demonstrations, and memorable quotes.`;

  return [
    `Role: Senior social content producer turning long video into sharp, high-retention clips.`,
    scopeDirective,
    durationRule,
    countInstruction,
    durationBound,
    `${formatToneGuidance(preferences)} ${framingInstruction}`,
    platformsInstruction,
    `Auto-name every clip specifically from its content (no "Clip 1" or "Part 2"). Start each clip cleanly on a complete thought and end on a clear payoff.`,
    omitTranscriptInJson
      ? `Keep JSON concise and fast; transcripts will be synced locally from exact timestamps.`
      : `Include 3-6 concise timed transcript lines inside [startSec, endSec] for each clip.`,
    extraGuidance || '',
  ]
    .filter(Boolean)
    .join('\n');
}

function normalizeClips(
  rawClips: GeneratedClipPayload[],
  projectId: string,
  preferences: ClipPreferences,
  sourceDurationSec: number,
  renderStatus: VideoClip['renderStatus'],
  startIndexOffset = 0,
  fullTranscript?: TranscriptLine[]
): VideoClip[] {
  const maxClipLen = Math.min(
    MAX_CLIP_DURATION_SECONDS,
    Math.max(
      MIN_CLIP_DURATION_SECONDS,
      preferences.maxClipDurationSec || MAX_CLIP_DURATION_SECONDS
    )
  );
  const resolvedAspectRatio = preferences.aspectRatio || '9:16';
  const preferredPlatforms = preferences.targetPlatforms.filter((p) =>
    VALID_PLATFORMS.includes(p)
  );
  const now = new Date().toISOString();

  return rawClips
    .slice(0, 12)
    .map((raw, idx) => {
      let start = Math.max(0, Math.round(Number(raw.startSec) || 0));
      let end = Math.round(Number(raw.endSec) || start + 45);

      if (sourceDurationSec > 0) {
        if (start >= sourceDurationSec) {
          start = Math.max(0, sourceDurationSec - Math.min(30, sourceDurationSec));
        }
        end = Math.min(sourceDurationSec, end);
      }

      if (end <= start) {
        end = Math.min(
          sourceDurationSec > 0 ? sourceDurationSec : start + 45,
          start + Math.min(45, maxClipLen)
        );
      }

      if (end - start > maxClipLen) {
        end = start + maxClipLen;
      }
      if (end - start > MAX_CLIP_DURATION_SECONDS) {
        end = start + MAX_CLIP_DURATION_SECONDS;
      }

      const durationSec = Math.max(1, end - start);

      const recommendedPlatform: SocialPlatform =
        preferredPlatforms.length > 0
          ? preferredPlatforms.includes(raw.recommendedPlatform)
            ? raw.recommendedPlatform
            : preferredPlatforms[0]
          : VALID_PLATFORMS.includes(raw.recommendedPlatform)
            ? raw.recommendedPlatform
            : 'youtube_shorts';

      const primaryFound =
        raw.socialCopy?.find((s) => s.platform === recommendedPlatform) ||
        raw.socialCopy?.[0];
      const fallbackCaption =
        primaryFound?.caption?.trim() ||
        `${raw.hook || raw.title}\n\n${raw.summary || ''}`.trim();
      const fallbackHashtags =
        primaryFound?.hashtags?.length
          ? primaryFound.hashtags
              .slice(0, 6)
              .map((h) => (h.startsWith('#') ? h : `#${h}`))
          : ['#video', '#highlights'];

      const socialMap = {} as Record<SocialPlatform, SocialCopy>;
      for (const platform of VALID_PLATFORMS) {
        const found = raw.socialCopy?.find((s) => s.platform === platform);
        socialMap[platform] = {
          platform,
          caption: found?.caption?.trim() || fallbackCaption,
          hashtags:
            found?.hashtags?.length
              ? found.hashtags.slice(0, 6).map((h) => (h.startsWith('#') ? h : `#${h}`))
              : fallbackHashtags,
        };
      }

      // Prefer exact sliced source transcript when available; otherwise use Gemini's timed lines
      const exactWindowLines = sliceTranscriptWindow(fullTranscript, start, end);
      const modelTranscript: TranscriptLine[] = (raw.transcript || [])
        .map((line) => ({
          startSec: Math.max(start, Math.min(end, Number(line.startSec) || start)),
          endSec: Math.max(start, Math.min(end, Number(line.endSec) || end)),
          text: String(line.text || '').trim(),
        }))
        .filter((l) => l.text.length > 0);

      return {
        id: uuidv4(),
        projectId,
        index: startIndexOffset + idx + 1,
        title: (raw.title || `Highlight Segment ${startIndexOffset + idx + 1}`).trim(),
        hook: (raw.hook || '').trim(),
        summary: (raw.summary || '').trim(),
        topics: (raw.topics || []).slice(0, 4).map((t) => t.trim()).filter(Boolean),
        startSec: start,
        endSec: end,
        durationSec,
        aspectRatio: resolvedAspectRatio,
        recommendedPlatform,
        engagementReason: (raw.engagementReason || 'Strong standalone narrative arc.').trim(),
        renderStatus,
        transcript: exactWindowLines.length > 0 ? exactWindowLines : modelTranscript,
        socialCopy: socialMap,
        createdAt: now,
        updatedAt: now,
      };
    });
}

/**
 * Swift local video analysis via Gemini Files API + streaming gemini-4-hydrogen at ThinkingLevel.LOW.
 */
export async function analyzeLocalVideoWithGemini(params: {
  projectId: string;
  filePath: string;
  mimeType: string;
  durationSec: number;
  originalTitle: string;
  preferences: ClipPreferences;
  streamHooks?: GenerationStreamHooks;
}): Promise<{ projectTitle: string; clips: VideoClip[]; generationStats: GenerationUsageStats }> {
  const ai = getGeminiClient();
  const usageCalls: GeminiCallUsage[] = [];

  const uploaded = await withGeminiRetry(async () => {
    return ai.files.upload({
      file: params.filePath,
      config: {
        mimeType: params.mimeType || 'video/mp4',
        displayName: params.originalTitle,
      },
    });
  });

  if (!uploaded.name || !uploaded.uri) {
    throw new Error('Failed to register video with Gemini File API.');
  }

  try {
    // Fast adaptive polling (450ms -> 800ms) with Stop check until ACTIVE
    let current = uploaded;
    for (let i = 0; i < 120; i++) {
      if (params.streamHooks?.shouldAbort?.()) {
        throw new Error('PIPELINE_ABORTED');
      }
      if (current.state === 'ACTIVE') break;
      if (current.state === 'FAILED') {
        throw new Error('Video processing failed inside Gemini File API.');
      }
      await new Promise((r) => setTimeout(r, i < 8 ? 450 : 800));
      current = await ai.files.get({ name: uploaded.name });
    }

    if (current.state !== 'ACTIVE') {
      throw new Error('Timed out waiting for uploaded video to become ready for analysis.');
    }

    const prompt = `${buildProducerInstruction(params.preferences, params.durationSec)}

Source video title: "${params.originalTitle}"
Inspect audio and visuals to pick precise timestamps and content-driven titles quickly.`;

    const parsed = await streamGenerateJson<ProducerPlanResponse>({
      contents: [
        {
          role: 'user',
          parts: [
            {
              fileData: {
                fileUri: current.uri!,
                mimeType: current.mimeType || params.mimeType || 'video/mp4',
              },
            },
            { text: prompt },
          ],
        },
      ],
      responseSchema: CLIP_PLAN_SCHEMA,
      model: params.preferences.geminiModel,
      thinkingLevel: params.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
      onChunkAccumulated: createLiveClipProgressTracker(params.streamHooks?.onClipDiscovered),
      onUsage: (u) => usageCalls.push(u),
      shouldAbort: params.streamHooks?.shouldAbort,
    });

    const clips = normalizeClips(
      parsed.clips || [],
      params.projectId,
      params.preferences,
      params.durationSec,
      'rendering'
    );

    return {
      projectTitle: parsed.projectTitle || params.originalTitle,
      clips,
      generationStats: summarizeGenerationUsage(usageCalls, clips.length, params.preferences),
    };
  } finally {
    try {
      await ai.files.delete({ name: uploaded.name });
    } catch {
      // Non-fatal cleanup
    }
  }
}

/**
 * Swift streaming URL analysis: uses extracted timed captions immediately via gemini-4-hydrogen
 * at ThinkingLevel.LOW, falling back to native YouTube fileData / urlContext only when needed.
 */
export async function analyzeUrlSourceWithGemini(params: {
  projectId: string;
  url: string;
  kind: 'youtube' | 'web_video';
  title: string;
  authorName?: string;
  durationSec?: number;
  extractedTranscript?: string;
  extractedTranscriptLines?: TranscriptLine[];
  preferences: ClipPreferences;
  streamHooks?: GenerationStreamHooks;
}): Promise<{
  projectTitle: string;
  durationSec: number;
  clips: VideoClip[];
  generationStats: GenerationUsageStats;
}> {
  const usageCalls: GeminiCallUsage[] = [];
  const hasStructuredCaptions = Boolean(
    params.extractedTranscriptLines && params.extractedTranscriptLines.length > 0
  );
  const contextLines = [
    buildProducerInstruction(
      params.preferences,
      params.durationSec,
      undefined,
      hasStructuredCaptions
    ),
    `Source URL: ${params.url}`,
    `Source Title: ${params.title}`,
    params.authorName ? `Creator / Channel: ${params.authorName}` : '',
    params.durationSec ? `Verified Duration: ${params.durationSec}s` : '',
    params.extractedTranscript
      ? `Timestamped Transcript:\n${params.extractedTranscript}`
      : `Inspect the URL content directly to determine key moments and timestamps.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  let parsed: ProducerPlanResponse | null = null;
  const trackProgress = createLiveClipProgressTracker(params.streamHooks?.onClipDiscovered);

  // Fast Path: When timed captions are already extracted, stream lean JSON without slow video ingestion
  if (params.extractedTranscript && params.extractedTranscript.length > 120) {
    parsed = await streamGenerateJson<ProducerPlanResponse>({
      contents: contextLines,
      responseSchema: hasStructuredCaptions ? CLIP_PLAN_FAST_SCHEMA : CLIP_PLAN_SCHEMA,
      model: params.preferences.geminiModel,
      thinkingLevel: params.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
      onChunkAccumulated: trackProgress,
      onUsage: (u) => usageCalls.push(u),
      shouldAbort: params.streamHooks?.shouldAbort,
    });
  }

  // Fallback Path 1 for YouTube without public captions: native YouTube fileData URI
  if ((!parsed || !parsed.clips?.length) && params.kind === 'youtube') {
    try {
      parsed = await streamGenerateJson<ProducerPlanResponse>({
        contents: [
          {
            role: 'user',
            parts: [
              { fileData: { fileUri: params.url } },
              { text: contextLines },
            ],
          },
        ],
        responseSchema: CLIP_PLAN_SCHEMA,
        model: params.preferences.geminiModel,
        thinkingLevel: params.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
        onChunkAccumulated: trackProgress,
        onUsage: (u) => usageCalls.push(u),
        shouldAbort: params.streamHooks?.shouldAbort,
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes('PIPELINE_ABORTED')) throw err;
      parsed = null;
    }
  }

  // Fallback Path 2: urlContext tool
  if (!parsed || !Array.isArray(parsed.clips) || parsed.clips.length === 0) {
    parsed = await streamGenerateJson<ProducerPlanResponse>({
      contents: contextLines,
      tools: [{ urlContext: {} }],
      responseSchema: CLIP_PLAN_SCHEMA,
      model: params.preferences.geminiModel,
      thinkingLevel: params.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
      onChunkAccumulated: trackProgress,
      onUsage: (u) => usageCalls.push(u),
      shouldAbort: params.streamHooks?.shouldAbort,
    });
  }

  const finalDuration =
    params.durationSec ||
    Math.max(
      60,
      Number(parsed.estimatedDurationSec || 0),
      ...(parsed.clips || []).map((c) => Number(c.endSec || 0))
    );

  const clips = normalizeClips(
    parsed.clips || [],
    params.projectId,
    params.preferences,
    finalDuration,
    'segment_only',
    0,
    params.extractedTranscriptLines
  );

  return {
    projectTitle: parsed.projectTitle || params.title,
    durationSec: finalDuration,
    clips,
    generationStats: summarizeGenerationUsage(usageCalls, clips.length, params.preferences),
  };
}

/**
 * Swift streaming transcript analysis via gemini-4-hydrogen at ThinkingLevel.MEDIUM.
 */
export async function analyzeTranscriptWithGemini(params: {
  projectId: string;
  title: string;
  transcriptText: string;
  fullTranscript?: TranscriptLine[];
  preferences: ClipPreferences;
  streamHooks?: GenerationStreamHooks;
}): Promise<{
  projectTitle: string;
  durationSec: number;
  clips: VideoClip[];
  generationStats: GenerationUsageStats;
}> {
  const usageCalls: GeminiCallUsage[] = [];
  const hasParsedLines = Boolean(params.fullTranscript && params.fullTranscript.length > 0);
  const prompt = `${buildProducerInstruction(params.preferences, undefined, undefined, hasParsedLines)}

Project Title: ${params.title || 'Untitled Video'}

Transcript / Source Notes:
${params.transcriptText.slice(0, 60000)}

Extract the strongest timestamped clips (<= 300s each). If timestamps are absent, estimate realistic sequential timestamps (~150 words/min).`;

  const parsed = await streamGenerateJson<ProducerPlanResponse>({
    contents: prompt,
    responseSchema: hasParsedLines ? CLIP_PLAN_FAST_SCHEMA : CLIP_PLAN_SCHEMA,
    model: params.preferences.geminiModel,
    thinkingLevel: params.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
    onChunkAccumulated: createLiveClipProgressTracker(params.streamHooks?.onClipDiscovered),
    onUsage: (u) => usageCalls.push(u),
    shouldAbort: params.streamHooks?.shouldAbort,
  });
  const inferredDuration = Math.max(
    60,
    Number(parsed.estimatedDurationSec || 0),
    ...(parsed.clips || []).map((c) => Number(c.endSec || 0))
  );

  const clips = normalizeClips(
    parsed.clips || [],
    params.projectId,
    params.preferences,
    inferredDuration,
    'segment_only',
    0,
    params.fullTranscript
  );

  return {
    projectTitle: parsed.projectTitle || params.title || 'Transcript Clips',
    durationSec: inferredDuration,
    clips,
    generationStats: summarizeGenerationUsage(usageCalls, clips.length, params.preferences),
  };
}

/**
 * Dynamically synchronizes a clip's segment transcript when the user adjusts start/end timestamps.
 * Uses local structured fullTranscript instantaneously when available; falls back to a fast Gemini extraction.
 */
export async function syncSegmentTranscript(params: {
  project: VideoProject;
  clip: VideoClip;
  startSec: number;
  endSec: number;
}): Promise<TranscriptLine[]> {
  const { project, clip, startSec, endSec } = params;

  // 1. Instant local slice from structured fullTranscript or parsed transcriptText
  const sourceLines =
    project.fullTranscript && project.fullTranscript.length > 0
      ? project.fullTranscript
      : parseTranscriptLines(project.transcriptText);

  if (sourceLines.length > 0) {
    const sliced = sliceTranscriptWindow(sourceLines, startSec, endSec);
    if (sliced.length > 0) {
      return sliced;
    }
  }

  // 2. If new bounds are strictly inside the existing clip's own transcript and lines exist inside it
  const narrowed = sliceTranscriptWindow(clip.transcript, startSec, endSec);
  if (
    startSec >= clip.startSec &&
    endSec <= clip.endSec &&
    narrowed.length > 0
  ) {
    return narrowed;
  }

  // 3. Swift streaming Gemini fallback for YouTube URLs / expanded segments without cached fullTranscript
  try {
    const prompt = [
      `Extract the exact spoken transcript lines for the segment from ${startSec}s to ${endSec}s (duration ${endSec - startSec}s).`,
      `Video Title: "${project.title}"`,
      `Clip Title: "${clip.title}"`,
      project.transcriptText
        ? `Available Source Transcript Context:\n${project.transcriptText.slice(0, 30000)}`
        : '',
      clip.transcript.length > 0
        ? `Previous Segment Transcript (${clip.startSec}s-${clip.endSec}s):\n${clip.transcript
            .map((l) => `[${l.startSec}s-${l.endSec}s] ${l.text}`)
            .join('\n')}`
        : '',
      `Return 2 to 10 concise sequential lines strictly bounded inside [${startSec}, ${endSec}].`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const contents =
      project.sourceType === 'youtube' && project.sourceUrl && !project.transcriptText
        ? [
            {
              role: 'user',
              parts: [
                { fileData: { fileUri: project.sourceUrl } },
                { text: prompt },
              ],
            },
          ]
        : prompt;

    const parsed = await streamGenerateJson<{ transcript?: TranscriptLine[] }>({
      contents,
      responseSchema: SEGMENT_TRANSCRIPT_SCHEMA,
      model: project.preferences.geminiModel,
      thinkingLevel: project.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
    });

    const lines = (parsed.transcript || [])
      .map((l) => ({
        startSec: Math.max(startSec, Math.min(endSec, Math.round(Number(l.startSec) || startSec))),
        endSec: Math.max(
          startSec + 1,
          Math.min(endSec, Math.round(Number(l.endSec) || endSec))
        ),
        text: String(l.text || '').trim(),
      }))
      .filter((l) => l.text.length > 0);

    if (lines.length > 0) return lines;
  } catch (err) {
    console.warn('[syncSegmentTranscript] Gemini fallback skipped:', err);
  }

  // Final safe fallback: clamp existing lines inside new bounds
  if (narrowed.length > 0) return narrowed;
  return [
    {
      startSec,
      endSec,
      text: clip.hook || clip.summary || clip.title,
    },
  ];
}

/**
 * Computes uncovered timeline intervals (>= 12s) not yet claimed by existing clips so
 * incremental clip discovery targets fresh, non-overlapping highlights.
 */
function computeUncoveredWindows(
  existingClips: VideoClip[],
  totalDurationSec: number
): Array<{ startSec: number; endSec: number }> {
  if (totalDurationSec <= 20) return [];
  const sorted = [...existingClips]
    .map((c) => ({ start: Math.max(0, c.startSec - 4), end: Math.min(totalDurationSec, c.endSec + 4) }))
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const seg of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && seg.start <= prev.end) {
      prev.end = Math.max(prev.end, seg.end);
    } else {
      merged.push({ ...seg });
    }
  }

  const gaps: Array<{ startSec: number; endSec: number }> = [];
  let cursor = 0;
  for (const seg of merged) {
    if (seg.start - cursor >= 12) {
      gaps.push({ startSec: Math.round(cursor), endSec: Math.round(seg.start) });
    }
    cursor = Math.max(cursor, seg.end);
  }
  if (totalDurationSec - cursor >= 12) {
    gaps.push({ startSec: Math.round(cursor), endSec: Math.round(totalDurationSec) });
  }
  return gaps;
}

function overlapRatio(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  const minLen = Math.max(1, Math.min(aEnd - aStart, bEnd - bStart));
  return overlap / minLen;
}

/**
 * Generates additional high-signal, non-overlapping clips on demand from an already-ingested project.
 * Uses uncovered gap mapping, streaming gemini-4-hydrogen at ThinkingLevel.LOW for swift turnaround,
 * and overlap deduplication.
 */
export async function generateAdditionalClipsWithGemini(params: {
  project: VideoProject;
  count: number;
  focusPrompt?: string;
  maxClipDurationSec?: number;
  tones?: ClipTone[];
  customStartSec?: number;
  customEndSec?: number;
}): Promise<{ clips: VideoClip[]; generationStats: GenerationUsageStats }> {
  const { project } = params;
  const usageCalls: GeminiCallUsage[] = [];
  const requestedCount = Math.min(6, Math.max(1, params.count || 2));
  const maxDur = Math.min(
    MAX_CLIP_DURATION_SECONDS,
    Math.max(15, params.maxClipDurationSec || project.preferences.maxClipDurationSec || 90)
  );
  const effectiveTones =
    params.tones && params.tones.length > 0
      ? params.tones
      : project.preferences.tones && project.preferences.tones.length > 0
      ? project.preferences.tones
      : [project.preferences.tone || 'punchy'];

  const effectivePrefs: ClipPreferences = {
    ...project.preferences,
    clipCountMode: 'custom',
    targetClipCount:
      typeof params.customStartSec === 'number' && typeof params.customEndSec === 'number'
        ? 1
        : requestedCount,
    maxClipDurationSec: maxDur,
    tone: effectiveTones[0],
    tones: effectiveTones,
    focusPrompt: params.focusPrompt?.trim() || project.preferences.focusPrompt,
  };

  const existingSummary = project.clips
    .map((c) => `- [${c.startSec}s–${c.endSec}s] "${c.title}" (Hook: ${c.hook || 'n/a'})`)
    .join('\n');

  const uncoveredGaps = computeUncoveredWindows(
    project.clips,
    project.metadata.durationSec || 0
  );
  const gapSummary =
    uncoveredGaps.length > 0
      ? `Uncovered open timeline windows (strongly prioritize selecting from these fresh ranges):\n${uncoveredGaps
          .map((g) => `- ${g.startSec}s to ${g.endSec}s (${g.endSec - g.startSec}s available)`)
          .join('\n')}`
      : '';

  const isCustomRange =
    typeof params.customStartSec === 'number' && typeof params.customEndSec === 'number';

  const customRangeGuidance = isCustomRange
    ? `IMPORTANT: Generate exactly 1 clip for the user's exact requested window: startSec=${params.customStartSec}, endSec=${params.customEndSec}. Name it accurately from what happens in that exact range, craft a compelling hook, and generate tailored social copy.`
    : [
        `IMPORTANT: Discover ${requestedCount} NEW high-retention clips that DO NOT overlap or duplicate angles from existing clips:`,
        existingSummary || '(none)',
        gapSummary,
        `Editorial quality bar: Each new clip must open on a clean spoken sentence/hook, cover a distinct insight or story beat not yet used, and close on a clear takeaway or punchline.`,
      ]
        .filter(Boolean)
        .join('\n\n');

  const fullTranscript =
    project.fullTranscript && project.fullTranscript.length > 0
      ? project.fullTranscript
      : parseTranscriptLines(project.transcriptText);
  const hasFullTranscript = fullTranscript.length > 0;

  const basePrompt = [
    buildProducerInstruction(
      effectivePrefs,
      project.metadata.durationSec || undefined,
      customRangeGuidance,
      hasFullTranscript
    ),
    `Source Title: "${project.title}"`,
    project.sourceUrl ? `Source URL: ${project.sourceUrl}` : '',
    project.transcriptText
      ? `Source Transcript:\n${project.transcriptText.slice(0, 58000)}`
      : `Existing clips context:\n${existingSummary}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const useYouTubeFileData =
    project.sourceType === 'youtube' &&
    Boolean(project.sourceUrl) &&
    (!project.transcriptText || project.transcriptText.length < 120);

  const contents = useYouTubeFileData
    ? [
        {
          role: 'user',
          parts: [
            { fileData: { fileUri: project.sourceUrl! } },
            { text: basePrompt },
          ],
        },
      ]
    : basePrompt;

  const parsed = await streamGenerateJson<ProducerPlanResponse>({
    contents,
    responseSchema: hasFullTranscript ? CLIP_PLAN_FAST_SCHEMA : CLIP_PLAN_SCHEMA,
    model: project.preferences.geminiModel,
    thinkingLevel: project.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
    onUsage: (u) => usageCalls.push(u),
  });
  let rawList = parsed.clips || [];

  // Enforce exact timestamps if user picked a custom range; otherwise filter heavy duplicates
  if (isCustomRange && rawList.length > 0) {
    rawList = [
      {
        ...rawList[0],
        startSec: params.customStartSec!,
        endSec: params.customEndSec!,
      },
    ];
  } else if (project.clips.length > 0 && rawList.length > 1) {
    const filtered = rawList.filter((cand) => {
      const cStart = Number(cand.startSec) || 0;
      const cEnd = Number(cand.endSec) || cStart + 30;
      return !project.clips.some(
        (existing) => overlapRatio(cStart, cEnd, existing.startSec, existing.endSec) > 0.55
      );
    });
    if (filtered.length > 0) {
      rawList = filtered;
    }
  }

  const clips = normalizeClips(
    rawList.slice(0, requestedCount),
    project.id,
    effectivePrefs,
    project.metadata.durationSec || 0,
    project.sourceFileName ? 'rendering' : 'segment_only',
    project.clips.length,
    fullTranscript
  );

  return {
    clips,
    generationStats: summarizeGenerationUsage(usageCalls, clips.length),
  };
}

const VALID_SENTIMENT_TONES: ClipSentimentTone[] = [
  'positive',
  'passionate',
  'urgent',
  'tense',
  'reflective',
];

const CLIP_SENTIMENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    overallTone: {
      type: Type.STRING,
      description: 'Concise 1-2 word overall emotional tone for the clip (e.g. "Inspiring", "Urgent", "Passionate", "Analytical").',
    },
    moments: {
      type: Type.ARRAY,
      description: '3 to 6 distinct key moments strictly inside the clip startSec..endSec window, ordered chronologically.',
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: {
            type: Type.NUMBER,
            description: 'Moment start timestamp in seconds within the clip bounds.',
          },
          endSec: {
            type: Type.NUMBER,
            description: 'Moment end timestamp in seconds within the clip bounds.',
          },
          label: {
            type: Type.STRING,
            description: 'Short 2-4 word moment label (e.g. "Opening Hook", "Core Revelation", "Emotional Peak").',
          },
          sentiment: {
            type: Type.STRING,
            description: 'One of: positive, passionate, urgent, tense, reflective.',
          },
          emotionalIntensity: {
            type: Type.NUMBER,
            description: 'Integer 0-100 representing emotional charge or vocal/textual intensity.',
          },
          engagementProbability: {
            type: Type.NUMBER,
            description: 'Integer 0-100 representing likelihood viewers stay, replay, or share this moment.',
          },
          rationale: {
            type: Type.STRING,
            description: 'Brief 1-sentence explanation (max 14 words) of why this moment stands out.',
          },
        },
        required: [
          'startSec',
          'endSec',
          'label',
          'sentiment',
          'emotionalIntensity',
          'engagementProbability',
          'rationale',
        ],
      },
    },
  },
  required: ['overallTone', 'moments'],
};

interface RawSentimentResponse {
  overallTone?: string;
  moments?: Array<{
    startSec?: number;
    endSec?: number;
    label?: string;
    sentiment?: string;
    emotionalIntensity?: number;
    engagementProbability?: number;
    rationale?: string;
  }>;
}

/**
 * Analyzes emotional intensity and engagement probability across a clip's timeline using Gemini.
 */
export async function analyzeClipSentimentWithGemini(params: {
  project: VideoProject;
  clip: VideoClip;
}): Promise<ClipSentimentAnalysis> {
  const { project, clip } = params;

  const clipStart = clip.startSec;
  const clipEnd = Math.max(clipStart + 5, clip.endSec);
  const clipDuration = clipEnd - clipStart;

  const transcriptContext =
    clip.transcript.length > 0
      ? clip.transcript
          .map((l) => `[${l.startSec}s-${l.endSec}s] ${l.text}`)
          .join('\n')
      : project.transcriptText
      ? project.transcriptText.slice(0, 12000)
      : '';

  const prompt = [
    `Analyze emotional intensity and viewer engagement probability inside this video clip.`,
    `Project Title: "${project.title}"`,
    `Clip Title: "${clip.title}"`,
    `Clip Bounds: ${clipStart}s to ${clipEnd}s (duration: ${clipDuration}s)`,
    clip.hook ? `Clip Hook: ${clip.hook}` : '',
    clip.summary ? `Clip Summary: ${clip.summary}` : '',
    clip.engagementReason ? `Editorial Angle: ${clip.engagementReason}` : '',
    transcriptContext ? `Timed Transcript:\n${transcriptContext}` : '',
    `Instructions:`,
    `- Return 3 to 6 chronological key moments strictly inside [${clipStart}, ${clipEnd}].`,
    `- Keep each moment window tight and meaningful (typically 3s to ${Math.min(25, Math.max(6, Math.round(clipDuration * 0.35)))}s).`,
    `- Score emotionalIntensity (0-100) and engagementProbability (0-100) with realistic contrast between peak moments and setup beats.`,
    `- Keep labels to 2-4 words and rationales under 14 words.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const parsed = await streamGenerateJson<RawSentimentResponse>({
    contents: prompt,
    responseSchema: CLIP_SENTIMENT_SCHEMA,
    model: project.preferences.geminiModel,
    thinkingLevel: project.preferences.thinkingLevel ?? DEFAULT_CLIP_THINKING_LEVEL,
  });
  const rawMoments = Array.isArray(parsed.moments) ? parsed.moments : [];

  const clampScore = (val: unknown, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, Math.round(n)));
  };

  const normalizedMoments: ClipSentimentMoment[] = rawMoments
    .slice(0, 8)
    .map((m, idx) => {
      const rawStart = Number(m.startSec);
      const rawEnd = Number(m.endSec);

      // Handle models occasionally returning relative 0..clipDuration offsets vs absolute clipStart..clipEnd
      const looksRelative =
        clipStart > 10 &&
        Number.isFinite(rawStart) &&
        rawStart >= 0 &&
        rawStart < clipStart &&
        rawStart <= clipDuration;

      let startSec = Number.isFinite(rawStart)
        ? looksRelative
          ? clipStart + rawStart
          : rawStart
        : clipStart + Math.round((clipDuration / Math.max(1, rawMoments.length)) * idx);

      let endSec = Number.isFinite(rawEnd)
        ? looksRelative
          ? clipStart + rawEnd
          : rawEnd
        : startSec + Math.max(3, Math.round(clipDuration * 0.18));

      startSec = Math.max(clipStart, Math.min(clipEnd - 1, Math.round(startSec * 10) / 10));
      endSec = Math.max(startSec + 1, Math.min(clipEnd, Math.round(endSec * 10) / 10));

      const rawTone = String(m.sentiment || '').toLowerCase() as ClipSentimentTone;
      const sentiment: ClipSentimentTone = VALID_SENTIMENT_TONES.includes(rawTone)
        ? rawTone
        : 'passionate';

      return {
        id: uuidv4(),
        startSec,
        endSec,
        label: String(m.label || `Key Moment ${idx + 1}`).trim().slice(0, 48),
        sentiment,
        emotionalIntensity: clampScore(m.emotionalIntensity, 70),
        engagementProbability: clampScore(m.engagementProbability, 75),
        rationale: String(m.rationale || 'High-impact beat in the clip.').trim().slice(0, 140),
      };
    })
    .sort((a, b) => a.startSec - b.startSec);

  if (normalizedMoments.length === 0) {
    throw new Error('No sentiment moments could be extracted for this clip.');
  }

  const peakIntensityScore = Math.max(...normalizedMoments.map((m) => m.emotionalIntensity));
  const peakEngagementScore = Math.max(...normalizedMoments.map((m) => m.engagementProbability));

  return {
    overallTone: String(parsed.overallTone || 'Engaging').trim().slice(0, 32),
    peakIntensityScore,
    peakEngagementScore,
    moments: normalizedMoments,
    analyzedAt: new Date().toISOString(),
  };
}
