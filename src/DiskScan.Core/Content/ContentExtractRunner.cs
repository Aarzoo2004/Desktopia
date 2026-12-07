using System.Text;
using System.Text.Json;

namespace DiskScan.Core.Content;

public sealed record ContentExtractOptions(string Folder, string Out, int MaxWords = 1500, int MaxFileMb = 50, int TimeoutSeconds = 60);

public sealed record ContentExtractSummary(int Listed, int Ready, int Skipped, int Failed, string OutPath);

/// <summary>
/// Walks one folder and writes one NDJSON line per supported document: its metadata and the first words of its text.
/// Status: "pending" = text extracted, waiting for a summary; "skipped" = not read (and why); "failed" = could not be read.
/// Read-only. Reparse points (links) are never followed.
/// </summary>
public static class ContentExtractRunner
{
    public static ContentExtractSummary Run(ContentExtractOptions o, Action<string>? progress = null)
    {
        if (!Directory.Exists(o.Folder)) throw new DirectoryNotFoundException($"Folder not found: {o.Folder}");
        var root = Path.GetFullPath(o.Folder).TrimEnd('\\', '/');
        var tmp = o.Out + ".tmp";
        int listed = 0, ready = 0, skipped = 0, failed = 0;

        using (var stream = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
        using (var json = new Utf8JsonWriter(stream))
        {
            foreach (var path in Enumerate(root))
            {
                var name = Path.GetFileName(path);
                if (name.StartsWith("~$", StringComparison.Ordinal)) continue;            // Office lock files
                var ext = Path.GetExtension(name).TrimStart('.').ToLowerInvariant();
                bool supported = TextExtractor.IsSupported(ext), legacy = TextExtractor.IsLegacy(ext);
                if (!supported && !legacy) continue;

                long size = 0; DateTime? modified = null;
                try { var fi = new FileInfo(path); size = fi.Length; modified = fi.LastWriteTimeUtc; } catch { /* listed with what we know */ }

                string status, text = "", error = "";
                int words = 0;
                if (legacy) { status = "skipped"; error = "Older file format (." + ext + ") is not supported yet."; }
                else if (size > (long)o.MaxFileMb * 1024 * 1024) { status = "skipped"; error = $"File is larger than {o.MaxFileMb} MB."; }
                else
                {
                    var (t, w, err) = ExtractWithTimeout(path, ext, o.MaxWords, o.TimeoutSeconds);
                    if (err is not null) { status = "failed"; error = err; }
                    else if (w == 0) { status = "skipped"; error = "No readable text (empty, or a scan or picture)."; }
                    else { status = "pending"; text = t!; words = w; }
                }

                if (status == "pending") ready++; else if (status == "skipped") skipped++; else failed++;
                listed++;

                json.Reset(stream);
                json.WriteStartObject();
                json.WriteString("path", path);
                json.WriteString("name", name);
                json.WriteString("ext", ext);
                json.WriteString("folder", root);
                json.WriteNumber("size_bytes", size);
                if (modified is { } m) json.WriteString("modified", m.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")); else json.WriteNull("modified");
                json.WriteNumber("words", words);
                json.WriteString("text", text);
                json.WriteString("status", status);
                if (error.Length > 0) json.WriteString("error", error); else json.WriteNull("error");
                json.WriteEndObject();
                json.Flush();
                stream.WriteByte((byte)'\n');

                if (listed % 50 == 0) progress?.Invoke($"  {listed:N0} documents looked at ...");
            }
        }

        if (File.Exists(o.Out)) File.Delete(o.Out);
        File.Move(tmp, o.Out);
        return new ContentExtractSummary(listed, ready, skipped, failed, o.Out);
    }

    private static (string? Text, int Words, string? Error) ExtractWithTimeout(string path, string ext, int maxWords, int seconds)
    {
        var task = Task.Run(() => TextExtractor.Extract(path, ext, maxWords));
        return task.Wait(TimeSpan.FromSeconds(seconds)) ? task.Result : (null, 0, $"Reading took longer than {seconds} seconds and was stopped.");
    }

    /// <summary>All files below root, without following links and without stopping at unreadable folders.</summary>
    private static IEnumerable<string> Enumerate(string root)
    {
        var options = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = true,
            AttributesToSkip = FileAttributes.ReparsePoint,
            ReturnSpecialDirectories = false,
        };
        return Directory.EnumerateFiles(root, "*", options);
    }
}
