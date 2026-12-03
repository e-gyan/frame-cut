# FrameCut — Intelligent Video Clipping & Social Distribution Studio (PWA)

FrameCut is an installable Progressive Web App (PWA) and full-stack media studio that transforms long-form videos, video URLs, and transcripts into focused, content-named clips under 5 minutes — with synced segment transcripts, fast-track clip discovery, on-demand clip expansion, and high-quality `.mp4` exports with embedded `.srt` subtitles ready for WhatsApp and social networks.

---

## 1. System Architecture

FrameCut uses a modular full-stack TypeScript architecture separating PWA frontend presentation, API routing, fast-track AI intelligence, FFmpeg media transcoding, and repository persistence.

```
┌──────────────────────────────┐      HTTP / SSE       ┌────────────────────────────────┐
│  React 19 + Vite PWA Client  │ ◄───────────────────► │   Express API (server.ts)      │
│  - Service Worker (Workbox)  │                       │  - /api/projects/*             │
│  - IngestPanel & Studio UI   │                       │  - /api/projects/:id/clips/more│
│  - Trim + Live Transcript    │                       │  - /api/media/* (Range 206, HQ)│
│  - WhatsApp HQ Share Panel   │                       └──────────────┬─────────────────┘
└──────────────────────────────┘                                      │
                                                       ┌──────────────▼─────────────────┐
                                                       │   JobOrchestrator Pipeline     │
                                                       │  (SSE + Bounded Concurrency 3) │
                                                       └──────┬───────────────┬─────────┘
                                                              │               │
                                        ┌─────────────────────▼──┐    ┌───────▼────────────────┐
                                        │  Fast-Track AI Engine  │    │  FFmpeg Media Engine   │
                                        │  (@google/genai)       │    │  - ffprobe metadata    │
                                        │  - ThinkingLevel.MEDIUM│    │  - ultrafast preview   │
                                        │  - Transcript-first YT │    │  - HQ CRF 18 MP4 +     │
                                        │  - Dynamic Trim Sync   │    │    libass + mov_text   │
                                        │  - Add-More-Clips API  │    │    embedded SRT        │
                                        └────────────────────────┘    └────────────────────────┘
                                                              │               │
                                                       ┌──────▼───────────────▼─────────┐
                                                       │  ProjectStore + Disk Storage   │
                                                       │  - Atomic db.json + mutex      │
                                                       │  - storage/sources|clips       │
                                                       └────────────────────────────────┘
```

### Core Capabilities
1. **Strict 5-Minute Clip Guardrail**: Enforced across UI presets, trim validation, AI schema constraints, REST validation, and FFmpeg encoding (`MAX_CLIP_DURATION_SECONDS = 300`).
2. **Fast-Track Analysis & Naming**: Parallel YouTube oEmbed + watch-page inspection with timeouts, transcript-first Gemini analysis (`ThinkingLevel.MEDIUM`), 800ms Gemini Files API polling, and parallel FFmpeg slicing.
3. **Dynamic Trim-to-Transcript Sync**: Adjusting and saving any clip's start or end time immediately re-slices the project's full structured transcript (or runs a fast targeted Gemini window sync) and invalidates cached HQ exports so subtitles stay exact.
4. **Clean High-Quality `.mp4` with Soft-Embedded `.srt` (`mov_text`)**: Backend renders high-quality H.264 High (`CRF 18`) + AAC `192k` `.mp4` files with **zero captions burned onto video frames**, muxing the `.srt` captions as a selectable default `mov_text` subtitle stream (`-c:s mov_text -disposition:s:0 default`) so standard video players pick them up automatically (plus standalone `.srt` files in Bulk ZIP exports).
5. **Instant On-Demand Clip Expansion**: Users can request `+1`, `+2`, `+3` new non-overlapping clips (with optional topic focus) or clip a custom timestamp range directly inside the Studio without re-ingesting the source video.
6. **Full YouTube Channels Hub**: Search and save YouTube channels, browse their full catalog grouped into **Videos**, **Live**, and **Playlists** tabs with continuation pagination and inline playlist drill-down, and send videos straight to clip generation.
7. **Creator Studio (Direct YouTube Publishing)**: Connect your own Google/YouTube account via client-side Firebase Google Sign-In (in-memory OAuth token only), view your live channel profile and playlists, optionally quick-trim any generated clip or direct video upload, and publish clean `.mp4` videos with native `.srt` closed captions and playlist assignment directly to YouTube Creator Studio.
8. **Firebase Cloud Records & Google Drive Archive**: Sign in once with your Google account to sync projects, clip metadata, saved channels, and publish history across devices via Firestore (`users/{userId}/*`), and back up clean `.mp4` + `.srt` files + `project-notes.txt` directly into organized `FrameCut / <Project Title>` folders in Google Drive.
9. **Interactive Pipeline Controls & Lossless Rate-Limit Recovery**: Choose any combination of clip preferences without forced pre-selections, **Pause**, **Continue**, or **Stop** active generation at any point, and resume cleanly from the last completed checkpoint if an API rate limit or error occurs without losing your source file, URL, transcript, or preferences.
10. **Installable PWA**: Configured via `vite-plugin-pwa` with Web App Manifest, Workbox font/asset caching, 192px/512px/maskable/Apple touch PNG icons, in-app `PWAInstallButton` (Chromium + iOS Safari guide), and `OfflineIndicator`.

---

## 2. API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Service health check and clip cap metadata |
| `POST` | `/api/auth/verify` | Verify in-memory Google OAuth access token TTL and least-privilege scopes on the backend |
| `GET` | `/api/projects` | List all saved projects sorted by creation date |
| `GET` | `/api/projects/:id` | Retrieve a single project and its clips |
| `GET` | `/api/projects/:id/events` | SSE stream of real-time pipeline progress |
| `POST` | `/api/projects/upload` | Upload multipart video/audio file and start fast-track pipeline |
| `POST` | `/api/projects/url` | Submit YouTube, direct MP4, or web URL to pipeline |
| `POST` | `/api/projects/transcript` | Submit timestamped transcript or notes to pipeline |
| `POST` | `/api/projects/:id/clips/more` | Instantly generate additional non-overlapping clips or custom time-range clip |
| `POST` | `/api/projects/:id/clips/:clipId/sentiment` | Analyze & cache moment-level emotional intensity and engagement probability for a clip |
| `PATCH` | `/api/projects/:id/clips/:clipId` | Update title, trim bounds (`<= 300s`), framing, or copy; auto-syncs segment transcript |
| `DELETE` | `/api/projects/:id` | Delete project and remove associated disk artifacts |
| `GET` | `/api/media/clips/:clipId/stream` | Stream rendered MP4 with HTTP 206 Range support |
| `GET` | `/api/media/clips/:clipId/download` | Download preview MP4 clip |
| `GET` | `/api/media/clips/:clipId/download-hq` | Download High-Quality clean MP4 with soft-embedded `mov_text` SRT track (optional `?burn=true`) |
| `POST` | `/api/media/clips/:clipId/whatsapp-package` | Prepare HQ clean MP4 (soft-embedded SRT) and return WhatsApp caption, hashtags, and download URL |
| `POST` | `/api/media/clips/bulk-zip` | Stream a ZIP archive containing clean `.mp4` (soft-embedded SRT) and standalone `.srt` pairs for selected clips |
| `GET` | `/api/media/clips/:clipId/captions.srt` | Download SubRip (`.srt`) captions for the clip |
| `GET` | `/api/media/clips/:clipId/thumbnail` | Serve clip JPEG preview frame |
| `GET` | `/api/channels` | List saved YouTube channels |
| `GET` | `/api/channels/search?q=` | Search public YouTube channels by name, `@handle`, or URL |
| `POST` | `/api/channels` | Save/subscribe a YouTube channel |
| `DELETE` | `/api/channels/:channelId` | Remove a saved YouTube channel |
| `GET` | `/api/channels/:channelId/content` | Paginated channel content grouped by `?tab=videos\|live\|playlists` using YouTube continuation tokens |
| `GET` | `/api/channels/playlists/:playlistId/videos` | Paginated video list inside any YouTube channel playlist |
| `GET` | `/api/channels/:channelId/videos` | Fetch initial page of videos from a YouTube channel |
| `POST` | `/api/projects/:id/pause` | Pause an active clip generation pipeline safely |
| `POST` | `/api/projects/:id/resume` | Continue a paused pipeline immediately |
| `POST` | `/api/projects/:id/stop` | Stop active generation while preserving source, URL, transcript, and options |
| `POST` | `/api/projects/:id/retry` | Resume an interrupted or rate-limited project directly from its last completed checkpoint |
| `POST` | `/api/drive/sync-clip` | Upload a clip's clean `.mp4` (soft-embedded SRT) and `.srt` to `Google Drive / FrameCut / <Project Title>` |
| `POST` | `/api/drive/sync-project` | Back up all or selected project clips (`.mp4` + `.srt`) and `project-notes.txt` to `Google Drive / FrameCut / <Project Title>` |
| `GET` | `/api/creator/history` | List persisted YouTube Creator Studio publish records |
| `GET` | `/api/creator/account` | Load authenticated creator's YouTube channel profile and playlists (`Authorization: Bearer <token>`) |
| `POST` | `/api/creator/publish/clip` | Stream a generated clip (with optional quick trim) + native `.srt` captions to YouTube Data API v3 |
| `POST` | `/api/creator/publish/upload` | Upload a local video file + optional `.srt` captions and quick trim directly to YouTube Data API v3 |

---

## 3. Environment & Running Locally

### Prerequisites
- Node.js `>= 22.x`
- `ffmpeg` (with `libass` / `mov_text`) and `ffprobe` on `PATH`
- `GEMINI_API_KEY` configured in environment or AI Studio Secrets

### Commands
```bash
npm install
npm run dev      # Starts Express + Vite PWA dev server on port 3000
npm run lint     # Runs TypeScript type-checking (tsc --noEmit)
npm run build    # Builds production PWA bundle + service worker into dist/
npm start        # Runs production Express server serving dist/
```

---

## 4. File-by-File GitHub Commit Summary

| File | Change Summary |
| :--- | :--- |
| `.gitignore` | Anchored runtime artifact ignore rule to `/storage/` so nested source paths are never stripped. |
| `server/repositories/projectRepository.ts` | Relocated atomic JSON-backed `ProjectStore` repository (with async write mutex) out of `server/storage/` to prevent gitignore collisions. |
| `shared/types.ts` | Added Creator Studio domain contracts (`CreatorChannelProfile`, `CreatorPlaylistOption`, `CreatorPublishRecord`, `CreatorAccountOverview`, `CreatorPublishClipRequest`, `YouTubePrivacyStatus`). |
| `server/config/constants.ts` | Added `PUBLISH_HISTORY_FILE_PATH` for atomic YouTube publish ledger persistence. |
| `server/repositories/publishRepository.ts` | Created atomic JSON-backed `publishStore` repository for tracking uploaded YouTube videos. |
| `server/routes/creator.ts` | Added `/api/creator/history`, `/api/creator/account`, `/api/creator/publish/clip`, and `/api/creator/publish/upload` Bearer-authenticated routes. |
| `server.ts` | Initialized `publishStore` and mounted `/api/creator` routes alongside `/api/projects`, `/api/media`, and `/api/channels`. |
| `src/services/api.ts` | Added `ApiRequestError` and Creator Studio API helpers (`getCreatorHistory`, `getCreatorAccount`, `publishClipToYouTube`, `publishLocalVideoToYouTube`). |
| `server/services/mediaProcessor.ts` | Replaced deprecated YouTube `ANDROID` Innertube client with multi-client `ANDROID_VR` adaptive HD H.264+AAC (dual-input FFmpeg), progressive MP4, and `IOS` HLS fallback; bumped clean soft-SRT cache key to `-clean-v2.mp4`. |
| `server/routes/media.ts` | Exported `ensureHighQualitySubtitledFile`, updated clean cache suffix to `-clean-v2.mp4` / `-hq-burned-v2.mp4` to auto-invalidate legacy fallback exports, and added HQ stream fallback on `/api/media/clips/:clipId/stream`. |
| `server/services/youtubeCreator.ts` | Enhanced YouTube Data API v3 channel discovery (`maxResults=50`), resumable MP4/SRT publishing, and structured Google API error diagnostics (`SERVICE_DISABLED`, `insufficientPermissions` via `tokeninfo`, `youtubeSignupRequired`, Brand Account guidance). |
| `src/services/googleAuth.ts` | Configured Firebase Google Sign-In (`youtube.upload`, `youtube.force-ssl`, in-memory token cache) with `prompt: 'select_account consent'` and `include_granted_scopes: 'true'` so YouTube Brand Accounts get the channel picker and explicit permission checkboxes. |
| `src/components/CreatorStudio.tsx` | Fixed false "No YouTube channel found" fallback on API errors with actionable Enable API / Reconnect / Select Channel Account flows; grouped Generated Clips by source video title with search, sort, status & format filters; auto-inserted full message source link into Description & Hashtags with editable link field; polished mobile layout. |
| `src/index.css` | Added `overflow-x: clip` on `html` and `body` to prevent horizontal overflow on narrow mobile screens while preserving sticky positioning. |
| `src/components/Header.tsx` | Added compact 2-row responsive mobile navigation (`< md`) with full-width 4-tab strip while preserving desktop 3-zone header (`md+`). |
| `src/components/PWAInstallButton.tsx` | Compacted mobile button padding and label (`Install`) to keep narrow phone headers balanced. |
| `src/components/IngestPanel.tsx` | Made source switcher a full-width 3-column bar on mobile, enabled clip-count wrapping, and expanded primary Generate Clips CTA to full width on mobile. |
| `src/App.tsx` | Tightened mobile Studio padding, enabled 2-line project title wrapping on small screens, and ordered `VideoMonitor` first on mobile viewports. |
| `src/components/VideoMonitor.tsx` | Tuned mobile viewport min-height, wrapping timeline header, and full-width mobile Save Trim & Sync CTA. |
| `src/components/ClipList.tsx` | Bounded mobile clip list scroll height (`max-h-[340px]`) and tightened mobile card spacing. |
| `src/components/SocialSharePanel.tsx` | Added mobile-friendly 2-column secondary export grid and wrapping metadata headers. |
| `src/components/ProjectLibrary.tsx` | Reduced mobile nested clip indentation, tightened page margins, and made bulk Download ZIP button full-width on mobile. |
| `src/components/ChannelsHub.tsx` | Bounded Saved Channels mobile height, expanded filter input to full width on mobile, and converted `Videos | Live | Playlists` switcher to a 3-column mobile grid. |
| `src/components/PipelineProgress.tsx` | Added mobile outer margins, tighter padding, and wrapping error footer layout. |
| `shared/types.ts` | Added `ClipSentimentTone`, `ClipSentimentMetric`, `ClipSentimentMoment`, and `ClipSentimentAnalysis` contracts and cached `sentimentAnalysis` on `VideoClip`. |
| `server/services/videoIntelligence.ts` | Added `analyzeClipSentimentWithGemini` using `gemini-4-hydrogen` (`ThinkingLevel.LOW`) and structured JSON schema to score moment-level emotional intensity and engagement probability. |
| `server/routes/projects.ts` | Added `POST /api/projects/:id/clips/:clipId/sentiment` with persistent caching and automatic invalidation when clip trim timing changes. |
| `src/services/api.ts` | Added `analyzeClipSentiment` frontend API helper. |
| `src/components/VideoMonitor.tsx` | Added Sentiment toggle, Emotional Intensity / Engagement metric switcher, interactive clip highlight timeline with curve & player seek, one-click Set Trim to moment, and synced transcript highlights. |
| `README.md` | Documented clip sentiment endpoint and per-file GitHub commit summary. |
| `firebase-blueprint.json` | Defined Firestore data blueprint for owner-scoped `users`, `projects`, `channels`, and `publishes` collections. |
| `firestore.rules` | Authored and deployed ESLint-validated Firestore security rules enforcing verified owner-only access, bounded payloads, server timestamps, and immutable ownership. |
| `eslint.config.mjs` | Added ESLint flat config with `@firebase/eslint-plugin-security-rules` for continuous Firestore rules validation. |
| `security_spec.md` | Documented Firestore security invariants and Dirty Dozen attack test matrix. |
| `firestore.rules.test.ts` | Added Phase 0 security rules test case specification. |
| `shared/types.ts` | Added `paused` and `stopped` pipeline stages, checkpoint & rate-limit tracking, optional user preferences, `IngestDraft`, and Google Drive sync contracts. |
| `server/config/constants.ts` | Increased `MAX_FFMPEG_CONCURRENCY` to `4` for faster parallel clip rendering. |
| `server/services/videoIntelligence.ts` | Made Gemini clip discovery strictly honor user-selected preferences while auto-adapting unselected options, trimming social copy JSON to chosen networks for faster generation. |
| `server/pipeline/jobOrchestrator.ts` | Added instant pause, continue, stop, and checkpoint-based retry recovery (`lastCompletedStage`, `isRateLimited`) preserving source data, URLs, transcripts, and options. |
| `server/routes/projects.ts` | Kept optional preferences unselected when omitted, kept SSE open while paused, and exposed `/pause`, `/resume`, `/stop`, and `/retry` endpoints. |
| `server/services/googleDrive.ts` | Implemented Google Drive v3 resumable `.mp4` and multipart `.srt`/notes upload service organized under `FrameCut / <Project Title>`. |
| `server/routes/drive.ts` | Added Bearer-authenticated `/api/drive/sync-clip` and `/api/drive/sync-project` routes updating stored Drive folder and file links. |
| `server.ts` | Mounted `/api/drive` router alongside existing API routers. |
| `src/services/firebase.ts` | Initialized shared Firebase App, Auth, and named Firestore database with connection check and structured `handleFirestoreError`. |
| `src/services/googleAuth.ts` | Unified Google Sign-In across Firebase, Google Drive (`drive.file`), and YouTube Studio scopes with in-memory OAuth token management and reactive auth subscriptions. |
| `src/services/firestoreSync.ts` | Added real-time Firestore cloud sync for user profiles, projects, saved channels, and YouTube publish history across devices. |
| `src/services/api.ts` | Added `pauseProject`, `resumeProject`, `stopProject`, `retryProject`, `syncClipToDrive`, and `syncProjectToDrive` client methods. |
| `src/components/ErrorBoundary.tsx` | Added React error boundary for resilient Firestore and runtime error presentation. |
| `src/components/ConfirmDialog.tsx` | Built swift, accessible in-app confirmation modal for delete notifications and Google Drive overwrite confirmations. |
| `src/components/Header.tsx` | Added unified Google Sign-In button and synced account popover menu with responsive interactions. |
| `src/components/IngestPanel.tsx` | Removed forced pre-selections on Max clip length, Framing, Editorial tone, and Target networks; added lossless draft hydration for retries. |
| `src/components/PipelineProgress.tsx` | Added swift Pause, Continue, Stop, Continue from Here (checkpoint resume), and Edit Options & Start Over controls. |
| `src/components/SocialSharePanel.tsx` | Added Google Drive `.mp4 + .srt` clip backup with overwrite confirmation and direct Drive folder/file links. |
| `src/components/ProjectLibrary.tsx` | Added Delete confirmation modal, per-project & bulk Google Drive backup into `FrameCut / <Project Title>`, and cloud-synced library badges. |
| `src/components/ChannelsHub.tsx` | Added Remove Channel confirmation modal and Firestore cross-device channel sync. |
| `src/components/CreatorStudio.tsx` | Updated YouTube API enable URL dynamically from Firebase config and synced YouTube publish history with Firestore. |
| `src/App.tsx` | Wrapped root in `ErrorBoundary`, wired unified Google Auth + Firestore real-time project sync, lossless draft/checkpoint recovery, and Studio-level Drive folder backup. |
| `vite.config.ts` | Raised `workbox.maximumFileSizeToCacheInBytes` to 5 MiB so PWA precaching succeeds with the Firebase Firestore SDK included. |
| `src/App.tsx` | Guarded `handleProjectUpdated` and all project list state updaters against undefined or malformed project records so `Array.some`/`map` never dereference `undefined.id`. |
| `src/services/api.ts` | Hardened `parseJsonResponse`, `listProjects`, and `getProject` to reject non-JSON `2xx` responses cleanly instead of silently returning `{}` with `project: undefined`. |
| `server/services/googleAuthGuard.ts` | Added centralized backend Google OAuth token verification (`tokeninfo` with 60s SHA-256 keyed cache), least-privilege scope enforcement, failure circuit breaker, and unified policy error classification. |
| `server/routes/auth.ts` | Added `POST /api/auth/verify` endpoint for safe backend OAuth token expiry and scope checks without triggering restricted API errors. |
| `server.ts` | Mounted `/api/auth` router alongside existing API routers. |
| `server/routes/drive.ts` | Enforced backend `drive.file` scope & expiry pre-flight checks and auth-failure cache invalidation before Google Drive mutations. |
| `server/routes/creator.ts` | Enforced backend YouTube read/publish scope & expiry pre-flight checks and auth-failure circuit breaker before YouTube Data API v3 calls. |
| `server/services/youtubeCreator.ts` | Delegated YouTube API error parsing to unified `classifyGoogleUpstreamError` for policy-aligned recovery guidance. |
| `server/services/googleDrive.ts` | Delegated Google Drive API error parsing to unified `classifyGoogleUpstreamError`. |
| `server/services/mediaProcessor.ts` | Added 10-minute per-video `LOGIN_REQUIRED` / anti-bot cooldown cache to halt further stream probes immediately and respect YouTube ToS. |
| `server/services/geminiClient.ts` | Centralized `LATEST_FAST_GEMINI_MODEL` (`gemini-4-hydrogen`) and added `streamGenerateJson` (`generateContentStream` + `ThinkingLevel.LOW`) with live chunk hooks and mid-stream Stop abort. |
| `server/services/videoIntelligence.ts` | Upgraded all 6 Gemini generation flows to live streaming `gemini-4-hydrogen` at `ThinkingLevel.LOW`, tightened Files API polling, and added real-time clip title progress tracking. |
| `server/pipeline/jobOrchestrator.ts` | Wired live streaming clip-discovery updates into SSE pipeline progress and enabled immediate mid-stream cancellation when the user clicks Stop. |
| `src/services/googleAuth.ts` | Switched to incremental least-privilege Google authorization (`basic` for sign-in, `drive` for Drive backup, `youtube` for Creator Studio) with token TTL tracking and backend scope sync. |
| `src/App.tsx` | Surfaced clear dismissible sign-in notices instead of silently swallowing sign-in errors and used basic identity scope for header sign-in. |
| `src/components/CreatorStudio.tsx` | Scoped Creator Studio auth listener strictly to YouTube permissions and reserved `forceConsent` for explicit Reconnect / channel switching. |
| `server/services/googleAuthGuard.ts` | Added `extractGoogleAccessToken` reading `X-Google-Access-Token` first (with `Authorization: Bearer` fallback) so Cloud Run reverse proxy never intercepts user OAuth tokens with a bare 403. |
| `server/routes/auth.ts` | Switched `/api/auth/verify` to shared `extractGoogleAccessToken`. |
| `server/routes/creator.ts` | Switched Creator Studio routes to shared `extractGoogleAccessToken` to resolve proxy 403 failures. |
| `server/routes/drive.ts` | Switched Google Drive routes to shared `extractGoogleAccessToken` to resolve proxy 403 failures. |
| `src/services/api.ts` | Updated Creator Studio and Google Drive client calls to pass `X-Google-Access-Token` instead of `Authorization: Bearer`. |
| `src/services/googleAuth.ts` | Updated `/api/auth/verify` client call to send `X-Google-Access-Token`. |
| `src/components/ProjectLibrary.tsx` | Redesigned mobile project rows, metadata wrapping, 2-column bulk action buttons, dedicated mobile project action bar, and stacked expanded clip rows so titles and details display cleanly on narrow screens. |
| `firestore.rules` | Split `get` and `list` rules on user subcollections (`projects`, `channels`, `publishes`) and guarded `resource == null` on owner `get` and `delete` operations so creating new records or deleting local-only records never fails with `Missing or insufficient permissions`. |
| `src/services/firestoreSync.ts` | Validated user and document IDs against the Firestore rule pattern (`^[a-zA-Z0-9_-]{1,128}$`) before executing cloud save or delete requests. |
| `shared/types.ts` | Added `PipelineProgressMeta` (live ETA, elapsed start timestamps, discovered clip titles, render counts) on `VideoProject`/`PipelineEvent` and `youtubeClipUrl` on `WhatsAppExportPackage`. |
| `src/utils/youtube.ts` | Added YouTube video ID resolver and exact-cut URL builders (`start–end` bounded embed link and `youtu.be/?t=` start-time link). |
| `server/config/constants.ts` | Raised `MAX_FFMPEG_CONCURRENCY` to `6` for faster parallel clip slicing. |
| `server/services/urlInspector.ts` | Tightened YouTube oEmbed, watch-page, and caption fetch timeouts to accelerate URL ingestion. |
| `server/services/videoIntelligence.ts` | Elevated user focus scope (`focusPrompt`) to top editorial priority, introduced lean `CLIP_PLAN_FAST_SCHEMA` when local transcripts exist, and streamlined auto social copy to cut output tokens and speed up generation. |
| `server/services/mediaProcessor.ts` | Added multi-threaded `fastdecode` preview encoding (`-threads 0 -tune fastdecode -crf 24`) and skipped redundant 16:9 preview rescaling. |
| `server/pipeline/jobOrchestrator.ts` | Added dynamic ETA calculation, live streaming clip title tracking, and per-clip FFmpeg render velocity telemetry across all pipeline SSE updates. |
| `server/routes/media.ts` | Included exact `start–end` YouTube clip link in WhatsApp export packages for YouTube-sourced projects. |
| `src/components/IngestPanel.tsx` | Added a prominent pre-generation "What do you want from this video?" scoping textarea with optional quick-focus chips directly beneath the source input. |
| `src/components/PipelineProgress.tsx` | Upgraded generation progress view with a smooth live time-left countdown, elapsed timer, progressive step cards, active scope banner, and real-time discovered clips feed. |
| `src/components/SocialSharePanel.tsx` | Added dedicated YouTube cut link sharing panel (exact `start–end` cut vs YouTube app start-time link, one-click Copy/Open, instant WhatsApp link share) and routed social share links to the exact cut URL. |
| `src/components/ClipList.tsx` | Added one-click Copy exact YouTube cut link button directly on each YouTube clip row. |
| `src/App.tsx` | Preserved `pipelineMeta` on SSE updates, displayed active clip scope in the Studio header, and passed YouTube video ID to `ClipList`. |
| `shared/types.ts` | Added `GenerationUsageStats` interface and optional `generationStats` field on `VideoProject` to record model, thinking level, API call count, latency, total tokens, and per-clip averages. |
| `server/services/geminiClient.ts` | Set `DEFAULT_CLIP_THINKING_LEVEL` to `ThinkingLevel.MEDIUM` on `gemini-4-hydrogen` and instrumented `streamGenerateJson` to capture exact duration and token usage metadata (`prompt`, `thinking`, `output`, `total`). |
| `server/services/videoIntelligence.ts` | Switched all Gemini generation flows to `ThinkingLevel.MEDIUM`, aggregated `GenerationUsageStats` per generation pass, and removed unused `ThinkingLevel` import. |
| `server/pipeline/jobOrchestrator.ts` | Persisted `generationStats` onto `VideoProject` across upload, URL, and transcript generation pipelines. |
| `server/routes/projects.ts` | Captured and persisted `generationStats` returned from on-demand `POST /:id/clips/more` clip expansion calls. |
| `src/App.tsx` | Added a minimalist post-generation model usage bar with expandable input/thinking/output token and per-clip average breakdown in the Studio view. |
| `shared/types.ts` | Added `GeminiModelId`, `GeminiThinkingLevel`, `GEMINI_MODEL_OPTIONS` (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`), `resolveCompatibleThinkingLevel`, and optional `geminiModel`/`thinkingLevel` fields on `ClipPreferences`. |
| `server/services/geminiClient.ts` | Updated `streamGenerateJson` to accept validated per-request `model` and `thinkingLevel` overrides, mapping all 5 SDK thinking levels safely per model. |
| `server/routes/projects.ts` | Sanitized and validated `geminiModel` and model-compatible `thinkingLevel` inside `sanitizePreferences` across upload, URL, and transcript endpoints. |
| `server/services/videoIntelligence.ts` | Threaded user-selected `geminiModel` and `thinkingLevel` from project preferences into all video, URL, transcript, trim-sync, clip-expansion, and sentiment calls. |
| `src/components/IngestPanel.tsx` | Added pre-generation AI Model (`Gemini 4 Flash`, `Gemini 3.1 Flash Lite`) and dynamic Thinking Level controls with automatic compatibility alignment before clicking Generate Clips. |
| `src/App.tsx` | Added `Minimal` thinking level label support to the Studio post-generation usage summary bar. |


