import importlib.util
import hashlib
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "image-overlap.py"
SPEC = importlib.util.spec_from_file_location("image_overlap", SCRIPT)
overlap = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(overlap)


class ImageOverlapTests(unittest.TestCase):
    def test_partial_rotated_and_reflected_image_and_unrelated_image(self):
        rng = np.random.default_rng(42)
        image = np.full((300, 360), 240, np.uint8)
        for _ in range(350):
            x = int(rng.integers(10, 350))
            y = int(rng.integers(10, 290))
            radius = int(rng.integers(2, 8))
            cv2.circle(image, (x, y), radius, int(rng.integers(0, 200)), -1)
        crop = image[45:255, 65:305]
        transformed = cv2.flip(cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE), 1)
        unrelated = rng.integers(0, 256, (240, 240), np.uint8)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            for name, pixels in (("a.png", image), ("b.png", transformed),
                                 ("c.png", unrelated)):
                self.assertTrue(cv2.imwrite(str(root / name), pixels))
            a, b, c = [
                overlap.features(root, {"id": name}, {
                    "id": name, "path": name + ".png",
                    "sha256": hashlib.sha256((root / (name + ".png")).read_bytes()).hexdigest()
                })
                for name in ("a", "b", "c")
            ]
            matches = overlap.compare(a, b)
            self.assertTrue(any(match["reflected"] and match["inliers"] >= 12
                                for match in matches))
            self.assertEqual(overlap.compare(a, c), [])
            with self.assertRaisesRegex(ValueError, "differs from its report"):
                overlap.features(root, {"id": "a"}, {
                    "id": "a", "path": "a.png", "sha256": "incorrect"
                })

    def test_caption_and_provided_description_differences(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "article.xml").write_text(
                '<article><fig id="f1"><caption><p>MG63 cells.</p></caption>'
                '</fig></article>', encoding="utf-8"
            )
            text = overlap.caption(root, {
                "article_xml": "article.xml", "article_figure_id": "f1"
            })
            left = {"caption": text, "context": {"group": "control"}}
            right = {"caption": "SW480 cells.", "context": {"group": "treated"}}
            differences = overlap.description_comparison(left, right)
            self.assertEqual({entry["field"] for entry in differences}, {"group", "cell_line"})
            with self.assertRaises(ValueError):
                overlap.caption(root, {"article_xml": "article.xml", "article_figure_id": "bad"})


if __name__ == "__main__":
    unittest.main()
