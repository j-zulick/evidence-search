import { parentPort, workerData } from 'node:worker_threads';
import { parseSearchHTML } from './parser.mjs';

parentPort.postMessage(parseSearchHTML(workerData.html, workerData.context));
