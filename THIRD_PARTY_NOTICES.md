# Third-party notices

LightMask is built on the open-source libraries and AI models below. Every file is
served from LightMask's own site; nothing is loaded from these projects' servers while
the app runs. Models are downloaded at build time by `scripts/setup-assets.mjs`.

## Libraries

| Library | Used for | License |
| --- | --- | --- |
| [React](https://react.dev) | Interface | MIT |
| [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe) (`@mediapipe/tasks-vision`) | Running the face, people, pose and segmentation models | Apache-2.0 |
| [ONNX Runtime Web](https://onnxruntime.ai) (`onnxruntime-web`) | Running MobileSAM | MIT |
| [Mediabunny](https://mediabunny.dev) | Reading and writing video | MPL-2.0 (used unmodified) |
| [exifr](https://github.com/MikeKovarik/exifr) | Reading a photo's capture date | MIT |
| [Inter](https://rsms.me/inter/) via `@fontsource/inter` | Typeface | SIL Open Font License 1.1 |

## AI models

| Model | Used for | Source | License |
| --- | --- | --- | --- |
| BlazeFace short-range | Faces in photos | Google MediaPipe | Apache-2.0 |
| BlazeFace full-range | Faces in video, far away | Google MediaPipe, via Hugging Face `litert-community` | Apache-2.0 |
| EfficientDet-Lite0 / Lite2 | People (side views, backs, far away) | Google MediaPipe (TensorFlow) | Apache-2.0 |
| Pose Landmarker (full) | Whole-body shapes in video silhouettes | Google MediaPipe | Apache-2.0 |
| Selfie Multiclass Segmenter 256×256 | Fallback shapes in video silhouettes | Google MediaPipe | Apache-2.0 |
| MobileSAM image encoder | Outlines in photo silhouettes | [MobileSAM](https://github.com/ChaoningZhang/MobileSAM) weights (Apache-2.0); ONNX export from Hugging Face [`Acly/MobileSAM`](https://huggingface.co/Acly/MobileSAM) (MIT) | Apache-2.0 / MIT |
| SAM mask decoder (8-bit) | Outlines in photo silhouettes | [Segment Anything](https://github.com/facebookresearch/segment-anything) (Apache-2.0); ONNX export from [`akbartus/MobileSAM-in-the-Browser`](https://github.com/akbartus/MobileSAM-in-the-Browser) (MIT) | Apache-2.0 / MIT |

License check (2026-12-10): the Selfie Segmentation and BlazeFace short-range model cards
state Apache-2.0; the `litert-community/efficientdet` repo is tagged Apache-2.0; the Pose
Landmarker source model is listed as Apache-2.0 by redistributors (Qualcomm AI Hub, OpenCV
Zoo). Google's own pages do not print a separate license for the `.task` bundles, so we
treat them as covered by MediaPipe's Apache-2.0 release.

Still to confirm: that the build downloaded the MobileSAM encoder from `Acly/MobileSAM`
(the build log names the host it used; the fallback mirror does not state a license).

The full license texts ship with each package in `node_modules/` and on each project's site.
