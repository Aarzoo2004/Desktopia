using DiskScan.Core;

/// <summary>In-memory file system for tests. Folders in Denied throw; folders in Boom throw an unexpected error.</summary>
public sealed class FakeFs : IDirectoryReader
{
    public Dictionary<string, List<FsEntry>> Tree { get; } = new(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> Denied { get; } = new(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> Boom { get; } = new(StringComparer.OrdinalIgnoreCase);

    public IEnumerable<FsEntry> ReadChildren(string directoryPath)
    {
        if (Denied.Contains(directoryPath)) throw new UnauthorizedAccessException("Access to the path is denied.");
        if (Boom.Contains(directoryPath)) throw new InvalidOperationException("unexpected failure");
        return Tree.TryGetValue(directoryPath, out var kids) ? kids : new List<FsEntry>();
    }

    public static FsEntry File(string path, long size) =>
        new(System.IO.Path.GetFileName(path), path, false, false, size, null);

    public static FsEntry Dir(string path) =>
        new(System.IO.Path.GetFileName(path), path, true, false, 0, null);
}

public sealed class FakeVolumes : IVolumeProvider
{
    private readonly string[] _letters;
    public FakeVolumes(params string[] letters) => _letters = letters;

    public IReadOnlyList<VolumeInfo> GetFixedVolumes() =>
        _letters.Select(l => new VolumeInfo(l, l + " label", "NTFS", 1000, 400)).ToList();
}
