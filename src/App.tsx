import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { ChevronDown, ChevronUp, CloudUpload, FolderOpen, Loader2 } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import type {
  AddMoreClipsRequest,
  IngestDraft,
  VideoProject,
} from '../shared/types.ts';
import { ChannelsHub } from './components/ChannelsHub.tsx';
import { ClipList } from './components/ClipList.tsx';
import { ConfirmDialog } from './components/ConfirmDialog.tsx';
import { CreatorStudio } from './components/CreatorStudio.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Header, type AppView } from './components/Header.tsx';
import { IngestPanel } from './components/IngestPanel.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { PipelineProgress } from './components/PipelineProgress.tsx';
import { ProjectLibrary } from './components/ProjectLibrary.tsx';
import { SocialSharePanel } from './components/SocialSharePanel.tsx';
import { VideoMonitor } from './components/VideoMonitor.tsx';
import {
  ApiRequestError,
  deleteProject,
  getProject,
  listProjects,
  pauseProject,
  requestMoreClips,
  resumeProject,
  retryProject,
  stopProject,
  subscribeProjectEvents,
  syncProjectToDrive,
} from './services/api.ts';
import {
  deleteProjectFromCloud,
  saveProjectToCloud,
  subscribeUserProjects,
  syncUserProfile,
} from './services/firestoreSync.ts';
import {
  ensureGoogleAccessToken,
  signInWithGoogleAccount,
  signOutGoogleAccount,
  subscribeGoogleAuth,
} from './services/googleAuth.ts';
import { formatDurationLabel } from './utils/time.ts';
import { resolveProjectYouTubeVideoId } from './utils/youtube.ts';

function buildDraftFromProject(project: VideoProject): IngestDraft {
  return {
    mode:
      project.sourceType === 'upload'
        ? 'upload'
        : project.sourceType === 'transcript'
          ? 'transcript'
          : 'url',
    videoUrl: project.sourceUrl || '',
    titleOverride: project.title || '',
    transcriptText: project.transcriptText || '',
    preferences: {
      ...project.preferences,
      tones: [...(project.preferences.tones || [])],
      targetPlatforms: [...(project.preferences.targetPlatforms || [])],
    },
    fileName: project.sourceFileName,
  };
}

function mergeLocalAndCloudProjects(
  localProjects: VideoProject[],
  cloudProjects: VideoProject[]
): VideoProject[] {
  const byId = new Map<string, VideoProject>();
  for (const cloud of cloudProjects || []) {
    if (!cloud?.id) continue;
    byId.set(cloud.id, cloud);
  }
  for (const local of localProjects || []) {
    if (!local?.id) continue;
    const cloudMatch = byId.get(local.id);
    // Prefer local server project for media streaming, carrying over any Drive links stored in cloud
    byId.set(local.id, {
      ...local,
      driveFolderId: local.driveFolderId || cloudMatch?.driveFolderId,
      driveFolderUrl: local.driveFolderUrl || cloudMatch?.driveFolderUrl,
      driveSyncedAt: local.driveSyncedAt || cloudMatch?.driveSyncedAt,
      cloudOnly: false,
    });
  }
  return Array.from(byId.values()).sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || '')
  );
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('studio');
  const [localProjects, setLocalProjects] = useState<VideoProject[]>([]);
  const [cloudProjects, setCloudProjects] = useState<VideoProject[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [currentProject, setCurrentProject] = useState<VideoProject | null>(null);
  const [activeClipId, setActiveClipId] = useState<string>('');
  const [studioUrlPrefill, setStudioUrlPrefill] = useState<{ url: string; title: string } | null>(null);

  // Lossless recovery draft & file kept in memory so Start Over / Rate Limit never loses user work
  const [savedDraft, setSavedDraft] = useState<IngestDraft | null>(null);
  const [savedFile, setSavedFile] = useState<File | null>(null);

  // Unified Google Account + Firebase Auth state
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  // Studio header Google Drive full-project backup state
  const [syncingProjectDrive, setSyncingProjectDrive] = useState(false);
  const [driveHeaderNotice, setDriveHeaderNotice] = useState<string | null>(null);
  const [confirmProjectDriveOverwrite, setConfirmProjectDriveOverwrite] = useState(false);
  const [showUsageDetails, setShowUsageDetails] = useState(false);

  const projects = useMemo(
    () => mergeLocalAndCloudProjects(localProjects, cloudProjects),
    [localProjects, cloudProjects]
  );

  const refreshLibrary = useCallback(async () => {
    try {
      setLoadingLibrary(true);
      const list = await listProjects();
      if (Array.isArray(list)) {
        setLocalProjects(list.filter((p): p is VideoProject => Boolean(p?.id)));
      }
    } catch {
      // Keep existing state if offline or initial fetch fails
    } finally {
      setLoadingLibrary(false);
    }
  }, []);

  // Subscribe to Firebase Auth & real-time Firestore cloud records
  useEffect(() => {
    return subscribeGoogleAuth(({ user }) => {
      setAuthUser(user);
    });
  }, []);

  useEffect(() => {
    if (!authUser?.uid) {
      setCloudProjects([]);
      return;
    }

    void syncUserProfile(authUser).catch(() => undefined);
    return subscribeUserProjects(authUser.uid, (items) => {
      setCloudProjects(items);
    });
  }, [authUser]);

  const persistProjectToCloudIfSignedIn = useCallback(
    (project: VideoProject, driveRootFolderId?: string) => {
      if (!authUser?.uid || project.cloudOnly) return;
      void saveProjectToCloud(authUser.uid, project).catch(() => undefined);
      if (driveRootFolderId) {
        void syncUserProfile(authUser, driveRootFolderId).catch(() => undefined);
      }
    },
    [authUser]
  );

  // Load library and honor optional deep link (#project=<id>&clip=<clipId>)
  useEffect(() => {
    void refreshLibrary();

    const hash = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(hash);
    const linkedProjectId = params.get('project');
    const linkedClipId = params.get('clip');
    if (linkedProjectId) {
      getProject(linkedProjectId)
        .then((proj) => {
          setCurrentProject(proj);
          if (linkedClipId && proj.clips.some((c) => c.id === linkedClipId)) {
            setActiveClipId(linkedClipId);
          } else if (proj.clips[0]) {
            setActiveClipId(proj.clips[0].id);
          }
          setActiveView('studio');
        })
        .catch(() => undefined);
    }
  }, [refreshLibrary]);

  // Subscribe to SSE updates while a project pipeline is active or paused
  useEffect(() => {
    if (!currentProject) return;
    if (
      currentProject.stage === 'ready' ||
      currentProject.stage === 'error' ||
      currentProject.stage === 'stopped'
    ) {
      return;
    }

    const unsubscribe = subscribeProjectEvents(currentProject.id, (event) => {
      if (event.project) {
        setCurrentProject(event.project);
        if (event.project.clips.length > 0 && !activeClipId) {
          setActiveClipId(event.project.clips[0].id);
        }
        if (event.stage === 'ready') {
          persistProjectToCloudIfSignedIn(event.project);
          void refreshLibrary();
        } else if (event.stage === 'error' || event.stage === 'stopped') {
          void refreshLibrary();
        }
      } else {
        setCurrentProject((prev) =>
          prev
            ? {
                ...prev,
                stage: event.stage,
                stageMessage: event.stageMessage,
                progressPercent: event.progressPercent,
                pipelineMeta: event.pipelineMeta ?? prev.pipelineMeta,
                isRateLimited: event.isRateLimited,
                errorMessage: event.errorMessage,
              }
            : prev
        );
      }
    });

    return unsubscribe;
  }, [
    currentProject?.id,
    currentProject?.stage,
    activeClipId,
    refreshLibrary,
    persistProjectToCloudIfSignedIn,
  ]);

  const handleSignIn = async () => {
    try {
      setSigningIn(true);
      setAuthNotice(null);
      await signInWithGoogleAccount({ scopeGroup: 'basic' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed. Please try again.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthNotice(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAuthNotice(null);
    await signOutGoogleAccount();
    setCloudProjects([]);
  };

  const handleProjectStarted = (
    project: VideoProject,
    draft?: IngestDraft,
    file?: File | null
  ) => {
    if (!project?.id) return;
    if (draft) setSavedDraft(draft);
    if (file !== undefined) setSavedFile(file);
    setCurrentProject(project);
    setActiveClipId('');
    setActiveView('studio');
    void refreshLibrary();
  };

  const handleOpenProject = async (project: VideoProject, preferredClipId?: string) => {
    if (!project?.id) return;
    if (project.cloudOnly) {
      setCurrentProject(project);
      setActiveClipId(preferredClipId || project.clips[0]?.id || '');
      setActiveView('studio');
      return;
    }
    try {
      const fresh = await getProject(project.id);
      const merged: VideoProject = {
        ...fresh,
        driveFolderId: fresh.driveFolderId || project.driveFolderId,
        driveFolderUrl: fresh.driveFolderUrl || project.driveFolderUrl,
        driveSyncedAt: fresh.driveSyncedAt || project.driveSyncedAt,
      };
      setCurrentProject(merged);
      const validPreferred =
        preferredClipId && merged.clips.some((c) => c.id === preferredClipId)
          ? preferredClipId
          : merged.clips[0]?.id || '';
      setActiveClipId(validPreferred);
    } catch {
      setCurrentProject(project);
      setActiveClipId(preferredClipId || project.clips[0]?.id || '');
    }
    setActiveView('studio');
  };

  const handleDeleteProject = async (projectId: string) => {
    await deleteProject(projectId).catch(() => undefined);
    if (authUser?.uid) {
      await deleteProjectFromCloud(authUser.uid, projectId).catch(() => undefined);
    }
    setLocalProjects((prev) => prev.filter((p) => p?.id && p.id !== projectId));
    setCloudProjects((prev) => prev.filter((p) => p?.id && p.id !== projectId));
    if (currentProject?.id === projectId) {
      setCurrentProject(null);
      setActiveClipId('');
    }
  };

  const handleProjectUpdated = (updated: VideoProject | undefined, rootFolderId?: string) => {
    if (!updated?.id) return;
    setCurrentProject((prev) => (prev?.id === updated.id ? updated : prev));
    setLocalProjects((prev) => {
      const clean = prev.filter((p): p is VideoProject => Boolean(p?.id));
      return clean.some((p) => p.id === updated.id)
        ? clean.map((p) => (p.id === updated.id ? updated : p))
        : [updated, ...clean];
    });
    persistProjectToCloudIfSignedIn(updated, rootFolderId);
  };

  const handleRequestMoreClips = async (payload: AddMoreClipsRequest) => {
    if (!currentProject) return;
    const { project, addedClips } = await requestMoreClips(currentProject.id, payload);
    if (project?.id) {
      handleProjectUpdated(project);
    }
    if (addedClips?.[0]) {
      setActiveClipId(addedClips[0].id);
    }
    void refreshLibrary();
  };

  const handlePausePipeline = async () => {
    if (!currentProject) return;
    const updated = await pauseProject(currentProject.id);
    if (updated?.id) setCurrentProject(updated);
  };

  const handleResumePipeline = async () => {
    if (!currentProject) return;
    const updated = await resumeProject(currentProject.id);
    if (updated?.id) setCurrentProject(updated);
  };

  const handleStopPipeline = async () => {
    if (!currentProject) return;
    const updated = await stopProject(currentProject.id);
    if (updated?.id) {
      setCurrentProject(updated);
      setSavedDraft((prev) => prev || buildDraftFromProject(updated));
    }
  };

  const handleContinueFromHere = async () => {
    if (!currentProject) return;
    const updated = await retryProject(currentProject.id);
    if (updated?.id) setCurrentProject(updated);
  };

  const handleEditAndRetry = () => {
    if (currentProject) {
      setSavedDraft((prev) => prev || buildDraftFromProject(currentProject));
    }
    setCurrentProject(null);
    setActiveClipId('');
    setActiveView('studio');
  };

  const handleNewVideo = () => {
    setSavedDraft(null);
    setSavedFile(null);
    setCurrentProject(null);
    setActiveClipId('');
    setActiveView('studio');
    window.history.replaceState(null, '', window.location.pathname);
  };

  const executeProjectDriveBackup = async () => {
    if (!currentProject || currentProject.cloudOnly) return;
    setConfirmProjectDriveOverwrite(false);
    setDriveHeaderNotice(null);
    try {
      setSyncingProjectDrive(true);
      let { accessToken } = await ensureGoogleAccessToken();
      try {
        const res = await syncProjectToDrive(accessToken, {
          projectId: currentProject.id,
          overwriteExisting: true,
        });
        handleProjectUpdated(res.project, res.rootFolderId);
        setDriveHeaderNotice(
          `Saved ${res.syncedClips.length} clips (.mp4 + .srt) to Drive / FrameCut / ${currentProject.title}`
        );
        setTimeout(() => setDriveHeaderNotice(null), 4000);
      } catch (err) {
        if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
          const refreshed = await ensureGoogleAccessToken({ forceConsent: true });
          accessToken = refreshed.accessToken;
          const retryRes = await syncProjectToDrive(accessToken, {
            projectId: currentProject.id,
            overwriteExisting: true,
          });
          handleProjectUpdated(retryRes.project, retryRes.rootFolderId);
          setDriveHeaderNotice(
            `Saved ${retryRes.syncedClips.length} clips (.mp4 + .srt) to Drive / FrameCut / ${currentProject.title}`
          );
          setTimeout(() => setDriveHeaderNotice(null), 4000);
          return;
        }
        throw err;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save project to Drive.';
      if (msg !== 'auth/popup-closed-by-user') {
        setDriveHeaderNotice(msg);
      }
    } finally {
      setSyncingProjectDrive(false);
    }
  };

  const activeClip =
    currentProject?.clips.find((c) => c.id === activeClipId) ||
    currentProject?.clips[0] ||
    null;

  const viewTransitionKey =
    activeView === 'studio'
      ? !currentProject
        ? 'studio-ingest'
        : currentProject.stage !== 'ready'
          ? `studio-pipeline-${currentProject.id}`
          : `studio-ready-${currentProject.id}`
      : activeView;

  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <div className="min-h-screen text-slate-900 flex flex-col">
          <Header
            activeView={activeView}
            onSelectView={setActiveView}
            onNewVideo={handleNewVideo}
            authUser={authUser}
            signingIn={signingIn}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
          />

          {authNotice && (
            <div className="bg-amber-50 border-b border-amber-200 px-3 sm:px-6 py-2.5">
              <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3 text-xs text-amber-900">
                <span>{authNotice}</span>
                <button
                  type="button"
                  onClick={() => setAuthNotice(null)}
                  className="font-medium text-amber-800 hover:text-amber-950 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <main className="flex-1">
            <AnimatePresence mode="wait">
              <motion.div
                key={viewTransitionKey}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeView === 'library' && (
                  <ProjectLibrary
                    projects={projects}
                    loading={loadingLibrary}
                    isSignedIn={Boolean(authUser)}
                    onOpenProject={handleOpenProject}
                    onDeleteProject={handleDeleteProject}
                    onProjectUpdated={handleProjectUpdated}
                    onNewVideo={handleNewVideo}
                  />
                )}

                {activeView === 'channels' && (
                  <ChannelsHub
                    authUserId={authUser?.uid}
                    onProjectStarted={(proj) => handleProjectStarted(proj)}
                    onCustomizeInStudio={(prefill) => {
                      setStudioUrlPrefill(prefill);
                      setSavedDraft(null);
                      setSavedFile(null);
                      setCurrentProject(null);
                      setActiveClipId('');
                      setActiveView('studio');
                    }}
                  />
                )}

                {activeView === 'creator' && (
                  <CreatorStudio
                    projects={projects}
                    onOpenStudio={() => setActiveView('studio')}
                  />
                )}

                {activeView === 'studio' && !currentProject && (
                  <IngestPanel
                    onProjectStarted={handleProjectStarted}
                    initialUrlPrefill={studioUrlPrefill}
                    onPrefillConsumed={() => setStudioUrlPrefill(null)}
                    initialDraft={savedDraft}
                    initialFile={savedFile}
                    onClearDraft={() => {
                      setSavedDraft(null);
                      setSavedFile(null);
                    }}
                  />
                )}

                {activeView === 'studio' &&
                  currentProject &&
                  currentProject.stage !== 'ready' && (
                    <PipelineProgress
                      project={currentProject}
                      onPause={handlePausePipeline}
                      onResume={handleResumePipeline}
                      onStop={handleStopPipeline}
                      onContinueFromHere={handleContinueFromHere}
                      onEditAndRetry={handleEditAndRetry}
                    />
                  )}

                {activeView === 'studio' &&
                  currentProject &&
                  currentProject.stage === 'ready' && (
                    <div className="max-w-[1440px] mx-auto py-4 sm:py-6 px-3 sm:px-6 space-y-4 sm:space-y-5">
                      {/* Studio Project Header Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 pb-3.5 sm:pb-4 border-b border-slate-200">
                        <div className="min-w-0 flex-1">
                          <h1 className="text-lg sm:text-xl font-semibold text-slate-950 line-clamp-2 sm:truncate">
                            {currentProject.title}
                          </h1>
                          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                            {currentProject.clips.length} clips ·{' '}
                            {formatDurationLabel(currentProject.metadata.durationSec)} source
                            {currentProject.preferences.maxClipDurationSec
                              ? ` · Max ${formatDurationLabel(currentProject.preferences.maxClipDurationSec)} per clip`
                              : ' · Auto-adapted pacing'}
                            {currentProject.preferences.focusPrompt?.trim()
                              ? ` · Scoped: ${currentProject.preferences.focusPrompt.trim()}`
                              : ''}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {currentProject.driveFolderUrl && (
                            <a
                              href={currentProject.driveFolderUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                              Open Drive Folder
                            </a>
                          )}

                          {!currentProject.cloudOnly && currentProject.clips.length > 0 && (
                            <button
                              type="button"
                              disabled={syncingProjectDrive}
                              onClick={() => {
                                if (currentProject.driveFolderId) {
                                  setConfirmProjectDriveOverwrite(true);
                                } else {
                                  void executeProjectDriveBackup();
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.97] disabled:opacity-60 rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {syncingProjectDrive ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  Saving to Drive...
                                </>
                              ) : (
                                <>
                                  <CloudUpload className="w-3.5 h-3.5" />
                                  {currentProject.driveFolderId
                                    ? 'Update Drive Folder'
                                    : 'Save All to Drive'}
                                </>
                              )}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setActiveView('library')}
                            className="px-3 sm:px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.97] rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            All Projects
                          </button>
                        </div>
                      </div>

                      {currentProject.generationStats && (() => {
                        const stats = currentProject.generationStats;
                        const thinkingLabel =
                          stats.thinkingLevel === 'MINIMAL'
                            ? 'Minimal'
                            : stats.thinkingLevel === 'LOW'
                              ? 'Low'
                              : stats.thinkingLevel === 'MEDIUM'
                                ? 'Medium'
                                : stats.thinkingLevel === 'HIGH'
                                  ? 'High'
                                  : stats.thinkingLevel === 'XHIGH'
                                    ? 'Extra High'
                                    : stats.thinkingLevel;
                        const totalSec = (stats.durationMs / 1000).toFixed(1);
                        const avgSec = (stats.avgDurationMsPerClip / 1000).toFixed(1);
                        return (
                          <div className="px-3.5 py-2.5 bg-slate-50/90 border border-slate-200/90 rounded-lg text-xs text-slate-600">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                                <span className="font-medium text-slate-900">
                                  {stats.model}
                                </span>
                                <span className="text-slate-300">·</span>
                                <span>{thinkingLabel} thinking</span>
                                <span className="text-slate-300">·</span>
                                <span>
                                  {stats.apiCalls} {stats.apiCalls === 1 ? 'call' : 'calls'}
                                </span>
                                <span className="text-slate-300">·</span>
                                <span>{totalSec}s</span>
                                <span className="text-slate-300">·</span>
                                <span className="font-medium text-slate-800">
                                  {stats.totalTokens.toLocaleString()} tokens
                                </span>
                                <span className="text-slate-500">
                                  (~{stats.avgTokensPerClip.toLocaleString()}/clip · ~{avgSec}s/clip)
                                </span>
                              </div>

                              <button
                                type="button"
                                onClick={() => setShowUsageDetails((prev) => !prev)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
                              >
                                {showUsageDetails ? 'Hide details' : 'Token breakdown'}
                                {showUsageDetails ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>

                            {showUsageDetails && (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2.5 mt-2.5 border-t border-slate-200/80 tabular-nums">
                                <div>
                                  <p className="text-[11px] text-slate-500">Avg per clip</p>
                                  <p className="font-semibold text-slate-900 mt-0.5">
                                    ~{stats.avgTokensPerClip.toLocaleString()} tokens
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    ~{avgSec}s across {stats.clipsGenerated}{' '}
                                    {stats.clipsGenerated === 1 ? 'clip' : 'clips'}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[11px] text-slate-500">Input tokens</p>
                                  <p className="font-semibold text-slate-900 mt-0.5">
                                    {stats.promptTokens.toLocaleString()}
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    Prompt & source context
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[11px] text-slate-500">Thinking tokens</p>
                                  <p className="font-semibold text-slate-900 mt-0.5">
                                    {stats.thinkingTokens.toLocaleString()}
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    {thinkingLabel} reasoning pass
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[11px] text-slate-500">Output tokens</p>
                                  <p className="font-semibold text-slate-900 mt-0.5">
                                    {stats.outputTokens.toLocaleString()}
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    Clips, captions & copy
                                  </p>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {driveHeaderNotice && (
                        <div className="px-3.5 py-2.5 text-xs font-medium text-blue-900 bg-blue-50 border border-blue-200 rounded-lg">
                          {driveHeaderNotice}
                        </div>
                      )}

                      {activeClip ? (
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
                          <div className="order-2 lg:order-1 lg:col-span-3 lg:sticky lg:top-20">
                            <ClipList
                              clips={currentProject.clips}
                              activeClipId={activeClip.id}
                              fallbackThumbnailUrl={currentProject.metadata.thumbnailUrl}
                              youtubeVideoId={resolveProjectYouTubeVideoId(currentProject)}
                              onSelectClip={setActiveClipId}
                              onRequestMoreClips={handleRequestMoreClips}
                            />
                          </div>

                          <div className="order-1 lg:order-2 lg:col-span-5">
                            <VideoMonitor
                              project={currentProject}
                              activeClip={activeClip}
                              onSelectClip={setActiveClipId}
                              onProjectUpdated={(updated) => {
                                handleProjectUpdated(updated);
                                void refreshLibrary();
                              }}
                            />
                          </div>

                          <div className="order-3 lg:col-span-4">
                            <SocialSharePanel
                              project={currentProject}
                              clip={activeClip}
                              onProjectUpdated={(updated) => {
                                handleProjectUpdated(updated);
                                void refreshLibrary();
                              }}
                              onDriveSynced={(updated, rootFolderId) => {
                                handleProjectUpdated(updated, rootFolderId);
                                void refreshLibrary();
                              }}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                          <p className="text-sm font-medium text-slate-900">
                            No clips were extracted from this source.
                          </p>
                          <button
                            type="button"
                            onClick={handleNewVideo}
                            className="mt-4 px-4 py-2 text-xs font-medium text-white bg-slate-950 rounded-lg cursor-pointer"
                          >
                            Try Another Source
                          </button>
                        </div>
                      )}
                    </div>
                  )}
              </motion.div>
            </AnimatePresence>
          </main>

          <OfflineIndicator />

          <ConfirmDialog
            open={confirmProjectDriveOverwrite}
            title="Update project folder in Google Drive?"
            description={
              currentProject
                ? `Re-upload all ${currentProject.clips.length} clips (.mp4 + .srt) and project notes inside FrameCut / ${currentProject.title}? Existing files with the same names will be updated.`
                : ''
            }
            confirmLabel="Update in Drive"
            tone="primary"
            loading={syncingProjectDrive}
            onConfirm={executeProjectDriveBackup}
            onCancel={() => setConfirmProjectDriveOverwrite(false)}
          />
        </div>
      </MotionConfig>
    </ErrorBoundary>
  );
}
