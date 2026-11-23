import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { PipelineStage, VideoProject } from '../../shared/types.ts';

interface PipelineProgressProps {
  project: VideoProject;
  onPause: () => Promise<void>;
  onResume: () => Promise<void>;
  onStop: () => Promise<void>;
  onContinueFromHere: () => Promise<void>;
  onEditAndRetry: () => void;
}

const STAGES: Array<{ id: PipelineStage; label: string }> = [
  { id: 'ingesting', label: 'Ingest source' },
  { id: 'analyzing', label: 'Analyze and name clips' },
  { id: 'rendering', label: 'Slice segments' },
  { id: 'ready', label: 'Ready to share' },
];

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
        className="max-w-2xl mx-auto my-6 sm:my-12 bg-white border border-slate-200 rounded-xl p-5 sm:p-8"
      >
        <div className="flex items-start justify-between gap-4 mb-5">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-semibold text-slate-900 truncate">
              {project.title}
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              {isError ? project.errorMessage || 'Processing failed.' : project.stageMessage}
            </p>
          </div>
          <span
            className={`text-sm font-mono font-semibold tabular-nums shrink-0 ${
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
        </div>

        <div className="relative w-full h-2 bg-slate-100 rounded-full overflow-hidden mb-7">
          <motion.div
            initial={{ width: '4%' }}
            animate={{ width: `${Math.max(4, project.progressPercent)}%` }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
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

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {STAGES.map((step, idx) => {
            const stepNumber = idx + 1;
            const isComplete = rank > stepNumber;
            const isCurrent = rank === stepNumber;

            return (
              <div key={step.id} className="flex items-center gap-2.5 text-sm">
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                    isComplete
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : isCurrent && isError
                        ? 'border-red-600 text-red-600 bg-red-50'
                        : isCurrent && isPaused
                          ? 'border-amber-500 text-amber-600 bg-amber-50'
                          : isCurrent && isRunning
                            ? 'border-blue-600 text-blue-600 bg-blue-50'
                            : 'border-slate-200 text-slate-400 bg-white'
                  }`}
                >
                  {isComplete ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : isCurrent && isRunning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isCurrent && isPaused ? (
                    <Pause className="w-3 h-3" />
                  ) : (
                    <span className="text-xs font-mono tabular-nums">{stepNumber}</span>
                  )}
                </div>
                <span
                  className={
                    isComplete
                      ? 'text-emerald-800 font-medium'
                      : isCurrent
                        ? 'text-slate-950 font-semibold'
                        : 'text-slate-400'
                  }
                >
                  {step.label}
                </span>
              </div>
            );
          })}
        </div>

        {/* Live Generation Controls: Pause / Continue / Stop */}
        {(isRunning || isPaused) && (
          <div className="mt-6 pt-5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              {isPaused
                ? 'Paused safely. Your progress and preferences are held.'
                : 'You can pause, resume, or stop at any time.'}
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
          <div className="mt-6 pt-5 border-t border-slate-200 space-y-4">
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
