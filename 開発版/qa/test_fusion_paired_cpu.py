"""Scoring regressions for the paired CPU smoke. No model dependencies."""
from pathlib import Path
import runpy
import unittest

paired = runpy.run_path(str(Path(__file__).with_name("fusion-paired-cpu.py")))
score = paired["score"]
stop_reason = paired["stop_reason"]


class ScoringTests(unittest.TestCase):
    def test_format_and_content(self):
        cases = (
            ("17", "17", "number", (), (True, True)),
            ("18", "17", "number", (), (True, False)),
            ("8 + 9 = 17.", "17", "number", (), (False, True)),
            ("答えは11本です。", "11", "number", (), (False, True)),
            ("17.4", "17", "number", (), (False, False)),
            ("17 or 18", "17", "number", (), (False, False)),
            ("Wednesday", "Wednesday", "choice", ("Friday", "Wednesday"), (True, True)),
            ("Friday or Wednesday", "Wednesday", "choice", ("Friday", "Wednesday"), (False, False)),
            ("Closed on Friday and opens on Saturday.", "Saturday", "choice", ("Friday", "Saturday"), (False, True)),
            ("Opens on Friday and opens on Saturday.", "Saturday", "choice", ("Friday", "Saturday"), (False, False)),
            ('The letter "D" comes first alphabetically, followed by "K".', "D", "choice", ("D", "K"), (False, True)),
            ("K comes first. D comes first.", "D", "choice", ("D", "K"), (False, False)),
            ("d", "D", "choice", ("D", "K"), (False, True)),
        )
        for output, expected, kind, choices, result in cases:
            with self.subTest(output=output):
                self.assertEqual(score(output, expected, kind, choices), result)

    def test_termination(self):
        self.assertEqual(stop_reason([5, 2], 2, 2), "EOS")
        self.assertEqual(stop_reason([3, 4], 2, 2), "OUTPUT_CAP")
        self.assertEqual(stop_reason([], 2, 2), "OTHER")


if __name__ == "__main__":
    unittest.main()
