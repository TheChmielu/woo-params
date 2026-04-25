import re


_NUMBER_RE = re.compile(r'\d+(?:[.,]\d+)?')


def parse_dimensions(raw):
    """
    Parse a "Wymiary" attribute value into centimeters.

    Accepts formats like:
      "220 x 50 x 24 mm"   → 3D
      "22 × 5 × 2,4 cm"    → 3D
      "220x50mm"           → 2D
      "1.2 m x 30 x 20 cm" → 3D (mixed units treated by last-seen unit)

    Returns a dict:
      {'ok': True,  'length_cm': float, 'width_cm': float, 'height_cm': float|None,
       'unit_detected': 'mm'|'cm'|'m',  'warning': '2d_only'|None}
      {'ok': False, 'reason': 'empty'|'no_unit'|'too_few_numbers'|'too_many_numbers'|'invalid_number'}

    All outputs are in centimeters (BL-standard dimension unit).
    """
    if not raw or not str(raw).strip():
        return {'ok': False, 'reason': 'empty'}

    text = str(raw).strip().lower()

    # Detect unit — most specific first. `m` only with word boundary to avoid
    # matching the 'm' in "mm" / "cm".
    if 'mm' in text:
        unit = 'mm'
    elif 'cm' in text:
        unit = 'cm'
    elif re.search(r'(?<![a-z])m(?![a-z])', text):
        unit = 'm'
    else:
        return {'ok': False, 'reason': 'no_unit'}

    numbers = _NUMBER_RE.findall(text)
    if len(numbers) < 2:
        return {'ok': False, 'reason': 'too_few_numbers', 'unit_detected': unit}
    if len(numbers) > 3:
        return {'ok': False, 'reason': 'too_many_numbers', 'unit_detected': unit}

    try:
        floats = [float(n.replace(',', '.')) for n in numbers]
    except ValueError:
        return {'ok': False, 'reason': 'invalid_number', 'unit_detected': unit}

    if unit == 'mm':
        cm = [n / 10.0 for n in floats]
    elif unit == 'cm':
        cm = list(floats)
    else:  # 'm'
        cm = [n * 100.0 for n in floats]

    result = {
        'ok': True,
        'length_cm': cm[0],
        'width_cm': cm[1],
        'height_cm': cm[2] if len(cm) == 3 else None,
        'unit_detected': unit,
        'warning': None if len(cm) == 3 else '2d_only',
    }
    return result


def format_cm(value):
    """Format a cm value for CSV — trim trailing zeros, use dot as decimal."""
    if value is None:
        return ''
    if value == int(value):
        return str(int(value))
    return f"{value:.3f}".rstrip('0').rstrip('.')
