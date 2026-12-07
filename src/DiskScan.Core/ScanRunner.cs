using DiskScan.Core.Mft;

namespace DiskScan.Core;

/// <summary>Ties it together: choose targets, scan each (fast MFT when possible), and build the report.</summary>
public static class ScanRunner
{
    public const int MaxWarningsInReport = 500;

    private static readonly string[] Notes =
    {
        "Sizes are logical file sizes (what the file reports), not allocated disk space. They can differ for compressed, sparse and cloud-placeholder files.",
        "Reparse points (junctions, symlinks) are listed but never followed, and their size is not counted.",
        "method 'mft' reads NTFS records through documented Windows calls (needs Administrator), counts hard-linked data once, and sizes only each file's main data stream (alternate data streams are not counted).",
        "method 'directory_walk' is slower, may be limited by permissions, and does not de-duplicate hard links. A status of 'partial' means something could not be read; see the warnings.",
    };

    private const string CatalogNote =
        "The catalog lists files only (every path, so a hard-linked file appears once per name). Files inside excluded folders are not listed, but their sizes still count in the folder totals. Only names, paths, sizes and dates are recorded, never file contents.";

    public static ScanReport Run(
        ScanOptions options,
        IVolumeProvider volumes,
        IDirectoryReader reader,
        Func<DateTime>? clock = null,
        string? machineName = null,
        Action<string>? progress = null,
        IMftVolumeOpener? mftOpener = null)
    {
        clock ??= () => DateTime.UtcNow;
        var started = clock();
        var fixedVolumes = volumes.GetFixedVolumes();

        var targets = new List<(VolumeInfo Volume, string Root)>();
        var skipped = new List<SkippedDrive>();

        if (options.Path is not null)
            ResolvePath(options.Path, fixedVolumes, targets, skipped);
        else
            ResolveDrives(options.Drives ?? DriveSelector.Defaults, volumes, targets, skipped);

        CatalogInfo? catalogInfo = null;
        List<VolumeReport> reports;
        using (var catalog = options.Catalog is null ? null : new CatalogWriter(options.Catalog))
        {
            reports = targets
                .Select(t => ScanOne(t.Volume, t.Root, options, reader, mftOpener, catalog, progress))
                .ToList();
            catalogInfo = catalog?.Complete();
        }

        var overall = OverallStatus(reports);
        bool explicitRequest = options.Drives is not null || options.Path is not null;
        if (explicitRequest && skipped.Count > 0 && overall == ScanStatus.Complete)
            overall = ScanStatus.Partial;          // user asked for something we could not scan

        var notes = catalogInfo is null ? Notes : Notes.Append(CatalogNote).ToArray();
        return new ScanReport(
            ReportWriter.SchemaVersion,
            machineName ?? Environment.MachineName,
            started, clock(), overall, notes, reports, skipped, catalogInfo);
    }

    private static void ResolveDrives(
        IEnumerable<string> requested, IVolumeProvider provider,
        List<(VolumeInfo, string)> targets, List<SkippedDrive> skipped)
    {
        foreach (var r in DriveSelector.Resolve(requested, provider))
        {
            if (r.Status == DriveStatus.Ok && r.Volume is not null)
                targets.Add((r.Volume, r.Volume.DriveLetter + "\\"));
            else
                skipped.Add(new SkippedDrive(r.Requested, r.Message));
        }
    }

    private static void ResolvePath(
        string path, IReadOnlyList<VolumeInfo> volumes,
        List<(VolumeInfo, string)> targets, List<SkippedDrive> skipped)
    {
        string full;
        try { full = Path.GetFullPath(path); }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException)
        {
            skipped.Add(new SkippedDrive(path, $"Invalid path: {ex.Message}"));
            return;
        }

        var letter = DriveSelector.Normalize(Path.GetPathRoot(full));   // null for UNC / device paths
        if (letter is null)
        {
            skipped.Add(new SkippedDrive(path, "Only paths on a local drive letter are supported (no network or device paths)."));
            return;
        }

        var vol = volumes.FirstOrDefault(v => string.Equals(v.DriveLetter, letter, StringComparison.OrdinalIgnoreCase));
        if (vol is null)
        {
            skipped.Add(new SkippedDrive(path, $"Drive {letter} is not a mounted local fixed volume; skipped."));
            return;
        }
        targets.Add((vol, full));
    }

    private static VolumeReport ScanOne(
        VolumeInfo vol, string root, ScanOptions options, IDirectoryReader reader,
        IMftVolumeOpener? mftOpener, CatalogWriter? catalog, Action<string>? progress)
    {
        var notes = new List<ScanWarning>();          // explanations that go first in the warnings list
        bool folderScan = options.Path is not null;   // user-chosen folders always use the walker
        bool ntfs = string.Equals(vol.FileSystem, "NTFS", StringComparison.OrdinalIgnoreCase);
        bool wantMft = !folderScan && options.Method != ScanMethodOption.Walk;
        bool forced = options.Method == ScanMethodOption.Mft;

        if (wantMft)
        {
            if (!ntfs || mftOpener is null)
            {
                if (forced)
                    return Failed(vol, root, ScanMethod.Mft, !ntfs
                        ? $"Volume {vol.DriveLetter} is {vol.FileSystem}, not NTFS, so the MFT scan is not possible."
                        : "The MFT scan is not available on this platform.");
                // Auto: a non-NTFS volume simply uses the directory walk; nothing to explain.
            }
            else
            {
                try
                {
                    progress?.Invoke($"Scanning {root} (fast MFT scan) ...");
                    using var volume = mftOpener.Open(vol.DriveLetter);
                    var agg = new SizeAggregator(root, options.Top);
                    catalog?.BeginVolume(vol.DriveLetter);
                    var summary = MftScanner.Scan(volume, root, Sink(agg, catalog),
                        n => progress?.Invoke($"  {root} {n:N0} records processed so far ..."),
                        onStatus: progress);

                    if (summary.Status != ScanStatus.Failed || forced)
                    {
                        catalog?.EndVolume(agg, summary.Status);
                        progress?.Invoke($"Finished {root}: {summary.Status.ToString().ToLowerInvariant()}");
                        return Build(vol, root, ScanMethod.Mft, summary, agg.Build(), notes);
                    }
                    catalog?.AbortVolume();
                    notes.Add(new ScanWarning(root, "Fast MFT scan returned no usable data; used the slower directory walk instead."));
                }
                catch (MftUnavailableException ex)
                {
                    catalog?.AbortVolume();
                    if (forced) return Failed(vol, root, ScanMethod.Mft, ex.Message);
                    notes.Add(new ScanWarning(root, $"Fast MFT scan not used: {ex.Message} Used the slower directory walk instead."));
                }
                catch (Exception ex)
                {
                    catalog?.AbortVolume();
                    var why = $"{ex.GetType().Name}: {ex.Message}";
                    if (forced) return Failed(vol, root, ScanMethod.Mft, why);
                    notes.Add(new ScanWarning(root, $"Fast MFT scan failed unexpectedly ({why}). Used the slower directory walk instead."));
                }
                progress?.Invoke($"MFT scan of {root} not used; falling back to directory walk.");
            }
        }

        try
        {
            progress?.Invoke($"Scanning {root} (directory walk) ...");
            var agg = new SizeAggregator(root, options.Top);
            catalog?.BeginVolume(vol.DriveLetter);
            var walk = DirectoryWalker.Walk(root, reader, Sink(agg, catalog),
                n => progress?.Invoke($"  {root} {n:N0} items scanned so far ..."));
            catalog?.EndVolume(agg, walk.Status);
            progress?.Invoke($"Finished {root}: {walk.Status.ToString().ToLowerInvariant()}");
            return Build(vol, root, ScanMethod.DirectoryWalk, walk, agg.Build(), notes);
        }
        catch (Exception ex)
        {
            // An unexpected failure on one volume must not lose the other volumes' results.
            catalog?.AbortVolume();
            return Failed(vol, root, ScanMethod.DirectoryWalk, $"{ex.GetType().Name}: {ex.Message}");
        }
    }

    // Every scanned entry goes to the aggregator (totals, top lists) and, if requested, the catalog.
    private static Action<FsEntry> Sink(SizeAggregator aggregator, CatalogWriter? catalog) =>
        catalog is null ? aggregator.Add : entry => { aggregator.Add(entry); catalog.Add(entry); };

    private static VolumeReport Build(
        VolumeInfo vol, string root, ScanMethod method, WalkSummary scan, AggregateResult a, List<ScanWarning> notes)
    {
        var warnings = notes.Concat(scan.Warnings).ToList();
        return new VolumeReport(
            vol.DriveLetter, root, vol.Label, vol.FileSystem, vol.CapacityBytes, vol.FreeBytes,
            method, scan.Status,
            a.TotalFiles, scan.DirectoryCount, scan.ReparsePointCount, a.TotalLogicalBytes,
            a.HardLinkDuplicatesSkipped, a.TopFiles, a.TopFolders,
            warnings.Count, warnings.Take(MaxWarningsInReport).ToList(), Array.Empty<string>());
    }

    private static VolumeReport Failed(VolumeInfo vol, string root, ScanMethod method, string error) =>
        new(vol.DriveLetter, root, vol.Label, vol.FileSystem, vol.CapacityBytes, vol.FreeBytes,
            method, ScanStatus.Failed,
            0, 0, 0, 0, 0, Array.Empty<FileItem>(), Array.Empty<FolderItem>(),
            0, Array.Empty<ScanWarning>(), new[] { error });

    private static ScanStatus OverallStatus(IReadOnlyList<VolumeReport> reports)
    {
        if (reports.Count == 0) return ScanStatus.Failed;
        if (reports.All(r => r.Status == ScanStatus.Complete)) return ScanStatus.Complete;
        if (reports.All(r => r.Status == ScanStatus.Failed)) return ScanStatus.Failed;
        return ScanStatus.Partial;
    }
}
