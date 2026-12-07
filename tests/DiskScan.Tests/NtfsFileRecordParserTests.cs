using System.Buffers.Binary;
using System.Text;
using DiskScan.Core.Mft;
using Xunit;

public class NtfsFileRecordParserTests
{
    // ---- synthetic NTFS file record builders (no real disk) ----

    private static int Align8(int n) => (n + 7) & ~7;

    private static byte[] Resident(uint type, byte[] value, string? name = null)
    {
        var nameBytes = name is null ? Array.Empty<byte>() : Encoding.Unicode.GetBytes(name);
        int valueOffset = Align8(24 + nameBytes.Length);
        var b = new byte[Align8(valueOffset + value.Length)];
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), type);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(4), (uint)b.Length);
        b[8] = 0;                                   // resident
        b[9] = (byte)(nameBytes.Length / 2);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(10), 24);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(16), (uint)value.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(20), (ushort)valueOffset);
        nameBytes.CopyTo(b, 24);
        value.CopyTo(b, valueOffset);
        return b;
    }

    private static byte[] NonResident(uint type, ulong startVcn, ulong allocated, ulong real, ushort flags = 0, string? name = null)
    {
        var nameBytes = name is null ? Array.Empty<byte>() : Encoding.Unicode.GetBytes(name);
        var b = new byte[Align8(64 + nameBytes.Length + 8)];
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), type);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(4), (uint)b.Length);
        b[8] = 1;                                   // non-resident
        b[9] = (byte)(nameBytes.Length / 2);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(10), 64);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(12), flags);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(16), startVcn);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(40), allocated);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(48), real);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(56), real);
        nameBytes.CopyTo(b, 64);
        return b;
    }

    private static byte[] StandardInfo(DateTime lastWriteUtc)
    {
        var v = new byte[48];
        BinaryPrimitives.WriteUInt64LittleEndian(v.AsSpan(0), (ulong)lastWriteUtc.AddDays(-1).ToFileTimeUtc());   // created
        BinaryPrimitives.WriteUInt64LittleEndian(v.AsSpan(8), (ulong)lastWriteUtc.ToFileTimeUtc());                // modified
        BinaryPrimitives.WriteUInt64LittleEndian(v.AsSpan(24), (ulong)lastWriteUtc.AddDays(1).ToFileTimeUtc());   // accessed
        return Resident(0x10, v);
    }

    [Fact]
    public void Created_and_last_accessed_times_are_read_from_the_standard_information()
    {
        var rec = Record(InUse, 1, 0, StandardInfo(Stamp), Resident(0x80, Bytes(5)));

        var info = NtfsFileRecordParser.Parse(rec).Info!;

        Assert.Equal(Stamp.AddDays(-1), info.CreatedUtc);
        Assert.Equal(Stamp, info.LastWriteUtc);
        Assert.Equal(Stamp.AddDays(1), info.AccessedUtc);
    }

    [Fact]
    public void A_short_standard_information_gives_no_accessed_time_instead_of_garbage()
    {
        var v = new byte[16];
        BinaryPrimitives.WriteUInt64LittleEndian(v.AsSpan(0), (ulong)Stamp.AddDays(-1).ToFileTimeUtc());
        BinaryPrimitives.WriteUInt64LittleEndian(v.AsSpan(8), (ulong)Stamp.ToFileTimeUtc());
        var rec = Record(InUse, 1, 0, Resident(0x10, v), Resident(0x80, Bytes(5)));

        var info = NtfsFileRecordParser.Parse(rec).Info!;

        Assert.Equal(Stamp, info.LastWriteUtc);
        Assert.Equal(Stamp.AddDays(-1), info.CreatedUtc);
        Assert.Null(info.AccessedUtc);
    }

    /// <summary>Builds a 1024-byte record and applies NTFS fixups the way the file system does.</summary>
    private static byte[] Record(ushort flags, ushort hardLinks, ulong baseRef, params byte[][] attributes)
        => Build(flags, hardLinks, baseRef, 0xABCD, true, attributes);

    private static byte[] Build(ushort flags, ushort hardLinks, ulong baseRef, ushort check, bool goodFixups, byte[][] attributes)
    {
        const int size = 1024;
        var b = new byte[size];
        b[0] = (byte)'F'; b[1] = (byte)'I'; b[2] = (byte)'L'; b[3] = (byte)'E';
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(4), 0x30);                       // update sequence array offset
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(6), (ushort)(size / 512 + 1));   // array entries incl. check value
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(18), hardLinks);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(20), 0x38);                      // first attribute
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(22), flags);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(32), baseRef);

        int pos = 0x38;
        foreach (var a in attributes) { a.CopyTo(b, pos); pos += a.Length; }
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(pos), 0xFFFFFFFF);
        pos += 8;
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(24), (uint)pos);                 // bytes used
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(28), size);                      // bytes allocated

        // Fixups: save the real last 2 bytes of each 512-byte block, stamp the check value over them.
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(0x30), check);
        for (int i = 1; i <= size / 512; i++)
        {
            int tail = i * 512 - 2;
            b[0x30 + 2 * i] = b[tail];
            b[0x30 + 2 * i + 1] = b[tail + 1];
            BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(tail), goodFixups ? check : (ushort)0x1111);
        }
        return b;
    }

    private const ushort InUse = 0x01, IsDir = 0x02;
    private static readonly DateTime Stamp = new(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

    private static byte[] Bytes(int count) => new byte[count];

    // ---- tests ----

    [Fact]
    public void Small_file_with_resident_data_gets_its_size_time_and_link_count()
    {
        var rec = Record(InUse, 1, 0, StandardInfo(Stamp), Resident(0x80, Bytes(123)));

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Problem);
        Assert.False(r.Info!.IsDirectory);
        Assert.Equal(123, r.Info.LogicalSize);
        Assert.Equal(Stamp, r.Info.LastWriteUtc);
        Assert.Equal(1, r.Info.HardLinkCount);
    }

    [Fact]
    public void Large_file_uses_the_real_size_not_the_allocated_size()
    {
        var rec = Record(InUse, 1, 0, StandardInfo(Stamp),
            NonResident(0x80, startVcn: 0, allocated: 8192, real: 5000));

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Problem);
        Assert.Equal(5000, r.Info!.LogicalSize);
    }

    [Fact]
    public void Compressed_or_sparse_file_still_reports_the_logical_size()
    {
        var rec = Record(InUse, 1, 0, NonResident(0x80, 0, allocated: 4096, real: 10_000_000, flags: 0x8001));

        Assert.Equal(10_000_000, NtfsFileRecordParser.Parse(rec).Info!.LogicalSize);
    }

    [Fact]
    public void Hard_link_count_is_reported()
    {
        var rec = Record(InUse, 3, 0, Resident(0x80, Bytes(10)));

        Assert.Equal(3, NtfsFileRecordParser.Parse(rec).Info!.HardLinkCount);
    }

    [Fact]
    public void Directory_has_no_size_and_no_problem()
    {
        var rec = Record((ushort)(InUse | IsDir), 1, 0, StandardInfo(Stamp));

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Problem);
        Assert.True(r.Info!.IsDirectory);
        Assert.Null(r.Info.LogicalSize);
    }

    [Fact]
    public void Named_data_streams_are_ignored_only_the_main_stream_counts()
    {
        var rec = Record(InUse, 1, 0,
            NonResident(0x80, 0, 9_000_000, 9_000_000, name: "Zone.Identifier"),
            Resident(0x80, Bytes(42)));

        Assert.Equal(42, NtfsFileRecordParser.Parse(rec).Info!.LogicalSize);
    }

    [Fact]
    public void Fixups_are_undone_before_reading_values_that_cross_a_sector_end()
    {
        // The first attribute is padding so that the data-size field of the second one sits at bytes
        // 504..511, right where NTFS stamps its check value (bytes 510-511).
        var padding = Resident(0xB0, Bytes(376));                    // 400 bytes: attributes now start at 456
        long realSize = 0x0001_0000_0000_0000;                      // top bytes are non-zero on purpose
        var rec = Record(InUse, 1, 0, padding, NonResident(0x80, 0, (ulong)realSize, (ulong)realSize));

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Problem);
        Assert.Equal(realSize, r.Info!.LogicalSize);
    }

    [Fact]
    public void Wrong_check_value_means_a_corrupt_record()
    {
        var rec = Build(InUse, 1, 0, 0xABCD, goodFixups: false, new[] { Resident(0x80, Bytes(5)) });

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Info);
        Assert.Contains("check failed", r.Problem);
    }

    // ---- Auto mode: records handed back by Windows, which may already have their fixups undone ----

    private static byte[] AlreadyRestored(byte[] stamped)
    {
        var b = (byte[])stamped.Clone();
        int usaCount = BinaryPrimitives.ReadUInt16LittleEndian(b.AsSpan(6));
        for (int i = 1; i < usaCount; i++)            // put the saved real bytes back, as Windows would have
        {
            int tail = i * 512 - 2;
            b[tail] = b[0x30 + 2 * i];
            b[tail + 1] = b[0x30 + 2 * i + 1];
        }
        return b;
    }

    [Fact]
    public void Auto_mode_accepts_a_record_whose_fixups_were_already_undone_but_Raw_mode_does_not()
    {
        var restored = AlreadyRestored(Record(InUse, 1, 0, StandardInfo(Stamp), Resident(0x80, Bytes(77))));

        var auto = NtfsFileRecordParser.Parse(restored, FixupMode.Auto);
        Assert.Null(auto.Problem);
        Assert.Equal(77, auto.Info!.LogicalSize);

        Assert.Contains("check failed", NtfsFileRecordParser.Parse(restored, FixupMode.Raw).Problem);
    }

    [Fact]
    public void Auto_mode_still_restores_a_raw_record_correctly()
    {
        var padding = Resident(0xB0, Bytes(376));
        long realSize = 0x0001_0000_0000_0000;
        var raw = Record(InUse, 1, 0, padding, NonResident(0x80, 0, (ulong)realSize, (ulong)realSize));

        var r = NtfsFileRecordParser.Parse(raw, FixupMode.Auto);

        Assert.Null(r.Problem);
        Assert.Equal(realSize, r.Info!.LogicalSize);
    }

    [Fact]
    public void Raw_mode_still_rejects_a_torn_record_where_only_some_blocks_carry_the_check_value()
    {
        var torn = Record(InUse, 1, 0, Resident(0x80, Bytes(5)));
        BinaryPrimitives.WriteUInt16LittleEndian(torn.AsSpan(2 * 512 - 2), 0x1111);   // second block damaged

        var r = NtfsFileRecordParser.Parse(torn, FixupMode.Raw);

        Assert.Null(r.Info);
        Assert.Contains("check failed", r.Problem);
    }

    [Fact]
    public void Auto_mode_trusts_the_bytes_when_the_saved_copy_is_stale_as_seen_on_real_small_files()
    {
        // Real data from the probe: a small file's content crosses the block end, so the end bytes hold that content
        // (e.g. 0x0A0D) while the saved slot still says 0x0000.
        var padding = Resident(0xB0, Bytes(376));
        long realSize = 0x0001_0000_0000_0000;                          // block 1 ends with the content bytes 0x0001
        var restored = AlreadyRestored(Record(InUse, 1, 0, padding, NonResident(0x80, 0, (ulong)realSize, (ulong)realSize)));
        BinaryPrimitives.WriteUInt16LittleEndian(restored.AsSpan(0x30 + 2), 0x0000);   // stale saved bytes for block 1

        var auto = NtfsFileRecordParser.Parse(restored, FixupMode.Auto);

        Assert.Null(auto.Problem);
        Assert.Equal(realSize, auto.Info!.LogicalSize);
        Assert.Contains("check failed", NtfsFileRecordParser.Parse(restored, FixupMode.Raw).Problem);   // raw data would be corrupt
    }

    [Fact]
    public void Auto_mode_is_not_fooled_when_an_end_byte_pair_coincidentally_equals_the_check_value()
    {
        // This is the real-world false alarm: in a record Windows already restored, one block's last two bytes
        // happen to equal the check value. (At ~1 million files this occurs about 30 times.)
        var padding = Resident(0xB0, Bytes(376));
        long realSize = 0x0001_0000_0000_0000;                       // block 1 ends with the bytes 0x0001
        var restored = AlreadyRestored(Record(InUse, 1, 0, padding, NonResident(0x80, 0, (ulong)realSize, (ulong)realSize)));
        BinaryPrimitives.WriteUInt16LittleEndian(restored.AsSpan(0x30), 0x0001);   // check value == block 1's real bytes

        var r = NtfsFileRecordParser.Parse(restored, FixupMode.Auto);

        Assert.Null(r.Problem);
        Assert.Equal(realSize, r.Info!.LogicalSize);
    }

    // ---- attribute lists and extension records (large or fragmented files) ----

    private static byte[] AttributeListEntry(ulong reference, uint type = 0x80, ulong startVcn = 0, byte nameLength = 0)
    {
        var e = new byte[32];
        BinaryPrimitives.WriteUInt32LittleEndian(e.AsSpan(0), type);
        BinaryPrimitives.WriteUInt16LittleEndian(e.AsSpan(4), 32);
        e[6] = nameLength;
        e[7] = 26;
        BinaryPrimitives.WriteUInt64LittleEndian(e.AsSpan(8), startVcn);
        BinaryPrimitives.WriteUInt64LittleEndian(e.AsSpan(16), reference);
        return e;
    }

    [Fact]
    public void Attribute_list_pointing_at_another_record_asks_the_caller_to_read_it()
    {
        const ulong extension = 0x0001_0000_0000_0064;
        var rec = Record(InUse, 1, 0, StandardInfo(Stamp), Resident(0x20, AttributeListEntry(extension)));

        var r = NtfsFileRecordParser.Parse(rec, FixupMode.Raw, selfRecordNumber: 50);

        Assert.Null(r.Problem);
        Assert.Null(r.Info!.LogicalSize);
        Assert.Equal(extension, r.Info.DataExtensionReference);
        Assert.Equal(Stamp, r.Info.LastWriteUtc);
    }

    [Fact]
    public void Attribute_list_pointing_back_at_the_same_record_is_a_problem_not_a_request()
    {
        var rec = Record(InUse, 1, 0, Resident(0x20, AttributeListEntry(0x0001_0000_0000_0032)));   // 0x32 = 50 = itself

        var r = NtfsFileRecordParser.Parse(rec, FixupMode.Raw, selfRecordNumber: 50);

        Assert.Null(r.Info);
        Assert.NotNull(r.Problem);
    }

    [Fact]
    public void Attribute_list_entries_for_named_streams_or_later_extents_are_not_used()
    {
        var entries = AttributeListEntry(0x64, startVcn: 7).Concat(AttributeListEntry(0x65, nameLength: 3)).ToArray();
        var rec = Record(InUse, 1, 0, Resident(0x20, entries));

        var r = NtfsFileRecordParser.Parse(rec, FixupMode.Raw, selfRecordNumber: 50);

        Assert.Null(r.Info);
        Assert.Contains("extension record", r.Problem);
    }

    [Fact]
    public void Attribute_list_stored_outside_the_record_marks_the_data_location_as_unknown()
    {
        var rec = Record(InUse, 1, 0, StandardInfo(Stamp), NonResident(0x20, 0, 4096, 4096));

        var r = NtfsFileRecordParser.Parse(rec, FixupMode.Raw, selfRecordNumber: 50);

        Assert.Null(r.Problem);                       // not an error: the scanner can search for the extension record
        Assert.True(r.Info!.DataLocationUnknown);
        Assert.Null(r.Info.LogicalSize);
        Assert.Equal(Stamp, r.Info.LastWriteUtc);
    }

    [Fact]
    public void Base_record_number_is_read_from_the_header_cheaply()
    {
        var ext = Record(InUse, 0, baseRef: 0x0003_0000_0000_0032, NonResident(0x80, 0, 1, 1));
        var plain = Record(InUse, 1, 0, Resident(0x80, Bytes(5)));
        var free = Record(0, 1, 0, Resident(0x80, Bytes(5)));

        Assert.Equal(50UL, NtfsFileRecordParser.GetBaseRecordNumber(ext));      // sequence bits are masked off
        Assert.Equal(0UL, NtfsFileRecordParser.GetBaseRecordNumber(plain));     // it is itself a base record
        Assert.Null(NtfsFileRecordParser.GetBaseRecordNumber(free));            // not in use
        Assert.Null(NtfsFileRecordParser.GetBaseRecordNumber(new byte[10]));    // not a record
    }

    [Fact]
    public void Extension_record_gives_the_size_when_it_belongs_to_the_expected_file()
    {
        var ext = Record(InUse, 0, baseRef: 0x0001_0000_0000_0032, NonResident(0x80, 0, 9000, 8765));

        var r = NtfsFileRecordParser.ParseExtension(ext, FixupMode.Raw, baseRecordNumber: 50);

        Assert.Null(r.Problem);
        Assert.Equal(8765, r.Info!.LogicalSize);
    }

    [Fact]
    public void Extension_record_of_a_different_file_is_refused()
    {
        var ext = Record(InUse, 0, baseRef: 0x0001_0000_0000_0099, NonResident(0x80, 0, 9000, 8765));

        var r = NtfsFileRecordParser.ParseExtension(ext, FixupMode.Raw, baseRecordNumber: 50);

        Assert.Null(r.Info);
        Assert.Contains("different file", r.Problem);
    }

    [Fact]
    public void Extension_record_without_the_first_data_extent_gives_no_size()
    {
        var ext = Record(InUse, 0, baseRef: 0x0001_0000_0000_0032, NonResident(0x80, startVcn: 40, allocated: 9000, real: 9000));

        var r = NtfsFileRecordParser.ParseExtension(ext, FixupMode.Raw, baseRecordNumber: 50);

        Assert.Null(r.Info);
        Assert.Contains("no first data extent", r.Problem);
    }

    // ---- a directory's own name (for hidden system folders missing from the enumeration) ----

    [Fact]
    public void Directory_name_and_parent_are_read_preferring_the_real_name_over_the_dos_alias()
    {
        var rec = NtfsRec.Directory(parentReference: 0x000B_0000_0000_000B, name: "$Deleted", sequence: 3);

        var r = NtfsFileRecordParser.ParseDirectoryName(rec, FixupMode.Auto);

        Assert.Null(r.Problem);
        Assert.Equal("$Deleted", r.Info!.Name);                       // not "ALIAS~1"
        Assert.Equal(0x000B_0000_0000_000BUL, r.Info.ParentReference);
        Assert.Equal(3, r.Info.SequenceNumber);
    }

    [Fact]
    public void Directory_name_lookup_refuses_files_and_nameless_directories()
    {
        Assert.Contains("not a directory", NtfsFileRecordParser.ParseDirectoryName(NtfsRec.File(10), FixupMode.Auto).Problem);
        Assert.Contains("no usable file name",
            NtfsFileRecordParser.ParseDirectoryName(NtfsRec.Directory(5, "x", includeName: false), FixupMode.Auto).Problem);
        Assert.NotNull(NtfsFileRecordParser.ParseDirectoryName(new byte[10], FixupMode.Auto).Problem);
    }

    [Fact]
    public void Describe_reports_the_header_without_throwing()
    {
        var text = NtfsFileRecordParser.Describe(Record(InUse, 1, 0, Resident(0x80, Bytes(5))));

        Assert.Contains("signature=FILE", text);
        Assert.Contains("usaCount=3", text);
        Assert.Contains("check=0xABCD", text);
        Assert.Contains("too short", NtfsFileRecordParser.Describe(new byte[4]));
    }

    [Fact]
    public void Record_not_in_use_is_reported()
    {
        var rec = Record(0, 1, 0, Resident(0x80, Bytes(5)));

        Assert.Contains("not in use", NtfsFileRecordParser.Parse(rec).Problem);
    }

    [Fact]
    public void Extension_record_is_not_treated_as_a_file()
    {
        var rec = Record(InUse, 1, baseRef: 0x0001_0000_0000_0064, Resident(0x80, Bytes(5)));

        Assert.Contains("extension record", NtfsFileRecordParser.Parse(rec).Problem);
    }

    [Fact]
    public void Bad_signature_and_tiny_buffers_are_reported_not_thrown()
    {
        var rec = Record(InUse, 1, 0, Resident(0x80, Bytes(5)));
        rec[0] = (byte)'B'; rec[1] = (byte)'A'; rec[2] = (byte)'A'; rec[3] = (byte)'D';

        Assert.Contains("FILE signature", NtfsFileRecordParser.Parse(rec).Problem);
        Assert.Contains("shorter", NtfsFileRecordParser.Parse(new byte[10]).Problem);
    }

    [Fact]
    public void Data_that_lives_in_an_extension_record_means_size_unavailable_not_zero()
    {
        // Base record has an attribute list but no data attribute of its own.
        var rec = Record(InUse, 1, 0, Resident(0x20, Bytes(32)));

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Info);
        Assert.Contains("extension record", r.Problem);
    }

    [Fact]
    public void Only_a_later_extent_of_the_data_attribute_means_size_unavailable()
    {
        var rec = Record(InUse, 1, 0, NonResident(0x80, startVcn: 100, allocated: 4096, real: 4096));

        var r = NtfsFileRecordParser.Parse(rec);

        Assert.Null(r.Info);
        Assert.Contains("size unavailable", r.Problem);
    }

    [Fact]
    public void File_without_any_data_attribute_is_reported()
    {
        var rec = Record(InUse, 1, 0, StandardInfo(Stamp));

        Assert.Contains("no unnamed data", NtfsFileRecordParser.Parse(rec).Problem);
    }

    [Fact]
    public void Attribute_with_zero_length_cannot_cause_an_endless_loop()
    {
        var bad = Resident(0x80, Bytes(5));
        BinaryPrimitives.WriteUInt32LittleEndian(bad.AsSpan(4), 0);
        var rec = Record(InUse, 1, 0, bad);

        Assert.Contains("invalid length", NtfsFileRecordParser.Parse(rec).Problem);
    }

    [Fact]
    public void Attribute_longer_than_the_record_is_rejected()
    {
        var bad = Resident(0x80, Bytes(5));
        BinaryPrimitives.WriteUInt32LittleEndian(bad.AsSpan(4), 8000);
        var rec = Record(InUse, 1, 0, bad);

        Assert.Contains("invalid length", NtfsFileRecordParser.Parse(rec).Problem);
    }

    [Fact]
    public void Resident_data_claiming_more_bytes_than_its_attribute_holds_is_rejected()
    {
        var bad = Resident(0x80, Bytes(5));
        BinaryPrimitives.WriteUInt32LittleEndian(bad.AsSpan(16), 100_000);   // value length lies
        var rec = Record(InUse, 1, 0, bad);

        Assert.Contains("runs past", NtfsFileRecordParser.Parse(rec).Problem);
    }

    [Fact]
    public void Unset_or_absurd_timestamps_become_null_not_exceptions()
    {
        var zero = new byte[48];   // all-zero timestamps
        var rec = Record(InUse, 1, 0, Resident(0x10, zero), Resident(0x80, Bytes(1)));
        Assert.Null(NtfsFileRecordParser.Parse(rec).Info!.LastWriteUtc);

        var huge = new byte[48];
        BinaryPrimitives.WriteUInt64LittleEndian(huge.AsSpan(8), ulong.MaxValue);
        var rec2 = Record(InUse, 1, 0, Resident(0x10, huge), Resident(0x80, Bytes(1)));
        Assert.Null(NtfsFileRecordParser.Parse(rec2).Info!.LastWriteUtc);
    }
}
