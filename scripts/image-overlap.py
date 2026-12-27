#!/usr/bin/env python3
"""Compare batch figures using local OpenCV SIFT features."""

import json
import hashlib
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import cv2
import numpy as np


def workspace_file(root, name):
    if not isinstance(name, str) or not name:
        raise ValueError("A workspace-relative file path is required")
    candidate = (root / name).resolve(strict=True)
    if not candidate.is_relative_to(root) or not candidate.is_file():
        raise ValueError(f"File is outside the workspace: {name}")
    return candidate


def caption(root, figure):
    xml_path = figure.get("article_xml")
    figure_id = figure.get("article_figure_id")
    if not xml_path and not figure_id:
        return ""
    if not xml_path or not figure_id:
        raise ValueError("article-xml and article-figure-id must be supplied together")
    xml_file = workspace_file(root, xml_path)
    if xml_file.stat().st_size > 20_000_000:
        raise ValueError("Article XML exceeds 20 MB")
    tree = ET.parse(xml_file)
    figures = [node for node in tree.iter("fig") if node.get("id") == figure_id]
    if len(figures) != 1:
        raise ValueError(f"Expected exactly one article figure {figure_id!r}")
    node = figures[0].find("caption")
    if node is None:
        raise ValueError(f"Article figure {figure_id!r} has no caption")
    return " ".join(" ".join(node.itertext()).split())


def features(root, item, figure):
    image_path = workspace_file(root, figure.get("path"))
    if image_path.stat().st_size > 50_000_000:
        raise ValueError(f"Figure exceeds 50 MB: {figure['path']}")
    expected_hash = figure.get("sha256")
    if not expected_hash or hashlib.sha256(image_path.read_bytes()).hexdigest() != expected_hash:
        raise ValueError(f"Figure differs from its report: {figure['path']}")
    image = cv2.imread(str(image_path), cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError(f"Cannot decode figure: {figure['path']}")
    height, width = image.shape
    if width * height > 40_000_000:
        raise ValueError(f"Figure exceeds 40 million pixels: {figure['path']}")
    scale = min(3.0, 3000.0 / max(width, height))
    if scale != 1:
        image = cv2.resize(
            image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC
        )
    detector = cv2.SIFT_create(nfeatures=5000, contrastThreshold=0.01)
    points, descriptors = detector.detectAndCompute(image, None)
    flipped_points, flipped_descriptors = detector.detectAndCompute(cv2.flip(image, 1), None)
    context = figure.get("context")
    if context is None:
        context = {}
    if not isinstance(context, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in context.items()
    ):
        raise ValueError(f"Figure context must be a mapping of strings: {figure['id']}")
    return {
        "item": item["id"],
        "id": figure["id"],
        "points": points,
        "descriptors": descriptors,
        "flipped_points": flipped_points,
        "flipped_descriptors": flipped_descriptors,
        "scale": scale,
        "width": width,
        "height": height,
        "caption": caption(root, figure),
        "context": context,
    }


def cell_lines(text):
    return sorted(
        set(
            match.group(1).upper()
            for match in re.finditer(
                r"\b([A-Z][A-Z0-9-]*\d[A-Z0-9-]*)\s+cells\b", text
            )
        )
    )


def description_comparison(left, right):
    differences = [
        {"field": key, "values": [left["context"][key], right["context"][key]],
         "source": "provided"}
        for key in sorted(left["context"].keys() & right["context"].keys())
        if left["context"][key].strip().casefold()
        != right["context"][key].strip().casefold()
    ]
    first, second = cell_lines(left["caption"]), cell_lines(right["caption"])
    if len(first) == len(second) == 1 and first != second:
        differences.append(
            {"field": "cell_line", "values": [first[0], second[0]],
             "source": "figure_caption"}
        )
    return differences


def compare_orientation(left, right, flipped):
    right_descriptors = right["flipped_descriptors"] if flipped else right["descriptors"]
    right_points = right["flipped_points"] if flipped else right["points"]
    if left["descriptors"] is None or right_descriptors is None:
        return None
    if len(right_descriptors) < 2:
        return None
    pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(
        left["descriptors"], right_descriptors, k=2
    )
    good = [pair[0] for pair in pairs if len(pair) == 2 and pair[0].distance < 0.75 * pair[1].distance]
    if len(good) < 12:
        return None
    source = np.float32([left["points"][m.queryIdx].pt for m in good])
    target = np.float32([right_points[m.trainIdx].pt for m in good])
    matrix, mask = cv2.findHomography(source, target, cv2.RANSAC, 6.0)
    if matrix is None or mask is None or not np.isfinite(matrix).all():
        return None
    selected = mask.ravel().astype(bool)
    count = int(selected.sum())
    if count < 12 or count / len(good) < 0.2:
        return None
    boxes = []
    for points, image in ((source[selected], left), (target[selected], right)):
        low = points.min(axis=0) / image["scale"]
        high = points.max(axis=0) / image["scale"]
        if image is right and flipped:
            low[0], high[0] = right["width"] - high[0], right["width"] - low[0]
        if (high[0] - low[0]) * (high[1] - low[1]) < image["width"] * image["height"] * 0.002:
            return None
        boxes.append([round(float(v), 1) for v in [*low, *high]])
    return {
        "kind": "image_overlap",
        "items": [left["item"], right["item"]],
        "figures": [left["id"], right["id"]],
        "inliers": count,
        "candidate_matches": len(good),
        "reflected": flipped,
        "regions_xyxy": boxes,
        "captions": [left["caption"], right["caption"]],
        "contexts": [left["context"], right["context"]],
        "description_differences": description_comparison(left, right),
    }


def compare(left, right):
    return [
        match for match in
        (compare_orientation(left, right, False), compare_orientation(left, right, True))
        if match is not None
    ]


def main():
    cv2.setRNGSeed(42)
    request = json.load(sys.stdin)
    root = Path(request["workspace"]).resolve(strict=True)
    figures = [
        features(root, item, figure)
        for item in request["items"]
        for figure in item["figures"]
    ]
    if any(figure["descriptors"] is None for figure in figures):
        raise ValueError("A figure has no detectable features; comparison is incomplete")
    pairs = [
        (left, right)
        for index, left in enumerate(figures)
        for right in figures[index + 1:]
        if left["item"] != right["item"]
    ]
    if len(pairs) > 50_000:
        raise ValueError("Image overlap exceeds the 50,000 figure-pair limit")
    matches = []
    for left, right in pairs:
        matches.extend(compare(left, right))
    json.dump(matches, sys.stdout, allow_nan=False)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, ET.ParseError, cv2.error, KeyError) as error:
        print(f"Image overlap: {error}", file=sys.stderr)
        sys.exit(1)
