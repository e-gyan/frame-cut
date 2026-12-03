# FrameCut - Intelligent Video Clipping and Social Distribution Studio (PWA)

**Version:** `1.1.0`

FrameCut is an installable Progressive Web App (PWA) and full-stack media studio that turns long-form videos, video URLs, and transcripts into focused, content-named clips under 5 minutes. It combines AI clip discovery, synced transcripts, live pipeline controls, and high-quality `.mp4` exports with embedded `.srt` subtitles for WhatsApp, YouTube, and social platforms.

---

## 1. Features

- **Multi-Source Video Ingestion**: Upload local video or audio files (up to 500 MB), submit YouTube or direct media URLs, or paste timestamped transcripts.
- **AI Clip Discovery and Naming**: Choose between Gemini 4 Flash and Gemini 3.1 Flash Lite with compatible thinking levels, pre-generation focus prompts, and automatic content-based clip titles.
- **Strict 5-Minute Clip Guardrail**: Enforces a 5-second to 300-second clip duration (`MAX_CLIP_DURATION_SECONDS = 300`) across UI presets, trim bounds, AI schemas, REST validation, and FFmpeg exports.
- **Precision Trim and Live Transcript Sync**: Adjust any clip's start or end time in the Studio monitor to re-slice its transcript immediately and refresh cached exports.
- **Sentiment and Engagement Insights**: Inspect moment-level emotional intensity and engagement timelines, seek directly from highlights, and snap trim bounds to key moments in one click.
- **On-Demand Clip Expansion**: Generate 1 to 3 additional non-overlapping clips (with optional topic focus) or clip a custom timestamp range without re-ingesting the source video.
- **Clean High-Quality Exports and Captions**: Render H.264 (`CRF 18`) and AAC `192k` `.mp4` files with selectable soft-embedded `.srt` (`mov_text`) captions, optional burned-in subtitles, standalone `.srt` downloads, and bulk ZIP archives.
- **WhatsApp and Social Distribution**: Generate platform-specific captions, hashtags, exact YouTube cut links (`start-end`), and one-click WhatsApp share packages.
- **YouTube Channels Hub**: Search and save public YouTube channels, browse Videos, Live, and Playlists tabs with pagination and playlist drill-down, and send videos straight to clip generation.
- **Creator Studio (Direct YouTube Publishing)**: Connect a Google or YouTube account, inspect live channel profiles and playlists, quick-trim clips or local uploads, and publish clean `.mp4` videos with native `.srt` closed captions directly to YouTube.
- **Cloud Sync and Google Drive Archive**: Sync projects, saved channels, and publish history across devices via Firebase Firestore, and back up `.mp4`, `.srt`, and `project-notes.txt` into organized `FrameCut / <Project Title>` Drive folders.
- **Installable PWA**: Configured with `vite-plugin-pwa`, Workbox caching, app icons, in-app install prompts, offline status detection, and responsive mobile layouts.

---

## 2. Functionalities

- **Real-Time Pipeline Control and Recovery**: Stream live SSE generation status with elapsed timer, dynamic ETA, and discovered clip titles; pause, resume, stop, or retry from the last completed checkpoint without losing source media, URLs, transcripts, or preferences.
- **Flexible Clip Configuration**: Set optional clip count, max length, aspect framing (`9:16`, `1:1`, `16:9`), editorial tone, target social networks, focus scope, AI model, and thinking level; omitted options adapt automatically.
- **Parallel Media Processing**: Uses bounded FFmpeg concurrency (up to 6 parallel jobs), fast-decode preview encoding, HTTP 206 Range streaming, and automated JPEG thumbnails.
- **Incremental Least-Privilege Google Auth**: Uses in-memory Google OAuth tokens with incremental scopes (basic sign-in, Google Drive `drive.file`, and YouTube `youtube.upload` / `youtube.force-ssl`), backend token verification, and structured error recovery.
- **Project Library and Batch Actions**: Browse and manage saved projects, expand clip lists, export bulk ZIP bundles, back up clips or full projects to Google Drive, and protect destructive actions with in-app confirmation dialogs.
- **Post-Generation Usage Telemetry**: Review the model, thinking level, API call count, total latency, token breakdown (input, thinking, output), and per-clip averages directly in the Studio view.

---

## 3. System Architecture

FrameCut separates the React 19 PWA client, Express API routing, streaming Gemini AI engine, FFmpeg media processor, and atomic disk/cloud persistence.

```
┌──────────────────────────────┐      HTTP / SSE       ┌────────────────────────────────┐
│  React 19 + Vite PWA Client  │ ◄───────────────────► │   Express API (server.ts)      │
│  - Service Worker (Workbox)  │                       │  - /api/projects/*             │
│  - IngestPanel and Studio UI │                       │  - /api/projects/:id/clips/more│
│  - Trim + Live Transcript    │                       │  - /api/media/* (Range 206, HQ)│
│  - WhatsApp HQ Share Panel   │                       │  - /api/channels, /drive, /auth│
└──────────────────────────────┘                       └──────────────┬─────────────────┘
                                                                      │
                                                       ┌──────────────▼─────────────────┐
                                                       │   JobOrchestrator Pipeline     │
                                                       │  (SSE + Bounded Concurrency 6) │
                                                       └──────┬───────────────┬─────────┘
                                                              │               │
                                        ┌─────────────────────▼──┐    ┌───────▼────────────────┐
                                        │  Fast-Track AI Engine  │    │  FFmpeg Media Engine   │
                                        │  (@google/genai)       │    │  - ffprobe metadata    │
                                        │  - Streaming JSON      │    │  - fastdecode preview  │
                                        │  - Transcript-first YT │    │  - HQ CRF 18 MP4 +     │
                                        │  - Dynamic Trim Sync   │    │    libass + mov_text   │
                                        │  - Add-More-Clips API  │    │    embedded SRT        │
                                        └────────────────────────┘    └────────────────────────┘
                                                              │               │
                                                       ┌──────▼───────────────▼─────────┐
                                                       │  ProjectStore + Cloud Sync     │
                                                       │  - Atomic db.json + mutex      │
                                                       │  - Firestore + Google Drive    │
                                                       └────────────────────────────────┘
```

---

## 4. API Endpoints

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
| `POST` | `/api/projects/:id/clips/:clipId/sentiment` | Analyze and cache moment-level emotional intensity and engagement probability for a clip |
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
| `GET` | `/api/creator/account` | Load authenticated creator's YouTube channel profile and playlists (`X-Google-Access-Token`) |
| `POST` | `/api/creator/publish/clip` | Stream a generated clip (with optional quick trim) + native `.srt` captions to YouTube Data API v3 |
| `POST` | `/api/creator/publish/upload` | Upload a local video file + optional `.srt` captions and quick trim directly to YouTube Data API v3 |

---

## 5. Environment and Running Locally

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

## 6. Versioning

FrameCut follows Semantic Versioning (`MAJOR.MINOR.PATCH`) tracked in `package.json`:
- **MAJOR**: Breaking API or architecture changes
- **MINOR**: Backward-compatible features and workflow enhancements
- **PATCH**: Bug fixes, documentation updates, and minor refinements

---

## 7. File-by-File GitHub Commit Summary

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
| `src/components/CreatorStudio.tsx` | Fixed false "No YouTube channel found" fallback on API errors with actionable Enable API / Reconnect / Select Channel Account flows; grouped Generated Clips by source video title with search, sort, status and format filters; auto-inserted full message source link into Description and Hashtags with editable link field; polished mobile layout. |
| `src/index.css` | Added `overflow-x: clip` on `html` and `body` to prevent horizontal overflow on narrow mobile screens while preserving sticky positioning. |
| `src/components/Header.tsx` | Added compact 2-row responsive mobile navigation (`< md`) with full-width 4-tab strip while preserving desktop 3-zone header (`md+`). |
| `src/components/PWAInstallButton.tsx` | Compacted mobile button padding and label (`Install`) to keep narrow phone headers balanced. |
| `src/components/IngestPanel.tsx` | Made source switcher a full-width 3-column bar on mobile, enabled clip-count wrapping, and expanded primary Generate Clips CTA to full width on mobile. |
| `src/App.tsx` | Tightened mobile Studio padding, enabled 2-line project title wrapping on small screens, and ordered `VideoMonitor` first on mobile viewports. |
| `src/components/VideoMonitor.tsx` | Tuned mobile viewport min-height, wrapping timeline header, and full-width mobile Save Trim and Sync CTA. |
| `src/components/ClipList.tsx` | Bounded mobile clip list scroll height (`max-h-[340px]`) and tightened mobile card spacing. |
| `src/components/SocialSharePanel.tsx` | Added mobile-friendly 2-column secondary export grid and wrapping metadata headers. |
| `src/components/ProjectLibrary.tsx` | Reduced mobile nested clip indentation, tightened page margins, and made bulk Download ZIP button full-width on mobile. |
| `src/components/ChannelsHub.tsx` | Bounded Saved Channels mobile height, expanded filter input to full width on mobile, and converted `Videos | Live | Playlists` switcher to a 3-column mobile grid. |
| `src/components/PipelineProgress.tsx` | Added mobile outer margins, tighter padding, and wrapping error footer layout. |
| `shared/types.ts` | Added `ClipSentimentTone`, `ClipSentimentMetric`, `ClipSentimentMoment`, and `ClipSentimentAnalysis` contracts and cached `sentimentAnalysis` on `VideoClip`. |
| `server/services/videoIntelligence.ts` | Added `analyzeClipSentimentWithGemini` using `gemini-4-hydrogen` (`ThinkingLevel.LOW`) and structured JSON schema to score moment-level emotional intensity and engagement probability. |
| `server/routes/projects.ts` | Added `POST /api/projects/:id/clips/:clipId/sentiment` with persistent caching and automatic invalidation when clip trim timing changes. |
| `src/services/api.ts` | Added `analyzeClipSentiment` frontend API helper. |
| `src/components/VideoMonitor.tsx` | Added Sentiment toggle, Emotional Intensity / Engagement metric switcher, interactive clip highlight timeline with curve and player seek, one-click Set Trim to moment, and synced transcript highlights. |
| `README.md` | Documented clip sentiment endpoint and per-file GitHub commit summary. |
| `firebase-blueprint.json` | Defined Firestore data blueprint for owner-scoped `users`, `projects`, `channels`, and `publishes` collections. |
| `firestore.rules` | Authored and deployed ESLint-validated Firestore security rules enforcing verified owner-only access, bounded payloads, server timestamps, and immutable ownership. |
| `eslint.config.mjs` | Added ESLint flat config with `@firebase/eslint-plugin-security-rules` for continuous Firestore rules validation. |
| `security_spec.md` | Documented Firestore security invariants and Dirty Dozen attack test matrix. |
| `firestore.rules.test.ts` | Added Phase 0 security rules test case specification. |
| `shared/types.ts` | Added `paused` and `stopped` pipeline stages, checkpoint and rate-limit tracking, optional user preferences, `IngestDraft`, and Google Drive sync contracts. |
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
| `src/components/PipelineProgress.tsx` | Added swift Pause, Continue, Stop, Continue from Here (checkpoint resume), and Edit Options and Start Over controls. |
| `src/components/SocialSharePanel.tsx` | Added Google Drive `.mp4 + .srt` clip backup with overwrite confirmation and direct Drive folder/file links. |
| `src/components/ProjectLibrary.tsx` | Added Delete confirmation modal, per-project and bulk Google Drive backup into `FrameCut / <Project Title>`, and cloud-synced library badges. |
| `src/components/ChannelsHub.tsx` | Added Remove Channel confirmation modal and Firestore cross-device channel sync. |
| `src/components/CreatorStudio.tsx` | Updated YouTube API enable URL dynamically from Firebase config and synced YouTube publish history with Firestore. |
| `src/App.tsx` | Wrapped root in `ErrorBoundary`, wired unified Google Auth + Firestore real-time project sync, lossless draft/checkpoint recovery, and Studio-level Drive folder backup. |
| `vite.config.ts` | Raised `workbox.maximumFileSizeToCacheInBytes` to 5 MiB so PWA precaching succeeds with the Firebase Firestore SDK included. |
| `src/App.tsx` | Guarded `handleProjectUpdated` and all project list state updaters against undefined or malformed project records so `Array.some`/`map` never dereference `undefined.id`. |
| `src/services/api.ts` | Hardened `parseJsonResponse`, `listProjects`, and `getProject` to reject non-JSON `2xx` responses cleanly instead of silently returning `{}` with `project: undefined`. |
| `server/services/googleAuthGuard.ts` | Added centralized backend Google OAuth token verification (`tokeninfo` with 60s SHA-256 keyed cache), least-privilege scope enforcement, failure circuit breaker, and unified policy error classification. |
| `server/routes/auth.ts` | Added `POST /api/auth/verify` endpoint for safe backend OAuth token expiry and scope checks without triggering restricted API errors. |
| `server.ts` | Mounted `/api/auth` router alongside existing API routers. |
| `server/routes/drive.ts` | Enforced backend `drive.file` scope and expiry pre-flight checks and auth-failure cache invalidation before Google Drive mutations. |
| `server/routes/creator.ts` | Enforced backend YouTube read/publish scope and expiry pre-flight checks and auth-failure circuit breaker before YouTube Data API v3 calls. |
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
| `package.json` | Initialized Semantic Versioning at `1.0.0`. |
| `README.md` | Added concise Features, Functionalities, and Versioning sections; standardized writing style without ampersands or em-dashes. |
| `server/config/constants.ts` | Added `STORAGE_DIR` and `MAX_FFMPEG_CONCURRENCY` environment variable overrides for cloud deployment. |
| `package.json` | Bumped version to `1.1.0`, moved `tsx` to runtime dependencies, and updated `start` script for production. |
| `Dockerfile` | Added multi-stage Node 22 + FFmpeg production container build for Render deployment. |
| `.dockerignore` | Excluded local artifacts, git metadata, and environment files from Docker build context. |
| `render.yaml` | Added Render Blueprint defining Docker Web Service, `/api/health` check, 20 GB persistent disk at `/app/storage`, and environment variables. |


