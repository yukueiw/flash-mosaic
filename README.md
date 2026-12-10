# LightMask

**Edit photos and videos before you post them, without them ever leaving your phone.**
Flash-style light filters, and privacy masks for people in the background: a pixel mosaic,
or pastel colour silhouettes. Everything runs in the browser. There is no server and no upload.

**發文前修圖、遮路人，照片和影片都不離開你的裝置。**
閃光燈風格的濾鏡，加上幫背景路人「隱身」：馬賽克，或粉彩色剪影。全部在瀏覽器裡處理，沒有伺服器，不上傳。

👉 https://lightmask-app.vercel.app

## What it does · 功能

**Photos · 照片**
- Light filters (直閃, 暖光 CCD, 底片閃光, 夜拍救援, 聚光) that brighten faces, with a strength slider
  and press-and-hold to compare with the original.
- Mask people in the background: pixel mosaic on faces, or colour silhouettes of whole people.
- Silhouettes: outline everyone found automatically, or tap or circle someone or something;
  keep the main subject; pinch to zoom; undo.
- Batch: the same filter on up to 20 photos.
- Saved photos keep their capture date; GPS location is removed.

**Video · 影片**
- Finds faces and people (side views, backs, far away), tracks them, and lets you choose who stays.
- Mosaic over the eyes or the whole face, with manual boxes for anyone missed.
- Colour silhouettes (test version, clips up to 10 seconds).
- Exports H.264 MP4 with the original audio; recording date kept, location removed.

**Offline · 離線**: after one visit, or with 離線使用 in the footer, the app and its models are
kept on the phone and work without a connection. Add it to the home screen to use it like an app.

## Privacy · 隱私

Photos and videos are processed on the device and never uploaded. No accounts, ads, analytics
or cookies. Details: [PRIVACY.md](PRIVACY.md) (also in the app: footer → 隱私說明).

## How it works

- **Filters:** a one-pass WebGL shader; each look is one file in `src/filters/presets/`.
- **Finding people:** MediaPipe face detection (short-range for photos, full-range for video)
  and EfficientDet people detection, scanning photos in overlapping tiles for small,
  far-away people.
- **Photo silhouettes:** MobileSAM (a phone-sized Segment Anything) on ONNX Runtime Web,
  prompted with each person's box; edges refined with a guided filter.
- **Video silhouettes:** MediaPipe pose masks per frame, with a selfie-segmenter fallback;
  people keep their colour by body overlap and clothing colour.
- **Video I/O:** Mediabunny with WebCodecs; long videos are written to on-device storage (OPFS).
- **Offline:** a service worker (`public/sw.js`) caches the app and models.

All models and runtimes are served from this site; the app makes no requests to other
companies' servers. Libraries, models and their licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Run locally

1. `npm install`
2. `npm run dev` → open the URL it prints

`npm run dev` and `npm run build` first run `scripts/setup-assets.mjs`, which copies the
MediaPipe and ONNX Runtime files and downloads the models into `public/` (all git-ignored).

## Add a filter

Add one file to `src/filters/presets/`. It is picked up automatically. See
`src/filters/presets/direct-flash.ts` for an example and `src/engine/effects.ts` for every
effect you can use.

## Change the brand colours

Colours live in one file, `src/brand.json`, shared by the interface and the app icon.
Edit it, run `npm run icons` to redraw the icon PNGs, and commit both.
People who already added the app to their home screen keep the old icon until they re-add it.

## Debugging

Add `?debug=1` to the address to see what the models found: boxes, outlines and a log.

## Workflow

- `main` is always deployable. Work happens on `feature/*` or `fix/*` branches.
- One pull request per feature; it stays a draft until tested and ready to merge.
  CI runs lint and build on every PR; Vercel deploys a preview of each branch.
- Never commit real people's photos or videos (they are git-ignored). Test with generated images.
- Test on iPhone Safari before calling a feature done.

## Scope

Original project scope: [修圖與影片隱私工具：專案範圍文件](https://claude.ai/artifact/DAu7Q9muCFHShqsWAszV6t)

## License

MIT, see [LICENSE](LICENSE). Third-party libraries and models keep their own licenses.
