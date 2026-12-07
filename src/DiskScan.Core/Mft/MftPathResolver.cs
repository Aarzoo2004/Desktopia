namespace DiskScan.Core.Mft;

/// <summary>
/// Rebuilds full paths from USN records by following parent file references up to the drive root.
/// If a path cannot be built with certainty (missing parent, loop, unsafe name) it returns null plus
/// a problem message; it never invents a path.
/// </summary>
public sealed class MftPathResolver
{
    private const ulong RecordNumberMask = 0x0000_FFFF_FFFF_FFFF;   // low 48 bits of an NTFS file reference
    private const ulong RootRecordNumber = 5;                       // NTFS root directory is always MFT record 5
    private const ulong ExtendRecordNumber = 11;                    // NTFS's hidden "$Extend" system folder is always record 11
    private const int MaxDepth = 20_000;

    private readonly string _rootTrimmed;                           // "C:" (no trailing slash)
    private readonly Dictionary<ulong, UsnRecord> _directories = new();
    private readonly Dictionary<ulong, string> _resolved = new();

    private readonly Func<ulong, UsnRecord?>? _lookupMissingDirectory;
    private readonly HashSet<ulong> _lookedUp = new();

    /// <param name="driveRoot">e.g. "C:\".</param>
    /// <param name="lookupMissingDirectory">
    /// Optional. Called (at most once per reference) when a parent directory was not in the enumeration, e.g. a hidden
    /// system folder; it may return that directory's own record, which is then used like any other directory.
    /// </param>
    public MftPathResolver(string driveRoot, Func<ulong, UsnRecord?>? lookupMissingDirectory = null)
    {
        _rootTrimmed = driveRoot.TrimEnd('\\');
        _lookupMissingDirectory = lookupMissingDirectory;
    }

    private UsnRecord? TryLookup(ulong reference)
    {
        if (_lookupMissingDirectory is null || !_lookedUp.Add(reference)) return null;   // each reference is tried once
        var found = _lookupMissingDirectory(reference);
        if (found is not { IsDirectory: true }) return null;
        _directories[reference] = found;
        return found;
    }

    public int DirectoryCount => _directories.Count;

    public void AddDirectory(UsnRecord directory)
    {
        if (!directory.IsDirectory)
            throw new ArgumentException("Only directory records can be added.", nameof(directory));
        _directories[directory.FileReference] = directory;
    }

    /// <summary>Full path of a file or directory record, e.g. "C:\Users\a\file.txt", or null with a problem.</summary>
    public string? ResolvePath(UsnRecord record, out string? problem)
    {
        if (!IsSafeName(record.Name))
        {
            problem = "Name is empty, '.', '..' or contains a path separator; skipped.";
            return null;
        }

        var parent = ResolveDirectory(record.ParentReference, out problem);
        if (parent is null) return null;

        problem = null;
        return parent + "\\" + record.Name;
    }

    /// <summary>Path (no trailing slash) of the directory with this file reference.</summary>
    public string? ResolveDirectory(ulong reference, out string? problem)
    {
        problem = null;
        if (IsRoot(reference)) return _rootTrimmed;
        if (IsExtend(reference)) return _rootTrimmed + "\\$Extend";
        if (_resolved.TryGetValue(reference, out var cachedPath)) return cachedPath;

        // Walk up until we hit the root or an already-resolved directory, remembering the chain.
        var chain = new List<UsnRecord>();
        string basePath;
        ulong current = reference;

        while (true)
        {
            if (IsRoot(current)) { basePath = _rootTrimmed; break; }
            if (IsExtend(current)) { basePath = _rootTrimmed + "\\$Extend"; break; }
            if (_resolved.TryGetValue(current, out var known)) { basePath = known; break; }

            if (!_directories.TryGetValue(current, out var dir))
            {
                dir = TryLookup(current);
                if (dir is null)
                {
                    problem = $"Parent directory 0x{current:X} was not found (orphaned record); skipped.";
                    return null;
                }
            }
            if (chain.Count >= MaxDepth)
            {
                problem = "Directory chain is too deep or loops back on itself; skipped.";
                return null;
            }
            if (!IsSafeName(dir.Name))
            {
                problem = "A parent directory has an unsafe name; skipped.";
                return null;
            }

            chain.Add(dir);
            current = dir.ParentReference;
        }

        // Build top-down and cache, only after the whole chain succeeded.
        for (int i = chain.Count - 1; i >= 0; i--)
        {
            basePath = basePath + "\\" + chain[i].Name;
            _resolved[chain[i].FileReference] = basePath;
        }
        return basePath;
    }

    // The sequence number (high 16 bits) is ignored only for recognising the root directory.
    private static bool IsRoot(ulong reference) => (reference & RecordNumberMask) == RootRecordNumber;

    // $Extend is a real folder in the MFT but is not returned by the USN enumeration, so its children would
    // otherwise look orphaned. Its record number is fixed by the NTFS format.
    private static bool IsExtend(ulong reference) => (reference & RecordNumberMask) == ExtendRecordNumber;

    private static bool IsSafeName(string name) =>
        !string.IsNullOrEmpty(name)
        && name != "." && name != ".."
        && name.IndexOfAny(new[] { '\\', '/', '\0' }) < 0;
}
