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

    def test_grouped_and_stacked_bars_require_aligned_observations(self):
        validate = publisher["validate"]
        chart = {"type": "grouped_bar", "title": "Comparacion sintetica", "source_key": "demo",
                 "labels": ["A", "B", "C"], "series": [{"label": "Inicio", "values": [3, -2, 5]},
                 {"label": "Final", "values": [5, 4, 7]}], "units": "Unidades"}
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid", "document_type": "brief",
                  "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026", "title": "Fixture", "url": "https://example.org/demo"}]}
        stacked = {**chart, "type": "stacked_bar", "series": [{"label": "Inicio", "values": [3, 2, 5]}, chart["series"][1]]}
        for item in (chart, stacked):
            validate({**report, "charts": [item]})
            with tempfile.TemporaryDirectory(prefix="phoenix-series-") as home:
                with Image.open(publisher["chart_image"](item, Path(home), 1, "#68419a")) as picture:
                    self.assertEqual(picture.size, (1200, 650))
                    colors = {color for _, color in picture.getcolors(2_000_000)}
                    self.assertIn((104, 65, 154), colors)
                    self.assertIn((48, 124, 148), colors)
        bad_items = [{**chart, "series": [{"label": "Inicio", "values": [1, 2]}, chart["series"][1]]},
                     {**chart, "series": [{"label": "Inicio", "values": [1, True, 3]}, chart["series"][1]]},
                     {**chart, "type": "stacked_bar"}, {**chart, "values": [1, 2, 3]},
                     {**chart, "series": [chart["series"][0], chart["series"][0]]}]
        for item in bad_items:
            with self.assertRaises(ValueError):
                validate({**report, "charts": [item]})
    def test_boxplot_displays_quantiles_and_observed_outliers(self):
        chart = {"type": "boxplot", "title": "Distribuciones sinteticas", "source_key": "demo",
                 "labels": ["A", "B"], "samples": [[1, 2, 3, 4, 5, 100], [9, 10, 10, 11, 12]],
                 "units": "Unidades", "method": "Cuartiles lineales y bigotes Tukey de 1.5 IQR"}
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid", "document_type": "brief",
                  "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026", "title": "Fixture", "url": "https://example.org/demo"}]}
        publisher["validate"]({**report, "charts": [chart]})
        self.assertEqual(publisher["box_statistics"](chart["samples"][0]), (1, 2.25, 3.5, 4.75, 5, [100]))
        self.assertEqual(publisher["box_statistics"]([3, 3, 3, 3, 3]), (3, 3, 3, 3, 3, []))
        with tempfile.TemporaryDirectory(prefix="phoenix-boxplot-") as home:
            with Image.open(publisher["chart_image"](chart, Path(home), 1, "#68419a")) as picture:
                self.assertEqual(picture.size, (1200, 650))
                self.assertIn((104, 65, 154), {color for _, color in picture.getcolors(2_000_000)})
        for invalid in ({**chart, "samples": [[1, 2, 3], [4, 5, 6]]},
                        {**chart, "samples": [[1, 2, 3, 4, True], chart["samples"][1]]},
                        {**chart, "samples": [chart["samples"][0]]}, {**chart, "values": [4, 5]},
                        {**chart, "method": ""}):
            with self.assertRaises(ValueError):
                publisher["validate"]({**report, "charts": [invalid]})
    def test_scientific_axis_uses_readable_round_ticks_and_contains_data(self):
        ticks = publisher["scientific_axis_ticks"]
        self.assertEqual(ticks(-2, 7, True), [-2, 0, 2, 4, 6, 8])
        self.assertEqual(ticks(0, 12, True), [0, 2.5, 5, 7.5, 10, 12.5])
        self.assertEqual(ticks(3, 3, False), [2, 2.5, 3, 3.5, 4])
        for values in ((-0.0008, 0.0012), (20_000, 23_000), (-7, -1)):
            steps = ticks(*values, False)
            self.assertLessEqual(steps[0], values[0])
            self.assertGreaterEqual(steps[-1], values[1])
            self.assertTrue(3 <= len(steps) <= 8)
    def test_kaplan_meier_uses_observed_events_censoring_and_risk_counts(self):
        groups = [{"label": "A", "times": [1, 2, 2, 4], "events": [True, True, False, True]},
                  {"label": "B", "times": [1, 3, 4], "events": [False, False, False]}]
        chart = {"type": "kaplan_meier", "title": "Supervivencia sintetica", "source_key": "demo",
                 "labels": ["A", "B"], "survival_groups": groups, "risk_times": [0, 1, 2, 3, 4],
                 "x_label": "Tiempo (dias)", "method": "Estimador Kaplan-Meier con censura a la derecha"}
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid", "document_type": "brief",
                  "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026", "title": "Fixture", "url": "https://example.org/demo"}]}
        publisher["validate"]({**report, "charts": [chart]})
        curve, censors, risk = publisher["kaplan_meier_statistics"](groups[0], chart["risk_times"])
        self.assertEqual(curve, [(0, 1.0), (1, .75), (2, .5), (4, 0.0)])
        self.assertEqual(censors, [(2, .5)])
        self.assertEqual(risk, [4, 4, 3, 1, 1])
        curve, censors, risk = publisher["kaplan_meier_statistics"](groups[1], chart["risk_times"])
        self.assertEqual(curve, [(0, 1.0), (4, 1.0)])
        self.assertEqual(censors, [(1, 1.0), (3, 1.0), (4, 1.0)])
        self.assertEqual(risk, [3, 3, 2, 2, 1])
        with tempfile.TemporaryDirectory(prefix="phoenix-km-") as home:
            with Image.open(publisher["chart_image"](chart, Path(home), 1, "#68419a")) as picture:
                self.assertEqual(picture.size, (1200, 650))
                colors = {color for _, color in picture.getcolors(2_000_000)}
                self.assertIn((104, 65, 154), colors)
                self.assertIn((48, 124, 148), colors)
        for invalid in ({**chart, "risk_times": [0, 3, 2]}, {**chart, "risk_times": [0, 5]},
                        {**chart, "survival_groups": [{**groups[0], "events": [True, 1, False, True]}, groups[1]]},
                        {**chart, "survival_groups": [{**groups[0], "times": [1, -1, 2, 4]}, groups[1]]},
                        {**chart, "survival_groups": [{**groups[0], "events": [True]}, groups[1]]},
                        {**chart, "values": [1, .5]}):
            with self.assertRaises(ValueError):
                publisher["validate"]({**report, "charts": [invalid]})
    def test_irregular_kaplan_meier_risk_table_has_separate_readable_time_columns(self):
        from unittest.mock import patch
        from PIL import ImageDraw
        times = [0, .00001, .00002, .1, 99, 100]
        group = {"label": "A", "times": [.00001, .1, 99, 100], "events": [True, True, False, True]}
        chart = {"type": "kaplan_meier", "title": "Intervalos irregulares", "source_key": "demo",
                 "labels": ["A"], "survival_groups": [group], "risk_times": times,
                 "x_label": "Tiempo (dias)", "method": "Estimador Kaplan-Meier"}
        original = ImageDraw.ImageDraw.text
        painted = []
        def record(draw, xy, value, *args, **kwargs):
            painted.append((xy, str(value), kwargs.get("font"), kwargs.get("anchor")))
            return original(draw, xy, value, *args, **kwargs)
        with tempfile.TemporaryDirectory(prefix="phoenix-km-irregular-") as home:
            with patch.object(ImageDraw.ImageDraw, "text", record):
                picture = publisher["chart_image"](chart, Path(home), 1)
                with Image.open(picture) as rendered:
                    self.assertEqual(rendered.size, (1200, 650))
        row = [(xy, value) for xy, value, _, _ in painted if xy[1] == 535 and value.isdigit()]
        self.assertEqual([int(value) for _, value in row], [4, 4, 3, 3, 2, 1])
        self.assertGreaterEqual(min(b[0][0]-a[0][0] for a, b in zip(row, row[1:])), 100)
        headers = [(xy, value) for xy, value, _, anchor in painted if xy[1] == 493 and anchor == "mm"]
        self.assertEqual([float(value) for _, value in headers], times)
        self.assertEqual([xy[0] for xy, _ in headers], [xy[0] for xy, _ in row])
    def test_volcano_plot_transforms_observed_p_values_without_inventing_significance(self):
        chart = {"type": "volcano", "title": "Cambios sinteticos", "source_key": "demo",
                 "labels": ["A", "B", "C", "D"], "x_values": [-2, 0, 1, 3],
                 "values": [.01, 1, .1, .001], "p_value_kind": "adjusted",
                 "method": "Datos de prueba, p ajustado declarado"}
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid",
                  "document_type": "brief", "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026",
                                  "title": "Fixture", "url": "https://example.org/demo"}]}
        publisher["validate"]({**report, "charts": [chart]})
        self.assertEqual(publisher["volcano_coordinates"](chart), [(-2, 2.0), (0, 0.0), (1, 1.0), (3, 3.0)])
        with tempfile.TemporaryDirectory(prefix="phoenix-volcano-") as home:
            with Image.open(publisher["chart_image"](chart, Path(home), 1, "#68419a")) as picture:
                self.assertEqual(picture.size, (1200, 650))
                self.assertIn((104, 65, 154), {color for _, color in picture.getcolors(2_000_000)})
        for invalid in ({**chart, "values": [0, 1, .1, .001]},
                        {**chart, "values": [2, 1, .1, .001]},
                        {**chart, "values": [True, 1, .1, .001]},
                        {**chart, "x_values": [-2, 0, 1]}, {**chart, "p_value_kind": "unknown"},
                        {**chart, "method": ""}, {**chart, "p_threshold": .05}):
            with self.assertRaises(ValueError):
                publisher["validate"]({**report, "charts": [invalid]})
    def test_multipanel_preserves_independent_sources_and_chart_validation(self):
        panels = [{"type": "bar", "title": "Conteos", "source_key": "demo",
                   "labels": ["A", "B"], "values": [2, 3], "units": "unidades"},
                  {"type": "line", "title": "Tendencia", "source_key": "other",
                   "labels": ["1", "2"], "values": [4, 5], "method": "Observaciones de prueba"}]
        chart = {"type": "multipanel", "title": "Comparacion de dos medidas", "source_key": "demo",
                 "size": "wide", "panels": panels}
        report = {"title": "Demostracion editorial", "style": "vancouver", "presentation": "hybrid",
                  "document_type": "brief", "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo; @other]."}],
                  "references": [{"key": key, "authors": "Prueba", "year": "2026", "title": key,
                                  "url": "https://example.org/"+key} for key in ("demo", "other")]}
        refs, _ = publisher["validate"]({**report, "charts": [chart]})
        notes = publisher["visual_notes"](chart, refs, "vancouver", {"demo": 1, "other": 2})
        self.assertIn("Panel A. Conteos", notes)
        self.assertIn("Panel B. Tendencia", notes)
        self.assertIn("Fuente: [2]", notes)
        with tempfile.TemporaryDirectory(prefix="phoenix-multipanel-") as home:
            with Image.open(publisher["chart_image"](chart, Path(home), 1, "#68419a")) as picture:
                self.assertEqual(picture.size, (1200, 1460))
                self.assertIn((104, 65, 154), {color for _, color in picture.getcolors(2_000_000)})
        for invalid in ({**chart, "panels": [panels[0]]}, {**chart, "panels": [panels[0], {**panels[1], "source_key": "missing"}]},
                        {**chart, "panels": [panels[0], {**panels[1], "values": [False, 5]}]},
                        {**chart, "panels": [panels[0], chart]}):
            with self.assertRaises(ValueError):
                publisher["validate"]({**report, "charts": [invalid]})
    def test_nine_panel_export_preserves_full_labels_and_independent_notes(self):
        from zipfile import ZipFile
        panels = [{"type": "bar" if i % 2 == 0 else "line", "title": "Medida " + chr(65 + i),
                   "source_key": "demo" if i % 2 == 0 else "other",
                   "labels": ["A", "B"], "values": [i + 1, i + 2],
                   "method": "Metodo independiente " + chr(65 + i)} for i in range(9)]
        chart = {"type": "multipanel", "title": "Nueve mediciones sinteticas", "source_key": "demo",
                 "size": "wide", "panels": panels}
        report = {"title": "Demostracion editorial multipanel", "style": "vancouver", "presentation": "hybrid",
                  "document_type": "brief", "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo; @other]."}],
                  "references": [{"key": key, "authors": "Prueba", "year": "2026", "title": key,
                                  "url": "https://example.org/" + key} for key in ("demo", "other")],
                  "charts": [chart]}
        refs, _ = publisher["validate"](report)
        notes = publisher["visual_notes"](chart, refs, "vancouver", {"demo": 1, "other": 2})
        self.assertIn("Panel I. Medida I", notes)
        for letter in "ABCDEFGHI":
            self.assertIn("Panel " + letter + ". Medida " + letter, notes)
        with self.assertRaises(ValueError):
            publisher["validate"]({**report, "charts": [{**chart, "panels": panels + [panels[0]]}]})
        with tempfile.TemporaryDirectory(prefix="phoenix-nine-panel-") as home:
            proc = subprocess.run([sys.executable, str(Path(__file__).with_name("phoenix-research-publisher.py"))],
                                  input=json.dumps(report), text=True, encoding="utf-8", capture_output=True,
                                  timeout=90, env={**os.environ, "HOME": home, "USERPROFILE": home})
            self.assertEqual(proc.returncode, 0, proc.stderr)
            receipt = json.loads(proc.stdout)
            self.assertEqual(receipt["visual_audit"]["figures"], 1)
            folder = Path(receipt["output_dir"])
            parts = [folder / ("figure-1-panels-" + label + ".png") for label in ("AB", "CD", "EF", "GH", "I")]
            for part in parts:
                with Image.open(part) as picture:
                    self.assertEqual(picture.size, (1200, 730 if part.stem.endswith("-I") else 1460))
            html_content = Path(receipt["files"]["html"]).read_text(encoding="utf-8")
            self.assertIn("<title>" + report["title"] + "</title>", html_content)
            self.assertIn(("/Title (" + report["title"] + ")").encode("ascii"), Path(receipt["files"]["pdf"]).read_bytes())
            with ZipFile(receipt["files"]["docx"]) as archive:
                self.assertEqual(len([n for n in archive.namelist() if n.startswith("word/media/")]), 5)
                doc_text = archive.read("word/document.xml").decode("utf-8")
            for letter in "ABCDEFGHI":
                self.assertIn("Panel " + letter + ". Medida " + letter, html_content)
                self.assertIn("Panel " + letter + ". Medida " + letter, doc_text)
                self.assertIn("Metodo independiente " + letter, html_content)
                self.assertIn("Metodo independiente " + letter, doc_text)
            self.assertGreaterEqual(receipt["pagination"]["pdf_pages"], 5)

    def test_umap_renders_supplied_embedding_and_requires_provenance(self):
        chart = {"type": "umap", "title": "Embeddings sinteticos", "source_key": "demo",
                 "labels": ["A", "A", "B", "B"], "x_values": [-2, -1, 1, 2],
                 "values": [-1, 1, -1, 1], "method": "UMAP precomputado, fixture de prueba"}
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid",
                  "document_type": "brief", "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026",
                                  "title": "Fixture", "url": "https://example.org/demo"}]}
        publisher["validate"]({**report, "charts": [chart]})
        self.assertEqual(publisher["umap_coordinates"](chart), [("A", -2, -1), ("A", -1, 1), ("B", 1, -1), ("B", 2, 1)])
        with tempfile.TemporaryDirectory(prefix="phoenix-umap-") as home:
            with Image.open(publisher["chart_image"](chart, Path(home), 1, "#68419a")) as picture:
                self.assertEqual(picture.size, (1200, 650))
                colors = {color for _, color in picture.getcolors(2_000_000)}
                self.assertIn((104, 65, 154), colors)
                self.assertIn((48, 124, 148), colors)
        for invalid in ({**chart, "method": ""}, {**chart, "labels": ["A", "B"]},
                        {**chart, "values": [1, 2, 3, True]}, {**chart, "x_values": [1, 2, 3, float("inf")]},
                        {**chart, "samples": [[1,2,3]]}):
            with self.assertRaises(ValueError):
                publisher["validate"]({**report, "charts": [invalid]})
    def test_umap_preserves_equal_spatial_units_on_both_axes(self):
        from unittest.mock import patch
        from PIL import ImageDraw
        chart = {"type": "umap", "title": "Geometria sintetica", "source_key": "demo",
                 "labels": ["A", "A", "A"], "x_values": [0, 1, 0], "values": [0, 0, 1],
                 "method": "Coordenadas sinteticas precomputadas"}
        original = ImageDraw.ImageDraw.ellipse
        centers = []
        def record(draw, bounds, *args, **kwargs):
            if kwargs.get("fill") == "#68419a" and bounds[2]-bounds[0] == 10:
                centers.append(((bounds[0]+bounds[2])/2, (bounds[1]+bounds[3])/2))
            return original(draw, bounds, *args, **kwargs)
        with tempfile.TemporaryDirectory(prefix="phoenix-umap-scale-") as home:
            with patch.object(ImageDraw.ImageDraw, "ellipse", record):
                publisher["chart_image"](chart, Path(home), 1, "#68419a")
        self.assertEqual(len(centers), 3)
        self.assertAlmostEqual(centers[1][0]-centers[0][0], centers[0][1]-centers[2][1])
    def test_violin_plot_uses_observed_samples_and_does_not_fabricate_constant_density(self):
        chart = {"type": "violin", "title": "Distribuciones sinteticas", "source_key": "demo",
                 "labels": ["A", "B"], "samples": [[-2, -1, 0, 1, 2], [3, 3, 3, 3, 3]],
                 "units": "unidades", "method": "Observaciones de prueba"}
        report = {"title": "Demostracion de figuras", "style": "vancouver", "presentation": "hybrid",
                  "document_type": "brief", "quality_profile": "educational_brief", "user_requested_brief": True,
                  "sections": [{"heading": "Resumen", "text": "Datos sinteticos [@demo]."}],
                  "references": [{"key": "demo", "authors": "Prueba", "year": "2026",
                                  "title": "Fixture", "url": "https://example.org/demo"}]}
        publisher["validate"]({**report, "charts": [chart]})
        density = publisher["violin_profile"](chart["samples"][0])
        self.assertEqual(len(density), 65)
        self.assertEqual((density[0][0], density[-1][0]), (-2, 2))
        self.assertAlmostEqual(max(width for _, width in density), 1)
        for (_, a), (_, b) in zip(density, reversed(density)):
            self.assertAlmostEqual(a, b)
        self.assertEqual(publisher["violin_profile"](chart["samples"][1]), [(3, 0.0)])
        with tempfile.TemporaryDirectory(prefix="phoenix-violin-") as home:
            with Image.open(publisher["chart_image"](chart, Path(home), 1, "#68419a")) as picture:
                self.assertEqual(picture.size, (1200, 650))
                self.assertIn((104, 65, 154), {color for _, color in picture.getcolors(2_000_000)})
        for invalid in ({**chart, "samples": [[1, 2], chart["samples"][1]]},
                        {**chart, "samples": [[1, 2, 3, 4, True], chart["samples"][1]]},
                        {**chart, "values": [1, 2]}, {**chart, "method": ""}):
            with self.assertRaises(ValueError):
                publisher["validate"]({**report, "charts": [invalid]})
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
