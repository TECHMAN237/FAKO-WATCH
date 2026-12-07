"""Shared paths, constants and helpers for the Fako Watch seismic scripts.

The output format follows the SeismicReading data contract in Fako_Watch_PRD.md, section 14.2.
"""
from __future__ import annotations

import json
import logging
import math
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = PROJECT_ROOT / "data" / "raw" / "seismic"
PROCESSED_DIR = PROJECT_ROOT / "data" / "processed"

# Mount Cameroon summit (PRD §7.8).
SUMMIT_LAT = 4.20
SUMMIT_LON = 9.17

REGION_ID = "fako"
SCHEMA_VERSION = "1.0"

# Primary dataset: FDSN temporary network XB (2005-2007).
XB = {
    "network": "XB",
    "provenance": "real_xb_2005_2007",
    "metadata_start": "2005-03-01",
    "metadata_end": "2007-02-01",
    "citation": (
        "Wiens, D., & Nyblade, A. (2005). Broadband Seismic Investigation of the Cameroon "
        "Volcanic Line [Dataset]. International Federation of Digital Seismograph Networks. "
        "https://doi.org/10.7914/SN/XB_2005"
    ),
    "doi": "10.7914/SN/XB_2005",
}

# Fallback dataset: GEOSCOPE station G.EDA (Edea, Cameroon), open since 2019-05-04.
G_EDA = {
    "network": "G",
    "station": "EDA",
    "provenance": "real_g_eda",
    "citation": (
        "Institut de physique du globe de Paris (IPGP) & Ecole et Observatoire des Sciences de la "
        "Terre de Strasbourg (EOST). (1982). GEOSCOPE, French Global Network of broad band seismic "
        "stations. https://doi.org/10.18715/GEOSCOPE.G"
    ),
    "doi": "10.18715/GEOSCOPE.G",
}

MANIFEST_PATH = RAW_DIR / "fetch_manifest.json"


def setup_logging(verbose: bool = False) -> logging.Logger:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%H:%M:%S",
    )
    return logging.getLogger("fako.seismic")


def iso_utc(t) -> str:
    """ObsPy UTCDateTime -> ISO 8601 UTC string with milliseconds and a trailing Z (PRD COR-04)."""
    return t.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def station_key(network: str, station: str) -> str:
    """Contract-safe station ID (pattern ^[A-Za-z0-9_-]+$, so no dots)."""
    return f"{network}_{station}"


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def read_json(path: Path, default=None):
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
