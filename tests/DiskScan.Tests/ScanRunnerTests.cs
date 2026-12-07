using DiskScan.Core;
using Xunit;
using static FakeFs;

public class ScanRunnerTests
{
    private static ScanOptions Opts(string[]? drives = null, string? path = null, int top = 100) =>
        new(drives, path, top, "unused.json", OutputFormat.Json);

    private static FakeFs SampleFs()
    {
        var fs = new FakeFs();
        fs.Tree[@"C:\"] = new() { File(@"C:\a.bin", 100), Dir(@"C:\data") };
        fs.Tree[@"C:\data"] = new() { File(@"C:\data\b.bin", 200), File(@"C:\data\c.bin", 300) };
        fs.Tree[@"D:\"] = new() { File(@"D:\d.bin", 50) };
        return fs;
    }

    [Fact]
    public void Default_drives_scan_present_ones_and_skip_the_missing_E()
    {
        var r = ScanRunner.Run(Opts(), new FakeVolumes("C:", "D:"), SampleFs());

        Assert.Equal(2, r.Volumes.Count);
        Assert.Equal(ScanStatus.Complete, r.Status);          // defaults: a missing E: is not a problem
        Assert.Equal("E:", Assert.Single(r.SkippedDrives).Requested);
        Assert.Equal(600, r.Volumes[0].TotalLogicalBytes);
        Assert.Equal(ScanMethod.DirectoryWalk, r.Volumes[0].Method);
        Assert.Equal("NTFS", r.Volumes[0].FileSystem);
    }

    [Fact]
    public void Explicitly_requested_missing_drive_makes_the_report_partial()
    {
        var r = ScanRunner.Run(Opts(new[] { "C:", "E:" }), new FakeVolumes("C:", "D:"), SampleFs());

        Assert.Single(r.Volumes);
        Assert.Single(r.SkippedDrives);
        Assert.Equal(ScanStatus.Partial, r.Status);
    }

    [Fact]
    public void Inaccessible_folder_makes_that_volume_and_the_report_partial_with_a_warning()
    {
        var fs = SampleFs();
        fs.Denied.Add(@"C:\data");

        var r = ScanRunner.Run(Opts(new[] { "C:" }), new FakeVolumes("C:"), fs);

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanStatus.Partial, v.Status);
        Assert.Equal(ScanStatus.Partial, r.Status);
        Assert.Equal(1, v.WarningCount);
        Assert.Equal(@"C:\data", Assert.Single(v.Warnings).Path);
        Assert.Equal(100, v.TotalLogicalBytes);               // only what could be read is counted
    }

    [Fact]
    public void Unreadable_drive_root_is_failed_and_overall_failed_when_nothing_else_scanned()
    {
        var fs = SampleFs();
        fs.Denied.Add(@"C:\");

        var r = ScanRunner.Run(Opts(new[] { "C:" }), new FakeVolumes("C:"), fs);

        Assert.Equal(ScanStatus.Failed, r.Volumes[0].Status);
        Assert.Equal(ScanStatus.Failed, r.Status);
    }

    [Fact]
    public void No_matching_drives_gives_a_failed_report_not_a_crash()
    {
        var r = ScanRunner.Run(Opts(new[] { "Z:" }), new FakeVolumes("C:"), SampleFs());

        Assert.Empty(r.Volumes);
        Assert.Equal(ScanStatus.Failed, r.Status);
        Assert.Single(r.SkippedDrives);
    }

    [Fact]
    public void One_failed_volume_does_not_lose_the_other_volumes()
    {
        var fs = SampleFs();
        fs.Denied.Add(@"C:\");

        var r = ScanRunner.Run(Opts(new[] { "C:", "D:" }), new FakeVolumes("C:", "D:"), fs);

        Assert.Equal(ScanStatus.Failed, r.Volumes[0].Status);
        Assert.Equal(ScanStatus.Complete, r.Volumes[1].Status);
        Assert.Equal(ScanStatus.Partial, r.Status);
    }

    [Fact]
    public void Unexpected_exception_on_one_volume_is_recorded_as_an_error_not_thrown()
    {
        var fs = SampleFs();
        fs.Boom.Add(@"C:\");

        var r = ScanRunner.Run(Opts(new[] { "C:", "D:" }), new FakeVolumes("C:", "D:"), fs);

        var failed = r.Volumes[0];
        Assert.Equal(ScanStatus.Failed, failed.Status);
        Assert.Contains("unexpected failure", Assert.Single(failed.Errors));
        Assert.Equal(ScanStatus.Complete, r.Volumes[1].Status);
    }

    [Fact]
    public void Path_scan_walks_only_that_folder_on_a_mounted_drive()
    {
        var r = ScanRunner.Run(Opts(path: @"C:\data"), new FakeVolumes("C:"), SampleFs());

        var v = Assert.Single(r.Volumes);
        Assert.Equal(@"C:\data", v.ScanRoot);
        Assert.Equal("C:", v.Drive);
        Assert.Equal(500, v.TotalLogicalBytes);
        Assert.Equal(ScanStatus.Complete, r.Status);
    }

    [Fact]
    public void Path_on_an_unmounted_drive_is_skipped_and_the_report_failed()
    {
        var r = ScanRunner.Run(Opts(path: @"Z:\stuff"), new FakeVolumes("C:"), SampleFs());

        Assert.Empty(r.Volumes);
        Assert.Equal(ScanStatus.Failed, r.Status);
        Assert.Contains("not a mounted", Assert.Single(r.SkippedDrives).Reason);
    }

    [Fact]
    public void Network_paths_are_rejected()
    {
        var r = ScanRunner.Run(Opts(path: @"\\server\share\folder"), new FakeVolumes("C:"), SampleFs());

        Assert.Empty(r.Volumes);
        Assert.Contains("local drive", Assert.Single(r.SkippedDrives).Reason);
    }

    [Fact]
    public void Top_option_limits_the_lists_but_not_the_totals()
    {
        var r = ScanRunner.Run(Opts(new[] { "C:" }, top: 2), new FakeVolumes("C:"), SampleFs());

        var v = r.Volumes[0];
        Assert.Equal(2, v.TopFiles.Count);
        Assert.Equal(@"C:\data\c.bin", v.TopFiles[0].Path);
        Assert.Equal(3, v.FileCount);
    }

    [Fact]
    public void Report_records_machine_name_times_and_notes()
    {
        var t = new DateTime(2026, 5, 5, 12, 0, 0, DateTimeKind.Utc);
        var r = ScanRunner.Run(Opts(new[] { "C:" }), new FakeVolumes("C:"), SampleFs(), () => t, "TESTPC");

        Assert.Equal("TESTPC", r.MachineName);
        Assert.Equal(t, r.ScanStartedUtc);
        Assert.Equal("1.0", r.SchemaVersion);
        Assert.Contains(r.Notes, n => n.Contains("not allocated disk space"));
    }
}
