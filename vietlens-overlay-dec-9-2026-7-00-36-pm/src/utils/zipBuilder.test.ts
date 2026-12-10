import assert from "node:assert/strict";
import test from "node:test";
import { buildZipArchive, computeCrc32, isAllowedExtensionOrigin } from "./zipBuilder.ts";

test("computeCrc32 matches standard IEEE 802.3 vector for '123456789'", () => {
  const bytes = new TextEncoder().encode("123456789");
  assert.equal(computeCrc32(bytes), 0xcbf43926);
});

test("buildZipArchive produces valid PKZIP headers and EOCD with accurate entry count", () => {
  const zip = buildZipArchive([
    { name: "manifest.json", data: new TextEncoder().encode('{"manifest_version":3}') },
    { name: "icons/icon16.png", data: new Uint8Array([137, 80, 78, 71]) },
  ]);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // Local file header signature PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // EOCD signature PK\x05\x06 at tail - 22
  const eocdOffset = zip.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  // Total entries = 2
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
});

test("isAllowedExtensionOrigin allows chrome/firefox extensions and localhost but rejects arbitrary websites", () => {
  assert.equal(isAllowedExtensionOrigin("chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef"), true);
  assert.equal(isAllowedExtensionOrigin("moz-extension://12345678-1234-1234-1234-1234567890ab"), true);
  assert.equal(isAllowedExtensionOrigin("http://localhost:3000"), true);
  assert.equal(isAllowedExtensionOrigin("http://127.0.0.1:3000"), true);

  assert.equal(isAllowedExtensionOrigin("https://evil.example.com"), false);
  assert.equal(isAllowedExtensionOrigin("chrome-extension://invalid"), false);
  assert.equal(isAllowedExtensionOrigin(undefined), false);
});
