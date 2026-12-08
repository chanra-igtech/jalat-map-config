// MapLibre GL JS 6 loads its web worker from "./maplibre-gl-worker.mjs" relative to its own
// module URL. Bundling moves the module, so that relative URL breaks: the worker fails to
// load and the map stays blank. Emit the worker as a hashed asset and point MapLibre at it.
// Import this module before creating any map.
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);
