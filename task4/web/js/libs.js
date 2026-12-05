// Single place where CDN libs (import map in index.html) are re-exported.
import * as THREE from 'three';
import JSZip from 'jszip';
const Cesium = globalThis.Cesium; // classic script (Cesium.js) sets the global
export { THREE, Cesium, JSZip };
