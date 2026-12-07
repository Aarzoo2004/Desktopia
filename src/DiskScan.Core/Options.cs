namespace DiskScan.Core;

public enum OutputFormat { Json, Csv }

/// <summary>Which scan method the user asked for. Auto = fast MFT scan when possible, else directory walk.</summary>
public enum ScanMethodOption { Auto, Mft, Walk }

public sealed record ScanOptions(
    IReadOnlyList<string>? Drives,   // normalized ("C:"); null = not given (use defaults)
    string? Path,                    // folder scan; mutually exclusive with Drives
    int Top,
    string Out,
    OutputFormat Format,
    ScanMethodOption Method = ScanMethodOption.Auto,
    CatalogOptions? Catalog = null);

public sealed record ParseResult(ScanOptions? Options, string? Error, bool ShowHelp);

/// <summary>
/// Hand-written, strict argument parser. Arguments are only ever treated as data:
/// nothing here builds or runs a shell command.
/// </summary>
public static class ArgumentParser
{
    public const int DefaultTop = 100;
    public const int MaxTop = 100_000;

    private static readonly string[] Known =
    {
        "--drives", "--drive", "--path", "--top", "--out", "--format", "--method",
        "--catalog", "--catalog-exclude", "--catalog-defaults", "--catalog-min-folder-mb",
    };

    public static ParseResult Parse(string[] args)
    {
        if (args.Length == 0 || args[0] is "-h" or "--help" or "help")
            return new(null, null, true);
        if (args[0] != "scan")
            return Fail($"Unknown command '{args[0]}'. The only command is 'scan'.");

        var seen = new HashSet<string>();
        string? drivesRaw = null, driveRaw = null, path = null, topRaw = null, outPath = null, formatRaw = null, methodRaw = null;
        string? catalogRaw = null, catalogExcludeRaw = null, catalogDefaultsRaw = null, catalogMinRaw = null;

        for (int i = 1; i < args.Length; i++)
        {
            var token = args[i];
            if (token is "-h" or "--help") return new(null, null, true);
            if (!token.StartsWith("--")) return Fail($"Unexpected argument '{token}'.");

            string name = token;
            string? value = null;
            int eq = token.IndexOf('=');
            if (eq > 0) { name = token[..eq]; value = token[(eq + 1)..]; }
            name = name.ToLowerInvariant();

            if (!Known.Contains(name)) return Fail($"Unknown option '{name}'.");
            if (!seen.Add(name)) return Fail($"Option '{name}' was given more than once.");

            if (value is null)
            {
                if (i + 1 >= args.Length || args[i + 1].StartsWith("--"))
                    return Fail($"Option '{name}' needs a value.");
                value = args[++i];
            }
            if (value.Length == 0) return Fail($"Option '{name}' has an empty value.");

            switch (name)
            {
                case "--drives": drivesRaw = value; break;
                case "--drive": driveRaw = value; break;
                case "--path": path = value; break;
                case "--top": topRaw = value; break;
                case "--out": outPath = value; break;
                case "--format": formatRaw = value; break;
                case "--method": methodRaw = value; break;
                case "--catalog": catalogRaw = value; break;
                case "--catalog-exclude": catalogExcludeRaw = value; break;
                case "--catalog-defaults": catalogDefaultsRaw = value; break;
                case "--catalog-min-folder-mb": catalogMinRaw = value; break;
            }
        }

        int sources = (drivesRaw is not null ? 1 : 0) + (driveRaw is not null ? 1 : 0) + (path is not null ? 1 : 0);
        if (sources > 1) return Fail("Use only one of --drives, --drive or --path.");
        if (outPath is null) return Fail("--out <path> is required.");

        int top = DefaultTop;
        if (topRaw is not null && (!int.TryParse(topRaw, out top) || top < 1 || top > MaxTop))
            return Fail($"--top must be a whole number from 1 to {MaxTop}.");

        var format = OutputFormat.Json;
        if (formatRaw is not null)
        {
            if (formatRaw.Equals("json", StringComparison.OrdinalIgnoreCase)) format = OutputFormat.Json;
            else if (formatRaw.Equals("csv", StringComparison.OrdinalIgnoreCase)) format = OutputFormat.Csv;
            else return Fail("--format must be 'json' or 'csv'.");
        }

        var method = ScanMethodOption.Auto;
        if (methodRaw is not null)
        {
            if (methodRaw.Equals("auto", StringComparison.OrdinalIgnoreCase)) method = ScanMethodOption.Auto;
            else if (methodRaw.Equals("mft", StringComparison.OrdinalIgnoreCase)) method = ScanMethodOption.Mft;
            else if (methodRaw.Equals("walk", StringComparison.OrdinalIgnoreCase)) method = ScanMethodOption.Walk;
            else return Fail("--method must be 'auto', 'mft' or 'walk'.");
        }
        if (method == ScanMethodOption.Mft && path is not null)
            return Fail("--method mft cannot be used with --path; folder scans always use the directory walk.");

        CatalogOptions? catalog = null;
        if (catalogRaw is null)
        {
            if (catalogExcludeRaw is not null || catalogDefaultsRaw is not null || catalogMinRaw is not null)
                return Fail("--catalog-exclude, --catalog-defaults and --catalog-min-folder-mb need --catalog <path>.");
        }
        else
        {
            if (catalogRaw.EndsWith('\\') || catalogRaw.EndsWith('/'))
                return Fail("--catalog must be a file path prefix such as D:\\out\\catalog, not a folder.");

            var useDefaults = true;
            if (catalogDefaultsRaw is not null)
            {
                if (catalogDefaultsRaw.Equals("on", StringComparison.OrdinalIgnoreCase)) useDefaults = true;
                else if (catalogDefaultsRaw.Equals("off", StringComparison.OrdinalIgnoreCase)) useDefaults = false;
                else return Fail("--catalog-defaults must be 'on' or 'off'.");
            }

            long minMegabytes = 1;
            if (catalogMinRaw is not null && (!long.TryParse(catalogMinRaw, out minMegabytes) || minMegabytes < 0 || minMegabytes > 1_000_000))
                return Fail("--catalog-min-folder-mb must be a whole number from 0 to 1000000.");

            // Several patterns are separated by '|' because Windows file names cannot contain it.
            var excludes = new List<string>();
            if (catalogExcludeRaw is not null)
            {
                foreach (var part in catalogExcludeRaw.Split('|', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                {
                    if (part.Length > 260 || part.Any(char.IsControl) || part.Contains('"'))
                        return Fail("--catalog-exclude contains a pattern that is too long or has unsafe characters.");
                    excludes.Add(part);
                }
                if (excludes.Count > 200) return Fail("--catalog-exclude has too many patterns (maximum 200).");
            }

            catalog = new CatalogOptions(catalogRaw, excludes, useDefaults, minMegabytes * 1024 * 1024);
        }

        IReadOnlyList<string>? drives = null;
        var driveText = drivesRaw ?? driveRaw;
        if (driveText is not null)
        {
            var list = new List<string>();
            foreach (var part in driveText.Split(new[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var norm = DriveSelector.Normalize(part);
                if (norm is null) return Fail($"'{part}' is not a valid drive letter (use e.g. C: or C).");
                if (!list.Contains(norm)) list.Add(norm);
            }
            if (list.Count == 0) return Fail("No drive letters were given.");
            if (driveRaw is not null && list.Count != 1) return Fail("--drive takes exactly one drive; use --drives for several.");
            drives = list;
        }

        return new(new ScanOptions(drives, path, top, outPath, format, method, catalog), null, false);
    }

    private static ParseResult Fail(string message) => new(null, message, false);
}
