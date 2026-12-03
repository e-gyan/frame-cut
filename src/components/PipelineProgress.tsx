import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Film,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { PipelineStage, VideoProject } from '../../shared/types.ts';

interface PipelineProgressProps {
  project: VideoProject;
  onPause: () => Promise<void>;
  onResume: () => Promise<void>;
  onStop: () => Promise<void>;
  onContinueFromHere: () => Promise<void>;
  onEditAndRetry: () => void;
}

function stageRank(project: VideoProject): number {
  switch (project.stage) {
    case 'queued':
      return 0;
    case 'ingesting':
      return 1;
    case 'analyzing':
      return 2;
    case 'rendering':
      return 3;
    case 'ready':
      return 4;
    case 'paused':
    case 'stopped':
    case 'error':
      if (project.lastCompletedStage === 'rendering') return 4;
      if (project.lastCompletedStage === 'analyzing') return 3;
      if (project.lastCompletedStage === 'ingesting') return 2;
      return 1;
  }
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe <= 2) return 'Almost done';
  if (safe < 60) return `~${safe}s left`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem === 0 ? `~${mins}m left` : `~${mins}m ${rem}s left`;
}

function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

function fallbackEtaForStage(project: VideoProject): number {
  const isMediaRender = project.sourceType === 'upload' || Boolean(project.sourceFileName);
  switch (project.stage) {
    case 'queued':
      return isMediaRender ? 26 : 14;
    case 'ingesting':
      return isMediaRender ? 22 : 12;
    case 'analyzing':
      return isMediaRender ? 16 : 8;
    case 'rendering':
      return 8;
    default:
      return 0;
  }
}

export const PipelineProgress: React.FC<PipelineProgressProps> = ({
  project,
  onPause,
  onResume,
  onStop,
  onContinueFromHere,
  onEditAndRetry,
}) => {
  const [busyAction, setBusyAction] = useState<'pause' | 'resume' | 'stop' | 'retry' | null>(null);
  const rank = stageRank(project);
  const isError = project.stage === 'error';
  const isPaused = project.stage === 'paused';
  const isStopped = project.stage === 'stopped';
  const isRunning = !isError && !isPaused && !isStopped && project.stage !== 'ready';

  const hasLocalRender = project.sourceType === 'upload' || Boolean(project.sourceFileName);
  const stages: Array<{ id: PipelineStage; label: string; detail: string }> = [
    {
      id: 'ingesting',
      label: 'Read source',
      detail: project.sourceType === 'youtube' ? 'Metadata & captions' : 'Inspecting video',
    },
    {
      id: 'analyzing',
      label: 'Find & name clips',
      detail:
        project.pipelineMeta?.discoveredClipTitles?.length
          ? `${project.pipelineMeta.discoveredClipTitles.length} named`
          : 'Scanning moments',
    },
    {
      id: 'rendering',
      label: hasLocalRender ? 'Slice segments' : 'Package clips',
      detail:
        hasLocalRender && project.pipelineMeta?.totalClipsCount
          ? `${project.pipelineMeta.renderedClipsCount || 0} of ${project.pipelineMeta.totalClipsCount} ready`
          : 'Syncing links & copy',
    },
    {
      id: 'ready',
      label: 'Ready',
      detail: 'Open in studio',
    },
  ];

  const serverEta = project.pipelineMeta?.estimatedRemainingSec;
  const [displayRemainingSec, setDisplayRemainingSec] = useState<number>(() =>
    typeof serverEta === 'number' ? serverEta : fallbackEtaForStage(project)
  );
  const [elapsedSec, setElapsedSec] = useState<number>(0);

  // Sync smooth countdown whenever server emits a new ETA or progress update
  useEffect(() => {
    if (typeof serverEta === 'number') {
      setDisplayRemainingSec(serverEta);
    } else if (isRunning) {
      setDisplayRemainingSec(fallbackEtaForStage(project));
    }
  }, [serverEta, project.stage, project.progressPercent, isRunning]);

  // Tick elapsed time and countdown smoothly every second while running
  useEffect(() => {
    if (!isRunning) return;
    const startMs = project.pipelineMeta?.startedAt
      ? Date.parse(project.pipelineMeta.startedAt)
      : Date.parse(project.createdAt);
    const validStart = Number.isFinite(startMs) ? startMs : Date.now();

    const updateClock = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - validStart) / 1000)));
      setDisplayRemainingSec((prev) => (prev > 2 ? prev - 1 : prev));
    };

    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning, project.pipelineMeta?.startedAt, project.createdAt]);

  const discoveredTitles = project.pipelineMeta?.discoveredClipTitles || [];
  const renderedCount = project.pipelineMeta?.renderedClipsCount || 0;
  const userScope = project.preferences?.focusPrompt?.trim();

  const runControl = async (
    action: 'pause' | 'resume' | 'stop' | 'retry',
    fn: () => Promise<void>
  ) => {
    try {
      setBusyAction(action);
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="px-3 sm:px-6">
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="max-w-2xl mx-auto my-6 sm:my-12 bg-white border border-slate-200 rounded-xl p-5 sm:p-8 space-y-6"
      >
        {/* Header with live ETA and percentage */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg sm:text-xl font-semibold text-slate-950 leading-snug line-clamp-2">
              {project.title}
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              {isError ? project.errorMessage || 'Processing failed.' : project.stageMessage}
            </p>
            {userScope && (
              <p className="text-xs text-blue-700 mt-1.5 line-clamp-1">
                Scoped to: <span className="font-medium">{userScope}</span>
              </p>
            )}
          </div>

          <div className="flex sm:flex-col items-center sm:items-end justify-between gap-1.5 shrink-0">
            <span
              className={`text-lg font-mono font-semibold tabular-nums leading-none ${
                isError
                  ? 'text-red-600'
                  : isPaused
                    ? 'text-amber-600'
                    : isStopped
                      ? 'text-slate-600'
                      : 'text-blue-700'
              }`}
            >
              {project.progressPercent}%
            </span>

            {isRunning && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md tabular-nums">
                <Clock className="w-3.5 h-3.5 text-blue-600" />
                {formatCountdown(displayRemainingSec)}
              </span>
            )}
            {isPaused && (
              <span className="text-xs font-medium text-amber-700 bg-amber-50 px-2.5 py-1 rounded-md">
                Paused
              </span>
            )}
          </div>
        </div>

        {/* Progressive Bar + Elapsed / Remaining Telemetry */}
        <div className="space-y-2">
          <div className="relative w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
            <motion.div
              initial={{ width: '4%' }}
              animate={{ width: `${Math.max(4, project.progressPercent)}%` }}
              transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
              className={`relative h-full rounded-full overflow-hidden ${
                isError
                  ? 'bg-red-600'
                  : isPaused
                    ? 'bg-amber-500'
                    : isStopped
                      ? 'bg-slate-400'
                      : 'bg-gradient-to-r from-blue-600 via-indigo-600 to-teal-500'
              }`}
            >
              {isRunning && project.progressPercent < 100 && (
                <span className="absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-progress-sheen" />
              )}
            </motion.div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500 tabular-nums">
            <span>{elapsedSec > 0 ? `Elapsed ${formatElapsed(elapsedSec)}` : 'Starting up'}</span>
            <span>
              {isRunning
                ? formatCountdown(displayRemainingSec)
                : isPaused
                  ? 'Timer paused'
                  : isStopped
                    ? 'Stopped'
                    : isError
                      ? 'Interrupted'
                      : 'Complete'}
            </span>
          </div>
        </div>

        {/* Progressive Stepper */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {stages.map((step, idx) => {
            const stepNumber = idx + 1;
            const isComplete = rank > stepNumber;
            const isCurrent = rank === stepNumber;

            return (
              <div
                key={step.id}
                className={`p-3 rounded-lg border transition-colors ${
                  isComplete
                    ? 'bg-emerald-50/40 border-emerald-200/80'
                    : isCurrent && isError
                      ? 'bg-red-50/50 border-red-200'
                      : isCurrent && isPaused
                        ? 'bg-amber-50/50 border-amber-200'
                        : isCurrent && isRunning
                          ? 'bg-blue-50/50 border-blue-200'
                          : 'bg-slate-50/40 border-slate-200/70'
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                      isComplete
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : isCurrent && isError
                          ? 'border-red-600 text-red-600 bg-white'
                          : isCurrent && isPaused
                            ? 'border-amber-500 text-amber-600 bg-white'
                            : isCurrent && isRunning
                              ? 'border-blue-600 text-blue-600 bg-white'
                              : 'border-slate-300 text-slate-400 bg-white'
                    }`}
                  >
                    {isComplete ? (
                      <Check className="w-3 h-3" />
                    ) : isCurrent && isRunning ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : isCurrent && isPaused ? (
                      <Pause className="w-2.5 h-2.5" />
                    ) : (
                      <span className="text-[11px] font-mono tabular-nums">{stepNumber}</span>
                    )}
                  </div>
                  <span
                    className={`text-xs font-semibold truncate ${
                      isComplete
                        ? 'text-emerald-900'
                        : isCurrent
                          ? 'text-slate-950'
                          : 'text-slate-400'
                    }`}
                  >
                    {step.label}
                  </span>
                </div>
                <p
                  className={`text-[11px] truncate pl-7 ${
                    isComplete
                      ? 'text-emerald-700'
                      : isCurrent
                        ? 'text-slate-600'
                        : 'text-slate-400'
                  }`}
                >
                  {isComplete ? 'Done' : step.detail}
                </p>
              </div>
            );
          })}
        </div>

        {/* Live Progressive Discovered Clips Feed */}
        <AnimatePresence>
          {discoveredTitles.length > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="border border-slate-200/80 bg-slate-50/50 rounded-lg p-3.5 space-y-2 overflow-hidden"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                  <Film className="w-3.5 h-3.5 text-blue-600" />
                  Clips discovered
                </span>
                <span className="text-slate-500 tabular-nums">
                  {hasLocalRender && project.stage === 'rendering'
                    ? `${renderedCount}/${discoveredTitles.length} rendered`
                    : `${discoveredTitles.length} named`}
                </span>
              </div>

              <ul className="space-y-1.5">
                {discoveredTitles.map((title, idx) => {
                  const isClipDone = hasLocalRender
                    ? idx < renderedCount
                    : rank >= 3 || idx < discoveredTitles.length - 1;
                  return (
                    <motion.li
                      key={`${idx}-${title}`}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.16 }}
                      className="flex items-center justify-between gap-2 text-xs text-slate-800"
                    >
                      <span className="truncate">
                        <span className="font-mono text-slate-400 mr-1.5">{idx + 1}.</span>
                        {title}
                      </span>
                      {isClipDone ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Loader2 className="w-3 h-3 text-blue-600 animate-spin shrink-0" />
                      )}
                    </motion.li>
                  );
                })}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Live Generation Controls: Pause / Continue / Stop */}
        {(isRunning || isPaused) && (
          <div className="pt-5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              {isPaused
                ? 'Paused safely. Your progress and preferences are held.'
                : 'Pause, resume, or stop at any time.'}
            </span>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              {isRunning ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runControl('pause', onPause)}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.97] disabled:opacity-50 rounded-lg transition-all cursor-pointer"
                >
                  {busyAction === 'pause' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Pause className="w-3.5 h-3.5" />
                  )}
                  Pause
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runControl('resume', onResume)}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50 rounded-lg transition-all cursor-pointer"
                >
                  {busyAction === 'resume' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  Continue
                </button>
              )}

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runControl('stop', onStop)}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 active:scale-[0.97] disabled:opacity-50 rounded-lg transition-all cursor-pointer"
              >
                {busyAction === 'stop' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Square className="w-3.5 h-3.5" />
                )}
                Stop
              </button>
            </div>
          </div>
        )}

        {/* Checkpoint Recovery for Rate Limits, Errors, or User Stop */}
        {(isError || isStopped) && (
          <div className="pt-5 border-t border-slate-200 space-y-4">
            <div
              className={`p-3.5 rounded-lg border flex items-start gap-2.5 text-xs sm:text-sm ${
                project.isRateLimited
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : isError
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-medium">
                  {project.isRateLimited
                    ? 'API rate limit reached — checkpoint saved'
                    : isError
                      ? 'Generation interrupted — checkpoint saved'
                      : 'Generation stopped'}
                </p>
                <p className="text-xs opacity-90">
                  Your source video/URL, transcript, and all chosen options are intact. Continue right from this step or adjust options before retrying.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={onEditAndRetry}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.97] rounded-lg transition-all whitespace-nowrap cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Edit Options & Start Over
              </button>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runControl('retry', onContinueFromHere)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50 rounded-lg transition-all whitespace-nowrap cursor-pointer"
              >
                {busyAction === 'retry' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                Continue from Here
              </button>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  );
};
