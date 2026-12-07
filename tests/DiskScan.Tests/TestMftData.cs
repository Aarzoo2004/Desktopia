using System.Buffers.Binary;
using System.Text;
using DiskScan.Core.Mft;

/// <summary>Builds synthetic USN record buffers (no real disk).</summary>
public static class Usn
{
    private static int Align8(int n) => (n + 7) & ~7;

    public static byte[] V2(ulong reference, ulong parent, string name, uint attributes = 0x20)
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

    public static byte[] WithMajor(byte[] record, ushort major)
    {
        BinaryPrimitives.WriteUInt16LittleEndian(record.AsSpan(4), major);
        return record;
    }

    public static byte[] Buffer(ulong next, IEnumerable<byte[]> records)
    {
        var all = new List<byte>();
        var head = new byte[8];
        BinaryPrimitives.WriteUInt64LittleEndian(head, next);
        all.AddRange(head);
        foreach (var r in records) all.AddRange(r);
        return all.ToArray();
    }
}

/// <summary>Builds synthetic raw NTFS file records (1024 bytes, with fixups applied like the real file system).</summary>
public static class NtfsRec
{
    private static int Align8(int n) => (n + 7) & ~7;
    private static readonly DateTime DefaultStamp = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    /// <summary>A non-resident attribute header (first extent) carrying the given real size.</summary>
    private static byte[] NonResidentAttribute(uint type, long size)
    {
        var data = new byte[Align8(64 + 8)];
        BinaryPrimitives.WriteUInt32LittleEndian(data.AsSpan(0), type);
        BinaryPrimitives.WriteUInt32LittleEndian(data.AsSpan(4), (uint)data.Length);
        data[8] = 1;                                                       // non-resident
        BinaryPrimitives.WriteUInt16LittleEndian(data.AsSpan(10), 64);
        BinaryPrimitives.WriteUInt64LittleEndian(data.AsSpan(16), 0);      // first extent
        BinaryPrimitives.WriteUInt64LittleEndian(data.AsSpan(40), (ulong)size);
        BinaryPrimitives.WriteUInt64LittleEndian(data.AsSpan(48), (ulong)size);
        BinaryPrimitives.WriteUInt64LittleEndian(data.AsSpan(56), (ulong)size);
        return data;
    }

    private static byte[] StandardInfo(DateTime stamp)
    {
        var info = new byte[Align8(24 + 48)];
        BinaryPrimitives.WriteUInt32LittleEndian(info.AsSpan(0), 0x10);
        BinaryPrimitives.WriteUInt32LittleEndian(info.AsSpan(4), (uint)info.Length);
        BinaryPrimitives.WriteUInt32LittleEndian(info.AsSpan(16), 48);
        BinaryPrimitives.WriteUInt16LittleEndian(info.AsSpan(20), 24);
        BinaryPrimitives.WriteUInt64LittleEndian(info.AsSpan(24 + 8), (ulong)stamp.ToFileTimeUtc());
        return info;
    }

    /// <summary>An attribute list with one entry: "the first extent of the unnamed data lives in this record".</summary>
    private static byte[] AttributeListPointingAt(ulong extensionReference)
    {
        var entry = new byte[32];
        BinaryPrimitives.WriteUInt32LittleEndian(entry.AsSpan(0), 0x80);
        BinaryPrimitives.WriteUInt16LittleEndian(entry.AsSpan(4), 32);
        entry[6] = 0;                                                      // unnamed
        entry[7] = 26;
        BinaryPrimitives.WriteUInt64LittleEndian(entry.AsSpan(8), 0);      // starting VCN 0
        BinaryPrimitives.WriteUInt64LittleEndian(entry.AsSpan(16), extensionReference);

        var b = new byte[Align8(24 + entry.Length)];
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), 0x20);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(4), (uint)b.Length);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(16), (uint)entry.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(20), 24);
        entry.CopyTo(b, 24);
        return b;
    }

    /// <summary>A resident $FILE_NAME attribute: parent reference, UTF-16 name, namespace (1 = Win32, 2 = DOS alias).</summary>
    private static byte[] FileNameAttribute(ulong parentReference, string name, byte ns = 1)
    {
        var nameBytes = Encoding.Unicode.GetBytes(name);
        var value = new byte[0x42 + nameBytes.Length];
        BinaryPrimitives.WriteUInt64LittleEndian(value.AsSpan(0), parentReference);
        value[0x40] = (byte)name.Length;
        value[0x41] = ns;
        nameBytes.CopyTo(value, 0x42);

        var b = new byte[Align8(24 + value.Length)];
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), 0x30);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(4), (uint)b.Length);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(16), (uint)value.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(20), 24);
        value.CopyTo(b, 24);
        return b;
    }

    /// <summary>A directory record: flags in-use + directory, with a 8.3 alias and a real name, like NTFS writes them.</summary>
    public static byte[] Directory(ulong parentReference, string name, ushort sequence = 1, bool includeName = true)
        => Assemble(0x03, 1, sequence, 0, includeName
            ? new[] { StandardInfo(DefaultStamp), FileNameAttribute(parentReference, "ALIAS~1", ns: 2), FileNameAttribute(parentReference, name, ns: 1) }
            : new[] { StandardInfo(DefaultStamp) });

    private static byte[] Assemble(ushort flags, ushort hardLinks, ushort sequence, ulong baseReference, params byte[][] attributes)
    {
        const int recordSize = 1024;
        var b = new byte[recordSize];
        b[0] = (byte)'F'; b[1] = (byte)'I'; b[2] = (byte)'L'; b[3] = (byte)'E';
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(4), 0x30);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(6), (ushort)(recordSize / 512 + 1));
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(16), sequence);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(18), hardLinks);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(20), 0x38);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(22), flags);     // 0x01 in use, 0x02 directory
        BinaryPrimitives.WriteUInt64LittleEndian(b.AsSpan(32), baseReference);
        int pos = 0x38;
        foreach (var a in attributes) { a.CopyTo(b, pos); pos += a.Length; }
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(pos), 0xFFFFFFFF);
        pos += 8;
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(24), (uint)pos);
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(28), recordSize);

        const ushort check = 0xABCD;
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(0x30), check);
        for (int i = 1; i <= recordSize / 512; i++)
        {
            int tail = i * 512 - 2;
            b[0x30 + 2 * i] = b[tail];
            b[0x30 + 2 * i + 1] = b[tail + 1];
            BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(tail), check);
        }
        return b;
    }

    /// <summary>A plain file whose data header (with the size) sits in its own record.</summary>
    public static byte[] File(long size, ushort hardLinks = 1, DateTime? lastWriteUtc = null, ushort sequence = 1)
        => Assemble(0x01, hardLinks, sequence, 0, StandardInfo(lastWriteUtc ?? DefaultStamp), NonResidentAttribute(0x80, size));

    /// <summary>A base record with no data attribute of its own: the attribute list points at an extension record.</summary>
    public static byte[] FileWithExtension(ulong extensionReference, ushort hardLinks = 1, ushort sequence = 1)
        => Assemble(0x01, hardLinks, sequence, 0, StandardInfo(DefaultStamp), AttributeListPointingAt(extensionReference));

    /// <summary>A base record whose attribute list is stored outside the record (non-resident), as for the most fragmented files.</summary>
    public static byte[] FileWithOutsideAttributeList(ushort hardLinks = 1, ushort sequence = 1)
        => Assemble(0x01, hardLinks, sequence, 0, StandardInfo(DefaultStamp), NonResidentAttribute(0x20, 4096));

    /// <summary>An extension record that belongs to <paramref name="baseReference"/> and holds the first data extent.</summary>
    public static byte[] Extension(ulong baseReference, long size, ushort sequence = 1)
        => Assemble(0x01, 0, sequence, baseReference, NonResidentAttribute(0x80, size));
}

/// <summary>An in-memory NTFS volume for testing the scanner without a disk.</summary>
public sealed class FakeMftVolume : IMftVolume
{
    private const ulong Mask = 0x0000_FFFF_FFFF_FFFF;

    public sealed record Item(ulong Frn, ulong Parent, string Name, uint Attrs, long Size = 0, ushort Links = 1);

    public List<Item> Items { get; } = new();
    public int PageSize { get; set; } = 100;
    public Dictionary<ulong, string> RecordProblems { get; } = new();
    public Dictionary<ulong, ushort> SequenceOverrides { get; } = new();   // simulate a reused MFT slot
    /// <summary>Files whose size lives in an extension record named by an in-record attribute list.</summary>
    public Dictionary<ulong, (ulong ExtensionFrn, long Size)> Extensions { get; } = new();
    /// <summary>Files whose attribute list is stored outside the record: only a search of the MFT finds the extension record.</summary>
    public Dictionary<ulong, (ulong ExtensionFrn, long Size)> HiddenExtensions { get; } = new();
    /// <summary>Directories the USN enumeration does not list (hidden system folders): reference -> (parent, name).</summary>
    public Dictionary<ulong, (ulong Parent, string Name)> HiddenDirectories { get; } = new();
    public bool ExtensionClaimsWrongBase { get; set; }
    public bool SweepUnavailable { get; set; }
    public HashSet<ulong> TornRecords { get; } = new();                    // records whose update sequence array is damaged
    public bool AddUnsupportedRecordToFirstBuffer { get; set; }
    public bool NeverAdvance { get; set; }
    public Exception? ThrowOnRead { get; set; }
    public int FileRecordReads { get; private set; }
    public int SweepReads { get; private set; }

    public byte[]? ReadUsnBuffer(ulong startFileReference)
    {
        if (ThrowOnRead is not null) throw ThrowOnRead;
        if (NeverAdvance) return Usn.Buffer(startFileReference, new[] { Usn.V2(1, 5, "stuck") });

        var page = Items
            .Where(i => (i.Frn & Mask) > (startFileReference & Mask))
            .OrderBy(i => i.Frn & Mask)
            .Take(PageSize)
            .ToList();
        if (page.Count == 0) return null;

        var records = page.Select(i => Usn.V2(i.Frn, i.Parent, i.Name, i.Attrs)).ToList();
        if (AddUnsupportedRecordToFirstBuffer && startFileReference == 0)
            records.Add(Usn.WithMajor(Usn.V2(999, 5, "future-format"), 4));

        return Usn.Buffer(page.Last().Frn, records);
    }

    public byte[]? ReadFileRecord(ulong fileReference, out string? problem)
    {
        FileRecordReads++;
        return BuildRecord(fileReference, out problem);
    }

    public ulong? GetHighestRecordNumber()
    {
        if (SweepUnavailable) return null;
        var all = AllFrns().ToList();
        return all.Count == 0 ? null : all.Max(f => f & Mask);
    }

    public byte[]? ReadRecordAtOrBelow(ulong recordNumber, out ulong foundRecordNumber, out string? problem)
    {
        SweepReads++;
        foundRecordNumber = 0;
        problem = null;
        var candidates = AllFrns().Where(f => (f & Mask) <= (recordNumber & Mask)).OrderByDescending(f => f & Mask).ToList();
        if (candidates.Count == 0) return null;
        foundRecordNumber = candidates[0] & Mask;
        return BuildRecord(candidates[0], out problem);
    }

    private IEnumerable<ulong> AllFrns() =>
        Items.Select(i => i.Frn)
             .Concat(Extensions.Values.Select(e => e.ExtensionFrn))
             .Concat(HiddenExtensions.Values.Select(e => e.ExtensionFrn));

    private byte[]? BuildRecord(ulong fileReference, out string? problem)
    {
        problem = null;
        if (RecordProblems.TryGetValue(fileReference, out var p)) { problem = p; return null; }

        // A hidden system folder: only its own record knows its name.
        foreach (var (key, hidden) in HiddenDirectories)
            if ((key & Mask) == (fileReference & Mask))          // found by record number; it reports its OWN sequence number
                return NtfsRec.Directory(hidden.Parent, hidden.Name, (ushort)(key >> 48));

        // A base record that stores its size in an extension record.
        if (Extensions.TryGetValue(fileReference, out var ext))
        {
            var baseItem = Items.First(i => i.Frn == fileReference);
            return NtfsRec.FileWithExtension(ext.ExtensionFrn, baseItem.Links, (ushort)(fileReference >> 48));
        }

        // A base record whose attribute list is outside the record.
        if (HiddenExtensions.ContainsKey(fileReference))
        {
            var baseItem = Items.First(i => i.Frn == fileReference);
            return NtfsRec.FileWithOutsideAttributeList(baseItem.Links, (ushort)(fileReference >> 48));
        }

        // The extension records themselves.
        foreach (var (baseFrn, e) in Extensions.Concat(HiddenExtensions))
        {
            if ((e.ExtensionFrn & Mask) != (fileReference & Mask)) continue;
            var claimed = ExtensionClaimsWrongBase ? baseFrn + 1 : baseFrn;
            return NtfsRec.Extension(claimed, e.Size, (ushort)(fileReference >> 48));
        }

        var item = Items.FirstOrDefault(i => i.Frn == fileReference);
        if (item is null) { problem = "record not found"; return null; }
        var sequence = SequenceOverrides.TryGetValue(fileReference, out var s) ? s : (ushort)(item.Frn >> 48);
        var record = NtfsRec.File(item.Size, item.Links, null, sequence);
        if (TornRecords.Contains(fileReference))
            BinaryPrimitives.WriteUInt16LittleEndian(record.AsSpan(6), 0xFFFF);     // absurd update sequence array size
        return record;
    }

    public void Dispose() { }
}

public sealed class FakeMftOpener : IMftVolumeOpener
{
    private readonly IMftVolume _volume;
    public FakeMftOpener(IMftVolume volume) => _volume = volume;
    public IMftVolume Open(string driveLetter) => _volume;
}
