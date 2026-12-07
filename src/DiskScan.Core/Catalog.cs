using System.Text.Json;

namespace DiskScan.Core;

/// <summary>
/// The catalog is a flat list of every file (one JSON object per line) plus a list of folder totals.
/// It is what the "AI for your Explorer" index is loaded from. Only metadata is written: never file contents.
/// </summary>
public sealed record CatalogOptions(
    string BasePath,                       // "D:\out\catalog" -> catalog.files.ndjson and catalog.folders.ndjson
    IReadOnlyList<string> ExtraExcludes,
    bool UseDefaultExcludes,
    long MinFolderBytes)                   // only folders at least this big get a folder row
{
    public string FilesPath => BasePath + ".files.ndjson";
    public string FoldersPath => BasePath + ".folders.ndjson";
}

public sealed record CatalogVolumeInfo(string Drive, ScanStatus Status, long FileRows, long ExcludedRows, long ExcludedBytes, long FolderRows);

public sealed record CatalogInfo(
    string FilesPath,
    string FoldersPath,
    long FileRows,
    long ExcludedRows,           // files not listed because they sit inside an excluded folder
    long ExcludedBytes,          // ... and their total size (still counted in folder totals)
    long FolderRows,
    long MinFolderBytes,
    IReadOnlyList<string> Excludes,
    IReadOnlyList<CatalogVolumeInfo> Volumes);

/// <summary>
/// Decides which files are left out of the catalog because they sit inside noisy folders
/// (node_modules, caches, Windows itself...). Only directory names are matched, never the file's own name.
/// Excluded files are still counted in folder totals; they just are not listed one by one.
/// </summary>
/// <remarks>
/// Pattern forms (case-insensitive):
///   node_modules          a folder with this name, at any depth
///   AppData\Local\Temp    these folders in a row, at any depth
///   \Windows              anchored at the drive root: C:\Windows but not C:\Users\Windows
///   D:\Games              this exact folder and everything below it (not D:\GamesBackup)
/// </remarks>
public sealed class CatalogExclusions
{
    public static readonly string[] Defaults =
    {
        // anywhere
        "node_modules", ".git", ".venv", "venv", "__pycache__",
        "Cache", "Code Cache", "GPUCache", "ShaderCache", "CacheStorage",
        @"AppData\Local\Temp",
        // anchored at the drive root
        @"\Windows", @"\Program Files", @"\Program Files (x86)", @"\ProgramData",
        @"\$Recycle.Bin", @"\System Volume Information", @"\$Extend", @"\Recovery",
    };

    private readonly List<string[]> _anywhere = new();
    private readonly List<string[]> _anchored = new();
    private readonly List<string> _absolute = new();

    public IReadOnlyList<string> Patterns { get; }

    public CatalogExclusions(IEnumerable<string> patterns)
    {
        var kept = new List<string>();
        foreach (var raw in patterns)
        {
            var p = raw?.Trim();
            if (string.IsNullOrEmpty(p)) continue;
            kept.Add(p);

            if (p.Length >= 3 && char.IsAsciiLetter(p[0]) && p[1] == ':' && p[2] == '\\')
                _absolute.Add(p.TrimEnd('\\'));
            else if (p[0] == '\\')
                _anchored.Add(Segments(p));
            else
                _anywhere.Add(Segments(p));
        }
        Patterns = kept;
    }

    public static CatalogExclusions For(CatalogOptions options) =>
        new((options.UseDefaultExcludes ? Defaults : Array.Empty<string>()).Concat(options.ExtraExcludes));

    private static string[] Segments(string path) =>
        path.Split('\\', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    public bool IsExcluded(string fullPath)
    {
        var directory = Path.GetDirectoryName(fullPath);
        if (string.IsNullOrEmpty(directory)) return false;

        foreach (var prefix in _absolute)
        {
            if (directory.Equals(prefix, StringComparison.OrdinalIgnoreCase)
                || directory.StartsWith(prefix + "\\", StringComparison.OrdinalIgnoreCase))
                return true;
        }

        // directory segments after the drive ("C:"), e.g. ["Users", "a", "node_modules"]
        var segments = Segments(directory);
        var start = segments.Length > 0 && segments[0].EndsWith(':') ? 1 : 0;
        var below = segments.Skip(start).ToArray();

        foreach (var pattern in _anchored)
            if (StartsWith(below, 0, pattern)) return true;

        foreach (var pattern in _anywhere)
            for (var i = 0; i + pattern.Length <= below.Length; i++)
                if (StartsWith(below, i, pattern)) return true;

        return false;
    }

    private static bool StartsWith(string[] segments, int at, string[] pattern)
    {
        if (at + pattern.Length > segments.Length) return false;
        for (var i = 0; i < pattern.Length; i++)
            if (!segments[at + i].Equals(pattern[i], StringComparison.OrdinalIgnoreCase)) return false;
        return true;
    }
}

/// <summary>
/// Writes the two catalog files while a scan runs. Each volume is a unit: if a scan attempt is abandoned
/// (for example the fast scan fails and the directory walk takes over) its rows are rolled back, so nothing
/// is ever listed twice. Output goes to .tmp files that are renamed only when the whole run is complete.
/// </summary>
public sealed class CatalogWriter : IDisposable
{
    private readonly CatalogOptions _options;
    private readonly CatalogExclusions _exclusions;
    private readonly string _filesFinal, _foldersFinal, _filesTemp, _foldersTemp;
    private readonly FileStream _files, _folders;
    private readonly Utf8JsonWriter _json = new(Stream.Null, new JsonWriterOptions { SkipValidation = true });
    private readonly List<CatalogVolumeInfo> _volumes = new();
    private bool _completed, _disposed;

    // the volume being scanned
    private bool _active;
    private string _drive = "";
    private long _filesMark, _foldersMark, _volFiles, _volExcluded, _volExcludedBytes;

    private long _totalFiles, _totalExcluded, _totalExcludedBytes, _totalFolders;

    public CatalogWriter(CatalogOptions options)
    {
        _options = options;
        _exclusions = CatalogExclusions.For(options);
        _filesFinal = Path.GetFullPath(options.FilesPath);
        _foldersFinal = Path.GetFullPath(options.FoldersPath);
        foreach (var target in new[] { _filesFinal, _foldersFinal })
            if (Directory.Exists(target)) throw new IOException($"The catalog output '{target}' is an existing folder.");

        var directory = Path.GetDirectoryName(_filesFinal);
        if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);

        _filesTemp = _filesFinal + ".tmp";
        _foldersTemp = _foldersFinal + ".tmp";
        _files = new FileStream(_filesTemp, FileMode.Create, FileAccess.Write, FileShare.Read, 1 << 16);
        _folders = new FileStream(_foldersTemp, FileMode.Create, FileAccess.Write, FileShare.Read, 1 << 16);
    }

    public void BeginVolume(string drive)
    {
        if (_active) AbortVolume();
        _active = true;
        _drive = drive;
        _filesMark = _files.Position;
        _foldersMark = _folders.Position;
        _volFiles = _volExcluded = _volExcludedBytes = 0;
    }

    /// <summary>Lists one scanned entry. Folders and reparse points are ignored; files in excluded folders are only counted.</summary>
    public void Add(FsEntry entry)
    {
        if (!_active || entry.IsDirectory || entry.IsReparsePoint) return;

        if (_exclusions.IsExcluded(entry.FullPath))
        {
            _volExcluded++;
            _volExcludedBytes += entry.Length;
            return;
        }

        _json.Reset(_files);
        _json.WriteStartObject();
        _json.WriteString("drive", _drive);
        _json.WriteString("path", entry.FullPath);
        _json.WriteString("name", entry.Name);
        _json.WriteString("ext", Extension(entry.Name));
        _json.WriteNumber("size_bytes", entry.Length);          // same name as the database column, so rows can be uploaded as they are
        if (entry.LastWriteUtc is { } t) _json.WriteString("modified", t.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"));
        else _json.WriteNull("modified");
        if (entry.CreatedUtc is { } c) _json.WriteString("created", c.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"));
        else _json.WriteNull("created");
        if (entry.AccessedUtc is { } a) _json.WriteString("accessed", a.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"));
        else _json.WriteNull("accessed");
        _json.WriteEndObject();
        _json.Flush();
        _files.WriteByte((byte)'\n');
        _volFiles++;
    }

    /// <summary>Finishes the volume: writes its folder totals, or rolls everything back if the scan failed.</summary>
    public void EndVolume(SizeAggregator aggregator, ScanStatus status)
    {
        if (!_active) return;
        if (status == ScanStatus.Failed) { AbortVolume(); return; }

        long folderRows = 0;
        foreach (var folder in aggregator.AllFolders(_options.MinFolderBytes))
        {
            _json.Reset(_folders);
            _json.WriteStartObject();
            _json.WriteString("drive", _drive);
            _json.WriteString("path", folder.Path);
            _json.WriteString("name", FolderName(folder.Path));
            _json.WriteNumber("bytes", folder.Bytes);
            _json.WriteNumber("files", folder.FileCount);
            _json.WriteEndObject();
            _json.Flush();
            _folders.WriteByte((byte)'\n');
            folderRows++;
        }

        _volumes.Add(new CatalogVolumeInfo(_drive, status, _volFiles, _volExcluded, _volExcludedBytes, folderRows));
        _totalFiles += _volFiles;
        _totalExcluded += _volExcluded;
        _totalExcludedBytes += _volExcludedBytes;
        _totalFolders += folderRows;
        _active = false;
    }

    /// <summary>Throws away everything written since BeginVolume.</summary>
    public void AbortVolume()
    {
        if (!_active) return;
        _files.SetLength(_filesMark); _files.Position = _filesMark;
        _folders.SetLength(_foldersMark); _folders.Position = _foldersMark;
        _active = false;
    }

    /// <summary>Closes the files and moves them into place. Call once, after the last volume.</summary>
    public CatalogInfo Complete()
    {
        if (_active) AbortVolume();
        _json.Reset(Stream.Null);          // detach the JSON writer before the files close, so it never flushes into a closed file
        _files.Dispose();
        _folders.Dispose();
        File.Move(_filesTemp, _filesFinal, overwrite: true);
        File.Move(_foldersTemp, _foldersFinal, overwrite: true);
        _completed = true;
        return new CatalogInfo(_filesFinal, _foldersFinal, _totalFiles, _totalExcluded, _totalExcludedBytes, _totalFolders,
            _options.MinFolderBytes, _exclusions.Patterns, _volumes);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _json.Reset(Stream.Null);          // same reason as in Complete(): never write to a stream that may already be closed
        _json.Dispose();
        if (_completed) return;

        // The run never completed: close and remove our own partial .tmp files so no half-written catalog is left.
        _files.Dispose();
        _folders.Dispose();
        foreach (var temp in new[] { _filesTemp, _foldersTemp })
            try { File.Delete(temp); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    /// <summary>"archive.tar.gz" -> "gz", "README" -> "", ".gitignore" -> "" (a leading dot is not an extension).</summary>
    public static string Extension(string name)
    {
        var dot = name.LastIndexOf('.');
        if (dot <= 0 || dot == name.Length - 1) return "";
        return name[(dot + 1)..].ToLowerInvariant();
    }

    private static string FolderName(string path)
    {
        var trimmed = path.TrimEnd('\\');
        var slash = trimmed.LastIndexOf('\\');
        return slash < 0 ? trimmed : trimmed[(slash + 1)..];
    }
}
