# HackFJFI 2026 Task 1

**Analysis of Data from Scanning X-Ray Fluorescence Analysis**

## Task in short
An unknown sample was measured with a scanning X-ray fluorescence instrument. Get as much information about this object as possible from the measured data.

## Background: X-ray fluorescence analysis (XRF)

### What it is
XRF is an analytical method based on the spectrometry of characteristic X-rays excited in the examined sample (J.C. Lindon: *Encyclopedia of Spectroscopy and Spectrometry*, 2000).

Incident ionizing radiation (photons) ionizes and excites atoms. During the subsequent de-excitation, a characteristic photon may be emitted, with energy equal to the difference of the atomic shell levels involved.

- Transitions follow the selection rules Δn ≠ 0, Δl = ±1, Δj = 0, 1.
- The energies of the characteristic photons are in the range of hundreds of eV to tens of keV.
- The relation between the energy of the characteristic radiation and the element is given by **Moseley's law**.

### Advantages and disadvantages
(Source of the figures: Applied Radiation and Isotopes 68 (2010) 879–883; the presentation shows a measured spectrum of ceramics and the measurement setup.)

| Advantages | Disadvantages |
| :--- | :--- |
| multi-element analysis | difficulty identifying light elements (Z < 13) |
| short measurement time | does not identify chemical compounds |
| non-destructive | limited to the surface of materials |
| can be performed directly on the object without taking a sample | difficult quantitative analysis |

### Qualitative vs. quantitative analysis
- **Qualitative analysis** – identification of the elements present from the positions of peaks in the spectrum (fairly simple for an experienced user).
- **Quantitative analysis** – conversion of the characteristic radiation intensity into the amount of an element in the sample (concentration, thin-layer thickness, etc.). In a simplified case, a linear relationship can be assumed.

### Laboratory XRF for surface scanning
The object is placed on a moving stage and its surface is scanned automatically, point by point.

**Example: analysis of a painting.** The presentation shows a photograph of the painting next to a map of the distribution of titanium in it (scale from min. to max.). Titanium is present here as titanium white.

## Assignment
An unknown sample was measured with a scanning X-ray fluorescence instrument.
Get as much information about this object as possible from the measured data, in particular:

- which chemical elements are present,
- how the individual elements are distributed across the area.

You can also try to interpret the results, guess what the object is, etc.

## What you get

| File | Content |
| :--- | :--- |
| `scan.zip` | 5,300 spectra of the unknown sample, measured over an area of 53 rows and 100 columns |
| `NIST1412_60s` | a single spectrum of a reference material of known composition, measured for 60 seconds |
| `SRM NIST 1412_glass.pdf` | the certificate of the reference material |

### Data details

#### The scan (`scan.zip`)
- **Number of spectra:** 5,300, numbered from 1 to 5300.
- **Measured area:** 53 rows × 100 columns.
- **Order of the spectra:** row by row. Spectra 1–100 form the first row, 101–200 the second row, and so on, up to the last row with spectra 5201–5300.
- **Area per spectrum:** each spectrum describes the composition of the material in a small area of 0.03 mm × 0.03 mm.
- **Measurement time:** 3 seconds per spectrum.
- **Spectrum format:** a spectrum is a column of numbers, where each value is the number of detected photons of a given energy.
  - The value in the first row corresponds to the lowest photon energy (close to zero).
  - Each subsequent row corresponds to an energy higher by a constant increment.
  - The whole spectrum usually covers an energy range from approximately 0 keV up to 20–40 keV.

#### The reference material (`NIST1412_60s`)
- A single spectrum of a reference material of known composition.
- The measurement time was 60 seconds.
- The certificate for this reference material is in the file `SRM NIST 1412_glass.pdf`.
