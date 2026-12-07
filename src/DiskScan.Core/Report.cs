using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace DiskScan.Core;

public enum ScanMethod { Mft, DirectoryWalk }

public sealed record VolumeReport(
    string? Drive,                 // e.g. "C:"
    string ScanRoot,               // drive root, or the folder for --path scans
    string? Label,
    string? FileSystem,
    long? CapacityBytes,
    long? FreeBytes,
    ScanMethod Method,
    ScanStatus Status,
    long FileCount,
    long DirectoryCount,
    long ReparsePointCount,
    long TotalLogicalBytes,
    long HardLinkDuplicatesSkipped,
    IReadOnlyList<FileItem> TopFiles,
    IReadOnlyList<FolderItem> TopFolders,
    long WarningCount,             // total warnings; Warnings below may be capped
    IReadOnlyList<ScanWarning> Warnings,
    IReadOnlyList<string> Errors);

public sealed record SkippedDrive(string Requested, string Reason);

public sealed record ScanReport(
    string SchemaVersion,
    string MachineName,
    DateTime ScanStartedUtc,
    DateTime ScanEndedUtc,
    ScanStatus Status,
    IReadOnlyList<string> Notes,
    IReadOnlyList<VolumeReport> Volumes,
    IReadOnlyList<SkippedDrive> SkippedDrives,
    CatalogInfo? Catalog = null);          // present only when a catalog was requested

public static class ReportWriter
{
    public const string SchemaVersion = "1.0";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower) },
    };

    public static string ToJson(ScanReport report) => JsonSerializer.Serialize(report, JsonOptions);

    public static string ToCsv(ScanReport report)
    {
        var sb = new StringBuilder();
        sb.Append("type,drive,status,method,path,bytes,fileCount,lastWriteUtc\r\n");
        foreach (var v in report.Volumes)
        {
            var status = v.Status.ToString().ToLowerInvariant();
            var method = v.Method == ScanMethod.Mft ? "mft" : "directory_walk";
            Row(sb, "volume", v.Drive, status, method, v.ScanRoot, v.TotalLogicalBytes, v.FileCount, null);
            foreach (var f in v.TopFolders)
                Row(sb, "folder", v.Drive, status, method, f.Path, f.Bytes, f.FileCount, null);
            foreach (var f in v.TopFiles)
                Row(sb, "file", v.Drive, status, method, f.Path, f.Bytes, null, f.LastWriteUtc);
        }
        return sb.ToString();
    }

    private static void Row(StringBuilder sb, string type, string? drive, string status, string method,
                            string path, long bytes, long? fileCount, DateTime? modified)
    {
        sb.Append(Csv(type)).Append(',')
          .Append(Csv(drive ?? "")).Append(',')
          .Append(Csv(status)).Append(',')
          .Append(Csv(method)).Append(',')
          .Append(Csv(path)).Append(',')
          .Append(bytes).Append(',')
          .Append(fileCount?.ToString() ?? "").Append(',')
          .Append(modified is null ? "" : modified.Value.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"))
          .Append("\r\n");
    }

    // Quote a field if it contains a comma, quote or line break; double any quotes inside.
    public static string Csv(string s) =>
        s.IndexOfAny(new[] { ',', '"', '\r', '\n' }) >= 0 ? "\"" + s.Replace("\"", "\"\"") + "\"" : s;

    /// <summary>Writes to a temp file then renames, so a reader (n8n) never sees a half-written report.</summary>
    public static string WriteAtomic(string content, string outPath)
    {
        var full = Path.GetFullPath(outPath);
        if (Directory.Exists(full))
            throw new IOException($"--out must be a file path, but '{full}' is an existing folder.");

        var dir = Path.GetDirectoryName(full);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        var tmp = full + ".tmp";
        File.WriteAllText(tmp, content, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        File.Move(tmp, full, overwrite: true);
        return full;
    }
}
