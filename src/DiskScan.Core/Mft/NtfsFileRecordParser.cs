using System.Buffers.Binary;

namespace DiskScan.Core.Mft;

/// <summary>How to treat the "update sequence" check value NTFS stamps on the last 2 bytes of each 512-byte block.</summary>
public enum FixupMode
{
    /// <summary>Record is raw from disk: every block must carry the check value, or the record is corrupt.</summary>
    Raw,
    /// <summary>
    /// Record came from FSCTL_GET_NTFS_FILE_RECORD, where Windows hands back its in-memory copy.
    /// Judged block by block: end bytes equal to the saved bytes = already restored; end bytes equal to the
    /// check value = still stamped, so restore them; anything else = real content (the saved copy can be stale),
    /// kept as is. Torn-record detection is only possible in <see cref="Raw"/> mode.
    /// </summary>
    Auto,
}

public sealed record NtfsFileInfo(
    bool IsDirectory,
    long? LogicalSize,          // size of the unnamed $DATA stream; null for directories (or while an extension record is pending)
    DateTime? LastWriteUtc,
    ushort HardLinkCount,
    ushort SequenceNumber,      // from the record header; must match the sequence bits of the file reference
    ulong? DataExtensionReference = null,    // set when the file's first data extent lives in another (extension) record
    bool DataLocationUnknown = false,        // the attribute list is stored outside the record, so we must search for it
    DateTime? CreatedUtc = null,
    DateTime? AccessedUtc = null);

public sealed record NtfsRecordResult(NtfsFileInfo? Info, string? Problem);

/// <summary>A directory's own name and parent, read from its $FILE_NAME attribute.</summary>
public sealed record NtfsDirectoryName(ulong ParentReference, string Name, ushort SequenceNumber);

public sealed record NtfsDirectoryNameResult(NtfsDirectoryName? Info, string? Problem);

/// <summary>Collects the best $FILE_NAME seen while walking a record's attributes.</summary>
internal sealed class NameCapture
{
    public ulong Parent;
    public string? Name;
    public byte Namespace;       // 0 = POSIX, 1 = Win32, 2 = DOS 8.3 alias, 3 = Win32 and DOS
}

/// <summary>
/// Reads one raw NTFS file record (as returned by FSCTL_GET_NTFS_FILE_RECORD) and extracts the logical
/// size and last-write time. It only looks at the bytes it is given. Anything it cannot read with
/// certainty is returned as a Problem instead of a guessed value.
/// </summary>
public static class NtfsFileRecordParser
{
    private const ulong RecordNumberMask = 0x0000_FFFF_FFFF_FFFF;
    private const uint EndOfAttributes = 0xFFFFFFFF;
    private const uint StandardInformation = 0x10;
    private const uint AttributeList = 0x20;
    private const uint FileName = 0x30;
    private const uint Data = 0x80;

    /// <summary>
    /// For an in-use FILE record: the MFT record number of its base file (0 if it is itself a base record).
    /// Null if the bytes are not an in-use file record. Cheap: reads two header fields only.
    /// </summary>
    public static ulong? GetBaseRecordNumber(ReadOnlySpan<byte> raw)
    {
        if (raw.Length < 48) return null;
        if (raw[0] != (byte)'F' || raw[1] != (byte)'I' || raw[2] != (byte)'L' || raw[3] != (byte)'E') return null;
        if ((BinaryPrimitives.ReadUInt16LittleEndian(raw.Slice(22)) & 0x01) == 0) return null;   // not in use
        return BinaryPrimitives.ReadUInt64LittleEndian(raw.Slice(32)) & RecordNumberMask;
    }

    /// <summary>
    /// Reads a directory record's own name and parent. Used for hidden system folders that the USN enumeration
    /// does not list, so their children can still get a real path. Returns a problem for anything else.
    /// </summary>
    public static NtfsDirectoryNameResult ParseDirectoryName(ReadOnlySpan<byte> raw, FixupMode mode)
    {
        var capture = new NameCapture();
        NtfsRecordResult result;
        try { result = ParseCore(raw, mode, selfRecordNumber: null, expectedBase: null, capture); }
        catch (ArgumentOutOfRangeException) { return new NtfsDirectoryNameResult(null, "Record structure points outside the record; skipped."); }

        if (result.Info is null) return new NtfsDirectoryNameResult(null, result.Problem);
        if (!result.Info.IsDirectory) return new NtfsDirectoryNameResult(null, "Record is not a directory.");
        if (capture.Name is null) return new NtfsDirectoryNameResult(null, "Directory record has no usable file name.");
        return new NtfsDirectoryNameResult(new NtfsDirectoryName(capture.Parent, capture.Name, result.Info.SequenceNumber), null);
    }

    /// <summary>One-line description of a record's header, for diagnosing what Windows really returned.</summary>
    public static string Describe(ReadOnlySpan<byte> raw)
    {
        try
        {
            if (raw.Length < 48) return $"length={raw.Length} (too short for a file record)";
            var b = raw.ToArray();
            int usaOffset = U16(b, 4), usaCount = U16(b, 6);
            var text = $"length={b.Length}, signature={(char)b[0]}{(char)b[1]}{(char)b[2]}{(char)b[3]}, " +
                       $"usaOffset=0x{usaOffset:X}, usaCount={usaCount}, sequence={U16(b, 16)}, flags=0x{U16(b, 22):X}";
            if (usaCount >= 2 && usaOffset + usaCount * 2 <= b.Length)
            {
                text += $", check=0x{U16(b, usaOffset):X4}";
                for (int i = 1; i < usaCount && i <= 4 && i * 512 <= b.Length; i++)
                    text += $", block{i}: end-bytes=0x{U16(b, i * 512 - 2):X4} saved=0x{U16(b, usaOffset + 2 * i):X4}";
            }
            return text;
        }
        catch (ArgumentOutOfRangeException) { return $"length={raw.Length} (header unreadable)"; }
    }

    /// <summary>
    /// Parses a base file record. <paramref name="selfRecordNumber"/> is the MFT record number of the record being
    /// read (low 48 bits of its file reference); it lets the parser tell "data is in another record" from "data
    /// should be here but is missing".
    /// </summary>
    public static NtfsRecordResult Parse(ReadOnlySpan<byte> raw, FixupMode mode = FixupMode.Raw, ulong? selfRecordNumber = null)
    {
        try { return ParseCore(raw, mode, selfRecordNumber, expectedBase: null); }
        catch (ArgumentOutOfRangeException)
        {
            // Safety net: a malformed record must never crash the scan.
            return Fail("Record structure points outside the record; skipped.");
        }
    }

    /// <summary>
    /// Parses an extension record and returns the size held by the first extent of the unnamed data stream.
    /// The record must declare <paramref name="baseRecordNumber"/> as its base file, so we never take a size
    /// from some other file's record.
    /// </summary>
    public static NtfsRecordResult ParseExtension(ReadOnlySpan<byte> raw, FixupMode mode, ulong baseRecordNumber)
    {
        try { return ParseCore(raw, mode, selfRecordNumber: null, expectedBase: baseRecordNumber & RecordNumberMask); }
        catch (ArgumentOutOfRangeException)
        {
            return Fail("Extension record structure points outside the record; skipped.");
        }
    }

    private static NtfsRecordResult ParseCore(
        ReadOnlySpan<byte> raw, FixupMode mode, ulong? selfRecordNumber, ulong? expectedBase, NameCapture? capture = null)
    {
        if (raw.Length < 48) return Fail("Record is shorter than the NTFS file record header.");
        if (raw[0] != (byte)'F' || raw[1] != (byte)'I' || raw[2] != (byte)'L' || raw[3] != (byte)'E')
            return Fail("Record does not start with the FILE signature (damaged or not a file record).");

        var rec = raw.ToArray();   // work on a copy: fixups modify the bytes

        // ---- update sequence ("fixup") handling ----
        // NTFS overwrites the last 2 bytes of every 512-byte block with a check value and keeps the
        // real bytes in the update sequence array. We must have the real bytes before reading anything.
        int usaOffset = U16(rec, 4);
        int usaCount = U16(rec, 6);
        if (usaCount < 2 || usaOffset < 42 || usaOffset + usaCount * 2 > rec.Length)
            return Fail("Update sequence array is invalid.");
        if ((usaCount - 1) * 512 > rec.Length)
            return Fail("Update sequence array does not match the record size.");

        ushort check = U16(rec, usaOffset);
        for (int i = 1; i < usaCount; i++)
        {
            int tail = i * 512 - 2;
            int saved = usaOffset + 2 * i;
            ushort end = U16(rec, tail);
            ushort original = U16(rec, saved);

            if (mode == FixupMode.Auto)
            {
                // Windows hands back its in-memory copy of the record. Observed on real data: small files keep their
                // content inside the record, so the block-end bytes can be real content while the saved slot is stale
                // (0x0000). Those bytes are authoritative, so keep them unless the block is visibly still stamped.
                if (end == original) continue;                    // already restored
                if (end != check) continue;                       // real content; the saved copy is stale
            }
            else if (end != check)
            {
                return Fail("Update sequence check failed (torn or corrupt record).");   // raw disk data must be stamped
            }

            rec[tail] = rec[saved];                               // stamped block: put the real bytes back
            rec[tail + 1] = rec[saved + 1];
        }

        // ---- header ----
        ushort sequence = U16(rec, 16);
        ushort hardLinks = U16(rec, 18);
        int firstAttribute = U16(rec, 20);
        ushort flags = U16(rec, 22);
        uint used = U32(rec, 24);
        ulong baseRecord = U64(rec, 32);

        if ((flags & 0x01) == 0) return Fail("File record is not in use.");
        if (expectedBase is null)
        {
            if (baseRecord != 0) return Fail("This is an extension record, not a base file record.");
        }
        else if ((baseRecord & RecordNumberMask) != expectedBase)
        {
            return Fail("Extension record belongs to a different file.");
        }
        if (used > rec.Length || firstAttribute < usaOffset + usaCount * 2 || firstAttribute > used)
            return Fail("File record header has inconsistent sizes.");

        bool isDirectory = (flags & 0x02) != 0;

        // ---- attributes ----
        long? size = null;
        DateTime? lastWrite = null, created = null, accessed = null;
        ulong? dataReference = null;
        bool hasAttributeList = false, attributeListOutside = false, sawLaterDataExtent = false;
        long pos = firstAttribute;

        while (true)
        {
            if (pos + 4 > used) return Fail("Attribute list is not terminated.");
            uint type = U32(rec, (int)pos);
            if (type == EndOfAttributes) break;

            if (pos + 16 > used) return Fail("Attribute header runs past the end of the record.");
            uint length = U32(rec, (int)pos + 4);
            if (length < 16 || length % 8 != 0 || pos + length > used)
                return Fail("Attribute has an invalid length.");

            int p = (int)pos;
            bool nonResident = rec[p + 8] != 0;
            int nameLength = rec[p + 9];

            if (type == AttributeList)
            {
                hasAttributeList = true;
                if (nonResident)
                {
                    attributeListOutside = true;     // the list itself is stored in clusters; we do not read those
                }
                else
                {
                    if (length < 24) return Fail("Attribute list attribute is too short.");
                    uint valueLength = U32(rec, p + 16);
                    int valueOffset = U16(rec, p + 20);
                    if (valueOffset + (long)valueLength > length) return Fail("Attribute list runs past its attribute.");

                    // Each entry: type u32, length u16, name length u8, name offset u8, starting VCN u64,
                    // file reference of the record holding the attribute u64, attribute id u16.
                    int start = p + valueOffset;
                    long entryPos = 0;
                    while (entryPos + 26 <= valueLength)
                    {
                        int e = start + (int)entryPos;
                        ushort entryLength = U16(rec, e + 4);
                        if (entryLength < 26 || entryPos + entryLength > valueLength) break;   // malformed: stop reading the list

                        if (U32(rec, e) == Data && rec[e + 6] == 0 && U64(rec, e + 8) == 0 && dataReference is null)
                            dataReference = U64(rec, e + 16);                                    // first extent of the unnamed data
                        entryPos += entryLength;
                    }
                }
            }
            else if (type == StandardInformation && !nonResident)
            {
                if (length < 24) return Fail("Standard information attribute is too short.");
                uint valueLength = U32(rec, p + 16);
                int valueOffset = U16(rec, p + 20);
                if (valueLength >= 16 && valueOffset + 16 <= length)
                {
                    created = FromFileTime(U64(rec, p + valueOffset));          // 1st timestamp = created
                    lastWrite = FromFileTime(U64(rec, p + valueOffset + 8));   // 2nd timestamp = last modified
                }
                if (valueLength >= 32 && valueOffset + 32 <= length)
                    accessed = FromFileTime(U64(rec, p + valueOffset + 24));   // 4th timestamp = last accessed
            }
            else if (type == FileName && !nonResident && capture is not null)
            {
                // FILE_NAME value: parent reference u64 @0, name length (chars) u8 @0x40, namespace u8 @0x41, UTF-16 name @0x42.
                if (length >= 24)
                {
                    uint valueLength = U32(rec, p + 16);
                    int valueOffset = U16(rec, p + 20);
                    if (valueLength >= 0x42 && valueOffset + (long)valueLength <= length)
                    {
                        int v = p + valueOffset;
                        int chars = rec[v + 0x40];
                        byte ns = rec[v + 0x41];
                        bool fits = 0x42 + chars * 2 <= valueLength;
                        // Skip DOS 8.3 aliases; prefer a Win32 name over a POSIX one.
                        bool better = capture.Name is null || (capture.Namespace == 0 && (ns == 1 || ns == 3));
                        if (chars > 0 && fits && ns != 2 && better)
                        {
                            capture.Parent = U64(rec, v);
                            capture.Name = System.Text.Encoding.Unicode.GetString(rec, v + 0x42, chars * 2);
                            capture.Namespace = ns;
                        }
                    }
                }
            }
            else if (type == Data && nameLength == 0 && size is null)   // unnamed = the file's main data
            {
                if (!nonResident)
                {
                    if (length < 24) return Fail("Data attribute is too short.");
                    uint valueLength = U32(rec, p + 16);
                    int valueOffset = U16(rec, p + 20);
                    if (valueOffset + (long)valueLength > length) return Fail("Resident data runs past its attribute.");
                    size = valueLength;
                }
                else
                {
                    if (length < 64) return Fail("Non-resident data attribute is too short.");
                    ulong startVcn = U64(rec, p + 16);
                    if (startVcn != 0) { sawLaterDataExtent = true; }
                    else
                    {
                        ulong realSize = U64(rec, p + 48);   // logical ("real") size, not allocated size
                        if (realSize > long.MaxValue) return Fail("Data size is out of range.");
                        size = (long)realSize;
                    }
                }
            }

            pos += length;
        }

        if (isDirectory)
            return new NtfsRecordResult(new NtfsFileInfo(true, null, lastWrite, hardLinks, sequence, CreatedUtc: created, AccessedUtc: accessed), null);

        if (size is null)
        {
            if (expectedBase is not null)
                return Fail("Extension record has no first data extent; size unavailable.");

            // The attribute list says the first data extent lives in another record: ask the caller to read it.
            if (dataReference is ulong reference && (selfRecordNumber is null || (reference & RecordNumberMask) != selfRecordNumber))
                return new NtfsRecordResult(new NtfsFileInfo(false, null, lastWrite, hardLinks, sequence, reference, CreatedUtc: created, AccessedUtc: accessed), null);

            // The list of the file's pieces is too big for the record and lives in other clusters. We do not read
            // those, but the extension records are ordinary MFT records, so the scanner can find them by searching.
            if (attributeListOutside)
                return new NtfsRecordResult(new NtfsFileInfo(false, null, lastWrite, hardLinks, sequence, null, DataLocationUnknown: true, CreatedUtc: created, AccessedUtc: accessed), null);

            return Fail(hasAttributeList || sawLaterDataExtent
                    ? "File size is stored in an extension record that was not read; size unavailable."
                    : "File record has no unnamed data attribute; size unavailable.");
        }

        return new NtfsRecordResult(new NtfsFileInfo(false, size, lastWrite, hardLinks, sequence, CreatedUtc: created, AccessedUtc: accessed), null);
    }

    private static NtfsRecordResult Fail(string problem) => new(null, problem);

    private static DateTime? FromFileTime(ulong fileTime)
    {
        // Valid FILETIME range for DateTime; 0 means "not set".
        if (fileTime == 0 || fileTime > 2_650_467_743_999_999_999UL) return null;
        return DateTime.FromFileTimeUtc((long)fileTime);
    }

    private static ushort U16(byte[] b, int o) => BinaryPrimitives.ReadUInt16LittleEndian(b.AsSpan(o));
    private static uint U32(byte[] b, int o) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(o));
    private static ulong U64(byte[] b, int o) => BinaryPrimitives.ReadUInt64LittleEndian(b.AsSpan(o));
}
