// localStorage key of a site's saved calibration landmarks (ar/calib-ui.js reads and writes them, the start page clears them).
export const storageKey = (siteId) => `hotspots.calib.${siteId}`;
