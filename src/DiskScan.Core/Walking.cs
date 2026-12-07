using System.IO.Enumeration;

namespace DiskScan.Core;

/// <summary>One file or folder seen during a scan. Metadata only; contents are never read.</summary>
public sealed record FsEntry(
    string Name,
    string FullPath,
    bool IsDirectory,
    bool IsReparsePoint,
    long Length,              // logical size; always 0 for directories and reparse points
    DateTime? LastWriteUtc,
    string? FileKey = null,   // unique file identity (same key = hard link to the same data); null if unknown
    DateTime? CreatedUtc = null,
    DateTime? AccessedUtc = null);   // Windows' "last access" time: coarse and system-managed, so treat it as a hint

public enum ScanStatus { Complete, Partial, Failed }

public sealed record ScanWarning(string Path, string Message);

public sealed record WalkSummary(
    ScanStatus Status,
    long FileCount,
    long DirectoryCount,
    long ReparsePointCount,
    long TotalLogicalBytes,
    IReadOnlyList<ScanWarning> Warnings);

/// <summary>Lists the direct children of one directory. Swappable so tests need no real disk.</summary>
public interface IDirectoryReader
{
    IEnumerable<FsEntry> ReadChildren(string directoryPath);
}

/// <summary>Real reader. Uses FileSystemEnumerable so sizes come with the listing (no file is opened).</summary>
public sealed class SystemDirectoryReader : IDirectoryReader
{
    public IEnumerable<FsEntry> ReadChildren(string directoryPath)
    {
        var options = new EnumerationOptions
        {
            RecurseSubdirectories = false,
            IgnoreInaccessible = false,     // surface access errors so the walker can warn
            AttributesToSkip = 0,           // include hidden and system items
            ReturnSpecialDirectories = false,
        };
        return new FileSystemEnumerable<FsEntry>(directoryPath, Transform, options);
    }

    private static FsEntry Transform(ref FileSystemEntry e) => new(
        e.FileName.ToString(),
        e.ToFullPath(),
        e.IsDirectory,
        (e.Attributes & FileAttributes.ReparsePoint) != 0,
        e.IsDirectory ? 0 : e.Length,
        e.LastWriteTimeUtc.UtcDateTime,
        null,
        e.CreationTimeUtc.UtcDateTime,
        e.LastAccessTimeUtc.UtcDateTime);
}

public static class DirectoryWalker
{
    /// <summary>
    /// Walks a folder tree without recursion (no stack overflow on deep trees).
    /// Reparse points (junctions/symlinks) are reported but never followed or counted.
    /// Unreadable folders become warnings and the walk continues.
    /// </summary>
    public static WalkSummary Walk(
        string root, IDirectoryReader reader, Action<FsEntry> onEntry,
        Action<long>? onProgress = null, int progressEvery = 100_000)
    {
        var warnings = new List<ScanWarning>();
        long files = 0, dirs = 0, reparse = 0, bytes = 0, processed = 0;
        bool rootFailed = false;

        var pending = new Stack<string>();
        pending.Push(root);

        while (pending.Count > 0)
        {
            var dir = pending.Pop();
            try
            {
                foreach (var entry in reader.ReadChildren(dir))
                {
                    processed++;
                    if (onProgress is not null && processed % progressEvery == 0)
                        onProgress(processed);

                    if (entry.IsReparsePoint)
                    {
                        reparse++;
                        onEntry(entry with { Length = 0 });   // visible in output, never double-counted
                        continue;
                    }

                    onEntry(entry);
                    if (entry.IsDirectory)
                    {
                        dirs++;
                        pending.Push(entry.FullPath);
                    }
                    else
                    {
                        files++;
                        bytes += entry.Length;
                    }
                }
            }
            catch (Exception ex) when (ex is UnauthorizedAccessException or IOException)
            {
                warnings.Add(new ScanWarning(dir, $"{ex.GetType().Name}: {ex.Message}"));
                if (dir == root) rootFailed = true;
            }
        }

        var status = rootFailed ? ScanStatus.Failed
                   : warnings.Count > 0 ? ScanStatus.Partial
                   : ScanStatus.Complete;
        return new WalkSummary(status, files, dirs, reparse, bytes, warnings);
    }
}
