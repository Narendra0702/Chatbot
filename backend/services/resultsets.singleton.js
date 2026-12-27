import { store } from '../controllers/upload.controller.js';
import { createResultSets } from './results.service.js';
export const resultSets = globalThis.datasetResultSets || createResultSets(store);
globalThis.datasetResultSets = resultSets;
