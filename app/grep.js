// The Worker that runs searches (searchTexts in read.js), so a pattern that never finishes can be
// stopped instead of freezing the page.
import { matchLines } from './read.js';

onmessage = ({ data: { source, flags, texts, keep } }) => {
  const re = new RegExp(source, flags);
  postMessage(texts.map((text) => text != null && matchLines(text, re, keep)));
};
