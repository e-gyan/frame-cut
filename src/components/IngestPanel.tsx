import React, { useEffect, useRef, useState } from 'react';
import { FileText, Link2, RotateCcw, Upload } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  ClipAspectRatio,
  ClipPreferences,
  ClipTone,
  IngestDraft,
  SocialPlatform,
  VideoProject,
} from '../../shared/types.ts';
import { MAX_CLIP_DURATION_SECONDS } from '../../shared/types.ts';
import {
  createTranscriptProject,
  createUrlProject,
  uploadVideoFile,
} from '../services/api.ts';
import { formatFileSize } from '../utils/time.ts';

type InputMode = 'upload' | 'url' | 'transcript';

interface IngestPanelProps {
  onProjectStarted: (project: VideoProject, draft: IngestDraft, file: File | null) => void;
  initialUrlPrefill?: { url: string; title: string } | null;
  onPrefillConsumed?: () => void;
  initialDraft?: IngestDraft | null;
  initialFile?: File | null;
  onClearDraft?: () => void;
}

const DURATION_PRESETS = [
  { label: '30s', sec: 30 },
  { label: '60s', sec: 60 },
  { label: '90s', sec: 90 },
  { label: '3:00', sec: 180 },
  { label: '5:00 max', sec: MAX_CLIP_DURATION_SECONDS },
];

const ASPECT_OPTIONS: Array<{ id: ClipAspectRatio; label: string }> = [
  { id: '9:16', label: '9:16 Vertical' },
  { id: '1:1', label: '1:1 Square' },
  { id: '16:9', label: '16:9 Landscape' },
];

const PLATFORM_OPTIONS: Array<{ id: SocialPlatform; label: string; activeClass: string }> = [
  { id: 'youtube_shorts', label: 'YouTube Shorts', activeClass: 'bg-red-600 text-white border-red-600' },
  { id: 'tiktok', label: 'TikTok', activeClass: 'bg-slate-950 text-white border-slate-950' },
  { id: 'instagram_reels', label: 'Reels', activeClass: 'bg-rose-600 text-white border-rose-600' },
  { id: 'linkedin', label: 'LinkedIn', activeClass: 'bg-sky-700 text-white border-sky-700' },
  { id: 'x', label: 'X', activeClass: 'bg-slate-800 text-white border-slate-800' },
];

const TONE_OPTIONS: Array<{ id: ClipTone; label: string }> = [
  { id: 'punchy', label: 'Punchy' },
  { id: 'educational', label: 'Educational' },
  { id: 'executive', label: 'Executive' },
  { id: 'storytelling', label: 'Storytelling' },
  { id: 'conversational', label: 'Conversational' },
  { id: 'investigative', label: 'Investigative' },
  { id: 'inspirational', label: 'Inspirational' },
  { id: 'contrarian', label: 'Contrarian' },
];

function createCleanPreferences(): ClipPreferences {
  return {
    clipCountMode: 'auto',
    targetClipCount: 4,
    maxClipDurationSec: undefined,
    aspectRatio: undefined,
    targetPlatforms: [],
    tone: undefined,
    tones: [],
    focusPrompt: '',
  };
}

export const IngestPanel: React.FC<IngestPanelProps> = ({
  onProjectStarted,
  initialUrlPrefill,
  onPrefillConsumed,
  initialDraft,
  initialFile,
  onClearDraft,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<InputMode>(
    initialUrlPrefill ? 'url' : initialDraft?.mode || 'upload'
  );
  const [selectedFile, setSelectedFile] = useState<File | null>(initialFile || null);
  const [videoUrl, setVideoUrl] = useState(
    initialUrlPrefill?.url || initialDraft?.videoUrl || ''
  );
  const [titleOverride, setTitleOverride] = useState(
    initialUrlPrefill?.title || initialDraft?.titleOverride || ''
  );
  const [transcriptText, setTranscriptText] = useState(initialDraft?.transcriptText || '');
  const [dragActive, setDragActive] = useState(false);

  const [preferences, setPreferences] = useState<ClipPreferences>(() =>
    initialDraft?.preferences
      ? {
          ...createCleanPreferences(),
          ...initialDraft.preferences,
          tones: Array.isArray(initialDraft.preferences.tones)
            ? [...initialDraft.preferences.tones]
            : [],
          targetPlatforms: Array.isArray(initialDraft.preferences.targetPlatforms)
            ? [...initialDraft.preferences.targetPlatforms]
            : [],
        }
      : createCleanPreferences()
  );

  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialUrlPrefill) {
      setMode('url');
      setVideoUrl(initialUrlPrefill.url);
      setTitleOverride(initialUrlPrefill.title);
      setError(null);
      onPrefillConsumed?.();
    }
  }, [initialUrlPrefill, onPrefillConsumed]);

  useEffect(() => {
    if (!initialDraft) return;
    setMode(initialDraft.mode);
    setVideoUrl(initialDraft.videoUrl);
    setTitleOverride(initialDraft.titleOverride);
    setTranscriptText(initialDraft.transcriptText);
    setPreferences({
      ...createCleanPreferences(),
      ...initialDraft.preferences,
      tones: Array.isArray(initialDraft.preferences.tones)
        ? [...initialDraft.preferences.tones]
        : [],
      targetPlatforms: Array.isArray(initialDraft.preferences.targetPlatforms)
        ? [...initialDraft.preferences.targetPlatforms]
        : [],
    });
    if (initialFile) {
      setSelectedFile(initialFile);
    }
  }, [initialDraft, initialFile]);

  const toggleDuration = (sec: number) => {
    setPreferences((prev) => ({
      ...prev,
      maxClipDurationSec: prev.maxClipDurationSec === sec ? undefined : sec,
    }));
  };

  const toggleAspect = (ratio: ClipAspectRatio) => {
    setPreferences((prev) => ({
      ...prev,
      aspectRatio: prev.aspectRatio === ratio ? undefined : ratio,
    }));
  };

  const togglePlatform = (platform: SocialPlatform) => {
    setPreferences((prev) => {
      const exists = prev.targetPlatforms.includes(platform);
      return {
        ...prev,
        targetPlatforms: exists
          ? prev.targetPlatforms.filter((p) => p !== platform)
          : [...prev.targetPlatforms, platform],
      };
    });
  };

  const toggleTone = (tone: ClipTone) => {
    setPreferences((prev) => {
      const current = prev.tones || [];
      const exists = current.includes(tone);
      const nextTones = exists
        ? current.filter((t) => t !== tone)
        : [...current, tone];
      return {
        ...prev,
        tone: nextTones[0],
        tones: nextTones,
      };
    });
  };

  const handleResetChoices = () => {
    setPreferences(createCleanPreferences());
    onClearDraft?.();
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setSelectedFile(file);
      setError(null);
    }
  };

  const buildCurrentDraft = (): IngestDraft => ({
    mode,
    videoUrl: videoUrl.trim(),
    titleOverride: titleOverride.trim(),
    transcriptText: transcriptText.trim(),
    preferences: {
      ...preferences,
      tones: [...(preferences.tones || [])],
      targetPlatforms: [...preferences.targetPlatforms],
    },
    fileName: selectedFile?.name,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const draft = buildCurrentDraft();

    try {
      setSubmitting(true);
      if (mode === 'upload') {
        if (!selectedFile) {
          throw new Error('Select a video or audio file first.');
        }
        setUploadProgress(0);
        const project = await uploadVideoFile(
          selectedFile,
          titleOverride,
          preferences,
          (pct) => setUploadProgress(pct)
        );
        onProjectStarted(project, draft, selectedFile);
        return;
      }

      if (mode === 'url') {
        if (!videoUrl.trim()) {
          throw new Error('Enter a YouTube, Vimeo, or direct video URL.');
        }
        const project = await createUrlProject({
          url: videoUrl.trim(),
          title: titleOverride.trim() || undefined,
          preferences,
        });
        onProjectStarted(project, draft, null);
        return;
      }

      if (!transcriptText.trim() || transcriptText.trim().length < 40) {
        throw new Error('Paste at least 40 characters of transcript or notes.');
      }
      const project = await createTranscriptProject({
        title: titleOverride.trim() || undefined,
        transcriptText: transcriptText.trim(),
        sourceUrl: videoUrl.trim() || undefined,
        preferences,
      });
      onProjectStarted(project, draft, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start processing.');
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  };

  const activeTones = preferences.tones || [];
  const hasAnyPreferenceChoice = Boolean(
    preferences.maxClipDurationSec ||
      preferences.aspectRatio ||
      activeTones.length > 0 ||
      preferences.targetPlatforms.length > 0 ||
      preferences.focusPrompt.trim() ||
      preferences.clipCountMode === 'custom'
  );

  return (
    <div className="max-w-4xl mx-auto py-5 sm:py-11 px-3 sm:px-6">
      <div className="mb-6 sm:mb-8 space-y-2">
        <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-950 text-balance">
          Turn long video into focused clips
        </h1>
        <p className="text-sm sm:text-base text-slate-600 max-w-2xl leading-relaxed">
          Upload a video, paste a URL, or drop a transcript. Choose your own options below, or leave any blank to auto-adapt.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-8 space-y-6 sm:space-y-7"
      >
        {/* Source Type Switcher */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3 sm:gap-4 border-b border-slate-200 pb-4 sm:pb-5">
          <div className="grid grid-cols-3 w-full sm:w-auto sm:inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/70">
            {(
              [
                { id: 'upload', label: 'Upload Video', mobileLabel: 'Upload', icon: Upload },
                { id: 'url', label: 'Video URL', mobileLabel: 'Video URL', icon: Link2 },
                { id: 'transcript', label: 'Transcript', mobileLabel: 'Transcript', icon: FileText },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id);
                    setError(null);
                  }}
                  className={`relative flex items-center justify-center gap-1.5 sm:gap-2 px-2 sm:px-3.5 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer active:scale-[0.98] ${
                    isActive ? 'text-slate-950' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="ingest-mode-indicator"
                      transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                      className="absolute inset-0 bg-white rounded-md shadow-xs"
                    />
                  )}
                  <span className="relative z-10 inline-flex items-center gap-1.5 sm:gap-2">
                    <Icon className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${isActive ? 'text-blue-600' : ''}`} />
                    <span className="sm:hidden">{tab.mobileLabel}</span>
                    <span className="hidden sm:inline">{tab.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <span className="text-xs text-slate-500 tabular-nums">
            Fast-track analysis · Max 5:00 per clip
          </span>
        </div>

        {/* Source Input Area */}
        <AnimatePresence mode="wait" initial={false}>
          {mode === 'upload' && (
            <motion.div
              key="mode-upload"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="video/*,audio/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setSelectedFile(file);
                    setError(null);
                  }
                }}
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleFileDrop}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
                }}
                className={`border-2 border-dashed rounded-xl p-6 sm:p-8 text-center transition-colors cursor-pointer ${
                  dragActive
                    ? 'border-blue-600 bg-blue-50/70'
                    : selectedFile
                      ? 'border-emerald-300 bg-emerald-50/35 hover:border-emerald-400'
                      : 'border-slate-300 hover:border-blue-400 bg-slate-50/60 hover:bg-blue-50/25'
                }`}
              >
                <div
                  className={`w-11 h-11 rounded-xl mx-auto mb-3 flex items-center justify-center transition-colors ${
                    dragActive
                      ? 'bg-blue-600 text-white'
                      : selectedFile
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white border border-slate-200 text-blue-600'
                  }`}
                >
                  <Upload className="w-5 h-5" />
                </div>
                {selectedFile ? (
                  <div>
                    <p className="text-sm font-semibold text-slate-950">{selectedFile.name}</p>
                    <p className="text-xs text-emerald-700 mt-1 tabular-nums">
                      {formatFileSize(selectedFile.size)} · Ready to analyze · Click to replace
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm font-medium text-slate-950">
                      Drop your video here, or browse
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      MP4, MOV, WebM, MKV, MP3, or WAV up to 500 MB
                    </p>
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {mode === 'url' && (
            <motion.div
              key="mode-url"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
            >
              <label
                htmlFor="video-url-input"
                className="block text-sm font-medium text-slate-800 mb-1.5"
              >
                Video URL
              </label>
              <input
                id="video-url-input"
                type="url"
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=... or direct .mp4 link"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
              <p className="text-xs text-slate-500 mt-1.5">
                Supports YouTube links, direct MP4/WebM URLs, and public video pages.
              </p>
            </motion.div>
          )}

          {mode === 'transcript' && (
            <motion.div
              key="mode-transcript"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
            >
              <label
                htmlFor="transcript-input"
                className="block text-sm font-medium text-slate-800 mb-1.5"
              >
                Timestamped transcript or session notes
              </label>
              <textarea
                id="transcript-input"
                rows={6}
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                placeholder="[00:15] Welcome everyone... Paste a podcast, webinar, or meeting transcript to extract clip timestamps and social copy."
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Preferences Section — Zero forced pre-selections */}
        <div className="pt-6 border-t border-slate-200 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-950">Clip preferences</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Pick any combination you prefer. Unselected options adapt automatically.
              </p>
            </div>
            {hasAnyPreferenceChoice && (
              <button
                type="button"
                onClick={handleResetChoices}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 active:scale-[0.97] transition-all cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Clear selections
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <span className="block text-sm font-medium text-slate-800 mb-2">
                Number of clips
              </span>
              <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                <div className="inline-flex p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() =>
                      setPreferences((p) => ({ ...p, clipCountMode: 'auto' }))
                    }
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      preferences.clipCountMode === 'auto'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Auto
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPreferences((p) => ({ ...p, clipCountMode: 'custom' }))
                    }
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      preferences.clipCountMode === 'custom'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Custom
                  </button>
                </div>

                {preferences.clipCountMode === 'custom' && (
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={preferences.targetClipCount}
                    onChange={(e) =>
                      setPreferences((p) => ({
                        ...p,
                        targetClipCount: Math.min(12, Math.max(1, Number(e.target.value) || 1)),
                      }))
                    }
                    aria-label="Target clip count"
                    className="w-20 px-3 py-1.5 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                )}
                <span className="text-xs text-slate-500">
                  {preferences.clipCountMode === 'auto'
                    ? 'You can add more anytime'
                    : 'Up to 12 clips'}
                </span>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-sm font-medium text-slate-800">
                  Max clip length
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {preferences.maxClipDurationSec
                    ? `Up to ${preferences.maxClipDurationSec}s`
                    : 'Choose length (or auto)'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DURATION_PRESETS.map((preset) => {
                  const active = preferences.maxClipDurationSec === preset.sec;
                  return (
                    <button
                      key={preset.sec}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleDuration(preset.sec)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-all active:scale-[0.96] whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                        active
                          ? 'bg-slate-950 text-white border-slate-950'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-sm font-medium text-slate-800">Framing</span>
                <span className="text-xs text-slate-500">
                  {preferences.aspectRatio || 'Choose framing (or auto)'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ASPECT_OPTIONS.map((opt) => {
                  const active = preferences.aspectRatio === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleAspect(opt.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-all active:scale-[0.96] whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-slate-950 text-white border-slate-950'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="md:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-sm font-medium text-slate-800">
                  Editorial tone
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {activeTones.length > 0
                    ? `${activeTones.length} selected`
                    : 'Choose tone(s) (or auto)'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TONE_OPTIONS.map((opt) => {
                  const active = activeTones.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleTone(opt.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-all active:scale-[0.96] whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300 hover:text-indigo-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-sm font-medium text-slate-800">
                Target networks
              </span>
              <span className="text-xs text-slate-500 tabular-nums">
                {preferences.targetPlatforms.length > 0
                  ? `${preferences.targetPlatforms.length} selected · faster tailored copy`
                  : 'Choose network(s) (or auto)'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PLATFORM_OPTIONS.map((platform) => {
                const active = preferences.targetPlatforms.includes(platform.id);
                return (
                  <button
                    key={platform.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePlatform(platform.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-all active:scale-[0.96] whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? platform.activeClass
                        : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                    }`}
                  >
                    {platform.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="focus-prompt"
                className="block text-sm font-medium text-slate-800 mb-1.5"
              >
                Focus direction (optional)
              </label>
              <input
                id="focus-prompt"
                type="text"
                value={preferences.focusPrompt}
                onChange={(e) =>
                  setPreferences((p) => ({ ...p, focusPrompt: e.target.value }))
                }
                placeholder="e.g. Product demos, pricing insights, founder stories"
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="project-title"
                className="block text-sm font-medium text-slate-800 mb-1.5"
              >
                Project name (optional)
              </label>
              <input
                id="project-title"
                type="text"
                value={titleOverride}
                onChange={(e) => setTitleOverride(e.target.value)}
                placeholder="Auto-detected from content"
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>
        </div>

        {uploadProgress !== null && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-slate-600 tabular-nums">
              <span>Uploading video</span>
              <span>{uploadProgress}%</span>
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-150"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-4 pt-2">
          <button
            type="submit"
            disabled={submitting}
            className="w-full sm:w-auto px-6 py-2.5 text-sm font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 active:scale-[0.98] disabled:opacity-50 rounded-lg shadow-xs transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            {submitting ? 'Starting pipeline...' : 'Generate Clips'}
          </button>
        </div>
      </form>
    </div>
  );
};
