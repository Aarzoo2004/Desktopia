using System.Text.Json;
using DiskScan.Core;
using DiskScan.Core.Mft;
using Xunit;

public class CatalogExclusionTests
{
    private static CatalogExclusions Only(params string[] patterns) => new(patterns);

    [Theory]
    [InlineData(@"D:\proj\node_modules\left-pad\index.js", true)]
    [InlineData(@"D:\proj\NODE_MODULES\x.js", true)]                       // case-insensitive
    [InlineData(@"D:\a\b\c\node_modules\x\y\z.js", true)]                  // any depth
    [InlineData(@"D:\proj\src\main.py", false)]
    [InlineData(@"D:\proj\node_modules.txt", false)]                       // a FILE with that name is not a folder
    [InlineData(@"D:\proj\node_modules", false)]                           // the entry named node_modules itself is not inside it
    [InlineData(@"D:\proj\my_node_modules\x.js", false)]                   // whole-segment match only
    public void Name_patterns_match_folder_names_at_any_depth(string path, bool excluded)
        => Assert.Equal(excluded, Only("node_modules").IsExcluded(path));

    [Theory]
    [InlineData(@"C:\Windows\System32\kernel32.dll", true)]
    [InlineData(@"C:\windows\notepad.exe", true)]
    [InlineData(@"C:\Users\Windows\Documents\a.docx", false)]              // anchored: only at the drive root
    [InlineData(@"D:\Windows\x.dll", true)]                                // any drive
    [InlineData(@"C:\WindowsOld\x.dll", false)]                            // whole segment
    [InlineData(@"C:\readme.txt", false)]
    public void Anchored_patterns_match_only_from_the_drive_root(string path, bool excluded)
        => Assert.Equal(excluded, Only(@"\Windows").IsExcluded(path));

    [Theory]
    [InlineData(@"C:\Users\a\AppData\Local\Temp\x.tmp", true)]
    [InlineData(@"C:\Users\a\AppData\Local\Temp\deep\y.tmp", true)]
    [InlineData(@"C:\Users\a\AppData\Local\Other\x.tmp", false)]
    [InlineData(@"C:\Users\a\AppData\Roaming\Temp\x.tmp", false)]           // the segments must follow each other
    public void Multi_segment_patterns_must_match_consecutive_folders(string path, bool excluded)
        => Assert.Equal(excluded, Only(@"AppData\Local\Temp").IsExcluded(path));

    [Theory]
    [InlineData(@"D:\Games\a.exe", true)]
    [InlineData(@"D:\Games\sub\b.exe", true)]
    [InlineData(@"D:\GamesBackup\a.exe", false)]                           // boundary: not a prefix of a longer name
    [InlineData(@"E:\Games\a.exe", false)]                                 // other drive
    [InlineData(@"d:\games\a.exe", true)]
    public void Absolute_patterns_match_that_folder_and_everything_below(string path, bool excluded)
        => Assert.Equal(excluded, Only(@"D:\Games").IsExcluded(path));

    [Fact]
    public void A_file_at_the_drive_root_is_never_excluded_by_folder_patterns()
    {
        var all = Only("node_modules", @"\Windows", @"AppData\Local\Temp", @"D:\Games");
        Assert.False(all.IsExcluded(@"C:\pagefile.sys"));
        Assert.False(all.IsExcluded(@"D:\bootTel.dat"));
    }

    [Fact]
    public void Empty_and_blank_patterns_are_ignored_and_several_patterns_combine()
    {
        var ex = Only("", "   ", ".git", "dist");

        Assert.Equal(new[] { ".git", "dist" }, ex.Patterns);
        Assert.True(ex.IsExcluded(@"D:\p\.git\HEAD"));
        Assert.True(ex.IsExcluded(@"D:\p\dist\a.js"));
        Assert.False(ex.IsExcluded(@"D:\p\src\a.js"));
    }

    [Theory]
    [InlineData(@"C:\Windows\System32\x.dll", true)]
    [InlineData(@"C:\Program Files\App\app.exe", true)]
    [InlineData(@"C:\Program Files (x86)\App\app.exe", true)]
    [InlineData(@"C:\ProgramData\x\y.dat", true)]
    [InlineData(@"C:\$Recycle.Bin\S-1-5\x", true)]
    [InlineData(@"C:\System Volume Information\x", true)]
    [InlineData(@"D:\proj\node_modules\x\index.js", true)]
    [InlineData(@"D:\proj\.git\objects\ab\cdef", true)]
    [InlineData(@"D:\proj\.venv\Lib\site.py", true)]
    [InlineData(@"D:\proj\src\__pycache__\a.pyc", true)]
    [InlineData(@"C:\Users\a\AppData\Local\Google\Chrome\User Data\Default\Cache\f_1", true)]
    [InlineData(@"C:\Users\a\Documents\Resume.docx", false)]
    [InlineData(@"C:\Users\a\Downloads\setup.exe", false)]
    [InlineData(@"D:\Projects\DiskScan\src\Program.cs", false)]
    [InlineData(@"D:\DCIM\Camera\20240703_104711.mp4", false)]
    public void The_default_list_skips_noise_and_keeps_personal_files(string path, bool excluded)
        => Assert.Equal(excluded, new CatalogExclusions(CatalogExclusions.Defaults).IsExcluded(path));

    [Fact]
    public void Options_decide_whether_the_defaults_apply_and_extra_patterns_always_do()
    {
        var withDefaults = CatalogExclusions.For(new CatalogOptions("x", new[] { "tmp" }, true, 0));
        var withoutDefaults = CatalogExclusions.For(new CatalogOptions("x", new[] { "tmp" }, false, 0));

        Assert.True(withDefaults.IsExcluded(@"D:\p\node_modules\a.js"));
        Assert.False(withoutDefaults.IsExcluded(@"D:\p\node_modules\a.js"));
        Assert.True(withDefaults.IsExcluded(@"D:\p\tmp\a.txt"));
        Assert.True(withoutDefaults.IsExcluded(@"D:\p\tmp\a.txt"));
    }
}

public class CatalogWriterTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "diskscan-catalog-" + Guid.NewGuid().ToString("N"));
    public CatalogWriterTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true); }

    private CatalogOptions Options(long minFolderBytes = 0, string[]? excludes = null, bool defaults = false) =>
        new(Path.Combine(_dir, "cat"), excludes ?? Array.Empty<string>(), defaults, minFolderBytes);

    private static FsEntry F(string path, long size, DateTime? modified = null) =>
        new(Path.GetFileName(path), path, false, false, size, modified);

    private static List<JsonElement> Lines(string path) =>
        System.IO.File.ReadAllLines(path).Select(l => JsonDocument.Parse(l).RootElement.Clone()).ToList();

    private static SizeAggregator Aggregate(string root, params FsEntry[] files)
    {
        var agg = new SizeAggregator(root, 10);
        foreach (var f in files) agg.Add(f);
        return agg;
    }

    [Fact]
    public void Files_are_written_one_json_object_per_line_with_the_agreed_fields()
    {
        var when = new DateTime(2026, 3, 4, 5, 6, 7, DateTimeKind.Utc);
        var a = F(@"C:\Users\a\Docs\Report.Final.PDF", 1234, when);
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:");
        w.Add(a);
        w.Add(F(@"C:\Users\a\Docs\README", 5));
        w.EndVolume(Aggregate(@"C:\", a), ScanStatus.Complete);
        var info = w.Complete();

        var rows = Lines(info.FilesPath);
        Assert.Equal(2, rows.Count);
        Assert.Equal("C:", rows[0].GetProperty("drive").GetString());
        Assert.Equal(@"C:\Users\a\Docs\Report.Final.PDF", rows[0].GetProperty("path").GetString());
        Assert.Equal("Report.Final.PDF", rows[0].GetProperty("name").GetString());
        Assert.Equal("pdf", rows[0].GetProperty("ext").GetString());            // lower-case, no dot
        Assert.Equal(1234, rows[0].GetProperty("size_bytes").GetInt64());
        Assert.Equal("2026-03-04T05:06:07Z", rows[0].GetProperty("modified").GetString());
        Assert.Equal(JsonValueKind.Null, rows[1].GetProperty("modified").ValueKind);
        Assert.Equal("", rows[1].GetProperty("ext").GetString());
        Assert.Equal(JsonValueKind.Null, rows[0].GetProperty("created").ValueKind);    // not known for this entry
        Assert.Equal(JsonValueKind.Null, rows[1].GetProperty("accessed").ValueKind);
    }

    [Fact]
    public void Created_and_accessed_times_are_written_when_known()
    {
        var f = F(@"C:\Docs\a.txt", 1, new DateTime(2026, 3, 4, 5, 6, 7, DateTimeKind.Utc))
            with { CreatedUtc = new DateTime(2025, 1, 2, 3, 4, 5, DateTimeKind.Utc), AccessedUtc = new DateTime(2026, 6, 7, 8, 9, 10, DateTimeKind.Utc) };
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:");
        w.Add(f);
        w.EndVolume(Aggregate(@"C:\", f), ScanStatus.Complete);
        var info = w.Complete();

        var row = Lines(info.FilesPath).Single();
        Assert.Equal("2025-01-02T03:04:05Z", row.GetProperty("created").GetString());
        Assert.Equal("2026-06-07T08:09:10Z", row.GetProperty("accessed").GetString());
    }

    [Theory]
    [InlineData("archive.tar.gz", "gz")]
    [InlineData("Photo.JPG", "jpg")]
    [InlineData("README", "")]
    [InlineData(".gitignore", "")]
    [InlineData("trailing.", "")]
    [InlineData("a.b.c.TXT", "txt")]
    [InlineData("", "")]
    public void Extension_rules(string name, string expected) => Assert.Equal(expected, CatalogWriter.Extension(name));

    [Fact]
    public void Hostile_names_still_give_valid_single_line_json()
    {
        var nasty = F("C:\\x\\say \"hi\", back\\slash \u00e9 \u65e5\u672c\nnewline & <tag>.txt", 1);
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:");
        w.Add(nasty);
        w.EndVolume(Aggregate(@"C:\", nasty), ScanStatus.Complete);
        var info = w.Complete();

        var raw = System.IO.File.ReadAllLines(info.FilesPath);
        Assert.Single(raw);                                                      // the newline did not split the record
        Assert.Equal(nasty.FullPath, JsonDocument.Parse(raw[0]).RootElement.GetProperty("path").GetString());
    }

    [Fact]
    public void Folders_and_reparse_points_are_not_listed_as_files()
    {
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:");
        w.Add(new FsEntry("dir", @"C:\dir", true, false, 0, null));
        w.Add(new FsEntry("junction", @"C:\junction", true, true, 0, null));
        w.Add(new FsEntry("link.bin", @"C:\link.bin", false, true, 0, null));
        w.Add(F(@"C:\real.txt", 9));
        w.EndVolume(Aggregate(@"C:\", F(@"C:\real.txt", 9)), ScanStatus.Complete);
        var info = w.Complete();

        Assert.Equal(@"C:\real.txt", Assert.Single(Lines(info.FilesPath)).GetProperty("path").GetString());
        Assert.Equal(1, info.FileRows);
    }

    [Fact]
    public void Excluded_files_are_counted_not_listed_and_still_count_in_folder_totals()
    {
        var keep = F(@"D:\proj\src\a.py", 100);
        var skip1 = F(@"D:\proj\node_modules\x\i.js", 5_000);
        var skip2 = F(@"D:\proj\.git\objects\ab\cd", 7_000);
        using var w = new CatalogWriter(Options(excludes: new[] { "node_modules", ".git" }));
        w.BeginVolume("D:");
        foreach (var f in new[] { keep, skip1, skip2 }) w.Add(f);
        w.EndVolume(Aggregate(@"D:\", keep, skip1, skip2), ScanStatus.Complete);
        var info = w.Complete();

        Assert.Equal(@"D:\proj\src\a.py", Assert.Single(Lines(info.FilesPath)).GetProperty("path").GetString());
        Assert.Equal(1, info.FileRows);
        Assert.Equal(2, info.ExcludedRows);
        Assert.Equal(12_000, info.ExcludedBytes);

        var folders = Lines(info.FoldersPath).ToDictionary(r => r.GetProperty("path").GetString()!);
        Assert.Equal(12_100, folders[@"D:\proj"].GetProperty("bytes").GetInt64());            // includes the excluded files
        Assert.Equal(5_000, folders[@"D:\proj\node_modules\x"].GetProperty("bytes").GetInt64());
    }

    [Fact]
    public void Folder_rows_include_the_root_and_respect_the_minimum_size()
    {
        var big = F(@"C:\data\big.bin", 5 * 1024 * 1024);
        var small = F(@"C:\tiny\t.txt", 10);
        using var w = new CatalogWriter(Options(minFolderBytes: 1024 * 1024));
        w.BeginVolume("C:");
        w.Add(big); w.Add(small);
        w.EndVolume(Aggregate(@"C:\", big, small), ScanStatus.Complete);
        var info = w.Complete();

        var folders = Lines(info.FoldersPath);
        var paths = folders.Select(r => r.GetProperty("path").GetString()).OrderBy(p => p).ToArray();
        Assert.Equal(new[] { @"C:\", @"C:\data" }, paths);                                    // C:\tiny is below 1 MB
        var data = folders.Single(r => r.GetProperty("path").GetString() == @"C:\data");
        Assert.Equal("data", data.GetProperty("name").GetString());
        Assert.Equal(1, data.GetProperty("files").GetInt64());
        Assert.Equal(2, info.Volumes.Single().FolderRows);
    }

    [Fact]
    public void An_abandoned_volume_is_rolled_back_so_nothing_is_listed_twice()
    {
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:");
        w.Add(F(@"C:\first-attempt-1.txt", 1));
        w.Add(F(@"C:\first-attempt-2.txt", 2));
        w.AbortVolume();                                                                       // e.g. the fast scan failed midway
        var second = F(@"C:\second-attempt.txt", 3);
        w.BeginVolume("C:");
        w.Add(second);
        w.EndVolume(Aggregate(@"C:\", second), ScanStatus.Complete);
        var info = w.Complete();

        Assert.Equal(@"C:\second-attempt.txt", Assert.Single(Lines(info.FilesPath)).GetProperty("path").GetString());
        Assert.Equal(1, info.FileRows);
    }

    [Fact]
    public void A_failed_volume_contributes_nothing_but_other_volumes_survive()
    {
        var d = F(@"D:\ok.txt", 4);
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:");
        w.Add(F(@"C:\half.txt", 1));
        w.EndVolume(Aggregate(@"C:\"), ScanStatus.Failed);
        w.BeginVolume("D:");
        w.Add(d);
        w.EndVolume(Aggregate(@"D:\", d), ScanStatus.Partial);
        var info = w.Complete();

        Assert.Equal(@"D:\ok.txt", Assert.Single(Lines(info.FilesPath)).GetProperty("path").GetString());
        var volume = Assert.Single(info.Volumes);
        Assert.Equal("D:", volume.Drive);
        Assert.Equal(ScanStatus.Partial, volume.Status);
    }

    [Fact]
    public void Several_volumes_are_appended_and_tagged_with_their_drive()
    {
        var c = F(@"C:\c.txt", 1); var d = F(@"D:\d.txt", 2);
        using var w = new CatalogWriter(Options());
        w.BeginVolume("C:"); w.Add(c); w.EndVolume(Aggregate(@"C:\", c), ScanStatus.Complete);
        w.BeginVolume("D:"); w.Add(d); w.EndVolume(Aggregate(@"D:\", d), ScanStatus.Complete);
        var info = w.Complete();

        Assert.Equal(new[] { "C:", "D:" }, Lines(info.FilesPath).Select(r => r.GetProperty("drive").GetString()).ToArray());
        Assert.Equal(2, info.FileRows);
        Assert.Equal(2, info.Volumes.Count);
    }

    [Fact]
    public void Complete_moves_the_files_into_place_and_leaves_no_temp_files()
    {
        using (var w = new CatalogWriter(Options()))
        {
            w.BeginVolume("C:");
            w.EndVolume(Aggregate(@"C:\"), ScanStatus.Complete);
            Assert.True(System.IO.File.Exists(Path.Combine(_dir, "cat.files.ndjson.tmp")));   // not final until complete
            Assert.False(System.IO.File.Exists(Path.Combine(_dir, "cat.files.ndjson")));
            w.Complete();
        }

        Assert.True(System.IO.File.Exists(Path.Combine(_dir, "cat.files.ndjson")));
        Assert.True(System.IO.File.Exists(Path.Combine(_dir, "cat.folders.ndjson")));
        Assert.Empty(Directory.GetFiles(_dir, "*.tmp"));
    }

    [Fact]
    public void A_run_that_never_completes_leaves_neither_a_catalog_nor_temp_files()
    {
        using (var w = new CatalogWriter(Options()))
        {
            w.BeginVolume("C:");
            w.Add(F(@"C:\a.txt", 1));
        }                                                                                      // disposed without Complete()

        Assert.Empty(Directory.GetFiles(_dir));
    }

    [Fact]
    public void An_existing_catalog_is_replaced_atomically_by_the_new_one()
    {
        var path = Path.Combine(_dir, "cat.files.ndjson");
        System.IO.File.WriteAllText(path, "OLD\n");
        var f = F(@"C:\new.txt", 1);
        using (var w = new CatalogWriter(Options()))
        {
            w.BeginVolume("C:"); w.Add(f); w.EndVolume(Aggregate(@"C:\", f), ScanStatus.Complete);
            Assert.Equal("OLD\n", System.IO.File.ReadAllText(path));                           // untouched until Complete
            w.Complete();
        }

        Assert.DoesNotContain("OLD", System.IO.File.ReadAllText(path));
    }

    [Fact]
    public void A_folder_in_place_of_the_output_file_is_refused()
    {
        Directory.CreateDirectory(Path.Combine(_dir, "cat.files.ndjson"));

        Assert.Throws<IOException>(() => new CatalogWriter(Options()));
    }

    [Fact]
    public void All_folders_filters_by_minimum_size()
    {
        var agg = Aggregate(@"C:\", F(@"C:\a\x.bin", 100), F(@"C:\b\y.bin", 5));

        Assert.Equal(3, agg.AllFolders(0).Count());                                            // C:\, C:\a, C:\b
        Assert.Equal(new[] { @"C:\", @"C:\a" }, agg.AllFolders(50).Select(f => f.Path).OrderBy(p => p).ToArray());
    }
}

public class CatalogCommandLineTests
{
    private static ScanOptions Ok(params string[] args)
    {
        var r = ArgumentParser.Parse(args);
        Assert.Null(r.Error);
        return r.Options!;
    }

    private static string Err(params string[] args)
    {
        var r = ArgumentParser.Parse(args);
        Assert.Null(r.Options);
        return Assert.IsType<string>(r.Error);
    }

    [Fact]
    public void No_catalog_options_means_no_catalog()
        => Assert.Null(Ok("scan", "--drive", "C:", "--out", "r.json").Catalog);

    [Fact]
    public void Catalog_with_defaults_and_one_megabyte_folders()
    {
        var c = Ok("scan", "--drive", "C:", "--out", "r.json", "--catalog", @"D:\out\cat").Catalog!;

        Assert.Equal(@"D:\out\cat", c.BasePath);
        Assert.Equal(@"D:\out\cat.files.ndjson", c.FilesPath);
        Assert.Equal(@"D:\out\cat.folders.ndjson", c.FoldersPath);
        Assert.True(c.UseDefaultExcludes);
        Assert.Equal(1024 * 1024, c.MinFolderBytes);
        Assert.Empty(c.ExtraExcludes);
    }

    [Fact]
    public void All_catalog_options_are_read()
    {
        var c = Ok("scan", "--drive", "C:", "--out", "r", "--catalog", "cat", "--catalog-defaults", "OFF",
            "--catalog-min-folder-mb", "50", "--catalog-exclude", @"node_modules|D:\Games | AppData\Local\Temp").Catalog!;

        Assert.False(c.UseDefaultExcludes);
        Assert.Equal(50L * 1024 * 1024, c.MinFolderBytes);
        Assert.Equal(new[] { "node_modules", @"D:\Games", @"AppData\Local\Temp" }, c.ExtraExcludes);
    }

    [Fact]
    public void Zero_means_list_every_folder() => Assert.Equal(0, Ok("scan", "--drive", "C:", "--out", "r", "--catalog", "c", "--catalog-min-folder-mb", "0").Catalog!.MinFolderBytes);

    [Fact]
    public void Catalog_settings_without_catalog_are_rejected()
    {
        Assert.Contains("--catalog", Err("scan", "--drive", "C:", "--out", "r", "--catalog-exclude", "x"));
        Assert.Contains("--catalog", Err("scan", "--drive", "C:", "--out", "r", "--catalog-defaults", "on"));
        Assert.Contains("--catalog", Err("scan", "--drive", "C:", "--out", "r", "--catalog-min-folder-mb", "5"));
    }

    [Theory]
    [InlineData("--catalog", @"D:\folder\")]
    [InlineData("--catalog-defaults", "maybe")]
    [InlineData("--catalog-min-folder-mb", "-1")]
    [InlineData("--catalog-min-folder-mb", "lots")]
    [InlineData("--catalog-exclude", "bad\"quote")]
    public void Bad_catalog_values_are_rejected(string option, string value)
    {
        var args = new List<string> { "scan", "--drive", "C:", "--out", "r", "--catalog", "cat" };
        if (option == "--catalog") args = new List<string> { "scan", "--drive", "C:", "--out", "r" };
        args.Add(option); args.Add(value);

        Assert.NotNull(ArgumentParser.Parse(args.ToArray()).Error);
    }
}

public class CatalogScanTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "diskscan-catalog-run-" + Guid.NewGuid().ToString("N"));
    public CatalogScanTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true); }

    private ScanOptions Opts(string[]? drives = null, string? path = null, ScanMethodOption method = ScanMethodOption.Walk,
                             long minFolder = 0, bool defaults = true, string[]? extra = null) =>
        new(drives, path, 100, "unused.json", OutputFormat.Json, method,
            new CatalogOptions(Path.Combine(_dir, "cat"), extra ?? Array.Empty<string>(), defaults, minFolder));

    private static FakeFs Tree()
    {
        var fs = new FakeFs();
        fs.Tree[@"C:\"] = new()
        {
            FakeFs.File(@"C:\a.bin", 100), FakeFs.Dir(@"C:\data"), FakeFs.Dir(@"C:\node_modules"), FakeFs.Dir(@"C:\Windows"),
        };
        fs.Tree[@"C:\data"] = new() { FakeFs.File(@"C:\data\b.bin", 200) };
        fs.Tree[@"C:\node_modules"] = new() { FakeFs.File(@"C:\node_modules\x.js", 5) };
        fs.Tree[@"C:\Windows"] = new() { FakeFs.File(@"C:\Windows\sys.dll", 900) };
        return fs;
    }

    private static List<JsonElement> Lines(string path) =>
        System.IO.File.ReadAllLines(path).Select(l => JsonDocument.Parse(l).RootElement.Clone()).ToList();

    [Fact]
    public void A_scan_with_a_catalog_lists_files_skips_excluded_folders_and_reports_the_counts()
    {
        var report = ScanRunner.Run(Opts(new[] { "C:" }), new FakeVolumes("C:"), Tree());

        var c = report.Catalog!;
        var paths = Lines(c.FilesPath).Select(r => r.GetProperty("path").GetString()).OrderBy(p => p).ToArray();
        Assert.Equal(new[] { @"C:\a.bin", @"C:\data\b.bin" }, paths);
        Assert.Equal(2, c.FileRows);
        Assert.Equal(2, c.ExcludedRows);                    // sys.dll in Windows, x.js in node_modules
        Assert.Equal(905, c.ExcludedBytes);
        Assert.Equal(1205, report.Volumes[0].TotalLogicalBytes);      // the report still counts every byte
        var root = Lines(c.FoldersPath).Single(r => r.GetProperty("path").GetString() == @"C:\");
        Assert.Equal(1205, root.GetProperty("bytes").GetInt64());
        Assert.Contains(report.Notes, n => n.Contains("catalog", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void Turning_the_defaults_off_lists_everything()
    {
        var report = ScanRunner.Run(Opts(new[] { "C:" }, defaults: false), new FakeVolumes("C:"), Tree());

        Assert.Equal(4, report.Catalog!.FileRows);
        Assert.Equal(0, report.Catalog.ExcludedRows);
    }

    [Fact]
    public void No_catalog_option_means_no_catalog_files_and_no_catalog_in_the_report()
    {
        var plain = new ScanOptions(new[] { "C:" }, null, 100, "u.json", OutputFormat.Json, ScanMethodOption.Walk);

        var report = ScanRunner.Run(plain, new FakeVolumes("C:"), Tree());

        Assert.Null(report.Catalog);
        Assert.Empty(Directory.GetFiles(_dir));
        Assert.DoesNotContain(report.Notes, n => n.Contains("catalog", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void The_catalog_summary_appears_in_the_json_report()
    {
        var report = ScanRunner.Run(Opts(new[] { "C:" }), new FakeVolumes("C:"), Tree());

        using var doc = JsonDocument.Parse(ReportWriter.ToJson(report));
        var catalog = doc.RootElement.GetProperty("catalog");
        Assert.Equal(2, catalog.GetProperty("fileRows").GetInt64());
        Assert.EndsWith("cat.files.ndjson", catalog.GetProperty("filesPath").GetString());
        Assert.Equal("complete", catalog.GetProperty("volumes")[0].GetProperty("status").GetString());
    }

    [Fact]
    public void A_failed_volume_adds_no_rows_while_the_other_volume_is_cataloged()
    {
        var fs = Tree();
        fs.Tree[@"D:\"] = new() { FakeFs.File(@"D:\d.txt", 7) };
        fs.Denied.Add(@"C:\");

        var report = ScanRunner.Run(Opts(new[] { "C:", "D:" }), new FakeVolumes("C:", "D:"), fs);

        Assert.Equal(@"D:\d.txt", Assert.Single(Lines(report.Catalog!.FilesPath)).GetProperty("path").GetString());
        Assert.Equal("D:", Assert.Single(report.Catalog.Volumes).Drive);
    }

    [Fact]
    public void Fast_scan_that_falls_back_to_the_walk_lists_each_file_exactly_once()
    {
        var mft = new FakeMftVolume { ThrowOnRead = new MftAccessDeniedException("C:") };   // no admin rights

        var report = ScanRunner.Run(Opts(new[] { "C:" }, method: ScanMethodOption.Auto), new FakeVolumes("C:"), Tree(),
            mftOpener: new FakeMftOpener(mft));

        Assert.Equal(ScanMethod.DirectoryWalk, report.Volumes[0].Method);
        var paths = Lines(report.Catalog!.FilesPath).Select(r => r.GetProperty("path").GetString()).OrderBy(p => p).ToArray();
        Assert.Equal(new[] { @"C:\a.bin", @"C:\data\b.bin" }, paths);
    }

    [Fact]
    public void The_fast_scan_feeds_the_catalog_too()
    {
        const ulong root = 0x0005_0000_0000_0005;
        var mft = new FakeMftVolume();
        mft.Items.Add(new(0x0001_0000_0000_000A, root, "data", 0x10));
        mft.Items.Add(new(0x0001_0000_0000_001E, 0x0001_0000_0000_000A, "report.docx", 0x20, 4096));
        mft.Items.Add(new(0x0001_0000_0000_0028, root, "node_modules", 0x10));
        mft.Items.Add(new(0x0001_0000_0000_0032, 0x0001_0000_0000_0028, "x.js", 0x20, 10));

        var report = ScanRunner.Run(Opts(new[] { "C:" }, method: ScanMethodOption.Auto), new FakeVolumes("C:"), Tree(),
            mftOpener: new FakeMftOpener(mft));

        Assert.Equal(ScanMethod.Mft, report.Volumes[0].Method);
        var row = Assert.Single(Lines(report.Catalog!.FilesPath));
        Assert.Equal(@"C:\data\report.docx", row.GetProperty("path").GetString());
        Assert.Equal(4096, row.GetProperty("size_bytes").GetInt64());
        Assert.Equal(1, report.Catalog.ExcludedRows);
    }

    [Fact]
    public void A_folder_scan_catalogs_only_that_folder()
    {
        var report = ScanRunner.Run(Opts(path: @"C:\data"), new FakeVolumes("C:"), Tree());

        Assert.Equal(@"C:\data\b.bin", Assert.Single(Lines(report.Catalog!.FilesPath)).GetProperty("path").GetString());
    }
}
