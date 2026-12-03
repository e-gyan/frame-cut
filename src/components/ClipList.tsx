import React, { useState } from 'react';
import { Check, Link2, Loader2, Plus, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  AddMoreClipsRequest,
  SocialPlatform,
  VideoClip,
} from '../../shared/types.ts';
import { getClipThumbnailUrl } from '../services/api.ts';
import {
  formatDurationLabel,
  formatTimecode,
  parseTimecode,
  validateClipBounds,
} from '../utils/time.ts';
import { buildYouTubeExactCutUrl } from '../utils/youtube.ts';

interface ClipListProps {
  clips: VideoClip[];
  activeClipId: string;
  fallbackThumbnailUrl?: string;
  youtubeVideoId?: string | null;
  onSelectClip: (clipId: string) => void;
  onRequestMoreClips: (payload: AddMoreClipsRequest) => Promise<void>;
}

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  youtube_shorts: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram_reels: 'Instagram Reels',
  linkedin: 'LinkedIn',
  x: 'X',
};

export const ClipList: React.FC<ClipListProps> = ({
  clips,
  activeClipId,
  fallbackThumbnailUrl,
  youtubeVideoId,
  onSelectClip,
  onRequestMoreClips,
}) => {
  const [composerOpen, setComposerOpen] = useState(false);
  const [addMode, setAddMode] = useState<'auto' | 'range'>('auto');
  const [count, setCount] = useState(2);
  const [maxDurationSec, setMaxDurationSec] = useState(90);
  const [focusPrompt, setFocusPrompt] = useState('');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [copiedClipLinkId, setCopiedClipLinkId] = useState<string | null>(null);

  const handleQuickCopyYouTubeLink = async (
    e: React.MouseEvent,
    clip: VideoClip
  ) => {
    e.stopPropagation();
    if (!youtubeVideoId) return;
    const url = buildYouTubeExactCutUrl(youtubeVideoId, clip.startSec, clip.endSec);
    await navigator.clipboard.writeText(url);
    setCopiedClipLinkId(clip.id);
    setTimeout(() => {
      setCopiedClipLinkId((curr) => (curr === clip.id ? null : curr));
    }, 1800);
  };

  const handleGenerateMore = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);

    const payload: AddMoreClipsRequest = {
      count,
      maxClipDurationSec: maxDurationSec,
      focusPrompt: focusPrompt.trim() || undefined,
    };

    if (addMode === 'range') {
      const startSec = parseTimecode(customStart);
      const endSec = parseTimecode(customEnd);
      if (startSec === null || endSec === null) {
        setAddError('Enter valid Start and End times (e.g. 04:10 and 05:20).');
        return;
      }
      const err = validateClipBounds(startSec, endSec);
      if (err) {
        setAddError(err);
        return;
      }
      payload.count = 1;
      payload.startSec = startSec;
      payload.endSec = endSec;
    }

    try {
      setAdding(true);
      await onRequestMoreClips(payload);
      setFocusPrompt('');
      setCustomStart('');
      setCustomEnd('');
      setComposerOpen(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Unable to add clips.');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col lg:max-h-[calc(100vh-6.5rem)]">
      <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-slate-950">Generated Clips</h2>
          <p className="text-xs text-slate-500 tabular-nums mt-0.5">
            {clips.length} segments · max 5:00
          </p>
        </div>

        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={() => {
            setComposerOpen((open) => !open);
            setAddError(null);
          }}
          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            composerOpen
              ? 'text-slate-700 bg-slate-100 hover:bg-slate-200'
              : 'text-indigo-700 bg-indigo-50 hover:bg-indigo-100'
          }`}
        >
          {composerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {composerOpen ? 'Close' : 'Add Clips'}
        </motion.button>
      </div>

      {/* Inline Instant Add-More-Clips Drawer */}
      <AnimatePresence initial={false}>
        {composerOpen && (
          <motion.form
            key="add-clips-drawer"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            onSubmit={handleGenerateMore}
            className="p-4 bg-indigo-50/40 border-b border-slate-200 space-y-3"
          >
          <div className="inline-flex p-0.5 bg-slate-200/70 rounded-lg w-full">
            <button
              type="button"
              onClick={() => {
                setAddMode('auto');
                setAddError(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                addMode === 'auto'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Find More Moments
            </button>
            <button
              type="button"
              onClick={() => {
                setAddMode('range');
                setAddError(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                addMode === 'range'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pick Time Range
            </button>
          </div>

          {addMode === 'auto' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600">How many</span>
                <div className="inline-flex gap-1">
                  {[1, 2, 3].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setCount(n)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors tabular-nums cursor-pointer ${
                        count === n
                          ? 'bg-slate-950 text-white border-slate-950'
                          : 'bg-white text-slate-700 border-slate-300 hover:border-slate-400'
                      }`}
                    >
                      +{n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600">Max length</span>
                <div className="inline-flex gap-1">
                  {[
                    { label: '60s', sec: 60 },
                    { label: '90s', sec: 90 },
                    { label: '3:00', sec: 180 },
                    { label: '5:00', sec: 300 },
                  ].map((opt) => (
                    <button
                      key={opt.sec}
                      type="button"
                      onClick={() => setMaxDurationSec(opt.sec)}
                      className={`px-2 py-1 text-xs font-medium rounded-md border transition-colors tabular-nums cursor-pointer ${
                        maxDurationSec === opt.sec
                          ? 'bg-slate-950 text-white border-slate-950'
                          : 'bg-white text-slate-700 border-slate-300 hover:border-slate-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <input
                type="text"
                value={focusPrompt}
                onChange={(e) => setFocusPrompt(e.target.value)}
                placeholder="Topic focus (optional, e.g. Q&A, key quote)"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs text-slate-600 mb-1">Start</label>
                <input
                  type="text"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  placeholder="04:10"
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">End</label>
                <input
                  type="text"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  placeholder="05:30"
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          )}

          {addError && <p className="text-xs text-red-600">{addError}</p>}

          <motion.button
            type="submit"
            disabled={adding}
            whileTap={{ scale: 0.98 }}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-60 rounded-lg transition-all cursor-pointer"
          >
            {adding ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Adding clips...
              </>
            ) : addMode === 'auto' ? (
              `Add ${count} More ${count === 1 ? 'Clip' : 'Clips'}`
            ) : (
              'Create & Name Clip'
            )}
          </motion.button>
          </motion.form>
        )}
      </AnimatePresence>

      <div className="divide-y divide-slate-100 flex-1 min-h-0 max-h-[340px] lg:max-h-none overflow-y-auto">
        {clips.map((clip) => {
          const isActive = clip.id === activeClipId;
          const thumbSrc = clip.thumbnailFileName
            ? getClipThumbnailUrl(clip.id)
            : fallbackThumbnailUrl;

          return (
            <div
              key={clip.id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectClip(clip.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectClip(clip.id);
                }
              }}
              className={`group w-full text-left p-3.5 sm:p-4 flex items-start gap-3 transition-colors cursor-pointer ${
                isActive ? 'bg-blue-50/75' : 'hover:bg-slate-50/90'
              }`}
            >
              <div className="w-20 h-14 rounded-lg bg-slate-900 overflow-hidden shrink-0 flex items-center justify-center">
                {thumbSrc ? (
                  <img
                    src={thumbSrc}
                    alt={clip.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                  />
                ) : (
                  <span className="text-xs font-mono tabular-nums text-slate-300">
                    {formatDurationLabel(clip.durationSec)}
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-1.5">
                  <p
                    className={`text-sm font-semibold leading-snug line-clamp-2 transition-colors ${
                      isActive ? 'text-blue-700' : 'text-slate-900 group-hover:text-blue-700'
                    }`}
                  >
                    {clip.index}. {clip.title}
                  </p>

                  {youtubeVideoId && (
                    <button
                      type="button"
                      title="Copy exact YouTube cut link"
                      aria-label={`Copy exact YouTube cut link for ${clip.title}`}
                      onClick={(e) => void handleQuickCopyYouTubeLink(e, clip)}
                      className={`p-1 rounded-md border transition-colors shrink-0 cursor-pointer ${
                        copiedClipLinkId === clip.id
                          ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                          : 'text-slate-400 hover:text-red-600 bg-white border-transparent hover:border-slate-200'
                      }`}
                    >
                      {copiedClipLinkId === clip.id ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Link2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-1 tabular-nums">
                  <span className="font-mono">
                    {formatTimecode(clip.startSec)}–{formatTimecode(clip.endSec)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDurationLabel(clip.durationSec)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{PLATFORM_LABELS[clip.recommendedPlatform]}</span>
                </div>

                {clip.hook && (
                  <p className="text-xs text-slate-600 mt-1.5 line-clamp-1">
                    {clip.hook}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
