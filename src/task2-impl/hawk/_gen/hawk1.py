# This is a generated file! Please edit source .ksy file and use kaitai-struct-compiler to rebuild
# type: ignore

import kaitaistruct
from kaitaistruct import ReadWriteKaitaiStruct, KaitaiStream, BytesIO
from enum import IntEnum


if getattr(kaitaistruct, 'API_VERSION', (0, 9)) < (0, 11):
    raise Exception("Incompatible Kaitai Struct Python API: 0.11 or later is required, but you have %s" % (kaitaistruct.__version__))

class Hawk1(ReadWriteKaitaiStruct):
    """A v1 file has the same framing as v2 (hawk2.ksy): a flat stream of records, no file
    header, no padding, records to EOF. The first byte (tag) selects the shape:
    
    * short item (tags 0xaa, 0x9a, 0x4a, 0x3a): 3 bytes, tag + u2 value;
    * long record (any other tag): 7-byte header [tag][run_id][seq][len u2][cksum u2] then
      `len - 7` payload bytes.
    
    Differences from v2 (RE_NOTES_v1.md, §3):
    * BOD (0a) is 24 bytes long and has no version byte (v2: 25 bytes, version = 2). This is
      what both vendor tools reject.
    * The spectrum record has tag 0xba (v2: 0x1a); its payload layout is identical.
    * The file starts with 2 TEXT records that carry the previous run's run_id and seq
      (0x66, seq 0x67 and 0x68); seq restarts at 0 with the BOD.
    * Low-gain channels are 1.0 keV/um wide (instrument Q table text), not 1.5 as the
      instrument states for the v2 files.
    
    .. seealso::
       src/task2-impl/spec/RE_NOTES_v1.md
    """

    class RecType(IntEnum):
        bod = 10
        doseq_sample_b = 58
        doseq_sample_a = 74
        minute_header = 90
        gps_text = 106
        row_text = 107
        dose_sample_b = 154
        dose_sample_a = 170
        spectrum = 186
        text = 234
        eod = 255
    def __init__(self, _io=None, _parent=None, _root=None):
        super(Hawk1, self).__init__(_io)
        self._parent = _parent
        self._root = _root or self

    def _read(self):
        self.records = []
        i = 0
        while not self._io.is_eof():
            _t_records = Hawk1.Record(self._io, self, self._root)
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
        super(Hawk1, self)._write__seq(io)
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
        """Beginning of data, len 24. It is the v2 BOD without the trailing version byte.
        HWK2DAT's BOD handler (code 0x75) requires len == 25 and a byte 2 at record offset 24,
        and prints "This file is not version 2.0 data format" for this record. With a byte 2
        appended (len 25) it prints "[BOD  ] 12:43:07 24MAR21,  RunId $5E".
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.Bod, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.time = Hawk1.Pstr(self._io, self, self._root)
            self.time._read()
            self.date = Hawk1.Pstr(self._io, self, self._root)
            self.date._read()
            self._dirty = False


        def _fetch_instances(self):
            pass
            self.time._fetch_instances()
            self.date._fetch_instances()


        def _write__seq(self, io=None):
            super(Hawk1.Bod, self)._write__seq(io)
            self.time._write__seq(self._io)
            self.date._write__seq(self._io)


        def _check(self):
            if self.time._root != self._root:
                raise kaitaistruct.ConsistencyError(u"time", self._root, self.time._root)
            if self.time._parent != self:
                raise kaitaistruct.ConsistencyError(u"time", self, self.time._parent)
            if self.date._root != self._root:
                raise kaitaistruct.ConsistencyError(u"date", self._root, self.date._root)
            if self.date._parent != self:
                raise kaitaistruct.ConsistencyError(u"date", self, self.date._parent)
            self._dirty = False

        @property
        def has_version_byte(self):
            """Always false in v1; true is the v2 layout (hawk2.ksy)."""
            if hasattr(self, '_m_has_version_byte'):
                return self._m_has_version_byte

            self._m_has_version_byte = self._parent.len == 25
            return getattr(self, '_m_has_version_byte', None)

        def _invalidate_has_version_byte(self):
            del self._m_has_version_byte

    class Channel(ReadWriteKaitaiStruct):
        def __init__(self, index, _io=None, _parent=None, _root=None):
            super(Hawk1.Channel, self).__init__(_io)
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
            super(Hawk1.Channel, self)._write__seq(io)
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

            self._m_bin_width_kev_um = (0.1 if self.index < 256 else 1.0)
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
            """Lower bin edge in keV/um; the bin is [y_low, y_low + bin_width). The instrument
            writes its Q tables into this file as TEXT: "Table 1, for hi gain 0 to 25kev/um
            0.1 keV/um steps" and "Table 2, for low gain 0 to 1023 kev/um 1 keV/um steps".
            The tabulated values equal ICRP-60 Q(L) at the bin centres (j + 0.5) * width
            within 0.005 for width 0.1 (256 values) and 1.0 (1024 values); width 1.5 misses
            by up to 10.6. The v2 files state 1.5 keV/um for the low gain, and hawk2.ksy uses
            1.5 (RE_NOTES_v1.md, §5). No oracle output depends on the width: SPECT2's "t"
            labels are the integer channel index (RE_NOTES.md §3). The hi/lo tail overlap on
            this file (1 345 counts above 8 keV/um) prefers 1.0 to 1.5 but is too thin to decide.
            """
            if hasattr(self, '_m_y_low_kev_um'):
                return self._m_y_low_kev_um

            self._m_y_low_kev_um = (self.index * 0.1 if self.index < 256 else (self.index - 256) * 1.0)
            return getattr(self, '_m_y_low_kev_um', None)

        def _invalidate_y_low_kev_um(self):
            del self._m_y_low_kev_um

    class LongRecord(ReadWriteKaitaiStruct):
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.LongRecord, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.run_id = self._io.read_u1()
            self.seq_no = self._io.read_u1()
            self.len = self._io.read_u2le()
            self.checksum = self._io.read_u2le()
            _on = self._parent.tag
            if _on == Hawk1.RecType.bod:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk1.Bod(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk1.RecType.gps_text:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk1.Pstr(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk1.RecType.minute_header:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk1.MinuteHeader(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk1.RecType.row_text:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk1.Pstr(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk1.RecType.spectrum:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk1.Spectrum(_io__raw_payload, self, self._root)
                self.payload._read()
            elif _on == Hawk1.RecType.text:
                pass
                self._raw_payload = self._io.read_bytes(self.len - 7)
                _io__raw_payload = KaitaiStream(BytesIO(self._raw_payload))
                self.payload = Hawk1.Pstr(_io__raw_payload, self, self._root)
                self.payload._read()
            else:
                pass
                self.payload = self._io.read_bytes(self.len - 7)
            self._dirty = False


        def _fetch_instances(self):
            pass
            _on = self._parent.tag
            if _on == Hawk1.RecType.bod:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk1.RecType.gps_text:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk1.RecType.minute_header:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk1.RecType.row_text:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk1.RecType.spectrum:
                pass
                self.payload._fetch_instances()
            elif _on == Hawk1.RecType.text:
                pass
                self.payload._fetch_instances()
            else:
                pass


        def _write__seq(self, io=None):
            super(Hawk1.LongRecord, self)._write__seq(io)
            self._io.write_u1(self.run_id)
            self._io.write_u1(self.seq_no)
            self._io.write_u2le(self.len)
            self._io.write_u2le(self.checksum)
            _on = self._parent.tag
            if _on == Hawk1.RecType.bod:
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
            elif _on == Hawk1.RecType.gps_text:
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
            elif _on == Hawk1.RecType.minute_header:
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
            elif _on == Hawk1.RecType.row_text:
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
            elif _on == Hawk1.RecType.spectrum:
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
            elif _on == Hawk1.RecType.text:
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
            if _on == Hawk1.RecType.bod:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk1.RecType.gps_text:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk1.RecType.minute_header:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk1.RecType.row_text:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk1.RecType.spectrum:
                pass
                if self.payload._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"payload", self._root, self.payload._root)
                if self.payload._parent != self:
                    raise kaitaistruct.ConsistencyError(u"payload", self, self.payload._parent)
            elif _on == Hawk1.RecType.text:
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
        """Start of a one-minute block, same layout as v2 (len 37)."""
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.MinuteHeader, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.elapsed = Hawk1.Pstr(self._io, self, self._root)
            self.elapsed._read()
            self.unknown = self._io.read_u2le()
            self.time = Hawk1.Pstr(self._io, self, self._root)
            self.time._read()
            self.date = Hawk1.Pstr(self._io, self, self._root)
            self.date._read()
            self._dirty = False


        def _fetch_instances(self):
            pass
            self.elapsed._fetch_instances()
            self.time._fetch_instances()
            self.date._fetch_instances()


        def _write__seq(self, io=None):
            super(Hawk1.MinuteHeader, self)._write__seq(io)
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
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.Pstr, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.len = self._io.read_u1()
            self.value = (self._io.read_bytes(self.len)).decode(u"ASCII")
            self._dirty = False


        def _fetch_instances(self):
            pass


        def _write__seq(self, io=None):
            super(Hawk1.Pstr, self)._write__seq(io)
            self._io.write_u1(self.len)
            self._io.write_bytes((self.value).encode(u"ASCII"))


        def _check(self):
            if len((self.value).encode(u"ASCII")) != self.len:
                raise kaitaistruct.ConsistencyError(u"value", self.len, len((self.value).encode(u"ASCII")))
            self._dirty = False


    class Record(ReadWriteKaitaiStruct):
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.Record, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.tag = KaitaiStream.resolve_enum(Hawk1.RecType, self._io.read_u1())
            _on = self.tag
            if _on == Hawk1.RecType.dose_sample_a:
                pass
                self.body = Hawk1.ShortItem(self._io, self, self._root)
                self.body._read()
            elif _on == Hawk1.RecType.dose_sample_b:
                pass
                self.body = Hawk1.ShortItem(self._io, self, self._root)
                self.body._read()
            elif _on == Hawk1.RecType.doseq_sample_a:
                pass
                self.body = Hawk1.ShortItem(self._io, self, self._root)
                self.body._read()
            elif _on == Hawk1.RecType.doseq_sample_b:
                pass
                self.body = Hawk1.ShortItem(self._io, self, self._root)
                self.body._read()
            else:
                pass
                self.body = Hawk1.LongRecord(self._io, self, self._root)
                self.body._read()
            self._dirty = False


        def _fetch_instances(self):
            pass
            _on = self.tag
            if _on == Hawk1.RecType.dose_sample_a:
                pass
                self.body._fetch_instances()
            elif _on == Hawk1.RecType.dose_sample_b:
                pass
                self.body._fetch_instances()
            elif _on == Hawk1.RecType.doseq_sample_a:
                pass
                self.body._fetch_instances()
            elif _on == Hawk1.RecType.doseq_sample_b:
                pass
                self.body._fetch_instances()
            else:
                pass
                self.body._fetch_instances()


        def _write__seq(self, io=None):
            super(Hawk1.Record, self)._write__seq(io)
            self._io.write_u1(int(self.tag))
            _on = self.tag
            if _on == Hawk1.RecType.dose_sample_a:
                pass
                self.body._write__seq(self._io)
            elif _on == Hawk1.RecType.dose_sample_b:
                pass
                self.body._write__seq(self._io)
            elif _on == Hawk1.RecType.doseq_sample_a:
                pass
                self.body._write__seq(self._io)
            elif _on == Hawk1.RecType.doseq_sample_b:
                pass
                self.body._write__seq(self._io)
            else:
                pass
                self.body._write__seq(self._io)


        def _check(self):
            _on = self.tag
            if _on == Hawk1.RecType.dose_sample_a:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            elif _on == Hawk1.RecType.dose_sample_b:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            elif _on == Hawk1.RecType.doseq_sample_a:
                pass
                if self.body._root != self._root:
                    raise kaitaistruct.ConsistencyError(u"body", self._root, self.body._root)
                if self.body._parent != self:
                    raise kaitaistruct.ConsistencyError(u"body", self, self.body._parent)
            elif _on == Hawk1.RecType.doseq_sample_b:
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

            self._m_is_short =  ((self.tag == Hawk1.RecType.dose_sample_a) or (self.tag == Hawk1.RecType.dose_sample_b) or (self.tag == Hawk1.RecType.doseq_sample_a) or (self.tag == Hawk1.RecType.doseq_sample_b)) 
            return getattr(self, '_m_is_short', None)

        def _invalidate_is_short(self):
            del self._m_is_short

    class ShortItem(ReadWriteKaitaiStruct):
        """4-second dose sample, as in v2. 15 per minute (12 in the last, incomplete minute).
        526 of 5 847 values are 0.
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.ShortItem, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.raw = self._io.read_u2le()
            self._dirty = False


        def _fetch_instances(self):
            pass


        def _write__seq(self, io=None):
            super(Hawk1.ShortItem, self)._write__seq(io)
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
            """Dose of the sample in Gy is 10 ** log10_dose_gy (v2 formula, code 0x1480).
            Summed over the file: 2.960e-6 Gy against 2.933e-6 Gy from the minute D texts
            (ratio 1.009; E0001011 gives 1.009 with the same formula). Per minute the ratio
            scatters 0.25..1.42 (median 0.72) at a median D of 1.3 nGy/min, as on E0001011. Whether raw
            == 0 means zero dose or 1e-15 Gy is not determined (the difference is negligible).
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
        """One minute of pulse-height counts (tag 0xba), same layout as v2's 0x1a record:
        channels 0..255 high gain (0.1 keV/um), channels 256..1279 low gain (1.0 keV/um).
        The v2 tools' 5446-byte record limit (hawk2.ksy spectrum doc) applies to a patched
        copy; the largest ba record here is 450 B.
        """
        def __init__(self, _io=None, _parent=None, _root=None):
            super(Hawk1.Spectrum, self).__init__(_io)
            self._parent = _parent
            self._root = _root

        def _read(self):
            self.width_map = []
            for i in range(160):
                self.width_map.append(self._io.read_u2le())

            self.len_values = self._io.read_u2le()
            self.channels = []
            for i in range(1280):
                _t_channels = Hawk1.Channel(i, self._io, self, self._root)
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
            super(Hawk1.Spectrum, self)._write__seq(io)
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



