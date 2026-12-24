# AGENTS.md — Stateless Hebrew (RTL) OMR Quiz Grader

## Core Product & Architectural Invariants

1. **100% Client-Side & Stateless**
   - ZERO backend servers, ZERO databases, ZERO external API calls at runtime.
   - All quiz metadata (`title`, `version`, `answerKey`, optional `quizUrl`) travels exclusively inside the printed sheet's QR code.
   - App must work offline once installed as a PWA and deploy statically to GitHub Pages (`base: './'`).

2. **Classical OMR Only — ZERO AI/ML/LLM/VLM**
   - NEVER call any AI/LLM/VLM API, cloud vision API, or ML inference model for image decoding or bubble detection.
   - Use ONLY **OpenCV.js** (fiducial detection, perspective warp, grayscale bubble sampling) and **jsQR** (QR decoding).

3. **Single Source of Truth Geometry (`src/shared/sheetLayout.ts`)**
   - `src/shared/sheetLayout.ts` is the ONLY place where A4 dimensions, corner fiducial positions, QR bounding box, and bubble coordinates are defined.
   - Normalized `[0..1] × [0..1]` coordinates are anchored to the **centers of the 4 corner fiducials**.
   - Both the printable A4 SVG (`src/generator/PrintableSheet.tsx`) and the OMR/overlay modules (`src/omr/*`, `src/scanner/OverlayCanvas.tsx`) MUST derive every coordinate from `src/shared/sheetLayout.ts`. Never duplicate magic coordinate constants.
   - **Pure white bubble interiors**: Keep option letters (`א, ב, ג, ד`) ONLY in the column header row (`y = 79.0 mm` page / `y = 63.0 mm` frame) and NEVER draw letters inside the bubble circles, so every empty bubble interior is 100% pure `#FFFFFF`. Never add background shading behind bubble rows.

4. **Hebrew RTL First**
   - HTML root uses `<html lang="he" dir="rtl">`.
   - All user-facing labels, buttons, validation messages, and manual-review flags (e.g., `"שאלה 3 לבדיקה ידנית"`) must be natural Hebrew.
   - Bubble columns read RTL: Column 0 (Q1–Q15) on the right, Column 1 (Q16–Q30) on the left; within each row, question number is on the right followed leftward by `א`, `ב`, `ג`, `ד`.
   - External quiz URLs decoded from QR codes MUST be validated to `http:` or `https:` before rendering clickable links (prevent `javascript:` XSS).

5. **QR Obfuscation & Smart Google URL Compaction (`src/shared/qrCodec.ts`)**
   - QR code is `38 × 38 mm`, Error Correction Level `M`, encoding `GR1:` + Base45(AES-128-GCM(flag + JSON `{t, v, k, u?}`)).
   - Never print plain-text answers or readable JSON in the QR code.
   - Before encrypting `u`, automatically compact standard Google Drive, Docs, Slides, and Sheets URL prefixes (e.g., `gd:<id>`, `gdf:<id>`, `gdoc:<id>`, `gslides:<id>`, `gsheets:<id>`) and expand them back to canonical `https://` URLs on decode so Drive links keep QR density compact. Leave URLs with special parameters (e.g., `resourcekey`, fragments) untouched so nothing is lost.

6. **OpenCV.js Memory Hygiene**
   - Every `cv.Mat` / `cv.MatVector` created in `src/omr/*` MUST be explicitly freed with `.delete()` inside `try { ... } finally { ... }` blocks so repeated scans never leak WASM heap memory.
   - Never commit `public/vendor/opencv.js` to git; copy it from `node_modules/@techstark/opencv-js` during install/build.

7. **Git Workflow**
   - Commit after each completed milestone using Conventional Commits (`chore:`, `feat:`, `fix:`, `test:`, `docs:`).
   - Keep `main` always buildable and passing all tests (`.github/workflows/deploy.yml` deploys pushes to `main` to GitHub Pages).

## Verification Commands

Run all checks before every commit:

```bash
# 1. TypeScript strict typecheck
npm run typecheck

# 2. Unit tests (layout invariants, answer key parser, QR codec, synthetic OMR pipeline)
npm test

# 3. Production build (verifies Vite bundling, relative base './', and OpenCV asset copy)
npm run build
```

## Key Directories

- `src/shared/` — Pure TypeScript geometry (`sheetLayout.ts`), types, Hebrew key parser, QR codec.
- `src/generator/` — Teacher input form and printable A4 SVG (`@page` print CSS).
- `src/omr/` — Classical OpenCV.js + jsQR vision pipeline (no React dependencies).
- `src/scanner/` — Mobile camera/upload UI, color-coded overlay canvas, results & manual review overrides.
- `src/__tests__/` — Vitest unit and synthetic end-to-end OMR tests.
