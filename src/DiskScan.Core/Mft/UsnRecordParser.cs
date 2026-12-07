using System.Buffers.Binary;
using System.Text;

namespace DiskScan.Core.Mft;

/// <summary>
/// One decoded USN record from FSCTL_ENUM_USN_DATA. It has a name, a parent and attribute flags,
/// but NO file size: sizes must come from somewhere else (see PLAN.md step 6c).
/// </summary>
public sealed record UsnRecord(
    ulong FileReference,      // NTFS file reference: low 48 bits = MFT record number, high 16 bits = sequence number
    ulong ParentReference,
    string Name,
    uint FileAttributes,
    ushort MajorVersion)
{
    public bool IsDirectory => (FileAttributes & 0x10) != 0;       // FILE_ATTRIBUTE_DIRECTORY
    public bool IsReparsePoint => (FileAttributes & 0x400) != 0;   // FILE_ATTRIBUTE_REPARSE_POINT
}

/// <summary>Result of decoding one buffer returned by DeviceIoControl.</summary>
public sealed class UsnBatch
{
    /// <summary>Value to pass as StartFileReferenceNumber in the next call.</summary>
    public ulong NextStartFileReference { get; set; }
    public List<UsnRecord> Records { get; } = new();
    /// <summary>Every record or buffer that could not be decoded. Never silently dropped.</summary>
    public List<string> Problems { get; } = new();
    /// <summary>True when the buffer's structure was broken and the rest of it was abandoned.</summary>
    public bool Aborted { get; set; }
}

/// <summary>
/// Decodes the output buffer of FSCTL_ENUM_USN_DATA: an 8-byte "next start" value followed by
/// packed USN_RECORD_V2 / V3 structures. Anything else is reported as a problem, not guessed at.
/// </summary>
public static class UsnRecordParser
{
    public static UsnBatch ParseBuffer(ReadOnlySpan<byte> buffer)
    {
        var batch = new UsnBatch();

        if (buffer.Length < 8)
        {
            batch.Problems.Add("Buffer is shorter than the 8-byte continuation header.");
            batch.Aborted = true;
            return batch;
        }

        batch.NextStartFileReference = BinaryPrimitives.ReadUInt64LittleEndian(buffer);
        int offset = 8;

        while (offset < buffer.Length)
        {
            int remaining = buffer.Length - offset;
            if (remaining < 8)
            {
                batch.Problems.Add($"{remaining} trailing byte(s) after the last record; buffer abandoned.");
                batch.Aborted = true;
                break;
            }

            uint length = BinaryPrimitives.ReadUInt32LittleEndian(buffer.Slice(offset));
            if (length < 8 || length % 8 != 0 || length > (uint)remaining)
            {
                // We cannot know where the next record starts, so stop rather than read garbage.
                batch.Problems.Add($"Invalid record length {length} at offset {offset}; rest of buffer abandoned.");
                batch.Aborted = true;
                break;
            }

            var rec = buffer.Slice(offset, (int)length);
            ushort major = BinaryPrimitives.ReadUInt16LittleEndian(rec.Slice(4));

            UsnRecord? decoded = null;
            string? problem = null;
            if (major == 2) decoded = ParseV2(rec, out problem);
            else if (major == 3) decoded = ParseV3(rec, out problem);
            else problem = $"Unsupported USN record version {major}; record skipped.";

            if (decoded is not null) batch.Records.Add(decoded);
            else batch.Problems.Add(problem ?? "Record could not be decoded.");

            offset += (int)length;
        }

        return batch;
    }

    // USN_RECORD_V2: ref u64 @8, parent u64 @16, attributes u32 @52, nameLen u16 @56, nameOffset u16 @58.
    private static UsnRecord? ParseV2(ReadOnlySpan<byte> rec, out string? problem)
    {
        problem = null;
        if (rec.Length < 60) { problem = "USN V2 record is shorter than its fixed header."; return null; }

        ulong reference = BinaryPrimitives.ReadUInt64LittleEndian(rec.Slice(8));
        ulong parent = BinaryPrimitives.ReadUInt64LittleEndian(rec.Slice(16));
        uint attributes = BinaryPrimitives.ReadUInt32LittleEndian(rec.Slice(52));
        ushort nameLength = BinaryPrimitives.ReadUInt16LittleEndian(rec.Slice(56));
        ushort nameOffset = BinaryPrimitives.ReadUInt16LittleEndian(rec.Slice(58));

        var name = ReadName(rec, nameOffset, nameLength, 60, out problem);
        return name is null ? null : new UsnRecord(reference, parent, name, attributes, 2);
    }

    // USN_RECORD_V3: 128-bit refs. ref @8 (low u64) + @16 (high u64), parent @24 + @32,
    // attributes u32 @68, nameLen u16 @72, nameOffset u16 @74.
    private static UsnRecord? ParseV3(ReadOnlySpan<byte> rec, out string? problem)
    {
        problem = null;
        if (rec.Length < 76) { problem = "USN V3 record is shorter than its fixed header."; return null; }

        ulong refLow = BinaryPrimitives.ReadUInt64LittleEndian(rec.Slice(8));
        ulong refHigh = BinaryPrimitives.ReadUInt64LittleEndian(rec.Slice(16));
        ulong parentLow = BinaryPrimitives.ReadUInt64LittleEndian(rec.Slice(24));
        ulong parentHigh = BinaryPrimitives.ReadUInt64LittleEndian(rec.Slice(32));

        // Classic NTFS ids fit in 64 bits (upper half zero). Anything else is a different
        // file-reference format; we refuse it instead of truncating it into a wrong path.
        if (refHigh != 0 || parentHigh != 0)
        {
            problem = "USN V3 record uses a full 128-bit file reference (not classic NTFS); record skipped.";
            return null;
        }

        uint attributes = BinaryPrimitives.ReadUInt32LittleEndian(rec.Slice(68));
        ushort nameLength = BinaryPrimitives.ReadUInt16LittleEndian(rec.Slice(72));
        ushort nameOffset = BinaryPrimitives.ReadUInt16LittleEndian(rec.Slice(74));

        var name = ReadName(rec, nameOffset, nameLength, 76, out problem);
        return name is null ? null : new UsnRecord(refLow, parentLow, name, attributes, 3);
    }

    private static string? ReadName(ReadOnlySpan<byte> rec, int offset, int length, int minOffset, out string? problem)
    {
        problem = null;
        if (length == 0) { problem = "Record has an empty file name; skipped."; return null; }
        if (length % 2 != 0) { problem = "Record has an odd-length UTF-16 file name; skipped."; return null; }
        if (offset < minOffset || offset + length > rec.Length)
        {
            problem = "Record's file name lies outside the record; skipped.";
            return null;
        }
        return Encoding.Unicode.GetString(rec.Slice(offset, length));
    }
}
