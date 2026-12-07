using DiskScan.Core;
using DiskScan.Core.Mft;
using Xunit;
using static FakeFs;

public class ScanRunnerMftTests
{
    private const ulong Root = 0x0005_0000_0000_0005;
    private static ulong Fr(ulong index) => (1UL << 48) | index;

    private static ScanOptions Opts(ScanMethodOption method, string[]? drives = null, string? path = null) =>
        new(drives, path, 100, "unused.json", OutputFormat.Json, method);

    // A tiny NTFS volume: C:\A\f1.txt (100), C:\A\B\f2.bin (250), C:\top.dat (5) = 355 bytes in 3 files.
    private static FakeMftVolume MftVolume()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(10), Root, "A", 0x10));
        v.Items.Add(new(Fr(20), Fr(10), "B", 0x10));
        v.Items.Add(new(Fr(30), Fr(10), "f1.txt", 0x20, 100));
        v.Items.Add(new(Fr(40), Fr(20), "f2.bin", 0x20, 250));
        v.Items.Add(new(Fr(50), Root, "top.dat", 0x20, 5));
        return v;
    }

    // The directory-walk view of "the same" drive, with a different total (600) so we can tell the methods apart.
    private static FakeFs WalkFs()
    {
        var fs = new FakeFs();
        fs.Tree[@"C:\"] = new() { File(@"C:\a.bin", 100), Dir(@"C:\data") };
        fs.Tree[@"C:\data"] = new() { File(@"C:\data\b.bin", 200), File(@"C:\data\c.bin", 300) };
        return fs;
    }

    private sealed class CountingOpener : IMftVolumeOpener
    {
        private readonly Func<IMftVolume> _open;
        public int Calls { get; private set; }
        public CountingOpener(Func<IMftVolume> open) => _open = open;
        public IMftVolume Open(string driveLetter) { Calls++; return _open(); }
    }

    private sealed class FatVolumes : IVolumeProvider
    {
        public IReadOnlyList<VolumeInfo> GetFixedVolumes() => new[] { new VolumeInfo("C:", "usb", "FAT32", 1000, 400) };
    }

    private static CountingOpener Working(FakeMftVolume? v = null) => new(() => v ?? MftVolume());
    private static CountingOpener Denied() => new(() => throw new MftAccessDeniedException("C:"));

    [Fact]
    public void Auto_uses_the_fast_mft_scan_on_an_ntfs_volume()
    {
        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(), mftOpener: Working());

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.Mft, v.Method);
        Assert.Equal(ScanStatus.Complete, v.Status);
        Assert.Equal(3, v.FileCount);
        Assert.Equal(355, v.TotalLogicalBytes);            // MFT numbers, not the walker's 600
        Assert.Equal(@"C:\A\B\f2.bin", v.TopFiles[0].Path);
    }

    [Fact]
    public void Auto_falls_back_to_the_directory_walk_when_access_is_denied_and_explains_why()
    {
        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(), mftOpener: Denied());

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.DirectoryWalk, v.Method);
        Assert.Equal(ScanStatus.Complete, v.Status);       // the fallback walk itself finished fine
        Assert.Equal(600, v.TotalLogicalBytes);
        Assert.Contains(v.Warnings, w => w.Message.Contains("Administrator") && w.Message.Contains("directory walk"));
    }

    [Fact]
    public void Forced_mft_does_not_fall_back_it_fails_with_the_reason()
    {
        var r = ScanRunner.Run(Opts(ScanMethodOption.Mft, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(), mftOpener: Denied());

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanStatus.Failed, v.Status);
        Assert.Equal(ScanMethod.Mft, v.Method);
        Assert.Contains("Administrator", Assert.Single(v.Errors));
        Assert.Equal(ScanStatus.Failed, r.Status);
    }

    [Fact]
    public void Forced_walk_never_touches_the_mft()
    {
        var opener = Working();

        var r = ScanRunner.Run(Opts(ScanMethodOption.Walk, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(), mftOpener: opener);

        Assert.Equal(0, opener.Calls);
        Assert.Equal(ScanMethod.DirectoryWalk, r.Volumes[0].Method);
    }

    [Fact]
    public void Folder_scans_always_use_the_walker_even_in_auto_mode()
    {
        var opener = Working();

        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, path: @"C:\data"), new FakeVolumes("C:"), WalkFs(), mftOpener: opener);

        Assert.Equal(0, opener.Calls);
        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.DirectoryWalk, v.Method);
        Assert.Equal(500, v.TotalLogicalBytes);
    }

    [Fact]
    public void Non_ntfs_volume_uses_the_walker_quietly_in_auto_mode()
    {
        var opener = Working();

        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FatVolumes(), WalkFs(), mftOpener: opener);

        Assert.Equal(0, opener.Calls);
        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.DirectoryWalk, v.Method);
        Assert.Empty(v.Warnings);                          // nothing to apologise for
    }

    [Fact]
    public void Forced_mft_on_a_non_ntfs_volume_fails_clearly()
    {
        var r = ScanRunner.Run(Opts(ScanMethodOption.Mft, new[] { "C:" }), new FatVolumes(), WalkFs(), mftOpener: Working());

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanStatus.Failed, v.Status);
        Assert.Contains("not NTFS", Assert.Single(v.Errors));
    }

    [Fact]
    public void Auto_falls_back_when_the_mft_scan_returns_no_records()
    {
        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(),
            mftOpener: Working(new FakeMftVolume()));      // volume with no records

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.DirectoryWalk, v.Method);
        Assert.Contains(v.Warnings, w => w.Message.Contains("no usable data"));
    }

    [Fact]
    public void A_partial_mft_scan_is_reported_as_partial_not_hidden_by_a_fallback()
    {
        var volume = MftVolume();
        volume.Items.Add(new(Fr(60), Fr(9999), "lost.txt", 0x20, 1));      // orphan

        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(), mftOpener: Working(volume));

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.Mft, v.Method);
        Assert.Equal(ScanStatus.Partial, v.Status);
        Assert.Equal(ScanStatus.Partial, r.Status);
        Assert.Contains(v.Warnings, w => w.Message.Contains("not found"));
    }

    [Fact]
    public void Unexpected_mft_exception_in_auto_mode_also_falls_back()
    {
        var opener = new CountingOpener(() => throw new InvalidOperationException("kaboom"));

        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FakeVolumes("C:"), WalkFs(), mftOpener: opener);

        var v = Assert.Single(r.Volumes);
        Assert.Equal(ScanMethod.DirectoryWalk, v.Method);
        Assert.Contains(v.Warnings, w => w.Message.Contains("kaboom"));
    }

    [Fact]
    public void No_opener_available_means_the_walker_is_used()
    {
        var r = ScanRunner.Run(Opts(ScanMethodOption.Auto, new[] { "C:" }), new FakeVolumes("C:"), WalkFs());

        Assert.Equal(ScanMethod.DirectoryWalk, r.Volumes[0].Method);
    }

    // ---- command-line parsing of --method ----

    [Fact]
    public void Method_defaults_to_auto_and_accepts_mft_and_walk()
    {
        Assert.Equal(ScanMethodOption.Auto, ArgumentParser.Parse(new[] { "scan", "--drive", "C:", "--out", "o" }).Options!.Method);
        Assert.Equal(ScanMethodOption.Mft, ArgumentParser.Parse(new[] { "scan", "--drive", "C:", "--out", "o", "--method", "MFT" }).Options!.Method);
        Assert.Equal(ScanMethodOption.Walk, ArgumentParser.Parse(new[] { "scan", "--drive", "C:", "--out", "o", "--method=walk" }).Options!.Method);
    }

    [Fact]
    public void Unknown_method_and_mft_with_path_are_rejected()
    {
        Assert.Contains("--method", ArgumentParser.Parse(new[] { "scan", "--drive", "C:", "--out", "o", "--method", "fast" }).Error);
        Assert.Contains("--path", ArgumentParser.Parse(new[] { "scan", "--path", @"D:\x", "--out", "o", "--method", "mft" }).Error);
    }
}
