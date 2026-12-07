# Project rules

- Privacy is the product. All photo and video processing happens in the browser. Never add
  an upload, analytics on image content, or a runtime request to a third-party CDN.
- UI text is Traditional Chinese (Taiwan). Code, comments and commit messages are English.
- Branches: `feature/<name>` or `fix/<name>` off `main`. One PR per feature; the owner merges.
- Filters are data: a new look is a new file in `src/filters/presets/`. Only touch the
  engine (`src/engine/`) when a preset needs an effect that does not exist yet.
- Never name a filter or the product after a real person or another company's brand.
- Never commit photos or videos of real people. Test with generated images.
- Test on iPhone Safari before calling a feature done.
