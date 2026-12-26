// read-text.js — the one reader of text and JSON that somebody else's editor wrote.
//
// Notepad, Visual Studio and Windows PowerShell save a file with a byte-order mark, and PowerShell
// 5.1's `>` writes UTF-16. Git, npm, compilers and editors accept both; `readFileSync(p, "utf8")`
// keeps the mark, `JSON.parse` then refuses it, and UTF-16 comes back as noise. Every such file used
// to read as "not there": a workspace lost its edges, a denylist matched nothing.
//
// A file Cortex is about to EDIT is not read here. Its bytes are compared, hashed and written back,
// so its writer keeps the mark and handles it itself (`json-text.js`'s callers, `edit-record.js`).
//
// UTF-16 is recognised by its mark alone. Without one it cannot be told from binary, and an 8-bit
// code page (windows-1251, latin1) cannot be told from another: its ASCII reads right and every
// other letter reads as U+FFFD.

import { readFileSync } from "node:fs";

const SNIFF_BYTES = 8192;

const utf16 = (buf) =>
  buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) ? "le" : (buf[0] === 0xfe && buf[1] === 0xff) ? "be" : null);

/** `text` without a leading byte-order mark. */
export const stripBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/** The text these bytes hold: UTF-16 where the file is marked so, UTF-8 otherwise. No mark in it. */
export function decodeText(buf) {
  const order = utf16(buf);
  if (!order) return stripBom(buf.toString("utf8"));
  // An odd last byte is half a character: a file cut short. swap16 refuses an odd length.
  const body = buf.subarray(2, buf.length - (buf.length % 2));
  return (order === "le" ? body : Buffer.from(body).swap16()).toString("utf16le");
}

/**
 * Whether the bytes are not text. A NUL near the start is git's own test, asked of the decoded text,
 * because every ASCII letter in UTF-16 holds a zero byte. UTF-32 opens like UTF-16 and fails it.
 */
export function isBinary(buf) {
  const head = buf.subarray(0, SNIFF_BYTES);
  return utf16(head) ? decodeText(head).includes("\0") : head.includes(0);
}

/** The text of the file at `path`. Throws what `readFileSync` throws. */
export const readTextFile = (path) => decodeText(readFileSync(path));

/** `JSON.parse`, for text that may open with a byte-order mark. */
export const parseJson = (text) => JSON.parse(stripBom(text));

/** The JSON document at `path`. Throws for a file that cannot be read or does not parse. */
export const readJson = (path) => JSON.parse(readTextFile(path));
