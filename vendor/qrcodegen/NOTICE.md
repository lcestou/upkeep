# QR Code generator

`qrcodegen.js` is Project Nayuki's QR Code generator library (MIT License, the notice is at the top of the file), from <https://github.com/nayuki/QR-Code-generator>, `typescript-javascript/qrcodegen.ts` at commit `9a217d443937f60cc56c1458c39a211d7f2d3af5`. Settings, Browser access draws the sign-in link as a QR code with it, so a phone's camera can open the link.

It is vendored as JavaScript, not as the TypeScript source, because the source does not pass this repo's type-check (`noUncheckedIndexedAccess` alone reports 42 errors) and the gate's lint, coverage and doc-comment rules are not this library's. `qrcodegen.d.ts` types the two calls Upkeep makes. To make it again:

```sh
curl -fsSLo qrcodegen.ts https://raw.githubusercontent.com/nayuki/QR-Code-generator/9a217d443937f60cc56c1458c39a211d7f2d3af5/typescript-javascript/qrcodegen.ts
echo 'export default qrcodegen;' >> qrcodegen.ts
bun build qrcodegen.ts --no-bundle --target=browser > out.js
```

then put the source's licence comment and the note on how it was made above `out.js`.
