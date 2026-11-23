import React, { useMemo, useState } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudUpload,
  ExternalLink,
  FolderOpen,
  Loader2,
  Search,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { VideoProject } from '../../shared/types.ts';
import {
  ApiRequestError,
  downloadClipsZip,
  syncProjectToDrive,
} from '../services/api.ts';
import { ensureGoogleAccessToken } from '../services/googleAuth.ts';
import { formatDurationLabel, formatTimecode } from '../utils/time.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface ProjectLibraryProps {
  projects: VideoProject[];
  loading: boolean;
  isSignedIn: boolean;
  onOpenProject: (project: VideoProject, clipId?: string) => void;
  onDeleteProject: (projectId: string) => Promise<void>;
  onProjectUpdated: (project: VideoProject, rootFolderId?: string) => void;
  onNewVideo: () => void;
}

const SOURCE_LABELS: Record<VideoProject['sourceType'], string> = {
  upload: 'Uploaded Video',
  youtube: 'YouTube URL',
  direct_url: 'Video URL',
  transcript: 'Transcript',
};

export const ProjectLibrary: React.FC<ProjectLibraryProps> = ({
  projects,
  loading,
  isSignedIn,
  onOpenProject,
  onDeleteProject,
  onProjectUpdated,
  onNewVideo,
}) => {
  const [query, setQuery] = useState('');
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(new Set());
  const [selectedClipIds, setSelectedClipIds] = useState<Set<string>>(new Set());
  const [exportingZip, setExportingZip] = useState(false);
  const [syncingDriveProjectId, setSyncingDriveProjectId] = useState<string | null>(null);
  const [bulkSyncingDrive, setBulkSyncingDrive] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);

  const [pendingDelete, setPendingDelete] = useState<VideoProject | null>(null);
  const [deletingProject, setDeletingProject] = useState(false);
  const [pendingDriveOverwrite, setPendingDriveOverwrite] = useState<VideoProject | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.clips.some((c) => c.title.toLowerCase().includes(q))
    );
  }, [projects, query]);

  const localProjects = useMemo(
    () => filtered.filter((p) => !p.cloudOnly),
    [filtered]
  );

  const allVisibleClipIds = useMemo(
    () => localProjects.flatMap((p) => p.clips.map((c) => c.id)),
    [localProjects]
  );

  const validSelectedIds = useMemo(() => {
    const existingSet = new Set(
      projects.filter((p) => !p.cloudOnly).flatMap((p) => p.clips.map((c) => c.id))
    );
    return Array.from(selectedClipIds).filter((id) => existingSet.has(id));
  }, [projects, selectedClipIds]);

  const toggleExpand = (projectId: string) => {
    setExpandedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const toggleClip = (clipId: string) => {
    setExportError(null);
    setExportSuccess(null);
    setSelectedClipIds((prev) => {
      const next = new Set(prev);
      if (next.has(clipId)) next.delete(clipId);
      else next.add(clipId);
      return next;
    });
  };

  const toggleProjectClips = (project: VideoProject) => {
    if (project.cloudOnly) return;
    setExportError(null);
    setExportSuccess(null);
    const clipIds = project.clips.map((c) => c.id);
    if (clipIds.length === 0) return;

    setSelectedClipIds((prev) => {
      const next = new Set(prev);
      const allSelected = clipIds.every((id) => next.has(id));
      if (allSelected) {
        for (const id of clipIds) next.delete(id);
      } else {
        for (const id of clipIds) next.add(id);
      }
      return next;
    });

    setExpandedProjectIds((prev) => {
      const next = new Set(prev);
      next.add(project.id);
      return next;
    });
  };

  const selectAllVisible = () => {
    setExportError(null);
    setExportSuccess(null);
    setSelectedClipIds(new Set(allVisibleClipIds));
  };

  const clearSelection = () => {
    setSelectedClipIds(new Set());
    setExportError(null);
    setExportSuccess(null);
  };

  const handleBulkZipDownload = async () => {
    if (validSelectedIds.length === 0) return;
    try {
      setExportingZip(true);
      setExportError(null);
      setExportSuccess(null);
      const result = await downloadClipsZip({
        clipIds: validSelectedIds,
        includeHqSubtitled: true,
      });
      setExportSuccess(
        `Downloaded ${result.fileName} (${validSelectedIds.length} clips · MP4 + SRT)`
      );
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to export ZIP archive.');
    } finally {
      setExportingZip(false);
    }
  };

  const runDriveProjectSync = async (
    project: VideoProject,
    clipIds?: string[]
  ) => {
    setExportError(null);
    setExportSuccess(null);
    setPendingDriveOverwrite(null);
    try {
      setSyncingDriveProjectId(project.id);
      let { accessToken } = await ensureGoogleAccessToken();
      try {
        const res = await syncProjectToDrive(accessToken, {
          projectId: project.id,
          clipIds,
          overwriteExisting: true,
        });
        onProjectUpdated(res.project, res.rootFolderId);
        setExportSuccess(
          `Saved ${res.syncedClips.length} ${res.syncedClips.length === 1 ? 'clip' : 'clips'} (.mp4 + .srt) to Google Drive: FrameCut / ${project.title}`
        );
      } catch (err) {
        if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
          const refreshed = await ensureGoogleAccessToken({ forceConsent: true });
          accessToken = refreshed.accessToken;
          const retryRes = await syncProjectToDrive(accessToken, {
            projectId: project.id,
            clipIds,
            overwriteExisting: true,
          });
          onProjectUpdated(retryRes.project, retryRes.rootFolderId);
          setExportSuccess(
            `Saved ${retryRes.syncedClips.length} ${retryRes.syncedClips.length === 1 ? 'clip' : 'clips'} (.mp4 + .srt) to Google Drive: FrameCut / ${project.title}`
          );
          return;
        }
        throw err;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save to Google Drive.';
      if (msg !== 'auth/popup-closed-by-user') {
        setExportError(msg);
      }
    } finally {
      setSyncingDriveProjectId(null);
    }
  };

  const handleBulkDriveSync = async () => {
    if (validSelectedIds.length === 0) return;
    setExportError(null);
    setExportSuccess(null);
    try {
      setBulkSyncingDrive(true);
      const { accessToken } = await ensureGoogleAccessToken();
      const selectedSet = new Set(validSelectedIds);
      let totalSynced = 0;
      let folderCount = 0;

      for (const project of projects) {
        if (project.cloudOnly) continue;
        const matchingIds = project.clips
          .filter((c) => selectedSet.has(c.id))
          .map((c) => c.id);
        if (matchingIds.length === 0) continue;

        const res = await syncProjectToDrive(accessToken, {
          projectId: project.id,
          clipIds: matchingIds,
          overwriteExisting: true,
        });
        onProjectUpdated(res.project, res.rootFolderId);
        totalSynced += res.syncedClips.length;
        folderCount += 1;
      }

      setExportSuccess(
        `Saved ${totalSynced} clips (.mp4 + .srt) across ${folderCount} project ${folderCount === 1 ? 'folder' : 'folders'} inside Google Drive / FrameCut.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to back up selected clips to Drive.';
      if (msg !== 'auth/popup-closed-by-user') {
        setExportError(msg);
      }
    } finally {
      setBulkSyncingDrive(false);
    }
  };

  const confirmDeleteProject = async () => {
    if (!pendingDelete) return;
    try {
      setDeletingProject(true);
      await onDeleteProject(pendingDelete.id);
      setPendingDelete(null);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to delete project.');
    } finally {
      setDeletingProject(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto py-5 sm:py-10 px-3 sm:px-6 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
              Clip Library
            </h1>
            {isSignedIn && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <Cloud className="w-3.5 h-3.5" />
                Cloud synced
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Reopen projects, export clips as ZIP, or save organized project folders (.mp4 + .srt) to Google Drive.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects or clips"
            aria-label="Search projects"
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
      </div>

      {/* Bulk Export & Drive Sync Bar */}
      {!loading && allVisibleClipIds.length > 0 && (
        <div
          className={`border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 transition-colors ${
            validSelectedIds.length > 0
              ? 'bg-amber-50/70 border-amber-200/90'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span
              className={`font-medium tabular-nums ${
                validSelectedIds.length > 0 ? 'text-amber-950' : 'text-slate-900'
              }`}
            >
              {validSelectedIds.length > 0
                ? `${validSelectedIds.length} ${validSelectedIds.length === 1 ? 'clip' : 'clips'} selected`
                : 'Select clips to export or save to Drive'}
            </span>
            <span className="text-slate-300" aria-hidden="true">|</span>
            <button
              type="button"
              onClick={selectAllVisible}
              className="font-medium text-amber-700 hover:text-amber-800 cursor-pointer"
            >
              Select all ({allVisibleClipIds.length})
            </button>
            {validSelectedIds.length > 0 && (
              <button
                type="button"
                onClick={clearSelection}
                className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              disabled={validSelectedIds.length === 0 || bulkSyncingDrive || exportingZip}
              onClick={handleBulkDriveSync}
              className="inline-flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.97] disabled:bg-slate-400 disabled:opacity-45 rounded-lg transition-all whitespace-nowrap cursor-pointer"
            >
              {bulkSyncingDrive ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span className="truncate">Saving...</span>
                </>
              ) : (
                <>
                  <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Save Drive ({validSelectedIds.length})</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={validSelectedIds.length === 0 || exportingZip || bulkSyncingDrive}
              onClick={handleBulkZipDownload}
              className="inline-flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-2 text-xs font-medium text-white bg-amber-600 hover:bg-amber-700 active:scale-[0.97] disabled:bg-slate-950 disabled:opacity-45 rounded-lg transition-all whitespace-nowrap cursor-pointer"
            >
              {exportingZip ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span className="truncate">Building...</span>
                </>
              ) : (
                <>
                  <Archive className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">ZIP ({validSelectedIds.length})</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {exportError && (
        <div className="p-3.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {exportError}
        </div>
      )}

      {exportSuccess && (
        <div className="p-3.5 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          {exportSuccess}
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {[1, 2, 3].map((row) => (
            <div key={row} className="p-5 flex items-center justify-between animate-pulse">
              <div className="space-y-2">
                <div className="h-4 w-56 bg-slate-200 rounded" />
                <div className="h-3 w-36 bg-slate-100 rounded" />
              </div>
              <div className="h-8 w-20 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-base font-medium text-slate-900">
            {projects.length === 0 ? 'No projects yet' : 'No matching projects'}
          </p>
          <p className="text-sm text-slate-500 mt-1">
            {projects.length === 0
              ? 'Upload a video or paste a URL to generate your first set of clips.'
              : 'Try a different keyword.'}
          </p>
          {projects.length === 0 && (
            <button
              type="button"
              onClick={onNewVideo}
              className="mt-5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.97] rounded-lg transition-all cursor-pointer"
            >
              Create First Clips
            </button>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-200">
          {filtered.map((project) => {
            const isExpanded = expandedProjectIds.has(project.id);
            const clipCount = project.clips.length;
            const selectedInProject = project.clips.filter((c) =>
              selectedClipIds.has(c.id)
            ).length;
            const allInProjectSelected = clipCount > 0 && selectedInProject === clipCount;
            const isSyncingThis = syncingDriveProjectId === project.id;

            return (
              <div key={project.id}>
                <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 hover:bg-slate-50/70 transition-colors">
                  <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      disabled={clipCount === 0 || project.cloudOnly}
                      checked={allInProjectSelected}
                      ref={(el) => {
                        if (el) {
                          el.indeterminate =
                            selectedInProject > 0 && selectedInProject < clipCount;
                        }
                      }}
                      onChange={() => toggleProjectClips(project)}
                      aria-label={`Select all clips in ${project.title}`}
                      className="mt-1 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 disabled:opacity-35 cursor-pointer shrink-0"
                    />

                    <button
                      type="button"
                      disabled={clipCount === 0}
                      onClick={() => toggleExpand(project.id)}
                      aria-label={isExpanded ? 'Collapse clips' : 'Expand clips'}
                      className="mt-0.5 p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer shrink-0"
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronRight className="w-4 h-4" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onOpenProject(project)}
                        className="text-sm font-semibold text-slate-950 hover:text-blue-600 text-left leading-snug line-clamp-2 break-words sm:line-clamp-none sm:truncate block w-full cursor-pointer"
                      >
                        {project.title}
                      </button>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 mt-1 tabular-nums">
                        <span>{SOURCE_LABELS[project.sourceType]}</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>
                          {project.metadata.durationSec > 0
                            ? formatDurationLabel(project.metadata.durationSec)
                            : '—'}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>
                          {clipCount} {clipCount === 1 ? 'clip' : 'clips'}
                          {selectedInProject > 0 ? ` (${selectedInProject} selected)` : ''}
                        </span>
                        {project.cloudOnly && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="text-emerald-700 font-medium">Cloud record</span>
                          </>
                        )}
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>{new Date(project.createdAt).toLocaleDateString()}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3 pl-7 sm:pl-0 pt-2.5 sm:pt-0 border-t border-slate-100 sm:border-t-0 shrink-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      {project.driveFolderUrl && (
                        <a
                          href={project.driveFolderUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          Drive
                        </a>
                      )}

                      {clipCount > 0 && !project.cloudOnly && (
                        <button
                          type="button"
                          disabled={isSyncingThis}
                          onClick={() => {
                            if (project.driveFolderId) {
                              setPendingDriveOverwrite(project);
                            } else {
                              void runDriveProjectSync(project);
                            }
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-blue-700 disabled:opacity-50 active:scale-[0.97] transition-all whitespace-nowrap cursor-pointer"
                        >
                          {isSyncingThis ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                          ) : (
                            <CloudUpload className="w-3.5 h-3.5" />
                          )}
                          {project.driveFolderId ? 'Re-sync' : 'Save to Drive'}
                        </button>
                      )}

                      {clipCount > 0 && (
                        <button
                          type="button"
                          onClick={() => toggleExpand(project.id)}
                          className="text-xs font-medium text-slate-600 hover:text-slate-950 whitespace-nowrap cursor-pointer"
                        >
                          {isExpanded ? 'Hide Clips' : 'Clips'}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onOpenProject(project)}
                        className="text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap cursor-pointer"
                      >
                        Open
                      </button>
                    </div>

                    <button
                      type="button"
                      aria-label={`Delete ${project.title}`}
                      onClick={() => setPendingDelete(project)}
                      className="p-1.5 text-slate-400 hover:text-red-600 active:scale-95 transition-all shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Expandable Generated Clips Selection List */}
                <AnimatePresence initial={false}>
                  {isExpanded && clipCount > 0 && (
                    <motion.div
                      key={`clips-${project.id}`}
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.14 }}
                      className="bg-slate-50/75 border-t border-slate-100 divide-y divide-slate-200/70"
                    >
                      {project.clips.map((clip) => {
                        const isChecked = selectedClipIds.has(clip.id);
                        return (
                          <div
                            key={clip.id}
                            className={`pl-3.5 sm:pl-12 pr-3.5 sm:pr-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-4 text-xs transition-colors ${
                              isChecked ? 'bg-amber-50/60' : 'hover:bg-slate-100/60'
                            }`}
                          >
                            <label className="flex items-start sm:items-center gap-2.5 sm:gap-3 min-w-0 flex-1 cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={project.cloudOnly}
                                checked={isChecked}
                                onChange={() => toggleClip(clip.id)}
                                className="mt-0.5 sm:mt-0 w-4 h-4 rounded border-slate-300 text-amber-600 focus:ring-amber-600 disabled:opacity-35 cursor-pointer shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="font-medium text-slate-900 leading-snug line-clamp-2 break-words sm:line-clamp-none sm:truncate">
                                  {clip.index}. {clip.title}
                                </p>
                                <p className="text-slate-500 mt-0.5 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                  <span className="font-mono">
                                    {formatTimecode(clip.startSec)}–{formatTimecode(clip.endSec)}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <span>{formatDurationLabel(clip.durationSec)}</span>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <span>MP4 + SRT</span>
                                </p>
                              </div>
                            </label>

                            <div className="flex items-center justify-end gap-3 pl-6 sm:pl-0 shrink-0">
                              {clip.driveMp4Url && (
                                <a
                                  href={clip.driveMp4Url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                                >
                                  Drive
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpenProject(project, clip.id)}
                                className="text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                Open Clip
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}

      {/* Delete Project Confirmation Notification */}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this project?"
        description={
          pendingDelete
            ? `This permanently deletes "${pendingDelete.title}" and its ${pendingDelete.clips.length} generated ${pendingDelete.clips.length === 1 ? 'clip' : 'clips'} from FrameCut${isSignedIn ? ' and your cloud records' : ''}. Files already saved in Google Drive remain untouched.`
            : ''
        }
        confirmLabel="Delete Project"
        tone="danger"
        loading={deletingProject}
        onConfirm={confirmDeleteProject}
        onCancel={() => setPendingDelete(null)}
      />

      {/* Re-sync Drive Folder Overwrite Confirmation */}
      <ConfirmDialog
        open={pendingDriveOverwrite !== null}
        title="Update project folder in Google Drive?"
        description={
          pendingDriveOverwrite
            ? `Re-upload all ${pendingDriveOverwrite.clips.length} clips (.mp4 + .srt) and notes inside FrameCut / ${pendingDriveOverwrite.title}? Existing files with the same names will be updated.`
            : ''
        }
        confirmLabel="Update in Drive"
        tone="primary"
        loading={syncingDriveProjectId !== null}
        onConfirm={() => {
          if (pendingDriveOverwrite) {
            void runDriveProjectSync(pendingDriveOverwrite);
          }
        }}
        onCancel={() => setPendingDriveOverwrite(null)}
      />
    </div>
  );
};
