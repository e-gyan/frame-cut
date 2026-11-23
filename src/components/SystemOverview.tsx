import React from 'react';

const LAYERS = [
  {
    step: '01. Multi-Source Ingest',
    detail:
      'Streams uploaded files to disk via Multer, downloads direct media URLs with byte caps, or extracts YouTube metadata and caption tracks.',
  },
  {
    step: '02. Producer Intelligence',
    detail:
      'Evaluates video frames, audio, or transcripts with Gemini using strict JSON schemas to pick segments under 5 minutes and name each clip from its content.',
  },
  {
    step: '03. Bounded Media Render',
    detail:
      'Slices H.264/AAC MP4 segments with FFmpeg using bounded concurrency, smart aspect-ratio framing (9:16, 1:1, 16:9), JPEG thumbnails, and SRT captions.',
  },
  {
    step: '04. Social Distribution',
    detail:
      'Delivers HTTP 206 Range streams for scrubbing, editable per-network captions, MP4/SRT exports, and direct network share intents.',
  },
];

export const SystemOverview: React.FC = () => {
  return (
    <div className="max-w-5xl mx-auto py-10 px-6 space-y-8">
      <div className="max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          System Architecture
        </h1>
        <p className="text-sm text-slate-600 mt-2 leading-relaxed">
          FrameCut separates media ingestion, AI segmentation, FFmpeg transcoding, and repository storage into independent layers designed to scale horizontally.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {LAYERS.map((layer) => (
          <div
            key={layer.step}
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-2"
          >
            <h2 className="text-base font-semibold text-slate-900">{layer.step}</h2>
            <p className="text-sm text-slate-600 leading-relaxed">{layer.detail}</p>
          </div>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">
          Scalability & Production Path
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 text-sm text-slate-600">
          <div>
            <p className="font-medium text-slate-900 mb-1">Storage Adapter</p>
            <p className="leading-relaxed">
              Repository methods isolate persistence so local JSON storage can swap cleanly to PostgreSQL or Firestore.
            </p>
          </div>
          <div>
            <p className="font-medium text-slate-900 mb-1">Event-Driven Jobs</p>
            <p className="leading-relaxed">
              Server-Sent Events stream real-time pipeline stages today and map directly to distributed worker queues.
            </p>
          </div>
          <div>
            <p className="font-medium text-slate-900 mb-1">Hard 5-Minute Guardrail</p>
            <p className="leading-relaxed">
              The 300-second maximum clip cap is enforced in client controls, AI schema rules, API validation, and FFmpeg arguments.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
