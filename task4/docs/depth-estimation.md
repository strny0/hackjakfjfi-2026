# Burial-Depth Estimation (`hotspots/analysis/depth.py`)

Each detected hotspot in `results/hotspots.geojson` carries four optional properties:
`depth_m`, `depth_lo_m`, `depth_hi_m`, and `depth_method` (`"l3_profile"` when constrained,
or `"not_estimated:<reason>"` with `depth_m = depth_lo_m = depth_hi_m = null` when rejected).
The AR overlay renders `dig ≈ <len>` when `depth_m` is finite and non-negative, and can
display the rejection reason from `depth_method` otherwise.

## Physics Model

Consider a point (or small, $R \ll d + h$) gamma-ray source buried at depth $d \ge 0$
under homogeneous soil of bulk density $\rho$ (default $\rho_0 = 1.6\,\text{g/cm}^3$,
configurable via `soil_density_g_cm3`), surveyed by a handheld 2"×2" NaI(Tl) detector at
height $h$ above ground (read as the median positive `Z` in the survey CSV; falls back to
`detector_height_m = 1.05` m).

At horizontal offset $r$ from the source, a primary photon travels slant path
$d\sec\theta$ through soil before entering air, where
$\sec\theta = \sqrt{r^2 + (d + h)^2} / (d + h)$. Because Compton scattering in soil shifts
photons out of the full-energy photopeak, the L3 unmixed photopeak map measures unscattered
primary flux ($B_{\text{peak}} = 1$), whereas total dose rate $H^*(10)$ includes the full
soil dose buildup factor $B_{\text{dose}}(E, \mu d \sec\theta)$ and an elevated low-energy
scatter continuum (lowering the peak-to-Compton ratio with depth). For an upright 1:1
cylindrical crystal (2"×2" NaI), angular sensitivity is nearly isotropic ($A_{\text{ang}} \approx 1$).

The normalized unscattered photopeak profile is therefore:
$$
I(r) = S \cdot \frac{\sum_k w_k e^{-\mu(E_k, \rho)\,d\sec\theta}}{\sum_k w_k e^{-\mu(E_k, \rho)\,d}}
       \cdot \frac{(d + h)^2}{r^2 + (d + h)^2} + b_0 + b_x \Delta x + b_y \Delta y,
$$
where $\mu(E_k, \rho) = (\mu/\rho)(E_k)\cdot\rho$ uses NIST XCOM silicate-soil mass
attenuation coefficients (50–3000 keV) and $w_k$ are the nuclide line intensities (for
multi-line L3 maps such as Co-60's 1173.2 + 1332.5 keV sum). The planar background
$(b_0, b_x, b_y)$ absorbs smooth spatial gradients from distant hotspots.

### Self-Collimation vs. Extended Sources

For handheld heights ($h \approx 1.05$ m) and typical gamma energies ($\mu \approx 9\text{--}24\,\text{m}^{-1}$),
$\mu h \gg 4$: increasing burial depth $d$ **narrows** the photopeak footprint and
exponentially suppresses off-axis tails via $e^{-\mu d(\sec\theta - 1)}$ (e.g. for Cs-137
at $h = 1.05$ m, HWHM shrinks from $1.05$ m at $d = 0$ to $0.735$ m at $d = 0.20$ m).
Conversely, any non-negative extended surface source convolved with the surface point-spread
function $1/(r^2 + h^2)$ can only **broaden** the profile ($\text{HWHM} \ge h$) and
preserves $1/r^2$ tails. Soil self-collimation is thus cleanly distinguishable from
surface area sources whenever spatial sampling and photopeak SNR resolve the peak shape.

## Fit, Uncertainty & Null-Return Gates

1. **Data**: Exact unsmoothed, unclipped, continuum-subtracted and leak-stripped L3 net cps
   and per-cell propagated variance are reconstructed on a local Voronoi-isolated patch
   around each hotspot ($r \le \max(6.5, \min(10, 2 R_{\text{hs}}))$ m).
2. **Profile-likelihood fit**: Weighted least squares minimizes $\chi^2(x_0, y_0, d)$ over
   $(S, b_0, b_x, b_y)$ analytically and $(x_0, y_0, d)$ numerically. Overdispersion is
   accounted for by scaling $\Delta\chi^2_{\text{eff}} = \Delta\chi^2 / \max(1, \chi^2_{\text{red}})$.
3. **Honest rejection gates** (sets `depth_m = depth_lo_m = depth_hi_m = null` and records the
   reason in `depth_method`):
   - `not_estimated:unknown_nuclide`: nuclide is `unknown` or not present in L3.
   - `not_estimated:edge_clipped`: $< 75\%$ valid grid coverage inside $r \le 2.5$ m, or fitted
     center pins against the search boundary.
   - `not_estimated:low_snr`: patch has $< 15$ valid cells, or peak cell SNR $< \text{significance\_sigma}$.
   - `not_estimated:extended`: an extended surface source (broader Lorentzian $h_{\text{eff}} > h$
     or uniform surface disk $R > 0$) fits better than a surface point source ($\Delta\chi^2 \ge 4$)
     or matches the buried fit within $\Delta\chi^2_{\text{eff}} < 4.0$.
   - `not_estimated:surface_like`: a surface point source ($d = 0$) fits within $\Delta\chi^2_{\text{eff}} < 4.0$.
   - `not_estimated:unconstrained`: upper 68 % profile-likelihood bound hits the observable ceiling
     ($8$ mfp or $1.0$ m), or total interval width exceeds $1.0$ m.
4. **68 % Confidence Interval**: Statistical bounds $[d_{\text{lo,stat}}, d_{\text{hi,stat}}]$
   from $\Delta\chi^2_{\text{eff}}(d) = 1.0$ at $\rho_0$ are combined in quadrature with a
   $\pm 15\%$ soil-density systematic ($\tau = \mu d \propto \rho d \Rightarrow d \propto 1/\rho$):
   $$
   \sigma_{\text{sys},-} = d - \frac{d}{1.15}, \qquad
   \sigma_{\text{sys},+} = \frac{d}{0.85} - d.
   $$

## Validation

Validated with `examples/prototype/t4_make_variants.py`, since removed (`git show
eec73cb^:examples/prototype/t4_make_variants.py`). It injects buried sources with
primary photopeak transmission $e^{-\mu d\sec\theta}$, soil-scattered continuum proportional
to $(B_{\text{dose}} - 1)$, and dose rate $H^*(10)$ with ANS-6.4.3 buildup $B_{\text{dose}}$,
across the original dataset, all 6 existing variants, and 3 known-depth buried variants:

| Dataset | Target Hotspot | True Depth | Estimated `depth_m` | 68 % CI (`[lo, hi]`) | Surface/Original Hotspots |
|---|---|---:|---:|---:|---|
| `original` | #1 Co-60, #2/#3 Cs-137 | surface / extended | `null` (all 3) | — | 3/3 `null` (unchanged) |
| 6 existing variants | 21 surface / edge / weak hotspots | surface / extended | `null` (all 21) | — | 0 false positives |
| `buried_cs137_20cm` | #4 Cs-137 | `0.200 m` | `0.199 m` | `[0.173, 0.234] m` | #1–#3 `null` |
| `buried_ir192_15cm` | #4 Ir-192 | `0.150 m` | `0.155 m` | `[0.135, 0.182] m` | #1–#3 `null` |
| `buried_co60_25cm` | #4 Co-60 | `0.250 m` | `0.250 m` | `[0.217, 0.294] m` | #1–#3 `null` |

Note on the original dataset: hotspot #1 (Co-60) has a wider L3 net-cps profile
($h_{\text{eff}} \approx 4.1$ m) than $h = 1.05$ m, and hotspots #2/#3 (Cs-137) are flat-topped
extended patches ($R \approx 4.5$ m); all three are honestly reported as `depth_m = null`.
