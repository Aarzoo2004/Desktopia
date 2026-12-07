namespace DiskScan.Core;

public sealed record FileItem(string Path, long Bytes, DateTime? LastWriteUtc);

/// <summary>Folder size is cumulative: it includes everything in all subfolders.</summary>
public sealed record FolderItem(string Path, long Bytes, long FileCount);

public sealed record AggregateResult(
    long TotalFiles,
    long TotalLogicalBytes,
    long HardLinkDuplicatesSkipped,
    long HardLinkBytesSkipped,
    IReadOnlyList<FileItem> TopFiles,
    IReadOnlyList<FolderItem> TopFolders);

/// <summary>
/// Streaming aggregator: feed it entries one at a time (so millions of files never sit in a list),
/// then call Build(). Directories and reparse points never add size. Entries sharing a FileKey
/// (hard links) are counted once.
/// </summary>
public sealed class SizeAggregator
{
    private sealed class Totals { public long Bytes; public long Files; }

    private readonly string _rootKey;
    private readonly int _topN;
    private readonly Dictionary<string, Totals> _folders = new(StringComparer.OrdinalIgnoreCase);
    private readonly PriorityQueue<FileItem, long> _topFiles = new();   // min-heap of the current top N
    private readonly HashSet<string> _seenKeys = new();
    private long _files, _bytes, _dupCount, _dupBytes;

    public SizeAggregator(string root, int topN)
    {
        _rootKey = root.TrimEnd('\\');
        _topN = Math.Max(0, topN);
    }

    public void Add(FsEntry e)
    {
        if (e.IsDirectory || e.IsReparsePoint) return;

        if (e.FileKey is not null && !_seenKeys.Add(e.FileKey))
        {
            _dupCount++;
            _dupBytes += e.Length;
            return;                      // same data already counted via another hard link
        }

        _files++;
        _bytes += e.Length;

        if (_topN > 0)
        {
            _topFiles.Enqueue(new FileItem(e.FullPath, e.Length, e.LastWriteUtc), e.Length);
            if (_topFiles.Count > _topN) _topFiles.Dequeue();   // drop the smallest
        }

        // Roll the size up into every ancestor folder, stopping at the scan root.
        var dir = Path.GetDirectoryName(e.FullPath);
        while (dir is not null)
        {
            var key = dir.TrimEnd('\\');
            if (!IsRootOrBelow(key)) break;

            if (!_folders.TryGetValue(key, out var t)) _folders[key] = t = new Totals();
            t.Bytes += e.Length;
            t.Files++;

            if (string.Equals(key, _rootKey, StringComparison.OrdinalIgnoreCase)) break;
            dir = Path.GetDirectoryName(dir);
        }
    }

    public AggregateResult Build()
    {
        var files = _topFiles.UnorderedItems
            .Select(x => x.Element)
            .OrderByDescending(f => f.Bytes).ThenBy(f => f.Path, StringComparer.OrdinalIgnoreCase)
            .ToList();

        // The root's total is the whole scan (already in TotalLogicalBytes), so it is left out of the list.
        var folders = _folders
            .Where(kv => !string.Equals(kv.Key, _rootKey, StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(kv => kv.Value.Bytes).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
            .Take(_topN)
            .Select(kv => new FolderItem(Display(kv.Key), kv.Value.Bytes, kv.Value.Files))
            .ToList();

        return new AggregateResult(_files, _bytes, _dupCount, _dupBytes, files, folders);
    }

    /// <summary>Every folder (including the scan root) whose cumulative size is at least <paramref name="minBytes"/>.</summary>
    public IEnumerable<FolderItem> AllFolders(long minBytes) =>
        _folders.Where(kv => kv.Value.Bytes >= minBytes)
                .Select(kv => new FolderItem(Display(kv.Key), kv.Value.Bytes, kv.Value.Files));

    private bool IsRootOrBelow(string key) =>
        string.Equals(key, _rootKey, StringComparison.OrdinalIgnoreCase)
        || key.StartsWith(_rootKey + "\\", StringComparison.OrdinalIgnoreCase);

    // "D:" (a drive root with its slash trimmed) is shown as "D:\".
    private static string Display(string key) =>
        key.Length == 2 && key[1] == ':' ? key + "\\" : key;
}
