# Image forensics and batch runs

Image forensics is off unless the config turns it on:

```yaml
integrity:
  enabled: true
  declared_origin: measured
  figures:
    - id: fig1
      path: figures/fig1.png
  forensics:
    enabled: true
    mode: advisory
```

Detectors read the figure file and its pixels on the runner. No
network call is made. The detectors are metadata and generator
fingerprints, JPEG quantisation, colour palette, geometry, noise,
resampling, copy-move, spectral peaks, and an advisory
AI-generation ensemble. Error-level analysis is listed as
skipped. This build has no JPEG re-encoder, and the report says
so instead of guessing.

Signals enter the evidence pipeline as two families,
`image_forensics` with a cap of 55 and `ai_generation` with a cap
of 40. Forensics alone cannot produce the strongest verdict. A
generator fingerprint on a figure declared as simulated is
recorded as neutral. The ensemble score does not prove an image
was generated. It is a reason to ask for the source file.

## Batch runs

A batch manifest lists one item per paper:

```yaml
version: 1
items:
  - id: paper-a
    config: papers/a/.github/biotrace.yml
    report-path: biotrace-reports/a/report.json
  - id: paper-b
    config: papers/b/.github/biotrace.yml
    report-path: biotrace-reports/b/report.json
```

Set `batch-manifest` to the manifest path. Each item gets its own
report. The run writes `biotrace-batch-summary.json` with per-item
status, verdict, score, seconds, total usage, and cross-paper
duplicate figures. Identical figure hashes across items, and
perceptual hashes within four bits, are listed as duplicates.
Labels and pull request comments stay off in batch mode.

For hundreds of papers, slice the manifest across matrix jobs
with `batch-shard-index` and `batch-shard-count`, upload each
shard's reports as an artifact, then run a merge job with
`batch-merge: true` and the same manifest. Cost is shard count
times parallel jobs, so bound both. A self-hosted runner removes
the per-minute charge.

## Compare image regions across papers

The optional `batch-image-overlap: "true"` input compares local
image features across batch items, including rotated and reflected
regions. Install Python, OpenCV and NumPy on the runner; set
`batch-image-overlap-python` if `python3` is not the interpreter
containing those packages. Keep the image files available at their
reported paths during merge. BioTrace verifies their hashes against
the item reports before comparison.

For example, install the dependencies in the Python environment used
by the merge job:

```sh
python3 -m pip install "opencv-python-headless>=4.4" numpy
```

You can add `article-xml` and `article-figure-id` to a manifest item
to include a caption from a local JATS XML article. Add
`figure-context` keyed by figure ID to compare supplied descriptions:

```yaml
  - id: paper-a
    config: papers/a/.github/biotrace.yml
    report-path: biotrace-reports/a/report.json
    article-xml: papers/a/article.xml
    article-figure-id: Fig1
    figure-context:
      fig1:
        cell_line: MG63
        group: control
```

The summary lists matching regions in image pixels, feature-match
counts, captions and differences in shared context fields. It also
compares a limited set of cell-line names found in captions. Captions
can describe several panels, so review them against the matching
regions. Missing descriptions or a missing match do not establish that
the images are unrelated. A match does not establish intent.

The check performs up to 50,000 cross-paper figure comparisons and
has a 30-minute time limit. It fails rather than silently truncating
larger or slower runs. An unreadable image, missing features, absent
article file or changed image also stops the check.
For a matrix run, enable the input on the merge job after gathering
the item reports and making the original images and XML available.
This check does not change item verdicts.
