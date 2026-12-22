# Authenticity check with a measured dataset and figure

The dataset and figure in this example are synthetic. They were made for
this example and are labelled synthetic here. The config declares the
origin as measured so the example shows the settings a measured dataset
uses.

## What it checks

- `data/elisa_results.csv` has 48 rows with concentration and absorbance
  columns.
- `figures/figure_2.svg` is a scatter plot of the same values.
- The figure points are compared with the dataset rows.
- The axis ranges in the config give the calibration for the figure.

## Using this example

Copy `.github/biotrace.yml` and `.github/workflows/biotrace.yml` into your
repository. Change the dataset path, the figure path, the column names and
the axis ranges to match your files. Set `declared_origin` to the origin
that applies to your data. See
[the authenticity page](../../docs/authenticity.md) for every field.
