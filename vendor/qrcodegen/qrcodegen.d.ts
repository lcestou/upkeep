// The part of Project Nayuki's QR Code generator that Upkeep calls, typed for the JavaScript beside this file.

/** One QR code: its size in modules, and whether each module is dark. */
declare class QrCode {
	readonly size: number;
	getModule(x: number, y: number): boolean;
	static encodeText(text: string, ecl: Ecc): QrCode;
}

/** An error correction level. */
declare class Ecc {
	static readonly LOW: Ecc;
	static readonly MEDIUM: Ecc;
	static readonly QUARTILE: Ecc;
	static readonly HIGH: Ecc;
}

declare const qrcodegen: { QrCode: typeof QrCode & { Ecc: typeof Ecc } };
export default qrcodegen;
