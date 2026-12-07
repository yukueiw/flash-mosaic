// The lite build (JPEG + HEIC, smaller bundle) has the same API as the main entry.
declare module 'exifr/dist/lite.esm.mjs' {
  import exifr from 'exifr'
  export default exifr
}
