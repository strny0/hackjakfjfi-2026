# HackFJFI 2026 Task 2

**Aviation Microdosimetry**

## Theoretical Introduction

In 1912, a balloon flight reaching an altitude of just over 5 km took place in Ústí nad Labem. During this flight, the physicist Victor Franz Hess demonstrated the existence of cosmic radiation. He was later awarded the Nobel Prize for this discovery.

Most cosmic radiation originating in space is shielded by the Earth's magnetic field and the layer of air in the Earth's atmosphere, so only a small fraction reaches the Earth's surface. Nevertheless, at altitudes of approximately 1 km and above, it begins to make a significant contribution to the total radiation exposure and poses an increased risk to anyone exposed to it for extended periods.

This represents a major obstacle to space exploration, including missions without a human crew. Without the strong shielding provided by the magnetic fields of the Earth and, to some extent, the Sun, even electronic equipment suffers from the long-term effects of cosmic radiation. Radiation exposure at typical aircraft cruising altitudes does not pose such a high risk. Nevertheless, the professional crews of all aircraft, much like radiation workers, are monitored for their radiation exposure. Their cumulative dose over the course of their careers is tracked, and measures are taken when necessary to reduce the health risks associated with this accumulated exposure.

The intensity and composition of cosmic radiation are not uniform and vary over time. Important factors include, in particular, the local intensity of the Earth's magnetic field. For example, radiation exposure is generally lower near the equator than near the poles. Solar activity also significantly affects the intensity of cosmic radiation reaching the Earth. In general, higher solar activity corresponds to lower intensity of galactic cosmic radiation. However, the Earth can occasionally be affected by various sporadic events that may cause sudden changes in local radiation exposure.

Many different types of detectors have been developed to monitor the complex radiation field produced by cosmic radiation in the atmosphere. The earliest types of detectors (such as the Geiger–Müller counter) registered only the number of ionization events. More advanced dosimetric detectors, such as semiconductor detectors, also record the energy deposited by radiation per unit mass, i.e. the absorbed dose:

$$D = \frac{E}{m}. \qquad (1)$$

From the perspective of radiation protection, however, it is important not only how much energy is deposited, but also how this energy is deposited in human tissue.

To account quantitatively for the different biological effects of various types of radiation, radiation quality factors $Q$ have been introduced. These define the equivalent dose, in a simplified form:

$$H = Q \cdot D, \qquad (2)$$

where $Q$ is the radiation quality factor, which depends on the type of radiation and its linear energy transfer. In a general radiation field, this quantity can be measured experimentally using so-called TEPC detectors (tissue-equivalent proportional counters).

In addition to the absorbed dose, these detectors also record the lineal energy spectrum, from which the nature of ionization processes can be inferred and the radiation quality factor $Q$ determined.

The lineal energy spectrum represents the statistical distribution of the detected number of particles according to their lineal energy values.

TEPC detectors are based on the principle of the so-called Fano theorem, which, in simplified terms, states that the energy deposition spectrum in two materials with the same elemental composition differs only as a function of the product of the mean radiation track length and the material density.

A TEPC is therefore essentially a cavity filled with gas whose composition is the same as, or very similar to, that of human tissue. An anode is located inside the detector cavity and is maintained at a stable voltage. Each change in this voltage corresponds to the collection of charge produced by ionizing radiation.

Since the signal from a single ionization event is usually too weak, the voltage is chosen so that the electric field in the immediate vicinity of the anode is sufficiently strong to trigger avalanche ionization, i.e. the exponential amplification of the original signal.

Despite this relatively simple construction principle, the proper engineering design of such a detector is quite complicated.

### The Hawk TEPC Detector

At the end of the 20th century, the Hawk TEPC detector was developed in cooperation with NASA. Its special design provides long-term operational stability, efficient data storage, and radiation resistance, even under such demanding conditions as spaceflight.

The entire detector has a cylindrical shape and dimensions of 35 x 65 x 20 cm. It is schematically illustrated in Figure 1. The detection chamber consists of a conductive plastic sphere made of A-150 material.

![Schematic illustration of the Hawk TEPC detector](figure1.png)

*Figure 1: Schematic illustration of the Hawk TEPC detector.*

Proper detector operation requires a number of conditions to be met, and these can practically only be verified through calibration. The detector is therefore equipped with a built-in <sup>244</sup>Cm alpha source in an openable chamber, allowing its calibration without external source of radiation. With the correct settings, the peak from the <sup>244</sup>Cm alpha source should correspond to a lineal energy of 129 keV/µm. For simplicity, assume that each 1 keV/µm shift results in an approximately proportional change of 15% in the dose.

The Hawk uses two multichannel analysers (MCAs) to record the full range of lineal energy values. One provides higher resolution at low energies, while the other has coarser resolution at higher energies.

When processing their outputs, an appropriate combination of the two spectra must be used. However, simply joining the end of one spectrum to the beginning of the other is not sufficient, as this produces an unwanted peak at the point of connection. This is caused by the way the two MCAs distribute the pulses. Each signal is counted in both spectra, regardless of its amplitude.

The Hawk TEPC has become a gold standard in radiation safety, not only for astronauts but also for atmospheric flights, including commercial aviation.

The long-term radiation resistance of the Hawk detector's electronics is primarily due to the robust design of its microelectronics. However, this also limits its computational performance. More complex data processing therefore requires post-processing.

The manufacturer supplied batch-processing files with the original versions of the detector to simplify this task. However, these do not allow users to take full advantage of modern computing power.

## Tasks

The aim of this project is to develop software tools for processing, correcting, visualising, and analysing data acquired using the Hawk TEPC detector.

1. Write a program capable of reading the `task1` file and correctly converting its data into a plain `.dat` format (see `example.dat` for a reference).

2. Write a program that generates graphical representations of the GPS coordinates (a map), the dose rate, and the dose equivalent rate as functions of time, using the data from the `task1` file.

3. Write a program that identifies problematic sections of the data. For each such section, propose an appropriate correction and, where possible, automate its application. The attached spectra (`spectra_XXX.dat`) may be used to help solve this task. Create a graphical comparison of the original and corrected data.

4. Write a program that processes the file `E1906211.222` (calibration measurement) and generates a `.dat` file containing the resulting the cumulative dose over time and the lineal energy spectrum. The idea output should be a single lineal energy spectrum covering the entire measurable range of the detector and the evolution of cumulative dose over time. The manufacturer's batch-processing tools `hwk2.exe` and `spect2.exe` should be used to solve this task.

5. Write a program that processes the file `E0001011.200` without using the manufacturer's batch-processing tools. The program should generate the dose rate and dose equivalent rate as functions of time, as well as a complete lineal energy spectrum and the evolution of the cumulative dose contributed by high-energy particles only (> 25.6 keV/µm). **Bonus task:** Perform the same analysis for `D2103241.243` and compare the results.

## Notes on the Tasks

The program may be written in any open-source programming language (for example, Python). The expected outcome is a working program, its source code, and documentation describing the methods and algorithms used. The final results should also include the processed data and graphical outputs.

The tasks are arranged in order of increasing difficulty, and you may find the later tasks too challenging. Other teams will probably face similar difficulties. It is not necessary to complete all tasks to achieve a successful result. If you have any questions about the assignment, feel free to contact us on Discord.

If a task has been completed, it will be evaluated according to the following criteria:

1. **Clarity** – the quality and readability of the code, its structure, and its documentation.
2. **Practicality** – the extent to which the developed program can be used in practice.
3. **Creativity** – the originality of the chosen solution and the approach to solving the problem.

The readability and documentation of the developed solution are therefore more important than the numerical results themselves.

You may also prepare accompanying documentation for your program, containing brief comments on how it works, the methods used, and the reasoning and hypotheses behind your approach.

If you use additional specialised software (such as EXPACS), try to integrate it with your own program as automatically as possible.

The `spcX.dat` spectra are intended exclusively for Task 3.

Getting the `.exe` files to run on modern systems is part of the challenge:) These files are operated using commands in the following format (examples):

```text
hwk2dat E0705220.846>AmBe2m.hw2
spect2 t 05may07 9:00 05may07 11:00 E0705220.846>AmBe2m.sp2
```

---

**Good luck with the tasks!**
