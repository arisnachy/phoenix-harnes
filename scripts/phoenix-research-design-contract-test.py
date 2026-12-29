"""Focused tests for contextual, user-adjustable editorial design tokens."""
import runpy
from pathlib import Path
import unittest
import json
import os
import subprocess
import sys
import tempfile
from PIL import Image

publisher = runpy.run_path(str(Path(__file__).with_name("phoenix-research-publisher.py")))
resolve = publisher["resolve_design_preset"]

class DesignContract(unittest.TestCase):
    def test_science_theme_is_not_automatically_clinical(self):
        title = "IA local: cuantización, privacidad y ejecución en el borde"
        self.assertEqual(resolve({"title": title, "document_type": "narrative_review"}, "hybrid"), "ocean_blue")
        self.assertEqual(resolve({"title": "Revisión clínica de diabetes", "document_type": "narrative_review"}, "hybrid"), "clinical_teal")
        self.assertEqual(resolve({"title": "Revisión de un fenómeno científico", "document_type": "narrative_review"}, "hybrid"), "research_violet")

    def test_explicit_preset_and_academic_norms(self):
        report = {"title": "IA local", "document_type": "narrative_review", "design_preset": "creative_coral"}
        self.assertEqual(resolve(report, "hybrid"), "creative_coral")
        self.assertEqual(resolve(report, "journal"), "academic_classic")

    def test_bounded_custom_theme_tokens(self):
        design = publisher["resolve_design_tokens"]
        report = {"title": "IA local", "document_type": "narrative_review", "design_overrides": {"accent": "#68419a", "shape": "matrix"}}
        name, tokens = design(report, "hybrid")
        self.assertEqual(name, "ocean_blue")
        self.assertEqual(tokens["accent"], "#68419a")
        self.assertEqual(tokens["shape"], "matrix")
        self.assertEqual(publisher["DESIGN_PRESETS"]["ocean_blue"]["accent"], "#257cac")
        for bare in ({"accent": "url(https://bad.example)"}, {"shape": "unknown"}, {"title": "#ffffff", "paper": "#ffffff"}, {"html": "bad"}):
            with self.assertRaises(ValueError):
                design({**report, "design_overrides": bare}, "hybrid")
        with self.assertRaises(ValueError):
            design(report, "academic")

    def test_extended_charts_use_real_data(self):
        validate = publisher["validate"]
        draw = publisher["chart_image"]
        charts = [
            {"type": "heatmap", "title": "Matriz sintetica", "source_key": "demo", "labels": ["A", "B"],
             "y_labels": ["X", "Y"], "matrix": [[0, 1], [4, 5]], "units": "Unidades"},
            {"type": "dot", "title": "Puntos sinteticos", "source_key": "demo", "labels": ["A", "B"], "values": [2, 7]},
            {"type": "step", "title": "Escalera sintetica", "source_key": "demo", "labels": ["A", "B", "C"],
             "x_values": [0, 1, 4], "values": [8, 4, 2]},
        ]
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid", "document_type": "brief",
                  "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026", "title": "Fixture", "url": "https://example.org/demo"}],
                  "charts": charts}
        validate(report)
        with tempfile.TemporaryDirectory(prefix="phoenix-figures-") as home:
            for index, chart in enumerate(charts):
                file = draw(chart, Path(home), index+1, "#68419a")
                with Image.open(file) as picture:
                    self.assertEqual(picture.size, (1200, 650))
                    self.assertGreater(len(picture.getcolors(2_000_000)), 5)
        for invalid in ({**charts[0], "matrix": [[1, 2], [3]]}, {**charts[0], "matrix": [[1, 2], [3, None]]}, {**charts[2], "x_values": [0, 4, 1]}):
            with self.assertRaises(ValueError):
                validate({**report, "charts": [invalid]})

    def test_table_citations_and_figure_sizes(self):
        rows = [["A", "@demo"], ["B", "[@demo; @second]"]]
        sources = {"demo": {"authors": "A. Author", "year": "2026"}, "second": {"authors": "B. Author", "year": "2025"}}
        order = {"demo": 1, "second": 2}
        format_cell = publisher["format_table_cell"]
        self.assertEqual(format_cell(rows[0][1], sources, "vancouver", order), "[1]")
        self.assertEqual(format_cell(rows[1][1], sources, "vancouver", order), "[1,2]")
        self.assertEqual(format_cell("a@example.org", sources, "vancouver", order), "a@example.org")
        self.assertEqual(publisher["table_cell_citation_keys"]("@demo"), ["demo"])
        self.assertEqual(publisher["visual_notes"]({"source_key":"demo", "rows":rows}, sources, "vancouver", order)[0], "Fuentes: [1], [2]")
        size = publisher["figure_width_points"]
        self.assertEqual(size({"size":"compact"}, 460), 300)
        self.assertEqual(size({}, 460), 420)
        self.assertEqual(size({"size":"wide"}, 460), 460)
        self.assertEqual(size({"size":"compact"}, 230), 230)
        with self.assertRaises(ValueError):
            size({"size":"unknown"}, 460)

    def test_actual_export_uses_the_custom_color(self):
        report = {"title": "IA local: demostracion de la portada y las figuras", "style": "vancouver",
                  "presentation": "hybrid", "document_type": "brief", "quality_profile": "educational_brief",
                  "user_requested_brief": True, "design_overrides": {"accent": "#68419a", "shape": "matrix"},
                  "sections": [{"heading": "Resumen", "text": "Documento de prueba [@demo]."}],
                  "references": [{"key": "demo", "authors": "Equipo de prueba", "year": "2026",
                                  "title": "Fixture sintetico", "url": "https://example.org/demo"}],
                  "charts": [{"type": "bar", "title": "Valores sinteticos", "source_key": "demo",
                              "labels": ["A", "B"], "values": [3, 9], "method": "Datos ficticios de prueba"}]}
        with tempfile.TemporaryDirectory(prefix="phoenix-editorial-contract-") as home:
            proc = subprocess.run([sys.executable, str(Path(__file__).with_name("phoenix-research-publisher.py"))],
                                  input=json.dumps(report), text=True, encoding="utf-8", capture_output=True,
                                  timeout=45, env={**os.environ, "HOME": home, "USERPROFILE": home})
            self.assertEqual(proc.returncode, 0, proc.stderr)
            receipt = json.loads(proc.stdout)
            self.assertEqual(receipt["design_preset"], "ocean_blue")
            for fmt in ("pdf", "docx", "html"):
                self.assertTrue(Path(receipt["files"][fmt]).is_file())
            html_file = Path(receipt["files"]["html"])
            self.assertIn("--accent:#68419a", html_file.read_text(encoding="utf-8"))
            with Image.open(html_file.parent / "figure-1.png") as figure:
                self.assertIn((104, 65, 154), {color for _, color in figure.convert("RGB").getcolors(2_000_000)})


if __name__ == "__main__":
    unittest.main()
