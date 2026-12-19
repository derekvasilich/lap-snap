"""Roster constraint: turn raw OCR strings into plate numbers that exist in the event.

OCR on plates mostly fails by confusing look-alike glyphs (O/0, I/1, S/5, B/8) or dropping /
adding one digit. Matching against the event's actual plate numbers removes most errors: a read
is accepted exactly, or as a unique one-edit neighbour at reduced confidence.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_LOOKALIKES = str.maketrans(
    {
        "O": "0",
        "o": "0",
        "D": "0",
        "Q": "0",
        "I": "1",
        "l": "1",
        "i": "1",
        "|": "1",
        "S": "5",
        "s": "5",
        "B": "8",
        "Z": "2",
        "z": "2",
        "G": "6",
        "b": "6",
        "g": "9",
        "q": "9",
        "T": "7",
    }
)
# Look-alikes that read as more than one digit: a "T" on a plate is a serifed 1 as often as a 7.
_AMBIGUOUS = {"T": "71"}
_NUMBER = re.compile(r"^\d{1,4}$")

# Confidence multiplier for a read that needed one edit to match the roster.
NEAR_MATCH_FACTOR = 0.6


@dataclass(frozen=True)
class BibMatch:
    bib: str
    confidence: float
    exact: bool


def normalize(text: str) -> str | None:
    """Plate-number candidate from an OCR string, or None if it can't be one.

    At least one character must already be a digit: look-alike letters only repair a read
    that is mostly number. Otherwise any lone "S", "I" or "T" in a watermark, sponsor logo or
    jersey would become plate 5, 1 or 7.
    """
    stripped_text = re.sub(r"[\s.\-_,:'\"#]", "", text)
    if not any(c.isdigit() for c in stripped_text):
        return None
    cleaned = stripped_text.translate(_LOOKALIKES)
    if not _NUMBER.match(cleaned):
        return None
    stripped = cleaned.lstrip("0")
    return stripped or None


def readings(text: str) -> list[str]:
    """Every plate number an OCR string could be: one, unless it has an ambiguous look-alike
    ("44T" → 447 or 441). The first is ``normalize``'s."""
    first = normalize(text)
    if first is None:
        return []
    out = [first]
    for letter, digits in _AMBIGUOUS.items():
        for digit in digits[1:]:
            alt = normalize(text.replace(letter, digit))
            if alt is not None and alt not in out:
                out.append(alt)
    return out


def _one_edit(a: str, b: str) -> bool:
    """True if a and b differ by exactly one substitution, insertion or deletion."""
    if a == b or abs(len(a) - len(b)) > 1:
        return False
    if len(a) == len(b):
        return sum(x != y for x, y in zip(a, b, strict=True)) == 1
    short, long_ = (a, b) if len(a) < len(b) else (b, a)
    return any(long_[:i] + long_[i + 1 :] == short for i in range(len(long_)))


def match_bib(
    text: str, score: float, roster: frozenset[str], elsewhere: frozenset[str] = frozenset()
) -> BibMatch | None:
    """Match one OCR read against the roster's plate numbers. A read that could be two
    plates in the roster (an ambiguous look-alike) matches neither.

    ``elsewhere``: plates at the event that the roster leaves out (races outside the gallery's
    waves). A read of one of those is that rider, not shot here, so it never near-matches a
    similar plate in the roster.
    """
    options = readings(text)
    if not options:
        return None
    exact = [b for b in options if b in roster]
    others = [b for b in options if b in elsewhere]
    if len(exact) + len(others) > 1:  # "44T" with both 441 and 447 racing: name nobody
        return None
    if exact:
        return BibMatch(exact[0], score, exact=True)
    if others:
        return None
    bib = options[0]
    near = [r for r in roster if _one_edit(bib, r)]
    if len(near) == 1 and len(bib) >= 2:
        return BibMatch(near[0], score * NEAR_MATCH_FACTOR, exact=False)
    return None
