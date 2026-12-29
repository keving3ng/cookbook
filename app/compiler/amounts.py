"""Exact amounts. Never floats: 1/3 + 2/3 must be exactly 1."""
import re
from fractions import Fraction
from typing import Optional

_FRACTION_CHARACTERS = {
    "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4",
    "⅕": "1/5", "⅖": "2/5", "⅗": "3/5", "⅘": "4/5", "⅙": "1/6", "⅚": "5/6",
    "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8",
}
# Nine digits is far more than any recipe needs and keeps hostile input cheap.
_DECIMAL = re.compile(r"[0-9]{1,9}(\.[0-9]{1,9})?")
_FRACTION = re.compile(r"(?:([0-9]{1,9}) )?([0-9]{1,9})/([0-9]{1,9})")


def parse_amount(text: str) -> Optional[Fraction]:
    """Read "400", "1.5", "1/2", "1 1/2", "½" or "1½". None if it is none of these."""
    if text and text[-1] in _FRACTION_CHARACTERS:
        whole = text[:-1].removesuffix(" ")
        text = f"{whole} {_FRACTION_CHARACTERS[text[-1]]}".lstrip(" ")
    if _DECIMAL.fullmatch(text):
        return Fraction(text)
    match = _FRACTION.fullmatch(text)
    if not match or int(match[3]) == 0:
        return None
    return int(match[1] or 0) + Fraction(int(match[2]), int(match[3]))
