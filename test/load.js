// Loads lut.js the way the page does (classic script defining globalThis.LGLUT).
const fs = require('fs'), path = require('path');
globalThis.atob ??= s => Buffer.from(s, 'base64').toString('binary');
globalThis.btoa ??= s => Buffer.from(s, 'binary').toString('base64');
if (!globalThis.LGLUT) (0, eval)(fs.readFileSync(path.join(__dirname, '..', 'lut.js'), 'utf8'));
module.exports = globalThis.LGLUT;
