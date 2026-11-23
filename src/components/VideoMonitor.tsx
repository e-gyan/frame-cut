import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ExternalLink,
  Loader2,
  RefreshCw,
  Scissors,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  ClipAspectRatio,
  ClipSentimentAnalysis,
  ClipSentimentMetric,
  ClipSentimentMoment,
  ClipSentimentTone,
  VideoClip,
  VideoProject,
} from '../../shared/types.ts';
import { MIN_CLIP_DURATION_SECONDS } from '../../shared/types.ts';
import {
  analyzeClipSentiment,
  getClipStreamUrl,
  updateClip,
} from '../services/api.ts';
import {
  formatDurationLabel,
  formatTimecode,
  parseTimecode,
  validateClipBounds,
} from '../utils/time.ts';

interface VideoMonitorProps {
  project: VideoProject;
  activeClip: VideoClip;
  onSelectClip: (clipId: string) => void;
  onProjectUpdated: (project: VideoProject) => void;
}

const TONE_STYLES: Record<
  ClipSentimentTone,
  { bar: string; activeRing: string; text: string; dot: string; border: string; label: string }
> = {
  passionate: {
    bar: 'bg-rose-500/80 hover:bg-rose-500',
    activeRing: 'bg-rose-600 ring-2 ring-rose-300',
    text: 'text-rose-700',
    dot: 'bg-rose-500',
    border: 'border-l-rose-500',
    label: 'Passionate',
  },
  urgent: {
    bar: 'bg-amber-500/80 hover:bg-amber-500',
    activeRing: 'bg-amber-600 ring-2 ring-amber-300',
    text: 'text-amber-700',
    dot: 'bg-amber-500',
    border: 'border-l-amber-500',
    label: 'Urgent',
  },
  positive: {
    bar: 'bg-emerald-500/80 hover:bg-emerald-500',
    activeRing: 'bg-emerald-600 ring-2 ring-emerald-300',
    text: 'text-emerald-700',
    dot: 'bg-emerald-500',
    border: 'border-l-emerald-500',
    label: 'Positive',
  },
  tense: {
    bar: 'bg-violet-500/80 hover:bg-violet-500',
    activeRing: 'bg-violet-600 ring-2 ring-violet-300',
    text: 'text-violet-700',
    dot: 'bg-violet-500',
    border: 'border-l-violet-500',
    label: 'Tense',
  },
  reflective: {
    bar: 'bg-sky-500/80 hover:bg-sky-500',
    activeRing: 'bg-sky-600 ring-2 ring-sky-300',
    text: 'text-sky-700',
    dot: 'bg-sky-500',
    border: 'border-l-sky-500',
    label: 'Reflective',
  },
};

function getMomentScore(moment: ClipSentimentMoment, metric: ClipSentimentMetric): number {
  return metric === 'emotionalIntensity'
    ? moment.emotionalIntensity
    : moment.engagementProbability;
}

export const VideoMonitor: React.FC<VideoMonitorProps> = ({
  project,
  activeClip,
  onSelectClip,
  onProjectUpdated,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sentimentReqRef = useRef(0);

  const [startInput, setStartInput] = useState(formatTimecode(activeClip.startSec));
  const [endInput, setEndInput] = useState(formatTimecode(activeClip.endSec));
  const [aspectRatio, setAspectRatio] = useState<ClipAspectRatio>(activeClip.aspectRatio);
  const [saving, setSaving] = useState(false);
  const [trimError, setTrimError] = useState<string | null>(null);
  const [trimSavedNotice, setTrimSavedNotice] = useState<string | null>(null);

  // Sentiment analysis overlay state
  const [sentimentEnabled, setSentimentEnabled] = useState(false);
  const [sentimentMetric, setSentimentMetric] = useState<ClipSentimentMetric>('emotionalIntensity');
  const [sentimentData, setSentimentData] = useState<ClipSentimentAnalysis | null>(
    activeClip.sentimentAnalysis || null
  );
  const [analyzingSentiment, setAnalyzingSentiment] = useState(false);
  const [sentimentError, setSentimentError] = useState<string | null>(null);
  const [selectedMomentId, setSelectedMomentId] = useState<string | null>(null);
  const [youtubeSeekStartSec, setYoutubeSeekStartSec] = useState<number | null>(null);

  useEffect(() => {
    sentimentReqRef.current += 1;
    setAnalyzingSentiment(false);
    setStartInput(formatTimecode(activeClip.startSec));
    setEndInput(formatTimecode(activeClip.endSec));
    setAspectRatio(activeClip.aspectRatio);
    setTrimError(null);
    setYoutubeSeekStartSec(null);
    setSentimentError(null);
    setSentimentData(activeClip.sentimentAnalysis || null);
    setSelectedMomentId(null);
  }, [
    activeClip.id,
    activeClip.startSec,
    activeClip.endSec,
    activeClip.aspectRatio,
    activeClip.sentimentAnalysis,
  ]);

  const runSentimentAnalysis = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++sentimentReqRef.current;
      try {
        setAnalyzingSentiment(true);
        setSentimentError(null);
        const result = await analyzeClipSentiment(project.id, activeClip.id, forceRefresh);
        if (sentimentReqRef.current !== reqId) return;
        setSentimentData(result.sentimentAnalysis);
        onProjectUpdated(result.project);
      } catch (err) {
        if (sentimentReqRef.current !== reqId) return;
        setSentimentError(
          err instanceof Error ? err.message : 'Unable to analyze clip sentiment.'
        );
      } finally {
        if (sentimentReqRef.current === reqId) {
          setAnalyzingSentiment(false);
        }
      }
    },
    [project.id, activeClip.id, onProjectUpdated]
  );

  // Auto-load sentiment when toggle is ON and current clip has no cached analysis
  useEffect(() => {
    if (!sentimentEnabled) return;
    if (sentimentData) return;
    if (analyzingSentiment || sentimentError) return;
    void runSentimentAnalysis(false);
  }, [
    sentimentEnabled,
    sentimentData,
    analyzingSentiment,
    sentimentError,
    runSentimentAnalysis,
  ]);

  // Auto-select peak moment for the active metric when data arrives
  useEffect(() => {
    if (!sentimentEnabled || !sentimentData || sentimentData.moments.length === 0) return;
    setSelectedMomentId((prev) => {
      if (prev && sentimentData.moments.some((m) => m.id === prev)) return prev;
      const peak = [...sentimentData.moments].sort(
        (a, b) => getMomentScore(b, sentimentMetric) - getMomentScore(a, sentimentMetric)
      )[0];
      return peak?.id || null;
    });
  }, [sentimentEnabled, sentimentData, sentimentMetric]);

  const totalDuration = Math.max(1, project.metadata.durationSec || activeClip.endSec);
  const clipDuration = Math.max(1, activeClip.endSec - activeClip.startSec);

  const selectedMoment = useMemo(
    () => sentimentData?.moments.find((m) => m.id === selectedMomentId) || null,
    [sentimentData, selectedMomentId]
  );

  // Build smooth polyline points for the clip sentiment curve SVG (viewBox 100 x 36)
  const curveSvg = useMemo(() => {
    if (!sentimentData || sentimentData.moments.length === 0) return null;
    const pts: Array<{ x: number; y: number }> = [{ x: 0, y: 31 }];
    for (const m of sentimentData.moments) {
      const mid = (m.startSec + m.endSec) / 2;
      const x = Math.max(2, Math.min(98, ((mid - activeClip.startSec) / clipDuration) * 100));
      const score = getMomentScore(m, sentimentMetric);
      const y = Math.max(4, Math.min(32, 34 - (score / 100) * 28));
      pts.push({ x, y });
    }
    pts.push({ x: 100, y: 31 });

    const linePath = pts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L 100 36 L 0 36 Z`;
    return { linePath, areaPath };
  }, [sentimentData, activeClip.startSec, clipDuration, sentimentMetric]);

  const handleToggleSentiment = () => {
    setSentimentError(null);
    setSentimentEnabled((prev) => !prev);
  };

  const handleSelectMoment = (moment: ClipSentimentMoment) => {
    setSelectedMomentId(moment.id);

    // Seek local HTML5 video player or YouTube embed directly to the highlighted moment
    if (videoRef.current) {
      const relativeSec = Math.max(0, moment.startSec - activeClip.startSec);
      videoRef.current.currentTime = relativeSec;
      void videoRef.current.play().catch(() => undefined);
    } else if (project.metadata.youtubeVideoId) {
      setYoutubeSeekStartSec(Math.floor(moment.startSec));
    }
  };

  const handleTrimToMoment = (moment: ClipSentimentMoment) => {
    let start = Math.floor(moment.startSec);
    let end = Math.ceil(moment.endSec);
    if (end - start < MIN_CLIP_DURATION_SECONDS) {
      const pad = Math.ceil((MIN_CLIP_DURATION_SECONDS - (end - start)) / 2);
      start = Math.max(0, start - pad);
      end = Math.min(totalDuration, start + MIN_CLIP_DURATION_SECONDS);
    }
    setStartInput(formatTimecode(start));
    setEndInput(formatTimecode(end));
    setTrimError(null);
  };

  const nudgeTime = (field: 'start' | 'end', deltaSec: number) => {
    const currentVal = parseTimecode(field === 'start' ? startInput : endInput);
    const base = currentVal ?? (field === 'start' ? activeClip.startSec : activeClip.endSec);
    const next = Math.max(0, Math.min(totalDuration, base + deltaSec));
    if (field === 'start') {
      setStartInput(formatTimecode(next));
    } else {
      setEndInput(formatTimecode(next));
    }
    setTrimError(null);
  };

  const handleApplyTrim = async (e: React.FormEvent) => {
    e.preventDefault();
    setTrimError(null);
    setTrimSavedNotice(null);

    const parsedStart = parseTimecode(startInput);
    const parsedEnd = parseTimecode(endInput);
    if (parsedStart === null || parsedEnd === null) {
      setTrimError('Use MM:SS or seconds (e.g. 01:25).');
      return;
    }

    const validationError = validateClipBounds(parsedStart, parsedEnd);
    if (validationError) {
      setTrimError(validationError);
      return;
    }

    try {
      setSaving(true);
      const result = await updateClip(project.id, activeClip.id, {
        startSec: parsedStart,
        endSec: parsedEnd,
        aspectRatio,
        reRender: Boolean(project.sourceFileName),
      });
      onProjectUpdated(result.project);
      setTrimSavedNotice('Trim and transcript updated');
      setTimeout(() => setTrimSavedNotice(null), 2600);
    } catch (err) {
      setTrimError(err instanceof Error ? err.message : 'Failed to update trim.');
    } finally {
      setSaving(false);
    }
  };

  const isRenderedVideo = activeClip.renderStatus === 'rendered' && Boolean(activeClip.fileName);
  const youtubeId = project.metadata.youtubeVideoId;
  const effectiveYoutubeStart =
    youtubeSeekStartSec !== null ? youtubeSeekStartSec : Math.floor(activeClip.startSec);
  const youtubeEmbedSrc = youtubeId
    ? `https://www.youtube.com/embed/${youtubeId}?start=${effectiveYoutubeStart}&end=${Math.floor(
        activeClip.endSec
      )}&rel=0${youtubeSeekStartSec !== null ? '&autoplay=1' : ''}`
    : null;

  const findOverlappingMoment = (lineStart: number, lineEnd: number): ClipSentimentMoment | null => {
    if (!sentimentEnabled || !sentimentData) return null;
    let best: ClipSentimentMoment | null = null;
    for (const m of sentimentData.moments) {
      if (m.endSec > lineStart && m.startSec < lineEnd) {
        if (!best || getMomentScore(m, sentimentMetric) > getMomentScore(best, sentimentMetric)) {
          best = m;
        }
      }
    }
    return best;
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Cinema-grade dark viewport */}
      <div className="bg-slate-950 flex items-center justify-center min-h-[210px] sm:min-h-[340px] max-h-[500px] relative">
        {isRenderedVideo ? (
          <video
            ref={videoRef}
            key={`${activeClip.id}-${activeClip.updatedAt}`}
            controls
            playsInline
            preload="metadata"
            src={getClipStreamUrl(activeClip.id, activeClip.updatedAt)}
            className="max-h-[480px] w-auto max-w-full"
          />
        ) : youtubeEmbedSrc ? (
          <iframe
            key={`${activeClip.id}-${effectiveYoutubeStart}-${activeClip.endSec}`}
            src={youtubeEmbedSrc}
            title={activeClip.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="w-full aspect-video max-h-[480px]"
          />
        ) : (
          <div className="p-8 text-center max-w-lg">
            <p className="text-xs font-mono tracking-wide text-slate-400 mb-2 tabular-nums">
              {formatTimecode(activeClip.startSec)} – {formatTimecode(activeClip.endSec)}
            </p>
            <h3 className="text-lg font-semibold text-white mb-3">{activeClip.title}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{activeClip.hook}</p>
            {project.sourceUrl && (
              <a
                href={project.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 mt-4 text-xs font-medium text-blue-400 hover:text-blue-300"
              >
                Open source video
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}
      </div>

      {/* Full Source Timeline Map + Sentiment Highlights + Precision Trim */}
      <div className="p-4 sm:p-5 border-t border-slate-200 space-y-4 sm:space-y-5">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
            <div className="flex items-center gap-2.5">
              <span className="font-medium text-slate-700">Source timeline</span>
              <span className="text-slate-400">
                {formatTimecode(activeClip.startSec)}–{formatTimecode(activeClip.endSec)} ·{' '}
                {formatDurationLabel(activeClip.durationSec)} / {formatDurationLabel(totalDuration)}
              </span>
            </div>

            {/* Sentiment Analysis Toggle */}
            <button
              type="button"
              role="switch"
              aria-checked={sentimentEnabled}
              onClick={handleToggleSentiment}
              className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                sentimentEnabled
                  ? 'bg-rose-50 border-rose-200 text-rose-700'
                  : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <Activity
                className={`w-3.5 h-3.5 ${sentimentEnabled ? 'text-rose-600' : 'text-slate-400'}`}
              />
              <span>Sentiment</span>
              <span
                className={`w-7 h-4 rounded-full p-0.5 transition-colors flex items-center ${
                  sentimentEnabled ? 'bg-rose-600 justify-end' : 'bg-slate-200 justify-start'
                }`}
              >
                <span className="w-3 h-3 rounded-full bg-white shadow-2xs" />
              </span>
            </button>
          </div>

          {/* Full Source Timeline Bar */}
          <div className="relative h-8 bg-slate-100 rounded-lg overflow-hidden border border-slate-200">
            {project.clips.map((clip, idx) => {
              const leftPct = Math.min(98, (clip.startSec / totalDuration) * 100);
              const widthPct = Math.max(2, ((clip.endSec - clip.startSec) / totalDuration) * 100);
              const isSelected = clip.id === activeClip.id;
              const palette = [
                'bg-teal-500/75 hover:bg-teal-600',
                'bg-indigo-400/75 hover:bg-indigo-500',
                'bg-amber-500/75 hover:bg-amber-600',
                'bg-rose-400/75 hover:bg-rose-500',
              ];
              return (
                <motion.button
                  key={clip.id}
                  type="button"
                  whileHover={{ scaleY: 1.12 }}
                  whileTap={{ scaleY: 0.96 }}
                  transition={{ duration: 0.14 }}
                  title={`${clip.title} (${formatTimecode(clip.startSec)}–${formatTimecode(clip.endSec)})`}
                  onClick={() => onSelectClip(clip.id)}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute top-1.5 bottom-1.5 rounded-sm transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-blue-600 z-10 ring-2 ring-blue-300/70'
                      : palette[idx % palette.length]
                  }`}
                />
              );
            })}

            {/* Subtle peak ticks on the source timeline when sentiment is enabled */}
            {sentimentEnabled &&
              sentimentData?.moments.map((moment) => {
                const score = getMomentScore(moment, sentimentMetric);
                if (score < 70) return null;
                const mid = (moment.startSec + moment.endSec) / 2;
                const tickLeft = Math.max(0.5, Math.min(99.5, (mid / totalDuration) * 100));
                return (
                  <span
                    key={`src-tick-${moment.id}`}
                    style={{ left: `${tickLeft}%` }}
                    className="pointer-events-none absolute top-0.5 bottom-0.5 w-0.5 bg-amber-300 z-20"
                  />
                );
              })}
          </div>

          {/* Interactive Clip Sentiment Timeline Overlay */}
          <AnimatePresence initial={false}>
            {sentimentEnabled && (
              <motion.div
                key="sentiment-overlay"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="overflow-hidden"
              >
                <div className="rounded-lg border border-slate-200 bg-slate-50/75 p-3 sm:p-3.5 space-y-3">
                  {/* Metric Switcher & Summary */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex p-0.5 bg-slate-200/75 rounded-md">
                      {(
                        [
                          { id: 'emotionalIntensity', label: 'Emotional Intensity' },
                          { id: 'engagementProbability', label: 'Engagement' },
                        ] as const
                      ).map((opt) => {
                        const active = sentimentMetric === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSentimentMetric(opt.id)}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                              active
                                ? 'bg-white text-slate-950 shadow-2xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-slate-500 tabular-nums">
                      {sentimentData && !analyzingSentiment && (
                        <span>
                          Tone: <strong className="font-medium text-slate-800">{sentimentData.overallTone}</strong> · Peak{' '}
                          <strong className="font-medium text-slate-900">
                            {sentimentMetric === 'emotionalIntensity'
                              ? sentimentData.peakIntensityScore
                              : sentimentData.peakEngagementScore}
                            %
                          </strong>
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={analyzingSentiment}
                        onClick={() => void runSentimentAnalysis(true)}
                        title="Re-analyze clip sentiment"
                        aria-label="Re-analyze clip sentiment"
                        className="p-1 text-slate-400 hover:text-slate-800 disabled:opacity-40 transition-colors cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${analyzingSentiment ? 'animate-spin' : ''}`}
                        />
                      </button>
                    </div>
                  </div>

                  {/* Loading State */}
                  {analyzingSentiment && (
                    <div className="space-y-2 py-2">
                      <div className="flex items-center gap-2 text-xs text-slate-600">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
                        <span>Mapping emotional peaks &amp; engagement across clip timeline...</span>
                      </div>
                      <div className="h-10 rounded-md bg-slate-200/80 animate-pulse" />
                    </div>
                  )}

                  {/* Error State */}
                  {!analyzingSentiment && sentimentError && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                      <span>{sentimentError}</span>
                      <button
                        type="button"
                        onClick={() => void runSentimentAnalysis(true)}
                        className="font-medium text-red-800 underline underline-offset-2 cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}

                  {/* Clip-Scoped Highlight Track */}
                  {!analyzingSentiment && sentimentData && (
                    <>
                      <div className="space-y-1">
                        <div className="relative h-12 rounded-md bg-white border border-slate-200 overflow-hidden">
                          {/* Smooth SVG curve */}
                          {curveSvg && (
                            <svg
                              viewBox="0 0 100 36"
                              preserveAspectRatio="none"
                              aria-hidden="true"
                              className="absolute inset-0 w-full h-full pointer-events-none"
                            >
                              <path
                                d={curveSvg.areaPath}
                                fill={
                                  sentimentMetric === 'emotionalIntensity'
                                    ? 'rgba(225, 29, 72, 0.08)'
                                    : 'rgba(37, 99, 235, 0.08)'
                                }
                              />
                              <path
                                d={curveSvg.linePath}
                                fill="none"
                                stroke={
                                  sentimentMetric === 'emotionalIntensity'
                                    ? 'rgba(225, 29, 72, 0.4)'
                                    : 'rgba(37, 99, 235, 0.4)'
                                }
                                strokeWidth="1.2"
                                vectorEffect="non-scaling-stroke"
                              />
                            </svg>
                          )}

                          {/* Interactive moment highlight segments */}
                          {sentimentData.moments.map((moment) => {
                            const leftPct = Math.max(
                              0,
                              Math.min(96, ((moment.startSec - activeClip.startSec) / clipDuration) * 100)
                            );
                            const widthPct = Math.max(
                              4,
                              Math.min(
                                100 - leftPct,
                                ((moment.endSec - moment.startSec) / clipDuration) * 100
                              )
                            );
                            const score = getMomentScore(moment, sentimentMetric);
                            const heightPct = Math.max(24, Math.min(86, score * 0.85));
                            const toneStyle = TONE_STYLES[moment.sentiment] || TONE_STYLES.passionate;
                            const isSelected = moment.id === selectedMomentId;

                            return (
                              <motion.button
                                key={moment.id}
                                type="button"
                                whileHover={{ opacity: 1 }}
                                whileTap={{ scaleY: 0.96 }}
                                onClick={() => handleSelectMoment(moment)}
                                title={`${moment.label} · ${score}% (${formatTimecode(moment.startSec)}–${formatTimecode(moment.endSec)})`}
                                style={{
                                  left: `${leftPct}%`,
                                  width: `${widthPct}%`,
                                  height: `${heightPct}%`,
                                }}
                                className={`absolute bottom-0 rounded-t-sm transition-all cursor-pointer ${
                                  isSelected ? `${toneStyle.activeRing} z-10` : toneStyle.bar
                                }`}
                              />
                            );
                          })}
                        </div>

                        <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 tabular-nums">
                          <span>{formatTimecode(activeClip.startSec)}</span>
                          <span>Click a peak to jump player</span>
                          <span>{formatTimecode(activeClip.endSec)}</span>
                        </div>
                      </div>

                      {/* Focused Moment Detail Strip */}
                      {selectedMoment && (
                        <div className="flex flex-wrap items-start justify-between gap-2.5 pt-2 border-t border-slate-200/80 text-xs">
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  (TONE_STYLES[selectedMoment.sentiment] || TONE_STYLES.passionate).dot
                                }`}
                              />
                              <span className="font-semibold text-slate-900">
                                {selectedMoment.label}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                {formatTimecode(selectedMoment.startSec)}–{formatTimecode(selectedMoment.endSec)}
                              </span>
                              <span
                                className={`text-[11px] font-medium tabular-nums ${
                                  (TONE_STYLES[selectedMoment.sentiment] || TONE_STYLES.passionate).text
                                }`}
                              >
                                {(TONE_STYLES[selectedMoment.sentiment] || TONE_STYLES.passionate).label} ·{' '}
                                {selectedMoment.emotionalIntensity}% intensity ·{' '}
                                {selectedMoment.engagementProbability}% engagement
                              </span>
                            </div>
                            <p className="text-slate-600 leading-relaxed">
                              {selectedMoment.rationale}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleTrimToMoment(selectedMoment)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Scissors className="w-3 h-3" />
                            Set Trim
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Precision Trim Bar with Nudge Controls */}
        <form
          onSubmit={handleApplyTrim}
          className="flex flex-wrap items-end justify-between gap-4 pt-4 border-t border-slate-100"
        >
          <div className="flex flex-wrap items-end gap-3.5">
            <div>
              <label
                htmlFor="trim-start"
                className="block text-xs font-medium text-slate-600 mb-1"
              >
                Start
              </label>
              <div className="inline-flex items-center border border-slate-300 rounded-lg overflow-hidden bg-white focus-within:ring-2 focus-within:ring-blue-600">
                <button
                  type="button"
                  onClick={() => nudgeTime('start', -5)}
                  aria-label="Move start 5 seconds earlier"
                  className="px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  -5s
                </button>
                <input
                  id="trim-start"
                  type="text"
                  value={startInput}
                  onChange={(e) => setStartInput(e.target.value)}
                  className="w-16 px-1.5 py-1.5 text-xs text-center font-mono tabular-nums focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => nudgeTime('start', 5)}
                  aria-label="Move start 5 seconds later"
                  className="px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  +5s
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="trim-end"
                className="block text-xs font-medium text-slate-600 mb-1"
              >
                End
              </label>
              <div className="inline-flex items-center border border-slate-300 rounded-lg overflow-hidden bg-white focus-within:ring-2 focus-within:ring-blue-600">
                <button
                  type="button"
                  onClick={() => nudgeTime('end', -5)}
                  aria-label="Move end 5 seconds earlier"
                  className="px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  -5s
                </button>
                <input
                  id="trim-end"
                  type="text"
                  value={endInput}
                  onChange={(e) => setEndInput(e.target.value)}
                  className="w-16 px-1.5 py-1.5 text-xs text-center font-mono tabular-nums focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => nudgeTime('end', 5)}
                  aria-label="Move end 5 seconds later"
                  className="px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  +5s
                </button>
              </div>
            </div>

            {project.sourceFileName && (
              <div>
                <span className="block text-xs font-medium text-slate-600 mb-1">
                  Framing
                </span>
                <div className="inline-flex p-0.5 bg-slate-100 rounded-lg">
                  {(['9:16', '1:1', '16:9'] as ClipAspectRatio[]).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                        aspectRatio === ratio
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <motion.button
            type="submit"
            disabled={saving}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            transition={{ duration: 0.14 }}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-950 hover:bg-blue-600 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Scissors className="w-3.5 h-3.5" />
            )}
            {saving ? 'Syncing...' : 'Save Trim & Sync'}
          </motion.button>
        </form>

        {trimError && <p className="text-xs text-red-600">{trimError}</p>}
        <AnimatePresence>
          {trimSavedNotice && (
            <motion.p
              key="trim-saved"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700"
            >
              <Check className="w-3.5 h-3.5" />
              {trimSavedNotice}
            </motion.p>
          )}
        </AnimatePresence>

        {/* Synced Segment Transcript */}
        <div className="pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between mb-2">
            <h4 className="text-xs font-medium text-slate-600">
              Segment transcript
            </h4>
            <span className="text-xs text-slate-400 tabular-nums">
              {activeClip.transcript.length}{' '}
              {activeClip.transcript.length === 1 ? 'line' : 'lines'} · synced to trim
            </span>
          </div>

          {activeClip.transcript.length > 0 ? (
            <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
              {activeClip.transcript.map((line, idx) => {
                const matchMoment = findOverlappingMoment(line.startSec, line.endSec);
                const matchScore = matchMoment ? getMomentScore(matchMoment, sentimentMetric) : 0;
                const toneStyle = matchMoment
                  ? TONE_STYLES[matchMoment.sentiment] || TONE_STYLES.passionate
                  : null;
                const isHighlight = Boolean(matchMoment && matchScore >= 65);

                return (
                  <div
                    key={`${line.startSec}-${idx}`}
                    onClick={matchMoment ? () => handleSelectMoment(matchMoment) : undefined}
                    className={`flex items-baseline gap-3 text-xs rounded-r transition-colors ${
                      isHighlight && toneStyle
                        ? `border-l-2 ${toneStyle.border} pl-2.5 py-1 bg-slate-50/90 hover:bg-slate-100/80 cursor-pointer`
                        : ''
                    }`}
                  >
                    <span className="font-mono tabular-nums text-slate-400 shrink-0">
                      {formatTimecode(line.startSec)}
                    </span>
                    <span className="text-slate-700 leading-relaxed flex-1">{line.text}</span>
                    {isHighlight && toneStyle && (
                      <span
                        className={`font-mono text-[11px] font-medium tabular-nums shrink-0 ${toneStyle.text}`}
                      >
                        {matchScore}%
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              Adjust start or end time and click Save Trim &amp; Sync to refresh segment captions.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
