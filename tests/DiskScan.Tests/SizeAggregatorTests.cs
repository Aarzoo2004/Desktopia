using DiskScan.Core;
using Xunit;

public class SizeAggregatorTests
{
    private static FsEntry F(string path, long size, string? key = null) =>
        new(Path.GetFileName(path), path, false, false, size, null, key);

    private static FsEntry D(string path, bool reparse = false) =>
        new(Path.GetFileName(path), path, true, reparse, 0, null);

    [Fact]
    public void Folder_sizes_roll_up_through_nested_folders()
    {
        var agg = new SizeAggregator(@"X:\r", topN: 10);
        agg.Add(F(@"X:\r\top.txt", 100));
        agg.Add(F(@"X:\r\a\mid.bin", 200));
        agg.Add(F(@"X:\r\a\b\deep.bin", 300));

        var r = agg.Build();

        Assert.Equal(3, r.TotalFiles);
        Assert.Equal(600, r.TotalLogicalBytes);
        var a = Assert.Single(r.TopFolders, f => f.Path == @"X:\r\a");
        var b = Assert.Single(r.TopFolders, f => f.Path == @"X:\r\a\b");
        Assert.Equal(500, a.Bytes);      // mid + deep (cumulative)
        Assert.Equal(2, a.FileCount);
        Assert.Equal(300, b.Bytes);
    }

    [Fact]
    public void Root_is_not_listed_as_a_folder_but_is_in_the_total()
    {
        var agg = new SizeAggregator(@"X:\r", 10);
        agg.Add(F(@"X:\r\a\f.bin", 50));

        var r = agg.Build();

        Assert.DoesNotContain(r.TopFolders, f => f.Path == @"X:\r");
        Assert.Equal(50, r.TotalLogicalBytes);
    }

    [Fact]
    public void Top_files_are_the_largest_in_descending_order_and_limited_to_N()
    {
        var agg = new SizeAggregator(@"X:\r", topN: 2);
        agg.Add(F(@"X:\r\small.txt", 1));
        agg.Add(F(@"X:\r\big.bin", 900));
        agg.Add(F(@"X:\r\medium.bin", 500));
        agg.Add(F(@"X:\r\tiny.txt", 2));

        var r = agg.Build();

        Assert.Equal(new[] { @"X:\r\big.bin", @"X:\r\medium.bin" }, r.TopFiles.Select(f => f.Path));
        Assert.Equal(4, r.TotalFiles);   // N limits the list, not the totals
    }

    [Fact]
    public void Top_folders_are_ordered_by_cumulative_size_and_limited_to_N()
    {
        var agg = new SizeAggregator(@"X:\r", topN: 1);
        agg.Add(F(@"X:\r\small\s.bin", 10));
        agg.Add(F(@"X:\r\large\l.bin", 1000));

        var r = agg.Build();

        var only = Assert.Single(r.TopFolders);
        Assert.Equal(@"X:\r\large", only.Path);
    }

    [Fact]
    public void Hard_links_with_the_same_key_are_counted_once()
    {
        var agg = new SizeAggregator(@"X:\r", 10);
        agg.Add(F(@"X:\r\a\data.bin", 1000, key: "vol1:42"));
        agg.Add(F(@"X:\r\b\data-link.bin", 1000, key: "vol1:42"));   // same data, second name
        agg.Add(F(@"X:\r\c\other.bin", 5, key: "vol1:43"));

        var r = agg.Build();

        Assert.Equal(2, r.TotalFiles);
        Assert.Equal(1005, r.TotalLogicalBytes);
        Assert.Equal(1, r.HardLinkDuplicatesSkipped);
        Assert.Equal(1000, r.HardLinkBytesSkipped);
    }

    [Fact]
    public void Files_without_a_key_are_never_treated_as_hard_links()
    {
        var agg = new SizeAggregator(@"X:\r", 10);
        agg.Add(F(@"X:\r\a.bin", 10));
        agg.Add(F(@"X:\r\b.bin", 10));

        Assert.Equal(20, agg.Build().TotalLogicalBytes);
    }

    [Fact]
    public void Directories_and_reparse_points_add_no_size()
    {
        var agg = new SizeAggregator(@"X:\r", 10);
        agg.Add(D(@"X:\r\folder"));
        agg.Add(D(@"X:\r\junction", reparse: true));
        agg.Add(new FsEntry("link.bin", @"X:\r\link.bin", false, true, 777, null));   // reparse file

        var r = agg.Build();

        Assert.Equal(0, r.TotalFiles);
        Assert.Equal(0, r.TotalLogicalBytes);
        Assert.Empty(r.TopFiles);
        Assert.Empty(r.TopFolders);
    }

    [Fact]
    public void Drive_root_scan_works_and_displays_drive_root_folders_normally()
    {
        var agg = new SizeAggregator(@"X:\", 10);
        agg.Add(F(@"X:\top.bin", 7));
        agg.Add(F(@"X:\dir\f.bin", 3));

        var r = agg.Build();

        Assert.Equal(10, r.TotalLogicalBytes);
        Assert.Equal(@"X:\dir", Assert.Single(r.TopFolders).Path);
    }

    [Fact]
    public void Empty_scan_gives_zeros()
    {
        var r = new SizeAggregator(@"X:\r", 5).Build();

        Assert.Equal(0, r.TotalFiles);
        Assert.Equal(0, r.TotalLogicalBytes);
        Assert.Empty(r.TopFiles);
        Assert.Empty(r.TopFolders);
    }
}
