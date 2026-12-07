using DiskScan.Core;
using Xunit;

public class DirectoryWalkerTests
{
    // Fake file system: a dictionary of folder -> children. Folders in 'denied' throw on read.
    private sealed class FakeReader : IDirectoryReader
    {
        public Dictionary<string, List<FsEntry>> Tree { get; } = new();
        public HashSet<string> Denied { get; } = new();

        public IEnumerable<FsEntry> ReadChildren(string directoryPath)
        {
            if (Denied.Contains(directoryPath))
                throw new UnauthorizedAccessException("Access to the path is denied.");
            return Tree.TryGetValue(directoryPath, out var kids) ? kids : new List<FsEntry>();
        }
    }

    private static FsEntry File(string dir, string name, long size) =>
        new(name, dir + "\\" + name, false, false, size, null);

    private static FsEntry Dir(string parent, string name, bool reparse = false) =>
        new(name, parent + "\\" + name, true, reparse, 0, null);

    [Fact]
    public void Walks_nested_folders_and_counts_everything()
    {
        var fs = new FakeReader();
        fs.Tree[@"X:\r"] = new() { File(@"X:\r", "a.txt", 100), Dir(@"X:\r", "sub") };
        fs.Tree[@"X:\r\sub"] = new() { File(@"X:\r\sub", "b.bin", 250), Dir(@"X:\r\sub", "deep") };
        fs.Tree[@"X:\r\sub\deep"] = new() { File(@"X:\r\sub\deep", "c.bin", 50) };

        var seen = new List<FsEntry>();
        var s = DirectoryWalker.Walk(@"X:\r", fs, seen.Add);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(3, s.FileCount);
        Assert.Equal(2, s.DirectoryCount);
        Assert.Equal(400, s.TotalLogicalBytes);
        Assert.Empty(s.Warnings);
        Assert.Equal(5, seen.Count);
    }

    [Fact]
    public void Inaccessible_folder_becomes_warning_and_scan_is_partial()
    {
        var fs = new FakeReader();
        fs.Tree[@"X:\r"] = new() { File(@"X:\r", "ok.txt", 10), Dir(@"X:\r", "locked"), Dir(@"X:\r", "open") };
        fs.Denied.Add(@"X:\r\locked");
        fs.Tree[@"X:\r\open"] = new() { File(@"X:\r\open", "x.txt", 5) };

        var s = DirectoryWalker.Walk(@"X:\r", fs, _ => { });

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(2, s.FileCount);              // scan continued past the locked folder
        Assert.Equal(15, s.TotalLogicalBytes);
        var w = Assert.Single(s.Warnings);
        Assert.Equal(@"X:\r\locked", w.Path);
    }

    [Fact]
    public void Unreadable_root_is_failed_not_complete()
    {
        var fs = new FakeReader();
        fs.Denied.Add(@"X:\r");

        var s = DirectoryWalker.Walk(@"X:\r", fs, _ => { });

        Assert.Equal(ScanStatus.Failed, s.Status);
        Assert.Single(s.Warnings);
    }

    [Fact]
    public void Reparse_points_are_reported_but_not_followed_or_counted()
    {
        var fs = new FakeReader();
        fs.Tree[@"X:\r"] = new() { File(@"X:\r", "real.txt", 40), Dir(@"X:\r", "junction", reparse: true) };
        // If the walker followed the junction it would find this big file:
        fs.Tree[@"X:\r\junction"] = new() { File(@"X:\r\junction", "huge.bin", 999_999) };

        var seen = new List<FsEntry>();
        var s = DirectoryWalker.Walk(@"X:\r", fs, seen.Add);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(1, s.FileCount);
        Assert.Equal(40, s.TotalLogicalBytes);
        Assert.Equal(1, s.ReparsePointCount);
        Assert.DoesNotContain(seen, e => e.Name == "huge.bin");
    }

    [Fact]
    public void Progress_is_reported_every_N_entries()
    {
        var fs = new FakeReader();
        fs.Tree[@"X:\r"] = new()
        {
            File(@"X:\r", "1", 1), File(@"X:\r", "2", 1), File(@"X:\r", "3", 1),
            File(@"X:\r", "4", 1), File(@"X:\r", "5", 1),
        };

        var ticks = new List<long>();
        DirectoryWalker.Walk(@"X:\r", fs, _ => { }, ticks.Add, progressEvery: 2);

        Assert.Equal(new long[] { 2, 4 }, ticks);
    }

    [Fact]
    public void Real_reader_on_a_temp_folder_counts_files_and_sizes()
    {
        var root = Path.Combine(Path.GetTempPath(), "diskscan-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "a", "b"));
            System.IO.File.WriteAllBytes(Path.Combine(root, "one.bin"), new byte[100]);
            System.IO.File.WriteAllBytes(Path.Combine(root, "a", "two.bin"), new byte[200]);
            System.IO.File.WriteAllBytes(Path.Combine(root, "a", "b", "three.bin"), new byte[300]);

            var s = DirectoryWalker.Walk(root, new SystemDirectoryReader(), _ => { });

            Assert.Equal(ScanStatus.Complete, s.Status);
            Assert.Equal(3, s.FileCount);
            Assert.Equal(2, s.DirectoryCount);
            Assert.Equal(600, s.TotalLogicalBytes);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void Real_reader_returns_created_modified_and_accessed_times()
    {
        var root = Path.Combine(Path.GetTempPath(), "diskscan-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(root);
            var file = Path.Combine(root, "x.bin");
            System.IO.File.WriteAllBytes(file, new byte[10]);
            var when = new DateTime(2024, 5, 6, 7, 8, 9, DateTimeKind.Utc);
            System.IO.File.SetCreationTimeUtc(file, when.AddDays(-30));
            System.IO.File.SetLastWriteTimeUtc(file, when);
            System.IO.File.SetLastAccessTimeUtc(file, when.AddDays(10));

            var entry = new SystemDirectoryReader().ReadChildren(root).Single();

            Assert.Equal(when.AddDays(-30), entry.CreatedUtc);
            Assert.Equal(when, entry.LastWriteUtc);
            Assert.Equal(when.AddDays(10), entry.AccessedUtc);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }
}
