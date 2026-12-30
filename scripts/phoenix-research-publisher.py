#!/usr/bin/env python3
"""Phoenix Research Studio: verified report renderer, JSON on stdin/out, no external network."""
import hashlib
import html
import json
import math
import os
import re
import sys
import tempfile
import textwrap
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

try:
    from docx import Document
    from docx.shared import Cm, Inches, Pt, RGBColor
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT
    from reportlab.lib.pagesizes import A4, letter
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak, Table, TableStyle, LongTable, HRFlowable, KeepTogether, Image as PdfImage
    from reportlab.platypus.tableofcontents import TableOfContents
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from PIL import Image, ImageDraw, ImageFont
except ImportError as error:
    sys.stderr.write("RESEARCH_PUBLISH_DEPENDENCIES_MISSING: " + str(error) + "\n")
    sys.exit(4)

# A citation group can contain one or more registry keys, e.g. [@a; @b].
CITE_ANY_RE = re.compile(r"\[@([^\]\r\n]*)\]")
REF_RE = re.compile(r"\[@([A-Za-z0-9_-]{1,64}(?:\s*[,;]\s*@?[A-Za-z0-9_-]{1,64})*)\]")

def citation_keys(value):
    """Validate and extract *all* source keys, never leave unresolved [@...] in output."""
    if "[@" in value and not CITE_ANY_RE.findall(value):
        raise ValueError("Malformed citation marker in manuscript")
    keys = []
    for match in CITE_ANY_RE.finditer(value):
        token = match.group(0)
        if REF_RE.fullmatch(token) is None:
            raise ValueError("Unsupported citation group " + token[:120] +
                             ". Use [@a; @b] or [@a].")
        keys.extend(k.strip().lstrip("@") for k in re.split(r"[;,]", match.group(1)))
    if value.count("[@") != len(list(CITE_ANY_RE.finditer(value))):
        raise ValueError("Unclosed citation marker")
    return keys

def complete_research_profile(data, cited):
    """Admission gate: research isn't complete because a PDF happens to render."""
    profile = data.get("quality_profile", "professional")
    if profile not in ("professional", "professional_brief", "educational_brief"):
        raise ValueError("Invalid quality_profile")
    if profile == "professional_brief":
        if data.get("document_type") != "brief" or data.get("user_requested_brief") is not True:
            raise ValueError("professional_brief requires an explicitly requested short report")
        words = sum(len(re.findall(r"\b\w+\b", sec["text"], re.UNICODE))
                    for sec in data["sections"])
        if words < 600 or len(cited) < 5:
            raise ValueError("professional_brief requires at least 600 substantive words and 5 distinct cited sources")
        return
    if profile == "educational_brief":
        if data.get("document_type") != "brief" or data.get("user_requested_brief") is not True:
            raise ValueError("educational_brief requires explicit user_requested_brief and document_type brief")
        return
    document_type = data.get("document_type", "brief")
    if document_type == "brief":
        raise ValueError("A professional scientific investigation cannot default to a brief. "
                         "Use narrative_review, journal_manuscript, thesis, etc. "
                         "An expressly requested short demonstration requires educational_brief.")
    threshold = {
        "narrative_review": (2400, 8), "systematic_review": (3000, 10),
        "original_research": (1500, 8), "journal_manuscript": (1500, 8),
        "thesis": (8000, 15), "monograph": (4000, 12),
        "research_protocol": (1800, 8), "policy_report": (1800, 8),
    }
    min_words, min_sources = threshold.get(document_type, (2000, 8))
    total_words = sum(len(re.findall(r"\b\w+\b", sec["text"], re.UNICODE))
                      for sec in data["sections"])
    problems = []
    if total_words < min_words:
        problems.append(f"solo {total_words} palabras; perfil {document_type} exige mínimo editorial {min_words}")
    if len(cited) < min_sources:
        problems.append(f"solo {len(cited)} fuentes citadas; mínimo editorial {min_sources}")
    if document_type in ("thesis", "monograph") and not data.get("table_of_contents", True):
        problems.append("falta índice de capítulos")
    if document_type in ("narrative_review", "systematic_review", "original_research",
                         "journal_manuscript", "thesis", "monograph"):
        if not (data.get("tables") or data.get("charts")):
            problems.append("falta una tabla de evidencia o figura con fuente comprobable")
    core_kinds = {"methods", "results", "discussion"}
    for section in data["sections"]:
        kind = section_kind(section)
        words = len(re.findall(r"\b\w+\b", section["text"], re.UNICODE))
        if kind in core_kinds and words < 120:
            problems.append(f"sección {section['heading']} superficial: {words} palabras")
    # Repeated filler is not substantive writing, even if it meets a word target.
    sentences = []
    for section in data["sections"]:
        for sentence in re.split(r"[.!?]+(?:\s+|$)", section["text"]):
            canonical = " ".join(sentence.lower().split())
            if len(canonical) >= 55:
                sentences.append(canonical)
    if len(sentences) >= 15:
        duplicates = len(sentences) - len(set(sentences))
        if duplicates / len(sentences) > 0.15:
            problems.append("exceso de texto repetitivo o relleno; desarrollar contenido original y respaldado")
    if problems:
        raise ValueError("RESEARCH_QUALITY_GATE: documento incompleto: " + "; ".join(problems)
                         + ". Continuar investigando y desarrollando antes de publicar.")

NAME_RE = re.compile(r"[^a-zA-Z0-9_-]+")
MAX_CONTENT = 1000000
PRESENTATIONS = ("academic", "journal", "editorial", "hybrid")
# Reusable design tokens: deterministic, offline, provenance-safe, never an invented asset.
DESIGN_PRESETS = {
    "editorial_navy": {"navy": "#142b3a", "accent": "#117e84",
                      "highlight": "#d59a54", "paper": "#f7faf9",
                      "title": "#142b3a", "shape": "orbit"},
    "clinical_teal": {"navy": "#123d45", "accent": "#087b76",
                      "highlight": "#71c1b8", "paper": "#f6fbfa",
                      "title": "#153a41", "shape": "clinical"},
    "executive_amber": {"navy": "#262e3c", "accent": "#b47a26",
                        "highlight": "#e0b866", "paper": "#fcfaf5",
                        "title": "#262e3c", "shape": "executive"},
    "minimal_graphite": {"navy": "#282c33", "accent": "#3c5665",
                         "highlight": "#8a9ba6", "paper": "#ffffff",
                         "title": "#282c33", "shape": "minimal"},
    "creative_coral": {"navy": "#442b48", "accent": "#bd5869",
                       "highlight": "#f0ab83", "paper": "#fff8f5",
                       "title": "#442b48", "shape": "creative"},
    "journal_ink": {"navy": "#17212a", "accent": "#334c61",
                    "highlight": "#a2b6bd", "paper": "#ffffff", "title": "#17212a", "shape": "journal"},
    "research_violet": {"navy": "#242748", "accent": "#5c5996",
                        "highlight": "#bbb3da", "paper": "#faf9ff", "title": "#242748", "shape": "matrix"},
    "biotech_green": {"navy": "#17392e", "accent": "#267b59",
                      "highlight": "#93c8a6", "paper": "#f8fcf9", "title": "#17392e", "shape": "leaf"},
    "ocean_blue": {"navy": "#173249", "accent": "#257cac",
                   "highlight": "#75bfd9", "paper": "#f6fbff", "title": "#173249", "shape": "waves"},
    "terracotta_report": {"navy": "#402a2a", "accent": "#a15a42",
                          "highlight": "#d6a38b", "paper": "#fffaf5", "title": "#402a2a", "shape": "stack"},
    "clinical_white": {"navy": "#273641", "accent": "#24798c",
                       "highlight": "#8bc9cf", "paper": "#ffffff", "title": "#273641", "shape": "cross"},
}
DESIGN_PRESET_NAMES = ("auto", "academic_classic", *DESIGN_PRESETS)

SCIENTIFIC_DOCUMENTS = ("original_research", "systematic_review", "narrative_review",
                        "journal_manuscript", "research_protocol")


def resolve_design_preset(data, presentation):
    """Choose a stable topic-appropriate style; explicit user choices prevail."""
    if presentation in ("academic", "journal"):
        return "academic_classic"
    selected = data.get("design_preset", "auto")
    if selected != "auto":
        return selected
    doc_type = data.get("document_type")
    if doc_type == "policy_report":
        return "executive_amber"
    if doc_type == "thesis" and data.get("visual_preference") != "premium":
        return "minimal_graphite"
    title = unicodedata.normalize("NFKD", data.get("title", "")).lower()
    title = "".join(c for c in title if not unicodedata.combining(c))
    if any(w in title for w in ("salud", "clinica", "medicina", "neuro", "farmaco", "diabetes", "hospital")):
        return "clinical_teal"
    if any(w in title for w in ("negocio", "empresa", "mercado", "finanza", "estrateg")):
        return "executive_amber"
    if any(w in title for w in ("arte", "creativ", "diseno", "cultura", "novela")):
        return "creative_coral"
    if re.search(r"\b(?:ia|ai|inteligencia artificial|machine learning|modelo local|cuantizacion|tecnologia|informatica|software|computacion|hardware)\b", title):
        return "ocean_blue"
    if any(w in title for w in ("biotecnologia", "ecologia", "biodiversidad", "ecosistema")):
        return "biotech_green"
    if doc_type in SCIENTIFIC_DOCUMENTS or doc_type == "thesis":
        return "research_violet"
    return "editorial_navy"


def color_luminance(hex_value):
    rgb = [int(hex_value[i:i+2], 16) / 255 for i in (1, 3, 5)]
    linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in rgb]
    return sum(v * weight for v, weight in zip(linear, (0.2126, 0.7152, 0.0722)))


def contrast_ratio(first, second):
    a, b = sorted((color_luminance(first), color_luminance(second)))
    return (b + 0.05) / (a + 0.05)


def pale_accent(accent):
    return "#" + "".join(f"{round(255 * .90 + int(accent[i:i+2], 16) * .10):02x}" for i in (1, 3, 5))


def resolve_design_tokens(data, presentation):
    """A bounded, inert style contract, never arbitrary CSS or drawing code."""
    preset = resolve_design_preset(data, presentation)
    tokens = dict(DESIGN_PRESETS.get(preset, {
        "navy": "#171717", "accent": "#171717", "highlight": "#777777",
        "paper": "#ffffff", "title": "#171717", "shape": "minimal",
    }))
    overrides = data.get("design_overrides", {})
    if not isinstance(overrides, dict) or any(k not in tokens for k in overrides):
        raise ValueError("design_overrides must contain only registered design tokens")
    if overrides and presentation in ("academic", "journal"):
        raise ValueError("decorative design_overrides require hybrid or editorial presentation")
    shapes = {entry["shape"] for entry in DESIGN_PRESETS.values()}
    for key, value in overrides.items():
        if key == "shape":
            if not isinstance(value, str) or value not in shapes:
                raise ValueError("design_overrides.shape must be a registered cover composition")
        elif not isinstance(value, str) or re.fullmatch(r"#[0-9A-Fa-f]{6}", value) is None:
            raise ValueError("design color overrides require #RRGGBB hex colors")
        tokens[key] = value
    if ("title" in overrides or "paper" in overrides) and contrast_ratio(tokens["title"], tokens["paper"]) < 4.5:
        raise ValueError("title and paper colors need at least 4.5:1 contrast")
    if ("accent" in overrides or "paper" in overrides) and contrast_ratio(tokens["accent"], tokens["paper"]) < 4.5:
        raise ValueError("accent and paper colors need at least 4.5:1 contrast")
    if "navy" in overrides and contrast_ratio(tokens["navy"], "#ffffff") < 4.5:
        raise ValueError("navy cover text/background needs at least 4.5:1 white contrast")
    return preset, tokens


DOCUMENT_TYPES = ("brief", "monograph", "research_protocol", "narrative_review",
                  "systematic_review", "original_research", "thesis", "journal_manuscript", "policy_report")
SECTION_ALIASES = {
    "abstract": ("resumen", "abstract", "resumen ejecutivo", "resumen estructurado"),
    "introduction": ("introduccion", "introduction", "planteamiento del problema"),
    "framework": ("marco teorico", "theoretical framework", "revision bibliografica", "marco teorico y estado del arte"),
    "problem": ("planteamiento del problema", "problema de investigacion", "problem statement", "planteamiento del problema y justificacion"),
    "objectives": ("objetivos", "objetivos e hipotesis", "objetivo general y especificos", "objectives"),
    "methods": ("metodos", "metodologia", "methods", "methodology", "materiales y metodos"),
    "results": ("resultados", "results", "hallazgos", "findings", "sintesis de evidencia"),
    "discussion": ("discusion", "discussion", "analisis critico", "analisis"),
    "limitations": ("limitaciones", "limitations", "sesgos y limitaciones"),
    "conclusions": ("conclusiones", "conclusions", "conclusiones y recomendaciones"),
    "recommendations": ("recomendaciones", "recommendations", "implicaciones"),
    "ethics": ("consideraciones eticas", "ethics", "etica y cronograma"),
    "expected_results": ("resultados esperados", "expected results", "contribuciones esperadas"),
}
REQUIRED_SECTIONS = {
    "narrative_review": ("abstract", "introduction", "methods", "results", "discussion", "limitations", "conclusions"),
    "systematic_review": ("abstract", "introduction", "methods", "results", "discussion", "limitations", "conclusions"),
    "original_research": ("abstract", "introduction", "methods", "results", "discussion", "limitations", "conclusions"),
    "journal_manuscript": ("abstract", "introduction", "methods", "results", "discussion", "limitations", "conclusions"),
    "thesis": ("abstract", "introduction", "problem", "objectives", "framework", "methods", "results", "discussion", "conclusions", "recommendations"),
    "monograph": ("abstract", "introduction", "problem", "objectives", "framework", "methods", "discussion", "conclusions"),
    "research_protocol": ("abstract", "introduction", "problem", "objectives", "framework", "methods", "ethics", "expected_results"),
    "policy_report": ("abstract", "introduction", "methods", "results", "discussion", "limitations", "conclusions"),
}

def section_kind(section):
    if section.get("kind") in SECTION_ALIASES:
        return section["kind"]
    heading = unicodedata.normalize("NFKD", section["heading"])
    heading = "".join(c for c in heading if not unicodedata.combining(c)).lower().strip()
    heading = re.sub(r"^(?:capitulo\s+(?:[ivxlcdm]+|[0-9]+)[. :]*)|^(?:[0-9]+[. )-]*)", "", heading).strip()
    for kind, variants in SECTION_ALIASES.items():
        if heading in variants:
            return kind
    return None


VISUAL_TEXT_FIELDS = ("title", "note", "units", "method", "statistical_note",
                      "abbreviations", "x_label", "y_label", "interval_label", "alt_text", "series_label")

def validate_visual_metadata(item, kind):
    """Prevent invented or oversized statistical annotation."""
    for field in VISUAL_TEXT_FIELDS:
        if field in item and (not isinstance(item[field], str) or len(item[field]) > 1600):
            raise ValueError(kind + "." + field + " must be bounded text")
    if "sample_size" in item and (not isinstance(item["sample_size"], int)
                                  or isinstance(item["sample_size"], bool)
                                  or not 1 <= item["sample_size"] <= 1000000000):
        raise ValueError(kind + ".sample_size must be an observed positive integer")
    if "title" in item and not item["title"].strip():
        raise ValueError(kind + ".title cannot be empty")

def clean_visual_title(value):
    """Avoid mechanical duplicated prefixes such as 'Tabla 1. Tabla 1.'."""
    title = str(value).strip()
    title = re.sub(
        r"^(?:(?:tabla|table|figura|figure|gr[aá]fico)\s+\d+\s*[.\u2014:\-]\s*)+",
        "", title, flags=re.IGNORECASE,
    ).strip()
    return title or str(value).strip()


def editorial_visual_requirements(report):
    """Explicit user demands override conservative document-specific defaults."""
    requested = report.get("visual_requirements")
    if requested is not None:
        if not isinstance(requested, dict) or any(
            k not in ("min_tables", "min_charts", "min_chart_types", "max_body_words")
            or isinstance(value, bool) or not isinstance(value, int)
            or not (1 <= value <= (100000 if k == "max_body_words" else 10))
            for k, value in requested.items()
        ):
            raise ValueError("visual_requirements must be bounded integer minima/word limit")
        return requested
    if report.get("document_type") == "policy_report" and report.get("quality_profile", "professional") == "professional":
        return {"min_tables": 2, "min_charts": 3, "min_chart_types": 2}
    return {}


def table_cell_citation_keys(value):
    text = str(value).strip()
    if re.fullmatch(r"@[A-Za-z0-9_-]{1,64}", text):
        return [text[1:]]
    return citation_keys(text)


def format_table_cell(value, refs, style, numbers):
    text = str(value)
    if re.fullmatch(r"@[A-Za-z0-9_-]{1,64}", text.strip()):
        return citation_string(text.strip()[1:], refs, style, numbers)
    return format_text(text, refs, style, numbers)


def figure_width_points(chart, available):
    size = chart.get("size", "standard")
    if size not in ("compact", "standard", "wide"):
        raise ValueError("figure size must be compact, standard or wide")
    if chart.get("type") == "multipanel":
        return min(350, available)
    return min({"compact": 300, "standard": 420, "wide": available}[size], available)


def visual_notes(item, refs, style, numbers):
    """Print source, actual method and observed sample/units beneath each scientific visual."""
    keys = list(dict.fromkeys([item["source_key"], *(key for row in item.get("rows", []) for cell in row
                                                     for key in table_cell_citation_keys(cell))]))
    result = [("Fuente: " if len(keys) == 1 else "Fuentes: ") + ", ".join(
        citation_string(key, refs, style, numbers) for key in keys)]
    for key, label in (("sample_size", "Tamaño muestral (n)"),
                       ("units", "Unidades"), ("method", "Método"),
                       ("interval_label", "Intervalos"), ("statistical_note", "Análisis estadístico"),
                       ("abbreviations", "Abreviaturas"), ("note", "Nota")):
        value = item.get(key)
        if value is not None and str(value).strip():
            result.append(label + ": " + str(value))
    if item.get("type") == "multipanel":
        for letter, panel in zip("ABCDEFGHI", item["panels"]):
            result.append("Panel " + letter + ". " + clean_visual_title(panel["title"]))
            result.extend(visual_notes(panel, refs, style, numbers))
    return result

def kaplan_meier_statistics(group, risk_times):
    counts = {}
    for time, event in zip(group["times"], group["events"]):
        row = counts.setdefault(time, [0, 0])
        row[0 if event else 1] += 1
    at_risk = len(group["times"])
    survival = 1.0
    curve, censors = [(0, survival)], []
    for time, (events, censored) in sorted(counts.items()):
        if events:
            survival *= 1-events/at_risk
            curve.append((time, survival))
        if censored:
            censors.append((time, survival))
        at_risk -= events+censored
    last_time = max(group["times"])
    if curve[-1][0] < last_time:
        curve.append((last_time, survival))
    return curve, censors, [sum(time >= tick for time in group["times"]) for tick in risk_times]


def violin_profile(samples):
    """Gaussian KDE within the observed range, normalized to each group's peak."""
    low, high = min(samples), max(samples)
    if low == high:
        return [(low, 0.0)]
    span = high-low
    if not math.isfinite(span):
        raise ValueError("violin sample range is not representable")
    scaled = [(value-low)/span for value in samples]
    mean = sum(scaled)/len(scaled)
    sd = math.sqrt(sum((value-mean)**2 for value in scaled)/(len(scaled)-1))
    _, q1, _, q3, _, _ = box_statistics(scaled)
    iqr_scale = (q3-q1)/1.34
    scale = min(sd, iqr_scale) if iqr_scale > 0 else sd
    bandwidth = .9*scale*len(scaled)**(-.2)
    if bandwidth <= 0:
        bandwidth = .9*sd*len(scaled)**(-.2)
    result = []
    for index in range(65):
        fraction = index/64
        density = sum(math.exp(-.5*delta*delta) for value in scaled
                      if abs(delta := (fraction-value)/bandwidth) < 40)
        result.append((low+span*fraction, density))
    peak = max(value for _, value in result)
    return [(point, density/peak) for point, density in result]

def umap_coordinates(entry):
    """Validate supplied UMAP coordinates; never compute or infer clusters."""
    labels, xs, ys = entry.get("labels"), entry.get("x_values"), entry.get("values")
    if (not isinstance(labels, list) or not 2 <= len(labels) <= 10000
            or not isinstance(xs, list) or not isinstance(ys, list)
            or len(labels) != len(xs) or len(labels) != len(ys)
            or any(not isinstance(label, str) or not 0 < len(label.strip()) <= 18 for label in labels)
            or len(set(labels)) > 6):
        raise ValueError("UMAP requires 2-10000 aligned supplied points and up to six named groups")
    if any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v)
           or abs(v) > 1e6 or (v != 0 and abs(v) < 1e-12) for v in (*xs, *ys)):
        raise ValueError("UMAP requires finite, displayable supplied coordinates")
    if not isinstance(entry.get("method"), str) or not entry["method"].strip():
        raise ValueError("UMAP requires provenance for the supplied embedding")
    if any(key in entry for key in ("samples", "series", "matrix", "survival_groups", "risk_times",
                                    "ci_low", "ci_high", "p_value_kind")):
        raise ValueError("UMAP does not compute embeddings or infer groups")
    return list(zip(labels, xs, ys))


def volcano_coordinates(entry):
    """Project declared log2 fold changes and observed p-values, without testing significance."""
    labels, effects, probabilities = entry.get("labels"), entry.get("x_values"), entry.get("values")
    if (not isinstance(labels, list) or not 2 <= len(labels) <= 2000
            or not isinstance(effects, list) or not isinstance(probabilities, list)
            or len(labels) != len(effects) or len(labels) != len(probabilities)
            or any(not isinstance(label, str) or not 0 < len(label.strip()) <= 100 for label in labels)):
        raise ValueError("volcano requires 2-2000 aligned observed labels, log2 fold changes and p-values")
    if any(not isinstance(x, (int, float)) or isinstance(x, bool) or not math.isfinite(x) or abs(x) > 1000
           for x in effects):
        raise ValueError("volcano requires finite, displayable log2 fold changes")
    if any(not isinstance(p, (int, float)) or isinstance(p, bool) or not math.isfinite(p) or not 0 < p <= 1
           for p in probabilities):
        raise ValueError("volcano requires observed p-values in (0,1]; zero is not an exact p-value")
    if entry.get("p_value_kind") not in ("raw", "adjusted") or not isinstance(entry.get("method"), str) or not entry["method"].strip():
        raise ValueError("volcano requires documented method and declared raw or adjusted p-values")
    if any(key in entry for key in ("samples", "series", "matrix", "survival_groups", "risk_times",
                                    "ci_low", "ci_high", "p_threshold", "effect_threshold")):
        raise ValueError("volcano does not infer thresholds, significance, or other chart data")
    return [(x, -math.log10(p)) for x, p in zip(effects, probabilities)]

def validate_kaplan_meier(entry):
    groups, labels, ticks = entry.get("survival_groups"), entry.get("labels"), entry.get("risk_times")
    if (not isinstance(groups, list) or not 1 <= len(groups) <= 3 or not isinstance(labels, list)
            or len(labels) != len(groups) or any(not isinstance(label, str) or not 0 < len(label.strip()) <= 16 for label in labels)
            or len(set(labels)) != len(labels)):
        raise ValueError("Kaplan-Meier requires 1-3 uniquely named groups")
    maxima = []
    for label, group in zip(labels, groups):
        if not isinstance(group, dict) or set(group) != {"label", "times", "events"} or group["label"] != label:
            raise ValueError("Kaplan-Meier groups must match labels and contain observed times/events")
        times, events = group["times"], group["events"]
        if (not isinstance(times, list) or not 2 <= len(times) <= 2000 or not isinstance(events, list)
                or len(times) != len(events) or any(not isinstance(event, bool) for event in events)
                or any(not isinstance(time, (float, int)) or isinstance(time, bool) or not math.isfinite(time) or time < 0 for time in times)):
            raise ValueError("Kaplan-Meier needs finite nonnegative follow-up times and explicit boolean event/censor flags")
        maxima.append(max(times))
    if (not isinstance(ticks, list) or not 2 <= len(ticks) <= 6
            or any(not isinstance(t, (float, int)) or isinstance(t, bool) or not math.isfinite(t) for t in ticks)
            or ticks[0] != 0 or any(a >= b for a, b in zip(ticks, ticks[1:])) or ticks[-1] > max(maxima)):
        raise ValueError("risk_times must be 2-6 increasing observed follow-up ticks from zero")
    if any(key in entry for key in ("values", "samples", "series", "matrix", "x_values", "y_labels", "ci_low", "ci_high")):
        raise ValueError("Kaplan-Meier estimates from observed event/censor data, not supplied curves or fabricated CIs")
    if any(not isinstance(entry.get(key), str) or not entry[key].strip() for key in ("x_label", "method")):
        raise ValueError("Kaplan-Meier requires a documented method and time-axis unit")

def scientific_axis_ticks(low, high, include_zero=False):
    if include_zero:
        low, high = min(low, 0), max(high, 0)
    if low == high:
        pad = max(abs(low)*.1, 1)
        low, high = low-pad, high+pad
    raw = (high-low)/5
    if not math.isfinite(raw) or raw <= 0:
        raise ValueError("scientific chart range is not representable")
    magnitude = 10**math.floor(math.log10(raw))
    step = next(multiplier*magnitude for multiplier in (1, 2, 2.5, 5, 10) if multiplier*magnitude >= raw*(1-1e-12))
    first, last = math.floor(low/step), math.ceil(high/step)
    return [float(f"{index*step:.12g}") for index in range(first, last+1)]

def box_statistics(samples):
    values = sorted(samples)
    def quantile(p):
        index = (len(values)-1)*p
        left = math.floor(index)
        weight = index-left
        return values[left]*(1-weight)+values[math.ceil(index)]*weight
    q1, median, q3 = quantile(.25), quantile(.5), quantile(.75)
    iqr = q3-q1
    inside = [value for value in values if q1-1.5*iqr <= value <= q3+1.5*iqr]
    outside = [value for value in values if value < q1-1.5*iqr or value > q3+1.5*iqr]
    return inside[0], q1, median, q3, inside[-1], outside


def validate_boxplot(entry):
    labels, samples = entry.get("labels"), entry.get("samples")
    if (not isinstance(labels, list) or not 1 <= len(labels) <= 8
            or any(not isinstance(label, str) or not 0 < len(label.strip()) <= 28 for label in labels)
            or len(set(labels)) != len(labels)):
        raise ValueError("boxplot needs 1-8 unique readable group labels")
    if (not isinstance(samples, list) or len(samples) != len(labels)
            or any(not isinstance(group, list) or not 5 <= len(group) <= 2000
                   or any(not isinstance(value, (float, int)) or isinstance(value, bool)
                          or not math.isfinite(value) for value in group) for group in samples)):
        raise ValueError("boxplot requires 5-2000 authentic finite observations per group")
    if any(key in entry for key in ("values", "series", "matrix", "x_values", "y_labels", "ci_low", "ci_high")):
        raise ValueError("boxplot uses raw samples only; do not invent quartiles or intervals")
    if not isinstance(entry.get("method"), str) or not entry["method"].strip():
        raise ValueError("boxplot needs a documented statistical method")

def validate_series_bars(entry):
    labels, series = entry.get("labels"), entry.get("series")
    if (not isinstance(labels, list) or not 1 <= len(labels) <= 8
            or any(not isinstance(label, str) or not 0 < len(label.strip()) <= 28 for label in labels)
            or len(set(labels)) != len(labels)):
        raise ValueError("series bars require 1-8 unique readable categories")
    if not isinstance(series, list) or not 2 <= len(series) <= 4:
        raise ValueError("series bars require 2-4 observed series")
    names = []
    for row in series:
        if not isinstance(row, dict) or set(row) != {"label", "values"}:
            raise ValueError("each series must provide exactly a label and observed values")
        name, values = row["label"], row["values"]
        if not isinstance(name, str) or not 0 < len(name.strip()) <= 24 or name in names:
            raise ValueError("series labels must be unique and readable")
        names.append(name)
        if (not isinstance(values, list) or len(values) != len(labels)
                or any(not isinstance(value, (float, int)) or isinstance(value, bool)
                       or not math.isfinite(value) for value in values)):
            raise ValueError("series values must be finite and aligned to each category")
        if entry["type"] == "stacked_bar" and any(value < 0 for value in values):
            raise ValueError("stacked bars require non-negative additive observations")
    if any(key in entry for key in ("values", "matrix", "y_labels", "x_values", "ci_low", "ci_high")):
        raise ValueError("series bars use only matched series, not flat values or intervals")

def validate_heatmap(entry):
    columns, rows, matrix = entry.get("labels"), entry.get("y_labels"), entry.get("matrix")
    def valid_labels(labels):
        return (isinstance(labels, list) and 1 <= len(labels) <= 12
                and all(isinstance(label, str) and 0 < len(label.strip()) <= 25 for label in labels)
                and len(set(labels)) == len(labels))
    if not valid_labels(columns) or not valid_labels(rows) or not isinstance(matrix, list) or len(matrix) != len(rows):
        raise ValueError("heatmap requires 1-12 unique x/y labels and a matched matrix")
    if any(not isinstance(row, list) or len(row) != len(columns) or
           any(not isinstance(v, (float, int)) or isinstance(v, bool) or not math.isfinite(v) for v in row) for row in matrix):
        raise ValueError("heatmap matrix must be rectangular, finite and completely observed")
    if any(key in entry for key in ("ci_low", "ci_high", "values", "x_values")):
        raise ValueError("heatmap uses matrix, not a one-dimensional value or interval series")


def validate(data):
    if not isinstance(data, dict):
        raise ValueError("report must be an object")
    title = data.get("title")
    sections = data.get("sections")
    refs = data.get("references")
    if not isinstance(title, str) or not (5 <= len(title.strip()) <= 240):
        raise ValueError("report.title must have 5 to 240 characters")
    if not isinstance(sections, list) or not (1 <= len(sections) <= 140):
        raise ValueError("report.sections must contain 1 to 140 entries")
    if not isinstance(refs, list) or not (1 <= len(refs) <= 500):
        raise ValueError("report.references must contain 1 to 500 supplied sources")
    if data.get("document_type") == "thesis" and data.get("style") not in ("apa", "apa7", "vancouver"):
        raise ValueError("thesis citation style must be explicitly APA 7 or Vancouver")
    if data.get("style", "apa") not in ("apa", "apa7", "vancouver", "ama"):
        raise ValueError("style must be apa, apa7, vancouver or ama")
    resolved_presentation = data.get("presentation", "journal" if (data.get("document_type") == "journal_manuscript" or data.get("journal_requirements", {}).get("journal")) else ("hybrid" if data.get("quality_profile", "professional") == "professional" else "academic"))
    if data.get("quality_profile") == "professional_brief" and data.get("document_type") != "brief":
        raise ValueError("professional_brief is permitted only for explicit brief")
    if resolved_presentation not in PRESENTATIONS:
        raise ValueError("presentation must be academic, journal, editorial or hybrid")
    selected_design = data.get("design_preset", "auto")
    if selected_design not in DESIGN_PRESET_NAMES:
        raise ValueError("design_preset must be one of the registered modern design names")
    resolve_design_tokens(data, resolved_presentation)
    if data.get("visual_preference", "standard") not in ("standard", "premium"):
        raise ValueError("visual_preference must be standard or premium")
    if resolved_presentation in ("academic", "journal") and selected_design not in ("auto", "academic_classic"):
        raise ValueError("academic and journal modes cannot use decorative covers")
    if resolved_presentation not in ("academic", "journal") and selected_design == "academic_classic":
        raise ValueError("academic_classic requires academic or journal presentation")
    if data.get("document_type", "brief") not in DOCUMENT_TYPES:
        raise ValueError("unsupported document_type")
    if data.get("document_type") == "thesis":
        degree = data.get("thesis_level", data.get("level"))
        if degree is not None and degree not in ("bachelors", "masters", "doctorate"):
            raise ValueError("thesis_level must be bachelors, masters or doctorate")
    if data.get("paper", "A4") not in ("A4", "Letter"):
        raise ValueError("paper must be A4 or Letter")
    if data.get("submission_ready") is True:
        raise ValueError("submission_ready requires external journal, authorship and human review")
    page_plan = data.get("page_plan", {})
    if not isinstance(page_plan, dict):
        raise ValueError("page_plan must be an object")
    target = page_plan.get("target_pages")
    if target is not None and (isinstance(target, bool) or not isinstance(target, int) or not 1 <= target <= 350):
        raise ValueError("target_pages must be an integer between 1 and 350")
    if page_plan.get("scope", "all") not in ("all", "body"):
        raise ValueError("page_plan.scope must be all or body")
    preliminary = data.get("front_matter", {})
    if not isinstance(preliminary, dict):
        raise ValueError("front_matter must be an object")
    for field in ("approval", "originality", "dedication", "acknowledgements", "abstract_en"):
        if field in preliminary and (not isinstance(preliminary[field], str) or len(preliminary[field]) > 20000):
            raise ValueError("front_matter." + field + " must be a bounded text")
    journal = data.get("journal_requirements", {})
    if not isinstance(journal, dict):
        raise ValueError("journal_requirements must be an object")
    for limit in ("max_words", "max_abstract_words", "max_references", "max_tables_figures"):
        if limit in journal and (isinstance(journal[limit], bool) or not isinstance(journal[limit], int)
                                 or not 1 <= journal[limit] <= 100000):
            raise ValueError("journal " + limit + " must be a positive integer")
    if "journal" in journal and (not isinstance(journal["journal"], str) or len(journal["journal"]) > 120):
        raise ValueError("journal identifier invalid")
    if "max_words" in journal:
        body_words = sum(len(re.findall(r"\b\w+\b", section["text"], re.UNICODE))
                         for section in sections if section_kind(section) != "abstract")
        if body_words > journal["max_words"]:
            raise ValueError("manuscript text exceeds journal max_words: " + str(body_words))
    abstract_words = sum(len(re.findall(r"\b\w+\b", section["text"], re.UNICODE))
                         for section in sections if section_kind(section) == "abstract")
    if "max_abstract_words" in journal and abstract_words > journal["max_abstract_words"]:
        raise ValueError("abstract exceeds journal max_abstract_words: " + str(abstract_words))
    if "max_references" in journal and len(refs) > journal["max_references"]:
        raise ValueError("references exceed journal max_references")
    if "max_tables_figures" in journal and len(data.get("tables", [])) + len(data.get("charts", [])) > journal["max_tables_figures"]:
        raise ValueError("tables and figures exceed journal limit")
    institutional = data.get("institutional_rules", {})
    if not isinstance(institutional, dict):
        raise ValueError("institutional_rules must be an object")
    if institutional:
        if institutional.get("reviewed_by_user") is not True:
            raise ValueError("institutional_rules require user review of source-located candidates")
        margin = institutional.get("margin_cm")
        if margin is not None and (not isinstance(margin, (int, float)) or isinstance(margin, bool)
                                   or not math.isfinite(margin) or not 1.5 <= margin <= 4):
            raise ValueError("institutional margin_cm must be 1.5 to 4")
        minimum_references = institutional.get("min_references")
        if minimum_references is not None and (isinstance(minimum_references, bool)
            or not isinstance(minimum_references, int) or not 1 <= minimum_references <= 500):
            raise ValueError("institutional min_references must be between 1 and 500")
        spacing = institutional.get("line_spacing")
        if spacing is not None and (spacing not in (1, 1.15, 1.5, 2)):
            raise ValueError("institutional line_spacing unsupported")
        if institutional.get("font_family", "Times New Roman") not in ("Times New Roman", "Arial", "Calibri", "Georgia"):
            raise ValueError("institutional font not allowed")
    key_points = preliminary.get("key_points", [])
    if not isinstance(key_points, list) or len(key_points) > 3 or any(
        not isinstance(point, str) or len(point) > 500 or not point.strip() for point in key_points
    ):
        raise ValueError("key_points should have up to 3 nonempty statements")
    if journal.get("require_key_points") and len(key_points) != 3:
        raise ValueError("journal requires 3 verified Key Points statements")
    cover = data.get("cover", {})
    if not isinstance(cover, dict):
        raise ValueError("cover must be an object")
    authors = cover.get("authors", [])
    if not isinstance(authors, list) or len(authors) > 30:
        raise ValueError("cover.authors must be a list of at most 30 authors")
    for author in authors:
        if not isinstance(author, dict) or not isinstance(author.get("name"), str) or not author["name"].strip():
            raise ValueError("each author requires a name")
        for field in ("student_id", "affiliation", "orcid"):
            if field in author and (not isinstance(author[field], str) or len(author[field]) > 240):
                raise ValueError("author " + field + " must be a short text")
    if data.get("document_type") in ("thesis", "monograph"):
        if not cover.get("institution"):
            raise ValueError("academic manuscript requires cover.institution")
        if not authors and not cover.get("author"):
            raise ValueError("academic manuscript requires at least one author")

    keywords = data.get("keywords", [])
    if not isinstance(keywords, list) or len(keywords) > 12 or any(
        not isinstance(word, str) or not word.strip() or len(word) > 80 for word in keywords
    ):
        raise ValueError("keywords must contain up to 12 short strings")
    keys = set()
    for source in refs:
        if not isinstance(source, dict):
            raise ValueError("each reference must be an object")
        key = source.get("key")
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key) or key in keys:
            raise ValueError("reference keys must be unique")
        keys.add(key)
        for field in ("authors", "title", "year", "url"):
            if not isinstance(source.get(field), str) or not source[field].strip():
                raise ValueError("reference " + key + " missing " + field)
        if not source["url"].startswith("https://") or len(source["url"]) > 1200:
            raise ValueError("reference URLs must be HTTPS")
        if not re.fullmatch(r"(19|20)\d{2}", source["year"]):
            raise ValueError("invalid reference year")
    cited = set()
    for section in sections:
        if not isinstance(section, dict) or not isinstance(section.get("heading"), str) or not isinstance(section.get("text"), str):
            raise ValueError("sections require heading and text")
        if len(section["heading"]) > 180 or len(section["text"]) > 65000:
            raise ValueError("section exceeds safe length")
        cited.update(citation_keys(section["text"]))
    if not cited or cited - keys:
        raise ValueError("each report must cite registered source keys with [@key], unknown=" + str(sorted(cited-keys)))
    extra_sections = data.get("appendices", [])
    if not isinstance(extra_sections, list) or len(extra_sections) > 30:
        raise ValueError("appendices must be an array of up to 30 entries")
    for appendix in extra_sections:
        if not isinstance(appendix, dict) or not isinstance(appendix.get("title"), str) or not isinstance(appendix.get("text"), str):
            raise ValueError("each appendix requires title and text")
        if not appendix["title"].strip() or len(appendix["title"]) > 180 or len(appendix["text"]) > 35000:
            raise ValueError("appendix content exceeds safe bounds")
        cited.update(citation_keys(appendix["text"]))
    if cited - keys:
        raise ValueError("appendix contains unknown source keys " + str(sorted(cited-keys)))
    institution_min = data.get("institutional_rules", {}).get("min_references")
    if institution_min is not None and len(cited) < institution_min:
        raise ValueError("reviewed institution requires " + str(institution_min) +
                         " distinct cited references, found " + str(len(cited)))
    declarations = data.get("declarations", {})
    if not isinstance(declarations, dict):
        raise ValueError("declarations must be an object")
    if any(field not in ("ethics", "funding", "conflicts", "data_availability", "registration") or
           not isinstance(value, str) or len(value) > 10000
           for field, value in declarations.items()):
        raise ValueError("unsupported or oversized research declaration")
    document_type = data.get("document_type", "brief")
    section_kinds = {section_kind(section) for section in sections}
    missing = [kind for kind in REQUIRED_SECTIONS.get(document_type, ()) if kind not in section_kinds]
    if missing:
        raise ValueError(document_type + " requires missing sections: " + ", ".join(missing))
    if document_type == "systematic_review" and not data.get("systematic_review_evidence"):
        raise ValueError("systematic_review requires documented screening and extraction evidence")
    complete_research_profile(data, cited)
    if len(json.dumps(data, ensure_ascii=False)) > MAX_CONTENT:
        raise ValueError("report payload exceeds limit")
    tables = data.get("tables", [])
    if not isinstance(tables, list) or len(tables) > 25:
        raise ValueError("tables must be an array of up to 25 entries")
    for entry in tables:
        if not isinstance(entry, dict) or entry.get("source_key") not in cited:
            raise ValueError("every table must cite a source_key used in the manuscript")
        columns, rows = entry.get("columns"), entry.get("rows")
        if not isinstance(columns, list) or not 2 <= len(columns) <= 9 or not all(isinstance(x, str) and x.strip() for x in columns):
            raise ValueError("table requires 2-9 nonempty columns")
        if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
            raise ValueError("table requires 1-100 data rows")
        if any(not isinstance(row, list) or len(row) != len(columns)
               or any(not isinstance(cell, (str, int, float)) or len(str(cell)) > 550 for cell in row) for row in rows):
            raise ValueError("table row must match headers and contain simple values")
        if any(key not in cited for row in [columns, *rows] for cell in row for key in table_cell_citation_keys(cell)):
            raise ValueError("each table citation must resolve to a manuscript source")
        validate_visual_metadata(entry, "table")
    if not isinstance(data.get("charts", []), list) or len(data.get("charts", [])) > 20:
        raise ValueError("charts must be an array of up to 20 entries")
    editorial_visual_requirements(data)
    for entry in data.get("charts", []):
        if isinstance(entry, dict) and entry.get("type") == "multipanel":
            validate_visual_metadata(entry, "figure")
            if entry.get("source_key") not in cited or entry.get("size") != "wide":
                raise ValueError("multipanel requires a cited parent figure and wide size")
            panels = entry.get("panels")
            if not isinstance(panels, list) or not 2 <= len(panels) <= 9:
                raise ValueError("multipanel requires two to nine independently sourced panels")
            if any(key in entry for key in ("labels", "values", "samples", "matrix", "series", "x_values")):
                raise ValueError("multipanel data belongs to its panels")
            for panel in panels:
                if (not isinstance(panel, dict) or panel.get("type") == "multipanel"
                        or "panels" in panel or not isinstance(panel.get("title"), str)
                        or not 0 < len(panel["title"].strip()) <= 100):
                    raise ValueError("multipanel requires named, nonnested data charts")
                validate_single_chart(panel, cited)
        else:
            validate_single_chart(entry, cited)
    return {s["key"]: s for s in refs}, cited

def validate_single_chart(entry, cited):
    if not isinstance(entry, dict) or entry.get("source_key") not in cited:
        raise ValueError("each data chart must cite a referenced source_key")
    figure_width_points(entry, 420)
    kind = entry.get("type", "bar")
    if kind not in ("bar", "horizontal_bar", "line", "scatter", "forest", "lollipop", "area", "donut", "dot", "step", "heatmap", "grouped_bar", "stacked_bar", "boxplot", "kaplan_meier", "volcano", "violin", "umap"):
        raise ValueError("Unsupported chart type")
    if kind == "umap":
        validate_visual_metadata(entry, "figure")
        umap_coordinates(entry)
        return
    if kind == "volcano":
        validate_visual_metadata(entry, "figure")
        volcano_coordinates(entry)
        return
    if kind == "kaplan_meier":
        validate_visual_metadata(entry, "figure")
        validate_kaplan_meier(entry)
        return
    if kind in ("boxplot", "violin"):
        validate_visual_metadata(entry, "figure")
        validate_boxplot(entry)
        if kind == "violin" and not math.isfinite(max(v for group in entry["samples"] for v in group)-min(v for group in entry["samples"] for v in group)):
            raise ValueError("violin sample range is not representable")
        return
    if kind in ("grouped_bar", "stacked_bar"):
        validate_visual_metadata(entry, "figure")
        validate_series_bars(entry)
        return
    if kind == "heatmap":
        validate_visual_metadata(entry, "figure")
        validate_heatmap(entry)
        return
    vals = entry.get("values", [])
    labs = entry.get("labels", [])
    if not isinstance(labs, list) or not isinstance(vals, list) or not 1 <= len(vals) <= 15 or len(vals) != len(labs):
        raise ValueError("charts need 1-15 matched labels/values")
    if any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) for v in vals):
        raise ValueError("chart values must be finite authentic numbers")
    if any(not isinstance(label, str) or not label.strip() or len(label) > 100 for label in labs):
        raise ValueError("chart labels must be readable text")
    validate_visual_metadata(entry, "figure")
    if kind == "donut":
        if not 2 <= len(vals) <= 8 or any(value < 0 for value in vals) or abs(sum(vals) - 100) > 0.5:
            raise ValueError("donut requires 2-8 observed percentages totaling 100; no synthetic remainder")
        if not str(entry.get("units", "")).lower().strip() in ("%", "porcentaje", "percent"):
            raise ValueError("donut requires units=% or porcentaje")
    if kind == "area":
        if len(vals) < 3 or any(value < 0 for value in vals):
            raise ValueError("area requires at least 3 non-negative observed chronological values")
    x_values = entry.get("x_values")
    if kind == "area" and x_values is None:
        raise ValueError("area requires observed numerical x_values for a true time scale")
    if kind == "area" and any(
        left >= right for left, right in zip(x_values, x_values[1:])
    ):
        raise ValueError("area requires strictly increasing observed x_values")
    if kind in ("scatter", "step") and x_values is None:
        raise ValueError(kind + " requires actual numeric x_values")
    if x_values is not None and (not isinstance(x_values, list) or len(x_values) != len(vals) or
        any(not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) for value in x_values)):
        raise ValueError("x_values must be finite numbers aligned to observations")
    if kind == "step" and (len(vals) < 2 or any(a >= b for a, b in zip(x_values, x_values[1:]))):
        raise ValueError("step requires at least two strictly increasing x_values")
    if kind != "forest" and ("ci_low" in entry or "ci_high" in entry):
        lows, highs = entry.get("ci_low"), entry.get("ci_high")
        if not isinstance(lows, list) or not isinstance(highs, list) or len(lows) != len(vals) or len(highs) != len(vals):
            raise ValueError("error bars need aligned ci_low and ci_high")
        if any(not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in (lo, hi))
               or not lo <= estimate <= hi for lo, estimate, hi in zip(lows, vals, highs)):
            raise ValueError("error bars require ordered finite intervals")
        if not entry.get("interval_label"):
            raise ValueError("error bars require interval_label documenting the interval type")
    if kind == "forest":
        lows, highs = entry.get("ci_low"), entry.get("ci_high")
        if not isinstance(lows, list) or not isinstance(highs, list) or len(lows) != len(vals) or len(highs) != len(vals):
            raise ValueError("forest plot requires aligned ci_low and ci_high arrays")
        if any(not all(isinstance(v, (int,float)) and not isinstance(v,bool) and math.isfinite(v)
                       for v in (lo, hi)) or not lo <= estimate <= hi
               for lo, estimate, hi in zip(lows, vals, highs)):
            raise ValueError("forest plot requires finite ordered confidence intervals")
        if not isinstance(entry.get("method"), str) or not entry["method"].strip():
            raise ValueError("forest plot requires the documented effect/CI estimation method")


def citation_string(key, refs, style, index):
    ref = refs[key]
    if style == "vancouver":
        return "[" + str(index[key]) + "]"
    if style == "ama":
        return str(index[key]).translate(str.maketrans("0123456789", "⁰¹²³⁴⁵⁶⁷⁸⁹"))
    author = ref["authors"].split(",")[0].strip()
    return "(" + author + ", " + ref["year"] + ")"

def format_text(value, refs, style, order):
    def replace_group(match):
        keys = [part.strip().lstrip("@") for part in re.split(r"[;,]", match.group(1))]
        if style == "vancouver":
            return "[" + ",".join(str(order[key]) for key in keys) + "]"
        if style == "ama":
            return ",".join(citation_string(key, refs, style, order) for key in keys)
        entries = [citation_string(key, refs, style, order)[1:-1]
                   for key in sorted(keys, key=lambda key: (refs[key]["authors"], refs[key]["year"]))]
        return "(" + "; ".join(entries) + ")"
    result = REF_RE.sub(replace_group, value)
    if "[@" in result:
        raise ValueError("Unresolved manuscript citations cannot enter PDF/Word/HTML")
    return result

# Inline Markdown belongs to the manuscript, not to any output backend.
# All three document formats share one safe parsing path.
def inline_markdown_runs(value):
    pieces = []

    def push(text, bold, italic, code=False):
        if not text:
            return
        if pieces and pieces[-1][1:] == (bold, italic, code):
            previous = pieces[-1]
            pieces[-1] = (previous[0] + text, bold, italic, code)
        else:
            pieces.append((text, bold, italic, code))

    def parse(source, bold=False, italic=False):
        plain = []
        pos = 0

        def flush():
            if plain:
                push("".join(plain), bold, italic)
                plain.clear()

        while pos < len(source):
            char = source[pos]
            if char == "\\" and pos + 1 < len(source) and source[pos + 1] in ("\\", "*", "_", chr(96)):
                plain.append(source[pos + 1])
                pos += 2
                continue

            marker = None
            if char == chr(96):
                marker = char
            elif source.startswith("**", pos) or source.startswith("__", pos):
                marker = source[pos:pos + 2]
            elif char in "*_":
                marker = char

            if marker and marker.startswith("_") and pos > 0 and source[pos - 1].isalnum():
                marker = None
            if marker and source[pos + len(marker):pos + len(marker) + 1].isspace():
                marker = None

            close = -1
            if marker:
                seek = pos + len(marker)
                while True:
                    seek = source.find(marker, seek)
                    if seek < 0:
                        break
                    backslashes = 0
                    before = seek - 1
                    while before >= 0 and source[before] == "\\":
                        backslashes += 1
                        before -= 1
                    if backslashes % 2 == 0 and seek > pos + len(marker) and not source[seek - 1].isspace():
                        if not (marker.startswith("_") and seek + len(marker) < len(source)
                                and source[seek + len(marker)].isalnum()):
                            close = seek
                            break
                    seek += len(marker)

            if close < 0:
                plain.append(char)
                pos += 1
                continue

            flush()
            inner = source[pos + len(marker):close]
            if marker == chr(96):
                push(inner, bold, italic, True)
            else:
                parse(inner, bold or len(marker) == 2,
                      italic or len(marker) == 1)
            pos = close + len(marker)
        flush()

    parse(str(value))
    return pieces


def inline_markdown_html(value):
    fragments = []
    for text, bold, italic, code in inline_markdown_runs(value):
        escaped = html.escape(text)
        if code:
            escaped = "<code>" + escaped + "</code>"
        if italic:
            escaped = "<em>" + escaped + "</em>"
        if bold:
            escaped = "<strong>" + escaped + "</strong>"
        fragments.append(escaped)
    return "".join(fragments)


def inline_markdown_pdf(value):
    fragments = []
    for text, bold, italic, code in inline_markdown_runs(value):
        escaped = html.escape(text)
        if code:
            escaped = '<font name="Courier">' + escaped + "</font>"
        if italic:
            escaped = "<i>" + escaped + "</i>"
        if bold:
            escaped = "<b>" + escaped + "</b>"
        fragments.append(escaped)
    return "".join(fragments)


def add_word_inline(paragraph, value):
    for text, bold, italic, code in inline_markdown_runs(value):
        run = paragraph.add_run(text)
        if bold:
            run.bold = True
        if italic:
            run.italic = True
        if code:
            run.font.name = "Consolas"


def bibliography(ref, style, number):
    authors = ref["authors"].strip()
    year = ref["year"]
    title = ref["title"].strip()
    journal = ref.get("journal", "").strip()
    doi = ref.get("doi", "").strip()
    url = "https://doi.org/" + doi if doi else ref["url"]
    volume = str(ref.get("volume", "")).strip()
    issue = str(ref.get("issue", "")).strip()
    pages = str(ref.get("pages", "")).strip()
    if style == "vancouver":
        source = str(ref.get("journal_abbrev") or journal)
        detail = (";" + volume if volume else "") + ("(" + issue + ")" if issue else "") + (":" + pages if pages else "")
        return f"{number}. {authors}. {title}. {source}. {year}{detail}. {('doi:' + doi) if doi else url}"
    if style == "ama":
        volume = str(ref.get("volume", "")).strip()
        issue = str(ref.get("issue", "")).strip()
        pages = str(ref.get("pages", "")).strip()
        detail = (";" + volume if volume else "") + ("(" + issue + ")" if issue else "") + (":" + pages if pages else "")
        return f"{number}. {authors}. {title}. {ref.get('journal_abbrev') or journal}. {year}{detail}. {('doi:' + doi) if doi else url}"
    detail = (", " + volume if volume else "") + ("(" + issue + ")" if issue else "")
    if pages: detail += ", " + pages
    return f"{authors} ({year}). {title}. {journal}{detail}. {url}"

def multipanel_image(chart, folder, ordinal, accent):
    """Render independently sourced charts at a consistent, legible scale."""
    panel_count = len(chart["panels"])
    image = Image.new("RGB", (1200, 730 * panel_count), "white")
    draw = ImageDraw.Draw(image)
    font_file = next((p for p in ("C:/Windows/Fonts/segoeui.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf") if Path(p).is_file()), None)
    font = ImageFont.truetype(font_file, 32) if font_file else ImageFont.load_default()
    with tempfile.TemporaryDirectory(prefix="phoenix-figure-panels-") as temp:
        for index, panel in enumerate(chart["panels"]):
            y = index*730
            # Labels refer to the full, unabridged captions below the composite.
            draw.text((20, y+18), "ABCDEFGHI"[index] + ".", fill=accent, font=font)
            title = clean_visual_title(panel["title"])
            while title and draw.textlength(title, font=font) > 1100:
                title = title[:-1]
            draw.text((90, y+18), title, fill="#243442", font=font)
            path = chart_image({**panel, "size": "compact"}, Path(temp), index+1, accent)
            with Image.open(path) as part:
                if part.size != (1200, 650):
                    raise ValueError("unexpected panel dimensions")
                image.paste(part.convert("RGB"), (0, y+65))
    destination = folder / f"figure-{ordinal}.png"
    image.save(destination, dpi=(220,220))
    if panel_count > 2:
        # Keep the composite downloadable, but render bounded, non-stretched
        # continuations in documents instead of shrinking nine charts to one page.
        for start in range(0, panel_count, 2):
            end = min(start + 2, panel_count)
            letters = "ABCDEFGHI"[start:end]
            part = destination.with_name(f"{destination.stem}-panels-{letters}.png")
            image.crop((0, start * 730, 1200, end * 730)).save(part, dpi=(220,220))
    return destination


def figure_parts(chart, path):
    """One semantic figure; multiple size-bounded visual parts if necessary."""
    if chart.get("type") != "multipanel" or len(chart["panels"]) <= 2:
        return [(path, None)]
    parts = []
    for start in range(0, len(chart["panels"]), 2):
        end = min(start + 2, len(chart["panels"]))
        letters = "ABCDEFGHI"[start:end]
        parts.append((path.with_name(f"{path.stem}-panels-{letters}.png"), (start, end)))
    return parts


def figure_caption_text(chart, ix, span):
    title = f"Figura {ix}. {clean_visual_title(chart.get('title', 'Gráfico'))}"
    if span is not None:
        letters = "ABCDEFGHI"[span[0]:span[1]]
        label = letters[0] + ("–" + letters[-1] if len(letters) > 1 else "")
        title += " · Panel" + ("es " if len(letters) > 1 else " ") + label
        if span[0] > 0:
            title += " (continuación)"
    return title


def figure_part_notes(chart, refs, style, numbers, span):
    if span is None:
        return visual_notes(chart, refs, style, numbers)
    start, end = span
    # Preserve the parent's source/method exactly once. Each panel keeps its
    # complete independent notes on its respective continuation.
    notes = visual_notes({**chart, "type": "composite"}, refs, style, numbers) if start == 0 else []
    for index in range(start, end):
        panel = chart["panels"][index]
        notes.append("Panel " + "ABCDEFGHI"[index] + ". " + clean_visual_title(panel["title"]))
        notes.extend(visual_notes(panel, refs, style, numbers))
    return notes


def chart_image(chart, folder, ordinal, accent="#087783"):
    """Draw observed bars, lollipops, area, composition, trends and confidence intervals."""
    if chart.get("type") == "multipanel":
        return multipanel_image(chart, folder, ordinal, accent)
    labels, values = chart["labels"], chart.get("values", [])
    kind = chart.get("type", "bar")
    image = Image.new("RGB", (1200, 650), "white")
    draw = ImageDraw.Draw(image)
    font_file = next((p for p in (
        "C:/Windows/Fonts/segoeui.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
    ) if Path(p).is_file()), None)
    compact = chart.get("size") == "compact"
    font = ImageFont.truetype(font_file, 28 if compact else 24) if font_file else ImageFont.load_default()
    small = ImageFont.truetype(font_file, 24 if compact else 20) if font_file else ImageFont.load_default()
    ink, grid = "#243442", "#e0e7eb"
    left, right, top, bottom = 140, 1100, 75, 510

    def fmt(v):
        if v == 0 or 0.01 <= abs(v) < 1_000_000:
            return f"{v:,.2f}".rstrip("0").rstrip(".")
        return f"{v:.3g}"

    def bounds(numbers, include_zero=False):
        low, high = min(numbers), max(numbers)
        if include_zero:
            low, high = min(0, low), max(0, high)
        span = high-low
        if span == 0:
            span = max(abs(low)*0.10, 1)
            return low-span/2, high+span/2
        padding = 0.08*span
        return low-(0 if include_zero and low == 0 else padding), high+padding

    lows = chart.get("ci_low", values)
    highs = chart.get("ci_high", values)
    all_values = [*values, *lows, *highs]
    if kind == "heatmap":
        row_labels, matrix = chart["y_labels"], chart["matrix"]
        measured = [value for row in matrix for value in row]
        low, high = min(measured), max(measured)
        rgb = tuple(int(accent[i:i+2], 16) for i in (1, 3, 5))
        x0, x1, y0, y1 = 245, 930, 95, 500
        cw, ch = (x1-x0)/len(labels), (y1-y0)/len(row_labels)
        def shade(t):
            return tuple(round(248+(component-248)*t) for component in rgb)
        for i, label in enumerate(labels):
            lines = textwrap.wrap(label, width=max(4, int(cw/(12 if compact else 10))))
            draw.multiline_text((x0+(i+.5)*cw, y1+12), "\n".join(lines), fill=ink, font=small, anchor="ma", align="center", spacing=2)
        for j, label in enumerate(row_labels):
            lines = textwrap.wrap(label, width=18 if compact else 23)
            draw.multiline_text((x0-12, y0+(j+.5)*ch), "\n".join(lines), fill=ink, font=small, anchor="rm", align="right", spacing=2)
            for i, value in enumerate(matrix[j]):
                t = (value-low)/(high-low) if high > low else .5
                fill = shade(t)
                draw.rectangle((x0+i*cw, y0+j*ch, x0+(i+1)*cw, y0+(j+1)*ch), fill=fill, outline="white", width=2)
                if cw >= 60 and ch >= 25:
                    luminance = color_luminance("#"+"".join(f"{c:02x}" for c in fill))
                    draw.text((x0+(i+.5)*cw, y0+(j+.5)*ch), fmt(value), fill="white" if luminance < .18 else "#17212a", font=small, anchor="mm")
        if high == low:
            draw.rectangle((1000, 140, 1030, 170), fill=shade(.5))
            draw.text((1040, 155), fmt(low), fill=ink, font=small, anchor="lm")
        else:
            for j in range(200):
                y = 140+j
                draw.line((1000, y, 1030, y), fill=shade(1-j/199), width=1)
            draw.text((1040, 140), fmt(high), fill=ink, font=small, anchor="lm")
            draw.text((1040, 339), fmt(low), fill=ink, font=small, anchor="lm")
        draw.text((1020, 365), str(chart.get("units") or "Valor")[:22], fill=ink, font=small, anchor="mt")
        draw.text(((x0+x1)/2, 575), str(chart.get("x_label") or "")[:60], fill=ink, font=font, anchor="mt")
        if chart.get("y_label"):
            draw.text((15, 22), str(chart["y_label"])[:60], fill=ink, font=font)
    elif kind == "umap":
        points = umap_coordinates(chart)
        groups = list(dict.fromkeys(label for label, _, _ in points))
        palette = [accent, *[color for color in ("#307c94", "#c38c37", "#62758f", "#b74b6e", "#417c55", "#584d7a")
                             if color.lower() != accent.lower()]]
        colors = dict(zip(groups, palette))
        xs, ys = [x for _, x, _ in points], [y for _, _, y in points]
        # A UMAP is a spatial embedding: never stretch one axis independently.
        xticks = scientific_axis_ticks(min(xs), max(xs), True)
        yticks = scientific_axis_ticks(min(ys), max(ys), True)
        xspan, yspan = xticks[-1]-xticks[0], yticks[-1]-yticks[0]
        scale = min(960/xspan, 365/yspan)
        left, right = 620-xspan*scale/2, 620+xspan*scale/2
        top, bottom = 267.5-yspan*scale/2, 267.5+yspan*scale/2
        xx = lambda x: left+(x-xticks[0])*scale
        yy = lambda y: bottom-(y-yticks[0])*scale
        for y in yticks:
            draw.line((left, yy(y), right, yy(y)), fill=grid, width=2)
            draw.text((left-12, yy(y)), fmt(y), fill=ink, font=small, anchor="rm")
        for x in xticks:
            draw.line((xx(x), bottom, xx(x), bottom+7), fill=ink, width=2)
            draw.text((xx(x), bottom+12), fmt(x), fill=ink, font=small, anchor="mt")
        draw.line((left, top, left, bottom), fill=ink, width=2)
        draw.line((left, bottom, right, bottom), fill=ink, width=2)
        radius = 3 if len(points) > 1000 else 5
        for group, x, y in points:
            px, py = xx(x), yy(y)
            draw.ellipse((px-radius, py-radius, px+radius, py+radius), fill=colors[group])
        draw.text((left, 30), "UMAP 2", fill=ink, font=font)
        draw.text(((left+right)/2, 495), "UMAP 1", fill=ink, font=font, anchor="mt")
        for index, group in enumerate(groups):
            x, y = 140+(index%3)*320, 542+(index//3)*34
            draw.ellipse((x, y-5, x+12, y+7), fill=colors[group])
            draw.text((x+20, y), group, fill=ink, font=small, anchor="lm")
        draw.text(((left+right)/2, 621), "Coordenadas y grupos suministrados; no inferidos.", fill=ink, font=small, anchor="mt")
    elif kind == "volcano":
        points = volcano_coordinates(chart)
        xs, ys = zip(*points)
        xticks = scientific_axis_ticks(min(xs), max(xs), True)
        yticks = scientific_axis_ticks(0, max(ys) or 1, True)
        left, right, top, bottom = 140, 1100, 100, 510
        xx = lambda value: left+(value-xticks[0])/(xticks[-1]-xticks[0])*(right-left)
        yy = lambda value: bottom-value/yticks[-1]*(bottom-top)
        for y in yticks:
            draw.line((left, yy(y), right, yy(y)), fill=grid, width=2)
            draw.text((left-12, yy(y)), fmt(y), fill=ink, font=small, anchor="rm")
        draw.line((left, top, left, bottom), fill=ink, width=2)
        draw.line((left, bottom, right, bottom), fill=ink, width=2)
        draw.line((xx(0), top, xx(0), bottom), fill="#a5b4bf", width=2)
        for x in xticks:
            draw.line((xx(x), bottom, xx(x), bottom+7), fill=ink, width=2)
            draw.text((xx(x), bottom+12), fmt(x), fill=ink, font=small, anchor="mt")
        for x, y in points:
            px, py = xx(x), yy(y)
            draw.ellipse((px-5, py-5, px+5, py+5), fill=accent)
        p_label = "p ajustado" if chart["p_value_kind"] == "adjusted" else "p sin ajustar"
        draw.text((left, 55), f"-log10({p_label})", fill=ink, font=font)
        draw.text(((left+right)/2, 565), "Cambio log2 (fold change)", fill=ink, font=font, anchor="mt")
        draw.text(((left+right)/2, 610), "Sin umbrales de significación inferidos", fill=ink, font=small, anchor="mt")
    elif kind == "kaplan_meier":
        groups, ticks = chart["survival_groups"], chart["risk_times"]
        palette = [accent, *[color for color in ("#307c94", "#c38c37", "#62758f") if color.lower() != accent.lower()]]
        left, right, top, bottom = 205, 1100, 100, 395
        max_time = max(max(group["times"]) for group in groups)
        axis_ticks = scientific_axis_ticks(0, max_time, True)
        xx = lambda time: left+(time/axis_ticks[-1])*(right-left)
        # Risk counts are a table, not points on a numeric axis. Explicit time
        # headings preserve irregular observation intervals without overlapping.
        risk_x = [left+i*(right-left)/(len(ticks)-1) for i in range(len(ticks))]
        yy = lambda survival: bottom-survival*(bottom-top)
        for i in range(6):
            p = i/5
            draw.line((left, yy(p), right, yy(p)), fill=grid, width=2)
            draw.text((left-12, yy(p)), fmt(p), fill=ink, font=small, anchor="rm")
        draw.line((left, top, left, bottom), fill=ink, width=2)
        draw.line((left, bottom, right, bottom), fill=ink, width=2)
        draw.text((left, top-13), "Probabilidad de supervivencia", fill=ink, font=small, anchor="lb")
        for tick in axis_ticks:
            x = xx(tick)
            draw.line((x, bottom, x, bottom+7), fill=ink, width=2)
            draw.text((x, bottom+13), fmt(tick), fill=ink, font=small, anchor="mt")
        draw.text(((left+right)/2, 450), chart["x_label"][:70], fill=ink, font=font, anchor="mt")
        draw.text((15, 493), "En riesgo", fill=ink, font=small)
        header_width = (right-left)/(len(ticks)-1)-16
        for x, tick in zip(risk_x, ticks):
            label = str(tick)
            header_font = small
            if font_file:
                font_size = small.size
                while font_size > 12 and draw.textlength(label, font=header_font) > header_width:
                    font_size -= 1
                    header_font = ImageFont.truetype(font_file, font_size)
            draw.text((x, 493), label, fill=ink, font=header_font, anchor="mm")
        for j, group in enumerate(groups):
            color = palette[j]
            curve, censors, risk = kaplan_meier_statistics(group, ticks)
            for (t0, p0), (t1, p1) in zip(curve, curve[1:]):
                draw.line((xx(t0), yy(p0), xx(t1), yy(p0), xx(t1), yy(p1)), fill=color, width=4)
            for time, survival in censors:
                x, y = xx(time), yy(survival)
                draw.line((x-5, y, x+5, y), fill=color, width=2)
                draw.line((x, y-7, x, y+7), fill=color, width=2)
            legend_x = 150+j*325
            draw.line((legend_x, 35, legend_x+30, 35), fill=color, width=4)
            draw.text((legend_x+40, 35), group["label"], fill=ink, font=small, anchor="lm")
            row_y = 535+j*31
            draw.text((15, row_y), group["label"], fill=color, font=small, anchor="lm")
            for x, count in zip(risk_x, risk):
                draw.text((x, row_y), str(count), fill=ink, font=small, anchor="mm")
        draw.text(((left+right)/2, 631), "+ censura; en riesgo justo antes de cada tiempo; sin IC estimados", fill=ink, font=small, anchor="mt")
    elif kind == "violin":
        samples = chart["samples"]
        measured = [v for group in samples for v in group]
        ticks = scientific_axis_ticks(min(measured), max(measured))
        low, high = ticks[0], ticks[-1]
        top, bottom = 75, 460
        yy = lambda value: bottom-(value-low)/(high-low)*(bottom-top)
        for value in ticks:
            y = yy(value)
            draw.line((left, y, right, y), fill=grid, width=2)
            draw.text((left-12, y), fmt(value), fill=ink, font=small, anchor="rm")
        draw.line((left, top, left, bottom), fill=ink, width=2)
        draw.line((left, bottom, right, bottom), fill=ink, width=2)
        step = (right-left)/len(samples)
        rgb = tuple(int(accent[i:i+2], 16) for i in (1, 3, 5))
        tint = tuple(round(250*.6+component*.4) for component in rgb)
        for index, group in enumerate(samples):
            x = left+(index+.5)*step
            half = min(125, step*.39)
            density = violin_profile(group)
            if len(density) == 1:
                y = yy(density[0][0])
                draw.line((x-half*.4, y, x+half*.4, y), fill=accent, width=5)
            else:
                positive = [(x+half*width, yy(value)) for value, width in density]
                negative = [(x-half*width, yy(value)) for value, width in reversed(density)]
                draw.polygon(positive+negative, fill=tint, outline=accent, width=2)
                _, q1, median, q3, _, _ = box_statistics(group)
                draw.line((x, yy(q1), x, yy(q3)), fill=ink, width=5)
                draw.line((x-13, yy(median), x+13, yy(median)), fill=ink, width=5)
            caption = "\n".join(textwrap.wrap(labels[index], width=max(4, int(step/11))))
            draw.multiline_text((x, bottom+12), caption+"\n(n="+str(len(group))+")",
                                fill=ink, font=small, anchor="ma", align="center")
        if chart.get("y_label") or chart.get("units"):
            draw.text((15, 22), (chart.get("y_label") or chart.get("units"))[:70], fill=ink, font=font)
        draw.text(((left+right)/2, 590), "KDE gaussiano; ancho relativo al pico de cada grupo; rango observado",
                  fill=ink, font=small, anchor="mt")
        draw.text(((left+right)/2, 620), "Mediana y Q1-Q3; grupos constantes: una línea", fill=ink, font=small, anchor="mt")
    elif kind == "boxplot":
        samples = chart["samples"]
        measured = [v for group in samples for v in group]
        ticks = scientific_axis_ticks(min(measured), max(measured))
        low, high = ticks[0], ticks[-1]
        top, bottom = 75, 460
        yy = lambda value: bottom-(value-low)/(high-low)*(bottom-top)
        for v in ticks:
            y = yy(v)
            draw.line((left, y, right, y), fill=grid, width=2)
            draw.text((left-12, y), fmt(v), fill=ink, font=small, anchor="rm")
        draw.line((left, top, left, bottom), fill=ink, width=2)
        draw.line((left, bottom, right, bottom), fill=ink, width=2)
        step = (right-left)/len(labels)
        rgb = tuple(int(accent[i:i+2], 16) for i in (1, 3, 5))
        tint = tuple(round(245*.65 + component*.35) for component in rgb)
        for index, group in enumerate(samples):
            whisker_low, q1, median, q3, whisker_high, outliers = box_statistics(group)
            x = left+(index+.5)*step
            half = min(65, step*.27)
            draw.line((x, yy(whisker_low), x, yy(whisker_high)), fill=accent, width=3)
            for value in (whisker_low, whisker_high):
                draw.line((x-half*.55, yy(value), x+half*.55, yy(value)), fill=accent, width=3)
            draw.rectangle((x-half, yy(q3), x+half, yy(q1)), fill=tint, outline=accent, width=3)
            draw.line((x-half, yy(median), x+half, yy(median)), fill=ink, width=4)
            for value in outliers:
                y = yy(value)
                draw.ellipse((x-5, y-5, x+5, y+5), outline=accent, width=2)
            caption = "\n".join(textwrap.wrap(labels[index], width=max(4, int(step/11))))
            draw.multiline_text((x, bottom+12), caption+"\n(n="+str(len(group))+")", fill=ink, font=small, anchor="ma", align="center")
        if chart.get("y_label") or chart.get("units"):
            draw.text((15, 22), (chart.get("y_label") or chart.get("units"))[:70], fill=ink, font=font)
        draw.text(((left+right)/2, 590), "Mediana, Q1–Q3; bigotes de Tukey 1,5 IQR; círculos: atípicos", fill=ink, font=small, anchor="mt")
    elif kind in ("grouped_bar", "stacked_bar"):
        series = chart["series"]
        palette = [accent, *[color for color in ("#307c94", "#c38c37", "#62758f", "#658d66") if color.lower() != accent.lower()]]
        totals = [sum(row["values"][i] for row in series) for i in range(len(labels))]
        measured = totals if kind == "stacked_bar" else [v for row in series for v in row["values"]]
        ticks = scientific_axis_ticks(min(measured), max(measured), True)
        low, high = ticks[0], ticks[-1]
        top, bottom = 120, 475
        yy = lambda value: bottom-(value-low)/(high-low)*(bottom-top)
        for v in ticks:
            y = yy(v)
            draw.line((left, y, right, y), fill=grid, width=2)
            draw.text((left-12, y), fmt(v), fill=ink, font=small, anchor="rm")
        draw.line((left, top, left, bottom), fill=ink, width=2)
        draw.line((left, yy(0), right, yy(0)), fill=ink, width=2)
        category = (right-left)/len(labels)
        for i, label in enumerate(labels):
            center = left+(i+.5)*category
            if kind == "stacked_bar":
                running = 0
                for j, row in enumerate(series):
                    height = row["values"][i]
                    if height:
                        draw.rectangle((center-category*.27, yy(running+height), center+category*.27, yy(running)), fill=palette[j])
                    running += height
            else:
                width = category*.66/len(series)
                for j, row in enumerate(series):
                    x = center-category*.33+j*width
                    value = row["values"][i]
                    if value:
                        draw.rectangle((x+2, min(yy(0), yy(value)), x+width-2, max(yy(0), yy(value))), fill=palette[j])
            lines = textwrap.wrap(label, width=max(4, int(category/11)))
            draw.multiline_text((center, bottom+14), "\n".join(lines), fill=ink, font=small, anchor="ma", align="center", spacing=1)
        for j, row in enumerate(series):
            x, y = 155+(j%2)*475, 35+(j//2)*35
            draw.rectangle((x, y, x+24, y+22), fill=palette[j])
            draw.text((x+34, y+11), row["label"], fill=ink, font=small, anchor="lm")
        if chart.get("y_label") or chart.get("units"):
            draw.text((left, 98), (chart.get("y_label") or chart.get("units"))[:70], fill=ink, font=small, anchor="lb")
        draw.text(((left+right)/2, 610), (chart.get("x_label") or "Categoría")[:68], fill=ink, font=font, anchor="mt")
    elif kind == "donut":
        # Donuts are only permitted for independently sourced, exhaustive 100% compositions.
        palette = [accent, "#307c94", "#d3a35f", "#62758f", "#8da69c",
                   "#b27d82", "#b4a4bf", "#7f9e60"]
        angle = -90.0
        for i, (label, value) in enumerate(zip(labels, values)):
            end = angle + value * 3.6
            draw.pieslice((215, 80, 640, 505), angle, end, fill=palette[i])
            yy_legend = 115 + i * 49
            draw.rectangle((735, yy_legend, 757, yy_legend + 22), fill=palette[i])
            draw.text((775, yy_legend), str(label)[:24] + "  " + fmt(value) + "%",
                      fill=ink, font=font)
            angle = end
        draw.ellipse((335, 200, 520, 385), fill="white")
        draw.text((393, 278), "100%", fill=ink, font=font)
        draw.text((390, 565), "Composición porcentual observada", fill=ink, font=font)
    elif kind in ("forest", "horizontal_bar", "lollipop", "dot"):
        low, high = bounds(all_values, kind in ("horizontal_bar", "lollipop"))
        x_left, x_right = 330, 970
        xx = lambda v: x_left + (v-low)/(high-low)*(x_right-x_left)
        for i in range(6):
            v = low+(high-low)*i/5
            x = xx(v)
            draw.line((x,top,x,bottom), fill=grid, width=2)
            draw.text((x-19,bottom+12), fmt(v), fill=ink, font=small)
        if kind == "forest":
            null_value = chart.get("null_value", 1)
            if isinstance(null_value,(int,float)) and not isinstance(null_value,bool) and math.isfinite(null_value) and low <= null_value <= high:
                draw.line((xx(null_value),top,xx(null_value),bottom), fill="#7c8b96", width=3)
        elif low <= 0 <= high:
            draw.line((xx(0),top,xx(0),bottom), fill=ink, width=3)
        spacing = (bottom-top)/len(values)
        for i,(label,v) in enumerate(zip(labels,values)):
            y = top+(i+.5)*spacing
            draw.text((10,y-10),str(label)[:31],fill=ink,font=small)
            if kind == "forest":
                lo,hi = lows[i],highs[i]
                draw.line((xx(lo),y,xx(hi),y),fill=accent,width=4)
                for bound in (lo,hi):
                    draw.line((xx(bound),y-7,xx(bound),y+7),fill=accent,width=2)
                draw.rectangle((xx(v)-7,y-7,xx(v)+7,y+7),fill=accent)
                draw.text((985,y-10),f"{fmt(v)} [{fmt(lo)}, {fmt(hi)}]",fill=ink,font=small)
            elif kind == "dot":
                if "ci_low" in chart:
                    draw.line((xx(lows[i]), y, xx(highs[i]), y), fill=accent, width=3)
                draw.ellipse((xx(v)-8, y-8, xx(v)+8, y+8), fill=accent)
                draw.text((985,y-10),fmt(v),fill=ink,font=small)
            elif kind == "lollipop":
                draw.line((xx(0), y, xx(v), y), fill=accent, width=5)
                draw.ellipse((xx(v)-9, y-9, xx(v)+9, y+9), fill=accent)
                draw.text((985,y-10),fmt(v),fill=ink,font=small)
            else:
                draw.rectangle((min(xx(0),xx(v)),y-spacing*.25,max(xx(0),xx(v)),y+spacing*.25),fill=accent)
                draw.text((985,y-10),fmt(v),fill=ink,font=small)
        draw.text((x_left+150,575),(chart.get("x_label") or chart.get("units") or "Valor")[:65],fill=ink,font=font)
    else:
        low,high = bounds(all_values,kind in ("bar", "area"))
        yy = lambda v: bottom-(v-low)/(high-low)*(bottom-top)
        for i in range(6):
            v=low+(high-low)*i/5
            y=yy(v)
            draw.line((left,y,right,y),fill=grid,width=2)
            draw.text((38,y-10),fmt(v),fill=ink,font=small)
        draw.line((left,top,left,bottom),fill=ink,width=3)
        draw.line((left,bottom,right,bottom),fill=ink,width=3)
        if low<=0<=high:
            draw.line((left,yy(0),right,yy(0)),fill="#8695a0",width=2)
        if kind in ("scatter", "area", "step"):
            xs=chart["x_values"]
            x_low,x_high=bounds(xs)
            xx=lambda v:left+(v-x_low)/(x_high-x_low)*(right-left)
            points=[(xx(xv),yy(yv)) for xv,yv in zip(xs,values)]
            for i in range(6):
                v=x_low+(x_high-x_low)*i/5
                draw.text((xx(v)-18,bottom+13),fmt(v),fill=ink,font=small)
        else:
            step=(right-left)/len(values)
            points=[(left+(i+.5)*step,yy(v)) for i,v in enumerate(values)]
            for i,label in enumerate(labels):
                draw.text((points[i][0]-min(32,step*.30),bottom+13),
                          str(label)[:max(3,int(step/11))],fill=ink,font=small)
        if kind == "area":
            baseline = yy(0)
            polygon = [(points[0][0], baseline), *points, (points[-1][0], baseline)]
            draw.polygon(polygon, fill="#d7e8e5")
            if len(points) > 1:
                draw.line(points, fill=accent, width=5)
            for x, y in points:
                draw.ellipse((x-5, y-5, x+5, y+5), fill=accent)
        if kind == "bar":
            step=(right-left)/len(values)
            for x,y in points:
                draw.rectangle((x-step*.30,min(yy(0),y),x+step*.30,max(yy(0),y)),fill=accent)
        elif kind != "area":
            if kind == "line" and len(points)>1:
                draw.line(points,fill=accent,width=4)
            if kind == "step":
                for (px, py), (nx, ny) in zip(points, points[1:]):
                    draw.line((px, py, nx, py, nx, ny), fill=accent, width=4)
            for x,y in points:
                draw.ellipse((x-7,y-7,x+7,y+7),fill=accent)
        if "ci_low" in chart:
            for (x,_),lo,hi in zip(points,lows,highs):
                draw.line((x,yy(lo),x,yy(hi)),fill="#536d81",width=3)
                for v in (lo,hi):
                    draw.line((x-6,yy(v),x+6,yy(v)),fill="#536d81",width=2)
        draw.text((left+170,575),(chart.get("x_label") or "Categoría")[:68],fill=ink,font=font)
        if chart.get("y_label") or chart.get("units"):
            draw.text((15,22),(chart.get("y_label") or chart.get("units"))[:70],fill=ink,font=font)
    if chart.get("series_label"):
        draw.text((right-330,25),chart["series_label"][:48],fill=accent,font=small)
    destination = folder / f"figure-{ordinal}.png"
    image.save(destination, dpi=(220,220))
    return destination

def cover_authors(cover):
    people = cover.get("authors") or []
    if people:
        return [str(p["name"]) +
                ((" · Matrícula/ID: " + str(p["student_id"])) if p.get("student_id") else "") +
                ((" · " + str(p["affiliation"])) if p.get("affiliation") else "") +
                ((" · ORCID: " + str(p["orcid"])) if p.get("orcid") else "")
                for p in people]
    return [str(cover["author"])] if cover.get("author") else []

FRONT_LABELS = [
    ("approval", "Hoja de aprobación"),
    ("originality", "Declaración de originalidad"),
    ("dedication", "Dedicatoria"),
    ("acknowledgements", "Agradecimientos"),
    ("abstract_en", "Abstract"),
]

def add_word_field(paragraph, instruction):
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), instruction)
    paragraph._p.append(field)

class IndexedDocTemplate(SimpleDocTemplate):
    def afterFlowable(self, flowable):
        info = getattr(flowable, "_outline_entry", None)
        if info is not None:
            key, label = info
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(label, key, level=0, closed=False)
            self.notify("TOCEntry", (0, label, self.page, key))

def main():
    raw = sys.stdin.buffer.read(MAX_CONTENT * 4)
    report = json.loads(raw.decode("utf-8"))
    refs, cited = validate(report)
    style = "apa" if report.get("style", "apa") == "apa7" else report.get("style", "apa")
    presentation = report.get("presentation", "journal" if (report.get("document_type") == "journal_manuscript" or report.get("journal_requirements", {}).get("journal")) else ("hybrid" if report.get("quality_profile", "professional") in ("professional", "professional_brief") else "academic"))
    journal = report.get("journal_requirements", {})
    key_points_label = "Key Points" if journal.get("journal") or presentation == "journal" else "Puntos clave"
    institutional = report.get("institutional_rules", {})
    editorial = presentation in ("editorial", "hybrid")
    design_preset, tokens = resolve_design_tokens(report, presentation)
    accent = tokens["accent"]
    table_fill = pale_accent(accent) if editorial else "#eeeeee"
    first_order = []
    for section in [*report["sections"], *report.get("appendices", [])]:
        for key in citation_keys(section["text"]):
            if key not in first_order: first_order.append(key)
    numbers = {key: i+1 for i, key in enumerate(first_order)}
    ordered_refs = [refs[key] for key in (first_order if style in ("vancouver", "ama") else sorted(cited, key=lambda k: (refs[k]["authors"], refs[k]["year"])))]
    digest = hashlib.sha256(raw).hexdigest()[:16]
    output_root = Path.home() / ".dsh" / "research-reports" / digest
    output_root.mkdir(parents=True, exist_ok=True)
    title = report["title"].strip()
    cover = report.get("cover") if isinstance(report.get("cover"), dict) else {}
    front = report.get("front_matter", {})
    academic_work = report.get("document_type") in ("monograph", "thesis", "research_protocol")
    include_toc = report.get("table_of_contents", False if presentation == "journal" else
                             (academic_work or report.get("quality_profile", "professional") == "professional"))
    authors = cover_authors(cover)
    paper = A4 if report.get("paper", "A4") == "A4" else letter
    doc = Document()
    sec = doc.sections[0]
    sec.page_height = Cm(29.7) if paper == A4 else Inches(11)
    sec.page_width = Cm(21) if paper == A4 else Inches(8.5)
    margin_cm = institutional.get("margin_cm", 2.54)
    pdf_margin = margin_cm * 72 / 2.54 if institutional else (72 if style == "apa" and not editorial else 60)
    content_width = paper[0] - 2 * pdf_margin
    sec.top_margin = sec.bottom_margin = Cm(margin_cm)
    sec.left_margin = sec.right_margin = Cm(margin_cm)
    normal = doc.styles["Normal"]
    normal.font.name = institutional.get("font_family", "Times New Roman")
    normal.font.size = Pt(12)
    normal.paragraph_format.line_spacing = institutional.get(
        "line_spacing", 1.38 if editorial else (2 if style == "apa" else 1.4))
    normal.paragraph_format.space_after = Pt(7 if editorial else (0 if style == "apa" else 6))
    if editorial:
        normal.font.name = institutional.get("font_family", "Aptos")
        normal.font.size = Pt(11)
        heading_style = doc.styles["Heading 1"]
        heading_style.font.name = "Aptos Display"
        heading_style.font.color.rgb = RGBColor.from_string(accent.lstrip("#"))

    logo = cover.get("logo_path", "") if isinstance(cover, dict) else ""
    logo_file = None
    if logo:
        candidate = Path(logo).expanduser().resolve()
        if candidate.suffix.lower() not in (".png", ".jpg", ".jpeg") or not candidate.is_file() or candidate.stat().st_size > 3_000_000:
            raise ValueError("logo must be an existing PNG/JPEG below 3 MB")
        with Image.open(candidate) as im:
            im.verify()
        logo_file = candidate

    def center_doc(value, bold=False, size=None):
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(str(value))
        r.bold = bold
        if size: r.font.size = Pt(size)
        return p

    if logo_file:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(logo_file), width=Inches(1.25))
    if cover.get("institution"): center_doc(cover["institution"], True, 14)
    for field in ("faculty", "department", "degree"):
        if cover.get(field): center_doc(cover[field])
    doc.add_paragraph("")
    title_para = center_doc(title, True, 20 if editorial else 17)
    if editorial:
        # Match the document's cover to the PDF editorial palette.
        title_para.paragraph_format.space_after = Pt(20)
        border = OxmlElement("w:pBdr")
        bottom_rule = OxmlElement("w:bottom")
        bottom_rule.set(qn("w:val"), "single")
        bottom_rule.set(qn("w:sz"), "18")
        bottom_rule.set(qn("w:color"), accent.lstrip("#"))
        border.append(bottom_rule)
        title_para._p.get_or_add_pPr().append(border)
        for run in title_para.runs:
            run.font.color.rgb = RGBColor.from_string(tokens["title"].lstrip("#"))
    for author in authors: center_doc("Autor(a): " + author)
    if cover.get("course"): center_doc("Asignatura: " + str(cover["course"]) +
                                       (" · " + str(cover["course_code"]) if cover.get("course_code") else ""))
    if cover.get("lecturer"): center_doc("Docente: " + str(cover["lecturer"]))
    if cover.get("advisor"): center_doc("Asesor(a): " + str(cover["advisor"]))
    if cover.get("city") or cover.get("country"):
        center_doc(", ".join(str(cover[k]) for k in ("city", "country") if cover.get(k)))
    center_doc(cover.get("date", datetime.now(timezone.utc).date().isoformat()))
    doc.add_page_break()
    for key, label in FRONT_LABELS:
        if front.get(key):
            doc.add_heading(label, level=1)
            for value in front[key].split("\n"):
                if value.strip(): doc.add_paragraph(value.strip())
            doc.add_page_break()
    if include_toc:
        doc.add_heading("Índice general", level=1)
        add_word_field(doc.add_paragraph(), 'TOC \\o "1-3" \\h \\z \\u')
        # Word can leave the TOC field empty before its first update; provide a
        # readable, unnumbered fallback rather than a blank contents page.
        for section in report["sections"]:
            entry = doc.add_paragraph(section["heading"])
            entry.style = doc.styles["Normal"]
            entry.paragraph_format.left_indent = Cm(0.5)
        if report.get("tables"):
            doc.add_heading("Índice de tablas", level=1)
            for ix, item in enumerate(report["tables"], 1):
                doc.add_paragraph("Tabla " + str(ix) + ". " + clean_visual_title(item.get("title", "Resultados")))
        if report.get("charts"):
            doc.add_heading("Índice de figuras", level=1)
            for ix, item in enumerate(report["charts"], 1):
                doc.add_paragraph("Figura " + str(ix) + ". " + clean_visual_title(item.get("title", "Gráfico")))
        doc.add_page_break()
    settings = doc.settings._element
    update_field = OxmlElement("w:updateFields")
    update_field.set(qn("w:val"), "true")
    settings.append(update_field)
    footer_paragraph = sec.footer.paragraphs[0]
    footer_paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_word_field(footer_paragraph, "PAGE")
    if front.get("key_points"):
        doc.add_heading(key_points_label, level=1)
        for point in front["key_points"]: doc.add_paragraph("• " + point)
    if report.get("keywords"):
        doc.add_paragraph("Palabras clave: " + ", ".join(str(x) for x in report["keywords"]))
    for section in report["sections"]:
        doc.add_heading(section["heading"], level=1)
        text = format_text(section["text"], refs, style, numbers)
        for paragraph in text.split("\n"):
            if paragraph.strip():
                entry = doc.add_paragraph()
                add_word_inline(entry, paragraph.strip())
                if style == "apa" and not editorial and section_kind(section) != "abstract":
                    entry.paragraph_format.first_line_indent = Cm(1.27)
    if report.get("tables"):
        doc.add_heading("Tablas", level=1)
        for ix, item in enumerate(report["tables"], 1):
            caption = doc.add_paragraph()
            caption.add_run("Tabla " + str(ix) + ". ").bold = True
            caption.add_run(clean_visual_title(item.get("title", "Resultados"))).italic = True
            tab = doc.add_table(rows=1, cols=len(item["columns"]))
            tab.style = "Table Grid"
            header_row = tab.rows[0]
            repeat = OxmlElement("w:tblHeader")
            repeat.set(qn("w:val"), "true")
            header_row._tr.get_or_add_trPr().append(repeat)
            for cell, value in zip(header_row.cells, item["columns"]):
                cell.text = format_table_cell(value, refs, style, numbers)
                for run in cell.paragraphs[0].runs: run.bold = True
                shading = OxmlElement("w:shd")
                shading.set(qn("w:fill"), table_fill[1:].upper())
                cell._tc.get_or_add_tcPr().append(shading)
            for row_values in item["rows"]:
                for cell, value in zip(tab.add_row().cells, row_values):
                    cell.text = str(value)
            for note_line in visual_notes(item, refs, style, numbers):
                doc.add_paragraph(note_line)
    figures = []
    if report.get("charts"):
        doc.add_heading("Figuras", level=1)
        for ix, chart in enumerate(report["charts"], 1):
            path = chart_image(chart, output_root, ix, accent)
            figures.append((chart, path))
            usable_inches = max(2.0, (paper[0] - 2 * margin_cm * 72 / 2.54) / 72)
            for part, span in figure_parts(chart, path):
                if span is not None and span[0] > 0:
                    doc.add_page_break()
                fig_caption = doc.add_paragraph()
                fig_caption.paragraph_format.keep_with_next = True
                fig_caption.add_run("Figura " + str(ix) + ". ").bold = True
                caption_title = figure_caption_text(chart, ix, span).split(". ", 1)[1]
                fig_caption.add_run(caption_title).italic = True
                doc.add_picture(str(part), width=Inches(figure_width_points(chart, usable_inches * 72) / 72))
                for note_line in figure_part_notes(chart, refs, style, numbers, span):
                    doc.add_paragraph(note_line)
    if report.get("declarations"):
        doc.add_heading("Declaraciones de investigación", level=1)
        for key, label in (("ethics", "Ética"), ("funding", "Financiación"),
                           ("conflicts", "Conflictos de interés"), ("data_availability", "Disponibilidad de datos"),
                           ("registration", "Registro del estudio")):
            if report["declarations"].get(key):
                doc.add_heading(label, level=2)
                doc.add_paragraph(report["declarations"][key])
    doc.add_heading("Referencias", level=1)
    for source in ordered_refs:
        entry = doc.add_paragraph(bibliography(source, style, numbers[source["key"]]))
        if style == "apa":
            entry.paragraph_format.left_indent = Cm(1.27)
            entry.paragraph_format.first_line_indent = Cm(-1.27)
    if report.get("appendices"):
        doc.add_heading("Anexos y apéndices", level=1)
        for ix, item in enumerate(report["appendices"], 1):
            doc.add_heading("Anexo " + str(ix) + ". " + item["title"], level=2)
            for line in format_text(item["text"], refs, style, numbers).split("\n"):
                if line.strip():
                    add_word_inline(doc.add_paragraph(), line)
    docx_file = output_root / "informe.docx"
    doc.save(docx_file)

    font = "Helvetica"
    font_source = None
    for p in ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/Arial.ttf"]:
        if Path(p).is_file():
            pdfmetrics.registerFont(TTFont("ResearchUnicode", p))
            font = "ResearchUnicode"
            font_source = p
            break
    if font_source:
        # ReportLab's inline bold/italic markup needs a mapped Unicode TTF family.
        dejavu = "DejaVuSans.ttf" in font_source
        folder = Path(font_source).parent
        variants = (
            ("ResearchUnicodeBold", "DejaVuSans-Bold.ttf" if dejavu else "arialbd.ttf"),
            ("ResearchUnicodeItalic", "DejaVuSans-Oblique.ttf" if dejavu else "ariali.ttf"),
            ("ResearchUnicodeBoldItalic", "DejaVuSans-BoldOblique.ttf" if dejavu else "arialbi.ttf"),
        )
        registered = {}
        for name, filename in variants:
            if (folder / filename).is_file():
                pdfmetrics.registerFont(TTFont(name, str(folder / filename)))
                registered[name] = name
        pdfmetrics.registerFontFamily(
            font, normal=font, bold=registered.get("ResearchUnicodeBold", font),
            italic=registered.get("ResearchUnicodeItalic", font),
            boldItalic=registered.get("ResearchUnicodeBoldItalic", font))
    # Prefer modern local typefaces. Offline and Windows-safe fallback is essential.
    heading_font = font
    if editorial:
        for candidate in (
            "C:/Windows/Fonts/segoeuib.ttf",
            "/usr/share/fonts/truetype/lato/Lato-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ):
            if Path(candidate).is_file():
                try:
                    pdfmetrics.registerFont(TTFont("ResearchHeading", candidate))
                    heading_font = "ResearchHeading"
                    break
                except Exception:
                    continue
    styles = getSampleStyleSheet()
    ink = colors.HexColor(tokens["title"]) if editorial else colors.black
    heading_ink = colors.HexColor(accent) if editorial else colors.black
    body = ParagraphStyle("RBody", parent=styles["Normal"], fontName=font,
                          fontSize=10.9 if editorial else (12 if style == "apa" else 10.5),
                          leading=17.5 if editorial else (24 if style == "apa" else 16),
                          alignment=TA_LEFT if style == "apa" or editorial else TA_JUSTIFY,
                          textColor=ink, spaceAfter=11)
    h1 = ParagraphStyle("RH1", parent=styles["Heading1"],
                        fontName=heading_font if editorial else font,
                        fontSize=17.2 if editorial else 15, leading=24, textColor=heading_ink,
                        spaceBefore=20, spaceAfter=11, keepWithNext=True)
    center = ParagraphStyle("RCenter", parent=body, alignment=TA_CENTER, fontSize=11)
    heading = ParagraphStyle("RTitle", parent=body if editorial else center,
                             fontName=heading_font if editorial else font,
                             fontSize=27 if editorial else 17,
                             leading=35 if editorial else 25, textColor=ink, spaceAfter=19)
    small = ParagraphStyle("RSmall", parent=body, fontSize=9, leading=13.5)
    caption_style = ParagraphStyle("RVisualCaption", parent=small,
                                   fontName=heading_font, fontSize=10, leading=14,
                                   textColor=ink, spaceBefore=8, spaceAfter=8,
                                   keepWithNext=True)
    cover_meta = ParagraphStyle("RCoverMeta", parent=small,
                                fontSize=10, leading=15.5, textColor=ink, spaceAfter=6)
    story = []
    def para(value, st=body, markdown=False):
        rendered = inline_markdown_pdf(value) if markdown else html.escape(str(value))
        story.append(Paragraph(rendered.replace("\n", "<br/>"), st))
    if editorial:
        # Cover content starts beneath the vector masthead, with semantic hierarchy.
        story.append(Spacer(1, 112))
        if logo_file:
            with Image.open(logo_file) as picture:
                w, h = picture.size
            story.append(PdfImage(str(logo_file), width=88, height=88*h/max(1,w)))
            story.append(Spacer(1, 14))
        para(title, heading)
        story.append(HRFlowable(width=90, thickness=2.5, color=heading_ink, spaceAfter=25, hAlign="LEFT"))
        for key in ("institution", "faculty", "department", "degree"):
            if cover.get(key): para(cover[key], cover_meta)
        for person in authors: para("Autor(a): " + person, cover_meta)
        for key in ("course", "course_code", "lecturer", "advisor", "city", "country", "date"):
            if cover.get(key): para(cover[key], cover_meta)
    else:
        if logo_file:
            with Image.open(logo_file) as picture:
                w, h = picture.size
            story.append(PdfImage(str(logo_file), width=110, height=110*h/max(1,w)))
            story.append(Spacer(1, 16))
        for key in ("institution", "faculty", "department", "degree"):
            if cover.get(key): para(cover[key], center)
        story.append(Spacer(1, 46))
        para(title, heading)
        for person in authors: para("Autor(a): " + person, center)
        for key in ("course", "course_code", "lecturer", "advisor", "city", "country", "date"):
            if cover.get(key): para(cover[key], center)
    story.append(PageBreak())
    for key, label in FRONT_LABELS:
        if front.get(key):
            para(label, h1)
            for line in front[key].split("\n"):
                if line.strip(): para(line)
            story.append(PageBreak())
    if include_toc:
        para("Índice general", h1)
        toc = TableOfContents()
        toc.levelStyles = [ParagraphStyle("IndexEntry", parent=body, leftIndent=12,
                                          firstLineIndent=-10, spaceAfter=5, fontSize=10)]
        story.append(toc)
        if report.get("tables"):
            para("Índice de tablas", h1)
            for ix, item in enumerate(report["tables"], 1):
                para("Tabla " + str(ix) + ". " + clean_visual_title(item.get("title", "Resultados")), small)
        if report.get("charts"):
            para("Índice de figuras", h1)
            for ix, item in enumerate(report["charts"], 1):
                para("Figura " + str(ix) + ". " + clean_visual_title(item.get("title", "Gráfico")), small)
        story.append(PageBreak())
    if front.get("key_points"):
        para(key_points_label, h1)
        for point in front["key_points"]: para("• " + point)
    if report.get("keywords"):
        para("Palabras clave: " + ", ".join(str(x) for x in report["keywords"]), small)
        story.append(Spacer(1, 8))
    for ix, section in enumerate(report["sections"]):
        heading_flowable = Paragraph(html.escape(section["heading"]), h1)
        heading_flowable._outline_entry = ("section-" + str(ix), section["heading"])
        story.append(heading_flowable)
        if editorial:
            story.append(HRFlowable(width="100%", thickness=0.7, color=colors.HexColor("#dce6e6"), spaceAfter=9))
        value = format_text(section["text"], refs, style, numbers)
        for piece in value.split("\n"):
            if piece.strip(): para(piece, markdown=True)
    if report.get("tables"):
        para("Tablas", h1)
        for ix, item in enumerate(report["tables"], 1):
            para("Tabla " + str(ix) + ". " + clean_visual_title(item.get("title", "Resultados")), caption_style)
            weights = ([0.19, 0.21, 0.29, 0.31] if len(item["columns"]) == 4 and editorial
                       else [1 / len(item["columns"])] * len(item["columns"]))
            col_widths = [content_width * weight for weight in weights]
            cell_style = ParagraphStyle("TableCell" + str(ix), parent=small,
                                        fontSize=8.5 if editorial else 8,
                                        leading=12 if editorial else 11, spaceAfter=0)
            cells = [[Paragraph(html.escape(format_table_cell(value, refs, style, numbers)), cell_style) for value in row]
                     for row in [item["columns"], *item["rows"]]]
            tab = LongTable(cells, colWidths=col_widths,
                            repeatRows=1, hAlign="LEFT")
            tab.setStyle(TableStyle([
                ("BACKGROUND", (0,0), (-1,0), colors.HexColor(table_fill)),
                ("TEXTCOLOR", (0,0), (-1,0), heading_ink),
                ("BOTTOMPADDING", (0,0), (-1,-1), 7),
                ("TOPPADDING", (0,0), (-1,-1), 7),
                ("VALIGN", (0,0), (-1,-1), "TOP"),
                ("LINEBELOW", (0,0), (-1,0), 0.9, heading_ink),
                ("LINEBELOW", (0,1), (-1,-1), 0.3, colors.HexColor("#cbd5db")),
            ]))
            story.append(tab)
            for note_line in visual_notes(item, refs, style, numbers):
                para(note_line, small)
            story.append(Spacer(1, 14))
    if figures:
        para("Figuras", h1)
        for ix, (chart, path) in enumerate(figures, 1):
            panel_notes = ParagraphStyle("RPanelNotes", parent=small, spaceAfter=2, leading=12)
            for part, span in figure_parts(chart, path):
                group_start = len(story)
                if chart.get("type") == "multipanel" and ix == 1 and (span is None or span[0] == 0):
                    # Keep the section heading with its first visual, never alone on the previous page.
                    group_start -= 1
                para(figure_caption_text(chart, ix, span), caption_style)
                figure_width = figure_width_points(chart, content_width)
                with Image.open(part) as figure:
                    figure_ratio = figure.height / figure.width
                story.append(PdfImage(str(part), width=figure_width, height=figure_width * figure_ratio))
                for note_line in figure_part_notes(chart, refs, style, numbers, span):
                    para(note_line, panel_notes if chart.get("type") == "multipanel" else small)
                story.append(Spacer(1, 12))
                if chart.get("type") == "multipanel":
                    group = story[group_start:]
                    story[group_start:] = [KeepTogether(group)]
    if report.get("declarations"):
        para("Declaraciones de investigación", h1)
        for key, label in (("ethics", "Ética"), ("funding", "Financiación"),
                           ("conflicts", "Conflictos de interés"), ("data_availability", "Disponibilidad de datos"),
                           ("registration", "Registro del estudio")):
            if report["declarations"].get(key):
                para(label, h1)
                para(report["declarations"][key])
    para("Referencias", h1)
    for source in ordered_refs:
        para(bibliography(source, style, numbers[source["key"]]), small)
    if report.get("appendices"):
        para("Anexos y apéndices", h1)
        for ix, item in enumerate(report["appendices"], 1):
            para("Anexo " + str(ix) + ". " + item["title"], h1)
            para(format_text(item["text"], refs, style, numbers))

    pdf_file = output_root / "informe.pdf"
    printer = IndexedDocTemplate(str(pdf_file), pagesize=paper, rightMargin=pdf_margin,
                                 leftMargin=pdf_margin, topMargin=pdf_margin,
                                 bottomMargin=pdf_margin, title=title, author=", ".join(authors))
    rendered_pages = [0]
    def footer(canvas, document):
        rendered_pages[0] = document.page
        canvas.saveState()
        if editorial:
            canvas.setStrokeColor(heading_ink)
            canvas.setLineWidth(2)
            canvas.line(60, paper[1] - 41, paper[0] - 60, paper[1] - 41)
            canvas.setFont(font, 8)
            canvas.setFillColor(ink)
            short_title = title
            while short_title and pdfmetrics.stringWidth(short_title, font, 8) > paper[0]-120:
                short_title = short_title[:-1]
            if short_title != title: short_title = short_title.rstrip() + "…"
            canvas.drawString(60, paper[1] - 31, short_title)
            canvas.setStrokeColor(colors.HexColor("#ccd6da"))
            canvas.setLineWidth(0.5)
            canvas.line(60, 44, paper[0] - 60, 44)
        canvas.setFillColor(ink)
        canvas.setFont(font, 9)
        canvas.drawCentredString(paper[0]/2, 30, str(document.page))
        canvas.restoreState()
    def editorial_cover(canvas, document):
        """Five genuinely distinct vector compositions, without external imagery."""
        canvas.saveState()
        navy = colors.HexColor(tokens["navy"])
        accent_color = colors.HexColor(tokens["accent"])
        highlight = colors.HexColor(tokens["highlight"])
        paper_color = colors.HexColor(tokens["paper"])
        shape = tokens["shape"]
        W, H = paper
        canvas.setFillColor(paper_color)
        canvas.rect(0, 0, W, H, stroke=0, fill=1)
        if shape == "orbit":
            canvas.setFillColor(navy)
            canvas.rect(0, H-132, W, 132, stroke=0, fill=1)
            canvas.setFillColor(accent_color)
            canvas.circle(W+18, H-67, 105, stroke=0, fill=1)
            canvas.setStrokeColor(highlight)
            canvas.setLineWidth(2.5)
            canvas.line(60, H-70, 111, H-70)
            label_y, label_color = H-54, colors.white
        elif shape == "clinical":
            canvas.setFillColor(accent_color)
            canvas.rect(0, 0, 16, H, stroke=0, fill=1)
            canvas.setStrokeColor(colors.HexColor("#c9dfde"))
            canvas.setLineWidth(1.3)
            for radius in (42, 72, 102):
                canvas.circle(W-71, H-94, radius, stroke=1, fill=0)
            canvas.setFillColor(highlight)
            canvas.circle(W-71, H-94, 13, stroke=0, fill=1)
            canvas.setStrokeColor(accent_color)
            canvas.setLineWidth(4)
            canvas.line(60, H-148, 182, H-148)
            label_y, label_color = H-54, navy
        elif shape == "executive":
            canvas.setFillColor(navy)
            canvas.rect(0, H-164, W, 164, stroke=0, fill=1)
            canvas.setFillColor(highlight)
            canvas.rect(0, H-168, W, 4, stroke=0, fill=1)
            path = canvas.beginPath()
            path.moveTo(W-188, H)
            path.lineTo(W-84, H)
            path.lineTo(W-215, H-164)
            path.lineTo(W-319, H-164)
            path.close()
            canvas.setFillColor(accent_color)
            canvas.drawPath(path, stroke=0, fill=1)
            label_y, label_color = H-60, colors.white
        elif shape == "minimal":
            canvas.setStrokeColor(navy)
            canvas.setLineWidth(1.25)
            canvas.line(60, H-56, W-60, H-56)
            canvas.setFillColor(accent_color)
            canvas.rect(60, H-64, 46, 4, stroke=0, fill=1)
            label_y, label_color = H-44, navy
        elif shape == "journal":
            canvas.setFillColor(navy)
            canvas.rect(0, H-24, W, 24, fill=1, stroke=0)
            canvas.setStrokeColor(accent_color)
            canvas.setLineWidth(2)
            canvas.line(60, H-86, W-60, H-86)
            canvas.line(60, H-94, W-175, H-94)
        elif shape == "matrix":
            canvas.setFillColor(navy)
            canvas.rect(0, H-122, W, 122, fill=1, stroke=0)
            canvas.setFillColor(highlight)
            for row in range(4):
                for col in range(10):
                    canvas.circle(W-270+col*26, H-23-row*25, 3+(col+row)%3, fill=1, stroke=0)
        elif shape == "leaf":
            canvas.setFillColor(accent_color)
            canvas.rect(0, H-18, W, 18, fill=1, stroke=0)
            canvas.setStrokeColor(highlight)
            canvas.setLineWidth(5)
            canvas.circle(W-100, H-100, 74, fill=0, stroke=1)
            canvas.setFillColor(accent_color)
            canvas.ellipse(W-141, H-120, W-70, H-75, fill=1, stroke=0)
        elif shape == "waves":
            canvas.setFillColor(navy)
            canvas.rect(0, H-128, W, 128, fill=1, stroke=0)
            canvas.setStrokeColor(highlight)
            canvas.setLineWidth(4)
            for offset in range(4):
                wave = canvas.beginPath()
                wave.moveTo(W-280, H-30-offset*21)
                wave.curveTo(W-220, H-12-offset*21, W-165, H-63-offset*21, W-100, H-30-offset*21)
                wave.curveTo(W-40, H-2-offset*21, W+12, H-58-offset*21, W+60, H-30-offset*21)
                canvas.drawPath(wave, stroke=1)
        elif shape == "stack":
            canvas.setFillColor(navy)
            canvas.rect(0, H-108, W, 108, fill=1, stroke=0)
            canvas.setFillColor(highlight)
            canvas.rect(W-280, H-156, 215, 88, fill=1, stroke=0)
            canvas.setFillColor(accent_color)
            canvas.rect(W-215, H-140, 215, 88, fill=1, stroke=0)
        elif shape == "cross":
            canvas.setStrokeColor(accent_color)
            canvas.setLineWidth(5)
            canvas.line(60, H-116, W-60, H-116)
            canvas.setFillColor(highlight)
            canvas.rect(W-120, H-123, 27, 77, fill=1, stroke=0)
            canvas.rect(W-145, H-98, 77, 27, fill=1, stroke=0)
        else:  # creative: asymmetric editorial shapes
            canvas.setFillColor(navy)
            canvas.rect(0, H-102, W, 102, stroke=0, fill=1)
            canvas.setFillColor(accent_color)
            canvas.circle(W-26, H-28, 80, stroke=0, fill=1)
            canvas.setFillColor(highlight)
            canvas.circle(W-118, H-32, 35, stroke=0, fill=1)
            canvas.setStrokeColor(highlight)
            canvas.setLineWidth(4)
            canvas.line(60, H-140, 210, H-140)
            label_y, label_color = H-47, colors.white
        canvas.setStrokeColor(colors.HexColor("#dae4e4"))
        canvas.setLineWidth(0.6)
        canvas.line(60, 66, W-60, 66)
        canvas.restoreState()
    printer.multiBuild(story, onFirstPage=editorial_cover if editorial else footer,
                       onLaterPages=footer)

    chunks = []
    chunks.append("<!doctype html><html lang='es'><meta charset='utf-8'><title>"+html.escape(title)+"</title>")
    chunks.append("<style>:root{--ink:"+tokens["title"]+";--accent:"+accent+";--paper:"+tokens["paper"]+"}body{font:17px/1.65 system-ui,Georgia,serif;max-width:880px;margin:44px auto;padding:0 22px;color:var(--ink);background:var(--paper)}h1,h2{line-height:1.3}h2{color:var(--accent);border-bottom:1px solid #d9e3e6;padding-bottom:.45em}a{color:var(--accent)}nav{padding:20px 0}.ref{font-size:.88em;margin:9px 0}figure img{width:100%}table{border-collapse:collapse;width:100%;font-size:.88em;display:block;overflow-x:auto}td,th{border-bottom:1px solid #dce5ea;padding:9px;text-align:left}th{background:"+table_fill+"}.apa-references .ref{padding-left:1.27cm;text-indent:-1.27cm;margin:.7em 0}@media print{body{max-width:none;margin:0;background:white}figure,table{break-inside:avoid}}</style>")
    chunks.append("<h1>"+html.escape(title)+"</h1>")
    chunks.append("<p>"+html.escape(" · ".join(str(cover.get(k,"")) for k in ("institution","faculty","degree","date") if cover.get(k)))+"</p>")
    for author in authors: chunks.append("<p class='ref'>"+html.escape(author)+"</p>")
    if front.get("key_points"):
        chunks.append("<section><h2>" + html.escape(key_points_label) + "</h2><ul>")
        for point in front["key_points"]: chunks.append("<li>"+html.escape(point)+"</li>")
        chunks.append("</ul></section>")
    for key, label in FRONT_LABELS:
        if front.get(key):
            chunks.append("<section><h2>"+html.escape(label)+"</h2><p>"+
                          html.escape(front[key]).replace("\n", "</p><p>")+"</p></section>")
    chunks.append("<nav>"+ " · ".join("<a href='#sec-"+str(i)+"'>"+html.escape(v["heading"])+"</a>" for i,v in enumerate(report["sections"]))+"</nav>")
    for i,section in enumerate(report["sections"]):
        rendered=format_text(section["text"],refs,style,numbers)
        chunks.append("<section id='sec-"+str(i)+"'><h2>"+html.escape(section["heading"])+"</h2><p>"+inline_markdown_html(rendered).replace("\n","</p><p>")+"</p></section>")
    for ix,item in enumerate(report.get("tables", []), 1):
        chunks.append("<figure><figcaption>Tabla "+str(ix)+". "+html.escape(clean_visual_title(item.get("title","Resultados")))+"</figcaption><table><thead><tr>")
        chunks.extend("<th scope='col'>"+html.escape(str(c))+"</th>" for c in item["columns"])
        chunks.append("</tr></thead><tbody>")
        for row in item["rows"]:
            chunks.append("<tr>"+"".join("<td>"+html.escape(format_table_cell(cell, refs, style, numbers))+"</td>" for cell in row)+"</tr>")
        chunks.append("</tbody></table>")
        for note_line in visual_notes(item, refs, style, numbers):
            chunks.append("<p class='ref'>"+html.escape(note_line)+"</p>")
        chunks.append("</figure>")
    for ix, (chart,path) in enumerate(figures,1):
        chunks.append("<figure>")
        for part, span in figure_parts(chart, path):
            caption = html.escape(figure_caption_text(chart, ix, span))
            if span is None or span[0] == 0:
                chunks.append("<figcaption>"+caption+"</figcaption>")
            else:
                chunks.append("<p class='ref'><strong>"+caption+"</strong></p>")
            alt = str(chart.get("alt_text") or chart.get("title", "Gráfico"))
            if span is not None:
                alt += " · Paneles " + "ABCDEFGHI"[span[0]:span[1]]
            chunks.append("<img alt='"+html.escape(alt)+"' src='"+html.escape(part.name)
                          +"' style='max-width:"+str(round(figure_width_points(chart, 660)*96/72))+"px;height:auto'>")
            for note_line in figure_part_notes(chart, refs, style, numbers, span):
                chunks.append("<p class='ref'>"+html.escape(note_line)+"</p>")
        chunks.append("</figure>")
    chunks.append("<h2>Referencias</h2>" + ("<ol>" if style in ("vancouver", "ama") else "<div class='apa-references'>"))
    for src in ordered_refs:
        item = html.escape(bibliography(src,style,numbers[src["key"]]))
        chunks.append("<li class='ref'>"+item+"</li>" if style in ("vancouver", "ama")
                      else "<p class='ref'>"+item+"</p>")
    chunks.append("</ol>" if style in ("vancouver", "ama") else "</div>")
    if report.get("declarations"):
        chunks.append("<section><h2>Declaraciones de investigación</h2>")
        for key, label in (("ethics", "Ética"), ("funding", "Financiación"),
                           ("conflicts", "Conflictos de interés"), ("data_availability", "Disponibilidad de datos"),
                           ("registration", "Registro del estudio")):
            if report["declarations"].get(key):
                chunks.append("<h3>"+html.escape(label)+"</h3><p>"+
                              html.escape(report["declarations"][key])+"</p>")
        chunks.append("</section>")
    if report.get("appendices"):
        chunks.append("<section><h2>Anexos y apéndices</h2>")
        for ix, item in enumerate(report["appendices"], 1):
            chunks.append("<h3>Anexo "+str(ix)+". "+html.escape(item["title"])+"</h3><p>"+
                          inline_markdown_html(format_text(item["text"],refs,style,numbers)).replace("\n","</p><p>")+"</p>")
        chunks.append("</section>")
    chunks.append("</html>")
    html_file=output_root/"informe.html"
    html_file.write_text("".join(chunks),encoding="utf-8")
    target_pages = report.get("page_plan", {}).get("target_pages")
    scope = report.get("page_plan", {}).get("scope", "all")
    page_match = target_pages is None or (scope == "all" and target_pages == rendered_pages[0])
    page_floors = {"narrative_review": 6, "systematic_review": 8, "original_research": 5,
                   "journal_manuscript": 5, "thesis": 25, "monograph": 12,
                   "research_protocol": 5, "policy_report": 5}
    editorial_minimum_pages = page_floors.get(report.get("document_type"), 5) if report.get("quality_profile", "professional") == "professional" else 0
    warnings = []
    visual_rules = editorial_visual_requirements(report)
    table_count = len(report.get("tables", []))
    chart_count = len(report.get("charts", []))
    chart_types = sorted({chart.get("type", "bar") for chart in report.get("charts", [])})
    for key, actual, label in (
        ("min_tables", table_count, "tablas"),
        ("min_charts", chart_count, "figuras"),
        ("min_chart_types", len(chart_types), "tipos distintos de gráfico"),
    ):
        if key in visual_rules and actual < visual_rules[key]:
            warnings.append(
                "Presentación incompleta: se solicitaron al menos "
                + str(visual_rules[key]) + " " + label + "; disponibles " + str(actual)
                + ". Recuperar más datos observados; nunca inventar visualizaciones."
            )
    body_words = sum(
        len(re.findall(r"\b\w+\b", section["text"], re.UNICODE))
        for section in report["sections"]
    )
    if "max_body_words" in visual_rules and body_words > visual_rules["max_body_words"]:
        warnings.append(
            "Extensión incumplida: " + str(body_words) + " palabras; máximo solicitado "
            + str(visual_rules["max_body_words"]) + ". Editar y condensar sin perder evidencias."
        )
    mechanical = re.compile(
        r"como (?:un )?modelo de lenguaje|como (?:una )?ia|"
        r"generado por (?:ia|chatgpt|phoenix)|"
        r"\[(?:insertar|pendiente|todo)\]", re.IGNORECASE
    )
    if any(mechanical.search(section["text"]) for section in report["sections"]):
        warnings.append("Texto editorial con marcadores mecánicos o pendientes: revisar redacción; no ocultar procedencia requerida.")
    if rendered_pages[0] < editorial_minimum_pages:
        warnings.append("El PDF quedó corto para una publicación profesional: " +
                        str(rendered_pages[0]) + " páginas; piso editorial " +
                        str(editorial_minimum_pages) + ". Continuar revisión y desarrollo.")
    if target_pages is not None and scope == "body":
        warnings.append("El límite se refiere solo al cuerpo: el PDF total no permite certificarlo automáticamente.")
    elif target_pages is not None and not page_match:
        warnings.append("La extensión solicitada no se alcanzó: PDF real " + str(rendered_pages[0]) +
                        ", objetivo " + str(target_pages) + ". No se añade contenido ficticio.")
    # Advisory source-coverage guidance never silently becomes a university requirement.
    thesis_levels = {"bachelors": (20, 40), "masters": (40, 80), "doctorate": (100, None)}
    degree = report.get("thesis_level", report.get("level"))
    reference_guidance = None
    if report.get("document_type") == "thesis" and degree in thesis_levels:
        minimum, suggested_maximum = thesis_levels[degree]
        reference_guidance = {
            "level": degree, "minimum": minimum, "suggested_maximum": suggested_maximum,
            "actual_distinct_cited": len(cited), "policy": "advisory",
            "institutional_rules_override": bool(institutional.get("min_references")),
            "below_guidance": len(cited) < minimum,
        }
    advisory_warnings = []
    if reference_guidance and reference_guidance["below_guidance"]:
        advisory_warnings.append(
            "Orientación bibliográfica para " + degree + ": " + str(minimum) +
            "+ fuentes distintas citadas; hay " + str(len(cited)) +
            ". No es un mínimo universal; prevalece la norma institucional."
        )
    final_state = "REPORT_NEEDS_REVISION" if warnings else "REPORT_READY"
    result={"state":final_state,"report_id":digest,"title":title,"style":style,
            "design_preset":design_preset,
            "quality_profile": report.get("quality_profile", "professional"),
            "presentation":presentation,"document_type":report.get("document_type", "brief"),
            "quality": {"required_sections_checked": True, "submission_certified": False,
                        "bibliographic_metadata_network_verified": False, "visual_page_review": "not_performed",
                        "pagination_review_required": bool(warnings),
                        "references_style_certified": False,
                        "citation_markers_resolved": True,
                        "manuscript_word_count": sum(len(re.findall(r"\b\w+\b", sec["text"], re.UNICODE)) for sec in report["sections"])},
            "visual_audit": {
                "tables": table_count, "figures": chart_count, "chart_types": chart_types,
                "requirements": visual_rules, "body_words": body_words,
                "requirements_met": not any("incompleta" in item or "Extensión incumplida" in item for item in warnings),
            },
            "pagination": {"pdf_pages": rendered_pages[0], "requested_pages": target_pages,
                           "scope": scope, "target_met": page_match if scope == "all" else None},
            "warnings": warnings,
            "advisory_warnings": advisory_warnings,
            "reference_guidance": reference_guidance,
            "source_count":len(cited),"source_verification":"metadata_user_supplied_not_network_verified","files":{"docx":str(docx_file),"pdf":str(pdf_file),"html":str(html_file)},"output_dir":str(output_root)}
    # Preserve the exact structured project so model handoffs and revisions do not
    # need to re-run every source lookup or reconstruct the manuscript from PDF.
    project = output_root / "project.json"
    project.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    result["project_path"] = str(project)
    (output_root/"manifest.json").write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    if not docx_file.exists() or not pdf_file.exists() or not docx_file.stat().st_size or not pdf_file.stat().st_size:
        raise RuntimeError("produced files failed existence checks")
    from zipfile import ZipFile
    with ZipFile(docx_file) as archive:
        if archive.testzip() is not None or "word/document.xml" not in archive.namelist():
            raise RuntimeError("invalid DOCX archive")
    if not pdf_file.read_bytes().startswith(b"%PDF-"):
        raise RuntimeError("PDF header is invalid")
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False) + "\n").encode("utf-8"))

if __name__=="__main__":
    try: main()
    except Exception as error:
        sys.stderr.write("RESEARCH_PUBLISH_FAILED: "+str(error)+"\n")
        sys.exit(2)
