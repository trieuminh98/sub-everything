# Sub Everything — High-ROI Ideas Plan (v1.5 / v2.0)

Captured 2026-12-14 after reviewing local video knowledge-graph patterns (`everylocalai.com/guide/ai-search-knowledge-base`) and filtering strictly for Chrome MV3 extension ROI.

## Prioritized Ideas

### 1. In-Video Transcript Search + Jump-to-Timestamp *(v1.5 candidate — ~0.5d)*
- **What:** Lightweight search box inside the HUD/drawer over already-loaded `textTracks` / segmented VTT cues in memory (substring match + highlight + click to jump `video.currentTime`).
- **Why:** Solves the biggest pain point on 30–60m technical tutorials ("where did they mention X?") with **0 KB model weight, 0 backend, 0 MV3 CSP impact**.

### 2. 1-Click Export Markdown / Obsidian *(v2.0 Pro — ~0.5d)*
- **What:** Merge fragmented subtitle cues into sentence-boundary paragraphs (~600–900 chars, optional source-only or bilingual) with YAML frontmatter (`title`, `url`, `video_id`, `captured_at`) and deep-link timestamps (`?t=<seconds>` on YouTube). Copy to clipboard or download `.md`.
- **Why:** Bridges live watching directly into Obsidian + `codebase-kb` hybrid search without building a separate vector DB inside the extension.
- **Guardrail:** Always extract YouTube IDs via `[A-Za-z0-9_-]{11}` (never `split("_")[0]`, which breaks IDs containing `_`).

### 3. Deterministic Custom Glossary / Term Lock *(v2.0 Pro — ~1d)*
- **What:** User-defined glossary/alias map (`Next.js`, `RSC`, `ComfyUI`, `quantization`, proper nouns) applied deterministically before/after translation and export.
- **Why:** Prevents Chrome `Translator` API / `Gemini Nano` from mistranslating technical terms without extra model compute.

## Explicit Non-Goals (Negative ROI for MV3)
- Do **not** embed LanceDB, SQLite FTS5, MiniLM embeddings, or a multi-video force-graph viewer inside the Chrome extension. Multi-video indexing belongs downstream in Obsidian / `codebase-kb`.
