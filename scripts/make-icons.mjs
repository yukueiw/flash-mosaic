// Draws the app icon from src/brand.json: a lightning bolt, half solid and half
// pixelated (flash + mosaic), in ink on the brand color.
// Run `npm run icons` after changing the brand colors.
import { readFileSync, writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'

const { brand, ink } = JSON.parse(readFileSync('src/brand.json', 'utf8'))

// Two in-between shades for the pixel half, mixed from ink and brand.
const mix = (a, b, t) => {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [p(a), p(b)]
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
}
const dark = mix(ink, brand, 0.18)
const mid = mix(ink, brand, 0.42)

// `rounded`: home screens round the corners themselves, so the PNGs are square.
const svg = (rounded) => `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180">
  <defs>
    <clipPath id="bolt"><path d="M100 22 L44 102 H84 L74 158 L136 74 H96 Z"/></clipPath>
    <pattern id="px" width="20" height="20" patternUnits="userSpaceOnUse">
      <rect width="10" height="10" fill="${ink}"/><rect x="10" y="10" width="10" height="10" fill="${ink}"/>
      <rect x="10" width="10" height="10" fill="${mid}"/><rect y="10" width="10" height="10" fill="${dark}"/>
    </pattern>
  </defs>
  <rect width="180" height="180" ${rounded ? 'rx="40"' : ''} fill="${brand}"/>
  <g clip-path="url(#bolt)"><rect width="90" height="180" fill="${ink}"/><rect x="90" width="90" height="180" fill="url(#px)"/></g>
</svg>
`

writeFileSync('public/favicon.svg', svg(true))
for (const size of [180, 192, 512]) {
  const png = new Resvg(svg(false), { fitTo: { mode: 'width', value: size } }).render().asPng()
  writeFileSync(size === 180 ? 'public/apple-touch-icon.png' : `public/icon-${size}.png`, png)
}
console.log('[icons] favicon.svg, apple-touch-icon.png, icon-192.png, icon-512.png written')
