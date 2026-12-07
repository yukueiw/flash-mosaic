# LightMask

A photo flash filter and video face-mosaic tool that runs entirely in the browser.
Photos and videos never leave the device: there is no server and no upload.

一個在瀏覽器裡執行的照片閃光燈濾鏡＋影片人臉馬賽克工具。照片和影片都只在你的裝置上處理，不會上傳。

## Scope

Project scope document: [修圖與影片隱私工具：專案範圍文件](https://claude.ai/artifact/DAu7Q9muCFHShqsWAszV6t)

| Milestone | What | Status |
| --- | --- | --- |
| M1 | Flash filter MVP: one photo, presets, strength, compare, export | Done |
| M2 | Filter full version: manual faces, small-face detection, batch, deploy | Done |
| M3 | Video face detection + mosaic everyone | Done |
| M4 | Pick who to keep + manual fixes | Done |
| M5 | Face matching (optional) | Later |

## Stack

- Vite + React + TypeScript; Inter self-hosted via @fontsource (no font CDN)
- WebGL for the filter effects
- MediaPipe Face Detector (short-range for photos, full-range for video) and Object Detector for people; all files self-hosted in `public/`, no CDN at runtime
- Mediabunny for reading and writing video with WebCodecs (MPL-2.0, used unmodified)
- Vercel for hosting (auto-deploys from GitHub)

## Run locally

1. `npm install`
2. `npm run dev` → open the URL it prints

`npm run dev` and `npm run build` first run `scripts/setup-assets.mjs`, which copies the
MediaPipe files and downloads the face model into `public/` (both git-ignored).

## Change the brand colors

Colors live in one file, `src/brand.json`, shared by the interface and the app icon.
Edit it, run `npm run icons` to redraw the icon PNGs, and commit both.
People who already added the app to their home screen keep the old icon until they re-add it,
so settle the icon before a public launch.

## Add a filter

Add one file to `src/filters/presets/`. It is picked up automatically. See
`src/filters/presets/direct-flash.ts` for an example and `src/engine/effects.ts` for every
effect you can use.

## Workflow

- `main` is always deployable. Work happens on `feature/*` or `fix/*` branches.
- One pull request per feature. CI runs lint and build on every PR.
- Never commit real people's photos or videos (they are git-ignored).
