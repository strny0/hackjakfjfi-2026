# Téma 1 – mentor interview summary (XRF analysis of a painting)

**Source:** `05170853-tema1_ces_upraveno.txt` (Czech, recording 06:00–16:03)
**Speakers:** Stepan Pressl (hackathon team), Assigner (mentor)

## Task in one sentence
Analyze X-ray fluorescence (XRF) scan data from a small piece of a painting. Work out which elements are where, and from that how the painting was made.

## Goal
- A quick picture is fine as a first look, but the point is **to find out what the materials are**, not just to plot the data (06:02).
- The mentor's example is a painting: the scan can show that a **blue background (water)** was painted first, with a **thin layer of white** added on top for lighter tones (06:27).

## The sample and the measurement
- The sample is a piece of a painting, about **3 mm** across (07:31, 08:11).
- A narrow X-ray beam, **30 × 30 µm**, hits one spot at a time. The sample is scanned point by point, not lit up all at once (09:34–10:12).
- The beam is guided and focused by **X-ray optics** (a polycapillary). X-rays can be reflected, though not easily, and only a little signal is lost (10:13–11:04).
- The detector catches all photons from the spot and measures **the energy of each photon**. The sharpness of the image comes from the narrow beam, not from the detector (07:25, 07:39, 09:34).

## Physics (as the mentor explained it)
- The X-ray knocks out an electron from an inner shell, close to the nucleus. The outer (valence) electrons don't matter here, because they belong to chemical bonds (07:02).
- An electron from a higher level drops into the gap and gives off a photon right away. Its energy is **specific to that element** (07:11, 11:42–11:52).
- **Heavier elements** have more protons and a stronger electric field, so their levels are further apart. That's how elements next to each other in the periodic table can still be told apart (12:06–12:37).
- Energy and wavelength are the same thing in different units (E = hc / λ). Working in energy is simply more convenient (12:39–13:12).
- **Watch out:** one element does **not** give just one energy. There are several levels and electrons drop down in steps, so each element has **several lines**. It's also not true that light elements sit on one side of the spectrum and heavy ones on the other (13:41–14:48).

## Data you'll get
- **One spectrum per pixel.** The first number is the intensity at the lowest energy, the next number is for a slightly higher energy, and so on (13:19).
- **One reference spectrum** of a material whose composition is known. It contains many elements, so it's harder to read, but it should be possible to work out the elements from it (08:54–09:19).
- Notes and theory in the mentor's presentation (15:08).
- Tables of the energy lines for each element are easy to find (08:46–08:51).
- Search term: *X-ray fluorescence / rentgenová fluorescenční analýza* (07:57).

## Implications for our solution
1. Load the data as x × y × energy channels. Make a total-intensity image and add up all the pixels into one total spectrum.
2. Turn channels into energy using peaks in the known reference sample.
3. Remove the background, find the peaks and match them to element tables. Confirm an element only when **several of its lines** are there, and look out for overlapping lines from different elements.
4. Make a map for each element. Group pixels with the same mix of elements (NMF or PCA with clustering).
5. Translate elements into likely pigments, and from where they overlap, work out **the order in which the layers were painted**.

## Open questions / unclear in the recording
- 06:27 "kelová" (maybe *olejová*, oil?); 15:00–15:02, how and when the data will be handed out
- The recording starts at 06:00, so the first part, including any explanation of the data format, is missing.
