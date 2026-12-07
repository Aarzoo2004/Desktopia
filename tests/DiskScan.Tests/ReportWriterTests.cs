using System.Text.Json;
using DiskScan.Core;
using Xunit;

public class ReportWriterTests
{
    private static ScanReport Sample()
    {
        var vol = new VolumeReport(
            "C:", @"C:\", "Windows", "NTFS", 1000, 400,
            ScanMethod.DirectoryWalk, ScanStatus.Partial,
            3, 2, 0, 600, 0,
            new[] { new FileItem(@"C:\big, \""odd"".bin", 500, new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc)) },
            new[] { new FolderItem(@"C:\data", 550, 2) },
            1, new[] { new ScanWarning(@"C:\locked", "denied") }, Array.Empty<string>());

        return new ScanReport(
            ReportWriter.SchemaVersion, "TESTPC",
            new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc), new DateTime(2026, 1, 1, 0, 0, 9, DateTimeKind.Utc),
            ScanStatus.Partial, new[] { "a note" }, new[] { vol },
            new[] { new SkippedDrive("E:", "not mounted") });
    }

    [Fact]
    public void Json_has_schema_version_enums_as_snake_case_and_all_main_fields()
    {
        using var doc = JsonDocument.Parse(ReportWriter.ToJson(Sample()));
        var root = doc.RootElement;

        Assert.Equal("1.0", root.GetProperty("schemaVersion").GetString());
        Assert.Equal("TESTPC", root.GetProperty("machineName").GetString());
        Assert.Equal("partial", root.GetProperty("status").GetString());
        Assert.True(root.TryGetProperty("scanStartedUtc", out _));
        Assert.True(root.TryGetProperty("scanEndedUtc", out _));

        var v = root.GetProperty("volumes")[0];
        Assert.Equal("directory_walk", v.GetProperty("method").GetString());
        Assert.Equal("partial", v.GetProperty("status").GetString());
        Assert.Equal("NTFS", v.GetProperty("fileSystem").GetString());
        Assert.Equal(1000, v.GetProperty("capacityBytes").GetInt64());
        Assert.Equal(400, v.GetProperty("freeBytes").GetInt64());
        Assert.Equal(3, v.GetProperty("fileCount").GetInt64());
        Assert.Equal(600, v.GetProperty("totalLogicalBytes").GetInt64());
        Assert.Equal(1, v.GetProperty("topFiles").GetArrayLength());
        Assert.Equal(1, v.GetProperty("topFolders").GetArrayLength());
        Assert.Equal(1, v.GetProperty("warnings").GetArrayLength());

        Assert.Equal("E:", root.GetProperty("skippedDrives")[0].GetProperty("requested").GetString());
    }

    [Fact]
    public void Csv_has_header_and_quotes_commas_and_quotes_in_paths()
    {
        var csv = ReportWriter.ToCsv(Sample());
        var lines = csv.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);

        Assert.Equal("type,drive,status,method,path,bytes,fileCount,lastWriteUtc", lines[0]);
        Assert.Contains(lines, l => l.StartsWith("volume,C:,partial,directory_walk,C:\\,600,3,"));
        Assert.Contains(lines, l => l.StartsWith("folder,C:,partial,directory_walk,C:\\data,550,2,"));
        // path  C:\big, \"odd".bin  ->  "C:\big, \""odd"".bin"
        Assert.Contains(lines, l => l.Contains("\"C:\\big, \\\"\"odd\"\".bin\",500,,2026-01-02T03:04:05Z"));
    }

    [Fact]
    public void Csv_helper_leaves_plain_text_alone_and_quotes_special_text()
    {
        Assert.Equal("plain", ReportWriter.Csv("plain"));
        Assert.Equal("\"a,b\"", ReportWriter.Csv("a,b"));
        Assert.Equal("\"say \"\"hi\"\"\"", ReportWriter.Csv("say \"hi\""));
    }

    [Fact]
    public void WriteAtomic_creates_folders_writes_the_file_and_leaves_no_temp_file()
    {
        var dir = Path.Combine(Path.GetTempPath(), "diskscan-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var target = Path.Combine(dir, "nested", "report.json");
            var written = ReportWriter.WriteAtomic("{\"ok\":true}", target);

            Assert.Equal(Path.GetFullPath(target), written);
            Assert.Equal("{\"ok\":true}", System.IO.File.ReadAllText(target));
            Assert.False(System.IO.File.Exists(target + ".tmp"));

            ReportWriter.WriteAtomic("{\"ok\":false}", target);   // overwrite works
            Assert.Equal("{\"ok\":false}", System.IO.File.ReadAllText(target));
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void WriteAtomic_refuses_an_existing_folder_as_the_output_path()
    {
        var dir = Path.Combine(Path.GetTempPath(), "diskscan-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(dir);
            Assert.Throws<IOException>(() => ReportWriter.WriteAtomic("x", dir));
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
    }
}
