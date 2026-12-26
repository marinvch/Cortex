// text.js — the one text order and the one reader of a person's JSON in this package.

/**
 * Code-unit order: the same on every machine. `localeCompare` asks the machine's own collation, so two
 * teammates publishing one contract committed different bytes. The twin of index/lib/order.mjs, which
 * this leaf may not import; a contract's lists are sorted by both, so they must agree.
 */
export const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `JSON.parse` for a file a person or their editor saved. Windows editors and PowerShell put a byte-order
 * mark in front of UTF-8, and `JSON.parse` refuses it. One leading mark is dropped, nothing else.
 */
export const parseJson = (text) => JSON.parse(String(text).replace(/^\ufeff/, ""));
