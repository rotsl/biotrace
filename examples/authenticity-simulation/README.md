# Authenticity check with a declared simulation

The dataset in this example is synthetic. `analysis/simulate.py` states
how it was made: Python `random.gauss(100, 15)` with seed 42, rounded to
two decimal places.

## What it checks

- The config declares the origin as simulated.
- Seed replay tests the declared seed 42 against the supplied values.
- A match with a declared simulation is a consistent result. It is
  reported as a positive finding.

Setting a seed is normal practice for simulation and for reproducible
analysis. A seed on its own is not a concern. It becomes evidence only
when the supplied values replay from that seed and the declared origin
says the values were measured.

## Using this example

Copy `.github/biotrace.yml` and `.github/workflows/biotrace.yml` into your
repository. Change the dataset path, the code glob and the declared seeds
to match your files.
