import qrcodegen from "../../../vendor/qrcodegen/qrcodegen.js";

/** A QR code to draw: its width in modules and one SVG path of its dark modules. */
export type QrDrawing = { size: number; path: string };

/**
 * The QR code of text as an SVG path, one unit square per dark module, and its size in modules. Medium error
 * correction, which a phone camera reads off a screen. The caller adds the quiet zone (four modules) in its viewBox.
 */
export function qrPath(text: string): QrDrawing {
	const code = qrcodegen.QrCode.encodeText(text, qrcodegen.QrCode.Ecc.MEDIUM);
	const parts: Array<string> = [];

	for (let y = 0; y < code.size; y++) {
		for (let x = 0; x < code.size; x++) {
			if (code.getModule(x, y)) {
				parts.push(`M${x} ${y}h1v1h-1z`);
			}
		}
	}

	return { size: code.size, path: parts.join("") };
}
