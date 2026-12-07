using DiskScan.Core;

// Exit codes (n8n and Task Scheduler read these):
//   0 = scan finished, report written (status in the report is "complete" or "partial")
//   1 = scan failed entirely (report is still written so the reason is recorded)
//   2 = bad command-line arguments
//   3 = could not write the report file
const string Help = """
    DiskScan - read-only disk usage scanner (metadata only; file contents are never read)

    Usage:
      DiskScan.Cli scan --drives C:,D:,E: --out <file> [--top 100] [--format json|csv]
      DiskScan.Cli scan --drive C: --top 100 --out <file>
      DiskScan.Cli scan --path <folder> --out <file>
      DiskScan.Cli extract --folder <path> --out <file> [--words 1500] [--max-mb 50]
                                        (reads the first words of each pdf/docx/xlsx/pptx/txt/md/csv in a folder, for content search)
      DiskScan.Cli probe --drive C:     (read-only check of the fast MFT path; needs an Administrator terminal)

    Options:
      --drives   comma-separated drive letters (default if none given: C:,D:,E: - absent drives are skipped)
      --drive    a single drive letter
      --path     scan one folder on a local drive instead of whole drives
      --top      how many largest files/folders to list (1-100000, default 100)
      --out      report file to write (required)
      --format   json (default) or csv
      --method   auto (default: fast MFT scan when possible, else directory walk), mft (fail if impossible), walk

    Catalog (a list of every file for the "AI for your Explorer" index; names, paths, sizes and dates only):
      --catalog <base path>        writes <base>.files.ndjson (one file per line) and <base>.folders.ndjson (folder totals)
      --catalog-exclude a|b|c      extra folders to leave out of the file list (name, sub\path, \root-relative or D:\absolute)
      --catalog-defaults on|off    also skip node_modules, .git, caches, Windows, Program Files... (default on)
      --catalog-min-folder-mb N    only list folders of at least N MB in the folder totals (default 1)

    Exit codes: 0 complete or partial, 1 failed, 2 bad arguments, 3 report could not be written.
    """;

// `probe --drive C:` : read-only check of the fast MFT path (needs an Administrator terminal).
if (args.Length > 0 && args[0] == "probe")
{
    var probeDrive = args.Length == 3 && args[1] == "--drive" ? DriveSelector.Normalize(args[2]) : null;
    if (probeDrive is null)
    {
        Console.Error.WriteLine("Usage: DiskScan.Cli probe --drive C:");
        return 2;
    }
    if (!OperatingSystem.IsWindows())
    {
        Console.Error.WriteLine("The MFT probe only works on Windows.");
        return 1;
    }
    return DiskScan.Core.Mft.MftProbe.Run(
        new DiskScan.Core.Mft.NativeMftVolumeOpener(), probeDrive,
        DiskScan.Core.Mft.ElevationCheck.IsElevated(), Console.Out);
}

// `extract --folder <path> --out <file> [--words 1500] [--max-mb 50]` : read the first words of each document in a folder.
if (args.Length > 0 && args[0] == "extract")
{
    string? folder = null, outFile = null; int words = 1500, maxMb = 50; bool bad = args.Length % 2 == 0;
    for (int i = 1; i + 1 < args.Length && !bad; i += 2)
    {
        switch (args[i])
        {
            case "--folder": folder = args[i + 1]; break;
            case "--out": outFile = args[i + 1]; break;
            case "--words": bad = !int.TryParse(args[i + 1], out words) || words < 50 || words > 20000; break;
            case "--max-mb": bad = !int.TryParse(args[i + 1], out maxMb) || maxMb < 1 || maxMb > 500; break;
            default: bad = true; break;
        }
    }
    if (bad || string.IsNullOrWhiteSpace(folder) || string.IsNullOrWhiteSpace(outFile))
    {
        Console.Error.WriteLine("Usage: DiskScan.Cli extract --folder <path> --out <file> [--words 50-20000, default 1500] [--max-mb 1-500, default 50]");
        return 2;
    }
    try
    {
        var s = DiskScan.Core.Content.ContentExtractRunner.Run(
            new DiskScan.Core.Content.ContentExtractOptions(folder, Path.GetFullPath(outFile), words, maxMb), Console.Error.WriteLine);
        Console.WriteLine($"Documents: {s.Listed:N0} listed, {s.Ready:N0} with text ready, {s.Skipped:N0} skipped, {s.Failed:N0} failed");
        Console.WriteLine($"Output : {s.OutPath}");
        return 0;
    }
    catch (DirectoryNotFoundException ex) { Console.Error.WriteLine(ex.Message); return 2; }
    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"Could not write the output: {ex.Message}"); return 3; }
}

var parsed = ArgumentParser.Parse(args);
if (parsed.ShowHelp) { Console.WriteLine(Help); return 0; }
if (parsed.Error is not null || parsed.Options is null)
{
    Console.Error.WriteLine($"Error: {parsed.Error}");
    Console.Error.WriteLine("Run with --help for usage.");
    return 2;
}

var options = parsed.Options;
// The fast MFT scan is only available on Windows; elsewhere (or without admin rights) the runner falls back.
DiskScan.Core.Mft.IMftVolumeOpener? mftOpener = null;
if (OperatingSystem.IsWindows()) mftOpener = new DiskScan.Core.Mft.NativeMftVolumeOpener();

// Progress goes to stderr so stdout stays a clean summary for n8n to read.
var report = ScanRunner.Run(options, new SystemVolumeProvider(), new SystemDirectoryReader(),
    progress: Console.Error.WriteLine, mftOpener: mftOpener);

try
{
    var content = options.Format == OutputFormat.Csv ? ReportWriter.ToCsv(report) : ReportWriter.ToJson(report);
    var written = ReportWriter.WriteAtomic(content, options.Out);

    Console.WriteLine($"Status : {report.Status.ToString().ToLowerInvariant()}");
    foreach (var v in report.Volumes)
        Console.WriteLine($"  {v.ScanRoot,-12} {v.Status.ToString().ToLowerInvariant(),-9} {v.FileCount,12:N0} files  {v.TotalLogicalBytes,18:N0} bytes  [{(v.Method == ScanMethod.Mft ? "mft" : "directory_walk")}]  warnings={v.WarningCount}");
    foreach (var s in report.SkippedDrives)
        Console.WriteLine($"  skipped {s.Requested}: {s.Reason}");
    if (report.Catalog is { } catalog)
    {
        Console.WriteLine($"Catalog: {catalog.FileRows:N0} file rows ({catalog.ExcludedRows:N0} files in excluded folders not listed, {catalog.ExcludedBytes:N0} bytes), {catalog.FolderRows:N0} folder rows");
        Console.WriteLine($"  {catalog.FilesPath}");
        Console.WriteLine($"  {catalog.FoldersPath}");
    }
    Console.WriteLine($"Report : {written}");
}
catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
{
    Console.Error.WriteLine($"Could not write the report: {ex.Message}");
    return 3;
}

return report.Status == ScanStatus.Failed ? 1 : 0;
