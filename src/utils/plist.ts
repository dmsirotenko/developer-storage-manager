import { DOMParser, onWarningStopParsing } from "@xmldom/xmldom";
import { type ParseOptions, parse } from "plist";

export function parsePlist(data: Buffer | string, options?: ParseOptions) {
  if (Buffer.isBuffer(data) && data.subarray(0, 6).toString() === "bplist")
    return parse(data, options);

  let source = data.toString();
  const firstNull = source.indexOf("\0");
  if (firstNull >= 0) {
    // Some bundles pad the XML document with NUL bytes. Never discard
    // additional content or strip zeros from a binary plist's offset table.
    if (!/^\0+$/.test(source.slice(firstNull))) throw Error("Invalid plist padding");
    source = source.slice(0, firstNull);
  }
  const first = source.trimStart()[0];
  if (first !== "{" && first !== "(") {
    // plist's XML decoder can recover from malformed input and write directly
    // to stderr. Validate with the same parser and XML 1.0 line endings first.
    const doc = new DOMParser({
      onError: onWarningStopParsing,
      normalizeLineEndings: (s) => s.replace(/\r\n?/g, "\n"),
    }).parseFromString(source, "text/xml");
    if (doc.documentElement?.tagName !== "plist") throw Error("Invalid plist root");
  }
  return parse(source, options);
}
