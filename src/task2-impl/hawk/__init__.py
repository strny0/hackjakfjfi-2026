"""Reader and writer for HAWK TEPC data files (v2 and v1), generated from spec/hawk2.ksy and
spec/hawk1.ksy. The decoder never calls the vendor tools.

    import hawk
    f = hawk.parse("E0001011.200")          # model.File: version, records (typed, immutable)
    data = hawk.write(f)                     # bytes; lengths, checksums, len_values recomputed
    fb = hawk.FileBuilder(); fb.bod(); ...   # build files from values (hawk.writer)
"""

from .model import (Bod, File, LongRecord, MinuteHeader, Raw, ShortItem, Spectrum, Tag, Text,  # noqa: F401
                    kind_name)
from .reader import HawkFormatError, detect_version, parse, read  # noqa: F401
from .writer import FileBuilder, WriteError, spectrum, write  # noqa: F401
