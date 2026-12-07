namespace DiskScan.Core.Mft;

/// <summary>
/// Fast scan of an NTFS volume through its MFT. Two passes over the USN enumeration:
///   pass 1 collects every directory (so parents are always known, whatever the record order);
///   pass 2 resolves each record's path, reads file sizes from raw MFT records, and emits entries.
/// Pass 2 streams, so files are never held in memory. A few very fragmented files keep the list of their
/// pieces outside their own record; those are set aside and resolved by one extra walk through the MFT.
/// Anything that cannot be resolved with certainty becomes a warning (and the scan is 'partial');
/// paths and sizes are never guessed.
/// </summary>
public static class MftScanner
{
    private const ulong RecordNumberMask = 0x0000_FFFF_FFFF_FFFF;

    public static WalkSummary Scan(
        IMftVolume volume, string driveRoot, Action<FsEntry> onEntry,
        Action<long>? onProgress = null, int progressEvery = 100_000, Action<string>? onStatus = null)
    {
        var warnings = new List<ScanWarning>();
        // Hidden system folders (e.g. under $Extend) are not listed by the enumeration. If a record's parent is missing,
        // read that directory's own record to learn its name and parent. Verified by record and sequence number.
        var resolver = new MftPathResolver(driveRoot, reference =>
        {
            var raw = volume.ReadFileRecord(reference, out _);
            if (raw is null) return null;
            var name = NtfsFileRecordParser.ParseDirectoryName(raw, FixupMode.Auto);
            if (name.Info is null || name.Info.SequenceNumber != (ushort)(reference >> 48)) return null;
            return new UsnRecord(reference, name.Info.ParentReference, name.Info.Name, 0x10, 2);
        });
        string drive = driveRoot.TrimEnd('\\');                 // "C:"
        long files = 0, dirs = 0, reparse = 0, bytes = 0, processed = 0;

        void EmitFile(FsEntry entry)
        {
            onEntry(entry);
            files++;
            bytes += entry.Length;
        }

        // ---- pass 1: directories only ----
        Enumerate(volume, driveRoot, null, batch =>
        {
            foreach (var r in batch.Records)
                if (r.IsDirectory) resolver.AddDirectory(r);
        });

        // ---- pass 2: everything, streaming ----
        ulong? lastReference = null;
        NtfsRecordResult? lastResult = null;
        var deferred = new Dictionary<ulong, List<FsEntry>>();   // base record number -> file names waiting for a size

        Enumerate(volume, driveRoot, warnings, batch =>
        {
            foreach (var problem in batch.Problems)
                warnings.Add(new ScanWarning(driveRoot, $"USN: {problem}"));

            foreach (var rec in batch.Records)
            {
                processed++;
                if (onProgress is not null && processed % progressEvery == 0) onProgress(processed);

                var path = resolver.ResolvePath(rec, out var pathProblem);
                if (path is null)
                {
                    warnings.Add(new ScanWarning(driveRoot, $"Skipped '{rec.Name}' (record 0x{rec.FileReference:X}): {pathProblem}"));
                    continue;
                }

                if (rec.IsReparsePoint)
                {
                    reparse++;
                    onEntry(new FsEntry(rec.Name, path, rec.IsDirectory, true, 0, null));
                    continue;
                }

                if (rec.IsDirectory)
                {
                    dirs++;
                    onEntry(new FsEntry(rec.Name, path, true, false, 0, null));
                    continue;
                }

                // Hard links appear as several USN records with the same file reference; reuse the last lookup.
                NtfsRecordResult result;
                if (lastReference == rec.FileReference && lastResult is not null)
                {
                    result = lastResult;
                }
                else
                {
                    result = ReadFileInfo(volume, rec.FileReference);
                    lastReference = rec.FileReference;
                    lastResult = result;
                }

                string key = $"{drive}#{rec.FileReference & RecordNumberMask:X}";   // e.g. "C:#1E"; same key = same data (hard links)
                long length = 0;
                DateTime? modified = null, created = null, accessed = null;

                if (result.Info is null)
                {
                    warnings.Add(new ScanWarning(path, $"Size unavailable: {result.Problem}"));
                }
                else if (result.Info.IsDirectory)
                {
                    warnings.Add(new ScanWarning(path, "Size unavailable: record is a directory but the USN record said file."));
                }
                else if (result.Info.SequenceNumber != (ushort)(rec.FileReference >> 48))
                {
                    warnings.Add(new ScanWarning(path,
                        $"Size unavailable: the MFT record now belongs to another file (sequence {result.Info.SequenceNumber}, " +
                        $"expected {(ushort)(rec.FileReference >> 48)}); it changed during the scan."));
                }
                else if (result.Info.LogicalSize is null)
                {
                    // Data location is not in this record (attribute list stored elsewhere): resolve after the pass.
                    ulong baseNumber = rec.FileReference & RecordNumberMask;
                    if (!deferred.TryGetValue(baseNumber, out var waiting)) deferred[baseNumber] = waiting = new List<FsEntry>();
                    waiting.Add(new FsEntry(rec.Name, path, false, false, 0, result.Info.LastWriteUtc, key, result.Info.CreatedUtc, result.Info.AccessedUtc));
                    continue;
                }
                else
                {
                    length = result.Info.LogicalSize.Value;
                    modified = result.Info.LastWriteUtc;
                    created = result.Info.CreatedUtc;
                    accessed = result.Info.AccessedUtc;
                }

                EmitFile(new FsEntry(rec.Name, path, false, false, length, modified, key, created, accessed));
            }
        });

        if (deferred.Count > 0)
            ResolveDeferred(volume, deferred, warnings, EmitFile, onStatus);

        ScanStatus status;
        if (processed == 0)
        {
            warnings.Add(new ScanWarning(driveRoot, "The MFT enumeration returned no records."));
            status = ScanStatus.Failed;
        }
        else
        {
            status = warnings.Count > 0 ? ScanStatus.Partial : ScanStatus.Complete;
        }

        return new WalkSummary(status, files, dirs, reparse, bytes, warnings);
    }

    /// <summary>
    /// Finds the extension records holding the first data extent of the deferred files. They are ordinary MFT
    /// records that name their base file, so one walk downward through the MFT finds them all. A record is only
    /// used if it declares exactly the wanted file as its base.
    /// </summary>
    private static void ResolveDeferred(
        IMftVolume volume, Dictionary<ulong, List<FsEntry>> deferred, List<ScanWarning> warnings,
        Action<FsEntry> emitFile, Action<string>? onStatus)
    {
        var wanted = deferred.Keys.ToHashSet();
        var found = new Dictionary<ulong, long>();
        string? failure = null;

        onStatus?.Invoke($"  searching the MFT for the size records of {wanted.Count:N0} heavily fragmented file(s) ...");

        var highest = volume.GetHighestRecordNumber();
        if (highest is null)
        {
            failure = "the volume did not report its MFT size, so extension records could not be searched";
        }
        else
        {
            ulong number = highest.Value;
            long visited = 0;
            while (found.Count < wanted.Count)
            {
                var raw = volume.ReadRecordAtOrBelow(number, out var foundNumber, out var problem);
                if (raw is null)
                {
                    if (problem is not null) failure = $"the search of the MFT stopped early: {problem}";
                    break;
                }
                if (foundNumber > number) { failure = "the MFT search did not move downward"; break; }

                visited++;
                if (visited % 500_000 == 0) onStatus?.Invoke($"  ... {visited:N0} MFT records searched");

                var baseNumber = NtfsFileRecordParser.GetBaseRecordNumber(raw);
                if (baseNumber is ulong b && b != 0 && wanted.Contains(b) && !found.ContainsKey(b))
                {
                    var parsed = NtfsFileRecordParser.ParseExtension(raw, FixupMode.Auto, b);
                    if (parsed.Info?.LogicalSize is long size) found[b] = size;
                }

                if (foundNumber == 0) break;
                number = foundNumber - 1;
            }
        }

        foreach (var (baseNumber, entries) in deferred)
        {
            foreach (var entry in entries)
            {
                if (found.TryGetValue(baseNumber, out var size))
                {
                    emitFile(entry with { Length = size });
                }
                else
                {
                    warnings.Add(new ScanWarning(entry.FullPath, "Size unavailable: " + (failure ??
                        "no extension record holding the first data extent was found (the file may be damaged).")));
                    emitFile(entry);       // listed with size 0 so it is visible, but the scan is partial
                }
            }
        }
    }

    /// <summary>
    /// Reads and parses a file's record. Large or fragmented files keep their first data extent in a separate
    /// "extension" record (named by the attribute list); in that case it is read too, and only accepted if it
    /// declares this file as its base.
    /// </summary>
    private static NtfsRecordResult ReadFileInfo(IMftVolume volume, ulong fileReference)
    {
        var raw = volume.ReadFileRecord(fileReference, out var readProblem);
        if (raw is null) return new NtfsRecordResult(null, readProblem ?? "File record could not be read.");

        ulong self = fileReference & RecordNumberMask;
        var first = NtfsFileRecordParser.Parse(raw, FixupMode.Auto, self);   // Windows returns restored records

        // A failed header check is unexpected, so keep the evidence (header bytes) in the warning for diagnosis.
        if (first.Info is null && first.Problem is not null && first.Problem.StartsWith("Update sequence"))
            return new NtfsRecordResult(null, $"{first.Problem} Header: {NtfsFileRecordParser.Describe(raw)}");

        if (first.Info is not { IsDirectory: false, LogicalSize: null, DataExtensionReference: ulong extension })
            return first;

        var extensionRaw = volume.ReadFileRecord(extension, out var extensionProblem);
        if (extensionRaw is null)
            return new NtfsRecordResult(null, $"Extension record could not be read: {extensionProblem}");

        var second = NtfsFileRecordParser.ParseExtension(extensionRaw, FixupMode.Auto, self);
        if (second.Info?.LogicalSize is long size)
            return new NtfsRecordResult(first.Info with { LogicalSize = size, DataExtensionReference = null }, null);

        return new NtfsRecordResult(null, second.Problem ?? "Extension record did not contain the file size.");
    }

    /// <summary>
    /// Reads buffers until the volume reports the end. Stops (with a warning) if the continuation value
    /// does not move forward, so a misbehaving volume can never cause an endless loop.
    /// Progress is judged on the MFT record number (low 48 bits), not the whole value, because the
    /// sequence number in the high bits is not ordered.
    /// </summary>
    private static void Enumerate(IMftVolume volume, string driveRoot, List<ScanWarning>? warnings, Action<UsnBatch> handle)
    {
        ulong start = 0;
        while (true)
        {
            var buffer = volume.ReadUsnBuffer(start);
            if (buffer is null) return;

            var batch = UsnRecordParser.ParseBuffer(buffer);
            handle(batch);

            ulong next = batch.NextStartFileReference;
            if ((next & RecordNumberMask) <= (start & RecordNumberMask))
            {
                warnings?.Add(new ScanWarning(driveRoot, "MFT enumeration did not advance; stopped early, so results are incomplete."));
                return;
            }
            start = next;
        }
    }
}
