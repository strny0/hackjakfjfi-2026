# This is a generated file! Please edit source .ksy file and use kaitai-struct-compiler to rebuild
# type: ignore

import kaitaistruct
from kaitaistruct import ReadWriteKaitaiStruct, KaitaiStream, BytesIO
from enum import IntEnum


if getattr(kaitaistruct, 'API_VERSION', (0, 9)) < (0, 11):
    raise Exception("Incompatible Kaitai Struct Python API: 0.11 or later is required, but you have %s" % (kaitaistruct.__version__))

class Hawk2(ReadWriteKaitaiStruct):
    """A v2 file is a flat stream of records written by the instrument. There is no file
    header and no padding; records follow each other to EOF (both corpus files tokenise to
    EOF with no leftover byte). Two record shapes exist, selected by the first byte (tag):
    
    * short item (tags 0xaa, 0x9a, 0x4a, 0x3a): 3 bytes, tag + u2 value;
    * long record (any other tag): 7-byte header [tag][run_id][seq][len u2][cksum u2] then
      `len - 7` payload bytes.
    
    Within one minute the instrument writes: 5a minute header, ea texts, 6b/6a text
    fragments of the CSV row, 15 short items (4-s dose samples) interleaved, and finally a
    1a spectrum record. The last minute of a file is incomplete: 12 short items and no 1a
    record (both corpus files).
    
    .. seealso::
       src/task2-impl/spec/RE_NOTES.md
    """

    class RecType(IntEnum):
        bod = 10
        spectrum = 26
        doseq_sample_b = 58
        doseq_sample_a = 74
        minute_header = 90
        gps_text = 106
        row_text = 107
        dose_sample_b = 154
        dose_sample_a = 170
        text = 234
        eod = 255
    def __init__(self, _io=None, _parent=None, _root=None):
        super(Hawk2, self).__init__(_io)
        self._parent = _parent
        self._root = _root or self

    def _read(self):
        self.records = []
        i = 0
        while not self._io.is_eof():
            _t_records = Hawk2.Record(self._io, self, self._root)
            try:
                _t_records._read()
            finally:
                self.records.append(_t_records)
            i += 1

        self._dirty = False


    def _fetch_instances(self):
        pass
        for i in range(len(self.records)):
            pass
            self.records[i]._fetch_instances()



    def _write__seq(self, io=None):
        super(Hawk2, self)._write__seq(io)
        for i in range(len(self.records)):
            pass
            if self._io.is_eof():
                raise kaitaistruct.ConsistencyError(u"records", 0, self._io.size() - self._io.pos())
            self.records[i]._write__seq(self._io)

        if not self._io.is_eof():
            raise kaitaistruct.ConsistencyError(u"records", 0, self._io.size() - self._io.pos())


    def _check(self):
        for i in range(len(self.records)):
            pass
            if self.records[i]._root != self._root:
                raise kaitaistruct.ConsistencyError(u"records", self._root, self.records[i]._root)
            if self.records[i]._parent != self:
                raise kaitaistruct.ConsistencyError(u"records", self, self.records[i]._parent)

        self._dirty = False

    class Bod(ReadWriteKaitaiStruct):
        """Beginning of data. HWK2DAT requires len == 25 and version == 2, else "This file is
        not version 2.0 data format". `version` checks both. It is the first record in both
        corpus files; the spec does not enforce that position (a decoder should).
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.Bod, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.time = Hawk2.Pstr(self._io, self, self._root)
            self.time._read()
            self.date = Hawk2.Pstr(self._io, self, self._root)
            self.date._read()
            self.version = self._io.read_u1()
            _ = self.version
            if not  ((_ == 2) and (self._parent.len == 25)) :
                raise kaitaistruct.ValidationExprError(self.version, self._io, u"/types/bod/seq/2")
            self._dirty = False


        def _fetch_instances(self):
            pass
            self.time._fetch_instances()
            self.date._fetch_instances()


        def _write__seq(self, io=None):
            super(Hawk2.Bod, self)._write__seq(io)
            self.time._write__seq(self._io)
            self.date._write__seq(self._io)
            self._io.write_u1(self.version)


        def _check(self):
            if self.time._root != self._root:
                raise kaitaistruct.ConsistencyError(u"time", self._root, self.time._root)
            if self.time._parent != self:
                raise kaitaistruct.ConsistencyError(u"time", self, self.time._parent)
            if self.date._root != self._root:
                raise kaitaistruct.ConsistencyError(u"date", self._root, self.date._root)
            if self.date._parent != self:
                raise kaitaistruct.ConsistencyError(u"date", self, self.date._parent)
            _ = self.version
            if not  ((_ == 2) and (self._parent.len == 25)) :
                raise kaitaistruct.ValidationExprError(self.version, None, u"/types/bod/seq/2")
            self._dirty = False


    class Channel(ReadWriteKaitaiStruct):
        def __init__(self, index, _io=None, _parent=None, _root=None):
            super(Hawk2.Channel, self).__init__(_io)
            self._parent = _parent
            self._root = _root
            self.index = index

        def _read(self):
            if self.code != 0:
                pass
                _on = self.code
                if _on == 1:
                    pass
                    self.value = self._io.read_u1()
                elif _on == 2:
                    pass
                    self.value = self._io.read_u2le()
                elif _on == 3:
                    pass
                    self.value = self._io.read_u4le()

            self._dirty = False


        def _fetch_instances(self):
            pass
            if self.code != 0:
                pass
                _on = self.code
                if _on == 1:
                    pass
                elif _on == 2:
                    pass
                elif _on == 3:
                    pass



        def _write__seq(self, io=None):
            super(Hawk2.Channel, self)._write__seq(io)
            if self.code != 0:
                pass
                _on = self.code
                if _on == 1:
                    pass
                    self._io.write_u1(self.value)
                elif _on == 2:
                    pass
                    self._io.write_u2le(self.value)
                elif _on == 3:
                    pass
                    self._io.write_u4le(self.value)



        def _check(self):
            if self.code != 0:
                pass
                _on = self.code
                if _on == 1:
                    pass
                elif _on == 2:
                    pass
                elif _on == 3:
                    pass

            self._dirty = False

        @property
        def bin_width_kev_um(self):
            if hasattr(self, '_m_bin_width_kev_um'):
                return self._m_bin_width_kev_um

            self._m_bin_width_kev_um = (0.1 if self.index < 256 else 1.5)
            return getattr(self, '_m_bin_width_kev_um', None)

        def _invalidate_bin_width_kev_um(self):
            del self._m_bin_width_kev_um
        @property
        def code(self):
            if hasattr(self, '_m_code'):
                return self._m_code

            self._m_code = self._parent.width_map[self.index // 8] >> 14 - 2 * (self.index % 8) & 3
            return getattr(self, '_m_code', None)

        def _invalidate_code(self):
            del self._m_code
        @property
        def counts(self):
            if hasattr(self, '_m_counts'):
                return self._m_counts

            self._m_counts = (0 if self.code == 0 else self.value)
            return getattr(self, '_m_counts', None)

        def _invalidate_counts(self):
            del self._m_counts
        @property
        def is_high_gain(self):
            if hasattr(self, '_m_is_high_gain'):
                return self._m_is_high_gain

            self._m_is_high_gain = self.index < 256
            return getattr(self, '_m_is_high_gain', None)

        def _invalidate_is_high_gain(self):
            del self._m_is_high_gain
        @property
        def y_low_kev_um(self):
            """Lower bin edge in keV/um; the bin is [y_low, y_low + bin_width). No file field
            and no oracle output depends on the width; it is physics metadata.
            High gain, 0.1 per channel: gamma_cpm == sum(hi[0:100]) (cut at 10 keV/um), and
            the instrument's own Q table text, "Table 1, for hi gain 0 to 25kev/um 0.1 keV/um
            steps", with values equal to ICRP-60 Q at (j + 0.5) * 0.1.
            Low gain, 1.5 per channel from 0: both corpus files carry the instrument TEXT
            "Table 2, for low gain 0 to 1536 kev/um 1.5 keV/um steps", whose 1024 values equal
            ICRP-60 Q at (j + 0.5) * 1.5 within 0.005 (width 1.0 misses by up to 10.6). On
            E1906211 the low-gain tail above 8 keV/um matches the high-gain tail for a width
            of ~1.4 (heuristic fit) rather than 1.0. SPECT2's "l" header literal also says "@ 1.5 keV/um",
            and the ODZ-UJF calibration scripts use 1.5 (docs/research/2/findings.md). The
            datasheet's 0..1024 keV/um (1.0) is what the v1 file states for itself, so the
            width is an instrument setting recorded in each file's Q table text.
            SPECT2's "t" table labels low-gain channel j as "j to j+1" under a "keV/um"
            header: those are the integer channel index (code 0x1a73, integer Write, no
            scaling), not a width of 1.0. A decoder reproducing SPECT2 text prints the
            index; see RE_NOTES.md §3.
            """
            if hasattr(self, '_m_y_low_kev_um'):
                return self._m_y_low_kev_um

            self._m_y_low_kev_um = (self.index * 0.1 if self.index < 256 else (self.index - 256) * 1.5)
            return getattr(self, '_m_y_low_kev_um', None)

        def _invalidate_y_low_kev_um(self):
            del self._m_y_low_kev_um

    class LongRecord(ReadWriteKaitaiStruct):
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.LongRecord, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.run_id = self._io.read_u1()
            self.seq_no = self._io.read_u1()
            self.len = self._io.read_u2le()
            self.checksum = self._io.read_u2le()
            _on = self._parent.tag
            if _on == Hawk2.RecType.bod:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk2.Bod(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk2.RecType.gps_text:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk2.Pstr(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk2.RecType.minute_header:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk2.MinuteHeader(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk2.RecType.row_text:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk2.Pstr(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk2.RecType.spectrum:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk2.Spectrum(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk2.RecType.text:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk2.Pstr(_io__raw_payload, self, self._root)
                self.payload._read()
            else:
                pass
                self.payload = self._io.read_bytes(self.len - 7)
            self._dirty = False


        def _fetch_instances(self):
            pass
            _on = self._parent.tag
            if _on == Hawk2.RecType.bod:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk2.RecType.gps_text:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk2.RecType.minute_header:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk2.RecType.row_text:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk2.RecType.spectrum:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk2.RecType.text:
                pass
                self.payload._fetch_instances()
            else:
                pass


        def _write__seq(self, io=None):
            super(Hawk2.LongRecord, self)._write__seq(io)
            self._io.write_u1(self.run_id)
            self._io.write_u1(self.seq_no)
            self._io.write_u2le(self.len)
            self._io.write_u2le(self.checksum)
            _on = self._parent.tag
            if _on == Hawk2.RecType.bod:
                pass
                _io__raw_payload = KaitaiStream(BytesIO(bytearray(self.len - 7)))
                self._io.add_child_stream(_io__raw_payload)
                _pos2 = self._io.pos()
                self._io.seek(self._io.pos() + (self.len - 7))
                def handler(parent, _io__raw_payload=_io__raw_payload):
                    self._raw_payload = _io__raw_payload.to_byte_array()
                    if len(self._raw_payload) != self.len - 7:
                        raise kaitaistruct.ConsistencyError(u"raw(payload)", self.len - 7, len(self._raw_payload))
                    parent.write_bytes(self._raw_payload)
                _io__raw_payload.write_back_handler = KaitaiStream.WriteBackHandler(_pos2, handler)
                self.payload._write__seq(_io__raw_payload)
            elif _on == Hawk2.RecType.gps_text:
                pass
                _io__raw_payload = KaitaiStream(BytesIO(bytearray(self.len - 7)))
                self._io.add_child_stream(_io__raw_payload)
                _pos2 = self._io.pos()
                self._io.seek(self._io.pos() + (self.len - 7))
                def handler(parent, _io__raw_payload=_io__raw_payload):
                    self._raw_payload = _io__raw_payload.to_byte_array()
                    if len(self._raw_payload) != self.len - 7:
                        raise kaitaistruct.ConsistencyError(u"raw(payload)", self.len - 7, len(self._raw_payload))
                    parent.write_bytes(self._raw_payload)
                _io__raw_payload.write_back_handler = KaitaiStream.WriteBackHandler(_pos2, handler)
                self.payload._write__seq(_io__raw_payload)
            elif _on == Hawk2.RecType.minute_header:
                pass
                _io__raw_payload = KaitaiStream(BytesIO(bytearray(self.len - 7)))
                self._io.add_child_stream(_io__raw_payload)
                _pos2 = self._io.pos()
                self._io.seek(self._io.pos() + (self.len - 7))
                def handler(parent, _io__raw_payload=_io__raw_payload):
                    self._raw_payload = _io__raw_payload.to_byte_array()
                    if len(self._raw_payload) != self.len - 7:
                        raise kaitaistruct.ConsistencyError(u"raw(payload)", self.len - 7, len(self._raw_payload))
                    parent.write_bytes(self._raw_payload)
                _io__raw_payload.write_back_handler = KaitaiStream.WriteBackHandler(_pos2, handler)
                self.payload._write__seq(_io__raw_payload)
            elif _on == Hawk2.RecType.row_text:
                pass
                _io__raw_payload = KaitaiStream(BytesIO(bytearray(self.len - 7)))
                self._io.add_child_stream(_io__raw_payload)
                _pos2 = self._io.pos()
                self._io.seek(self._io.pos() + (self.len - 7))
                def handler(parent, _io__raw_payload=_io__raw_payload):
                    self._raw_payload = _io__raw_payload.to_byte_array()
                    if len(self._raw_payload) != self.len - 7:
                        raise kaitaistruct.ConsistencyError(u"raw(payload)", self.len - 7, len(self._raw_payload))
                    parent.write_bytes(self._raw_payload)
                _io__raw_payload.write_back_handler = KaitaiStream.WriteBackHandler(_pos2, handler)
                self.payload._write__seq(_io__raw_payload)
            elif _on == Hawk2.RecType.spectrum:
                pass
                _io__raw_payload = KaitaiStream(BytesIO(bytearray(self.len - 7)))
                self._io.add_child_stream(_io__raw_payload)
                _pos2 = self._io.pos()
                self._io.seek(self._io.pos() + (self.len - 7))
                def handler(parent, _io__raw_payload=_io__raw_payload):
                    self._raw_payload = _io__raw_payload.to_byte_array()
                    if len(self._raw_payload) != self.len - 7:
                        raise kaitaistruct.ConsistencyError(u"raw(payload)", self.len - 7, len(self._raw_payload))
                    parent.write_bytes(self._raw_payload)
                _io__raw_payload.write_back_handler = KaitaiStream.WriteBackHandler(_pos2, handler)
                self.payload._write__seq(_io__raw_payload)
            elif _on == Hawk2.RecType.text:
                pass
                _io__raw_payload = KaitaiStream(BytesIO(bytearray(self.len - 7)))
                self._io.add_child_stream(_io__raw_payload)
                _pos2 = self._io.pos()
                self._io.seek(self._io.pos() + (self.len - 7))
                def handler(parent, _io__raw_payload=_io__raw_payload):
                    self._raw_payload = _io__raw_payload.to_byte_array()
                    if len(self._raw_payload) != self.len - 7:
                        raise kaitaistruct.ConsistencyError(u"raw(payload)", self.len - 7, len(self._raw_payload))
                    parent.write_bytes(self._raw_payload)
                _io__raw_payload.write_back_handler = KaitaiStream.WriteBackHandler(_pos2, handler)
                self.payload._write__seq(_io__raw_payload)
            else:
                pass
                self._io.write_bytes(self.payload)


        def _check(self):
            _on = self._parent.tag
            if _on == Hawk2.RecType.bod:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk2.RecType.gps_text:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk2.RecType.minute_header:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk2.RecType.row_text:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk2.RecType.spectrum:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk2.RecType.text:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            else:
                pass
                if len(self.payload) != self.len - 7:
                    raise kaitaistruct.ConsistencyError(u"payload", self.len - 7, len(self.payload))
            self._dirty = False


    class MinuteHeader(ReadWriteKaitaiStruct):
        """Start of a one-minute block. Gives the Local time / date / elapsed columns of the HWK2DAT row (code 0x444)."""
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.MinuteHeader, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.elapsed = Hawk2.Pstr(self._io, self, self._root)
            self.elapsed._read()
            self.unknown = self._io.read_u2le()
            self.time = Hawk2.Pstr(self._io, self, self._root)
            self.time._read()
            self.date = Hawk2.Pstr(self._io, self, self._root)
            self.date._read()
            self._dirty = False


        def _fetch_instances(self):
            pass
            self.elapsed._fetch_instances()
            self.time._fetch_instances()
            self.date._fetch_instances()


        def _write__seq(self, io=None):
            super(Hawk2.MinuteHeader, self)._write__seq(io)
            self.elapsed._write__seq(self._io)
            self._io.write_u2le(self.unknown)
            self.time._write__seq(self._io)
            self.date._write__seq(self._io)


        def _check(self):
            if self.elapsed._root != self._root:
                raise kaitaistruct.ConsistencyError(u"elapsed", self._root, self.elapsed._root)
            if self.elapsed._parent != self:
                raise kaitaistruct.ConsistencyError(u"elapsed", self, self.elapsed._parent)
            if self.time._root != self._root:
                raise kaitaistruct.ConsistencyError(u"time", self._root, self.time._root)
            if self.time._parent != self:
                raise kaitaistruct.ConsistencyError(u"time", self, self.time._parent)
            if self.date._root != self._root:
                raise kaitaistruct.ConsistencyError(u"date", self._root, self.date._root)
            if self.date._parent != self:
                raise kaitaistruct.ConsistencyError(u"date", self, self.date._parent)
            self._dirty = False


    class Pstr(ReadWriteKaitaiStruct):
        """Turbo Pascal short string (length byte + chars). As the whole payload of ea/6a/6b it
        fills the payload exactly; inside bod and minute_header it is one field of several.
        Text is 7-bit ASCII; one ea record (offset 339 in both files) contains tab bytes.
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.Pstr, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.len = self._io.read_u1()
            self.value = (self._io.read_bytes(self.len)).decode(u"ASCII")
            self._dirty = False


        def _fetch_instances(self):
            pass


        def _write__seq(self, io=None):
            super(Hawk2.Pstr, self)._write__seq(io)
            self._io.write_u1(self.len)
            self._io.write_bytes((self.value).encode(u"ASCII"))


        def _check(self):
            if len((self.value).encode(u"ASCII")) != self.len:
                raise kaitaistruct.ConsistencyError(u"value", self.len, len((self.value).encode(u"ASCII")))
            self._dirty = False


    class Record(ReadWriteKaitaiStruct):
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.Record, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.tag = KaitaiStream.resolve_enum(Hawk2.RecType, self._io.read_u1())
            _on = self.tag
            if _on == Hawk2.RecType.dose_sample_a:
                pass
                self.body = Hawk2.ShortItem(self._io, self, self._root)
                self.body._read()
            elif _on == Hawk2.RecType.dose_sample_b:
                pass
                self.body = Hawk2.ShortItem(self._io, self, self._root)
                self.body._read()
            elif _on == Hawk2.RecType.doseq_sample_a:
                pass
                self.body = Hawk2.ShortItem(self._io, self, self._root)
                self.body._read()
            elif _on == Hawk2.RecType.doseq_sample_b:
                pass
                self.body = Hawk2.ShortItem(self._io, self, self._root)
                self.body._read()
            else:
                pass
                self.body = Hawk2.LongRecord(self._io, self, self._root)
                self.body._read()
            self._dirty = False


        def _fetch_instances(self):
            pass
            _on = self.tag
            if _on == Hawk2.RecType.dose_sample_a:
                pass
                self.body._fetch_instances()
            elif _on == Hawk2.RecType.dose_sample_b:
                pass
                self.body._fetch_instances()
            elif _on == Hawk2.RecType.doseq_sample_a:
                pass
                self.body._fetch_instances()
            elif _on == Hawk2.RecType.doseq_sample_b:
                pass
                self.body._fetch_instances()
            else:
                pass
                self.body._fetch_instances()


        def _write__seq(self, io=None):
            super(Hawk2.Record, self)._write__seq(io)
            self._io.write_u1(int(self.tag))
            _on = self.tag
            if _on == Hawk2.RecType.dose_sample_a:
                pass
                self.body._write__seq(self._io)
            elif _on == Hawk2.RecType.dose_sample_b:
                pass
                self.body._write__seq(self._io)
            elif _on == Hawk2.RecType.doseq_sample_a:
                pass
                self.body._write__seq(self._io)
            elif _on == Hawk2.RecType.doseq_sample_b:
                pass
                self.body._write__seq(self._io)
            else:
                pass
                self.body._write__seq(self._io)


        def _check(self):
            _on = self.tag
            if _on == Hawk2.RecType.dose_sample_a:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            elif _on == Hawk2.RecType.dose_sample_b:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            elif _on == Hawk2.RecType.doseq_sample_a:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            elif _on == Hawk2.RecType.doseq_sample_b:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            else:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            self._dirty = False

        @property
        def is_short(self):
            if hasattr(self, '_m_is_short'):
                return self._m_is_short

            self._m_is_short =  ((self.tag == Hawk2.RecType.dose_sample_a) or (self.tag == Hawk2.RecType.dose_sample_b) or (self.tag == Hawk2.RecType.doseq_sample_a) or (self.tag == Hawk2.RecType.doseq_sample_b)) 
            return getattr(self, '_m_is_short', None)

        def _invalidate_is_short(self):
            del self._m_is_short

    class ShortItem(ReadWriteKaitaiStruct):
        """4-second dose sample. HWK2DAT reads it (code 0x750), converts the value with the
        routine at code 0x1480 and builds the label "[DOS2] " (aa, 9a) or "[DOSEQ2] "
        (4a, 3a), but prints nothing. The 15 samples of a minute sum to that minute's D.
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.ShortItem, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.raw = self._io.read_u2le()
            self._dirty = False


        def _fetch_instances(self):
            pass


        def _write__seq(self, io=None):
            super(Hawk2.ShortItem, self)._write__seq(io)
            self._io.write_u2le(self.raw)


        def _check(self):
            self._dirty = False

        @property
        def decade(self):
            if hasattr(self, '_m_decade'):
                return self._m_decade

            self._m_decade = self.raw >> 11
            return getattr(self, '_m_decade', None)

        def _invalidate_decade(self):
            del self._m_decade
        @property
        def log10_dose_gy(self):
            """Dose of the sample in Gy is 10 ** log10_dose_gy (Kaitai has no pow(), so the
            exponent is exposed). Code 0x1480 computes exp(ln(10) * (e + m/2048 - 15)) with
            6-byte Reals. The 15 samples of a minute sum to the HWK2DAT D of that minute:
            ratio 0.998..1.003 on E1906211 (8 minutes); on E0001011 the 390 complete minutes
            sum to 4.608e-6 Gy against 4.564e-6 Gy of D (ratio 1.009; 4.609e-6 Gy if the 12
            items of the incomplete last minute, which has no D, are included). Per-minute
            ratio on E0001011: 0.37..1.59 at ~1 nGy/min, unexplained.
            Whether 4a/3a hold dose equivalent in Sv is not checked (absent from corpus).
            """
            if hasattr(self, '_m_log10_dose_gy'):
                return self._m_log10_dose_gy

            self._m_log10_dose_gy = (self.decade + self.mantissa / 2048.0) - 15
            return getattr(self, '_m_log10_dose_gy', None)

        def _invalidate_log10_dose_gy(self):
            del self._m_log10_dose_gy
        @property
        def mantissa(self):
            if hasattr(self, '_m_mantissa'):
                return self._m_mantissa

            self._m_mantissa = self.raw & 2047
            return getattr(self, '_m_mantissa', None)

        def _invalidate_mantissa(self):
            del self._m_mantissa

    class Spectrum(ReadWriteKaitaiStruct):
        """One minute of pulse-height counts: channels 0..255 high gain (0.1 keV/um per
        channel), channels 256..1279 low gain (1.5 keV/um per channel, see y_low_kev_um).
        Variable-width packing.
        
        Length limit of the vendor tools: record len (header included) is 329 + value bytes,
        at most 5449 (all 1280 channels code 3). Both tools handle at most 5446: for a longer
        record HWK2DAT decodes the first 5446 bytes and frames the rest as the next record
        ("Bad Record Type found"), and SPECT2 skips the whole record and drops that minute
        (docs/coverage.md, mutation runs by stream E). Only two shapes exceed 5446: all 1280
        channels code 3 (5449 B), or 1279 code 3 plus one code 2 (5447 B); 5448 cannot occur.
        If the instrument uses the smallest code that fits each value (as in the corpus: code 3
        only for values >= 69 679), both need >= 1279 channels above 65535 counts in one
        minute; the format itself does not forbid code 3 for small values. The corpus maximum
        is 912 B (19 code-3 values in all of E1906211). The spec does not reject 5447/5449,
        because nothing shows the instrument cannot write them; a writer should stay at or
        below 5446, and a reader should expect the tools to disagree above it.
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk2.Spectrum, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.width_map = []
            for i in range(160):
                self.width_map.append(self._io.read_u2le())

            self.len_values = self._io.read_u2le()
            self.channels = []
            for i in range(1280):
                _t_channels = Hawk2.Channel(i, self._io, self, self._root)
                try:
                    _t_channels._read()
                finally:
                    self.channels.append(_t_channels)

            self._dirty = False


        def _fetch_instances(self):
            pass
            for i in range(len(self.width_map)):
                pass

            for i in range(len(self.channels)):
                pass
                self.channels[i]._fetch_instances()



        def _write__seq(self, io=None):
            super(Hawk2.Spectrum, self)._write__seq(io)
            for i in range(len(self.width_map)):
                pass
                self._io.write_u2le(self.width_map[i])

            self._io.write_u2le(self.len_values)
            for i in range(len(self.channels)):
                pass
                self.channels[i]._write__seq(self._io)



        def _check(self):
            if len(self.width_map) != 160:
                raise kaitaistruct.ConsistencyError(u"width_map", 160, len(self.width_map))
            for i in range(len(self.width_map)):
                pass

            if len(self.channels) != 1280:
                raise kaitaistruct.ConsistencyError(u"channels", 1280, len(self.channels))
            for i in range(len(self.channels)):
                pass
                if self.channels[i]._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"channels", self._root, self.channels[i]._root)
                if self.channels[i]._parent != self:
                    raise kaitaistruct.ConsistencyError(u"channels", self, self.channels[i]._parent)
                if self.channels[i].index != i:
                    raise kaitaistruct.ConsistencyError(u"channels", i, self.channels[i].index)

            self._dirty = False



