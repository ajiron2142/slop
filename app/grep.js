// The Worker that runs searches (see searchTexts in lines.js), so a regular expression that never
// finishes can be stopped instead of freezing the page.

import { matchLines } from './lines.js';

onmessage = ({ data: { source, flags, texts, keep } }) => {
  const re = new RegExp(source, flags);
  postMessage(texts.map((text) => text != null && matchLines(text, re, keep)));
};
