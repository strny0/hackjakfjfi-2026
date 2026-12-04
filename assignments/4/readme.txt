HACKATHON DATASET - SIMULATED DOSE RATE AND GAMMA SPECTRA

What it is
A CSV file with simulated radiation measurements on a regular grid.
Each row is one grid point: its position, the dose rate H*(10) and a gamma spectrum.

Columns
X         easting in metres, EPSG:3045 (ETRS89 / UTM zone 33N)
Y         northing in metres, EPSG:3045
Z         height above ground, always 1.05 m
H10       ambient dose equivalent rate H*(10), Sv/h
ch_0 ... ch_1023   gamma spectrum, counts per channel

Spectrum
1024 channels, 3 keV per channel, starting at 0 keV.
Channel k covers 3k to 3k+3 keV (centre 3k + 1.5 keV).
Each spectrum is a 180 s measurement.
Natural background is included.

Grid
100 x 100 m square around the task location, 1 m step (101 x 101 points).

Complete_dose_map.tif
GeoTIFF with the same quantity as the H10 column: dose rate H*(10) in Sv/h,
one band, float32, 1 m pixels, EPSG:3045 (ETRS89 / UTM zone 33N).