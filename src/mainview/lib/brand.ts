// The product identity, pasted from assets/brand (round five). Paths only: no file is read at run time.

/** mark-mono.svg: the large mark, for the title bar at 20 to 24 px and for About. */
export const MARK_VIEWBOX = "0 0 256 256";
export const MARK_TRANSFORM = "translate(35.38 41.92) scale(0.7526)";

export const MARK_PATH =
	"M146.5 206L146.5 157.23C146.5 154.34 148.66 152.23 151.5 151.77C174 148.07 188.72 122.95 187.06 93.69C174.22 96.13 162.98 101.52 154.61 108.77C151.06 111.84 146.5 110.32 146.5 105.63L146.5 107.19C146.5 100.72 149.45 95.13 153.5 90.08C172.14 66.83 163.39 32.39 131.62 4.38C98.42 29.76 87.14 62.96 103.15 87.36C106.73 92.81 109.5 98.62 109.5 105.14L109.5 130.29C109.5 135.93 104.18 137.48 100.11 133.58C87.96 121.96 69.84 114.1 49.2 112.38C51.05 150.67 74.24 181.11 104.42 181.11C107.18 181.11 109.5 183.06 109.5 185.82L109.5 206A18.5 18.5 0 0 0 146.5 206ZM130.29 76.91Q124.3 47.66 132.31 18.89Q138.29 48.15 130.29 76.91Z";

/**
 * The mark's last subpath, the vein in its top leaf, which MARK_PATH cuts out with evenodd. The garden fills it at
 * half strength instead, so at a few percent the slit does not outshine the plant around it.
 */
export const MARK_VEIN = MARK_PATH.slice(MARK_PATH.lastIndexOf("M"));

/** ui-sprout.svg: the "ready" row glyph, hand-placed pixels on a 16 px grid; draw it crisp, at 16 px only. */
export const SPROUT_PATH =
	"M8 2h1v1h-1ZM7 3h3v1h-3ZM6 4h4v1h-4ZM6 5h4v1h-4ZM7 6h2v1h-2ZM10 6h2v1h-2ZM7 7h5v1h-5ZM3 8h3v1h-3ZM7 8h4v1h-4ZM4 9h5v1h-5ZM5 10h4v1h-4ZM7 11h2v1h-2ZM7 12h2v1h-2ZM7 13h2v1h-2Z";

/** ui-leaf.svg: the mark's own leaf, upright, on a 16 px grid. */
export const LEAF_PATH = "M8 15.2C12.67 12.32 12.29 5.7 8 0.8C3.71 5.7 3.33 12.32 8 15.2Z";

/** lockup-horizontal-dark.svg: the mark on its tile beside the wordmark, for the dark ground. Trusted constant markup. */
export const LOCKUP_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="914.96" height="352" viewBox="0 0 914.96 352"><svg x="48" y="48" width="256" height="256" viewBox="0 0 256 256"><rect x="16" y="16" width="224" height="224" rx="48" fill="#f4d340"/><rect x="16.5" y="16.5" width="223" height="223" rx="47.5" fill="none" stroke="#debb32" stroke-width="1" vector-effect="non-scaling-stroke"/><g transform="translate(35.38 41.92) scale(0.7526)"><path d="M146.5 206L146.5 157.23C146.5 154.34 148.66 152.23 151.5 151.77C174 148.07 188.72 122.95 187.06 93.69C174.22 96.13 162.98 101.52 154.61 108.77C151.06 111.84 146.5 110.32 146.5 105.63L146.5 107.19C146.5 100.72 149.45 95.13 153.5 90.08C172.14 66.83 163.39 32.39 131.62 4.38C98.42 29.76 87.14 62.96 103.15 87.36C106.73 92.81 109.5 98.62 109.5 105.14L109.5 130.29C109.5 135.93 104.18 137.48 100.11 133.58C87.96 121.96 69.84 114.1 49.2 112.38C51.05 150.67 74.24 181.11 104.42 181.11C107.18 181.11 109.5 183.06 109.5 185.82L109.5 206A18.5 18.5 0 0 0 146.5 206ZM130.29 76.91Q124.3 47.66 132.31 18.89Q138.29 48.15 130.29 76.91Z" fill="#0a1711" fill-rule="evenodd"/></g></svg><g transform="translate(332.17 111.04) scale(1.2992)"><path d="M0 0H24V73C24 77.2 26.8 80 31 80H31C35.2 80 38 77.2 38 73V0H62V72C62 88.8 50.8 100 34 100H28C11.2 100 0 88.8 0 72Z" fill="#f0f1e8" fill-rule="evenodd" transform="translate(0 0)"/><path d="M0 0H40C53.2 0 62 8.8 62 22V38C62 51.2 53.2 60 40 60H24V100H0ZM24 20H32C35.6 20 38 22.4 38 26V34C38 37.6 35.6 40 32 40H24Z" fill="#f0f1e8" fill-rule="evenodd" transform="translate(72 0)"/><path d="M0 0H24V100H0ZM20 47L37 0H60L43 49L60 100H37L20 61Z" fill="#f0f1e8" fill-rule="nonzero" transform="translate(142 0)"/><path d="M0 0H52V20H24V40H46V60H24V80H52V100H0Z" fill="#f0f1e8" fill-rule="evenodd" transform="translate(209 0)"/><path d="M0 0H52V20H24V40H46V60H24V80H52V100H0Z" fill="#f0f1e8" fill-rule="evenodd" transform="translate(267 0)"/><path d="M0 0H40C53.2 0 62 8.8 62 22V38C62 51.2 53.2 60 40 60H24V100H0ZM24 20H32C35.6 20 38 22.4 38 26V34C38 37.6 35.6 40 32 40H24Z" fill="#f0f1e8" fill-rule="evenodd" transform="translate(325 0)"/></g></svg>';
