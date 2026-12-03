import React, { useEffect, useState } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Link2,
  Loader2,
  MessageCircle,
  Share2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  SocialPlatform,
  VideoClip,
  VideoProject,
  WhatsAppExportPackage,
} from '../../shared/types.ts';
import {
  ApiRequestError,
  getClipHqDownloadUrl,
  getClipSrtUrl,
  prepareWhatsAppPackage,
  syncClipToDrive,
  updateClip,
} from '../services/api.ts';
import { ensureGoogleAccessToken } from '../services/googleAuth.ts';
import { formatDurationLabel, formatFileSize, formatTimecode } from '../utils/time.ts';
import {
  buildYouTubeExactCutUrl,
  buildYouTubeWatchAtStartUrl,
  resolveProjectYouTubeVideoId,
} from '../utils/youtube.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface SocialSharePanelProps {
  project: VideoProject;
  clip: VideoClip;
  onProjectUpdated: (project: VideoProject) => void;
  onDriveSynced?: (project: VideoProject, rootFolderId?: string) => void;
}

const PLATFORMS: Array<{ id: SocialPlatform; label: string; activeTextClass: string }> = [
  { id: 'youtube_shorts', label: 'YouTube Shorts', activeTextClass: 'text-red-600' },
  { id: 'tiktok', label: 'TikTok', activeTextClass: 'text-slate-950' },
  { id: 'instagram_reels', label: 'Reels', activeTextClass: 'text-rose-600' },
  { id: 'linkedin', label: 'LinkedIn', activeTextClass: 'text-sky-700' },
  { id: 'x', label: 'X', activeTextClass: 'text-slate-950' },
];

export const SocialSharePanel: React.FC<SocialSharePanelProps> = ({
  project,
  clip,
  onProjectUpdated,
  onDriveSynced,
}) => {
  const [selectedPlatform, setSelectedPlatform] = useState<SocialPlatform>(
    clip.recommendedPlatform
  );
  const [title, setTitle] = useState(clip.title);
  const [caption, setCaption] = useState(clip.socialCopy[clip.recommendedPlatform]?.caption || '');
  const [hashtagsText, setHashtagsText] = useState(
    (clip.socialCopy[clip.recommendedPlatform]?.hashtags || []).join(' ')
  );

  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sharedFeedback, setSharedFeedback] = useState<string | null>(null);
  const [preparingWhatsApp, setPreparingWhatsApp] = useState(false);
  const [whatsAppPkg, setWhatsAppPkg] = useState<WhatsAppExportPackage | null>(null);
  const [whatsAppError, setWhatsAppError] = useState<string | null>(null);

  const [syncingDrive, setSyncingDrive] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [confirmOverwriteOpen, setConfirmOverwriteOpen] = useState(false);
  const [ytLinkMode, setYtLinkMode] = useState<'exact' | 'watch'>('exact');
  const [copiedYtLink, setCopiedYtLink] = useState(false);

  useEffect(() => {
    setSelectedPlatform(clip.recommendedPlatform);
    setTitle(clip.title);
    const copy = clip.socialCopy[clip.recommendedPlatform];
    setCaption(copy?.caption || '');
    setHashtagsText((copy?.hashtags || []).join(' '));
    setWhatsAppPkg(null);
    setWhatsAppError(null);
    setDriveError(null);
  }, [clip.id, clip.updatedAt]);

  const handlePlatformSwitch = (platform: SocialPlatform) => {
    setSelectedPlatform(platform);
    const copy = clip.socialCopy[platform];
    setCaption(copy?.caption || '');
    setHashtagsText((copy?.hashtags || []).join(' '));
    setWhatsAppPkg(null);
  };

  const parsedTags = hashtagsText
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : `#${t}`));

  const fullPostText = `${caption.trim()}${
    parsedTags.length > 0 ? `\n\n${parsedTags.join(' ')}` : ''
  }`;

  const handleSaveChanges = async () => {
    try {
      setSaving(true);
      const result = await updateClip(project.id, clip.id, {
        title: title.trim() || clip.title,
        socialCopy: {
          [selectedPlatform]: {
            platform: selectedPlatform,
            caption: caption.trim(),
            hashtags: parsedTags,
          },
        },
      });
      onProjectUpdated(result.project);
      setSharedFeedback('Saved');
      setTimeout(() => setSharedFeedback(null), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleCopyPost = async () => {
    await navigator.clipboard.writeText(fullPostText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const executeDriveSync = async (overwriteExisting: boolean) => {
    setDriveError(null);
    setConfirmOverwriteOpen(false);
    try {
      setSyncingDrive(true);
      let { accessToken } = await ensureGoogleAccessToken();
      try {
        const result = await syncClipToDrive(accessToken, {
          projectId: project.id,
          clipId: clip.id,
          overwriteExisting,
        });
        onProjectUpdated(result.project);
        onDriveSynced?.(result.project, result.rootFolderId);
        setSharedFeedback('Saved to Google Drive');
        setTimeout(() => setSharedFeedback(null), 2600);
      } catch (err) {
        if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
          const refreshed = await ensureGoogleAccessToken({ forceConsent: true });
          accessToken = refreshed.accessToken;
          const retryResult = await syncClipToDrive(accessToken, {
            projectId: project.id,
            clipId: clip.id,
            overwriteExisting,
          });
          onProjectUpdated(retryResult.project);
          onDriveSynced?.(retryResult.project, retryResult.rootFolderId);
          setSharedFeedback('Saved to Google Drive');
          setTimeout(() => setSharedFeedback(null), 2600);
          return;
        }
        throw err;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save clip to Google Drive.';
      if (msg !== 'auth/popup-closed-by-user') {
        setDriveError(msg);
      }
    } finally {
      setSyncingDrive(false);
    }
  };

  const handleDriveClick = () => {
    if (project.cloudOnly) {
      setDriveError('This cloud record is already synced. Open its Drive links below.');
      return;
    }
    if (clip.driveMp4FileId) {
      setConfirmOverwriteOpen(true);
      return;
    }
    void executeDriveSync(true);
  };

  const handlePrepareWhatsApp = async () => {
    setWhatsAppError(null);
    try {
      setPreparingWhatsApp(true);
      const pkg = await prepareWhatsAppPackage(clip.id, {
        platform: selectedPlatform,
        title: title.trim() || clip.title,
        caption: caption.trim(),
        hashtags: parsedTags,
      });
      setWhatsAppPkg(pkg);

      if (typeof navigator !== 'undefined' && navigator.share && navigator.canShare) {
        try {
          const blobRes = await fetch(pkg.hqDownloadUrl);
          if (blobRes.ok) {
            const blob = await blobRes.blob();
            const safeName =
              (title || clip.title)
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .slice(0, 48) || 'clip';
            const mp4File = new File([blob], `${safeName}-hq-subtitled.mp4`, {
              type: 'video/mp4',
            });
            if (navigator.canShare({ files: [mp4File] })) {
              await navigator.share({
                title: pkg.title,
                text: pkg.whatsappText,
                files: [mp4File],
              });
              setSharedFeedback('Shared HQ MP4');
              setTimeout(() => setSharedFeedback(null), 2200);
              return;
            }
          }
        } catch {
          // Fall through to ready WhatsApp panel
        }
      }

      setSharedFeedback('WhatsApp HQ package ready');
      setTimeout(() => setSharedFeedback(null), 2400);
    } catch (err) {
      setWhatsAppError(
        err instanceof Error ? err.message : 'Unable to prepare WhatsApp package.'
      );
    } finally {
      setPreparingWhatsApp(false);
    }
  };

  const youtubeVideoId = resolveProjectYouTubeVideoId(project);
  const youtubeExactCutUrl = youtubeVideoId
    ? buildYouTubeExactCutUrl(youtubeVideoId, clip.startSec, clip.endSec)
    : null;
  const youtubeWatchStartUrl = youtubeVideoId
    ? buildYouTubeWatchAtStartUrl(youtubeVideoId, clip.startSec)
    : null;
  const activeYouTubeShareUrl =
    ytLinkMode === 'exact' ? youtubeExactCutUrl : youtubeWatchStartUrl;

  const handleCopyYouTubeLink = async () => {
    if (!activeYouTubeShareUrl) return;
    await navigator.clipboard.writeText(activeYouTubeShareUrl);
    setCopiedYtLink(true);
    setTimeout(() => setCopiedYtLink(false), 1800);
  };

  const handleShareNative = async () => {
    const shareUrl =
      activeYouTubeShareUrl || `${window.location.origin}/#project=${project.id}&clip=${clip.id}`;
    if (navigator.share) {
      try {
        await navigator.share({
          title,
          text: fullPostText,
          url: shareUrl,
        });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    await navigator.clipboard.writeText(`${title}\n\n${fullPostText}\n\n${shareUrl}`);
    setSharedFeedback('Share package copied');
    setTimeout(() => setSharedFeedback(null), 2000);
  };

  const shareUrl = `${window.location.origin}/#project=${project.id}&clip=${clip.id}`;
  const encodedText = encodeURIComponent(`${title}\n\n${fullPostText}`);
  const encodedUrl = encodeURIComponent(activeYouTubeShareUrl || project.sourceUrl || shareUrl);
  const instantWhatsAppYouTubeUrl = activeYouTubeShareUrl
    ? `https://wa.me/?text=${encodeURIComponent(
        `*${title}* (${formatTimecode(clip.startSec)}–${formatTimecode(clip.endSec)})\n\n${fullPostText}\n\n${activeYouTubeShareUrl}`
      )}`
    : null;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4 sm:space-y-5">
      {/* Content-Aware Title & Rationale */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="clip-title-input"
            className="text-xs font-medium text-slate-500"
          >
            Clip title (auto-named)
          </label>
          <span className="text-xs text-slate-500 tabular-nums">
            {formatDurationLabel(clip.durationSec)} · {clip.aspectRatio}
            {clip.hqSubtitledSizeBytes
              ? ` · HQ ${formatFileSize(clip.hqSubtitledSizeBytes)}`
              : clip.fileSizeBytes
              ? ` · ${formatFileSize(clip.fileSizeBytes)}`
              : ''}
          </span>
        </div>

        <input
          id="clip-title-input"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full px-3 py-2 text-sm font-semibold text-slate-950 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
        />

        <p className="text-xs text-slate-600 leading-relaxed">
          {clip.engagementReason}
        </p>

        {clip.topics.length > 0 && (
          <div className="text-xs text-slate-500">
            Topics: {clip.topics.join(' · ')}
          </div>
        )}
      </div>

      {/* Platform Copy Editor */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
          {PLATFORMS.map((p) => {
            const active = selectedPlatform === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handlePlatformSwitch(p.id)}
                className={`relative px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? p.activeTextClass : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="share-platform-tab"
                    transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                    className="absolute inset-0 bg-white rounded-md shadow-xs"
                  />
                )}
                <span className="relative z-10">{p.label}</span>
              </button>
            );
          })}
        </div>

        <div>
          <label
            htmlFor="social-caption"
            className="block text-xs font-medium text-slate-600 mb-1"
          >
            Social caption
          </label>
          <textarea
            id="social-caption"
            rows={4}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            className="w-full px-3 py-2 text-sm text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div>
          <label
            htmlFor="social-hashtags"
            className="block text-xs font-medium text-slate-600 mb-1"
          >
            Hashtags
          </label>
          <input
            id="social-hashtags"
            type="text"
            value={hashtagsText}
            onChange={(e) => setHashtagsText(e.target.value)}
            className="w-full px-3 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleSaveChanges}
            disabled={saving || project.cloudOnly}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 active:scale-[0.97] disabled:opacity-50 rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save Edits'}
          </button>

          <button
            type="button"
            onClick={handleCopyPost}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 active:scale-[0.97] rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copied ? 'Copied' : 'Copy Post'}
          </button>
        </div>
      </div>

      {/* Exact YouTube Cut Link Sharing */}
      {activeYouTubeShareUrl && (
        <div className="pt-4 border-t border-slate-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-800 inline-flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-red-600" />
              YouTube cut link
            </span>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
              {formatTimecode(clip.startSec)}–{formatTimecode(clip.endSec)} ·{' '}
              {formatDurationLabel(clip.durationSec)}
            </span>
          </div>

          <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200/70 w-full">
            <button
              type="button"
              onClick={() => setYtLinkMode('exact')}
              className={`flex-1 py-1.5 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                ytLinkMode === 'exact'
                  ? 'bg-white text-slate-950 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Exact cut (stops at end)
            </button>
            <button
              type="button"
              onClick={() => setYtLinkMode('watch')}
              className={`flex-1 py-1.5 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                ytLinkMode === 'watch'
                  ? 'bg-white text-slate-950 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              YouTube app (start time)
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              value={activeYouTubeShareUrl}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="YouTube clip link"
              className="min-w-0 flex-1 px-2.5 py-1.5 text-[11px] font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="button"
              onClick={handleCopyYouTubeLink}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 active:scale-[0.97] rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedYtLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedYtLink ? 'Copied' : 'Copy'}
            </button>
            <a
              href={activeYouTubeShareUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="Open YouTube cut link"
              className="inline-flex items-center justify-center p-1.5 text-slate-600 hover:text-slate-950 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {instantWhatsAppYouTubeUrl && (
            <a
              href={instantWhatsAppYouTubeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg transition-colors"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              Share YouTube Cut Link on WhatsApp
            </a>
          )}
        </div>
      )}

      {/* Google Drive Cloud Backup (.mp4 + .srt organized by Project) */}
      <div className="pt-4 border-t border-slate-200 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-700">
            Google Drive backup
          </span>
          {clip.driveSyncedAt && (
            <span className="text-[11px] font-medium text-blue-700">Saved to Drive</span>
          )}
        </div>

        <button
          type="button"
          onClick={handleDriveClick}
          disabled={syncingDrive || project.cloudOnly}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.98] disabled:opacity-55 rounded-lg shadow-2xs transition-all cursor-pointer"
        >
          {syncingDrive ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Saving .mp4 & .srt to FrameCut Drive...
            </>
          ) : (
            <>
              <CloudUpload className="w-4 h-4" />
              {clip.driveMp4Url
                ? 'Update in Google Drive (.mp4 + .srt)'
                : 'Save to Google Drive (.mp4 + .srt)'}
            </>
          )}
        </button>

        {driveError && <p className="text-xs text-red-600">{driveError}</p>}

        {(clip.driveMp4Url || clip.driveSrtUrl || project.driveFolderUrl) && (
          <div className="p-2.5 bg-blue-50/55 border border-blue-200/75 rounded-lg flex flex-wrap items-center gap-3 text-xs font-medium text-blue-700">
            {project.driveFolderUrl && (
              <a
                href={project.driveFolderUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Project Folder
              </a>
            )}
            {clip.driveMp4Url && (
              <a
                href={clip.driveMp4Url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
              >
                MP4
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {clip.driveSrtUrl && (
              <a
                href={clip.driveSrtUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
              >
                SRT
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}
      </div>

      {/* WhatsApp High-Quality Export & Social Distribution */}
      <div className="pt-4 border-t border-slate-200 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-700">
            Export & distribute
          </span>
          {sharedFeedback && (
            <span className="text-xs text-emerald-700 font-medium">{sharedFeedback}</span>
          )}
        </div>

        {/* Primary WhatsApp HQ Package CTA */}
        <button
          type="button"
          onClick={handlePrepareWhatsApp}
          disabled={preparingWhatsApp || project.cloudOnly}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-55 rounded-lg shadow-2xs transition-all cursor-pointer"
        >
          {preparingWhatsApp ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Embedding SRT & encoding HQ MP4...
            </>
          ) : (
            <>
              <MessageCircle className="w-4 h-4" />
              Send to WhatsApp (HQ MP4 + Embedded SRT)
            </>
          )}
        </button>

        {whatsAppError && (
          <p className="text-xs text-red-600">{whatsAppError}</p>
        )}

        <AnimatePresence>
          {whatsAppPkg && (
            <motion.div
              key={whatsAppPkg.clipId}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
              className="p-3.5 bg-emerald-50/45 border border-emerald-200/80 rounded-lg space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                <span className="font-medium text-emerald-950">
                  WhatsApp HQ bundle ready
                </span>
                <span className="text-emerald-700 font-mono tabular-nums">
                  {formatFileSize(whatsAppPkg.hqFileSizeBytes)} · SRT embedded
                </span>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line line-clamp-4">
                {whatsAppPkg.whatsappText}
              </p>

              <div className="flex flex-wrap gap-2">
                <a
                  href={whatsAppPkg.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  Open WhatsApp
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>

                <a
                  href={whatsAppPkg.hqDownloadUrl}
                  download
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download HQ MP4
                </a>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Secondary Export Controls */}
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
          {!project.cloudOnly && (
            <>
              <a
                href={getClipHqDownloadUrl(clip.id)}
                download
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                HQ MP4 (Subtitled)
              </a>

              <a
                href={getClipSrtUrl(clip.id)}
                download
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" />
                SRT File
              </a>
            </>
          )}

          <button
            type="button"
            onClick={handleShareNative}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.97] rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-medium text-slate-600">
          <a
            href={`https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-slate-950 underline-offset-4 hover:underline"
          >
            Post to X
          </a>
          <a
            href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-slate-950 underline-offset-4 hover:underline"
          >
            Share on LinkedIn
          </a>
          <a
            href={`https://www.reddit.com/submit?url=${encodedUrl}&title=${encodeURIComponent(title)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-slate-950 underline-offset-4 hover:underline"
          >
            Share on Reddit
          </a>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOverwriteOpen}
        title="Update clip files in Google Drive?"
        description={`Replace the existing .mp4 and .srt files for "${clip.title}" inside FrameCut / ${project.title}?`}
        confirmLabel="Update in Drive"
        tone="primary"
        loading={syncingDrive}
        onConfirm={() => executeDriveSync(true)}
        onCancel={() => setConfirmOverwriteOpen(false)}
      />
    </div>
  );
};
