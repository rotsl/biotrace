# Authenticity check with a figure only

The figure in this example is synthetic. It was made for this example and
is labelled synthetic here.

## What it checks

- Points are read from the vector objects in `figures/scatter.svg`.
- The axis ranges in the config convert pixel positions to data values.
- Each extracted point carries an uncertainty from the axis calibration.
  Tests that use extracted points allow for that uncertainty.

Digit tests do not run on extracted values, because extraction does not
preserve the recorded form of a number.

## Using this example

Copy `.github/biotrace.yml` and `.github/workflows/biotrace.yml` into your
repository. Change the figure path and the axis ranges to match your
figure. If the axis ranges are missing and tick labels cannot be read,
points are reported in relative axis coordinates and fewer tests run.

Set `report.include_extracted_points: true` in the config to write the
extracted points to a CSV next to the report. The example config shows
the option with the default value `false`.
