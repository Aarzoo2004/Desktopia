using System.Buffers.Binary;
using System.Text;
using DiskScan.Core.Mft;
using Xunit;

public class UsnRecordParserTests
{
    // ---- helpers that build synthetic USN buffers (no real disk involved) ----

    private static int Align8(int n) => (n + 7) & ~7;

    private static byte[] V2(ulong reference, ulong parent, string name, uint attributes = 0x20)
    {
        var nameBytes = Encoding.Unicode.GetBytes(name);
        var b = new byte[Align8(60 + nameBytes.Length)];
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), (uint)b.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(4), 2);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(8), reference);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(16), parent);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(52), attributes);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(56), (ushort)nameBytes.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(58), 60);
        nameBytes.CopyTo(b, 60);
        return b;
    }

    private static byte[] V3(ulong refLow, ulong refHigh, ulong parentLow, ulong parentHigh, string name, uint attributes = 0x20)
    {
        var nameBytes = Encoding.Unicode.GetBytes(name);
        var b = new byte[Align8(76 + nameBytes.Length)];
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), (uint)b.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(4), 3);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(8), refLow);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(16), refHigh);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(24), parentLow);
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(32), parentHigh);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(68), attributes);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(72), (ushort)nameBytes.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(74), 76);
        nameBytes.CopyTo(b, 76);
        return b;
    }

    private static byte[] WithMajor(byte[] record, ushort major)
    {
        BinaryPrimitives.WriteUInt16LittleEndian(record.AsSpan(4), major);
        return record;
    }

    private static byte[] Buffer(ulong next, params byte[][] records)
    {
        var all = new List<byte>();
        var head = new byte[8];
        BinaryPrimitives.WriteUInt64LittleEndian(head, next);
        all.AddRange(head);
        foreach (var r in records) all.AddRange(r);
        return all.ToArray();
    }

    // ---- tests ----

    [Fact]
    public void Decodes_a_v2_record_and_the_continuation_value()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(777, V2(0x0001000000000064, 0x0005000000000005, "hello.txt")));

        Assert.False(batch.Aborted);
        Assert.Empty(batch.Problems);
        Assert.Equal(777UL, batch.NextStartFileReference);
        var r = Assert.Single(batch.Records);
        Assert.Equal(0x0001000000000064UL, r.FileReference);
        Assert.Equal(0x0005000000000005UL, r.ParentReference);
        Assert.Equal("hello.txt", r.Name);
        Assert.Equal(2, r.MajorVersion);
        Assert.False(r.IsDirectory);
    }

    [Fact]
    public void Directory_and_reparse_attribute_flags_are_recognised()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(0,
            V2(10, 5, "folder", 0x10),
            V2(11, 5, "junction", 0x10 | 0x400),
            V2(12, 5, "plain.txt", 0x20)));

        Assert.True(batch.Records[0].IsDirectory);
        Assert.False(batch.Records[0].IsReparsePoint);
        Assert.True(batch.Records[1].IsDirectory);
        Assert.True(batch.Records[1].IsReparsePoint);
        Assert.False(batch.Records[2].IsDirectory);
    }

    [Fact]
    public void Several_records_in_one_buffer_with_unicode_names()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(0, V2(1, 5, "é日本語.txt"), V2(2, 5, "a")));

        Assert.Equal(2, batch.Records.Count);
        Assert.Equal("é日本語.txt", batch.Records[0].Name);
        Assert.Equal("a", batch.Records[1].Name);
    }

    [Fact]
    public void V3_record_with_a_64_bit_value_in_a_128_bit_id_is_decoded()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(0, V3(0x64, 0, 0x5, 0, "v3.txt")));

        var r = Assert.Single(batch.Records);
        Assert.Equal(0x64UL, r.FileReference);
        Assert.Equal(5UL, r.ParentReference);
        Assert.Equal(3, r.MajorVersion);
        Assert.Empty(batch.Problems);
    }

    [Fact]
    public void V3_record_with_a_true_128_bit_id_is_rejected_but_others_still_decode()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(0,
            V3(1, 0xDEAD, 5, 0, "refs-style"),
            V2(2, 5, "ok.txt")));

        var ok = Assert.Single(batch.Records);
        Assert.Equal("ok.txt", ok.Name);
        Assert.Contains("128-bit", Assert.Single(batch.Problems));
        Assert.False(batch.Aborted);
    }

    [Fact]
    public void Unsupported_version_is_reported_and_skipped_without_losing_the_next_record()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(0,
            WithMajor(V2(1, 5, "v4-ish"), 4),
            V2(2, 5, "ok.txt")));

        Assert.Equal("ok.txt", Assert.Single(batch.Records).Name);
        Assert.Contains("version 4", Assert.Single(batch.Problems));
        Assert.False(batch.Aborted);
    }

    [Fact]
    public void Zero_record_length_aborts_the_buffer_with_a_problem()
    {
        var bad = V2(1, 5, "x");
        BinaryPrimitives.WriteUInt32LittleEndian(bad.AsSpan(0), 0);

        var batch = UsnRecordParser.ParseBuffer(Buffer(0, V2(9, 5, "before"), bad, V2(3, 5, "after")));

        Assert.True(batch.Aborted);
        Assert.Equal("before", Assert.Single(batch.Records).Name);   // nothing after the corruption is trusted
        Assert.NotEmpty(batch.Problems);
    }

    [Fact]
    public void Record_length_beyond_the_buffer_aborts()
    {
        var bad = V2(1, 5, "x");
        BinaryPrimitives.WriteUInt32LittleEndian(bad.AsSpan(0), 4096);

        var batch = UsnRecordParser.ParseBuffer(Buffer(0, bad));

        Assert.True(batch.Aborted);
        Assert.Empty(batch.Records);
    }

    [Fact]
    public void Buffer_shorter_than_the_header_aborts()
    {
        var batch = UsnRecordParser.ParseBuffer(new byte[4]);

        Assert.True(batch.Aborted);
        Assert.NotEmpty(batch.Problems);
    }

    [Fact]
    public void Header_only_buffer_means_no_more_records_and_no_problems()
    {
        var batch = UsnRecordParser.ParseBuffer(Buffer(42));

        Assert.Empty(batch.Records);
        Assert.Empty(batch.Problems);
        Assert.False(batch.Aborted);
        Assert.Equal(42UL, batch.NextStartFileReference);
    }

    [Fact]
    public void Trailing_bytes_too_short_for_a_record_are_reported()
    {
        var withTail = Buffer(0, V2(1, 5, "a")).Concat(new byte[4]).ToArray();

        var batch = UsnRecordParser.ParseBuffer(withTail);

        Assert.Single(batch.Records);
        Assert.True(batch.Aborted);
        Assert.NotEmpty(batch.Problems);
    }

    [Fact]
    public void Name_offset_outside_the_record_is_skipped_with_a_problem()
    {
        var rec = V2(1, 5, "name.txt");
        BinaryPrimitives.WriteUInt16LittleEndian(rec.AsSpan(58), 1000);

        var batch = UsnRecordParser.ParseBuffer(Buffer(0, rec, V2(2, 5, "ok")));

        Assert.Equal("ok", Assert.Single(batch.Records).Name);
        Assert.Contains("outside the record", Assert.Single(batch.Problems));
    }

    [Fact]
    public void Odd_name_length_is_skipped_with_a_problem()
    {
        var rec = V2(1, 5, "name.txt");
        BinaryPrimitives.WriteUInt16LittleEndian(rec.AsSpan(56), 7);

        var batch = UsnRecordParser.ParseBuffer(Buffer(0, rec));

        Assert.Empty(batch.Records);
        Assert.Contains("odd-length", Assert.Single(batch.Problems));
    }
}
