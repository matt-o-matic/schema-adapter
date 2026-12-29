// Starts the Tesseract worker without the environment of the caller. A worker thread has its
// own copy of the variables, so this removes nothing from the main thread.
for (const name of Object.keys(process.env)) delete process.env[name];
require('tesseract.js/src/worker-script/node/index.js');
