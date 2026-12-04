# Task 4 "Show Me the Hotspots!" - annotated bibliography

PDFs in this folder are gitignored (`docs/research/**/papers/*.pdf`). Re-download them from the URLs below.
Every entry was opened and read (at least the parts quoted). Items marked **(unverified)** were not fully checked.
Research date: 2026-12-04.

## A. Spectrometry and analysis

### 1. IAEA (2003) - TECDOC-1363
IAEA. *Guidelines for radioelement mapping using gamma ray spectrometry data.* IAEA-TECDOC-1363, Vienna, July 2003. ISBN 92-0-108303-3.
URL: https://www-pub.iaea.org/MTCD/Publications/PDF/te_1363_web/PDF/print%20version.pdf - open access (IAEA). File: `iaea2003_tecdoc1363-radioelement-mapping.pdf`
- Defines stripping ratios α, β, γ, a, b, g as ratios of window sensitivities (eq. 4.6). The stripping cascade goes Th → U → K (eqs. 4.10-4.12): strip the highest-energy window first, then subtract its spill-down from the lower windows.
- Table 4.1 gives typical stripping ratios for a portable 76×76 mm NaI: α=0.586, β=0.484, γ=0.769, a=0.034. Use these only as an order-of-magnitude check, because our detector is 2"×2".
- §10.1 covers man-made nuclides. Cs-137 is monitored in a 100 keV window at 662 keV (Table 10.2: 618-705 keV). Net Cs = window − background − Σ(K,U,Th sensitivity × concentration) (eq. 10.3). Man-made component M = L − A·H, where A = L/H is the low/high-window ratio measured on natural background (eq. 10.2). This is the formal basis for "hot minus scaled cold".
- §10.2 (lost sources) uses a 20 keV window on the Co-57 122 keV peak and gives the point-source count-rate formula vs. distance and height (eq. 10.4).
- §5.5.2 covers NASVD/MNF noise reduction (about 8 components). **Caution:** these methods "may well remove real anomalies if the anomaly spectral shape is not well represented" and can create false anomalies. A large Th anomaly once produced a fake U anomaly. §7.5 covers gridding (minimum curvature, kriging).
- Use for our task: the canonical reference for window and stripping (L3), for the M = L − A·H hot/cold logic (L2), and for why NASVD is risky with rare point sources.

### 2. IAEA (2010) - Radioelement Mapping, NF-T-1.3
IAEA. *Radioelement Mapping.* IAEA Nuclear Energy Series No. NF-T-1.3 (STI/PUB/1463), Vienna, 2010.
URL: https://www-pub.iaea.org/MTCD/Publications/PDF/Pub1463_web.pdf - open access. File: `iaea2010_nf-t-1.3-radioelement-mapping.pdf`
- The IAEA's successor to TECDOC-1363 (123 pp.). **(unverified)** Only the cover and front matter were checked. Content is assumed to overlap TECDOC-1363.
- Use for our task: a secondary citation for the README's methods section if the newer IAEA reference is preferred.

### 3. Hovgaard & Grasty (1997) - NASVD
Hovgaard, J., Grasty, R.L. *Reducing statistical noise in airborne gamma-ray data through spectral component analysis.* Proc. Exploration 97: Fourth Decennial Int. Conf. on Mineral Exploration, Paper 98, 1997.
URL: https://www.sgl.com/technicalpapers/Hovgaard&Grasty-Exp97.pdf - free author/company copy. File: `hovgaard1997_nasvd-noise-reduction.pdf`
- Uses the 256-channel spectra of the whole survey to find all statistically significant spectral components, then reconstructs smoothed spectra. Windows taken from them are much less noisy than the raw windows.
- For U and Th, the noise reduction is equivalent to a detector volume about 3-4× larger.
- Unlike spectral fitting, the standard 3-window analysis can still be applied after this pre-processing step.
- Use for our task: an option for denoising the 10,201 per-point spectra before windowing. Apply it only with the TECDOC caveat: our anomalies are rare spectral shapes, so test it against the raw-window maps.

### 4. Currie (1968) via NIST commentary - detection limits
Lindstrom, R.M. "Limits for Qualitative Detection and Quantitative Determination" (commentary on Currie, L.A., *Anal. Chem.* 40, 586-593, 1968). In: NIST SP 958, *A Century of Excellence in Measurements, Standards, and Technology*, pp. 164-166, 2001.
URL: https://nvlpubs.nist.gov/nistpubs/sp958-lide/164-166.pdf - open access (NIST). File: `lindstrom2001_currie-detection-limits-commentary.pdf`
- Defines three levels: L_C (critical level, the "is it there?" decision), L_D (detection limit, the a-priori capability) and L_Q (quantification limit).
- "Working" expressions with α=β=0.05: well-known blank gives L_C=1.64σ_B and L_D=3.29σ_B. Paired observations give L_C=2.33σ_B and L_D=4.65σ_B.
- With a zero, exactly known background, L_D ≈ 2.71 counts (3.00 counts using exact Poisson, Currie 1972).
- Currie's scheme was adopted by IUPAC and ISO. ISO 11929 is the current radiation-specific standard (paywalled, not opened).
- Use for our task: the present/absent decision rule. Present only if the net peak counts exceed L_C. Report L_D so a judge can see what could have been missed.

### 5. Klusoň, Štěpán, Thinová, Kaschner, Šálek (2026) - the mentors' own methods
Klusoň, J., Štěpán, V., Thinová, L., Kaschner, M., Šálek, O. *Methods for analysing data from in-situ ground-based and UAS-borne scintillation gamma spectrometry.* Acta Polytechnica 66(4):421-432, 2026. DOI: 10.14311/AP.2026.66.0421
URL: https://ojs.cvut.cz/ojs/index.php/ap/article/view/11511 - open access, CC BY 4.0. File: `kluson2026_ground-uas-scintillation-methods.pdf`
- Builds MCNP6.2 response matrices for specific devices and unfolds them (Scofield-Gold iterative solution of Rᵀ W O = Rᵀ W R V) to get the photon fluence spectrum, from which air kerma and H*(10) follow.
- Gets nuclide content by an LSQ fit of response-function superposition (Cs, K, U, Th) with ROIs at 662/1461/1765/2615 keV and widths of about ±3σ. For very low-statistics spectra, unit weights work better than 1/variance. They cite iterated weighted LSQ (Dembinski) for Poisson data.
- A 2"×2" NaI (Canberra IPROS-2) matrix uses 10 keV bins. For low-count UAS spectra they use coarser 30/60 keV bins.
- Their LSQ and Grasty stripping methods agree on calibration pads within a few % (Table 2), so the mentors accept both approaches.
- The D230A was earlier MC-calibrated for Cs-137, Co-60 and Ir-192 point-source search (ref. [14], RPD 198:650, 2022), which matches our candidate list.
- Use for our task: shows what the mentors value (response-function fits, stripping, honest uncertainty) and justifies an FSA/NNLS cross-check alongside simple windows.

### 6. Šálek & Štěpán (2026) - reference sites leaflet
Šálek, O., Štěpán, V. *Reference areas for unmanned aerial radiometric survey - leaflet for prospective users.* CTU Prague / Charles University, 2026. DOI: 10.5281/zenodo.19286437
URL: https://zenodo.org/records/19286437 - open access, CC BY-SA 4.0. File: `salek2026_uas-reference-sites-leaflet.pdf`
- Four Czech reference sites, each enriched in one of K, U, Th or Cs-137. The sites are homogeneous, flat, grass-covered and operable under EASA Open A3.
- At each intercomparison the site is re-characterised by a ground spectrometric survey, soil moisture measurements and continuous radon monitoring. HPGe lab analyses of soil provide the baseline.
- TAČR project SS06010467. Maps: DOI 10.5281/zenodo.18431149 (not opened).
- Use for our task: context for the motivation slide. The mentors' group runs intercomparisons, so they care about reproducible, quantitative processing.

### 7. Caciolli et al. (2012) - FSA with NNLS
Caciolli, A. et al. *A new FSA approach for in situ γ ray spectroscopy.* Science of the Total Environment (2012). arXiv:1111.1560.
URL: https://arxiv.org/abs/1111.1560 - open access preprint. File: `caciolli2012_fsa-nnls-insitu.pdf`
- Full Spectrum Analysis fits the whole spectrum as a linear combination of "fundamental spectra" (K, U, Th, Cs plus background).
- Plain χ² minimisation gives fundamental spectra with negative counts. The NNLS constraint (Lawson-Hanson) removes this artifact. Energy calibration is also adjusted during the fit.
- Fits only 300-2900 keV, because backscatter dominates below 300 keV. NaI cannot resolve the 583 (Tl-208) / 609 (Bi-214) / 662 (Cs-137) triplet, so the Cs-137 window sits on an intense continuum.
- Use for our task: template-based NNLS unmixing for L3, using hot-minus-cold templates per nuclide. It also explains why Co-57 at 122 keV needs a separate local-window treatment.

### 8. Dembinski, Schmelling, Waldi (2019) - Poisson-correct least squares
Dembinski, H., Schmelling, M., Waldi, R. *Application of the iterated weighted least-squares fit to counting experiments.* Nucl. Instrum. Meth. A 940:135-141, 2019 (citation per Klusoň 2026, ref. [18]). arXiv:1807.07911.
URL: https://arxiv.org/abs/1807.07911 - open access preprint. File: `dembinski2019_iterated-wls-counting.pdf`
- Ordinary or naively weighted LSQ on small Poisson counts is biased.
- Iterating the weights from the current model prediction converges to the maximum-likelihood estimate. For linear models this is faster than direct ML and needs no good starting values.
- Use for our task: per-point template fits with 1024 sparse channels. Use model-based weights (or Poisson ML) instead of 1/counts weights.

### 9. Bandstra et al. (2020) - NMF for gamma backgrounds
Bandstra, M.S., Joshi, T.H.Y., Bilton, K.J., Zoglauer, A., Quiter, B.J. *Modeling Aerial Gamma-Ray Backgrounds using Non-negative Matrix Factorization.* IEEE Trans. Nucl. Sci. (2020). arXiv:2002.10440.
URL: https://arxiv.org/abs/2002.10440 - open access preprint. File: `bandstra2020_nmf-aerial-background.pdf`
- NMF decomposes survey spectra into non-negative, physically interpretable background components. NASVD components contain negative fluxes.
- Discusses the use of NMF background models for spectral anomaly detection (SAD metric).
- Use for our task: learn 2-3 natural-background components from "cold" points with NMF, then flag points whose residual is anomalous. This is a data-driven hot/cold split before identification.

### 10. Morháč (2008) - SNIP and peak-clipping background
Morháč, M. *Sophisticated algorithms of analysis of spectroscopic data.* Proc. ACAT 2008, PoS(ACAT08)077.
URL: https://pos.sissa.it/070/077/pdf - open access, CC BY-NC-SA. File: `morhac2008_spectroscopic-algorithms-snip.pdf`
- Overview of SNIP (Statistics-sensitive Non-linear Iterative Peak-clipping) background estimation and its improvements: decreasing clipping window, simultaneous smoothing, and a clipping window adapted to local peak width.
- Core references: Ryan et al., NIM B 34 (1988) 396 (original SNIP), and Morháč & Matoušek, Appl. Spectrosc. 62 (2008) 91 (not opened).
- Use for our task: estimate the continuum under peaks in the summed spectrum (L2 plot) and, with a window of about 1-2 FWHM, under per-point windows. An implementation exists in ROOT `TSpectrum::Background` (Morháč's code, unverified that it still ships).

## B. AR, positioning and visualisation

### 11. Merry & Bettinger (2019) - smartphone GPS accuracy
Merry, K., Bettinger, P. *Smartphone GPS accuracy study in an urban environment.* PLOS ONE 14(7): e0219890, 2019. DOI: 10.1371/journal.pone.0219890
URL: https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0219890 - open access, CC BY. File: `merry2019_smartphone-gps-accuracy.pdf`
- The iPhone 6 average horizontal position error was in the 7-13 m range depending on conditions, on a university campus with high multipath, similar to recreation-grade GPS.
- Error was somewhat higher during perceived high-WiFi-usage periods, but the correlation was only moderate.
- A cited earlier study measured 6.74-11.45 m leaf-on, 4.51-6.72 m leaf-off and 1.90-2.36 m in an open meadow, so the environment dominates the error.
- Use for our task: a raw-GPS anchor can be off by roughly one 10 m isodose zone. Average the GPS fix, provide a manual nudge, and show the accuracy honestly.

### 12. Abadi et al. (2013) - smartphone heading error
Jalal Abadi, M., Gu, Y., Guan, X., Wang, Y., Hassan, M., Chou, C.T. *Improving Heading Accuracy in Smartphone-based PDR Systems using Multi-Pedestrian Sensor Fusion.* IPIN 2013.
URL: https://cgi.cse.unsw.edu.au/~mahbub/PDF_Publications/IPIN2013_heading.pdf - author copy. File: `abadi2013_smartphone-heading-accuracy.pdf`
- The average magnetometer heading error of walking users was 12.45°. Fusing several pedestrians reduced it to about 9° (around 42% better).
- Consumer magnetometers have poor accuracy, and man-made magnetic disturbances from metallic infrastructure are the main error source. The experiments were indoors. Outdoors on a brownfield with steel and rebar, expect similar problems (unverified).
- Use for our task: a 12° heading error displaces a feature 50 m away sideways by about 10 m. A one-tap heading calibration against a landmark is needed.

### 13. Hansen et al. (2021) - AR for subsurface utility engineering
Hansen, L.H., Fleck, P., Stranner, M., Schmalstieg, D., Arth, C. *Augmented Reality for Subsurface Utility Engineering, Revisited.* IEEE TVCG, 2021. DOI: 10.1109/TVCG.2021.3106479
URL: https://vbn.aau.dk/ws/files/465322216/Augmented_Reality_for_Subsurface_Utility_Engineering_Revisited_manuscript.pdf - accepted manuscript (Aalborg repository). File: `hansen2021_ar-subsurface-utility.pdf`
- Excavation crews looking at hidden hazards (buried utilities) are the closest analogue to our excavator-operator user.
- Treats outdoor global localisation as the critical problem. The authors use an RTK-GNSS sensor box (RTK position accuracy 2-4 cm, §6.1) fused with visual tracking, because phone GPS is not good enough for civil engineers.
- Use for our task: supports the mentors' framing (anchoring is the key) and a fallback design of a known reference point plus local visual tracking.

### 14. McGee et al. (2024) - AR radiation visualisation user study
McGee, F., McCall, R., Baixauli, J. et al. *Comparison of Spatial Visualization Techniques for Radiation in Augmented Reality.* arXiv:2403.05403 (cs.HC), 2024.
URL: https://arxiv.org/abs/2403.05403 - open access, CC BY 4.0. File: `mcgee2024_ar-radiation-visualization.pdf`
- 25-participant study of AR radiation visualisations (including semi-transparent isocontours sliced on vertical/horizontal planes) for CBRN training.
- No representation was statistically superior or inferior, and user opinions varied widely. The authors judged visualisations by the lowest absorbed dose during the task.
- Use for our task: no single "best" encoding exists. Offer simple coloured ground patches with a legend and a zone readout, let users toggle layers, and run a quick usability test with a non-expert.

## C. Tools, documentation and data services (opened or probed)

| Resource | URL | Status / what we verified |
|---|---|---|
| InterSpec (Sandia) | https://github.com/sandialabs/InterSpec | Recommended by the assignment for manual L2 identification. |
| LocAR.js (AR.js org) | https://github.com/AR-js-org/locar.js (Context7 `/ar-js-org/locar.js`) | Browser location-based AR on three.js. `locar.add(obj, lon, lat, elev, props)`, GPS options `gpsMinAccuracy`/`gpsMinDistance`, `DeviceOrientationControls` with iOS permission dialog, `smoothingFactor` (default 0.2) and `orientationOffset`/`getCorrectedHeading()`; uses `deviceorientationabsolute` where available. |
| WebXR in Chrome vs ARCore | https://developers.google.com/ar/develop/webxr/arcore-comparison | Hit Test, Anchors, Depth and Lighting shipped; Plane Detection is a developer trial. **Geospatial/VPS is not listed**, so no web Geospatial API. |
| caniuse WebXR | https://caniuse.com/webxr | iOS Safari: WebXR not supported (all versions listed, through 27.x). Partial support in Chrome/Edge/Samsung Internet on Android. |
| ARCore Geospatial API | https://developers.google.com/ar/develop/geospatial | VPS built from Street View imagery. Anchor types WGS84/terrain/rooftop. Platforms: Android, NDK, Unity (Android+iOS), iOS, Unreal, **not web**. The page states no accuracy figures. |
| 8th Wall | https://8thwall.org, https://roadtovr.com/niantic-webar-platform-8th-wall-open-source/, https://info.nianticspatial.com/blog/8th-wall-open-source | **(unverified: sources give conflicting dates)** Hosted platform shut down in 2026; the engine is open source but without VPS. Do not build on it. |
| MapLibre GL JS | https://maplibre.org (Context7 `/maplibre/maplibre-gl-js`) | 3D terrain via a `raster-dem` source (`mapbox`/`terrarium`/`custom` encoding) and `terrain: {source, exaggeration}`. WMS raster via a `tiles` URL with `{bbox-epsg-3857}`. |
| ČÚZK Ortofoto WMS | https://ags.cuzk.gov.cz/arcgis1/services/ORTOFOTO/MapServer/WMSServer?request=GetCapabilities&service=WMS | HTTP 200 on 2026-12-04. CRS list includes **EPSG:3857, EPSG:3045, EPSG:32633, CRS:84**, so it plugs straight into MapLibre/Leaflet/QGIS. |
| ČÚZK Ortofoto WMTS | https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO/MapServer/WMTS/1.0.0/WMTSCapabilities.xml | Tile matrix set only in **EPSG:5514 (S-JTSK)**, not Web Mercator. Use WMS instead for web maps. |
| ČÚZK DMR 5G / DMR 4G ImageServer | https://ags.cuzk.gov.cz/arcgis2/rest/services/dmr5g/ImageServer (and `/dmr4g/`) | HTTP 200. `exportImage?bbox=...&bboxSR=3045&format=tiff` returned a GeoTIFF in EPSG:5514. Reproject with GDAL before converting to terrain tiles. Also a WMS hillshade. |
| ČÚZK data licence | https://www.cuzk.gov.cz/Predpisy/Podminky-poskytovani-prostor-dat-a-sitovych-sluzeb/Podminky-poskytovani-prostorovych-dat-CUZK.aspx | Open data free under **CC BY 4.0**. Orthophotos are explicitly listed. Attribution: "ČÚZK, [rok]". DMR licence is not stated on that page **(unverified; assume CC BY 4.0 open data, check the geoportal metadata)**. |
| ISO 11929-1..4 | iso.org (403 to our fetcher) | Paywalled, not opened. Current decision-threshold/detection-limit standard for ionising radiation. Cite only via Currie/NIST. |

Not opened and therefore not described: CesiumJS, deck.gl `TerrainLayer`, QGIS 3D map view, scikit-image `find_contours`, `rasterio.features.shapes`. Check their docs (Context7) before use.

Site location (from `Hackathon_data.csv`, EPSG:3045 extent 458128-458228 E, 5549484-5549584 N): centre ≈ 50.0966 N, 14.4153 E (Prague), so ČÚZK coverage applies.
