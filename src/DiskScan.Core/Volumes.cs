namespace DiskScan.Core;

public sealed record VolumeInfo(
    string DriveLetter,      // normalized, e.g. "C:"
    string? Label,
    string FileSystem,       // e.g. "NTFS"
    long CapacityBytes,
    long FreeBytes);

public interface IVolumeProvider
{
    IReadOnlyList<VolumeInfo> GetFixedVolumes();
}

public sealed class SystemVolumeProvider : IVolumeProvider
{
    public IReadOnlyList<VolumeInfo> GetFixedVolumes()
    {
        var result = new List<VolumeInfo>();
        foreach (var d in DriveInfo.GetDrives())
        {
            if (d.DriveType != DriveType.Fixed || !d.IsReady) continue;
            result.Add(new VolumeInfo(
                d.Name.Substring(0, 2).ToUpperInvariant(),
                d.VolumeLabel, d.DriveFormat, d.TotalSize, d.AvailableFreeSpace));
        }
        return result;
    }
}

public enum DriveStatus { Ok, NotPresent, Invalid }

public sealed record DriveResolution(
    string Requested, string? Normalized, DriveStatus Status, VolumeInfo? Volume, string Message);

public static class DriveSelector
{
    public static readonly string[] Defaults = { "C:", "D:", "E:" };

    public static IReadOnlyList<DriveResolution> Resolve(
        IEnumerable<string> requested, IVolumeProvider provider)
    {
        var volumes = provider.GetFixedVolumes()
            .ToDictionary(v => v.DriveLetter, StringComparer.OrdinalIgnoreCase);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var results = new List<DriveResolution>();

        foreach (var raw in requested)
        {
            var norm = Normalize(raw);
            if (norm is null)
            {
                results.Add(new(raw, null, DriveStatus.Invalid, null,
                    $"'{raw}' is not a valid drive letter (use e.g. C: or C)."));
                continue;
            }
            if (!seen.Add(norm)) continue; // skip duplicates
            if (volumes.TryGetValue(norm, out var vol))
                results.Add(new(raw, norm, DriveStatus.Ok, vol, "Mounted local volume."));
            else
                results.Add(new(raw, norm, DriveStatus.NotPresent, null,
                    $"Drive {norm} is not a mounted local fixed volume; skipped."));
        }
        return results;
    }

    // Accepts "C", "c:", "C:\" -> "C:". Anything else (paths, "CC:", "..") -> null.
    public static string? Normalize(string? input)
    {
        if (string.IsNullOrWhiteSpace(input)) return null;
        var s = input.Trim();
        if (s.EndsWith('\\')) s = s[..^1];
        if (s.Length == 1) s += ":";
        if (s.Length == 2 && char.IsAsciiLetter(s[0]) && s[1] == ':')
            return s.ToUpperInvariant();
        return null;
    }
}
