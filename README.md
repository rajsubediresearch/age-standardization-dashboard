# Age Standardization Dashboard

An interactive browser-based tool for **direct** and **indirect age standardization**, designed for teaching and learning. No installation, no server, no dependencies — runs entirely in your browser.

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.20068580.svg)](https://doi.org/10.5281/zenodo.20068580)

**[→ Open the dashboard](https://rajsubediresearch.github.io/age-standardization-dashboard/)**

---

## What it does

Age standardization removes the confounding effect of age when comparing rates across populations with different age structures. This tool implements both standard methods with a focus on transparency — every computation is shown step by step alongside the results.

**Direct standardization** answers: *"If the study population had the same age structure as the standard population, what would its overall rate be?"* It applies the study population's age-specific rates to the standard population's age distribution.

**Indirect standardization** answers: *"How many events would we expect in the study population if it experienced the same age-specific rates as the standard population?"* It computes the SMR (Standardized Mortality/Morbidity Ratio) = Observed ÷ Expected.

### Statistical methods

| Output | Method |
|---|---|
| Age-standardized rate (direct) | Σ wᵢ rᵢ, with weights wᵢ from the standard population |
| 95% CI for the standardized rate | Fay & Feuer (1997) gamma method — needs the study population size in each age group |
| Crude rate (study population) | Σ events ÷ Σ persons; events derived from the age-specific rates and population sizes |
| SMR | Observed ÷ Expected |
| 95% CI for the SMR | Byar's approximation (Breslow & Day 1987), with the exact Poisson interval shown alongside |
| Indirectly standardized rate | SMR × crude rate of the standard population (weighted by the standard population sizes) |

Rates can be entered per 1,000, 10,000 or 100,000; the unit is used in every calculation.

---

## Features

### Teaching-focused design
- **Step-by-step computation** — every result panel shows the formula, each symbol defined, and your actual data substituted in
- **Color-coded populations** — blue throughout for the standard population, amber for the study population, applied consistently to input fields, column headers, metric cards, and formula substitutions
- **Plain-language interpretation** — results are explained in words, not just numbers

### Flexible age group management
- **Preset schemes** — WHO abridged (default), WHO 5-year bands, US Census broad, Working-age focused, or Custom
- **Hide/show rows** — exclude an age group from computation without deleting it (eye icon per row); useful for exploring the effect of collapsing age groups
- **Add rows** — append blank rows for custom schemes
- **Reset age groups** — restore labels from the active preset while keeping your rates
- **Reset all** — restore everything to sample data
- **Undo** — one-level undo for any destructive action

### Outputs
- Key metrics displayed as labeled cards, including 95% confidence intervals
- Plain-language interpretation that says whether the SMR's confidence interval includes 1
- Full age-group table with population-tagged column headers
- Downloadable results as **CSV**, **TXT report**, or **HTML report** — all include population tags (`[standard]` / `[study pop]`) in column names

---

## Usage

**Online** — open the live version directly in your browser:
[https://rajsubediresearch.github.io/age-standardization-dashboard/](https://rajsubediresearch.github.io/age-standardization-dashboard/)

**Locally** — download or clone this repo and open `index.html` in any modern browser. Or serve it with Python:

```bash
python -m http.server 8000
# then visit http://localhost:8000
```

---

## Files

```
index.html   main page and UI structure
style.css    styling and color system
app.js       calculation logic, rendering, and preset definitions
README.md    this file
```

---

## Cite

If you use this tool in teaching or research, please cite:

> Subedi, R. K. (2026). *Age Standardization Dashboard* [Software]. Zenodo. https://doi.org/10.5281/zenodo.20068580

This DOI always resolves to the latest version; each release also has its own version DOI on Zenodo.

### References

- Breslow NE, Day NE (1987). *Statistical Methods in Cancer Research, Vol. II: The Design and Analysis of Cohort Studies.* IARC Scientific Publications No. 82.
- Fay MP, Feuer EJ (1997). Confidence intervals for directly standardized rates: a method based on the gamma distribution. *Statistics in Medicine* 16(7):791–801.

---

## License

MIT — see [LICENSE](LICENSE).
